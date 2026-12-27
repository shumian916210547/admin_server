"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");

/**
 * @param {object} ui 两租户登录环境、当前工作台与真实 HTTP 助手。独立临时实例内只使用测试待办。
 * @returns {Promise<void>} 验证模板、启动防重、权限、并发和进度。所有内容随临时库回收。
 */
module.exports = async function checklists({ admin, other, api, page, desk, url, pageId }) {
  const post = (client, body, csrf = true) => api(client, url, { method: "POST", csrf, body });
  const initial = (await api(admin, url)).data;
  assert(initial.checklistSupport && !initial.checklists);
  const step = { title: "合成复查", offset: 0, page: pageId, priority: "normal" };
  const save = { revision: initial.revision, action: "saveChecklist", id: null, template: { name: "竞争检查", steps: [step, { ...step, offset: 1 }] } };
  assert.equal((await post(admin, save, false)).status, 403);
  for (const [change, status] of [[{ offset: 366 }, 400], [{ page: "not-a-menu" }, 403], [{ path: "/other" }, 400], [{ offset: 1 }, 400]]) {
    assert.equal((await post(admin, { ...save, template: { ...save.template, steps: [{ ...step, ...change }, save.template.steps[1]] } })).status, status);
  }
  const results = await Promise.all([post(admin, save), post(admin, save)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  const saved = results.find((r) => r.status === 200).data;
  const run = { action: "runChecklist", id: saved.checklists[0].id, revision: saved.revision, start: "2026-12-26", defer: true, dates: ["2026-12-28", "2026-12-28"] };
  assert.equal((await post(admin, run)).status, 400);
  assert.equal((await post(admin, { ...run, defer: false })).status, 400);
  assert.equal((await post(admin, { ...run, start: "9999-12-31", dates: ["9999-12-31","9999-12-31"] })).status, 400);
  assert.deepEqual((await api(admin, url)).data.tasks, []);
  assert.equal((await post(other, { ...run, revision: (await api(other, url)).data.revision })).status, 404);
  assert.equal((await post(admin, { ...run, action: "dropChecklist" })).status, 200);
  console.log("PASS 模板 CSRF、无权菜单、额外路径、超限、并发、他企已知标识、日期篡改与周末合并冲突整批不写");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.reload();
  const dialog = page.getByRole("dialog", { name: "清单模板" });
  const act = (name) => dialog.getByRole("button", { name, exact: true }).click();
  const launch = () => desk.getByRole("button", { name: "清单模板" }).click();
  const confirm = () => page.locator(".el-message-box").getByRole("button", { name: "确认操作" }).click();
  const exit = async () => { await page.keyboard.press("Escape"); await dialog.waitFor({ state: "hidden" }); };
  const capture = async (width) => {
    assert(await dialog.locator(".kits").evaluate((box) => box.scrollWidth <= box.clientWidth + 2));
    if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, "checklist-" + width + ".png") });
  };
  await launch();
  await act("新建模板");
  await dialog.getByLabel("模板名称").fill("每月进货");
  await dialog.getByLabel("步骤 1", { exact: true }).fill("收货");
  await dialog.getByLabel("步骤 2", { exact: true }).fill("复查");
  await dialog.getByLabel("步骤2天数").fill("2");
  const menu = dialog.getByLabel("步骤1页面");
  await menu.selectOption(await menu.locator("option").filter({ hasText: "成员管理" }).first().getAttribute("value"));
  await dialog.getByLabel("重要").first().check();
  await act("保存模板");
  await dialog.getByText("模板已保存").waitFor();
  await exit();
  await page.reload();
  await launch();
  await act("预览排期");
  await dialog.getByLabel("起始日期").fill("2026-12-26");
  await dialog.getByLabel("周末顺延到周一").check();
  await dialog.getByText(/收货.*2026-12-28.*成员管理.*重要/).waitFor();
  await capture(1440);
  await act("创建 2 项待办");
  await page.locator(".el-message-box").getByRole("button", { name: "取消" }).click();
  assert.deepEqual((await api(admin, url)).data.tasks, []);
  await act("创建 2 项待办");
  await confirm();
  await dialog.getByText("已生成本批待办").waitFor();
  const batch = (await api(admin, url)).data;
  assert.equal(batch.tasks.length, 2);
  assert(batch.tasks.every((task) => task.batch && task.batch === batch.tasks[0].batch && task.due === "2026-12-28"));
  assert.equal(batch.checklists, undefined);
  await act("预览排期");
  await dialog.getByLabel("起始日期").fill("2026-12-28");
  await dialog.getByText(/日期无效或有重复/).waitFor();
  assert(await dialog.getByRole("button", { name: "创建 2 项待办" }).isDisabled());
  await act("返回模板");
  await exit();
  await page.setViewportSize({ width: 390, height: 844 });
  await desk.getByRole("button", { name: /^未完成/ }).click();
  await desk.locator("article").filter({ hasText: "收货" }).locator(".el-checkbox").click();
  await desk.getByRole("button", { name: "已完成 1" }).waitFor();
  await launch();
  const progress = dialog.getByText(/收货.*已完成 1 \/ 2/);
  await progress.click();
  await capture(390);
  await dialog.getByText("从已有待办提取步骤").click();
  for (const input of await dialog.locator("details input[type=checkbox]").all()) await input.check();
  await act("提取为草稿");
  assert.equal(await dialog.getByLabel("步骤 1", { exact: true }).inputValue(), "收货");
  assert.equal(await dialog.getByLabel("步骤2天数").inputValue(), "0");
  await dialog.getByLabel("模板名称").fill("当班复核");
  await act("保存模板");
  await dialog.getByText(/当班复核 · 2 步/).waitFor();
  const copy = dialog.locator("article").filter({ hasText: "当班复核" });
  await copy.getByRole("button", { name: "编辑模板" }).click();
  await dialog.getByLabel("步骤2天数").fill("4");
  await act("保存模板");
  await copy.getByRole("button", { name: "预览排期" }).click();
  await dialog.getByLabel("起始日期").fill("2028-02-25");
  await dialog.getByText(/复查.*2028-02-29/).waitFor();
  await act("返回模板");
  await copy.getByRole("button", { name: "删除模板" }).click();
  await confirm();
  await dialog.getByText("模板已移除").waitFor();
  await progress.waitFor();
  await exit();
  assert.equal((await api(admin, url)).data.tasks.filter((task) => task.done).length, 1);
  // 只移除本测试生成的两条待办和一套模板，避免影响之后同一实例的独立权限用例。
  let current = (await post(admin, { action: "checklists" })).data;
  assert.equal(current.checklists.length, 1);
  for (const item of batch.tasks) {
    current = (await post(admin, { action: "remove", id: item.id, revision: current.revision })).data;
  }
  assert.equal(current.tasks.length, 0);
  const list = (await post(admin, { action: "checklists" })).data.checklists[0];
  const cleared = await post(admin, { action: "dropChecklist", id: list.id, revision: current.revision });
  assert.deepEqual(cleared.data.checklists, []);
  await page.setViewportSize({ width: 1440, height: 1000 });
  console.log("PASS 私人模板跨刷新、关联授权菜单、周末与闰日预览、取消不写、同日冲突、批次进度、提取步骤、修改删除不影响已启动事项，首页不附模板");
};
