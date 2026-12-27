"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

/**
 * @param {object} ui 首用页面只读成员、宽度和交互助手。
 * @returns {Promise<void>} 按真实库存 0、3、12 计算补货和实际下载，不写入业务表。
 */
async function material({ page, width, click, fill, button, dialog, press }) {
  await click(button("经营试算"));
  const panel = dialog();
  await panel.getByLabel("试算分组").selectOption("status");
  await fill(panel.getByLabel("补货警戒"), "5");
  await fill(panel.getByLabel("目标数量"), "10");
  await fill(panel.getByLabel("每包数量"), "4");
  await click(button("按当前查询试算", panel));
  await panel.getByText(/授权 3 行 · 参与 3 行/).waitFor();
  const cells = panel.locator(".report__totals strong");
  assert.deepEqual(await cells.allTextContents(), ["2", "17", "20", "3"]);
  assert.equal(await panel.locator("article").count(), 2);
  assert(await panel.evaluate((box) => box.scrollWidth <= box.clientWidth + 2));
  await cells.first().evaluate((el) => el.scrollIntoView({ block: "center" }));
  if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `report-${width}.png`) });
  await fill(panel.getByLabel("查找分组"), "待复核");
  assert.equal(await panel.locator("article").count(), 1);
  const file = page.waitForEvent("download");
  await click(button("复验并下载汇总", panel));
  const csv = await fs.readFile(await (await file).path(), "utf8");
  assert(csv.includes("待复核") && csv.includes("已复核") && !csv.includes("垫片") && csv.includes('"20"'));
  if (process.env.ADMIN_TEST_RUNRATE === "1") {
    await require("./report-groups-browser")({ panel, page, click, button, fill, width });
  }
  await fill(panel.getByLabel("每包数量"), "0");
  assert.equal(await cells.count(), 0);
  await click(button("按当前查询试算", panel));
  await panel.getByText(/每包数量必须大于零/).waitFor();
  await press("Escape");
  await panel.waitFor({ state: "hidden" });
  console.log("PASS 只读物料按状态分组，待补 2 行、缺口 17、整包 20、余量 3。下载含合计与两组，无明细。参数变化清空旧结果");
}

/**
 * @param {object} ctx 隔离动态页、企业、管理员与另一租户的会话和 HTTP 助手。
 * @returns {Promise<void>} 临时表造 2000 个配对数值，验证权限、精度、旧快照和容量边界。数据库随测试回收。
 */
