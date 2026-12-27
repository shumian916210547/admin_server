"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const Parse = require("parse/node");

/**
 * @param {object} ctx 当前真实浏览器管理员、会话面板和 API 助手，foreign 是另一企业已登录会话。
 * @returns {Promise<void>} 仅在一次性集群建立 53 条合成活动记录，通过 UI 和 BFF 复核失效和部分选择，不生成额外有效 Cookie。
 */
module.exports = async function verifySessions({ page, panel, foreign, api }) {
  const master = { useMasterKey: true };
  const user = await new Parse.Query("_User").equalTo("username", process.env.INITIAL_ADMIN_USERNAME).first(master);
  const company = user.get("company");
  const now = Date.now();
  const day = 86400000;
  const records = Array.from({ length: 53 }, (_, i) => new Parse.Object("AdminSession").set({
    company, user, sessionId: randomUUID(), deviceInfo: "值班终端 " + (i + 1),
    lastSeenAt: new Date(now - (i >= 50 ? 8 * day : day) - i * 1000), expiresAt: new Date(now + (i >= 51 ? 1000000 : 3 * day)),
  }));
  await Parse.Object.saveAll(records, master);
  const endpoint = process.env.PUBLIC_ORIGIN + "/api/account/sessions";
  /** @param {string} suffix 仅附加合成过滤参数。 @returns {Promise<object>} 使用浏览器已登录上下文实际读取。 */
  const list = async (suffix) => page.request.get(endpoint + suffix);
  const current = await list("");
  assert.equal(current.headers()["cache-control"], "no-store");
  const first = (await current.json()).data;
  assert.equal(first.sessions.length, 51);
  assert.equal(first.hasMore, true);
  assert.equal(first.sessions[0].current, true);
  for (const params of ["?page=0", "?page=201", "?scope=other", "?page=1&page=2"]) assert.equal((await list(params)).status(), 400);
  const other = await api(foreign, "/api/account/sessions?scope=idle");
  assert.equal(other.status, 200);
  assert(!JSON.stringify(other.data).includes("值班终端"));
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await panel.getByRole("button", { name: "刷新设备" }).click();
    await panel.getByText("第 1 页", { exact: true }).waitFor();
    await panel.getByRole("button", { name: "下一页登录" }).click();
    await panel.getByText("第 2 页", { exact: true }).waitFor();
    assert.equal(await panel.getByRole("checkbox").count(), 3);
    await panel.getByText(/选择 值班终端 53 ·/).waitFor();
    await panel.getByLabel("其他登录范围").selectOption("expiring");
    await panel.getByRole("button", { name: "退出列表中的其他登录（2）" }).waitFor();
    await panel.getByLabel("其他登录范围").selectOption("idle");
    await panel.getByRole("button", { name: "退出列表中的其他登录（3）" }).waitFor();
    assert(await panel.evaluate((box) => box.scrollWidth <= box.clientWidth + 2));
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2));
    await panel.getByRole("checkbox").nth(0).check();
    await panel.getByRole("checkbox").nth(2).check();
    await panel.getByRole("button", { name: "退出选中登录（2）" }).click();
    const confirm = page.locator(".session-review:visible");
    const detail = await confirm.innerText();
    assert(detail.includes("值班终端 51") && detail.includes("值班终端 53") && !detail.includes("值班终端 52"));
    if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, "session-" + width + ".png") });
    if (width === 1440) {
      await confirm.getByRole("button", { name: "取消" }).click();
      await panel.getByLabel("其他登录范围").selectOption("active");
      await panel.getByText("第 1 页", { exact: true }).waitFor();
      assert.equal(await panel.locator("input:checked").count(), 0);
    } else {
      await records[52].save({ lastSeenAt: new Date() }, master);
      const reply = page.waitForResponse((res) => res.url().endsWith("/sessions/revoke"));
      await confirm.getByRole("button", { name: "确认退出" }).click();
      assert.equal((await reply).status(), 409);
      await panel.getByRole("button", { name: "退出列表中的其他登录（2）" }).waitFor();
      for (const id of [50, 52]) assert.equal((await records[id].fetch(master)).get("revokedAt"), undefined);
    }
  }
  for (const el of await panel.getByRole("checkbox").all()) await el.check();
  await panel.getByRole("button", { name: "退出选中登录（2）" }).click();
  await page.getByRole("button", { name: "确认退出", exact: true }).click();
  await panel.getByText("本页没有匹配记录").waitFor();
  await panel.getByLabel("其他登录范围").selectOption("revoked");
  await panel.getByText("值班终端 51", { exact: true }).waitFor();
  await panel.getByText("值班终端 52", { exact: true }).waitFor();
  assert.equal(await panel.getByRole("checkbox").count(), 0);
  assert.equal(await panel.getByText("值班终端 53", { exact: true }).count(), 0);
  const ended = (await (await list("?scope=revoked")).json()).data;
  assert(ended.sessions.some((row) => row.reason === "本人退出其他设备"));
  assert(!JSON.stringify(ended).includes("sessionId"));
  assert.equal((await list("")).status(), 200);
  assert.equal((await records[52].fetch(master)).get("revokedAt"), undefined);
  await panel.getByLabel("其他登录范围").selectOption("active");
  const full = panel.getByRole("button", { name: "退出列表中的其他登录（50）" });
  await full.click();
  const box = page.locator(".session-review:visible");
  assert.equal((await box.innerText()).split("值班终端").length - 1, 50);
  assert(await box.evaluate((node) => node.scrollWidth <= node.clientWidth + 2 && node.clientHeight < innerHeight));
  const commit = page.waitForResponse((res) => res.url().endsWith("/sessions/revoke"));
  await box.getByRole("button", { name: "确认退出", exact: true }).click();
  assert.equal((await (await commit).json()).data.revokedCount, 50);
  await panel.getByRole("button", { name: "退出列表中的其他登录（1）" }).waitFor();
  assert.equal((await (await list("")).json()).data.sessions.length, 2);
  console.log("PASS 390px 五十条确认明细可滚动，退出列表中五十条后，尾页与当前登录均仍有效");
  console.log("PASS 53 条设备合成记录可查尾页、2 条临期、3 条闲置，双宽度勾选核对、取消与清空、并发活动阻断整批、退出两条后不再可撤销，另一租户不可见");
};
