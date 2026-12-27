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
};
