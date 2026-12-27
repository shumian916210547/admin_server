"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");

/**
 * @param {object} context 两企业身份、已登录浏览器、工作台、已授权页面、合成集群 API 帮助函数。
 * @returns {Promise<void>} 核验个人工时、可用日期、建议复算和完成复盘。任一异常终止，成功后清空测试事项。
 */
module.exports = async function verifyLoad({ admin, other, api, page, desk, url, pageId }) {
  const read = async (who = admin) => (await api(who, url)).data;
  const post = async (command, status = 200, who = admin, csrf = true) => {
    const revision = (await read(who)).revision;
    const result = await api(who, url, { method: "POST", csrf, body: { revision, ...command } });
    assert.equal(result.status, status, command.action + " " + result.status);
    return result.data;
  };
  const start = "2026-12-28", holiday = "2026-12-29", later = "2026-12-30";
  const capacity = { action: "calendar", week: [60,60,60,0,0,0,0], overrides: [{ day: holiday, minutes: 0 }] };
  const load = { action: "previewLoad", start, count: 3, selected: [] };
  await post(capacity, 403, admin, false);
  await post({ ...capacity, week: [1441,0,0,0,0,0,0] }, 400);
  await post({ ...capacity, overrides: capacity.overrides.concat(capacity.overrides) }, 400);
  await post({ ...load, start: "9999-12-31" }, 400);
  await post({ ...load, count: 32 }, 400);
  const add = async (title, due, estimate, priority = "normal") => {
    const data = await post({ action: "add", task: { title, due, priority, page: pageId } });
    const { id } = data.tasks.find(row => row.title === title);
    if (estimate) await post({ action: "effort", id, estimate, spent: null });
    return id;
  };
  const fixed = await add("交班", start, 30);
  const urgent = await add("重点验收", "", 60, "high");
  const small = await add("整理样品", "", null);
  const excess = await add("额外盘点", "", 90);
  const unknown = await add("待估价", later, null);
  const effort = { action: "effort", id: fixed, estimate: 60, spent: 2 };
  await post(effort, 404, other);
  await post({ ...effort, spent: -1 }, 400);
  await post({ ...effort, estimate: 0 }, 400);
  await post({ ...load, selected: [urgent] }, 404, other);
  await post({ ...load, selected: [urgent, urgent] }, 400);
  await post({ ...load, selected: [unknown] }, 404);
  const box = page.getByRole("dialog", { name: "工时安排" });
  const click = (name, scope = box) => scope.getByRole("button", { name, exact: true }).click();
  const fill = (name, value) => box.getByLabel(name, { exact: true }).fill(value);
  const open = async width => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await page.reload();
    await click("工时安排", desk);
    await box.waitFor();
  };
  const shot = async name => {
    assert(await box.locator(".work").evaluate(el => el.scrollWidth <= el.clientWidth + 2));
    if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, name + ".png") });
  };
  await open(390);
  await box.getByLabel("工时事项").selectOption(small);
  await fill("预计分钟", "30");
  await fill("累计实耗", "0");
  await click("保存工时");
  await box.getByText("工时已保存").waitFor();
  assert.equal((await read()).tasks.find(row => row.id === small).spent, 0);
  await click("可用时间");
  for (const day of ["周一","周二","周三"]) await fill(day + "可用分钟","60");
  await click("添加例外日");
  await fill("例外日期1", holiday);
  await fill("例外分钟1","0");
  await click("保存可用时间");
  await box.getByText("可用时间已保存").waitFor();
  assert.deepEqual((await read()).capacity.overrides, capacity.overrides);
  assert.deepEqual((await read(other)).capacity.week, Array(7).fill(0));
  const selected = [small, urgent, excess];
  const blocked = await post({ ...load, selected });
  assert.equal(blocked.proposal.days[2].unknown, 1);
  assert.deepEqual(blocked.proposal.moves, [{ id: small, due: start }]);
  await post({ action: "remove", id: unknown });
  const proposal = (await post({ ...load, selected })).proposal;
  assert.deepEqual(proposal.moves, [{ id: urgent, due: later },{ id: small, due: start }]);
  assert.deepEqual(proposal.left, [excess]);
  const apply = { ...load, action: "scheduleLoad", selected, proposal };
  await post({ ...apply, revision: blocked.revision }, 409);
  await post({ ...apply, proposal: { ...proposal, moves: [{ id: excess, due: holiday }] } }, 409);
  assert.equal((await read()).tasks.filter(item => item.due).length, 1);
  for (const width of [390,1440]) {
    await open(width);
    await box.getByLabel("工时事项").selectOption(small);
    assert.equal(await box.getByLabel("累计实耗").inputValue(), "0");
    await click("负荷试排");
    await fill("安排起始", start);
    await fill("安排天数","3");
    for (const name of ["重点验收","整理样品","额外盘点"]) await box.getByRole("checkbox",{ name: new RegExp(name) }).check();
    await click("查看负荷与建议");
    await box.getByText(/拟安排 2 项，放不下 1 项/).waitFor();
    await shot("load-" + width);
    await click("按建议设置截止日");
    await click(width === 390 ? "取消" : "确认安排",page.locator(".el-message-box"));
    if (width === 390) assert.equal((await read()).tasks.filter(item => item.due).length, 1);
    else await box.getByText("已按预览设置日期").waitFor();
  }
  const applied = await read();
  for (const { id, due } of proposal.moves) assert.equal(applied.tasks.find(item => item.id === id).due, due);
  assert.equal(applied.tasks.find(item => item.id === excess).due, "");
  for (const id of [small, fixed]) await post({ action: "finish", enabled: true, id });
  await open(390);
  await click("完工复盘");
  await box.getByText(/1 项有完整记录，1 项缺少/).waitFor();
  await box.getByText(/实耗 0 分 · 超时 0 分 · 节余 30 分/).waitFor();
  await shot("load-result-390");
  for (const { id } of applied.tasks) await post({ action: "remove", id });
  await post({ action: "calendar", week: Array(7).fill(0), overrides: [] });
  assert.deepEqual((await read()).tasks, []);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.reload();
  await page.getByRole("region", { name: "系统健康" }).getByText("基础服务就绪", { exact: true }).waitFor();
  console.log("PASS 个人工时跨企隔离、假日与缺估时避让、陈旧或改写建议拒绝、390 取消与 1440 提交及零实耗复盘");
};
