"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");

/**
 * @param {object} ui 首用物料试算窗口、筛选后的分组与交互助手。
 * @returns {Promise<void>} 挂起一轮真实试算并核对中止事件，另一次正常复验仅下载匹配组。只读不写行。
 */
module.exports = async function groupedReport({ page, panel, click, button, fill, width }) {
  const keyword = panel.getByLabel("查找分组");
  const partial = button("复验并仅下载匹配组（1）",panel);
  let downloads = 0;
  /** @returns {void} 记录交付次数，不保存下载参数。 */
  function increment() { downloads++; }
  page.on("download",increment);
  const resume = Promise.withResolvers();
  await page.route("**/api/data/analysis/report",async route => {
    await resume.promise;
    await route.continue().catch(() => {});
  },{times:1});
  const start = page.waitForRequest(req => req.url().endsWith("/api/data/analysis/report"));
  try {
    await click(partial);
    const request = await start;
    const aborted = page.waitForEvent("requestfailed", req => req === request);
    await fill(keyword,"已复核");
    await panel.getByText(/匹配范围已调整/).waitFor();
    resume.resolve();
    await aborted;
    assert.match(request.failure()?.errorText || "",/ABORTED/);
    assert.equal(downloads,0);
  } finally { resume.resolve(); }
  const pending = page.waitForEvent("download");
  await click(partial);
  const file = await pending;
  const csv = await fs.readFile(await file.path(),"utf8");
  assert(file.suggestedFilename().endsWith("-groups.csv"));
  assert.equal(csv.trim().split("\r\n").length,2);
  assert(csv.includes("已复核") && !csv.includes("待复核") && !csv.includes('"合计"') && !csv.includes("支架"));
  assert.equal(downloads,1);
  page.off("download",increment);
  assert(await panel.locator(".report").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  console.log("PASS 匹配组切换实际 ABORTED 零交付，重验只下载已复核组，不带全局合计或其他组",width);
};
