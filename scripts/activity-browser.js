"use strict";
const assert = require("node:assert/strict");
const Parse = require("parse/node");
const { pool } = require("../services/workspace-db.service");
const path = require("node:path");

/**
 * @param {object} fixture 仅限独立 PostgreSQL 验收库，传入已登录的合成用户、另一企业与真实请求助手。
 * @returns {Promise<void>} 在私有统计类写入合成事件，失败抛出断言。不会生成登录凭据或新的真实登录。
 */
module.exports = async function verifyActivity({ page, admin, other, api }) {
  const master = { useMasterKey: true };
  const account = await new Parse.Query(Parse.User).equalTo("username", process.env.INITIAL_ADMIN_USERNAME).first(master);
  const company = account.get("company");
  const target = "/api/dashboard/overview";
  const initial = (await api(admin, target)).data;
  const second = (await api(other, target)).data;
  assert(initial.currentSessionStartedAt);
  const rows = Array.from({ length: 1002 }, (_, i) => new Parse.Object("LoginActivity").set({
    company, user: account, sessionId: "activity-fixture-" + i,
  }));
  await Parse.Object.saveAll(rows, master);
  const result = await api(admin, target + "?companyId=other&userId=other");
  assert.equal(result.status, 200);
  const stats = result.data;
  console.log("MEASURE 当天应计", initial.loginToday + rows.length, "实计", stats.loginToday, "当前会话起点存在", Boolean(stats.currentSessionStartedAt));
  assert.equal((await api(other, target)).data.totalLogins, second.totalLogins);
  assert.equal(stats.loginToday, initial.loginToday + rows.length);
  assert.equal(stats.currentSessionStartedAt, initial.currentSessionStartedAt);
  assert.equal(stats.totalLogins, initial.totalLogins + rows.length);
  assert.equal(stats.weeklyActivity.at(-1).count, stats.loginToday);
  assert.equal(stats.dailyActivity.length, 30);
  assert.equal((await api({}, target)).status, 401);
  assert.equal(result.response.headers.get("cache-control"), "no-store");
  const unrelated = await new Parse.Query(Parse.User).notEqualTo("objectId", account.id).notEqualTo("company", company).first(master);
  await Parse.Object.saveAll([
    new Parse.Object("LoginActivity").set({ company, user: unrelated, sessionId: "ignore-user" }),
    new Parse.Object("LoginActivity").set({ company: unrelated.get("company"), user: account, sessionId: "ignore-tenant" }),
  ], master);
  // 仅在临时 PostgreSQL 库移动测试时间，构造零点、跨周、起始边界和更早记录。
  const today = stats.dailyActivity.at(-1).date;
  const back = [1, 1, 8, 29, 30];
  for (const [index, age] of back.entries()) {
    const time = Date.parse(today + "T00:00:00Z") - age * 86400000 + (index === 1 ? 86399000 : 0);
    assert.equal((await pool.query('UPDATE "LoginActivity" SET "createdAt"=$1 WHERE "objectId"=$2', [new Date(time), rows[index].id])).rowCount, 1);
  }
  const current = (await api(admin, target)).data;
  const days = current.dailyActivity;
  assert.equal(current.totalLogins, stats.totalLogins);
  assert.equal(current.loginToday, stats.loginToday - 5);
  assert.equal(current.activeDaysLast30, 4);
  assert.equal(current.consecutiveActiveDays, 2);
  assert.equal(days[0].count, 1);
  assert.equal(days.at(-2).count, 2);
  assert.equal(days.at(-2).firstAt.slice(11), "00:00:00.000Z");
  assert.equal(days.at(-2).lastAt.slice(11), "23:59:59.000Z");
  assert.equal(days.at(-3).firstAt, null);
  assert.equal(days.reduce((total, day) => total + day.count, 0), stats.totalLogins - 1);
  assert.equal((await api(other, target)).data.totalLogins, second.totalLogins);
  assert(!/ignore-tenant|activity-fixture|sessionId|objectId|companyId|userId/.test(JSON.stringify(current)));
  console.log("PASS 30 天含首日，窗口之前只计累计，UTC 首末秒，当前会话、跨企与异人指针隔离、不采纳 URL 身份、不返回明细标识");
  const scope = page.getByRole("region", { name: "登录与活跃统计" });
  const detail = scope.getByRole("region", { name: "本人登录明细" });
  const reload = page.getByRole("button", { name: "刷新概览", exact: true });
  const url = process.env.PUBLIC_ORIGIN + target;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query('LOCK TABLE "LoginActivity" IN ACCESS EXCLUSIVE MODE');
    const unavailable = page.waitForResponse(url);
    await reload.click();
    assert.equal((await unavailable).status(), 503);
    await scope.getByText(/登录统计暂不可用/).waitFor();
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
  await scope.getByRole("button", { name: "重试", exact: true }).click();
  await detail.getByText(/近 7 天/).waitFor();
  const recent = current.loginToday + 2;
  assert((await detail.innerText()).includes("近 7 天 " + recent + " 次 · 前 7 天 1 次 · 相差 +" + (recent - 1)));
  console.log("PASS 隔离库真实锁等待超时得到 503，解锁重试，滚动两周次数与差额", recent, 1, recent - 1);
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 936 });
    const grid = detail.getByRole("navigation");
    const selected = grid.locator("[aria-pressed=true]");
    assert.equal(await grid.getByRole("button").count(), 30);
    await selected.press("ArrowLeft");
    await detail.getByText("首次 00:00:00 · 末次 23:59:59 UTC").waitFor();
    assert(await selected.evaluate(el => el === document.activeElement));
    assert(await detail.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1));
    if (process.env.ADMIN_TEST_SCREENSHOTS) await detail.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, "activity-" + width + ".png") });
    await selected.press("ArrowLeft");
    await detail.getByText(/该日没有登记成功登录/).waitFor();
    await detail.getByRole("button", { name: "上个登录日" }).click();
    assert((await selected.getAttribute("aria-label")).startsWith(days.at(-9).date));
    await detail.getByRole("button", { name: "下个登录日" }).click();
    assert((await selected.getAttribute("aria-label")).startsWith(days.at(-2).date));
    await selected.press("Home");
    assert(await detail.getByRole("button", { name: "上个登录日" }).isDisabled());
    await selected.press("End");
    await selected.press("ArrowUp");
    assert((await selected.getAttribute("aria-label")).startsWith(days.at(-8).date));
    await detail.getByRole("button", { name: "回到今天" }).click();
    assert((await selected.getAttribute("aria-label")).startsWith(today));
    console.log("PASS 登录日期键盘按天与周移动、首末、空日、跳至相邻有记录日与今天、无横向溢出", width);
  }
};
