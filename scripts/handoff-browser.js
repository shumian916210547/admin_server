"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

/**
 * @param {object} ui 由真实界面建立的临时物料表、管理员及各岗位登录入口。
 * @returns {Promise<void>} 贯通同一业务键的入账、送审、改量、退回、再提和下载，不能以列表位置代替记录标识。
 */
module.exports = async function handoff({ admin, width, click, fill, button, dialog, press, field, submit, visit, use }) {
  const key = "TEST-CASE-24";
  const origin = process.env.PUBLIC_ORIGIN;
  /** @param {string} name 当前弹窗内按钮。 @returns {Promise<void>} 等待可操作后点击。 */
  const act = (name) => click(button(name, dialog()));
  /** @returns {Promise<void>} 返回业务表。 */
  async function dismiss() { await press("Escape"); await dialog().waitFor({ state: "hidden" }); }
  /** @param {object} page 所在用户。 @param {string} action 复核命令。 @param {string} [api] 接口。 @returns {Promise<object>} 等待本次实际响应。 */
  function response(page, action, api = "review") {
    return page.waitForResponse((res) => res.url() === origin + "/api/" + api && res.request().postDataJSON()?.action === action);
  }
  /** @param {object} page 操作人。 @param {string} label 操作名字。 @param {string} action 复核命令。
   * @param {number} [status] 要求的状态。 @returns {Promise<object>} 传递实际成功结果。 */
  async function decide(page, label, action, status = 200) {
    const pending = response(page, action);
    await act(label);
    await click(button("确认操作", page.locator(".el-message-box")));
    const result = await pending;
    assert.equal(result.status(), status);
    return (await result.json()).data;
  }
  /** @param {object} page 操作者。 @param {string} tag 场景名。 @returns {Promise<void>} 留存合成样例画面。 */
  async function capture(page, tag) {
    if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, tag + "-" + width + ".png") });
  }
  await click(button("导入与质量"));
  await act("企业规则");
  await act("添加规则");
  await dialog().getByLabel("规则字段").selectOption("stock");
  await dialog().getByLabel("检查方式").selectOption("step");
  await fill(dialog().getByLabel("规则参数"), "12");
  await act("保存企业规则");
  await click(button("确认执行", admin.locator(".el-message-box")));
  await dialog().getByText(/企业规则版本 1/).waitFor();
  await act("批量新增");
  const destination = dialog().getByLabel("导入所属组织");
  await destination.selectOption(await destination.locator("option").filter({ hasText: "物料中心" }).getAttribute("value"));
  await fill(dialog().getByLabel("源数据"), "名称\t库存\t状态\n暂缓物料\t12\t待核\n" + key + "\t25\t待核");
  await act("解析粘贴表格");
  await act("修正草稿");
  await act("暂缓本条");
  await act("检查本批");
  await dialog().getByText(/第 2 条 · 库存 · 应为 12 的整数倍/).waitFor();
  assert.equal(await button("确认新增 1 条").count(), 0);
  await act("定位修正");
  await fill(dialog().getByLabel("修正库存"), "24");
  await act("检查本批");
  await dialog().getByText(/预检通过 1 条/).waitFor();
  await act("确认新增 1 条");
  const committed = response(admin, "commit", "intake");
  await click(button("确认执行", admin.locator(".el-message-box")));
  const receipt = (await (await committed).json()).data;
  assert.equal(receipt.quantity, 1);
  const [rowId] = receipt.rowIds;
  await dialog().getByText("已入账 · 1 条").waitFor();
  await dialog().getByText("原数据行 2 · " + rowId, { exact: true }).waitFor();
  assert.equal(await dialog().locator(".receipt code").count(), 1);
  assert(await dialog().locator(".intake").evaluate((box) => box.scrollWidth <= box.clientWidth + 2));
  await capture(admin, "receipt");
  await dismiss();
  await admin.getByText(/共\s*4\s*条/).first().waitFor();
  await click(button("业务复核"));
  await act("设置");
  await click(dialog().getByLabel("开放本表送审"));
  await act("保存复核设置");
  await click(button("确认操作", admin.locator(".el-message-box")));
  await dialog().getByText(/当前配置版本 1/).waitFor();
  await dismiss();
  console.log("PASS TEST-CASE-24 整包 12，25 拦截后修正为 24，仅第二行入账，回执标识与实际响应一致");
  const reader = await visit("ledger-reader");
  await reader.locator(".common-table__data").getByText(key, { exact: true }).first().waitFor();
  assert.equal(await button("修改").count(), 0);
  // 故意让目标行不在当前列表，防止依靠位置或同名命中。
  const filters = reader.locator(".common-table__filters");
  const input = filters.getByPlaceholder("请输入名称", { exact: true });
  await fill(input, "垫片");
  await click(button("查询", filters));
  await reader.getByText(/共\s*1\s*条/).first().waitFor();
  await click(button("业务复核"));
  await act("发起复核");
  const lookup = dialog().getByLabel("按记录标识定位");
  const note = dialog().getByLabel("复核说明");
  await fill(lookup, rowId);
  await act("读取授权记录");
  await dialog().locator("dd").getByText(key, { exact: true }).waitFor();
  await dialog().locator("dd").getByText("24", { exact: true }).waitFor();
  await fill(note, "请查包装数量");
  await fill(lookup, "no-such-item");
  assert(await button("提交复核", dialog()).isDisabled());
  await fill(lookup, rowId);
  const first = await decide(reader, "提交复核", "submit");
  await dialog().getByText("单号 " + first.id, { exact: true }).waitFor();
  use(admin);
  await click(button("业务复核"));
  await act("查看申请");
  await dialog().locator("dd").getByText(key, { exact: true }).waitFor();
  await fill(dialog().getByLabel("复核说明"), "旧结论不得生效");
  const editor = await visit("ledger-editor");
  const row = editor.locator(".common-table__data .el-table__row").filter({ hasText: key });
  await row.waitFor();
  assert.equal(await row.count(), 1);
  assert.equal(await button("删除", row).count(), 0);
  const restricted = await editor.request.post(origin + "/api/review", {
    headers: { Origin: origin, "X-CSRF-Token": await editor.evaluate(() => sessionStorage.getItem("shumian_admin_csrf")) },
    data: { action: "detail", className: "MaterialLedger", id: first.id },
  });
  assert.equal(restricted.status(), 404);
  assert(!(await restricted.text()).includes("请查包装数量"));
  console.log("PASS 同组织编辑岗位可改数量，不能读取他人的送审说明");
  await click(button("修改", row));
  assert.equal(await field("库存").locator("input").inputValue(), "24");
  await fill(field("库存").locator("input"), "36");
  const update = editor.waitForRequest((req) => req.method() === "PUT" && req.url().includes(rowId));
  await submit();
  await update;
  await row.getByText("36", { exact: true }).first().waitFor();
  await editor.close();
  use(admin);
  await decide(admin, "同意复核", "approved", 409);
  await dialog().getByText(/送审后原记录已更新/).waitFor();
  await act("核对最新变动");
  await dialog().getByText("库存 · 24 → 36", { exact: true }).waitFor();
  assert.equal(await dialog().getByLabel("复核说明").inputValue(), "");
  await fill(dialog().getByLabel("复核说明"), "复查当前包装数量");
  assert(await button("同意复核", dialog()).isDisabled());
  assert(await dialog().locator(".review").evaluate((box) => box.scrollWidth <= box.clientWidth + 2));
  await capture(admin, "delta");
  await decide(admin, "退回申请", "returned");
  await dialog().getByText(/当前条件下暂无记录/).waitFor();
  await dismiss();
  console.log("PASS 范围内只读成员按标识跨筛选送审，第三位编辑者改同一行 24 到 36，旧版批准 409，授权差异与旧结论清空");
  use(reader);
  await act("收件箱");
  await dialog().getByText("复查当前包装数量", { exact: true }).waitFor();
  await act("查看申请");
  await act("按原记录重新送审");
  await dialog().locator("dd").getByText("36", { exact: true }).waitFor();
  assert.equal(await lookup.inputValue(), rowId);
  assert.equal(await note.inputValue(), "");
  await fill(note, "重新提交新数量");
  const fresh = await decide(reader, "提交复核", "submit");
  assert.notEqual(fresh.id, first.id);
  await dialog().getByText("单号 " + fresh.id, { exact: true }).waitFor();
  use(admin);
  await click(button("业务复核"));
  await act("查看申请");
  await dialog().locator("dd").getByText("36", { exact: true }).waitFor();
  await fill(dialog().getByLabel("复核说明"), "包装已核准");
  await decide(admin, "同意复核", "approved");
  await dialog().getByText(/当前条件下暂无记录/).waitFor();
  await dismiss();
  use(reader);
  await act("收件箱");
  const letter = dialog().locator("article").filter({ hasText: fresh.id });
  await letter.getByText("包装已核准", { exact: true }).waitFor();
  await click(button("查看申请", letter));
  await dialog().locator("dd").getByText(key, { exact: true }).waitFor();
  await dialog().getByText("数值核对 · 已同意", { exact: true }).waitFor();
  await dismiss();
  await fill(input, key);
  await click(filters.locator(".el-form-item").filter({ hasText: "名称" }).getByText("精确匹配", { exact: true }));
  await click(button("查询", filters));
  await reader.locator(".common-table__data").getByText(key, { exact: true }).first().waitFor();
  await reader.getByText(/共\s*1\s*条/).first().waitFor();
  await click(reader.getByRole("button", { name: /^个人视图（/ }));
  for (const label of ["所属组织", "更新日期", "状态"]) await click(dialog().getByText(label, { exact: true }));
  await act("仅应用布局");
  await dialog().waitFor({ state: "hidden" });
  await click(button("导出"));
  await dialog().getByText(/已加载 1 条/).waitFor();
  await click(dialog().locator(".el-table__header-wrapper .el-checkbox").first());
  const download = reader.waitForEvent("download");
  await act("确认");
  const csv = await fs.readFile(await (await download).path(), "utf8");
  const lines = csv.trim().replaceAll('"', "").split(/\r?\n/);
  assert.equal(lines.length, 2);
  const columns = lines[0].split(",");
  assert.deepEqual([...columns].sort(), ["名称", "库存"].sort());
  assert.deepEqual(lines[1].split(","), columns.map((name) => name === "库存" ? "36" : key));
  console.log("PASS 原单退回后以同一行当前版本重提，独立单号，操作员收到批准，按键准确导出名称和库存 36 共一条，无过程文本");
  const other = await visit("ledger-other");
  const headers = { Origin: origin, "X-CSRF-Token": await other.evaluate(() => sessionStorage.getItem("shumian_admin_csrf")) };
  for (const [api, spec] of [["data/query", {}], ["review", { action: "source", rowId }], ["review", { action: "detail", id: fresh.id }],
    ["review", { action: "inbox" }], ["intake", { action: "history" }]]) {
    const response = await other.request.post(origin + "/api/" + api, { headers, data: { className: "MaterialLedger", ...spec } });
    assert.equal(response.status(), 403);
    assert(!(await response.text()).includes(key));
  }
  console.log("PASS 未分配岗位不能查询原行、复核来源、已知申请、消息或回执");
  await Promise.all([reader.close(), admin.close(), other.close()]);
};