async function capacity({ className, company, admin, other, api, page }) {
  const Parse = require("parse/node");
  const master = { useMasterKey: true };
  const metadata = await new Parse.Query("Schema").equalTo("company", company).equalTo("name", className).first(master);
  await metadata.save({ fields: { ...metadata.get("fields"),
    basis: { type: "Number", chineseName: "计划", isTable: true, isFilter: true, editComponent: "ElInputNumber" },
  } }, master);
  const name = "试算边界";
  const rows = Array.from({ length: 2000 }, (_, index) =>
    new Parse.Object(className).set({ name, company, amount: index % 2 ? 2 : 6, basis: 4 }));
  await Parse.Object.saveAll(rows, { ...master, batchSize: 50 });
  const endpoint = "/api/data/analysis/report";
  const filters = [{ field: "name", operator: "equalTo", value: name }];
  const base = { className, filters, key: "amount", group: null };
  const pair = { ...base, mode: "gap", second: "basis" };
  /** @param {object} client 临时登录。 @param {object} body 已选计算。 @param {boolean} csrf 是否带令牌。 @returns {Promise<object>} 真实响应。 */
  const run = (client, body, csrf = true) => api(client, endpoint, { method: "POST", body, csrf });
  assert.equal((await run({}, pair)).status, 401);
  assert.equal((await run(admin, pair, false)).status, 403);
  assert.equal((await run(other, pair)).status, 404);
  assert.equal((await run(admin, { ...pair, className: "_User" })).status, 403);
  for (const patch of [{ second: "name" }, { key: "company" }, { group: "amount" }, { report: true }, { limit: 9999 }]) {
    assert.equal((await run(admin, { ...pair, ...patch })).status, 400);
  }
  const ordinary = await api(admin, "/api/data/query", { method: "POST", body: { className, filters, limit: 2000, report: true } });
  assert.equal(ordinary.data.data.length, 500);
  const compact = await run(admin, pair);
  assert.equal(compact.status, 200);
  assert.equal(compact.response.headers.get("cache-control"), "no-store");
  assert(!JSON.stringify(compact.data).includes(name));
  assert.deepEqual(compact.data.total, { count: 2000, samples: 2000, missing: 0, invalid: 0, outputs: [1000, 2000, 2000, 0] });
  assert.deepEqual((await run(admin, { ...base, mode: "supply", floor: 3, target: 7, pack: 2 })).data.total.outputs,
    [1000, 5000, 6000, 1000]);
  console.log("PASS 授权汇总 2000 行均参与，普通查询伪造选项仍只读 500 行，拒绝跨企、平台、CSRF、错列和超范围。汇总响应字节", Buffer.byteLength(JSON.stringify(compact.data)));
  await page.goto(process.env.PUBLIC_ORIGIN + "/business/rows");
  const form = page.locator(".common-table__filters");
  await form.getByPlaceholder("请输入名称", { exact: true }).fill(name);
  await form.getByRole("button", { name: "查询", exact: true }).click();
  await page.getByText(/共\s*2000\s*条/).first().waitFor();
  await page.getByRole("button", { name: "经营试算" }).click();
  const panel = page.locator(".el-dialog:visible");
  const cells = panel.locator(".report__totals strong");
  for (const [mode, expected] of [["gap", ["1000","2000","2000","0"]], ["value", ["8000","32000"]],
    ["ratio", ["8000","8000","100"]],
    ["gross",["8000","8000","0","0","1000"]],["fill",["1000","8000","6000","75"]],["accuracy",["0","4000","2","50"]],
    ["weighted", ["8000","4"]]]) {
    await panel.getByLabel("试算方式").selectOption(mode);
    await panel.getByLabel("第一数值列").selectOption("amount");
    await panel.getByLabel("第二数值列").selectOption("basis");
    await panel.getByRole("button", { name: "按当前查询试算" }).click();
    await cells.first().waitFor();
    assert.deepEqual(await cells.allTextContents(), expected);
  }
  console.log("PASS 两千行合计损益为零仍识别 1000 亏损行，整体达成率 100% 时订单满足率为 75%，预测净差零而 WAPE 为 50%");
  await rows[0].save({ basis: 5 }, master);
  await panel.getByRole("button", { name: "复验并下载汇总" }).click();
  await panel.getByText(/数据已变动/).waitFor();
  assert.equal(await cells.first().textContent(), "8001");
  await new Parse.Object(className).save({ name, company, amount: 1, basis: 1 }, master);
  const over = await run(admin, pair);
  assert.equal(over.status, 422);
  assert.equal(over.data, undefined);
  await page.keyboard.press("Escape");
  console.log("PASS 2000 行浏览器计划差额、行积金额、整体达成率与加权均值，权重变化阻断旧汇总，2001 行拒绝截断");
  await panel.waitFor({ state: "hidden" });
  const label = "规则配对样本";
  await Parse.Object.saveAll([[0, 0], [3, 2], [1, 5]].map(([amount, basis]) =>
    new Parse.Object(className).set({ company, name: label, amount, basis })), master);
  await form.getByPlaceholder("请输入名称", { exact: true }).fill(label);
  await form.getByRole("button", { name: "查询", exact: true }).click();
  await page.getByText(/共\s*3\s*条/).first().waitFor();
  await page.getByRole("button", { name: "导入与质量" }).click();
  const quality = page.getByRole("dialog", { name: "导入与质量" });
  await quality.getByRole("button", { name: "企业规则" }).click();
  await quality.getByRole("button", { name: "添加规则" }).click();
  await quality.getByLabel("规则字段").last().selectOption("amount");
  await quality.getByLabel("检查方式").last().selectOption("ceiling");
  await quality.getByLabel("关联字段").last().selectOption("basis");
  await quality.getByRole("button", { name: "试算当前查询" }).click();
  await quality.getByText(/不能大于或晚于 basis/).waitFor();
  assert.equal(await quality.getByText(/不能大于或晚于 basis/).count(), 1);
  await quality.getByLabel("检查方式").last().selectOption("different");
  await quality.getByLabel("关联字段").last().selectOption("basis");
  await quality.getByRole("button", { name: "试算当前查询" }).click();
  await quality.getByText(/不能与 basis 相同/).waitFor();
  assert.equal(await quality.getByText(/不能与 basis 相同/).count(), 1);
  await page.keyboard.press("Escape");
  await quality.waitFor({ state: "hidden" });
  console.log("PASS 两数字列浏览器关联试算，0 对 0 确认相同，3 对 2 超计划，1 对 5 合规");
}
module.exports = { material, capacity };
