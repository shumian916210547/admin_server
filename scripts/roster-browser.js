"use strict";
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const path = require("node:path");
const Parse = require("parse/node");

/**
 * @param {object} fixtures 隔离环境真实会话、页面、登录与同源请求助手。
 * @returns {Promise<void>} 仅在本轮集群建立两个测试账号和合成会话，复查租户转移与设备列表。失败抛出断言。
 */
module.exports = async function verifyRoster({ admin, api, other, page, login }) {
  const master = { useMasterKey: true };
  const company = await new Parse.Query("Company").get((await api(admin, "/api/auth/session")).data.company.objectId, master);
  const foreign = await new Parse.Query("Company").get((await api(other, "/api/auth/session")).data.company.objectId, master);
  const password = crypto.randomBytes(24).toString("hex");
  /** @param {string} name 隔离显示名。 @returns {Promise<Parse.User>} 独立的普通操作员。 */
  const create = (name) => new Parse.User().signUp({ username: "fixture-" + crypto.randomUUID(), name, password, company }, master);
  const target = await create("交接专员");
  const moved = await create("离开本企业的成员");
  const member = await login(target.get("username"), password);
  const old = await login(moved.get("username"), password);
  await moved.save({ company: foreign, name: "移交后的名称" }, master);
  const url = "/api/online-members";
  const sessions = Array.from({ length: 46 }, (_, index) => new Parse.Object("AdminSession").set({
    company, user: target, sessionId: crypto.randomUUID(), deviceInfo: index % 2 ? "合成平板" : "合成桌面",
    expiresAt: new Date(Date.now() + (index < 4 ? 1800000 : 7200000)),
    lastSeenAt: new Date(Date.now() - (index < 6 ? 7200000 : 120000)),
  }));
  await Parse.Object.saveAll(sessions, master);
  const res = await api(admin, url);
  assert.equal(res.status, 200);
  const rows = res.data.sessions;
  console.log("MEASURE 交接人员的旧登记数", rows.filter((row) => row.userId === moved.id).length);
  assert.equal(rows.filter((row) => row.userId === target.id).length, 47);
  assert(!rows.some((row) => row.userId === moved.id || row.name === "移交后的名称"));
  assert.equal(res.response.headers.get("cache-control"), "no-store");
  assert(Number.isFinite(Date.parse(res.data.checkedAt)));
  assert.equal(res.data.limited, false);
  assert(rows.every((row) => Number.isFinite(Date.parse(row.expiresAt)) && !("sessionId" in row) && !("user" in row)));
  assert(rows.some((row) => row.own));
  assert.equal((await api({}, url)).status, 401);
  assert.equal((await api(member, url)).status, 403);
  assert.equal((await api(old, url)).status, 401);
  const foreignRoster = await api(other, url);
  assert.equal(foreignRoster.status, 200);
  assert(!foreignRoster.data.sessions.some((row) => row.userId === moved.id || row.userId === target.id));
  assert.equal((await api(admin, url + "/" + moved.id + "/force-logout", { method: "POST" })).status, 404);
  assert.equal((await api(member, url + "/" + target.id + "/freeze", { method: "POST", body: { durationMinutes: 1 } })).status, 403);
  assert.equal((await api(admin, url + "/" + target.id + "/force-logout", { method: "POST", csrf: false })).status, 403);
  console.log("PASS 转企旧登记两端不可见、旧会话与越权操作拒绝、47 条同企保留、无内部标识且禁止缓存");
  await page.goto(process.env.PUBLIC_ORIGIN + "/system/online-member");
  const main = page.locator(".online-member-page");
  const cards = main.locator("article");
  const search = main.getByLabel("检索在线成员");
  const devices = main.getByLabel("登录设备");
  const state = main.getByLabel("会话状态");
  /** @param {string} name 控件名。 @returns {object} 页面唯一操作定位。 */
  const button = (name) => main.getByRole("button", { name, exact: true });
  await main.getByText("交接专员", { exact: true }).first().waitFor();
  assert.equal(await cards.count(), 15);
  console.log("MEASURE 桌面列表", rows.length, await cards.count());
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await search.fill("交接");
    await state.selectOption("multi");
    await main.getByText("47 个匹配 · 第 1 / 4 页", { exact: true }).waitFor();
    await devices.selectOption("合成平板");
    await main.getByText("23 个匹配 · 第 1 / 2 页", { exact: true }).waitFor();
    await button("下一页").click();
    await main.getByText("23 个匹配 · 第 2 / 2 页", { exact: true }).waitFor();
    assert.equal(await cards.count(), 8);
    await button("查看此人全部 47 个会话").first().click();
    await main.getByText("47 个匹配 · 第 1 / 4 页", { exact: true }).waitFor();
    await button("返回筛选").click();
    await main.getByText("23 个匹配 · 第 2 / 2 页", { exact: true }).waitFor();
    await state.selectOption("idle");
    await main.getByText("3 个匹配 · 第 1 / 1 页", { exact: true }).waitFor();
    await state.selectOption("expires");
    await main.getByText("2 个匹配 · 第 1 / 1 页", { exact: true }).waitFor();
    assert.equal(await cards.count(), 2);
    assert(await main.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1));
    assert(await cards.first().evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `roster-${width}.png`) });
    await button("冻结账号").first().click();
    const freeze = page.getByRole("dialog", { name: "冻结账号" });
    await freeze.waitFor();
    await freeze.getByRole("button", { name: "取消" }).click();
    await freeze.waitFor({ state: "hidden" });
    await button("重置筛选").click();
    await state.selectOption("own");
    await cards.first().getByText(/本人账号/).waitFor();
    assert.equal(await main.getByText("交接专员", { exact: true }).count(), 0);
    await button("重置筛选").click();
    console.log("PASS 成员与设备交集、聚焦后回到第 2 页、闲置 3 与将到期 2、本人标识、冻结取消和无横溢", width);
  }
  await search.fill("交接专员");
  await page.route("**/api/online-members", (route) => route.abort("failed"), { times: 1 });
  await button("刷新列表").click();
  await main.locator(".management-page__alert.el-alert--error").waitFor();
  assert.equal(await cards.count(), 0);
  assert.equal(await button("强制下线").count(), 0);
  await button("刷新列表").click();
  await main.getByText("47 个匹配 · 第 1 / 4 页", { exact: true }).waitFor();
  assert.equal(await search.inputValue(), "交接专员");
  assert.equal((await api(member, "/api/auth/session")).status, 200);
  console.log("PASS 刷新断连撤下旧行及运维入口，恢复后保留条件，取消冻结未撤销业务会话");
  await page.setViewportSize({ width: 1440, height: 1000 });
  const selectedUrl = url + "/" + target.id + "/revoke-selection";
  const profile = url + "/" + target.id;
  const activeRows = rows.filter(row => row.userId === target.id);
  /** @param {object} row 已读取的会话。 @returns {object} 仅送公开标识和最后活动时间。 */
  const snapshot = ({ objectId, lastSeenAt }) => ({ objectId, lastSeenAt });
  const checked = snapshot(activeRows[0]);
  /** @param {object} actor 隔离身份。 @param {object[]} chosen 会话引用。 @param {boolean} csrf 是否发送真令牌。 @returns {Promise<number>} 实际 HTTP 状态。 */
  const post = async (actor, chosen, csrf = true) =>
    (await api(actor, selectedUrl, { method: "POST", body: { sessions: chosen }, csrf })).status;
  assert.equal(res.data.selection, true);
  assert.equal(await post(other, [checked]), 404);
  assert.equal(await post(member, [checked]), 403);
  assert.equal(await post(admin, [checked], false), 403);
  assert.equal(await post(admin, [checked, snapshot(rows.find(row => row.own))]), 409);
  assert.equal(await post(admin, [checked, checked]), 400);
  assert.equal(await post(admin, activeRows.slice(0, 21).map(snapshot)), 400);
  assert.equal(await post(admin, []), 400);
  const own = rows.find(row => row.own);
  assert.equal((await api(admin, url + "/" + own.userId + "/revoke-selection", { method: "POST", body: { sessions: [snapshot(own)] } })).status, 403);
  const soon = new Date(Date.now() + 3600000).toISOString();
  for (const payload of [
    { durationMinutes: true }, { durationMinutes: [12] }, { durationMinutes: "1e3" },
    { until: soon, durationMinutes: 1 }, { until: "tomorrow" }, { until: new Date(0).toISOString() },
    { until: new Date(Date.now() + 31 * 86400000).toISOString() },
  ]) assert.equal((await api(admin, profile + "/freeze", { method: "POST", body: payload })).status, 400);
  /** @returns {Promise<number>} 重新鉴权后只统计目标成员的有效会话。 */
  const count = async () => (await api(admin, url)).data.sessions.filter(row => row.userId === target.id).length;
  assert.equal(await count(), 47);
  console.log("PASS 管理员本人、他企、混选、重复、超量、CSRF 和越权拒绝，冻结拒绝布尔、数组、指数格式、过期、冲突和超期，原 47 项不变");
  await devices.selectOption("合成平板");
  const check = () => main.getByRole("checkbox", { name: "选择此会话" }).first();
  const review = page.getByRole("dialog", { name: "核对选定会话" });
  const open = button("核对选定会话");
  const confirm = review.getByRole("button", { name: "只撤销已选" });
  await page.setViewportSize({ width: 390, height: 844 });
  await check().check();
  await button("下一页").click();
  await check().check();
  await open.click();
  await review.getByText(/撤销 2 个，保留已载入的其他 45 个/).waitFor();
  await review.getByRole("button", { name: "移出" }).first().click();
  await review.getByText(/撤销 1 个，保留已载入的其他 46 个/).waitFor();
  await review.getByRole("button", { name: "返回选择" }).click();
  await button("上一页").click();
  await check().check();
  await open.click();
  assert(await review.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  const changed = sessions.filter(row => row.get("deviceInfo") === "合成平板");
  for (const session of changed) session.set("lastSeenAt", new Date(Date.now() - 5000));
  await Parse.Object.saveAll(changed, master);
  const stale = page.waitForResponse(response => response.url().endsWith(selectedUrl));
  await confirm.click();
  assert.equal((await stale).status(), 409);
  await main.getByText("23 个匹配 · 第 1 / 2 页", { exact: true }).waitFor();
  assert.equal(await count(), 47);
  assert.equal(await open.count(), 0);
  console.log("PASS 跨页确认可移出，活动改变返回 409，47 项都保留，重新读取后清空选择 390");
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 980 });
    await check().check();
    if (width === 390) {
      await button("下一页").click();
      await check().check();
      await main.getByText("已选 2 个会话，当前页外 1 个").waitFor();
    }
    await open.click();
    await review.waitFor();
    if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `selection-${width}.png`) });
    let writes = 0;
    /** @param {object} req 浏览器请求。 @returns {void} 计入全部管理员下线请求，避免出错后降级为全量操作。 */
    const observe = req => { if (req.method() === "POST" && req.url().includes("/online-members/")) writes++; };
    page.on("request", observe);
    if (width === 1440) {
      await page.route("**" + selectedUrl, async route => {
        const reply = await route.fetch();
        assert.equal(reply.status(), 200);
        assert.equal((await reply.json()).data.revokedCount, 1);
        await route.abort("failed");
      }, { times: 1 });
    }
    await confirm.click();
    await page.getByText(width === 390 ? "已撤销选定的 2 个会话" : "撤销未确认，请核对列表后再操作", { exact: true }).first().waitFor();
    await main.getByText(width === 390 ? "21 个匹配 · 第 1 / 2 页" : "20 个匹配 · 第 1 / 2 页", { exact: true }).waitFor();
    assert.equal(await count(), width === 390 ? 45 : 44);
    assert.equal(writes, 1);
    page.off("request", observe);
  }
  assert.equal((await api(member, "/api/auth/session")).status, 200);
  console.log("PASS 390 跨页仅撤销 2 项，1440 真实撤销 1 项后响应丢失，仅一次提交且重读剩余 44 个，未选登录仍可用");
  const at=Date.now();
  const history=Array.from({length:12},(_,index)=>new Parse.Object("AdminSession").set({
    company,user:target,sessionId:crypto.randomUUID(),deviceInfo:"交接验收",
    expiresAt:new Date(at+(index<9?3600000:-60000)),lastSeenAt:new Date(at-120000)
  }));
  await Parse.Object.saveAll(history,master);
  const original=Parse.Object.prototype.save;
  const bulk=Parse.Object.saveAll;
  const stats={single:0,peak:0,batches:[],revoked:0};
  let active=0;
  /** @param {...unknown} args 原始保存参数。 @returns {Promise<object>} 观察单项保存峰值并原样调用 SDK。 */
  Parse.Object.prototype.save=async function(...args){
    if(this.className!=="AdminSession"||!this.get("revokedAt"))return original.apply(this,args);
    stats.single++;stats.peak=Math.max(stats.peak,++active);
    try{return await original.apply(this,args);}finally{active--;}
  };
  /** @param {object[]} rows 待保存对象。 @param {object} opts 真实选项。 @returns {Promise<object[]>} 记录分批后原样调用 SDK。 */
  Parse.Object.saveAll=function(rows,opts){
    if(rows[0]?.className==="AdminSession"&&rows[0].get("revokedAt"))stats.batches.push([rows.length,opts?.transaction===true]);
    return bulk.call(this,rows,opts);
  };
  try{
    const result=await api(admin,url+"/"+target.id+"/force-logout",{method:"POST"});
    assert.equal(result.status,200);
    stats.revoked=result.data.revokedCount;
  }finally{Parse.Object.prototype.save=original;Parse.Object.saveAll=bulk;}
  console.log("MEASURE 53 有效和 3 过期",JSON.stringify(stats));
  assert.equal((await api(member,"/api/auth/session")).status,401);
  assert.deepEqual(stats, {single:0,peak:0,batches:[[20,true],[20,true],[13,true]],revoked:53});
  assert.equal(await count(), 0);
  for (const row of history.slice(-3)) assert(!(await row.fetch(master)).get("revokedAt"));
  assert.equal((await api(admin, profile + "/force-logout", { method: "POST" })).data.revokedCount, 0);
  console.log("PASS 三批撤销仅 53 个有效会话，旧登录被拒，3 条历史过期未改写，再次执行零项");
  const shift = await create("排班专员");
  const access = await login(shift.get("username"), password);
  await search.fill("排班专员");
  await devices.selectOption("");
  await button("刷新列表").click();
  await main.getByText("排班专员", { exact: true }).first().waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await button("冻结账号").first().click();
  const freeze = page.getByRole("dialog", { name: "冻结账号" });
  await freeze.getByRole("checkbox", { name: "按恢复时刻冻结" }).check();
  const until = new Date(Date.now() + 10800000);
  until.setSeconds(0, 0);
  const local = await page.evaluate(value => {
    const date = new Date(value);
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }, until.getTime());
  await freeze.getByLabel("恢复时间", { exact: true }).fill(local);
  await freeze.getByText(until.toISOString(), { exact: false }).waitFor();
  assert(await freeze.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  const pending = page.waitForResponse(r => r.url().endsWith("/" + shift.id + "/freeze"));
  await freeze.getByRole("button", { name: "确认冻结" }).click();
  const result = await pending;
  assert.equal(result.status(), 200);
  assert.equal((await result.json()).data.frozenUntil, until.toISOString());
  assert.equal((await api(access, "/api/auth/session")).status, 401);
  assert.equal((await shift.fetch(master)).get("frozenUntil").toISOString(), until.toISOString());
  await freeze.waitFor({ state: "hidden" });
  await main.getByText("0 个匹配 · 第 1 / 1 页", { exact: true }).waitFor();
  await page.setViewportSize({ width: 1440, height: 1000 });
  console.log("PASS 390 本地恢复时刻与服务器 UTC 回执、持久值相同，旧会话拒绝、刷新后零项");
};
