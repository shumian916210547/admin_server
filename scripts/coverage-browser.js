"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

/**
 * @param {object} ui 首用只读操作员的库存、已核验窗口与浏览器助手。采用零、三库存合成样本。
 * @returns {Promise<void>} 填入本地假设、核对四种业务结论和下载边界。不发送假设，不建立采购或库存写入。
 */
module.exports = async function coverageBrowser({ page, panel, button, click, fill, width }) {
  await click(button("库存保障", panel));
  await panel.getByLabel("标识字段").selectOption({label:"名称"});
  await fill(panel.getByLabel("库存起算日"), "2026-12-31");
  const scenario = panel.getByLabel("测算情景");
  const plan = panel.getByLabel("库存假设");
  const values = "垫片\t1\t1\t0\t1\n螺母\t1\t1\t4\t3\n外部件\t0\t0\t0\t0";
  await fill(plan,values + "\n螺母\t1\t1\t4\t3");
  await panel.getByText(/第 4 行重复/).waitFor();
  await fill(plan,values);
  const table = panel.getByRole("region",{name:"核对结果"});
  /** @param {string} name 名称。 @returns {Promise<string[]>} 全部业务结果列，不含明细按钮。 */
  async function cells(name) {
    const row = table.locator("tbody tr").filter({hasText:name});
    await row.waitFor();
    return (await row.locator("td").allTextContents()).slice(0,-1);
  }
  assert.deepEqual(await cells("垫片"),["垫片","预留不足","0","1","0","1"]);
  assert.equal((await cells("外部件"))[1],"未匹配可见台账");
  await scenario.selectOption("order");
  assert.deepEqual(await cells("螺母"),["螺母","已过下单日","2","2027-01-02","3","2026-12-30"]);
  await scenario.selectOption("transit");
  assert.deepEqual(await cells("螺母"),["螺母","到货前短缺","2027-01-03","1","4","3"]);
  assert.equal((await cells("垫片"))[1],"到货后仍不足");
  await scenario.selectOption("delay");
  await fill(panel.getByLabel("延期天数"),"2");
  assert.deepEqual(await cells("螺母"),["螺母","延期增加缺口","2027-01-05","1","3","2","1"]);
  await fill(panel.getByLabel("筛选核对结果"),"螺母");
  const file = page.waitForEvent("download");
  await click(button("导出核对结果",panel));
  const csv = await fs.readFile(await (await file).path(),"utf8");
  assert(csv.includes("延期 2 天") && csv.includes("2027-01-05") && csv.includes("螺母") && !/垫片|外部件|支架/.test(csv));
  assert(await panel.locator(".check").evaluate(el => el.scrollWidth <= el.clientWidth + 2));
  if (process.env.ADMIN_TEST_SCREENSHOTS) await panel.screenshot({path:path.join(process.env.ADMIN_TEST_SCREENSHOTS,"coverage-" + width + ".png")});
  await click(button("清空假设",panel));
  assert.equal(await plan.inputValue(),"");
  assert.equal(await table.count(),0);
  console.log("PASS 只读预留缺口 1、跨年最迟下单日、到货前缺 1 后余 3、延迟新增缺口 2、限列重验下载",width);
};
