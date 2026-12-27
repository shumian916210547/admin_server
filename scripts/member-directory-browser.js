"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");

/**
 * @param {object} fixture 隔离集群组织复核创建的管理员、第二企业、非管理员、浏览器及真实组织与岗位指针。
 * @returns {Promise<void>} 验证授权范围、目录重试与分页。拦截一次读请求并模拟旧版少回字段，无业务写入。失败抛出。
 */
module.exports = async function verifyDirectory({ admin, foreign, member, page, api, prefix, rootOrg, subOrg, role }) {
  const endpoint = "/api/organization/members";
  const query = endpoint + "?organizationId=" + rootOrg.id + "&includeDescendants=true";
  assert.equal((await api(member, query)).status, 403);
  assert.equal((await api(foreign, endpoint + "?scopeId=" + rootOrg.id)).status, 404);
  assert.equal((await api(foreign, endpoint + "?roleId=" + role.id)).status, 400);
  for (const key of ["searchBy=email", "state=other", "state=enabled&state=disabled", "match=regex", "state=missingRole&roleId=" + role.id]) {
    assert.equal((await api(admin, query + "&" + key)).status, 400);
  }
  for (const [filter, count] of [
    ["state=enabled", 2], ["state=disabled", 1], ["state=delegates", 1], ["state=missingRole", 2],
    ["scopeId=" + subOrg.id, 2], ["scopeId=" + rootOrg.id, 1], ["roleId=" + role.id, 1],
    ["roleId=" + role.id + "&scopeId=" + subOrg.id, 0], ["keyword=" + prefix + "&match=exact", 0],
    ["searchBy=name&keyword=复核乙&match=exact", 1], ["searchBy=name&keyword=复核&match=contains", 3],
  ]) {
    const result = await api(admin, query + "&" + filter + "&pageSize=1");
    assert.equal(result.status, 200);
    assert.equal(result.data.count, count, filter);
    if (filter === "roleId=" + role.id) assert.equal(result.data.applied.roleId, role.id);
    assert.equal(result.data.members.length, Math.min(1, count));
  }
  console.log("PASS 成员目录账号精确、姓名、状态、岗位、显式授权组织按交集分页，非管理员、异企、重复与冲突条件拒绝");
  const panel = page.locator(".member-page");
  const field = panel.getByPlaceholder("按登录账号检索");
  const actions = panel.getByRole("button", { name: "编辑与授权" });
  const apply = panel.getByRole("button", { name: "应用筛选" });
  const requestPath = "**/api/organization/members?*";
  const matchList = response => response.url().includes(endpoint + "?");
  await field.fill("未应用");
  const pending = page.waitForRequest(matchList);
  await panel.getByRole("button", { name: "刷新列表", exact: true }).click();
  const location = new URL((await pending).url());
  assert(!location.searchParams.get("keyword"));
  await panel.getByText("复核丙", { exact: true }).first().waitFor();
  assert.equal(await field.inputValue(), "未应用");
  console.log("MEASURE 刷新误提交未应用的账号", location.searchParams.get("keyword") === "未应用");
  await panel.getByRole("button", { name: "撤销输入" }).click();
  assert.equal(await field.inputValue(), "");
  await panel.getByLabel("限定岗位").selectOption(role.id);
  await panel.getByLabel("限定显式授权组织").selectOption(rootOrg.id);
  await panel.getByLabel("成员分类").selectOption("enabled");
  await panel.getByLabel("成员检索字段").selectOption("name");
  await panel.getByLabel("匹配方式").selectOption("exact");
  const name = panel.getByPlaceholder("按成员姓名检索");
  await name.fill("复核甲");
  await apply.click();
  await panel.getByText(/姓名等于「复核甲」.*复核岗位.*直接授权 复核总部.*1 名/).waitFor();
  assert.equal(await actions.count(), 1);
  console.log("PASS 1440 条件未应用仅保留输入、撤销恢复、组织与岗位显式范围和姓名精确交集");
  await page.setViewportSize({ width: 390, height: 844 });
  const cards = panel.locator(".member-page__cards");
  await cards.getByText(/关联组织.*复核分部/).waitFor();
  await cards.getByText("数据范围 · 复核总部").waitFor();
  const size = await cards.evaluate(el => [el.scrollWidth, el.clientWidth, document.documentElement.scrollWidth, innerWidth]);
  assert(size[0] <= size[1] && size[2] <= size[3] + 1 && size[1] > 0);
  console.log("MEASURE 成员窄屏卡片内容宽与可见宽", size.slice(0, 2).join("/"));
  if (process.env.ADMIN_TEST_SCREENSHOTS) await cards.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, "directory-390.png") });
  await actions.click();
  const modal = page.getByRole("dialog");
  await modal.getByRole("textbox").first().waitFor();
  assert(await modal.locator("input").evaluateAll(items => items.some(input => input.value === "复核甲")));
  await modal.getByRole("button", { name: "取消" }).click();
  await modal.waitFor({ state: "hidden" });
  await page.route(requestPath, route => route.abort("failed"), { times: 1 });
  await name.fill("复核乙");
  await apply.click();
  const retry = panel.getByRole("button", { name: "重新读取成员" });
  await retry.waitFor();
  assert.equal(await actions.count(), 0);
  console.log("MEASURE 检索中断后仍可用的旧行编辑按钮", await actions.count());
  await retry.click();
  await cards.getByText("没有匹配的成员").waitFor();
  assert.equal(await name.inputValue(), "复核乙");
  await page.route(requestPath, async route => {
    const response = await route.fetch();
    const json = await response.json();
    delete json.data.applied;
    await route.fulfill({ response, json });
  }, { times: 1 });
  await name.fill("复核甲");
  await apply.click();
  await panel.getByText(/当前服务未确认筛选条件/).waitFor();
  assert.equal(await actions.count(), 0);
  await panel.getByRole("button", { name: "清除筛选" }).click();
  await cards.getByText(/复核乙/).waitFor();
  assert.equal(await actions.count(), 3);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await panel.getByText("复核丙", { exact: true }).first().waitFor();
  console.log("PASS 390 独立卡片打开正确成员、断网撤下编辑入口、原条件重试、旧 API 回执不当作筛选成功、清除后保留当前组织");
};
