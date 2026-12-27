"use strict";

const { units } = require("./board-rules");
const { badRequest } = require("../lib/http-error");

/** value 表示另一个授权字段的标识，仅这些规则在移交时需要重写第二个字段。 */
const linked = new Set(["requiredWith", "exclusive", "ceiling", "different", "same", "either", "whenTrue", "pairUnique"]);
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
      (["ceiling", "different", "same"].includes(kind) && source.type !== target.type) ||
      (kind === "whenTrue" && target.type !== "Boolean") ||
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
  const a = Object.hasOwn(row, key) ? row[key] : undefined;
  if (linked.has(kind)) {
    const b = Object.hasOwn(row, value) ? row[value] : undefined;
    if (kind === "either" && blank(a) && blank(b)) return "本列与 " + value + " 至少填写一项";
    if (kind === "whenTrue" && b === true && blank(a)) return value + " 为是时必填";
    if (blank(b)) return;
    if (kind === "requiredWith" && blank(a)) return "填写 " + value + " 时本列必填";
    if (blank(a)) return;
    if (kind === "exclusive") return "不能与 " + value + " 同时填写";
    if (kind === "same" && a !== b) return "应与 " + value + " 一致";
    if (kind === "different" && a === b) return "不能与 " + value + " 相同";
    if (kind === "ceiling" && (typeof a === "number" ? a > b : Date.parse(a) > Date.parse(b))) return "不能大于或晚于 " + value;
  }
  if (blank(a)) return;
  if (kind === "step" && units(a) % units(Number(value))) return "应为 " + value + " 的整数倍";
  if (kind === "prefix" && !a.startsWith(value)) return "不符合指定开头";
  if (kind === "plainText" && /[\p{Cc}\p{Cf}]/u.test(a)) return "含控制字符或格式字符";
  if (kind === "code" && !matchesCode(a, value)) return "不符合编码格式 " + value;
  if (kind === "monthEnd" && new Date(Date.parse(a) + 86400000).getUTCDate() !== 1) return "不是 UTC 月末";
  if (kind === "weekday" && [0, 6].includes(new Date(a).getUTCDay())) return "UTC 日期为周末";
}
/**
 * @param {string} text 当前行编码。 @param {string} mask 已验证为不超过 64 位的固定模板。
 * @returns {boolean} 逐位核对大写英文、数字及原样标点，不运行外部表达式。
 */
function matchesCode(text, mask) {
  return text.length === mask.length && [...mask].every((token, i) =>
    token === "A" ? /[A-Z]/.test(text[i]) : token === "9" ? /[0-9]/.test(text[i]) : token === text[i]);
}
module.exports = { linked, referenced, unchanged, pair, evaluate, blank };
