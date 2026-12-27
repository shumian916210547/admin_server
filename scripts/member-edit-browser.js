"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");
const crypto = require("node:crypto");

/**
 * @param {object} fixture 隔离集群管理员两次登录、外企业、普通成员与待修改合成成员 ID。浏览器仅丢弃一次已成功写入的回执。
 * @returns {Promise<void>} 实际修改合成账号和姓名，确认流程、权限、旧版本冲突和只读恢复，失败中止。无真实数据。
 */
module.exports = async function verifyEdit({ admin, foreign, member, page, api, id }) {
  const target = "/api/organization/members/" + id;
  const read = target + "/snapshot";
  const write = target + "/checked";
  const initial = await api(admin, read);
  assert.equal(initial.status, 200);
  assert(initial.data.editVersion);
  assert.equal(initial.response.headers.get("cache-control"), "no-store");
  assert(!/phone|nickname|password|sessionToken|authData/.test(JSON.stringify(initial.data)));
  const body = { name: "不应写入", expectedVersion: initial.data.editVersion };
  for (const [actor, status] of [[member, 403], [foreign, 404]]) {
    assert.equal((await api(actor, read)).status, status);
    assert.equal((await api(actor, write, { method: "PUT", body })).status, status);
  }
  assert.equal((await api(admin, write, { method: "PUT", csrf: false, body })).status, 403);
  for (const input of [{ name: "拒绝" }, { ...body, expectedVersion: [] }, { ...body, companyId: "outside" }, { expectedVersion: initial.data.editVersion }]) {
    assert.equal((await api(admin, write, { method: "PUT", body: input })).status, 400);
  }
  assert.deepEqual((await api(admin, read)).data, initial.data);
  console.log("PASS 成员核对读取最小字段、跨企与普通成员读写拒绝，CSRF、缺版本、非法字段、空修改均无写入");

  const box = page.getByRole("dialog", { name: "编辑成员与授权" });
  const preview = box.getByRole("region", { name: "成员变更复核" });
  const button = name => box.getByRole("button", { name, exact: true });
  const name = box.getByPlaceholder("请输入成员姓名");
  const credentials = box.getByPlaceholder("留空则不修改密码");
  const delivered = [];
  page.on("request", request => {
    if (request.method() === "PUT" && request.url().includes(target)) delivered.push(Object.keys(request.postDataJSON()).sort());
  });
  const user = page.locator(".member-page__table .el-table__body tr").filter({ hasText: "复核甲" });
  await user.getByRole("button", { name: "编辑与授权" }).click();
  await button("核对变更").click();
  assert(await button("确认修改").isDisabled());
  await button("返回修改").click();
  const generated = crypto.randomBytes(20).toString("hex");
  await credentials.fill(generated);
  await button("核对变更").click();
  await preview.getByText(/将重置/).waitFor();
  assert(!(await preview.innerHTML()).includes(generated));
  await button("返回修改").click();
  await credentials.clear();
  await name.fill("人员新名");
  await box.getByPlaceholder("可选，用于识别成员").fill("synthetic@fixture.invalid");
  await button("核对变更").click();
  await preview.getByText(/复核甲 → 人员新名/).waitFor();
  assert.equal(delivered.length, 0);
  assert.equal((await api(admin, target, { method: "PUT", body: { organizationAdmin: true } })).status, 200);
  const waiting = page.waitForResponse(response => response.url().endsWith(write));
  await button("确认修改").click();
  assert.equal((await waiting).status(), 409);
  await preview.getByText(/资料已变化/).waitFor();
  assert.deepEqual(delivered, [["email", "expectedVersion", "name"]]);
  const latest = (await api(admin, read)).data;
  assert.equal(latest.organizationAdmin, true);
  assert.equal(latest.name, "复核甲");
  await button("核对服务器资料").click();
  await preview.getByText(/否 → 是/).waitFor();
  await preview.getByText(/复核甲 → 人员新名/).waitFor();
  console.log("MEASURE 资料只送两处修改及版本，旧页面返回 409，并发授予子管理员保留", latest.organizationAdmin);
  console.log("PASS 1440 无改动不能确认，口令仅标意图，返回修改未写，服务器差异与本人草稿同时可见");
  await button("放弃输入并采用服务器资料").click();
  assert.equal(await name.inputValue(), "复核甲");
  assert.equal(await credentials.inputValue(), "");
  await page.setViewportSize({ width: 390, height: 844 });
  await name.fill("人员二次核对");
  await button("核对变更").click();
  await preview.getByText(/复核甲 → 人员二次核对/).waitFor();
  let committed = 0;
  await page.route("**" + write, async route => {
    const response = await route.fetch();
    committed = response.status();
    await route.abort("failed");
  }, { times: 1 });
  await button("确认修改").click();
  await preview.getByText(/修改结果未确认/).waitFor();
  assert.equal(committed, 200);
  await button("核对服务器资料").click();
  await preview.getByText(/服务器当前资料与打开时的差异/).waitFor();
  assert.equal(await preview.getByText(/复核甲 → 人员二次核对/).count(), 2);
  assert.equal(await button("确认修改").count(), 0);
  assert(await box.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1));
  const final = (await api(admin, read)).data;
  assert(final.organizationAdmin && final.name === "人员二次核对" && final.roleId === latest.roleId);
  assert.deepEqual(final.scopeIds, latest.scopeIds);
  assert.deepEqual(delivered, [["email", "expectedVersion", "name"], ["expectedVersion", "name"]]);
  await button("放弃输入并采用服务器资料").click();
  assert.equal(await name.inputValue(), "人员二次核对");
  await button("核对变更").click();
  assert(await button("确认修改").isDisabled());
  if (process.env.ADMIN_TEST_SCREENSHOTS) await preview.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, "memberedit-390.png") });
  await button("取消").click();
  await box.waitFor({ state: "hidden" });
  await page.locator(".member-page__cards").getByText(/人员二次核对/).waitFor();
  assert.equal(delivered.length, 2);
  await page.setViewportSize({ width: 1440, height: 1000 });
  console.log("PASS 390 单字段写入成功丢失回执，仅一次 PUT，读取结果后显式采用，子管理员、岗位和授权范围仍在，无横向溢出");
};
