"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");

/**
 * @param {object} ctx 隔离的两个企业、已登录管理页、本人工作台区域与原有同源请求。
 * @returns {Promise<void>} 准备本人测试事项并核对筛选与工时。最后删除本场景的合成事项，失败中止。
 */
module.exports = async function verifyTaskReview({ admin, other, api, page, desk, url }) {
  /** @returns {Promise<object>} 重读本人当前授权工作区及版本。 */
  const read = async () => (await api(admin, url)).data;
  let current = await read();
  assert.equal(current.tasks.length, 0);
  const menu = current.pages[0];
  /** @param {object} command 测试指令。@returns {Promise<void>} 使用最近响应版本操作本人事项。 */
  async function write(command) {
    const response = await api(admin, url, { method: "POST", body: { ...command, revision: current.revision } });
    assert.equal(response.status, 200, command.action);
    current = response.data;
  }
  for (let i = 0; i < 11; i++) {
    await write({ action: "add", task: {
      title: "核单" + i, page: i < 3 ? menu : null,
      due: i < 7 ? "2028-02-" + (27 + i % 3) : "", priority: i === 2 ? "high" : "normal",
    } });
    if (i === 0 || i === 2 || i === 10) {
      await write({ action: "effort", id: current.tasks.at(-1).id, estimate: i === 0 ? 40 : 15, spent: i === 0 ? 0 : 25 });
    }
    if (i === 9) await write({ action: "finish", id: current.tasks.at(-1).id, enabled: true });
  }
  const saved = current.revision;
  assert.equal((await api(other, url)).data.tasks.length, 0);
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
    await page.reload();
    await desk.getByText("未完成 10", { exact: true }).waitFor();
    const criteria = desk.locator(".desk__criteria");
    await criteria.locator("summary").click();
    const total = desk.locator(".desk__totals");
    await total.getByText(/同项可比 3 项，实耗减预计 -20 分钟/).waitFor();
    assert.match(await total.innerText(), /已估 3 项共 70 分钟/);
    /** @param {string} name 控件名。 @returns {object} 匹配单个可见筛选控件。 */
    const field = (name) => desk.getByLabel(name, { exact: true });
    const articles = desk.locator(".desk__row");
    const word = field("检索当前待办分类");
    await word.fill("核单");
    await desk.getByText("分段浏览", { exact: true }).click();
    await desk.getByText("下一段", { exact: true }).click();
    await desk.getByText("第 2 / 2 段").waitFor();
    await field("待办顺序").selectOption("priority");
    await desk.getByText("第 1 / 2 段").waitFor();
    assert.equal(await articles.first().locator("strong").innerText(), "核单2");
    await field("待办截止范围").selectOption("none");
    assert.equal(await articles.count(), 3);
    await field("待办工时核查").selectOption("over");
    await articles.getByText("核单10", { exact: true }).waitFor();
    assert.equal(await articles.count(), 1);
    await field("待办工时核查").selectOption("");
    await field("待办截止范围").selectOption("range");
    await field("截止开始日").fill("2028-02-29");
    await desk.getByText(/请填写完整的截止日期范围/).waitFor();
    assert.equal(await articles.count(), 0);
    await field("截止结束日").fill("2028-02-27");
    assert.equal(await articles.count(), 0);
    await field("截止开始日").fill("2028-02-27");
    await field("截止结束日").fill("2028-02-29");
    await field("待办关联范围").selectOption("id:" + menu);
    assert.equal(await articles.count(), 3);
    await field("待办工时核查").selectOption("empty");
    assert.equal(await articles.count(), 1);
    assert.equal(await articles.locator("strong").innerText(), "核单1");
    await field("待办工时核查").selectOption("");
    await field("待办顺序").selectOption("short");
    await articles.first().getByText("核单2", { exact: true }).waitFor();
    assert.match(await total.innerText(), /同项可比 2 项，实耗减预计 -30 分钟/);
    assert(await criteria.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1));
    if (process.env.ADMIN_TEST_SCREENSHOTS) await criteria.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `task-${width}.png`) });
    await desk.getByText("已完成 1", { exact: true }).click();
    assert.equal(await word.inputValue(), "核单");
    assert.equal(await field("待办截止范围").inputValue(), "range");
    await word.fill("");
    assert.equal(await desk.getByText("清理已完成").count(), 0);
    await desk.getByText("清除待办筛选", { exact: true }).click();
    await desk.getByText("清理已完成").waitFor();
    await desk.getByText("核单9", { exact: true }).waitFor();
    assert.equal((await read()).revision, saved);
    console.log("PASS 跨段十项实耗偏差 -20，未排期超时一项，半填与反序无结果，按页面含首尾可比差 -30，零非空，切分类保留条件且禁全清，无横溢和写入", width);
  }
  await write({ action: "settle", rows: current.tasks.filter(row => !row.done).map(({ id }) => ({ id })) });
  await write({ action: "clearDone" });
  assert.equal(current.tasks.length, 0);
  await page.reload();
  await desk.getByText("未完成 0", { exact: true }).waitFor();
};
