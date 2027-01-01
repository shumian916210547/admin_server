"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

/**
 * @param {object} ctx 隔离实例的登录客户端 admin、异租户 other、api 方法、真实首页 page、desk 定位器及工作台 url。
 * @returns {Promise<void>} 通过真实 BFF 造两条合成数据，用浏览器记工并下载，失败抛断言；临时库统一回收。
 */
module.exports = async function verifyJournal({ admin, other, api, page, desk, url }) {
  /** @param {object} [user] 已登录合成身份。@returns {Promise<object>} 只读工作台。 */
  const read = async (user = admin) => (await api(user, url)).data;
  /** @param {object} cmd 工作台命令。@param {number} [status] 期望值。@param {object} [user] 合成身份。@returns {Promise<object>} 校验响应，成功写入测试库。 */
  async function save(cmd, status = 200, user = admin) {
    const result = await api(user, url, { method: "POST", body: { revision: (await read(user)).revision, ...cmd } });
    assert.equal(result.status, status, cmd.action);
    return result.data;
  }
  for (const title of ["=核对", "归档"]) await save({ action: "add", task: { title, due: "", page: null, priority: "normal" } });
  const [a, b] = (await read()).tasks;
  const old = await save({ action: "effort", id: a.id, estimate: 90, spent: 60 });
  const day = "2027-01-01", date = "2026-12-31";
  const input = { action: "journal", operation: "set", day, id: a.id, minutes: 15 };
  await save(input, 404, other);
  await save({ ...input, day: "2027-02-29" }, 400);
  await page.reload();
  await desk.getByRole("button", { name: "记工簿" }).click();
  const dialog = page.getByRole("dialog", { name: "记工簿" });
  /** @param {string} name 唯一按钮标题。@returns {Promise<void>} 在实际对话框内点击。 */
  const click = name => dialog.getByRole("button", { name, exact: true }).click();
  /** @returns {Promise<void>} 同意本次合成记工操作。 */
  const confirm = () => page.locator(".el-message-box").getByRole("button", { name: "确认", exact: true }).click();
  await dialog.getByLabel("记工日期").fill(day);
  await dialog.getByLabel("记工分钟").fill("25");
  await click("从未分配划入");
  await dialog.getByText(/累计 60 分钟 · 未分配 35/).waitFor();
  await save({ ...input, revision: old.revision }, 409);
  await save({ action: "effort", id: a.id, estimate: 40, spent: 5 }, 400);
  await dialog.getByLabel("记工分钟").fill("30");
  await click("更新当日实耗");
  await confirm();
  await dialog.getByText(/累计 65 分钟/).waitFor();
  await click("移记到其他日期或事项");
  await dialog.getByLabel("移记目标事项").selectOption(b.id);
  await dialog.getByLabel("目标工作日").fill(date);
  await click("移记已存分钟");
  await confirm();
  await dialog.getByText(/归档 · 累计 30 分钟/).waitFor();
  const fresh = await read();
  assert.equal(fresh.tasks[0].spent, 35);
  assert.deepEqual(fresh.tasks[1].journal, { [date]: 30 });
  await page.reload();
  await desk.getByRole("button", { name: "记工簿" }).click();
  await dialog.getByLabel("记工日期").fill(day);
  await dialog.getByLabel("记工分钟").fill("15");
  await click("新增日记录");
  await dialog.getByText(/累计 50 分钟/).waitFor();
  await click("工时周报");
  await dialog.getByText(/本周已记 45 分钟/).waitFor();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 930 });
    assert(await dialog.locator(".journal").evaluate(el => el.scrollWidth <= el.clientWidth + 2));
    if (process.env.ADMIN_TEST_SCREENSHOTS) await dialog.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, "journal-" + width + ".png") });
  }
  const download = page.waitForEvent("download");
  await click("下载本周记工明细 CSV");
  await confirm();
  const csv = await fs.readFile(await (await download).path(), "utf8");
  assert(csv.includes("'=核对") && csv.includes("归档") && !csv.includes(a.id));
  assert.equal(csv.split("\r\n").length, 3);
  await click("每日记工");
  await click("撤销当日记工");
  await confirm();
  await dialog.getByText(/累计 35 分钟/).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1440, height: 1000 });
  for (const id of [a.id, b.id]) await save({ action: "remove", id });
  assert.deepEqual((await read()).tasks, []);
  console.log("PASS 记工簿真实登录、划入与修改、跨日跨事项移记、重载、双宽度周报、CSV、撤销及旧总数保护");
};
