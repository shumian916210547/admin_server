"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

/**
 * @param {object} ctx 隔离集群两个企业、只读成员、有效视图与 API 助手。
 * @returns {Promise<void>} 只写合成成员指标，验证个人范围、权限、缓存和版本冲突。记录时不打印条件与记录。
 */
async function apiCheck({ api, admin, reader, other, view, company }) {
  const Parse = require("parse/node");
  /** @param {object} user 合成会话。@param {string} action 动作。@param {object} [data] 定义。@param {boolean} [csrf] 发送令牌。@returns {Promise<object>} 实际状态与内容。 */
  const send = (user, action, data = {}, csrf = true) => api(user, "/api/boards", {
    method: "POST", csrf, body: { className: "PublishRegression", action, ...data },
  });
  const spec = { kind: "deficit", label: "缺口", revision: 0, view: { ...view, where: {} }, key: "amount", low: 0, high: 3 };
  assert.equal((await send({}, "monitor.metrics")).status, 401);
  assert.equal((await send(reader, "monitor.add", spec, false)).status, 403);
  assert.equal((await send(other, "monitor.preview", spec)).status, 404);
  for (const bad of [{ kind: "sum" }, { kind: "pass" }, { kind: "overdue" }, { key: "name" }, { key: "company" },
    { kind: "coverage", high: 101 }, { low: -1 }, { key: "amount", view: { ...view, columns: ["name"] } }]) {
    assert.equal((await send(reader, "monitor.preview", { ...spec, ...bad })).status, 400);
  }
  const trial = (await send(reader, "monitor.preview", spec)).data.result;
  assert.equal(trial.value, 3.75);
  assert.equal(trial.state, "high");
  assert.deepEqual((await send(reader, "monitor.metrics")).data.items, []);
  // 仅在专用合成表暂时显示已有的日期和是非列。写两行，验证后清理并恢复元数据。
  const auth = { useMasterKey: true };
  const schema = await new Parse.Query("Schema").equalTo("company", company).equalTo("name", "PublishRegression").first(auth);
  const columns = schema.get("fields");
  const fixtures = [];
  try {
    await schema.save({ fields: { ...columns, at: { type: "Date", isTable: true, editComponent: "ElDatePicker" },
      active: { type: "Boolean", isTable: true, editComponent: "ElSwitch" } } }, auth);
    const start = Date.now();
    for (const age of [-10, 5]) {
      fixtures.push(await new Parse.Object("PublishRegression").save({
        company, name: "期限测量", active: age < 0, at: new Date(start + age * 86400000),
      }, auth));
    }
    for (const [kind, key, value] of [["pass", "active", 50], ["overdue", "at", 1], ["runway", "at", 5]]) {
      const sample = { ...spec, kind, key, view: { ...view, columns: [key], where: { name: "期限测量" } } };
      const report = (await send(reader, "monitor.preview", sample)).data.result;
      assert.equal(report.samples, 2);
      assert.equal(report.value, kind === "runway" ? Math.floor((start + 5 * 86400000) / 86400000) - Math.floor(Date.parse(report.at) / 86400000) : value);
    }
    console.log("PASS 是非值各一行占比 50%、过去十天和未来五天的真实日期参与运营指标");
  } finally {
    if (fixtures.length) await Parse.Object.destroyAll(fixtures, auth);
    await schema.save({ fields: columns }, auth);
  }
  const pair = ["订单甲", "订单甲明细"];
  const first = { ...spec, view: { ...view, where: { name: pair } } };
  const writes = await Promise.all([1, 2].map(() => send({ ...reader }, "monitor.add", first)));
  assert.deepEqual(writes.map((v) => v.status).sort(), [200, 409]);
  assert.equal((await send(reader, "monitor.add", { ...first, revision: 1, label: "不同取值", kind: "distinct",
    view: { ...view, where: { name: [...pair].reverse() } } })).status, 200);
  assert.equal((await send(reader, "monitor.add", { ...first, revision: 2, label: "单条", kind: "distinct",
    view: { ...view, where: { name: [pair[0]] } } })).status, 200);
  const find = Parse.Query.prototype.find;
  let reads = 0;
  /** @param {...unknown} args 原始查询参数。@returns {Promise<object[]>} 仅计业务查询，不改动请求与返回值。 */
  Parse.Query.prototype.find = function (...args) {
    if (this.className === "PublishRegression") reads++;
    return find.apply(this, args);
  };
  let items;
  try { items = (await send(reader, "monitor.measure")).data.items; }
  finally { Parse.Query.prototype.find = find; }
  assert.equal(reads, 2);
  assert.deepEqual(items.map((row) => row.result.value), [0, 2, 1]);
  assert.equal(items[0].result.at, items[1].result.at);
  assert.equal((await send(admin, "monitor.metrics")).data.items.length, 0);
  assert.equal((await send(reader, "metrics")).data.items.length, 0);
  assert((await send(reader, "monitor.metrics")).data.items.every((v) => !v.result));
  assert.equal((await send(reader, "monitor.inspect", { id: items[0].id, revision: 2 })).status, 409);
  assert.equal((await send(admin, "monitor.detail", { id: items[0].id, revision: 0 })).status, 404);
  console.log("PASS 运营指标隔离、匿名、CSRF、类型、隐藏列、真实负数缺口 3.75、并发与旧版本，三张卡片两次 find，反序清单复用且不同条件单查");
}

