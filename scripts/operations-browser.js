"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

/**
 * @param {object} context 隔离集群业务表 className、测试企业 company、登录管理员 page。
 * @returns {Promise<void>} 写测试投影并用真实入口核算和下载，失败抛错，临时数据随集群回收。
 */
module.exports = async function verifyOperations({ className, company, page }) {
  const Parse = require("parse/node");
  const master = { useMasterKey: true };
  const metadata = await new Parse.Query("Schema").equalTo("company", company).equalTo("name", className).first(master);
  await metadata.save({ fields: { ...metadata.get("fields"),
    active: { type: "Boolean", chineseName: "在售", isTable: true, isFilter: false, editComponent: "ElSwitch" },
    basis: { type: "Number", chineseName: "基数", isTable: true, isFilter: true, editComponent: "ElInputNumber" },
  } }, master);
  const name = "运营核算";
  const rows = Array.from({ length: 2000 }, (_, i) =>
    new Parse.Object(className).set({ name, company, amount: i % 2 ? 2 : 6, basis: 4, active: Boolean(i % 2) }));
  await Parse.Object.saveAll(rows, { ...master, batchSize: 50 });
  await page.goto(process.env.PUBLIC_ORIGIN + "/business/rows");
  const form = page.locator(".common-table__filters");
  await form.getByPlaceholder("请输入名称", { exact: true }).fill(name);
  await form.getByRole("button", { name: "查询", exact: true }).click();
  await page.getByText(/共\s*2000\s*条/).first().waitFor();
  await page.getByRole("button", { name: "经营试算" }).click();
  const panel = page.getByRole("dialog", { name: "经营试算" });
  const cells = panel.locator(".report__totals strong");
  await panel.getByLabel("试算分组").selectOption("active");
  const cases = [
    ["distribution", [2, 2, 2, 6, 6, 6]], ["concentration", [8000, 0.075, 1200, 60]],
    ["flows", [8000, 0, 8000, 8000, 0]], ["specification", [1000, 1000, 0, 50]],
    ["sellThrough", [8000, 8000, 50, 0]], ["inspection", [6000, 4000, 2000, 1000, 666666.6666666666]],
    ["clearance", [0, 2000, 2000, 6000, 75]], ["roundTrip", [2000, 0, 0, 0, 100]],
    ["cartons", [1000, 4000, 3000, 4000]],
  ];
  for (const [mode, expected] of cases) {
    await panel.getByLabel("试算方式").selectOption(mode);
    await panel.getByLabel("第一数值列").selectOption("amount");
    if (await panel.getByLabel("第二数值列").count()) await panel.getByLabel("第二数值列").selectOption("basis");
    if (mode === "specification") {
      await panel.getByLabel("规格下限").fill("3");
      await panel.getByLabel("规格上限").fill("6");
    }
    if (mode === "roundTrip") await panel.getByLabel("绝对容限").fill("2");
    await panel.getByRole("button", { name: "按当前查询试算" }).click();
    await cells.first().waitFor();
    assert.deepEqual(await cells.allTextContents(), expected.map(String), mode);
  }
  await panel.getByText("筛选、排名与图表").click();
  await panel.getByLabel("试算结果排序").selectOption("2");
  await panel.getByLabel("分组显示方式").selectOption("chart");
  assert.equal(await panel.locator(".report__chart").count(), 2);
  await panel.getByRole("button", { name: "改为升序" }).click();
  assert.match(await panel.locator(".report__chart").first().innerText(), /1000/);
  await panel.getByLabel("指标下限").fill("1500");
  assert.equal(await panel.locator(".report__chart").count(), 1);
  const pending = page.waitForEvent("download");
  await panel.getByRole("button", { name: "复验并仅下载匹配组（1）" }).click();
  const csv = await fs.readFile(await (await pending).path(), "utf8");
  assert.equal(csv.split("\r\n").length, 2);
  assert(csv.includes("逐单装箱") && csv.includes('"否"') && !csv.includes('"是"'));
  await panel.getByRole("button", { name: "还原分组范围" }).click();
  await panel.getByLabel("分组显示方式").selectOption("table");
  await page.setViewportSize({ width: 390, height: 920 });
  const table = panel.getByRole("region", { name: "分组指标横向表格" });
  await table.focus();
  assert.equal(await table.locator("tbody tr").count(), 2);
  assert(await panel.locator(".report").evaluate(el => el.scrollWidth <= el.clientWidth + 2));
  if (process.env.ADMIN_TEST_SCREENSHOTS) await panel.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, "operations-mobile.png") });
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1440, height: 1000 });
  console.log("PASS 真实动态页 2000 行九类运营测算、指标排序与阈值、条形图、匹配组 CSV、390px 紧凑表");
};
