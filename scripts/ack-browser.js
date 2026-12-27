"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");

/**
 * @param {object} ui 首用流程隔离管理员、宽度及浏览器操作助手。
 * @returns {Promise<void>} 真实新增已返回 201 后丢弃响应。只从有权列表按同筛选核对，断言失败终止临时库试验。
 */
module.exports = async function ackBrowser({ page, width, click, fill, button, dialog, field, pick, press }) {
  assert.match(process.env.PUBLIC_ORIGIN, /^http:[/][/]127\.0\.0\.1:\d+$/);
  const key = "TEST-ACK-" + width;
  const existing = page.locator(".saved");
  await click(existing.locator("summary"));
  await click(button("清空本页记录", existing));
  await existing.waitFor({ state: "detached" });
  const filters = page.locator(".common-table__filters");
  const name = filters.getByPlaceholder("请输入名称", { exact: true });
  const expand = page.getByRole("button", { name: /^展开筛选/ });
  if (await expand.isVisible()) await click(expand);
  await fill(name, key);
  await fill(filters.getByPlaceholder("请输入库存", { exact: true }), "0");
  /** @returns {Promise<object>} 仅读取本次业务列表请求验证原筛选，不记录请求头和会话。 */
  async function read() {
    const response = await page.waitForResponse(r => r.url().endsWith("/api/data/query") &&
      r.request().postDataJSON()?.className === "MaterialLedger" && r.status() === 200);
    return { body: response.request().postDataJSON(), list: (await response.json()).data };
  }
  const before = read();
  await click(button("查询", filters));
  const prior = await before;
  assert.equal(prior.list.count, 0);
  assert(prior.body.filters.some(f => f.field === "stock" && f.value === 0));
  await click(button("新建"));
  await pick("所属组织", "物料中心");
  for (const [label, value] of [["名称", key], ["状态", "待复核"], ["库存", "0"], ["更新日期", "2026-12-26 10:30:00"]]) {
    await fill(field(label).locator("input"), value);
  }
  await press("Tab");
  const authInterruption = process.env.ADMIN_TEST_AUTH_ACK === "1";
  let writes = 0, committed, code, recovered = 0;
  /** @param {object} request 浏览器请求。 @returns {void} 仅统计该表新增。 */
  function observe(request) {
    if (request.method() === "GET" && request.url().endsWith("/api/auth/session")) recovered++;
    if (request.method() === "POST" && request.url().endsWith("/api/data/MaterialLedger")) writes++;
  }
  page.on("request", observe);
  await page.route("**/api/data/MaterialLedger", async route => {
    try {
      const response = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
      code = response.status();
      committed = (await response.json()).data;
    } finally {
      if (authInterruption) await route.fulfill({status:401,json:{error:{message:"模拟上游认证中断"}}});
      else await route.abort("failed");
    }
  }, { times: 1 });
  await click(button("确认", dialog()));
  await dialog().getByText("新增结果未确认", { exact: true }).waitFor();
  assert.equal(code, 201);
  assert(committed.objectId && committed.updatedAt);
  assert.equal(writes, 1);
  assert.equal(await existing.count(), 0);
  assert.equal(await page.getByText(/已新增记录|操作未完成|新增成功|保存成功/).count(), 0);
  for (const label of ["确认", "保存并继续"]) assert(await button(label, dialog()).isDisabled());
  assert.equal(await field("名称").locator("input").inputValue(), key);
  await fill(field("状态").locator("input"), "另存的草稿");
  await dialog().getByLabel("核对字段").selectOption({ label: "名称" });
  const check = button("核对列表", dialog());
  for (let retry = 1; retry <= 2; retry++) {
    await page.route("**/api/data/query", route => route.abort("failed"), { times: 1 });
    const failed = page.waitForEvent("requestfailed", req => req.url().endsWith("/api/data/query"));
    await click(check);
    await failed;
    await dialog().getByText(/核对未完成/).waitFor();
    assert.equal(writes, 1);
    assert.equal(await field("状态").locator("input").inputValue(), "另存的草稿");
    assert(await button("确认", dialog()).isDisabled());
    assert(await button("保存并继续", dialog()).isDisabled());
  }
  console.log("PASS 连续两次只读核对断网，输入未丢失、两种保存入口仍锁定、写请求一次", width);
  const lookup = read();
  await click(check);
  await dialog().getByText("当前范围匹配 1 条").waitFor();
  const match = await lookup;
  assert.deepEqual(match.body.filters.filter(f => f.field !== "name"), prior.body.filters.filter(f => f.field !== "name"));
  assert(match.body.filters.some(f => f.field === "name" && f.operator === "equalTo" && f.value === key));
  assert.deepEqual(match.body.select, ["updatedAt"]);
  assert.equal(match.list.count, 1);
  assert.equal(match.list.data[0].objectId, committed.objectId);
  assert.equal(match.list.data[0].updatedAt, committed.updatedAt);
  assert.equal(await field("状态").locator("input").inputValue(), "另存的草稿");
  assert.equal(await existing.count(), 0);
  assert(await button("确认", dialog()).isDisabled());
  const panel = dialog().locator(".uncertain");
  assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1));
  if (process.env.ADMIN_TEST_SCREENSHOTS) await dialog().screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, "ack-" + width + ".png") });
  await click(button("取消", dialog()));
  const box = page.locator(".el-message-box");
  await box.getByText(/不会撤销可能已写入/).waitFor();
  await click(button("放弃草稿", box));
  await dialog().waitFor({ state: "hidden" });
  if (await expand.isVisible()) await click(expand);
  const after = read();
  await click(button("查询", filters));
  const current = await after;
  assert.deepEqual(current.body.filters, prior.body.filters);
  assert.equal(current.list.count, 1);
  assert.equal(current.list.data[0].objectId, committed.objectId);
  assert.equal(current.list.data[0].stock, 0);
  await page.locator(".common-table__data").getByText(key, { exact: true }).first().waitFor();
  assert.equal(writes, 1);
  assert.equal(await existing.count(), 0);
  page.off("request", observe);
  if (authInterruption) {
    assert.equal(recovered,1);
    console.log("PASS 真实 201 后模拟上游 401，单次会话恢复未重发，保留草稿，原筛选原标识仅一行", width);
    return;
  }
  console.log("PASS 真实 201 后丢失写入响应，保留输入与后续草稿，重查同筛选同 ID 一行，未记已确认历史，仅一次新增", width);
};
