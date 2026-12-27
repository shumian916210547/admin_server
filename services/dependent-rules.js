"use strict";

const { units } = require("./board-rules");
const { badRequest } = require("../lib/http-error");

/** value 表示另一个授权字段的标识，仅这些规则在移交时需要重写第二个字段。 */
const linked = new Set(["requiredWith", "exclusive", "ceiling", "different"]);
/** @param {Array<object>} rules 当前或来源规则。 @returns {string[]} 两端引用的去重投影，交由调用方验证范围。 */
function referenced(rules) {
  return [...new Set(rules.flatMap((item) => linked.has(item.kind) ? [item.key, item.value] : [item.key]))];
}
/**
 * @param {string} text 已经通过十进制语法验证的单元格。 @param {number} value 有限候选值。
 * @returns {boolean} 按十进制有效值回读，不允许进位到另一数量。允许前导零和小数末尾零。
 */
function unchanged(text, value) {
  const [whole, fraction = ""] = text.replace(/^[+-]/, "").split(".");
  const digits = fraction.replace(/0+$/, "");
  if (digits.length > 324) return false;
  return units(Math.abs(value)) === BigInt(whole + digits || "0") * 10n ** BigInt(324 - digits.length);
}
/**
 * @param {object} rule 格式已经检查的候选。 @param {object[]} columns 受限来源列。
 * @returns {object} 规范化同一行关联规则，拒绝自指、未知、异型或错误字段。无写入。
 */
function pair(rule, columns) {
  const { key, kind, value } = rule;
  const source = columns.find((item) => item.key === key);
  const target = columns.find((item) => item.key === value);
  if (!source || !target || key === value ||
      (["ceiling", "different"].includes(kind) && source.type !== target.type) ||
      (kind === "ceiling" && !["Number", "Date"].includes(source.type))) {
    throw badRequest("请选择不同的有效关联字段，比较时请使用同一类型");
  }
  return { key, kind, value };
}
/** @param {unknown} item 已转换业务值。 @returns {boolean} 缺失或纯空白，零及否均为已填。 */
function blank(item) { return item == null || (typeof item === "string" && !item.trim()); }
/**
 * @param {object} rule 可信规则。 @param {object} row 同一行已授权标量，日期为 UTC ISO 字符串。
 * @returns {string|undefined} 只描述条件和技术列，不回传业务值，不执行用户表达式。
 */
function evaluate(rule, row) {
  const { key, kind, value } = rule;
  const a = row[key];
  if (linked.has(kind)) {
    const b = row[value];
    if (blank(b)) return;
    if (kind === "requiredWith" && blank(a)) return "填写 " + value + " 时本列必填";
    if (blank(a)) return;
    if (kind === "exclusive") return "不能与 " + value + " 同时填写";
    if (kind === "different" && a === b) return "不能与 " + value + " 相同";
    if (kind === "ceiling" && (typeof a === "number" ? a > b : Date.parse(a) > Date.parse(b))) return "不能大于或晚于 " + value;
  }
  if (blank(a)) return;
  if (kind === "step" && units(a) % units(Number(value))) return "应为 " + value + " 的整数倍";
  if (kind === "prefix" && !a.startsWith(value)) return "不符合指定开头";
  if (kind === "weekday" && [0, 6].includes(new Date(a).getUTCDay())) return "UTC 日期为周末";
}
module.exports = { linked, referenced, unchanged, pair, evaluate, blank };
