const assert = require("node:assert/strict");
const path = require("node:path");

/**
 * @param {object} context 已登录的合成租户、当前分组明细与窗口宽度。
 * @returns {Promise<void>} 核对检索与组内小计只使用当前来源，不写入或发起新分析请求。断言失败抛出。
 */
module.exports = async function inspect({ page, details, width }) {
  const reads = [];
  /** @param {object} request 浏览器出站请求。 @returns {void} 只记录分析请求方法，不记录业务内容。 */
  function observe(request) {
    if (request.url().includes("/data/analysis")) reads.push(request.method());
  }
  page.on("request",observe);
  try {
    const rows = details.locator("tbody tr");
    await details.getByText("螺母",{exact:true}).waitFor();
    const origin = await rows.filter({hasText:"螺母"}).locator("td").first().textContent();
    await details.getByLabel("明细排序").selectOption({label:"库存"});
    await rows.first().getByText("垫片",{exact:true}).waitFor();
    await details.getByLabel("降序",{exact:true}).check();
    await rows.first().getByText("螺母",{exact:true}).waitFor();
    assert.equal(await rows.first().locator("td").first().textContent(),origin);
    await details.getByLabel("小计字段").selectOption({label:"库存"});
    const state = details.getByRole("status");
    await state.getByText(/有效 2 · 合计 3 · 均值 1.5/).waitFor();
    const field = details.getByLabel("检索本组明细");
    await field.fill("垫片");
    await state.getByText(/有效 1 · 合计 0 · 均值 0/).waitFor();
    assert.equal(await rows.count(),1);
    assert.ok(await details.evaluate(node => node.scrollWidth <= node.clientWidth + 2));
    if (process.env.ADMIN_TEST_SCREENSHOTS) await details.screenshot({path:path.join(process.env.ADMIN_TEST_SCREENSHOTS,"drill-"+width+".png")});
    await field.fill("支架");
    await details.getByText(/本组无匹配记录/).waitFor();
    await state.getByText(/有效 0 · 合计 — · 均值 —/).waitFor();
    assert.equal(await rows.count(),0);
    assert.deepEqual(reads,[]);
  } finally {
    page.off("request",observe);
  }
};
