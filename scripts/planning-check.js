"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

/**
 * 隔离测试中核对本人排期、版本竞争及跨端编辑，创建后清空合成事项。
 * @param {object} context 两个租户的管理员、真实请求函数、首页和工作台定位器、工作台接口地址、清空后快照及有效菜单 ID。
 * @returns {Promise<void>} 断言失败中断测试。可选 ADMIN_TEST_SCREENSHOTS 仅保存合成数据界面。
 */
module.exports = async function verifyPlanning({ admin, other, api, page, desk, url, end, pageId }) {
  const post = (client, command, csrf = true) => api(client, url, { method: "POST", body: command, csrf });
  const firstDate = "2028-01-31";
  const series = { revision: end.revision, action: "series", dates: [firstDate, "2028-02-29", "2028-03-31"],
    task: { title: "回访", page: pageId, due: firstDate, priority: "normal" } };
  assert(end.planning);
  assert.equal((await post(admin, series, false)).status, 403);
  assert.equal((await post(other, { ...series, revision: 0 })).status, 403);
  for (const dates of [[], [firstDate, firstDate], ["2028-02-29", firstDate], [firstDate, "2028-02-30"], Array(13).fill(firstDate)]) {
    assert.equal((await post(admin, { ...series, dates })).status, 400);
  }
  assert.equal((await post(admin, { ...series, task: { ...series.task, title: "\ud800" } })).status, 400);
  const race = await Promise.all([post(admin, series), post(admin, series)]);
  assert.deepEqual(race.map((r) => r.status).sort(), [200,409]);
  const source = race.find((r) => r.status === 200).data;
  assert.equal(source.tasks.length, 3);
  assert.equal((await post(admin, { ...series, revision: source.revision })).status, 400);
  const rows = source.tasks.slice(0,2).map((item,i) => ({ id: item.id, due: "2028-02-0" + (i+1) }));
  const change = { action: "reschedule", revision: source.revision, rows };
  assert.equal((await post(admin, { ...change, rows: [rows[0], rows[0]] })).status, 400);
  assert.equal((await post(admin, { ...change, rows: [rows[0], { ...rows[1], id: "unknown" }] })).status, 404);
  assert.equal((await post(admin, { ...change, rows: [rows[0], { ...rows[1], due: "2028-03-31" }] })).status, 400);
  assert.equal((await post(other, { ...change, revision: 0 })).status, 404);
  assert.equal((await api(admin, url)).data.tasks[0].due, firstDate);
  const closed = (await post(admin, { action: "settle", revision: source.revision, rows: source.tasks.map(({ id }) => ({ id })) })).data;
  assert(closed.tasks.every((row) => row.done));
  assert.equal((await post(admin, { ...change, revision: closed.revision })).status, 409);
  assert.equal((await post(admin, { action: "clearDone", revision: closed.revision })).data.tasks.length, 0);
  console.log("PASS 个人排期跨企、CSRF、无效日期与标题、并发仅一次、重复、失效引用和撞期整批不写");
  for (const width of [390,1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await page.reload();
    await desk.getByRole("button", { name: "个人排期" }).click();
    const planner = page.getByRole("dialog", { name: "个人排期" });
    const button = (name) => planner.getByRole("button", { name, exact: true });
    const message = page.locator(".el-message-box:visible");
    const accept = () => message.getByRole("button", { name: "继续保存" }).click();
    await planner.getByText("按周期创建", { exact: true }).click();
    await planner.getByLabel("事项标题").fill("排期;回访," + width);
    await planner.getByLabel("首次日期").fill(firstDate);
    await planner.getByLabel("重复方式").selectOption("monthly");
    await planner.getByText(/2028-01-31、2028-02-29、2028-03-31/).waitFor();
    await planner.getByLabel("全部标为重要").check();
    await button("确认排期").click();
    await message.getByRole("button", { name: "取消" }).click();
    assert.equal((await api(admin, url)).data.tasks.length, 0);
    await button("确认排期").click();
    await accept();
    await planner.getByText("已创建 3 项", { exact: true }).waitFor();
    const list = planner.locator(".agenda__list label");
    await list.nth(2).waitFor();
    await button("2028-01-31 共 1 项").click();
    assert.equal(await list.count(), 1);
    await planner.getByLabel("范围", { exact: true }).selectOption("");
    await planner.getByLabel("检索待办").fill("不存在");
    await planner.getByText("当前没有匹配的未完成事项。").waitFor();
    await planner.getByLabel("检索待办").fill("回访");
    await list.first().click();
    await list.nth(1).click();
    await planner.getByLabel("移动天数").fill("2");
    await planner.getByText(/2028-02-29 → 2028-03-02/).waitFor();
    await button("确认改期").click();
    await accept();
    await planner.getByText("已按预览改期").waitFor();
    await list.first().getByText(/2028-02-02/).waitFor();
    await list.nth(1).getByText(/2028-03-02/).waitFor();
    await list.nth(2).getByText(/2028-03-31/).waitFor();
    await planner.getByLabel("起始日").fill("2028-03-01");
    await planner.getByText(/筛选后共 1 项/).waitFor();
    await list.first().click();
    assert(await planner.locator(".agenda").evaluate((box) => box.scrollWidth <= box.clientWidth + 1));
    if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `agenda-${width}.png`) });
    const pending = page.waitForEvent("download", { timeout: 15000 });
    await button("下载日历文件").click();
    const text = await fs.readFile(await (await pending).path(), "utf8");
    assert.equal(text.split("BEGIN:VEVENT").length, 2);
    assert(text.includes("排期\\;回访\\," + width) && text.includes("DTSTART;VALUE=DATE:20280302"));
    assert(!text.includes("20280331") && !text.includes("20280202"));
    await planner.getByLabel("范围", { exact: true }).selectOption("");
    for (const entry of await list.all()) await entry.click();
    await button("完成所选").click();
    await accept();
    await planner.getByText("已完成所选事项").waitFor();
    await page.keyboard.press("Escape");
    await planner.waitFor({ state: "hidden" });
    await desk.getByRole("button", { name: "已完成 3" }).click();
    await desk.getByText("清理已完成", { exact: true }).click();
    await message.getByRole("button", { name: "确认" }).click();
    await desk.getByText("此分类暂无事项。").waitFor();
    assert.equal((await api(admin, url)).data.tasks.length, 0);
    console.log("PASS 排期预览取消、月末回锚、按日与关键词、跨月改期、七天筛选、私有日历下载及成组完成", width);
  }
  const pendingTitle = "月底交接";
  const pendingTask = { title: pendingTitle, priority: "normal", due: "", page: null };
  const current = (await api(admin, url)).data;
  const added = await post(admin, { action: "add", revision: current.revision, task: pendingTask });
  assert.equal(added.status, 200);
  const active = added.data.tasks[0];
  await page.reload();
  await desk.getByText(pendingTitle, { exact: true }).waitFor();
  const openEdit = () => desk.getByRole("button", { name: "编辑", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "编辑待办" });
  const titleBox = editor.getByPlaceholder("例如复核新成员的岗位");
  const saveTask = () => editor.getByRole("button", { name: "保存待办" }).click();
  const refreshTask = () => editor.getByRole("button", { name: "刷新工作台" }).click();
  await openEdit();
  await titleBox.fill("本机修改");
  await editor.getByText("重要", { exact: true }).click();
  const moved = await post(admin, { action: "edit", revision: added.data.revision, id: active.id,
    task: { ...pendingTask, title: "另一端修改", due: "2028-02-29" } });
  assert.equal(moved.status, 200);
  await saveTask();
  await editor.getByText(/其他窗口已修改/).waitFor();
  await refreshTask();
  await editor.getByText("标题有修改", { exact: true }).waitFor();
  assert(await editor.getByRole("button", { name: "保存待办" }).isDisabled());
  assert.equal(await editor.locator("input[type=date]").inputValue(), "2028-02-29");
  assert.equal(await titleBox.inputValue(), "本机修改");
  await editor.getByRole("button", { name: "使用另一端标题" }).click();
  await saveTask();
  await editor.waitFor({ state: "hidden" });
  const resolved = (await api(admin, url)).data;
  assert.deepEqual(resolved.tasks, [{ ...active, due: "2028-02-29", title: "另一端修改", priority: "high" }]);
  await openEdit();
  assert.equal((await post(admin, { action: "remove", id: active.id, revision: resolved.revision })).status, 200);
  await saveTask();
  await editor.getByText(/其他窗口已修改/).waitFor();
  await refreshTask();
  await editor.waitFor({ state: "hidden" });
  assert.equal(await desk.getByText("另一端修改", { exact: true }).count(), 0);
  console.log("PASS 冲突刷新保留他端日期、本机重要标志、手动裁决标题，另一端删除后刷新关闭旧编辑");
  const after = (await api(admin, url)).data;
  assert.equal((await post(admin, { revision: after.revision, action: "add", task: { ...pendingTask, title: "\ud800" } })).status, 400);
  console.log("PASS 单项标题含孤立代理项返回 400 且未占用偏好版本");
  const unscheduled = await post(admin, { revision: after.revision, action: "add", task: pendingTask });
  assert.equal(unscheduled.status, 200);
  await page.reload();
  await desk.getByRole("button", { name: "个人排期" }).click();
  const agenda = page.getByRole("dialog", { name: "个人排期" });
  await agenda.getByLabel("范围", { exact: true }).selectOption("none");
  await agenda.locator(".agenda__list label").click();
  assert(await agenda.getByRole("button", { name: "下载日历文件" }).isDisabled());
  await agenda.getByLabel("调整方式", { exact: true }).selectOption("same");
  await agenda.getByLabel("改至日期").fill("2028-05-01");
  await agenda.getByRole("button", { name: "确认改期" }).click();
  await page.locator(".el-message-box:visible").getByRole("button", { name: "继续保存" }).click();
  await agenda.getByText("已按预览改期").waitFor();
  await agenda.getByText("当前没有匹配的未完成事项。").waitFor();
  const dated = (await api(admin, url)).data;
  assert.equal(dated.tasks[0].due, "2028-05-01");
  await agenda.getByLabel("范围", { exact: true }).selectOption("");
  await agenda.locator(".agenda__list label").click();
  const downloads = [];
  const capture = (file) => downloads.push(file);
  page.on("download", capture);
  assert.equal((await post(admin, { action: "remove", id: dated.tasks[0].id, revision: dated.revision })).status, 200);
  await agenda.getByRole("button", { name: "下载日历文件" }).click();
  await agenda.getByText("清单或权限已变化，请重新选择。").waitFor();
  page.off("download", capture);
  assert.equal(downloads.length, 0);
  await page.keyboard.press("Escape");
  await agenda.waitFor({ state: "hidden" });
  console.log("PASS 未排期待办指定日期生效，跨端移除后下载复验阻断");
  // 每次复用合法的独立日期，在真实存储上核对总上限和超长批次的全有或全无。
  let full = (await api(admin, url)).data;
  for (let index = 0; index < 5; index++) {
    const dates = Array.from({ length: 12 }, (_, i) => "2028-0" + (index+1) + "-" + String(i+1).padStart(2, "0"));
    const created = await post(admin, { ...series, dates, revision: full.revision, task: { ...series.task, due: dates[0] } });
    assert.equal(created.status, 200);
    full = created.data;
  }
  assert.equal(full.tasks.length, 60);
  assert.equal((await post(admin, { ...series, revision: full.revision })).status, 400);
  const ids = full.tasks.map(({ id }) => ({ id }));
  assert.equal((await post(admin, { action: "settle", revision: full.revision, rows: ids.slice(0, 21) })).status, 400);
  assert.equal((await api(admin, url)).data.revision, full.revision);
  for (let i = 0; i < ids.length; i += 20) {
    const saved = await post(admin, { action: "settle", revision: full.revision, rows: ids.slice(i, i+20) });
    assert.equal(saved.status, 200);
    full = saved.data;
  }
  assert.equal((await post(admin, { action: "clearDone", revision: full.revision })).data.tasks.length, 0);
  console.log("PASS 60 项上限，超量创建及 21 项结清整批不写，每批 20 项正确完成");
};
