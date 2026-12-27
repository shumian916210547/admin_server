"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const filename = path.join(__dirname, "../services/table-views.service.js");
const target = { exports: {} };
/** @param {string} id 服务内部依赖。 @returns {object} 仅提供错误类型，阻止连接环境和数据库。 */
function isolated(id) {
  if (id === "../lib/http-error") return require("../lib/http-error");
  if (id === "./text-selection") return require("../services/text-selection");
  if (id === "node:crypto") return require(id);
  return {};
}
new Function("require", "module", fs.readFileSync(filename, "utf8"))(isolated, target);
const { validateView } = target.exports;
const fields = Object.fromEntries(["Boolean", "Number", "String", "Date"].map((type) => [type, { type, isFilter: true, editComponent: "ElInput", isTable: true }]));
const instant = "2026-12-26T12:00:00.000Z";
const view = {
  columns: ["String", "Number"], pageSize: 10, density: "small", exact: { String: true },
  where: { Boolean: false, Number: [0, null], String: "样例", Date: [instant, instant] },
  sort: { field: "Number", direction: "desc" },
};
assert.equal(validateView(view, fields), view);
for (const change of [
  { columns: [] }, { columns: ["String"] }, { sort: { field: "company", direction: "asc" } },
  { companyId: "other" }, { exact: { Number: true } }, { where: { ...view.where, Date: "yesterday" } },
  { where: { ...view.where, Number: [3, 0] } }, { where: { ...view.where, Boolean: 0 } },
  { where: { ...view.where, String: { $ne: "x" } } }, { where: { ...view.where, String: "x".repeat(201) } },
]) assert.throws(() => validateView({ ...view, ...change }, fields), { status: 400 });
console.log("PASS 视图标量、区间、精确匹配、列与排序约束，拒绝保留字段及运算符");

const board = require("../services/board-rules");
const list = { ...view, where: { String: ["A", "B."] }, exact: {} };
assert.equal(validateView(list, fields), list);
assert.deepEqual(board.filters(list, fields), [{ field: "String", operator: "containedIn", value: ["A", "B."] }]);
for (const values of [[], ["a", "a"], [" "], [0], [{ $ne: "" }], ["a\nb"], Array.from({ length: 31 }, (_, i) => String(i))]) {
  assert.throws(() => validateView({ ...list, where: { String: values } }, fields), { status: 400 });
}
assert.throws(() => validateView({ ...list, exact: { String: true } }, fields), { status: 400 });
console.log("PASS 清单按字面集合匹配，视图及指标同义，越界、嵌套、空项、重复和模式混用拒绝");
assert.deepEqual(board.filters({ where: { amount: [0,null], flag: false, name: "甲" }, exact: { name: true } },
  { amount: { type: "Number" }, flag: { type: "Boolean" }, name: { type: "String" } }).map((v) => v.value), [0, false, "甲"]);
assert.equal(board.evaluate({ kind: "average", low: 1, high: null }, [[0], [null]]).state, "low");
assert.equal(board.evaluate({ kind: "sum", low: 0, high: null }, [[null]]).state, "empty");
assert.equal(board.evaluate({ kind: "count", low: 0, high: 0 }, []).value, 0);
assert.equal(board.evaluate({ kind: "sum", low: null, high: 0 }, [[1],[0]]).state, "high");
assert.equal(board.evaluate({ kind: "minimum", low: 0, high: 1 }, [[1],[0]]).state, "ok");
console.log("PASS 主动指标的零值、布尔、区间、缺失样本与阈值边界");

