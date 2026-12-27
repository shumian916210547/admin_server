"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");

/** @param {object} ctx 独立企业和同企业两位身份，已有一项只读者视图。 @returns {Promise<void>} 只更改合成读者配置，失败终止。 */
async function apiCheck({ reader, admin, other, api, endpoint }) {
  let current = (await api(reader,endpoint)).data;
  assert(current.organizer);
  const first = current.items[0];
  /** @param {object} command 个人命令。 @param {number} [status] 预期码。 @param {object} [user] 操作人。 @returns {Promise<void>} 成功时仅更新读者快照。 */
  async function send(command, status = 200, user = reader) {
    const revision = user === reader ? current.revision : (await api(user,endpoint)).data?.revision || 0;
    const response = await api(user,endpoint,{ method: "POST",body: { revision,id: first.id,...command } });
    assert.equal(response.status,status,command.action + " " + response.status);
    if (status === 200) current = response.data;
  }
  await send({ action: "pin" },404,admin);
  await send({ action: "restore" },404,other);
  await send({ action: "pin", view: first.view },400);
  await send({ action: "copy", name: first.name },409);
  await send({ action: "classify", name: "x".repeat(21) },400);
  await send({ action: "classify", name: "交班" });
  await send({ action: "pin" });
  for (let i = 1; i <= 3; i++) {
    await send({ action: "copy", name: "副本" + i });
    assert.equal(current.items[i].pinned,undefined);
    assert.equal(current.items[i].category,undefined);
    await send({ action: "pin", id: current.items[i].id },i === 3 ? 400 : 200);
  }
  await send({ action: "checkpoint",view: { ...first.view,where: {},columns: ["name"] } });
  assert.equal(current.items[0].previous,"ready");
  assert.deepEqual(current.items[0].view.where,{});
  await send({ action: "restore", revision: 1 },409);
  await send({ action: "restore" });
  assert.deepEqual(current.items[0].view,first.view);
  assert.equal(current.items[0].category,"交班");
  await send({ action: "restore" },400);
  await send({ action: "checkpoint",view: { ...first.view,where: {} } });
  await send({ action: "forget" });
  assert(!current.items[0].previous);
  await send({ action: "unpin" });
  await send({ action: "classify",name: "" });
  await send({ action: "rename",name: "\uD800" },400);
  assert.equal((await api(admin,endpoint)).data.items.length,0);
  console.log("PASS 私有视图跨账号与跨企业、固定上限、分类清除、独立副本、旧版恢复和清除、版本冲突与无效文本拒绝");
}

/** @param {object} ctx 只读操作者的已打开个人视图。 @returns {Promise<void>} 界面更改副本，保留默认配置供后续另一浏览器重查。 */
async function browser({ page, width, dialog, click, button, fill }) {
  const box = dialog(), prompt = page.locator(".el-message-box");
  const copy = box.locator("article").filter({ hasText: "交接副本" });
  const confirm = async text => {
    if (text) await fill(prompt.locator("input"),text);
    await click(button(text ? "保存" : "确认",prompt));
    await prompt.waitFor({ state: "hidden" });
  };
  await click(button("另存副本",box));
  await confirm("交接副本");
  await click(button("分类",copy));
  await confirm("周报");
  await copy.getByText("周报",{ exact: true }).waitFor();
  await click(button("固定",copy));
  await button("取消固定",copy).waitFor();
  await box.getByLabel("视图分类").selectOption("+周报");
  assert.equal(await box.locator("article").count(),1);
  await click(box.getByText("标准",{ exact: true }));
  await click(copy.locator("summary"));
  await copy.getByText("行间距改变").waitFor();
  assert(!(await copy.locator("details").innerText()).includes("待复核"));
  await box.getByLabel("覆盖时保留一份旧配置").check();
  await click(button("覆盖",copy));
  await confirm();
  await button("恢复上次配置",copy).waitFor();
  await copy.getByText("条件与布局一致").waitFor();
  assert(await box.evaluate(el => el.scrollWidth <= el.clientWidth + 2));
  await copy.scrollIntoViewIfNeeded();
  if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS,"organizer-" + width + ".png") });
  await click(button("恢复上次配置",copy));
  await confirm();
  await copy.getByText("行间距改变").waitFor();
  await box.getByLabel("仅失效").check();
  await box.getByText("没有匹配的个人视图。").waitFor();
  await box.getByLabel("仅失效").uncheck();
  await button("取消固定",copy).waitFor();
  console.log("PASS 只读用户个人视图另存、分类筛选、固定、无条件值差异、保留一版覆盖与恢复、仅失效空结果",width);
}
module.exports = { apiCheck, browser };
