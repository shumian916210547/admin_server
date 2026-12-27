"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");
const Parse = require("parse/node");

/**
 * @param {object} params 已装配 54 个验收路由的合成企业、独立第二企业、真实用户首页与请求助手。
 * @returns {Promise<void>} 验证有限渲染、输入法和授权范围。清空当前验收账号的临时个人数据，失败中止。
 */
module.exports = async function verifyFinder({ page, admin, other, api }) {
  const url = "/api/account/desk";
  const master = { useMasterKey: true };
  const route = await new Parse.Query("Route").equalTo("path", "site-54").first(master);
  const next = await new Parse.Query("Route").equalTo("path", "site-53").first(master);
  let desk = (await api(admin, url)).data;
  const second = (await api(other, url)).data;
  assert(desk.pages.includes(route.id));
  assert(!second.pages.includes(route.id));
  /** @param {object} body 仅更新测试人员本人的偏好。@returns {Promise<void>} 读取成功回执与最新版本。 */
  async function command(body) {
    const result = await api(admin, url, { method: "POST", body: { ...body, revision: desk.revision } });
    assert.equal(result.status, 200);
    desk = result.data;
  }
  const modal = page.getByRole("dialog", { name: "搜索菜单" });
  const field = modal.getByPlaceholder("输入菜单、模块或路径");
  const targets = modal.locator(".finder__target");
  const current = modal.locator(".finder__target[aria-current=true]");
  const scope = modal.getByLabel("限定入口范围");
  const group = modal.getByLabel("限定菜单模块");
  /** @returns {Promise<void>} 使用真实入口，等本次权限读取完成后再判断可用菜单。 */
  async function open() {
    const read = page.waitForResponse(res => res.url().endsWith(url) && res.request().method() === "GET");
    await page.getByRole("button", { name: "搜索菜单", exact: true }).click();
    assert.equal((await read).status(), 200);
    await field.waitFor();
  }
  await open();
  await field.fill("环检");
  await modal.getByText(/54 个入口/).waitFor();
  console.log("MEASURE 同名词检索 54 项的页面入口数", await targets.count());
  assert.equal(await targets.count(), 8);
  const first = await current.innerText();
  const ime = await field.evaluate(el => {
    const ev = new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true, isComposing: true });
    el.dispatchEvent(ev);
    return ev.defaultPrevented;
  });
  console.log("MEASURE 中文组字方向键被页面拦截", ime);
  assert.equal(ime, false);
  assert.equal(await current.innerText(), first);
  const names = new Set();
  for (let groupNumber = 1; groupNumber <= 7; groupNumber++) {
    await modal.getByText("第 " + groupNumber + " / 7 组").waitFor();
    for (const label of await targets.locator("strong").allInnerTexts()) names.add(label);
    if (groupNumber < 7) await field.press("PageDown");
  }
  assert.equal(names.size, 54);
  await field.press("PageUp");
  await modal.getByText("第 6 / 7 组").waitFor();
  await field.fill("无此站点");
  await modal.getByText(/没有匹配的可用菜单/).waitFor();
  await field.fill("环检");
  await field.press("ArrowUp");
  await modal.getByText("第 7 / 7 组").waitFor();
  await field.press("ArrowDown");
  assert.equal(await current.innerText(), first);
  await field.press("Escape");
  await modal.waitFor({ state: "hidden" });
  console.log("PASS 检索 54 个真实菜单七组全部可达，空匹配恢复、跨组循环、PageUp 和 PageDown、合成输入法事件不移动指针");
  await command({ action: "tracking", enabled: true });
  await command({ action: "visit", page: next.id });
  await command({ action: "visit", page: route.id });
  await command({ action: "pin", page: next.id });
  await command({ action: "add", task: { title: "不显示的私人任务", priority: "normal", page: route.id, due: "" } });
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await open();
    await field.fill("环检 system");
    await modal.getByText(/54 个入口/).waitFor();
    await modal.getByRole("button", { name: "下一组" }).click();
    await modal.getByText("第 2 / 7 组").waitFor();
    const chosen = await current.innerText();
    const reread = page.waitForResponse(res => res.url().endsWith(url));
    await modal.getByRole("button", { name: "刷新权限" }).click();
    await reread;
    await modal.getByRole("button", { name: "刷新权限" }).waitFor();
    assert.equal(await current.innerText(), chosen);
    await scope.selectOption("recent");
    assert.deepEqual(await targets.locator("strong").allInnerTexts(), ["环检站点54", "环检站点53"]);
    await scope.selectOption("pinned");
    assert.deepEqual(await targets.locator("strong").allInnerTexts(), ["环检站点53"]);
    await scope.selectOption("pending");
    await targets.getByText("1 项未完成", { exact: true }).waitFor();
    assert.equal(await targets.count(), 1);
    assert(!(await modal.innerText()).includes("不显示的私人任务"));
    const groupName = (await targets.locator("small").last().innerText()).split(" · ")[0];
    const different = (await group.locator("option").allTextContents()).find(name => ![groupName, "全部模块"].includes(name));
    assert(different);
    await group.selectOption({ label: different });
    await modal.getByText(/没有匹配的可用菜单/).waitFor();
    await group.selectOption({ label: groupName });
    await targets.getByText("环检站点54").waitFor();
    assert(await modal.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    if (process.env.ADMIN_TEST_SCREENSHOTS) await modal.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `finder-${width}.png`) });
    await modal.getByRole("button", { name: "清除条件" }).click();
    assert.equal(await field.inputValue(), "");
    assert.equal(await group.inputValue(), "");
    assert.equal(await scope.inputValue(), "");
    await field.press("Escape");
    await modal.waitFor({ state: "hidden" });
    console.log("PASS 模块与词交集、近期按访问顺序、仅固定、未完成关联不显示标题、跨组刷新保留选择、窄屏适配", width);
  }
  assert.equal((await api(admin, url)).data.revision, desk.revision);
  await command({ action: "unpin", page: next.id });
  await command({ action: "remove", id: desk.tasks[0].id });
  await command({ action: "tracking", enabled: false });
  await open();
  await field.fill("环检站点54");
  await modal.getByText(/1 个入口/).waitFor();
  await field.press("Enter");
  await page.waitForURL(/\/system\/site-54$/);
  await page.locator(".online-member-page").waitFor();
  await page.goto(process.env.PUBLIC_ORIGIN + "/home");
  await page.getByRole("region", { name: "系统健康" }).getByText("基础服务就绪", { exact: true }).waitFor();
  console.log("PASS 清空测试个人偏好，键盘命中第 54 个受保护真实路由与返回首页");
};