const sum = { kind: "sum", low: 0.3, high: 0.3 };
assert.deepEqual(board.evaluate(sum, [[0.1], [0.2]]), { value: 0.3, count: 2, samples: 2, state: "ok" });
assert.equal(board.evaluate(sum, [[1e20], [1], [-1e20]]).value, 1);
assert.equal(board.evaluate({ ...sum, kind: "average" }, [[0.1], [0.2]]).value, 0.15);
assert.equal(board.evaluate({ ...sum, kind: "average" }, [[Number.MAX_VALUE], [Number.MAX_VALUE]]).value, Number.MAX_VALUE);
assert.equal(board.evaluate(sum, [[5e-324]]).value, 5e-324);
assert.throws(() => board.evaluate(sum, [[Number.MAX_VALUE], [Number.MAX_VALUE]]), { status: 400 });
assert.throws(() => board.evaluateCount(sum, -1), { status: 400 });
console.log("PASS 避免十进制求和阈值误报、正负抵消丢项和平均值中途溢出，保留最终溢出错误");

const { projection, calculate } = require("../services/report-rules");
const supply = { mode: "supply", key: "amount", group: "state", floor: 1, target: 0.3, pack: 0.1 };
assert.throws(() => projection(supply), { status: 400 });
supply.floor = 0.3;
assert.deepEqual(projection(supply), ["amount", "state"]);
const rounded = calculate(supply, { rows: [[0, false], [0.1, false], [0.3, true], [null, null]] });
assert.deepEqual(rounded.total.outputs, [2, 0.5, 0.5, 0]);
assert.equal(rounded.groups.length, 3);
assert.equal(rounded.groups.at(-1).outputs, null);
const pair = { key: "x", second: "y", group: null };
const samples = { rows: [[12, 2], [0, 1], [999, 0], [1, -1], [1, null]] };
const weighted = calculate({ ...pair, mode: "weighted" }, samples).total;
assert.deepEqual(weighted, { outputs: [3, 8], missing: 1, invalid: 2, count: 5, samples: 2 });
assert.deepEqual(calculate({ ...pair, mode: "ratio" }, samples).total.outputs, [12, 3, 400]);
assert.deepEqual(calculate({ ...pair, mode: "value" }, { rows: [[1, 0.1], [1, 0.2], [-1, 0.1]] }).total.outputs, [1, 0.2]);
assert.deepEqual(calculate({ ...pair, mode: "gap" }, { rows: [[1, 2], [0, 0], [7, 3]] }).total.outputs, [1, 1, 4, 3]);
assert.deepEqual(calculate({ ...pair, mode: "weighted" }, { rows: [[1e308, 1e100]] }).total.outputs, [1e100, 1e308]);
assert.throws(() => calculate({ ...pair, mode: "value" }, { rows: [[1e308, 10]] }), { status: 422 });
assert.throws(() => calculate(supply, { rows: Array.from({ length: 101 }, (_, i) => [1, "g" + i]) }), { status: 422 });
console.log("PASS 十进制整包、边界相等、零与缺失、非正权重、负数行积、整体达成率、组数上限、溢出与大权重");

const analysis = { exports: {} };
new Function("require", "module", fs.readFileSync(path.join(__dirname, "../services/analysis.service.js"), "utf8"))(isolated, analysis);
const { boundedRows } = analysis.exports;
const limit = 1024 * 1024;
const first = { String: '汉"字' };
const full = { String: "a".repeat(limit - Buffer.byteLength(JSON.stringify([[first.String], [""]]))) };
assert.equal(Buffer.byteLength(JSON.stringify(boundedRows([first, full], ["String"], fields))), limit);
let reads = 0;
const last = { get String() { reads++; return ""; } };
assert.throws(() => boundedRows([first, { String: full.String + "a" }, last], ["String"], fields), { status: 422 });
assert.equal(reads, 0);
console.log("PASS 1 MiB 精确边界含 UTF-8 和转义，多一字节在第二行立即停止，未访问第三行");

