"use strict";
/** 离线回归入口，无参数，仅读取校验函数；不接触真实身份，断言失败退出非零。 */
const assert = require("node:assert/strict");
const { inputs, filter, readableColumns } = require("../services/review-rules");
assert.equal(filter({ action: "inbox", from: "2024-02-29", state: "new" }).from, "2024-02-29");
for (const invalid of [{ from: "2026-02-29" }, { from: "2026-02-12", to: "2026-02-11" }, { action: "mine", state: "new" }, { topic: {} }]) {
  assert.throws(() => filter(invalid), { status: 400 });
}
for (const invalid of [{ action: "configure", revision: 0, enabled: true, hours: 0 }, { action: "mark", revision: 0, id: "x" },
  { action: "source", rowId: { id: "x" } }, { action: "submit", revision: 0, rowId: "abc", text: "  ", version: new Date().toISOString() }]) {
  assert.throws(() => inputs(invalid), { status: 400 });
}
const field = { type: "String", isTable: true, editComponent: "ElInput" };
assert.deepEqual(readableColumns({ name: field, password: field, company: field }).map((col) => col.key), ["name"]);
console.log("PASS 复核操作枚举、时限、日期有效性、标识与业务列边界");
