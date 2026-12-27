"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");

/**
 * @param {object} page 当前真实企业管理员页面，已设置金额筛选为默认视图。
 * @returns {Promise<void>} 每段断开一个实际的本地读取，验证恢复后按原权限访问。无模拟响应，不记录会话。
 */
module.exports = async function viewRecovery(page) {
  const dataUrl = "**/api/data/query", configUrl = "**/api/account/views/PublishRegression";
  const panel = page.locator(".page-recovery");
  const button = name => page.getByRole("button",{ name,exact:true });
  const count = n => page.getByText(new RegExp("共\\s*"+n+"\\s*条")).first();
  const header = page.locator(".common-table__data .el-table__header-wrapper th");
  const measure = [];
  let mode = "";
  /** @param {object} route 仅记录测试查询形状，不读取认证或返回值。 @returns {Promise<void>} 真实连接，指定失败时断开一次。 */
  async function intercept(route) {
    const body = route.request().postDataJSON();
    if (body.className === "PublishRegression" || (body.className === "Schema" && body.filters?.some(f => f.value === "PublishRegression"))) {
      measure.push(body);
      if (mode === body.className) {
        mode = "";
        return route.abort("failed");
      }
    }
    return route.continue();
  }
  const size = page.viewportSize();
  await page.route(dataUrl,intercept);
  try {
    for (const width of [390,1440]) {
      await page.setViewportSize({ width,height:width===390 ? 844 : 1000 });
      mode = "Schema"; measure.length = 0;
      await page.reload();
      await button("重新读取字段").waitFor();
      assert.equal(measure.length,1);
      assert.equal(measure[0].includeAll,false);
      assert.deepEqual(measure[0].select,["fields","nickName"]);
      assert.equal(await page.locator(".common-table__data").count(),0);
      mode = "PublishRegression";
      await button("重新读取字段").click();
      await panel.getByText(/默认视图未载入/).waitFor();
      assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 2));
      assert.deepEqual(measure.map(it => it.className),["Schema","Schema","PublishRegression"]);
      assert(measure[2].filters.some(f => f.field === "amount"));
      if (process.env.ADMIN_TEST_SCREENSHOTS) await panel.screenshot({ path:path.join(process.env.ADMIN_TEST_SCREENSHOTS, "view-error-"+width+".png") });
      await button("重试默认配置").click();
      await count(12).waitFor();
      assert.deepEqual(measure[3],measure[2]);
      assert.match(await header.first().innerText(),/金额/);
      await page.locator(".common-table__data.el-table--large").waitFor();
      measure.length = 0;
      await page.route(configUrl,route => route.abort("failed"),{times:1});
      await page.reload();
      await panel.getByText(/无法确认个人视图/).waitFor();
      assert.deepEqual(measure.map(it => it.className),["Schema"]);
      await button("本次打开原表").click();
      await count(14).waitFor();
      assert.deepEqual(measure[1].filters.map(it => it.field),["company"]);
      await page.reload();
      await count(12).waitFor();
      await button("恢复原表").click();
      await count(14).waitFor();
      mode = "PublishRegression";
      await button("金额复核 · 默认").click();
      await button("重试这次查询").waitFor();
      assert.equal(await count(14).count(),1);
      await button("重试这次查询").click();
      await count(12).waitFor();
      assert.match(await header.first().innerText(),/金额/);
      await page.locator(".common-table__data.el-table--large").waitFor();
      console.log("PASS 字段最小投影失败无业务查询、默认配置或默认查询失败不扩大范围、显式原表不改默认、再次应用失败可还原筛选和列",width);
    }
  } finally {
    await page.unroute(dataUrl,intercept);
    if (size) await page.setViewportSize(size);
  }
};