const { condition, calculateCondition } = require("../services/condition-metrics");
/** @param {string} kind 固定业务指标。@param {Array} values 标量样本。@returns {object} 冻结 UTC 跨年基准下的读数。 */
function monitor(kind, values) {
  return calculateCondition({ kind, low: null, high: null }, values.map((v) => [v]), "2026-12-31T23:59:59.999Z");
}
assert.equal(monitor("pass", [true, false, null]).value, 50);
assert.equal(monitor("coverage", ["", "  ", false, 0]).value, 50);
assert.equal(monitor("coverage", [null]).value, 0);
assert.equal(monitor("coverage", []).value, null);
assert.equal(monitor("distinct", ["A", "a", "A ", "A", " "]).value, 3);
assert.equal(monitor("excess", [0, 1, 0, 0, null]).value, 2);
assert.equal(monitor("deficit", [-0.1, 3, -0.2]).value, 0.3);
assert.throws(() => monitor("deficit", [-Number.MAX_VALUE, -Number.MAX_VALUE]), { status: 400 });
assert.equal(monitor("deviation", [-Number.MAX_VALUE, Number.MAX_VALUE]).value, Number.MAX_VALUE);
assert.equal(monitor("deviation", [2, 2, null]).value, 0);
assert.equal(monitor("zero", [null, 0, 1, -1]).value, 1);
assert.equal(monitor("runway", ["2026-12-30", "2027-01-01"]).value, 1);
assert.equal(monitor("runway", ["2026-12-30"]).value, null);
assert.equal(monitor("overdue", ["2026-12-30", "2026-12-31", "2027-01-01", null]).value, 1);
assert.equal(monitor("overdue", [null]).value, null);
assert.throws(() => condition({ key: "field", kind: "distinct", low: null, high: null },
  { field: { type: "String", editComponent: "ElInputPassword" } }, { columns: ["field"], where: {} }), { status: 400 });
console.log("PASS 运营指标对空白、零值、否、极大数、UTC 跨年、无未来日期与密码组件的边界");

// 到期边界、跨闰日、日期缺失和基数不可用都不能静默抹零。
const asAt = { ...pair, mode: "aging", day: "2024-03-01" };
assert.deepEqual(projection(asAt), ["x", "y"]);
for (const patch of [{ day: "2025-02-29" }, { day: ["2024-03-01"] }, { span: 1 },
  { mode: "change", span: 0 }, { mode: "change", span: 1.5 }, { mode: "cycle" }]) {
  assert.throws(() => projection({ ...asAt, ...patch }), { status: 400 });
}
/** @param {number} days 相对 3 月 1 日的 UTC 日差。 @returns {string} 供离线核对的标准日期。 */
const offsetDay = (days) => new Date(Date.parse(asAt.day) + days * 86400000).toISOString();
const amounts = [[0, 0], [-1, 0.1], [-30, 0.2], [-31, 1], [-60, 2], [-61, 4], [-62, -1], [0, null]];
assert.deepEqual(calculate(asAt, { rows: amounts.map(([i, n]) => [offsetDay(i), n]) }).total,
  { count: 8, samples: 6, missing: 1, invalid: 1, outputs: [0, 0.3, 3, 4] });
assert.deepEqual(calculate({ ...asAt, mode: "forecast" },
  { rows: [-1, 0, 6, 7, 29, 30].map((i) => [offsetDay(i), 9]) }).total.outputs, [9, 18, 18, 9]);
const interval = { ...asAt, mode: "change", span: 1 };
assert.deepEqual(calculate(interval, { rows: [[offsetDay(-1), 2], [offsetDay(0), -1]] }).total.outputs, [-1, 2, -3, -150]);
assert.deepEqual(calculate(interval, { rows: [[offsetDay(-1), 0], [offsetDay(0), 2]] }).total.outputs, [2, 0, 2, null]);
assert.deepEqual(calculate({ ...pair, mode: "cycle" }, { rows: [[offsetDay(-1), offsetDay(-2)], [offsetDay(0), null]] }).total.outputs, null);
const timeline = { rows: [[-1, 0], [0, 1], [1, 1], [2, 3]].map(([x, y]) => [offsetDay(x), offsetDay(y)]) };
assert.deepEqual(calculate({ ...interval, mode: "load" }, timeline).total.outputs, [1, 2, 2, 1]);
assert.deepEqual(calculate({ ...pair, mode: "cycle" }, timeline).total.outputs, [0.75, 1, 1, 1]);
console.log("PASS UTC 闰日账龄与到期计划、等长窗口和无基数、逆序周期与同日排程，拒绝多余参数");

