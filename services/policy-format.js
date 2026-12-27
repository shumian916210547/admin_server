"use strict";
const { badRequest } = require("../lib/http-error");
const { linked, referenced } = require("./dependent-rules");
const { checkRules } = require("./intake-rules");

/** @param {object} record 规则或字段。 @param {string[]} allowed 必填键。 @returns {boolean} 不接受额外身份、控件或查询参数。 */
function exact(record, allowed) {
  return record && typeof record === "object" && !Array.isArray(record) &&
    Object.keys(record).length === allowed.length && allowed.every((key) => Object.hasOwn(record, key));
}

/** @param {object[]} rules 原始规则。 @param {object[]} columns 可用业务列。 @returns {object[]} 统一格式和上下界，非法 400。 */
function normalize(rules, columns) {
  const clean = checkRules(rules, columns);
  for (const item of clean.filter((rule) => rule.kind === "min")) {
    const max = clean.find((rule) => rule.kind === "max" && rule.key === item.key);
    if (max && Number(max.value) < Number(item.value)) throw badRequest("最小值不能超过最大值");
  }
  return clean;
}

/** @param {object[]} rules 已验证规则。 @param {object[]} columns 仅可见可编辑标量。 @returns {object} 排除表名、人员标识和未引用字段的移交包。 */
function bundle(rules, columns) {
  const keys = referenced(rules);
  const fields = columns.filter((field) => keys.includes(field.key)).map(({ key, type }) => ({ key, type }));
  return { format: "admin-quality-v1", fields, rules: normalize(rules, columns) };
}

/**
 * @param {object} file 来自 JSON 或已核实历史版本的规则包。 @param {object[]} columns 当前目标列。
 * @param {string[]} binding 与源列一一对应的目标字段标识。
 * @returns {object[]} 校验源类型、完整引用、映射单射与目标定义。禁止猜测转换或部分跳过，失败 400。
 */
function translate(file, columns, binding) {
  if (!exact(file, ["format", "fields", "rules"]) || file.format !== "admin-quality-v1" ||
    !Array.isArray(file.fields) || file.fields.length > 24 || !Array.isArray(file.rules) || file.rules.length > 12 ||
    !file.rules.every((rule) => exact(rule, ["key", "kind", "value"])) ||
    !file.fields.every((f) => exact(f, ["key", "type"]) && typeof f.key === "string" && /^[A-Za-z][A-Za-z0-9_]{0,127}$/.test(f.key) &&
      ["String", "Number", "Date", "Boolean"].includes(f.type) && referenced(file.rules).includes(f.key)) ||
    new Set(file.fields.map((f) => f.key)).size !== file.fields.length) throw badRequest("规则文件结构或字段引用无效");
  if (!Array.isArray(binding) || binding.length !== file.fields.length || new Set(binding).size !== binding.length ||
    binding.some((key, i) => !columns.some((field) => field.key === key && field.type === file.fields[i].type))) {
    throw badRequest("请为每个来源字段选择同类型且不重复的目标列");
  }
  const keys = new Map(file.fields.map((field, i) => [field.key, binding[i]]));
  return normalize(file.rules, file.fields).map((rule) => ({
    ...rule, key: keys.get(rule.key), value: linked.has(rule.kind) ? keys.get(rule.value) : rule.value,
  }));
}

/** @param {object} rule 一条标准规则。 @returns {string} 每个字段最多一条同类型规则。 */
function id(rule) { return rule.key + "/" + rule.kind; }

/**
 * @param {object[]} current 当前全量规则。 @param {object[]} incoming 已映射规则。 @param {string} mode 叠加或替换。
 * @param {object[]} columns 当前可用字段。 @returns {object} 最终完整规则及逐项差异，超限、矛盾和错误模式拒绝。
 */
function compare(current, incoming, mode, columns) {
  if (!["overlay", "replace"].includes(mode)) throw badRequest("请选择移交方式");
  const same = new Set(incoming.map(id));
  const keep = mode === "overlay" ? current.filter((rule) => !same.has(id(rule))) : [];
  const rules = normalize([...keep, ...incoming], columns);
  const before = new Map(current.map((rule) => [id(rule), rule]));
  const after = new Map(rules.map((rule) => [id(rule), rule]));
  const changes = [...new Set([...before.keys(), ...after.keys()])].map((key) => {
    const a = before.get(key), b = after.get(key);
    return { key: (a || b).key, kind: (a || b).kind, from: a?.value, to: b?.value,
      action: !a ? "add" : !b ? "remove" : a.value !== b.value ? "update" : "keep" };
  });
  return { rules, changes, changed: changes.some((change) => change.action !== "keep") };
}
module.exports = { normalize, bundle, translate, compare };
