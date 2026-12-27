"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

/** @param {object} ctx 临时集群两企业和本企业两会话。 @returns {Promise<void>} 写入隔离偏好，切换展示元数据后原样恢复。 */
async function verify({ api, admin, reader, other, company }) {
  const Parse = require("parse/node");
  const master = { useMasterKey: true };
  const className = "PublishRegression";
  /** @param {object} client 合成身份。 @param {object} body 动作。 @param {boolean} csrf 携带校验。 @returns {Promise<object>} 正常 HTTP 响应。 */
  const send = (client, body, csrf = true) => api(client, "/api/export-presets", { method: "POST", csrf, body: { className, ...body } });
  const list = { action: "list" };
  const col = { key: "amount", type: "Number", title: "实收", required: true, mask: false, identity: false };
  const create = { action: "create", revision: 0, label: "交接样例", format: "csv", columns: [col] };
  assert.equal((await send({}, list)).status, 401);
  assert.equal((await send(reader, create, false)).status, 403);
  assert.equal((await send(other, list)).status, 404);
  assert.equal((await send(reader, { ...list, className: "_User" })).status, 403);
  for (const patch of [{ rows: [1] }, { format: "html" }, { columns: [col, col] }, { columns: [{ ...col, type: "Date" }] },
    { columns: [{ ...col, key: "company" }] }, { columns: [{ ...col, values: [] }] }, { columns: [{ ...col, title: "a\nb" }] }]) {
    assert.equal((await send(reader, { ...create, ...patch })).status, 400);
  }
  const racing = await Promise.all([send(reader, create), send(reader, create)]);
  assert.deepEqual(racing.map(item => item.status).sort(), [200, 409]);
  const saved = await send(reader, list);
  assert.equal(saved.response.headers.get("cache-control"), "no-store");
  assert.deepEqual(saved.data.items[0].columns, [col]);
  const id = saved.data.items[0].id;
  assert.deepEqual((await send(admin, list)).data.items, []);
  assert.equal((await send(admin, { action: "remove", id, revision: 0 })).status, 404);
  const schema = await new Parse.Query("Schema").equalTo("company", company).equalTo("name", className).first(master);
  const fields = schema.get("fields");
  try {
    await schema.save({ fields: { ...fields, amount: { ...fields.amount, isTable: false } } }, master);
    assert.deepEqual((await send(reader, list)).data.items, [{ id, label: create.label, stale: true }]);
    assert.equal((await send(reader, { ...create, label: "隐藏", revision: 1 })).status, 400);
  } finally { await schema.save({ fields }, master); }
  const update = { action: "replace", id, revision: 1, columns: [col], format: "json" };
  assert.equal((await send(reader, update)).data.items[0].format, "json");
  assert.equal((await send(reader, { action: "remove", id, revision: 1 })).status, 409);
  console.log("PASS 方案无缓存、401、CSRF、跨企与同企他人拒绝，隐藏列降为失效摘要，200/409 并发、替换和旧版删除防护");
}

/** @param {object} ui 首用真实只读用户和临时页面。 @returns {Promise<void>} 检查遮盖碰撞、组合标识与跨刷新恢复、列顺序及交接。 */
async function check({ page, width, button, dialog, click, fill, press }) {
  const box = dialog();
  /** @param {string} action 窗口动作。 @returns {Promise<void>} 不跳过可操作性条件。 */
  const act = (action) => click(button(action, box));
  /** @returns {Promise<void>} 从原业务页打开交付设置与私人方案。 */
  async function open() {
    await click(button("导出"));
    await click(box.getByText(/交接设置/));
    await click(box.getByText("私人交接方案", { exact: true }));
    await box.getByText(/方案目录/).waitFor();
  }
  await open();
  await click(box.getByText("所属组织", { exact: true }).first());
  await box.getByLabel("输出格式").selectOption("json");
  await fill(box.getByLabel("stock输出标题"), "可用量");
  await box.getByLabel("遮盖name").check();
  await box.getByLabel("标识name").check();
  await box.getByLabel("必填stock").check();
  const entries = box.locator(".dispatch__fields .dispatch__row");
  for (let i = 0; i < 4 && (await entries.first().locator("span").first().textContent()) !== "stock"; i++) {
    await click(box.getByLabel("前移stock"));
  }
  await act("选择全部匹配");
  await act("确认");
  await box.getByText(/交付标识重复/).waitFor();
  await box.getByLabel("标识stock").check();
  await fill(box.getByLabel("方案名称"), "库位交付");
  await act("保存本次设置");
  await box.getByText(/方案目录 · 第 1 版/).waitFor();
  await press("Escape");
  await box.waitFor({ state: "hidden" });
  await page.reload();
  await page.locator(".common-table__data").getByText("支架", { exact: true }).first().waitFor();
  await open();
  await act("选择全部匹配");
  await act("应用并清空选择");
  await box.getByText(/已选择 0 条/).waitFor();
  assert(await box.getByLabel("标识stock").isChecked());
  assert(await box.getByLabel("必填stock").isChecked());
  await act("选择全部匹配");
  assert(await box.evaluate(el => el.scrollWidth <= el.clientWidth + 2));
  if (process.env.ADMIN_TEST_SCREENSHOTS) await box.locator(".presets").screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `delivery-${width}.png`) });
  const file = page.waitForEvent("download");
  await act("确认");
  const raw = await fs.readFile(await (await file).path(), "utf8");
  assert(!/垫片|螺母|支架|objectId|organization/.test(raw));
  const parsed = JSON.parse(raw);
  assert.equal(parsed.columns[0].title, "可用量");
  assert.deepEqual(parsed.rows.map(row => row[0]).sort((a, b) => a - b), [0,3,12]);
  assert(parsed.rows.every(row => row.includes("****")));
  await box.waitFor({ state: "hidden" });
  await open();
  await act("删除方案");
  await click(button("取消", page.locator(".el-message-box:visible")));
  await act("删除方案");
  await click(button("确认操作"));
  await box.getByText(/方案目录 · 第 2 版/).waitFor();
  assert.equal(await button("删除方案", box).count(), 0);
  await press("Escape");
  await box.waitFor({ state: "hidden" });
  console.log("PASS 只读交接方案跨刷新、遮盖后碰撞阻断、组合标识、零值必填、数量前移、真实 JSON 下载与取消删除", width);
}
module.exports = { verify, check };