{
  const { settings, preview, changeLoad } = require("../services/desk-load");
  const valid = value => typeof value === "string" && value.length === 10 && value.startsWith("2026-");
  const tasks = [
    { id: "a", title: "盘点", due: "", estimate: 20 },
    { id: "b", title: "包装", due: "", estimate: 30, priority: "high" },
    { id: "c", title: "包装", due: "2026-12-29", estimate: 30, done: true },
    { id: "d", title: "安排", due: "2026-12-30", estimate: 75 },
  ];
  const calendar = settings({ week: [40,40,60,0,0,0,0], overrides: [] }, valid);
  const command = { action: "scheduleLoad", start: "2026-12-28", count: 3, selected: ["a","b"] };
  const proposal = preview(tasks, calendar, command, valid);
  assert.deepEqual(proposal.moves, [{ id: "b", due: "2026-12-28" }, { id: "a", due: "2026-12-29" }]);
  assert.equal(proposal.days[2].used - proposal.days[2].limit, 15);
  assert.equal(tasks[0].due, "");
  tasks[1].estimate = 41;
  assert.throws(() => changeLoad({ calendar }, tasks, { ...command, proposal }, valid), { status: 409 });
  assert.deepEqual(preview(tasks,calendar,command,valid).left, ["b"]);
  tasks[1].estimate = 35;
  tasks[0].priority = "high";
  assert.deepEqual(preview(tasks,calendar,command,valid).left, ["b"]);
  changeLoad({},tasks,{ action: "effort", id: "a", estimate: null, spent: 0 }, valid);
  assert.equal(tasks[0].spent, 0);
  assert(!Object.hasOwn(tasks[0], "estimate"));
  console.log("PASS 试排重要优先、撞期跳过、已完成不占用、超支保留、计划再验、清空估时与实耗零");
}

{
  const password = { ...fields, String: { ...fields.String, editComponent: "ElInputPassword" } };
  for (const item of [view, { ...view, columns: ["Number"] }, { ...view, where: {}, exact: {} }]) {
    assert.throws(() => validateView(item,password), { status: 400 });
  }
  for (const value of ["\uD800",["正常","\uDC00"]]) {
    assert.throws(() => validateView({ ...view, where: { String: value },exact: {} },fields), { status: 400 });
  }
  console.log("PASS 普通视图拒绝非保留名密码组件的筛选和展示，拒绝孤立代理字符");
}

const comparison = { rows:[[6,4],[2,4],[0,0],[null,2],[-1,2]] };
for (const mode of ["fill","accuracy","gross"]) assert.deepEqual(projection({...pair,mode}),["x","y"]);
assert.deepEqual(calculate({...pair,mode:"fill"},comparison).total,
  {count:5,missing:1,invalid:2,samples:2,outputs:[1,8,6,75]});
assert.deepEqual(calculate({...pair,mode:"gross"},comparison).total.outputs,[8,8,0,0,1]);
assert.deepEqual(calculate({...pair,mode:"gross"},{ rows:[[0,3]] }).total.outputs,[0,3,-3,null,1]);
assert.deepEqual(calculate({...pair,mode:"accuracy"},{ rows:[[0,3]] }).total.outputs,[3,3,3,null]);
assert.deepEqual(calculate({...pair,mode:"accuracy"},{ rows:[[0.1,0.2],[0.1,0]] }).total.outputs,[0,0.2,0.1,100]);
assert.deepEqual(calculate({...pair,mode:"fill",group:"status"},{ rows:[[8,2,false],[1,2,true]] }).groups.map(g => g.outputs.at(-1)),[100,50]);
console.log("PASS 毛利零销售与亏损行、交付逐行封顶、预测偏差抵消但绝对误差保留，支持空缺与分组");
