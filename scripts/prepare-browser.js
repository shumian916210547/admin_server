"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");

/**
 * @param {object} ui 已用管理界面建好的台账、视口与 Playwright 交互助手。
 * @returns {Promise<void>} 从含错位、重复、空格与本地日期的原始表格验证实际投影、恢复和提交回执。
 */
module.exports = async function prepareBrowser({ page, width, click, fill, button, dialog, press }) {
  await click(button("导入与质量"));
  const panel = dialog();
  /** @param {string} name 可见按钮。 @returns {Promise<void>} 只按精确名称操作。 */
  const act = (name) => click(button(name, panel));
  const org = panel.getByLabel("导入所属组织");
  await org.selectOption(await org.locator("option").filter({ hasText: "物料中心" }).getAttribute("value"));
  const observed = [];
  /** @param {object} req 浏览器发出的导入命令。 @returns {void} 不记录请求头或令牌。 */
  function observe(req) {
    if (req.url().endsWith("/api/intake")) observed.push(req.postDataJSON());
  }
  page.on("request", observe);
  await panel.getByLabel("CSV 分隔符").selectOption(";");
  await panel.locator('input[type="file"]').setInputFiles({
    name: "fields.csv", mimeType: "text/csv",
    buffer: Buffer.from("名称;库存;状态;更新日期\n０７;12.5%;S;20270101\n8;(2.50);S;20270102\n9;0;T;20270103"),
  });
  await act("修正草稿");
  await click(panel.getByText("本批列检查", { exact: true }));
  await panel.getByLabel("检查源列").selectOption({ label: "状态" });
  await panel.getByText("本批 3 条 · 非空不同值 2 种 · 重复 1 组").waitFor();
  await act("重复组 1 第 2 条");
  assert(await panel.getByLabel("修正状态").evaluate(el => el === document.activeElement));
  await click(panel.getByText("批量整理草稿", { exact: true }));
  const staging = panel.locator(".prepare");
  const modeSelect = staging.getByLabel("整理方式");
  await modeSelect.selectOption("ascii");
  await act("应用整理（1 格）");
  await modeSelect.selectOption("pad");
  await fill(staging.getByLabel("编码宽度"), "4");
  await click(staging.getByText("选择应用行（3/3）"));
  await staging.getByRole("checkbox", { name: "跳过原数据行 3" }).check();
  await act("应用整理（2 格）");
  assert.equal(await panel.getByLabel("修正名称").inputValue(), "0008");
  await act("还原原格 名称");
  assert.equal(await panel.getByLabel("修正名称").inputValue(), "8");
  await act("撤销上一步");
  await modeSelect.selectOption("join");
  await staging.getByLabel("附加来源").selectOption({ label: "状态" });
  await act("应用整理（3 格）");
  for (const mode of ["percent", "negative", "date"]) {
    await modeSelect.selectOption(mode);
    await act(mode === "date" ? "应用整理（3 格）" : "应用整理（1 格）");
  }
  assert.equal(observed.length, 0);
  await act("检查本批");
  await panel.getByText(/预检通过 3 条/).waitFor();
  assert.equal(observed.length, 1);
  assert.equal(observed[0].action, "preview");
  assert.deepEqual(observed[0].cells, [["0007-S", "0.125", "S", "2027-01-01"],
    ["0008-S", "-2.5", "S", "2027-01-02"], ["9-T", "0", "T", "2027-01-03"]]);
  assert(await panel.locator(".intake").evaluate(el => el.scrollWidth <= el.clientWidth + 2));
  if (process.env.ADMIN_TEST_SCREENSHOTS) {
    await panel.getByRole("region", { name: "预检通过的实际值" }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, "inbound-" + width + ".png") });
  }
  console.log("PASS 分号文件、列检查和重复定位、选择性补零、还原原格及撤销、拼接、会计数与八位日期，零后台写入并验证预检投影", width);
  await act("清空输入");
  await panel.getByLabel("CSV 分隔符").selectOption(",");
  assert.equal(await button("确认新增 3 条", panel).count(), 0);
  observed.length = 0;
  await fill(panel.getByLabel("源数据"), "名称\t库存\t状态\t更新日期\t忽略\n新带/N\t1,200.50\t\t2024/2/29\t不上传1\n" +
    "新夹\t0\t\t2026年1月1日\t不上传2\n新夹\t0\t\t2026年1月1日\t不上传3\n新座\t-1,005\tD\t2026.1.2\t不上传4");
  await act("解析粘贴表格");
  await act("修正草稿");
  await click(panel.getByText("批量整理草稿", { exact: true }));
  const controls = panel.locator(".prepare");
  const mode = controls.getByLabel("整理方式");
  const column = controls.getByLabel("整理源列");
  const list = controls.getByLabel("拟整理明细");
  /** @param {number} count 可见的实际格数。 @returns {Promise<void>} 只应用已列出的改动。 */
  async function apply(count) {
    await button("应用整理（" + count + " 格）", controls).waitFor();
    assert.equal(await list.locator("li").count(), count);
    await act("应用整理（" + count + " 格）");
  }
  await mode.selectOption("split");
  await column.selectOption({ label: "名称" });
  await controls.getByLabel("分列目标").selectOption({ label: "状态" });
  await controls.getByText("未处理，请核对原数据行 2、3、4").waitFor();
  await apply(2);
  await mode.selectOption("carry");
  await column.selectOption({ label: "状态" });
  await apply(2);
  await mode.selectOption("map");
  await column.selectOption({ label: "状态" });
  await fill(controls.getByLabel("对照表", { exact: true }), "N\t待核\nN\t退货");
  await controls.getByText(/原值不可重复/).waitFor();
  assert.equal(await controls.getByRole("button").count(), 0);
  await fill(controls.getByLabel("对照表", { exact: true }), "N\t待核\nD\t退货");
  await apply(4);
  await mode.selectOption("date");
  assert.equal(await column.locator("option").count(), 1);
  await apply(4);
  await mode.selectOption("grouped");
  assert.equal(await column.locator("option").count(), 1);
  await list.getByText(/1200.50/).waitFor();
  await list.scrollIntoViewIfNeeded();
  assert(await panel.locator(".intake").evaluate((box) => box.scrollWidth <= box.clientWidth + 2));
  if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, "prepare-" + width + ".png") });
  await apply(2);
  await mode.selectOption("repeat");
  await list.getByText(/第 3 条.*第 2 条重复/).waitFor();
  await act("应用整理（1 行）");
  await panel.getByText(/本批 3 条 · 暂缓 1 条/).waitFor();
  await act("撤销上一步");
  await panel.getByText(/本批 4 条 · 暂缓 0 条/).waitFor();
  await act("撤销上一步");
  await act("重做上一步");
  await act("重做上一步");
  await panel.getByText(/本批 3 条 · 暂缓 1 条/).waitFor();
  await act("撤销上一步");
  const manual = panel.getByLabel("修正状态");
  const status = await manual.inputValue();
  await fill(manual, "人工复核");
  assert(await button("重做上一步", panel).isDisabled());
  await act("撤销上一步");
  assert.equal(await manual.inputValue(), status);
  await act("应用整理（1 行）");
  assert(await button("重做上一步", panel).isDisabled());
  assert.equal(observed.length, 0);
  await act("检查本批");
  await panel.getByText(/预检通过 3 条/).waitFor();
  assert.equal(observed.length, 1);
  assert.deepEqual(observed[0].cells, [["新带", "1200.50", "待核", "2024-02-29"],
    ["新夹", "0", "待核", "2026-01-01"], ["新座", "-1005", "退货", "2026-01-02"]]);
  console.log("PASS 合并格下填、字面转码、防错分列、真实日期、英文分组数字与重复暂缓；撤销和重做两步，整理时零导入请求，预检只有三行四列");
  await panel.locator('input[type="file"]').setInputFiles({ name: "bad.csv", mimeType: "text/csv", buffer: Buffer.from("名称,状态\n错列") });
  await panel.getByText(/仍保留上一批草稿/).waitFor();
  assert.equal(await button("确认新增 3 条", panel).count(), 0);
  assert.equal(observed.length, 1);
  await act("检查本批");
  await panel.getByText(/预检通过 3 条/).waitFor();
  assert.deepEqual(observed[1].cells, observed[0].cells);
  await act("确认新增 3 条");
  await click(button("确认执行", page.locator(".el-message-box")));
  await panel.getByText("已入账 · 3 条").waitFor();
  const refs = panel.locator(".receipt code");
  assert.equal(new Set(await refs.allTextContents()).size, 3);
  assert.deepEqual(await panel.locator(".receipt p").evaluateAll((ps) => ps.slice(1).map((p) => p.textContent.split(" · ")[0])), ["原数据行 1", "原数据行 2", "原数据行 4"]);
  assert.equal(observed.filter((body) => body.action === "commit").length, 1);
  assert(!JSON.stringify(observed).includes("不上传"));
  page.off("request", observe);
  await press("Escape");
  await panel.waitFor({ state: "hidden" });
  await page.getByText(/共\s*6\s*条/).first().waitFor();
  const table = page.locator(".common-table__data .el-table__row");
  assert.equal(await table.filter({ hasText: "新夹" }).count(), 1);
  await table.filter({ hasText: "新座" }).getByText("-1005", { exact: true }).first().waitFor();
  console.log("PASS CSV 损坏保留原草稿并撤销旧票，重验投影相同；实际确认一次回执 1、2、4，忽略列不上传，刷新后恰有一条新夹和负数库存");
};
