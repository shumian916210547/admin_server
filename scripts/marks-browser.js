"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

/**
 * @param {object} fixture 已登录的合成租户和两个低余额区间，包含页面、面板、结果行与宽度。
 * @returns {Promise<void>} 从键盘逐项核对并导出需跟进项，确认筛选与标记不外传，断言失败时抛出。
 */
module.exports = async function verifyMarks({page,panel,rows,width}) {
  const date = rows.first().getByText("2026-12-30",{exact:true});
  assert.equal(await date.evaluate(el => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getClientRects().length;
  }),1);
  const read = panel.getByRole("button",{name:"逐项阅读",exact:true});
  await read.focus();
  await page.keyboard.press("Enter");
  const list = panel.getByRole("region",{name:"逐项阅读核对结果"});
  await list.getByText("2026-12-30",{exact:true}).waitFor();
  assert.ok(await list.evaluate(el => el.scrollWidth <= el.clientWidth+1));
  const first = list.getByLabel("标记结果 1");
  await first.focus();
  await page.keyboard.press("ArrowDown");
  await list.getByLabel("标记结果 2").selectOption("已核对");
  await panel.getByText(/已标记 2 项 · 需跟进 1 项/).waitFor();
  const status = panel.getByLabel("按核对标记筛选");
  await status.selectOption("需跟进");
  assert.equal(await list.locator("article").count(),1);
  const filter = panel.getByLabel("筛选核对结果");
  await filter.fill("未恢复");
  await panel.getByText(/无匹配结果/).waitFor();
  await filter.fill("");
  await list.getByText("2027-01-02",{exact:true}).waitFor();
  await list.getByRole("button",{name:"查看 2 行"}).click();
  const dialog = page.getByRole("dialog",{name:"来源明细"});
  await dialog.getByText("本组匹配 2 / 2 行").waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  await list.locator("article").first().scrollIntoViewIfNeeded();
  if (process.env.ADMIN_TEST_SCREENSHOTS) await panel.screenshot({path:path.join(process.env.ADMIN_TEST_SCREENSHOTS,"marks-"+width+".png")});
  const file = page.waitForEvent("download");
  const verify = page.waitForRequest(r => r.url().endsWith("/api/data/analysis/snapshot"));
  await panel.getByRole("button",{name:"导出核对结果"}).click();
  const csv = await fs.readFile(await (await file).path(),"utf8");
  assert(csv.includes("本次标记（非审批）") && csv.includes("需跟进") && csv.includes("2026-12-30") &&
    !csv.includes("已核对") && !csv.includes("2027-01-03"));
  const request = (await verify).postDataJSON();
  assert(request.verifyRevision && !JSON.stringify(request).includes("需跟进"));
  await panel.getByRole("button",{name:"返回结果表"}).click();
  await rows.getByText("需跟进",{exact:true}).waitFor();
  await status.selectOption("已核对");
  await rows.getByText("截至末日未恢复",{exact:true}).waitFor();
  console.log("PASS 日期单行、键盘逐项阅读无横溢、核对标记和搜索交集、原行可查、复验仅交付跟进项且未上传标记",width);
};
