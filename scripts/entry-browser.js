"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");

/**
 * @param {object} ui 隔离合成租户的首用页、宽度及已登录操作助手。用当前管理员的另一请求模拟已授权协作写入。
 * @returns {Promise<void>} 经业务入口新增、合并与删除测试行，断言失败时抛出，测试数据库始终清理。
 */
module.exports = async function entryBrowser({ page, width, button, dialog, click, fill, press, pick, field, submit }) {
  const origin = process.env.PUBLIC_ORIGIN;
  assert.match(origin, /^http:[/][/]127\.0\.0\.1:\d+$/);
  const headers = { Origin: origin, "X-CSRF-Token": await page.evaluate(() => sessionStorage.getItem("shumian_admin_csrf")) };
  /** @param {string} name 物料名称。 @returns {object} 表格中的该行。 */
  const row = (name) => page.locator(".common-table__data .el-table__row").filter({ hasText: name }).first();
  /** @param {string} label 表单标签。 @returns {object} 编辑框。 */
  const input = (label) => field(label).locator("input");
  if (process.env.ADMIN_TEST_SAVES === "1") {
    const existing = page.locator(".saved");
    await existing.getByText(/本页保存记录 · 最近 3 次/).waitFor();
    await click(existing.locator("summary"));
    await click(button("清空本页记录", existing));
    await existing.waitFor({ state: "detached" });
  }
  await click(button("新建"));
  await pick("所属组织", "物料中心");
  await fill(input("名称"), "临时轴承");
  await fill(input("状态"), "保留我的输入");
  await click(dialog().getByText(/复用字段/));
  for (const label of ["状态", "库存", "更新日期"]) await dialog().getByRole("checkbox", { name: label }).check();
  assert.equal(await dialog().getByRole("checkbox", { name: "所属组织" }).count(), 0);
  const source = dialog().getByLabel("参考本页记录");
  await source.selectOption({ label: (await source.locator("option").filter({ hasText: "垫片" }).textContent()).trim() });
  await click(button("只补空白", dialog()));
  await dialog().getByText(/已补入 2 项/).waitFor();
  assert.equal(await input("状态").inputValue(), "保留我的输入");
  assert.equal(await input("库存").inputValue(), "0");
  await click(button("保存并继续", dialog()));
  await dialog().getByText(/本次已连续保存 1 条/).waitFor();
  await row("临时轴承").waitFor();
  assert.equal(await input("名称").inputValue(), "");
  assert.equal(await input("库存").inputValue(), "0");
  assert.equal(await input("状态").inputValue(), "保留我的输入");
  assert.equal(await field("所属组织").getByText("物料中心").count(), 0);
  assert.equal(await input("更新日期").inputValue(), "2026-12-26 10:30:00");
  await pick("所属组织", "物料中心");
  await fill(input("名称"), "临时齿轮");
  await press("Escape");
  await click(button("继续填写", page.locator(".el-message-box")));
  assert.equal(await input("名称").inputValue(), "临时齿轮");
  const panel = page.locator(".saved");
  if (process.env.ADMIN_TEST_SAVES === "1") {
    let writes = 0;
    /** @param {object} req 浏览器请求。 @returns {void} 观察真实新增次数，不读取行内容。 */
    const count = req => { if (req.method() === "POST" && req.url().endsWith("/api/data/MaterialLedger")) writes++; };
    page.on("request", count);
    // 仅截断成功写入后的下一次列表读取。写入和其余查询均来自真实 API。
    await page.route("**/api/data/query", route => route.abort("failed"), { times: 1 });
    await submit();
    await page.getByText(/已新增记录。列表尚未刷新/).waitFor();
    assert.equal(await page.locator(".common-table__data .el-table__row").count(), 0);
    await click(button("重试这次查询"));
    await row("临时齿轮").waitFor();
    page.off("request", count);
    assert.equal(writes,1);
    await page.getByText("已新增记录", { exact: true }).waitFor();
    await click(panel.locator("summary"));
    await click(button("核对所有保存版本",panel));
    await panel.getByText(/与保存时一致 2 次/).waitFor();
    await click(button("重读当前值",panel.locator("article").last()));
    await panel.getByText("库存 · 0", { exact: true }).waitFor();
    await panel.getByText(/名称 · 临时轴承/).waitFor();
    await click(panel.locator("summary"));
    await panel.locator("section").waitFor({ state: "detached" });
    console.log("PASS 成功新增后的列表断连不复用旧数据，重查仅一次写入，连续两次版本核对及授权零库存重读", width);
  } else await submit();
  await row("临时齿轮").waitFor();
  console.log("PASS 从当前可见行仅补空白、沿用零和日期、不复制组织、连续写入和 Esc 保护");
  await click(button("修改", row("临时轴承")));
  assert(await button("确认", dialog()).isDisabled());
  await click(button("核对最新版", dialog()));
  await dialog().getByText("当前已是最新版本").waitFor();
  await fill(input("库存"), "4");
  await click(dialog().getByText(/核对改动/));
  await click(button("还原此项", dialog()));
  assert.equal(await input("库存").inputValue(), "0");
  await fill(input("状态"), "本地");
  await fill(input("名称"), "核对后轴承");
  const query = await page.request.post(origin + "/api/data/query", { headers, data: { className: "MaterialLedger" } });
  const item = (await query.json()).data.data.find((value) => value.name === "临时轴承");
  const endpoint = origin + "/api/data/MaterialLedger/" + item.objectId;
  const other = await page.request.put(endpoint, { headers, data: { ifUpdatedAt: item.updatedAt, attributes: { stock: 18, status: "他端" } } });
  assert.equal(other.status(), 200);
  await click(button("确认", dialog()));
  await dialog().getByText("最新 · 他端").waitFor();
  assert(await button("采纳并继续编辑", dialog()).isDisabled());
  assert(await dialog().evaluate((box) => box.scrollWidth <= box.clientWidth + 2));
  assert.equal(await page.locator(".el-notification:visible").count(), 0);
  await dialog().getByLabel("状态冲突处理").scrollIntoViewIfNeeded();
  if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `edit-${width}.png`) });
  await dialog().getByLabel("状态冲突处理").selectOption("server");
  await click(button("采纳并继续编辑", dialog()));
  assert.equal(await input("库存").inputValue(), "18");
  assert.equal(await input("状态").inputValue(), "他端");
  assert.equal(await input("名称").inputValue(), "核对后轴承");
  const writes = [];
  /** @param {object} req 本页请求。 @returns {void} 只在内存记录提交字段和读次数。 */
  const track = (req) => {
    if (req.url().endsWith("/api/data/query")) writes.push("read");
    else if (req.method() === "PUT" && req.url() === endpoint) writes.push(req.postDataJSON());
  };
  page.on("request", track);
  await submit();
  await row("核对后轴承").waitFor();
  page.off("request", track);
  assert.deepEqual(writes, [{ attributes: { name: "核对后轴承" }, ifUpdatedAt: (await other.json()).data.updatedAt }, "read"]);
  console.log("PASS 对比最新版、无效提交禁用、单项还原、并发三方裁决和差量提交，成功编辑 1 PUT + 1 列表刷新");
  if (process.env.ADMIN_TEST_SAVES === "1") {
    await page.getByText("已保存修改",{ exact: true }).waitFor();
    await click(panel.locator("summary"));
    await click(button("核对所有保存版本", panel));
    await panel.getByText(/与保存时一致 2 次，已变化 1 次/).waitFor();
    assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    if (process.env.ADMIN_TEST_SCREENSHOTS) await panel.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, "saves-" + width + ".png") });
    await click(panel.locator("summary"));
  }
  const change = await page.request.put(endpoint, { headers, data: { attributes: { name: "删除前变动" } } });
  assert.equal(change.status(), 200);
  for (const name of ["核对后轴承", "删除前变动", "临时齿轮"]) {
    await click(button("删除", row(name)));
    await click(button("删除", page.locator(".el-popconfirm:visible")));
    await row(name).waitFor({ state: "hidden" });
    if (name === "核对后轴承") await row("删除前变动").waitFor();
  }
  assert.equal(await page.locator(".common-table__data .el-table__row").count(), 3);
  if (process.env.ADMIN_TEST_SAVES === "1") {
    await page.getByText("已删除记录",{ exact: true }).waitFor();
    await click(panel.locator("summary"));
    await click(button("核对所有保存版本",panel));
    await panel.getByText(/不可用 3 次/).waitFor();
    await click(button("清空本页记录", panel));
    await panel.waitFor({ state: "detached" });
    console.log("PASS 修改成功提示正确，同一行可核对两版，真实删除后不区分失效原因，清空仅限本页", width);
  }
  console.log("PASS 过期删除恢复列表，重新确认后清理两条临时行");
};
