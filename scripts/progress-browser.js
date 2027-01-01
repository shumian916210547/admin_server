"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");

/**
 * @param {object} context 隔离企业登录客户端 admin、other，真实请求 api、页面 page、工作台 desk 及 url。
 * @returns {Promise<void>} 在合成库验证步骤、跟进与完工回顾，失败抛出，完成时清理本次创建的事项。
 */
module.exports = async function verifyProgress({ admin, other, api, page, desk, url }) {
  /** @param {object} [user] 登录身份。@returns {Promise<object>} 读取当前可见工作台。 */
  const read = async (user = admin) => (await api(user, url)).data;
  /** @param {object} cmd 任务指令。@param {number} [status] 预期响应。@param {object} [user] 身份。@returns {Promise<object>} 写合成数据或验证失败。 */
  async function post(cmd, status = 200, user = admin) {
    const result = await api(user, url, { method: "POST", body: { revision: (await read(user)).revision, ...cmd } });
    assert.equal(result.status, status, cmd.action);
    return result.data;
  }
  // 用独立的合成工作区验证 JSONB 实际限制，不复用浏览器用户。
  const { preferences } = require("../services/workspace-db.service");
  const testScope = { userId: "progress-size", companyId: "qa" };
  await assert.rejects(preferences(testScope, "desk", { revision: 0, content: { sample: "项".repeat(45000) } }),
    { status: 422, code: "DESK_FULL" });
  assert.equal((await preferences(testScope, "desk")).revision, 0);
  const result = await post({ action: "add", task: { title: "结算", priority: "normal", due: "2026-01-01", page: null } });
  const id = result.tasks[0].id;
  await post({ action: "steps", id, steps: [] }, 404, other);
  await page.reload();
  const dialog = page.getByRole("dialog", { name: "执行与跟进" });
  const trigger = desk.getByRole("button", { name: "执行与跟进 结算" });
  /** @param {string} name 执行动作名称。@returns {Promise<void>} 点击执行对话框。 */
  const click = name => dialog.getByRole("button", { name, exact: true }).click();
  /** @returns {Promise<void>} 确认本次测试动作。 */
  const confirm = () => page.locator(".el-message-box").getByRole("button", { name: "确认", exact: true }).click();
  /** @param {string} label 截图名称。@returns {Promise<void>} 验证面板不溢出，按需保存。 */
  async function capture(label) {
    assert(await dialog.locator(".progress").evaluate(el => el.scrollWidth <= el.clientWidth + 2));
    if (process.env.ADMIN_TEST_SCREENSHOTS) await dialog.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, label + ".png") });
  }
  await trigger.click();
  await click("添加步骤");
  await dialog.getByLabel("步骤名称 1").fill("备份回执");
  await click("添加步骤");
  await dialog.getByLabel("步骤名称 2").fill("寄送");
  await click("上移步骤 2");
  await click("保存步骤");
  await dialog.getByText("步骤已保存").waitFor();
  await capture("steps-desktop");
  await click("拆为待办 寄送");
  await confirm();
  await dialog.getByText("已拆为独立待办").waitFor();
  const second = (await read()).tasks[1];
  assert.equal(second.title, "寄送");
  await post({ action: "settle", rows: [{ id: second.id }, { id }] }, 400);
  assert(!(await read()).tasks[1].done);
  await dialog.getByRole("checkbox", { name: "完成步骤 1 备份回执" }).check();
  await click("保存步骤");
  await dialog.getByText(/步骤 1\/1/).waitFor();
  await click("跟进安排");
  await page.setViewportSize({ width: 390, height: 900 });
  await dialog.getByLabel("跟进类型").selectOption("blocked");
  await dialog.getByLabel("跟进日", { exact: true }).fill("2026-01-02");
  await dialog.getByLabel("跟进原因").fill("有差异");
  await dialog.getByLabel("下一步行动").fill("核对金额");
  await click("保存跟进");
  await dialog.getByText("跟进已保存").waitFor();
  await click("顺延跟进");
  await dialog.getByText(/已延期 1 次/).waitFor();
  await capture("follow-mobile");
  await post({ action: "finish", id, enabled: true }, 400);
  await page.reload();
  if (process.env.ADMIN_TEST_BRIEF === "1") {
    const before = await read();
    await desk.getByRole("button", { name: "交接核对" }).click();
    const brief = page.getByRole("dialog", { name: "交接核对" });
    await brief.getByLabel("只看晚于截止日的事项").check();
    await brief.getByLabel("交接 结算", { exact: true }).check();
    assert.equal(await brief.getByRole("checkbox", { name: "交接 寄送" }).count(), 0);
    const preview = brief.getByLabel("简报预览", { exact: true });
    assert(!/有差异|核对金额|备份回执|寄送/.test(await preview.inputValue()));
    await brief.getByLabel("包含下一步原文").check();
    const expected = await preview.inputValue();
    assert(expected.includes("核对金额") && expected.includes("晚于截止") && !expected.includes("有差异") && !expected.includes(id));
    assert(await brief.locator(".brief").evaluate(el => el.scrollWidth <= el.clientWidth + 2));
    if (process.env.ADMIN_TEST_SCREENSHOTS) await brief.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, "brief-mobile.png") });
    await brief.getByRole("button", { name: "复验并下载简报" }).click();
    const waiting = page.waitForEvent("download");
    await page.locator(".el-message-box").getByRole("button", { name: "下载到本机" }).click();
    const file = await waiting;
    assert.equal(await require("node:fs/promises").readFile(await file.path(), "utf8"), expected);
    await brief.getByText("已发起下载。没有发送消息。").waitFor();
    await brief.getByRole("button", { name: "核对截止日 结算" }).click();
    const edit = page.getByRole("dialog", { name: "编辑待办" });
    assert.equal(await edit.getByPlaceholder("例如复核新成员的岗位").inputValue(), "结算");
    await edit.getByRole("button", { name: "取消" }).click();
    await edit.waitFor({ state: "hidden" });
    assert.equal((await read()).revision, before.revision);
    console.log("PASS 390px 晚于截止日范围、简报下一步选择、内容与下载逐字相同、返回编辑原项且个人版本未变");
  }
  await desk.getByRole("button", { name: "应跟进 1" }).click();
  assert.equal(await desk.locator(".desk__row").count(), 1);
  await trigger.click();
  await click("解决跟进");
  await confirm();
  await dialog.getByText("跟进已解决").waitFor();
  await click("完成此事项");
  await dialog.getByText("事项已完成", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await desk.getByRole("button", { name: "完工回顾" }).click();
  const recap = page.getByRole("dialog", { name: "完工回顾" });
  await recap.getByText("按期率 0%").waitFor();
  await recap.getByLabel("只核对迟交").check();
  await recap.getByText("结算", { exact: true }).waitFor();
  assert(await recap.locator(".recap").evaluate(el => el.scrollWidth <= el.clientWidth + 2));
  await page.keyboard.press("Escape");
  const revived = await post({ action: "taskBatch", selected: [id], operation: "reopen", value: null });
  assert.equal(revived.tasks[0].completedAt, undefined);
  for (const item of revived.tasks) await post({ action: "remove", id: item.id });
  await page.setViewportSize({ width: 1440, height: 1000 });
  console.log("PASS 真实工作台步骤拆分、批量结单完整性、手机跟进、延期、重载、回顾及重新打开");
};
