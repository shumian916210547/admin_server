"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");
const Parse = require("parse/node");

/**
 * @param {object} fixture 隔离真实浏览器与两个合成企业管理员。
 * @returns {Promise<void>} 生成组织目录，仅写入本次临时数据库，比较目录与原概览。失败抛出。
 */
module.exports = async function verifyOrganizations({ page, admin, other, api }) {
  const master = { useMasterKey: true };
  const company = await new Parse.Query("Company").get((await api(admin, "/api/auth/session")).data.company.objectId, master);
  const root = await new Parse.Object("Organization").save({ company, name: "样本集团", code: "DIR-ROOT", type: "headquarters" }, master);
  const branches = Array.from({ length: 6 }, (_, i) => new Parse.Object("Organization").set({
    company, name: "样本分区" + i, parent: root, type: "region", code: "BR-" + i, rank: i, isActive: i !== 3,
  }));
  await Parse.Object.saveAll(branches, master);
  const leaves = Array.from({ length: 120 }, (_, i) => new Parse.Object("Organization").set({
    company, parent: branches[i % 6], type: "department", name: "维护组" + Math.floor(i / 6),
    code: "OPS-" + String(i).padStart(3, "0"), rank: i, isActive: i !== 17,
  }));
  await Parse.Object.saveAll(leaves, master);
  const original = (await api(admin, "/api/organization/overview")).data;
  console.log("MEASURE 双份树与岗位 JSON 字节", Buffer.byteLength(JSON.stringify(original)), "组织", original.organizations.length);
  await page.goto(process.env.PUBLIC_ORIGIN + "/system/organization");
  const panel = page.locator(".organization-page");
  const endpoint = "/api/organization/overview?layout=directory";
  const projected = (await api(admin, endpoint)).data;
  assert.deepEqual(Object.keys(projected), ["organizations"]);
  assert.equal(projected.organizations.length, original.organizations.length);
  const normalized = items => items.slice().sort((a, b) => a.objectId.localeCompare(b.objectId));
  assert.deepEqual(normalized(projected.organizations), normalized(original.organizations));
  const bytes = Buffer.byteLength(JSON.stringify(projected));
  assert(bytes < Buffer.byteLength(JSON.stringify(original)) * 0.6);
  assert.equal((await api({}, endpoint)).status, 401);
  assert.equal((await api(admin, endpoint + "&layout=full")).status, 400);
  const foreign = await api(other, endpoint + "&companyId=" + company.id);
  assert.equal(foreign.status, 200);
  assert(!foreign.data.organizations.some(node => node.objectId === root.id));
  console.log("MEASURE 单份组织目录 JSON 字节", bytes, "字段与旧 DTO 逐行相同，缺身份和跨企读取受限");
  const catalog = panel.getByRole("region", { name: "组织目录" });
  const field = catalog.getByLabel("查找组织名称或编码");
  const mode = catalog.getByLabel("组织检查");
  const rows = catalog.locator(".catalog__list button");
  const button = name => catalog.getByRole("button", { name, exact: true });
  const count = async total => catalog.getByText(new RegExp("共 " + total + " 项")).waitFor();
  await count(projected.organizations.length);
  assert.equal(await rows.count(), 12);
  console.log("MEASURE 同时挂载的组织行", await rows.count());
  let requests = 0;
  page.on("request", request => { if (request.url().includes("/api/organization/")) requests++; });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 940 });
    await button("下一页").click();
    await catalog.getByText(/项 · 2 \//).waitFor();
    await field.fill("ops-119");
    await count(1);
    await rows.first().press("Enter");
    await panel.locator(".org-current").filter({ hasText: "OPS-119" }).waitFor();
    await catalog.getByRole("button", { name: "样本分区5", exact: true }).click();
    await button("仅此分支").click();
    await field.clear();
    await count(21);
    await catalog.getByLabel("组织类型筛选").selectOption("department");
    await count(20);
    await mode.selectOption("inactive");
    await count(1);
    assert((await rows.first().innerText()).includes("OPS-017"));
    await button("重置目录").click();
    await mode.selectOption("inherited");
    await count(20);
    assert((await rows.first().innerText()).includes("样本分区3"));
    await mode.selectOption("duplicates");
    await field.fill("维护组19");
    await count(6);
    for (let i = 0; i < 6; i++) assert((await rows.nth(i).innerText()).includes("样本分区" + i));
    assert(await catalog.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1));
    if (process.env.ADMIN_TEST_SCREENSHOTS) await catalog.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, "orgcatalog-" + width + ".png") });
    await button("重置目录").click();
    console.log("PASS 组织目录分页、键盘编码定位、上溯与分支类型交集、直属停用和上级停用分开、六个同名路径、无横溢", width);
  }
  assert.equal(requests, 0);
  await panel.getByRole("button", { name: "浏览层级" }).click();
  await panel.locator(".organization-page__tree-node-title").getByText("样本集团").or(
    panel.locator(".organization-page__tree-node-title").filter({ hasText: "样本集团" })).first().waitFor();
  await panel.getByRole("button", { name: "返回目录" }).click();
  await page.route("**/api/organization/overview*", route => route.abort("failed"), { times: 1 });
  const refresh = panel.getByRole("button", { name: "刷新组织" });
  await refresh.click();
  await panel.locator(".el-alert").waitFor();
  const edits = panel.getByRole("button", { name: "编辑节点", disabled: false });
  assert.equal(await edits.count(), 0);
  assert.equal(await rows.count(), 0);
  console.log("MEASURE 组织刷新中断后可编辑旧对象", await edits.count());
  await refresh.click();
  await count(projected.organizations.length);
  await mode.selectOption("noCode");
  await panel.getByRole("button", { name: "新建根组织" }).click();
  const modal = page.getByRole("dialog", { name: "新建组织节点" });
  await modal.getByPlaceholder("例如：华北区域公司").fill("新建无编码部门");
  const pending = page.waitForResponse(res => res.url().endsWith("/api/organization/nodes") && res.request().method() === "POST");
  await modal.getByRole("button", { name: "保存", exact: true }).dblclick();
  assert.equal((await pending).status(), 201);
  await panel.locator(".org-current").filter({ hasText: "新建无编码部门" }).waitFor();
  await mode.selectOption("noCode");
  await rows.filter({ hasText: "新建无编码部门" }).waitFor();
  assert.equal(await rows.filter({ hasText: "新建无编码部门" }).count(), 1);
  const after = await api(admin, endpoint);
  assert.equal(after.data.organizations.length, original.organizations.length + 1);
  console.log("PASS 切换原层级、搜索不新增请求、断网后重读，双击保存只新增一个，自动选中新节点，缺码回查");
};
