"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");

/**
 * @param {object} parameters 本轮合成两企业、工作台接口、已登录页面与定位器。
 * @returns {Promise<void>} 逐次比对持久化版本、选择与未选事项，失败立即中止，成功后清空本人测试任务。
 */
module.exports = async function verifyTaskBatch({ admin, other, api, page, desk, url }) {
  /** @param {object} [who] 合成身份。 @returns {Promise<object>} 本人工作台快照。 */
  const read = async (who = admin) => (await api(who, url)).data;
  let current = await read();
  assert.equal(current.tasks.length, 0);
  assert.equal(current.taskBatch, true);
  /** @param {object} operation 命令。@param {number} [status] 预期状态。 @returns {Promise<void>} 成功时更新期望版本。 */
  async function send(operation, status = 200) {
    const reply = await api(admin, url, { method: "POST", body: { revision: current.revision, ...operation } });
    assert.equal(reply.status, status, operation.action);
    if (status === 200) current = reply.data;
  }
  const due = "2028-02-29";
  for (const title of ["复查出库", "复查盘点", "交给下班", "留存工时", "已交材料", "保留已办"]) {
    await send({ action: "add", task: { title, due, priority: "normal", page: null } });
  }
  const [first, second, third, fourth, fifth, sixth] = current.tasks;
  await send({ action: "effort", id: first.id, estimate: 5, spent: 0 });
  await send({ action: "settle", rows: [fourth, fifth, sixth].map(({ id }) => ({ id })) });
  const batch = { action: "taskBatch", selected: [first.id, second.id], operation: "priority", value: "high" };
  await send({ ...batch, selected: [first.id, first.id] }, 400);
  await send({ ...batch, selected: Array.from({ length: 21 }, (_, i) => String(i)) }, 400);
  await send({ ...batch, selected: [first.id, "missing"] }, 404);
  await send({ ...batch, selected: [first.id, fourth.id] }, 409);
  await send({ ...batch, operation: "route", value: "https://example.invalid" }, 403);
  await send({ ...batch, operation: "estimate", value: true }, 400);
  await send({ ...batch, operation: "removeDone", value: null }, 409);
  await send({ ...batch, userId: "other" }, 400);
  assert.equal((await api(admin, url, { method: "POST", csrf: false, body: { ...batch, revision: current.revision } })).status, 403);
  assert.equal((await api(other, url, { method: "POST", body: { ...batch, revision: (await read(other)).revision } })).status, 404);
  assert.equal((await read(other)).tasks.length, 0);
  assert.deepEqual(await read(), current);
  console.log("PASS 工作台批次拒绝跨企、越权页面、CSRF、混合状态、重复、未知、冒认、21 项及非法用时，版本内容不变");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await desk.getByText("未完成 3", { exact: true }).waitFor();
  const modal = page.getByRole("dialog", { name: "批量整理待办" });
  const picker = modal.getByLabel("批量动作");
  /** @param {string} label 按钮文本。 @returns {object} 批次弹窗内唯一按钮。 */
  const btn = label => modal.getByRole("button", { name: label, exact: true });
  /** @param {string} action 操作。@param {Array<object>} selected 本人任务。@param {number} [width] 记录视口。
   * @returns {Promise<void>} 通过实际按钮预览。预览前后均不改写工作区。 */
  async function preview(action, selected, width) {
    await desk.getByRole("button", { name: "批量整理", exact: true }).click();
    await picker.selectOption(action);
    if (action === "route") await modal.getByLabel("批量关联页面").selectOption({ index: 2 });
    if (action === "estimate") {
      await modal.getByLabel("每项预计分钟").fill("0");
      await modal.getByText("请输入有效分钟数。").waitFor();
      await modal.getByLabel("每项预计分钟").fill("30");
    }
    for (const item of selected) await modal.getByRole("checkbox", { name: "选取" + item.title, exact: true }).check();
    await btn("预览更改").click();
    await modal.getByText("提交前复核 · 已选 " + selected.length + " 项").waitFor();
    assert.equal(await modal.locator(".task-batch__items label").count(), selected.length);
    assert(await modal.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    assert.deepEqual(await read(), current);
    if (width && process.env.ADMIN_TEST_SCREENSHOTS) {
      await modal.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `task-batch-${width}.png`) });
    }
  }
  /** @param {boolean} [remove] 仅删除操作用专门按钮。@returns {Promise<void>} 核验只写入一个新版本。 */
  async function confirm(remove = false) {
    await btn(remove ? "确认永久删除" : "应用所选更改").click();
    await modal.waitFor({ state: "hidden" });
    const next = await read();
    assert.equal(next.revision, current.revision + 1);
    current = next;
  }
  await preview("priority", [first, second], 390);
  await send({ action: "edit", id: third.id, task: { ...third, title: "另一窗口更新" } });
  await btn("应用所选更改").click();
  await modal.getByText(/其他窗口已修改/).waitFor();
  await btn("重新读取并退出").click();
  await modal.waitFor({ state: "hidden" });
  assert.deepEqual(await read(), current);
  await preview("priority", [first, second]);
  await confirm();
  assert.deepEqual(current.tasks.slice(0, 3).map(row => row.priority), ["high", "high", "normal"]);
  await preview("estimate", [first, second]);
  await confirm();
  assert.deepEqual(current.tasks.slice(0, 2).map(row => row.estimate), [30, 30]);
  assert.equal(current.tasks[0].spent, 0);
  await preview("route", [first, second]);
  await confirm();
  assert(current.tasks[0].page && current.tasks[0].page === current.tasks[1].page);
  await preview("unschedule", [first, second]);
  await confirm();
  assert.deepEqual(current.tasks.slice(0, 3).map(row => row.due), ["", "", due]);
  assert.equal(current.tasks[2].title, "另一窗口更新");
  console.log("PASS 390 预览不写、并发改动锁定与重读、两项重要性与估时、重定向和退出排期，保留零实耗与外部变动");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await desk.getByText("已完成 3", { exact: true }).click();
  await preview("reopen", [fourth, fifth], 1440);
  await confirm();
  assert.deepEqual(current.tasks.slice(3).map(row => row.done), [false, false, true]);
  await preview("removeDone", [sixth]);
  await btn("返回调整").click();
  await btn("取消").click();
  await modal.waitFor({ state: "hidden" });
  assert.deepEqual(await read(), current);
  await page.reload();
  await desk.getByText("已完成 1", { exact: true }).click();
  await preview("removeDone", [sixth]);
  await confirm(true);
  assert.deepEqual(current.tasks.map(row => row.id), [first, second, third, fourth, fifth].map(row => row.id));
  assert.equal(current.tasks[0].estimate, 30);
  console.log("PASS 1440 仅重开两项、取消删除无写入，刷新后只删除余下一项已办，其他五项标识正确");
  await send({ action: "settle", rows: current.tasks.map(({ id }) => ({ id })) });
  await send({ action: "clearDone" });
  await page.reload();
  await desk.getByText("未完成 0", { exact: true }).waitFor();
};
