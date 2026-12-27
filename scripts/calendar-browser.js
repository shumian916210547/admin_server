"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

/** @param {object} ui 首用场景的只读账号及交互助手。 @returns {Promise<void>} 试算、授权导出、参数错误恢复。只下载临时文件。 */
async function material({ page, width, click, fill, button, dialog, press }) {
  await click(button("经营试算"));
  const panel = dialog();
  const cells = panel.locator(".report__totals strong");
  const mode = panel.getByLabel("试算方式");
  await panel.getByLabel("试算分组").selectOption("status");
  await mode.selectOption("aging");
  await panel.getByLabel("第一日期列").selectOption("updatedOn");
  await panel.getByLabel("第二数值列").selectOption("stock");
  const dateCount = await panel.getByLabel("第一日期列").locator("option").count();
  assert.equal(await mode.locator('option[value="load"]').evaluate((option) => option.disabled), dateCount < 2, "双日期可用条件");
  for (const [id, expected] of [["aging", ["0","15","0","0"]], ["forecast", ["15","0","0","0"]], ["change", ["15","无基数","无基数","无基数"]]]) {
    await mode.selectOption(id);
    await fill(panel.getByLabel("核算日期"), "2026-12-28");
    assert.equal(await cells.count(), 0);
    await click(button("按当前查询试算", panel));
    await cells.first().waitFor();
    assert.deepEqual(await cells.allTextContents(), expected);
    assert.equal(await panel.locator("article").count(), 2);
    const size = await panel.locator(".report").evaluate((box) => [box.scrollWidth, box.clientWidth]);
    assert(size[0] <= size[1] + 2, "试算面板横向溢出 " + size.join("/"));
  }
  await fill(panel.getByLabel("每期天数"), "0");
  await click(button("按当前查询试算", panel));
  await panel.getByText(/窗口天数必须/).waitFor();
  await fill(panel.getByLabel("每期天数"), "2");
  await click(button("按当前查询试算", panel));
  await cells.first().waitFor();
  assert.deepEqual(await cells.allTextContents(), ["无基数","15","无基数","无基数"]);
  await cells.first().evaluate((el) => el.scrollIntoView({ block: "center" }));
  if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `period-${width}.png`) });
  const file = page.waitForEvent("download");
  await click(button("复验并下载汇总", panel));
  const csv = await fs.readFile(await (await file).path(), "utf8");
  assert(csv.includes("2026-12-28 UTC") && csv.includes("2 天") && csv.includes("已复核") && !csv.includes("螺母"));
  await press("Escape");
  await panel.waitFor({ state: "hidden" });
  console.log("PASS 只读账龄、资金计划、期间对比，基数缺席、零日拒绝后纠正与双分组复验 CSV", width);
}