/**
 * @param {object} ui 合成物料只读成员、实际视口宽度和 UI 助手。
 * @returns {Promise<void>} 试算与实存、重查、按异常筛选和读回 CSV。数据随集群回收，失败抛错。
 */
async function browserCheck({ page, width, dialog, click, button, fill, press }) {
  const box = dialog();
  /** @param {string} text 按钮文字。@returns {Promise<void>} 单次真实点击。 */
  const act = (text) => click(button(text, box));
  await click(button("岗位与指标"));
  await act("我的指标");
  await act("运营监测");
  await box.getByText(/独立保存最多六项/).waitFor();
  for (const [kind, key, value, label] of [["coverage", "status", 100, "状态填报"], ["distinct", "status", 2, "阶段数"],
    ["excess", "status", 1, "重复状态"], ["deficit", "stock", 0, "库存缺口"], ["zero", "stock", 1, "空仓库位"]]) {
    await act("新建指标");
    await fill(box.getByLabel("方案名称"), label);
    await box.getByLabel("统计方式").selectOption(kind);
    await box.getByLabel("指标字段").selectOption(key);
    if (kind === "coverage") {
      await fill(box.getByLabel("指标上限"), "101");
      await act("试算草稿");
      await box.getByText(/百分比上限为 100/).waitFor();
      await fill(box.getByLabel("指标上限"), "");
    }
    if (kind === "zero") await fill(box.getByLabel("指标上限"), "0");
    await act("试算草稿");
    await box.getByText(new RegExp("试算 " + value + " ·")).waitFor();
    await act("保存指标");
    await box.getByText(label, { exact: true }).waitFor();
  }
  await act("我的指标");
  assert.equal(await box.getByText("空仓库位").count(), 0);
  await act("运营监测");
  await act("检查全部指标");
  await box.getByText("1 · 高于上限", { exact: true }).waitFor();
  assert.equal(await box.locator("article").count(), 5);
  assert(await box.evaluate((el) => el.scrollWidth <= el.clientWidth + 2));
  if (process.env.ADMIN_TEST_SCREENSHOTS) await box.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, "monitor-" + width + ".png") });
  await box.getByLabel("只看超出范围").check();
  const output = page.waitForEvent("download");
  await act("导出本次指标");
  const file = await output;
  const csv = await fs.readFile(await file.path(), "utf8");
  assert(csv.includes("空仓库位") && !csv.includes("库存缺口") && !csv.includes("垫片") && csv.includes("高于上限"));
  await press("Escape");
  await box.waitFor({ state: "hidden" });
  console.log("PASS 只读运营读数，填报率 100、不同值 2、重复余量 1、负余额 0、零库存 1，重读、原清单分离与例外 CSV", width);
}
module.exports = { apiCheck, browserCheck };
