"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

/**
 * @param {object} context 隔离测试身份 admin、other、浏览器 page、工作台 desk、接口 url 及已授权 api 请求助手。
 * @returns {Promise<void>} 测试库内创建两个待办，验证安排、整批移日、下载和清除。异常终止，数据随测试回收。
 */
module.exports = async function verifySlots({ admin, other, api, page, desk, url }) {
  /** @param {object} [user] 隔离身份。@returns {Promise<object>} 读取本人数据。 */
  const read = async (user = admin) => (await api(user, url)).data;
  /** @param {object} cmd 测试指令。@param {number} [status] 预期结果。@param {object} [user] 隔离身份。@returns {Promise<object>} 写入测试库或验证拒绝。 */
  async function post(cmd, status = 200, user = admin) {
    const response = await api(user, url, { method: "POST", body: { revision: (await read(user)).revision, ...cmd } });
    assert.equal(response.status, status, cmd.action);
    return response.data;
  }
  for (const title of ["走访", "值班"]) await post({ action: "add", task: { title, page: null, priority: "normal", due: "2027-01-01" } });
  const [a, b] = (await read()).tasks;
  await post({ action: "effort", id: b.id, estimate: 45, spent: null });
  const day = "2027-01-01", tomorrow = "2027-01-02";
  const overlap = { action: "slots", rows: [{ id: b.id, slot: { day, from: 560, to: 580 } }] };
  await post(overlap, 404, other);
  await page.reload();
  const trigger = desk.getByRole("button", { name: "时段计划" });
  const dialog = page.getByRole("dialog", { name: "时段计划" });
  /** @param {string} name 按钮名称。@returns {Promise<void>} 触发时段动作。 */
  const click = name => dialog.getByRole("button", { name, exact: true }).click();
  /** @returns {Promise<void>} 确认当前合成动作。 */
  const confirm = () => page.locator(".el-message-box").getByRole("button", { name: "确认", exact: true }).click();
  await trigger.click();
  await dialog.getByLabel("计划日", { exact: true }).fill(day);
  await dialog.getByLabel("时段事项").selectOption(a.id);
  await click("保存 1 个时段");
  await confirm();
  await dialog.getByText(/当天 1 段/).waitFor();
  await post(overlap, 400);
  await click("按估时填入空档");
  await dialog.getByLabel("间隔分钟").fill("10");
  await dialog.getByRole("checkbox", { name: /值班/ }).check();
  await dialog.getByText(/09:40–10:25/).waitFor();
  await click("保存 1 个时段");
  await confirm();
  await dialog.getByText(/当天 2 段/).waitFor();
  await click("整体挪动未完成时段");
  await dialog.getByLabel("时段目标日期").fill(tomorrow);
  await dialog.getByLabel("平移分钟").fill("30");
  await click("保存 2 个时段");
  await confirm();
  await dialog.getByText("时段已保存").waitFor();
  await page.reload();
  await page.setViewportSize({ width: 390, height: 900 });
  await trigger.click();
  await dialog.getByLabel("计划日", { exact: true }).fill(tomorrow);
  await dialog.getByText(/当天 2 段/).waitFor();
  assert(await dialog.locator(".slots").evaluate(el => el.scrollWidth <= el.clientWidth + 2));
  if (process.env.ADMIN_TEST_SCREENSHOTS) await dialog.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, "slots-mobile.png") });
  const pending = page.waitForEvent("download");
  await click("下载当日日历");
  await confirm();
  const text = await fs.readFile(await (await pending).path(), "utf8");
  assert(text.includes("DTSTART:20270102T093000") && text.includes("DTEND:20270102T105500"));
  assert(!text.includes(a.id) && text.includes("SUMMARY:走访"));
  await click("取消时段 走访");
  await confirm();
  await dialog.getByText("时段已取消").waitFor();
  const stored = (await read()).tasks;
  assert(!stored[0].slot && stored[0].due === day && stored[1].estimate === 45);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1440, height: 1000 });
  for (const id of [a.id, b.id]) await post({ action: "remove", id });
  console.log("PASS 时段单项安排、冲突、含间隔试排、整批挪动、移动重读、真实 ICS 下载、取消保留工时和截止日");
};
