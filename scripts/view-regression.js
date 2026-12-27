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
