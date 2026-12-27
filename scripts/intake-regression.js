"use strict";
const assert = require("node:assert/strict");
const { columnsOf, convert, checkRules, inspect, validateBatch } = require("../services/intake-rules");
const columns = columnsOf(Object.fromEntries(["name", "amount", "active", "day", "company", "hidden", "join"].map((key, i) =>
  [key, { type: ["String", "Number", "Boolean", "Date", "String", "String", "Pointer"][i], isTable: key !== "hidden", editComponent: "ElInput", required: key === "name" }])));
const keys = columns.map((col) => col.key);
assert.deepEqual(keys, ["name", "amount", "active", "day"]);
assert.equal(convert("2026-02-29", "Date"), undefined);
assert.equal(convert("2028-02-29", "Date"), "2028-02-29T00:00:00.000Z");
assert.equal(convert("0", "Number"), 0);
assert.equal(convert("否", "Boolean"), false);
for (const bad of ["NaN", "Infinity", "0x33", "9007199254740992", "1e9"]) assert.equal(convert(bad, "Number"), undefined);
const rules = checkRules([{ key: "amount", kind: "min", value: "0" }, { key: "day", kind: "unique" },
  { key: "name", kind: "length", value: "3" }, { key: "name", kind: "oneOf", value: "甲|乙" }], columns);
const tiny = [{ key: "amount", kind: "min", value: "0.0000001" }];
assert.deepEqual(checkRules(checkRules(tiny, columns), columns), tiny);
assert.throws(() => checkRules([{ key: "amount", kind: {} }], columns), { status: 400 });
assert.throws(() => checkRules([...rules, rules[0]], columns), { status: 400 });
assert.throws(() => checkRules([{ key: "company", kind: "required" }], columns), { status: 400 });
assert.equal(validateBatch({ keys, cells: [["甲", "0", "否", "2028-02-29"]] }, columns, rules).issues.length, 0);
assert.equal(validateBatch({ keys: ["amount"], cells: [["0"]] }, columns, []).issues.length, 1);
assert.equal(inspect([{ name: "长度超标", day: "x" }, { day: "x", amount: -1 }], rules).length, 5);
assert.throws(() => validateBatch({ keys, cells: Array(21).fill([]) }, columns, []), { status: 400 });
console.log("PASS 业务字段白名单、必填、日期、数字、枚举、重复和行数上限");

const { compare, translate, bundle } = require("../services/policy-format");
const file = bundle(rules, columns);
const binding = file.fields.map((field) => field.key);
const clean = translate(file, columns, binding);
assert.deepEqual(clean, rules);
for (const value of [{ ...file, tenant: "x" }, { ...file, fields: [] }, { ...file, rules: [{ ...rules[0], script: "x" }] }]) {
  assert.throws(() => translate(value, columns, binding), { status: 400 });
}
assert.throws(() => translate(file, columns, binding.map(() => "amount")), { status: 400 });
assert.equal(compare(clean, clean, "replace", columns).changed, false);
assert.equal(compare(clean, [], "overlay", columns).changed, false);
assert.equal(compare(clean, [], "replace", columns).changes.filter((item) => item.action === "remove").length, 4);
assert.throws(() => compare(clean, [{ key: "amount", kind: "max", value: "-1" }], "overlay", columns), { status: 400 });
console.log("PASS 规则文件格式、目标映射、叠加与替换差异、无变化和矛盾阈值");

const { trialIssues } = require("../services/intake-rules");
const only = validateBatch({ keys: ["amount"], cells: [["无效"]] }, columns, [{ key: "amount", kind: "required" }]);
assert.deepEqual(only.issues.map((item) => item.reason), ["类型或长度错误", "必填值缺失"]);
const before = [{ key: "amount", kind: "min", value: "1" }, { key: "name", kind: "unique" }];
const after = [{ key: "amount", kind: "min", value: "2" }];
const result = trialIssues([{ name: "甲", amount: 0 }, { name: "甲", amount: 1 }], before, after);
assert.equal(result.added, 1);
assert.equal(result.resolved, 2);
assert.equal(result.retained, 1);
assert(!JSON.stringify(result).includes("甲"));
console.log("PASS 单元格异常不重复提示缺失，变更阈值按同一问题比较，值不外发");