/** @param {object} ctx 两租户、临时表和 Chromium，需隔离集群。 @returns {Promise<void>} 写入四条日期夹具，核查权限、跨年排程与重新分组。 */
async function dates({ className, company, admin, other, api, page }) {
  const Parse = require("parse/node");
  const master = { useMasterKey: true };
  const schema = await new Parse.Query("Schema").equalTo("company", company).equalTo("name", className).first(master);
  const fields = schema.get("fields");
  const date = { type: "Date", isTable: true, isFilter: true, editComponent: "ElDatePicker" };
  await schema.save({ fields: { ...fields, at: { ...date, chineseName: "承诺" }, finish: { ...date, chineseName: "办结" },
    active: { type: "Boolean", isTable: true, chineseName: "类别", editComponent: "ElSwitch" } } }, master);
  const name = "年末工单";
  const records = [];
  for (const [at, finish, active, amount] of [
    ["2026-12-29", "2027-01-01", true, 1], ["2026-12-30", "2026-12-30", true, 2],
    ["2026-12-31", null, false, 3], ["2027-01-02", "2027-01-04", false, 4],
  ]) records.push(await new Parse.Object(className).save({ name, company, at: new Date(at),
    ...(finish ? { finish: new Date(finish) } : {}), active, amount }, master));
  const endpoint = "/api/data/analysis/report";
  const filters = [{ field: "name", operator: "equalTo", value: name }];
  const body = { className, mode: "load", key: "at", second: "finish", group: "active", day: "2027-01-01", span: 4, filters };
  /** @param {object} client 临时会话。 @param {object} patch 报表覆盖参数。 @param {boolean} csrf 是否传令牌。 @returns {Promise<object>} HTTP 应答。 */
  const send = (client, patch = {}, csrf = true) => api(client, endpoint, { method: "POST", body: { ...body, ...patch }, csrf });
  assert.equal((await send({})).status, 401);
  assert.equal((await send(admin, {}, false)).status, 403);
  assert.equal((await send(other)).status, 404);
  for (const patch of [{ key: "company" }, { second: "amount" }, { day: "2026-02-29" }, { span: 367 }, { group: "finish" }]) {
    assert.equal((await send(admin, patch)).status, 400);
  }
  const summary = await send(admin);
  assert.deepEqual(summary.data.total, { count: 4, missing: 1, invalid: 1, samples: 2, outputs: [4, 5, 2, 1] });
  assert(!JSON.stringify(summary.data).includes(name));
  await page.goto(process.env.PUBLIC_ORIGIN + "/business/rows");
  const form = page.locator(".common-table__filters");
  await form.getByPlaceholder("请输入名称", { exact: true }).fill(name);
  await form.getByRole("button", { name: "查询", exact: true }).click();
  await page.getByText(/共\s*4\s*条/).first().waitFor();
  await page.getByRole("button", { name: "经营试算" }).click();
  const panel = page.locator(".el-dialog:visible");
  const cells = panel.locator(".report__totals strong");
  await panel.getByLabel("试算分组").selectOption("active");
  for (const [mode, expected] of [["cycle", [5 / 3, 2, 3, 3]], ["punctual", [1,1,1,1]], ["change", [3,3,0,0]], ["load", [4,5,2,1]]]) {
    await panel.getByLabel("试算方式").selectOption(mode);
    await panel.getByLabel("第一日期列").selectOption("at");
    if (mode !== "change") await panel.getByLabel("第二日期列").selectOption("finish");
    if (mode !== "cycle") await panel.getByLabel("核算日期").fill(body.day);
    if (mode === "load" || mode === "change") await panel.getByLabel("每期天数").fill(mode === "change" ? "2" : "4");
    await panel.getByRole("button", { name: "按当前查询试算" }).click();
    await cells.first().waitFor();
    assert.deepEqual(await cells.allTextContents(), expected.map(String));
  }
  // 复制相同的授权行后移除旧夹具，汇总不变但组顺序翻转。
  const prior = await send(admin);
  const replacement = await new Parse.Object(className).save({ name, company, at: new Date("2026-12-29"), finish: new Date("2027-01-01"), active: true, amount: 1 }, master);
  await records[0].destroy(master);
  const next = await send(admin);
  assert.notEqual(prior.data.groups[0].label, next.data.groups[0].label);
  const file = page.waitForEvent("download");
  await panel.getByRole("button", { name: "复验并下载汇总" }).click();
  assert((await fs.readFile(await (await file).path(), "utf8")).includes("单日峰值"));
  await replacement.save({ finish: new Date("2026-12-30") }, master);
  await panel.getByRole("button", { name: "复验并下载汇总" }).click();
  await panel.getByText(/数据已变动/).waitFor();
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  const hidden = { ...date, isTable: false };
  await schema.save({ fields: { ...schema.get("fields"), finish: hidden, name: { ...fields.name, editComponent: "ElInputPassword" } } }, master);
  assert.equal((await send(admin, { filters: [] })).status, 400);
  assert.equal((await send(admin, { second: "amount", mode: "change" })).status, 400);
  const blocked = await api(admin, "/api/data/analysis/snapshot", { method: "POST", body: { className, columns: ["name"] } });
  assert.equal(blocked.status, 400);
  await schema.save({ fields }, master);
  console.log("PASS 真实跨年排程 [4,5,2,1]、周期、履约四态、两期相等，跨企、CSRF、隐藏及掩码过滤拒绝，组重排可下载而真实变动阻断");
}
module.exports = { dates, material };
