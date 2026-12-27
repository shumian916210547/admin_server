"use strict";
const assert = require("node:assert/strict");
const Parse = require("parse/node");
const path = require("node:path");
const crypto = require("node:crypto");

/**
 * @param {object} fixture 仅供独立 PostgreSQL 集群的已认证双企业、受限成员、实际浏览器与请求助手。
 * @returns {Promise<void>} 创建、引用和删除合成组织。仅在当前进程计量实际 SDK 返回行，不代替查询，不接触现有服务。
 */
module.exports = async function verifyDependencies({ admin, other, page, api, login }) {
  const master = { useMasterKey: true };
  const company = await new Parse.Query("Company").get((await api(admin, "/api/auth/session")).data.company.objectId, master);
  const root = await new Parse.Object("Organization").save({ company, name: "盘点目录", type: "headquarters" }, master);
  const children = Array.from({ length: 30 }, (_, i) => new Parse.Object("Organization").set({
    company, parent: root, type: "department", name: "仓区" + String(i).padStart(2, "0"),
  }));
  await Parse.Object.saveAll(children, master);
  const [linked, referenced, free, pending, separate] = children;
  const username = "assoc-" + crypto.randomUUID();
  const password = crypto.randomBytes(24).toString("hex");
  const profiles = [
    { organization: linked }, { organization: linked, organizationIds: [linked, separate] },
    { organization: separate, organizationIds: [linked, separate], isDelete: true },
    { organization: separate, organizationScopes: [linked] },
    { organization: separate, organizationScopes: [separate] },
  ];
  for (const [i, profile] of profiles.entries()) {
    await new Parse.User().signUp({ company, username: username + i, password, ...profile }, master);
  }
  const table = "DirectoryFixture";
  const schema = new Parse.Schema(table);
  schema.addPointer("ownerUnit", "Organization");
  schema.setCLP(new Parse.CLP());
  await schema.save(master);
  await new Parse.Object(table).save({ ownerUnit: referenced }, master);
  const base = "/api/organization/nodes/";
  const original = Parse.Query.prototype.find;
  const observed = { organizations: 0, members: 0 };
  /** @param {...unknown} args 原始查询参数。@returns {Promise<object[]>} 未修改的原查询结果，只统计展开关联的行数。 */
  async function measure(...args) {
    const rows = await original.apply(this, args);
    const include = this.toJSON().include || "";
    if (this.className === "Organization" && include.includes("parent")) observed.organizations += rows.length;
    if (this.className === "_User" && include.includes("organizationScopes")) observed.members += rows.length;
    return rows;
  }
  try {
    Parse.Query.prototype.find = measure;
    assert.equal((await api(admin, base + linked.id, { method: "DELETE" })).status, 400);
  } finally {
    Parse.Query.prototype.find = original;
  }
  console.log("MEASURE 被引用组织删除检查展开父级与成员关联记录", JSON.stringify(observed));
  const response = await api(admin, base + referenced.id, { method: "DELETE" });
  assert.equal(response.status, 400);
  const exposed = /DirectoryFixture|ownerUnit/.test(response.errorMessage);
  assert.match(response.errorMessage, /业务数据引用/);
  assert.equal(exposed, false);
  assert.deepEqual(observed, { organizations: 0, members: 0 });
  console.log("MEASURE 删除错误暴露内部表字段名称", exposed);
  const inspect = node => base + node.id + "/dependencies";
  const member = await login(username + "0", password);
  for (const [client, expected] of [[{}, 401], [member, 403], [other, 404]]) {
    assert.equal((await api(client, inspect(linked))).status, expected);
  }
  assert.equal((await api(member, base + free.id, { method: "DELETE" })).status, 403);
  assert.equal((await api(other, base + free.id, { method: "DELETE" })).status, 404);
  assert.equal((await api(admin, base + free.id, { method: "DELETE", csrf: false })).status, 403);
  const blocked = await api(admin, inspect(linked));
  assert.equal(blocked.response.headers.get("cache-control"), "no-store");
  assert.deepEqual(blocked.data, { childCount: 0, memberCount: 3, scopeCount: 1, business: null });
  assert.equal((await api(admin, inspect(root))).data.childCount, 30);
  assert.equal((await api(admin, inspect(referenced))).data.business, true);
  assert.deepEqual((await api(admin, inspect(free))).data, { childCount: 0, memberCount: 0, scopeCount: 0, business: false });
  console.log("PASS 主组织、复选关联去重 3 人含停用，直接授权 1 人，30 子节点，业务指针与尚未检查区分，匿名、普通、跨企、CSRF 拒绝");
  // 只剩单一数组引用的情形必须单独拒绝删除。
  for (const [offset, key] of [[5, "organizationIds"], [6, "organizationScopes"], [7, "organization"]]) {
    await new Parse.User().signUp({ company, username: username + offset, password,
      [key]: key === "organization" ? children[offset] : [separate, children[offset]] }, master);
    assert.equal((await api(admin, base + children[offset].id, { method: "DELETE" })).status, 400);
    assert.equal((await api(admin, inspect(children[offset]))).status, 200);
  }
  console.log("PASS 单独保留主组织、数组中第二个关联或第二个授权，三种情况均拒绝删除");
  await page.goto(process.env.PUBLIC_ORIGIN + "/system/organization");
  const panel = page.locator(".organization-page");
  const button = name => panel.getByRole("button", { name, exact: true });
  const erase = button("删除空组织");
  const check = button("核对组织引用");
  const result = panel.getByRole("region", { name: "组织引用核对" });
  const input = panel.getByLabel("查找组织名称或编码");
  const sent = [];
  page.on("request", req => {
    if (req.method() === "DELETE" && req.url().includes(base)) sent.push(new URL(req.url()).pathname);
  });
  /** @param {string} name 合成仓区名。@returns {Promise<void>} 选择并检查该组织，等待新结果，失败抛出。 */
  async function select(name) {
    await input.fill(name);
    await panel.locator(".catalog__list button").filter({ hasText: name }).first().click();
    await check.click();
    await result.getByText(new RegExp("^" + name + " ·")).waitFor();
  }
  await select("仓区00");
  assert(await erase.isDisabled());
  await result.getByText(/关联成员 3 · 显式授权成员 1/).waitFor();
  await select("仓区01");
  await result.getByText(/存在业务指针/).waitFor();
  assert(await erase.isDisabled());
  await select("仓区03");
  await result.getByText(/本次未发现/).waitFor();
  await erase.click();
  const popup = page.locator(".el-popconfirm:visible");
  await popup.getByRole("button", { name: "取消" }).click();
  assert.equal(sent.length, 0);
  await new Parse.Object(table).save({ ownerUnit: pending }, master);
  await erase.click();
  const failed = page.waitForResponse(res => res.url().endsWith(base + pending.id) && res.request().method() === "DELETE");
  await popup.getByRole("button", { name: "删除" }).click();
  assert.equal((await failed).status(), 400);
  await panel.getByText(/删除未完成，请重新核对/).waitFor();
  assert.equal(await result.count(), 0);
  await check.click();
  await result.getByText(/存在业务指针/).waitFor();
  assert(await erase.isDisabled());
  console.log("PASS 1440 只读检查与取消未写，确认前新增指针后真实删除 400，撤下旧结果，复查后锁定");
  await page.setViewportSize({ width: 390, height: 844 });
  await select("仓区00");
  assert(await result.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1));
  if (process.env.ADMIN_TEST_SCREENSHOTS) await result.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, "dependency-390.png") });
  await select("仓区02");
  let status;
  await page.route("**" + base + free.id, async route => {
    status = (await route.fetch()).status();
    await route.abort("failed");
  }, { times: 1 });
  await erase.click();
  await popup.getByRole("button", { name: "删除" }).click();
  await panel.getByText(/上次删除结果未确认/).waitFor();
  assert.equal(status, 204);
  assert(await erase.isDisabled());
  await button("刷新组织").click();
  await panel.getByText(/没有匹配的组织/).waitFor();
  assert.equal((await api(admin, inspect(free))).status, 404);
  assert.deepEqual(sent, [base + pending.id, base + free.id]);
  console.log("PASS 390 核对无横溢，合成空组织真实 204 后丢回执，仅一次删除，刷新后不存在");
};
