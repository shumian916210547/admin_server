"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");

/**
 * @param {object} ctx 仅限临时集群与已登录管理页面，使用真实读写和页面交互。
 * @returns {Promise<void>} 六张合成表的限并发、停止、选择性重试、失联及交错检索。只中断指定请求，不填充假响应。
 */
module.exports = async function verifyHealth({ page, api, admin, other }) {
  const Parse = require("parse/node");
  const master = { useMasterKey:true };
  const names = Array.from({length:6}, (_,index) => "CounterSample" + index);
  /** @param {object} user 会话。 @returns {Promise<object>} 所属租户。 */
  const tenant = async user => new Parse.Query("Company").get((await api(user,"/api/auth/session")).data.company.objectId, master);
  const company = await tenant(admin);
  const fields = { name: { type:"String", chineseName:"样本名称", isTable:true, editComponent:"ElInput" } };
  for (const className of names) {
    const made = await api(admin,"/api/schema",{ method:"POST",body:{className,fields:[{name:"name",type:"String"}]} });
    assert.equal(made.status,201);
    await new Parse.Object("Schema").save({ company,name:className,nickName:"合成清单"+className.slice(-1),fields },master);
  }
  await new Parse.Object("Schema").save({ company:await tenant(other),name:"CounterSampleHidden",nickName:"其他企业",fields },master);
  const url = process.env.PUBLIC_ORIGIN + "/system/table";
  const button = name => page.getByRole("button",{name,exact:true});
  const panel = page.getByRole("region",{ name:"本次清单检测" });
  const input = page.getByPlaceholder("请输入表格名称");
  const rows = page.locator(".schema-page__table .el-table__row");
  const before = page.viewportSize();
  for (const width of [390,1440]) {
    await page.setViewportSize({ width,height:width===390 ? 844 : 1000 });
    await page.goto(url);
    await panel.getByText(/检测完成/).waitFor();
    await input.fill("CounterSample");
    await input.press("Enter");
    await panel.getByText(/已查 6[/]6 · 异常 0/).waitFor();
    assert.equal(await rows.count(),6);
    assert.equal(await rows.filter({hasText:"CounterSampleHidden"}).count(),0);
    let calls = [], resolveThree, release, pause = true, drop = false, failList = false;
    const three = new Promise(resolve => { resolveThree = resolve; });
    const hold = new Promise(resolve => { release = resolve; });
    let stale, arrived;
    const staleGate = new Promise(resolve => { stale = resolve; });
    const started = new Promise(resolve => { arrived = resolve; });
    let old;
    /** @param {object} route 局部网络拦截。 @returns {Promise<void>} 挂起指定请求或使其失败，其他请求均交给真实服务端。 */
    async function intercept(route) {
      const data = route.request().postDataJSON();
      if (data.resultMode === "probe") {
        calls.push(data.className);
        if (calls.length === 3) resolveThree();
        if (pause) await hold;
        if (drop && data.className === names[1]) return route.abort("failed");
      } else if (data.className === "Schema") {
        if (failList) { failList = false; return route.abort("failed"); }
        if (data.filters?.some(f => f.value === names[0])) {
          old = route.request();
          arrived();
          await staleGate;
        }
      }
      await route.continue();
    }
    await page.route("**/api/data/query",intercept);
    try {
      await button("检测状态").click();
      await Promise.race([three,panel.getByText(/检测完成/).waitFor().then(() => { throw new Error("没有并行检测"); })]);
      await button("停止检测").click();
      await panel.getByText(/已停止 · 已查 0[/]6/).waitFor();
      assert.equal(calls.length,3);
      pause = false; release();
      calls = [];
      drop = true;
      await button("继续未查").click();
      await panel.getByText(/检测完成 · 已查 6[/]6 · 异常 1/).waitFor();
      assert.deepEqual(calls.slice().sort(),names);
      await panel.getByText("只看异常").click();
      assert.equal(await rows.count(),1);
      await button("查看原因").click();
      const dialog = page.getByRole("dialog",{name:"清单检测结果"});
      await dialog.getByText(/检查网络与服务/).waitFor();
      assert((await dialog.innerText()).includes(names[1]));
      assert(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 2));
      if (process.env.ADMIN_TEST_SCREENSHOTS) await dialog.screenshot({ path:path.join(process.env.ADMIN_TEST_SCREENSHOTS,"checks-"+width+".png") });
      await page.keyboard.press("Escape");
      await dialog.waitFor({state:"hidden"});
      calls = []; drop = false;
      await button("仅重检异常").click();
      await panel.getByText(/已查 6[/]6 · 异常 0/).waitFor();
      assert.deepEqual(calls,[names[1]]);
      assert.equal(await rows.count(),6);
      await input.fill(names[0]); await input.press("Enter");
      await Promise.race([started,page.waitForRequest(r => r.url().endsWith("/api/data/query") && r.postDataJSON()?.resultMode === "probe").then(() => { throw new Error("未挂起过期清单"); })]);
      await input.fill(names[2]); await button("查询").click();
      await panel.getByText(/已查 1[/]1/).waitFor();
      const finished = page.waitForEvent("requestfinished",req => req === old);
      stale(); await finished;
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await rows.filter({hasText:names[2]}).count(),1);
      failList = true;
      await input.fill(names[3]); await input.press("Enter");
      await button("重新读取清单").waitFor();
      assert.equal(await rows.count(),0);
      await input.fill(names[4]); await button("重新读取清单").click();
      await panel.getByText(/已查 1[/]1/).waitFor();
      assert.equal(await rows.filter({hasText:names[3]}).count(),1);
      assert(await panel.evaluate(node => node.scrollWidth <= node.clientWidth + 2));
      console.log("PASS 清单六表最多三路、停查续查、异常筛选与单项重检、详情键盘关闭、旧响应丢弃、失败清空及原条件重试、他企不可见",width);
    } finally { stale(); release(); await page.unroute("**/api/data/query",intercept); }
  }
  if (before) await page.setViewportSize(before);
};
