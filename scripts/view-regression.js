"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const filename = path.join(__dirname, "../services/table-views.service.js");
const target = { exports: {} };
/** @param {string} id 服务内部依赖。 @returns {object} 仅提供错误类型，阻止连接环境和数据库。 */
function isolated(id) {
  if (id === "../lib/http-error") return require("../lib/http-error");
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
