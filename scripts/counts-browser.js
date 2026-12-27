"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

/**
 * @param {object} ui 首用流程只读操作员的真实业务表、浏览器与核对弹窗。
 * @returns {Promise<void>} 两个库存键下复核分批清单。外部实测数据仅本地处理，核对下载与授权范围。
 */
module.exports = async function counts({ page, panel, button, click, fill, width }) {
  const combined = panel.getByText("同标识分批合计", { exact:true });
  await fill(panel.getByLabel("允许差额"), "0");
  await fill(panel.getByLabel("实测清单"), "垫片\t0.1\n螺母\t2\n垫片\t0.2\n外部件\t5");
  await panel.getByText("重复标识，请核实").waitFor();
  await click(combined);
  await panel.getByText(/全部可比 2 项 · 未参与 1 项 · 盘盈 0.3 · 盘亏 1 · 净差 -0.7/).waitFor();
  const result = panel.getByRole("region", { name:"核对结果" });
  assert.deepEqual((await result.locator("tbody tr").filter({hasText:"垫片"}).locator("td").allTextContents()).slice(0,6),
    ["垫片","超出容差","0","0.3","0.3","1、3"]);
  await click(panel.getByText("差额绝对值优先", { exact:true }));
  await result.locator("tbody tr").first().getByText("螺母").waitFor();
  await fill(panel.getByLabel("筛选核对结果"), "垫片");
  await panel.getByText(/匹配 1 \/ 3 项/).waitFor();
  await panel.getByText(/净差 -0.7/).waitFor();
  const pending = page.waitForEvent("download");
  await click(button("导出核对结果", panel));
  const file = await fs.readFile(await (await pending).path(), "utf8");
  assert(file.includes("分批合计") && file.includes("1、3") && file.includes("0.3"));
  assert(!/螺母|外部件|支架/.test(file));
  assert(await panel.locator(".check").evaluate(el => el.scrollWidth <= el.clientWidth + 2));
  if (process.env.ADMIN_TEST_SCREENSHOTS) await panel.screenshot({path:path.join(process.env.ADMIN_TEST_SCREENSHOTS,"counts-" + width + ".png")});
  await click(combined);
  await panel.getByText("重复标识，请核实").waitFor();
  console.log("PASS 只读分批合计原行 1、3，共计 0.3，净差 -0.7，差异优先、局部下载、恢复逐项核对",width);
};
