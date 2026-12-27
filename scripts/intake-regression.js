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

const { referenced } = require("../services/dependent-rules");
const more = columns.concat([{ key: "limit", type: "Number" }, { key: "start", type: "Date" }, { key: "vendor", type: "String" }]);
const connected = checkRules([
  { key: "name", kind: "requiredWith", value: "active" },
  { key: "vendor", kind: "exclusive", value: "amount" },
  { key: "vendor", kind: "different", value: "name" },
  { key: "start", kind: "ceiling", value: "day" },
  { key: "amount", kind: "ceiling", value: "limit" },
  { key: "day", kind: "weekday" },
  { key: "amount", kind: "step", value: "0.1" },
  { key: "name", kind: "prefix", value: "A." },
], more);
assert.equal(referenced(connected).length, 7);
assert.deepEqual(inspect([{ active: false, amount: 0, vendor: "id" }], connected).map((item) => item.key), ["name", "vendor"]);
assert.deepEqual(inspect([{ name: "A.1", day: "2026-12-25", start: "2026-12-25", amount: 0.3, limit: 0.3 }], connected), []);
assert.deepEqual(inspect([{ name: "A+1", vendor: "A+1", day: "2026-12-26", start: "2026-12-27",
  amount: 0.35, limit: 0 }], connected).map((item) => item.key), ["vendor", "vendor", "start", "amount", "day", "amount", "name"]);
for (const [kind, value] of [["requiredWith", "name"], ["different","amount"], ["exclusive","unknown"], ["ceiling","vendor"]]) {
  assert.throws(() => checkRules([{ key: "name", kind, value }], more), { status: 400 });
}
const packageRules = bundle(connected, more);
assert.equal(packageRules.fields.length, 7);
const names = more.map((field) => "dest_" + field.key);
const renamed = translate(packageRules, more.map((field, i) => ({ ...field, key: names[i] })), names);
assert.equal(renamed[0].value, "dest_active");
assert.equal(renamed.at(-1).value, "A.");
assert.throws(() => translate({ ...packageRules, fields: packageRules.fields.filter((item) => item.key !== "limit") }, more, keys), { status: 400 });
console.log("PASS 关联必填、互斥、异值、日期与数量上下文、周末、十进制整包和字面开头，移交映射不改常量");
for (const raw of ["9007199254740990.5", "0.10000000000000001", "0." + "0".repeat(323) + "4"]) {
  assert.equal(convert(raw, "Number"), undefined);
}
assert.equal(convert("+000.10000", "Number"), 0.1);
assert.equal(convert("-0.30", "Number"), -0.3);
assert.equal(convert("0." + "0".repeat(323) + "5", "Number"), 5e-324);
assert.equal(convert("\ud800", "String"), undefined);
console.log("PASS 不接受改变十进制值的导入，合法尾零、负数、最小正值准确，拒绝不完整文字");

const legacy = [{ key: "amount", kind: "min", value: "0.10000000000000001" }];
assert.deepEqual(checkRules(legacy, more), legacy);
assert.throws(() => checkRules([{ ...legacy[0], kind: "step" }], more), { status: 400 });
console.log("PASS 保留旧数值阈值规则可读性，拒绝新步长隐式进位");

const rejected = ["ElUpload", "RichTextEditor", "ElInputPassword"].map((editComponent) => ({ type: "String", isTable: true, editComponent }));
rejected.push({ type: "Number", isTable: true, editComponent: "ElInputNumber", componentOption: { disabled: true } });
assert.deepEqual(columnsOf(Object.fromEntries(rejected.map((field, i) => ["item" + i, field]))), []);
console.log("PASS 非保留字段名下的密码、文件、富文本及禁用列不接受标量导入");

{
  const business = checkRules([
    { key: "name", kind: "code", value: "AA-999" }, { key: "name", kind: "plainText" },
    { key: "day", kind: "monthEnd" }, { key: "amount", kind: "either", value: "day" },
    { key: "amount", kind: "whenTrue", value: "active" }, { key: "active", kind: "pairUnique", value: "amount" },
  ],columns);
  const ok = { name: "AZ-001", day: "2028-02-29T23:59:59.999Z", active: false, amount: 0 };
  assert.deepEqual(inspect([ok],business),[]);
  assert.equal(inspect([ok,ok,ok],business).length,3);
  const issues = inspect([{ active: true, name: "ab-9\u200B0" }, { day: "2028-02-28T00:00:00.000Z" }],business);
  assert.equal(issues.length,5);
  assert(!inspect([{ active: false }],business).some(row => row.reason.includes("为是")));
  const same = checkRules([{ key: "name", kind: "same", value: "confirm" }],[...columns,{ key: "confirm", type: "String" }]);
  assert.equal(inspect([{ name: "A", confirm: "a" },{ name: "A", confirm: "A" }],same).length,1);
  for (const rule of [{ key: "day", kind: "same", value: "name" }, { key: "name", kind: "whenTrue", value: "day" },
    { key: "name", kind: "code", value: ".*" }, { key: "name", kind: "code", value: "A".repeat(65) },
    { key: "day", kind: "pairUnique", value: "name" }]) {
    assert.throws(() => checkRules([...business,rule],columns), { status: 400 });
  }
  assert.throws(() => checkRules([{ key: "name", kind: "code", value: "A+" }],columns), { status: 400 });
  assert.equal(inspect([{}],[{ key: "toString", kind: "required" }]).length,1);
  assert.equal(inspect([{ amount: 0 }],[{ key: "amount", kind: "exclusive", value: "valueOf" }]).length,0);
  console.log("PASS 组合查重首行与零否、条件必填与备选、同型确认、闰年月末、固定编码、不可见字符和原型同名空值");
}
