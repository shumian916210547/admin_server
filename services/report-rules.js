"use strict";

const { badRequest, HttpError } = require("../lib/http-error");
const { options, summarizeOperations } = require("./operations-report");
const { parameters, calendar } = require("./calendar-report");
const { units } = require("./board-rules");

/**
 * @param {object} input 业务汇总输入，key 为数值或日期列，second 可选配对列，group 可选分组列。
 * @returns {string[]} 只返回本次必要的列名，真实类型和授权由 analyze 验证。多余参数或阈值错误返回 400。
 */
function projection(input) {
  const { mode, key, group, second, floor, target, pack } = input || {};
  const single = mode === "supply";
  const dates = parameters(input || {});
  const extra = options(input || {});
  const params = extra || (single ? ["floor", "target", "pack"] : ["second", ...(dates || [])]);
  const shape = ["mode", "className", "key", "group", "filters", ...params];
  const columns = [key, ...(params.includes("second") ? [second] : []), ...(group === null ? [] : [group])];
  if ((!extra && !dates && !["supply", "gap", "value", "weighted", "ratio", "gross", "fill", "accuracy"].includes(mode)) ||
      Object.keys(input).some((name) => !shape.includes(name)) ||
      columns.some((name) => typeof name !== "string" || !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(name)) ||
      new Set(columns).size !== columns.length) throw badRequest("请选择有效且不同的业务列");
  if (single && (![floor, target, pack].every(Number.isFinite) || floor < 0 || target < floor || pack <= 0)) {
    throw badRequest("补足量不能低于非负警戒值，每包数量必须大于零");
  }
  return columns;
}

/**
 * @param {bigint} n 按 10 的 scale 次方放大的分子。
 * @param {number} scale 十进制量级，限 0、324 或 648。
 * @param {bigint} [den] 除数。 @returns {number|null} 分母为零时不伪造读数，溢出或下溢抛 422。
 */
function result(n, scale, den = 1n) {
  if (!den) return null;
  const extra = den === 1n ? 0 : 360;
  const value = Number(String(n * 10n ** BigInt(extra) / den) + "e-" + (scale + extra));
  if (!Number.isFinite(value) || (n !== 0n && !value)) throw new HttpError(422, "REPORT_RANGE", "结果超出可表示精度，请收窄范围");
  return value;
}

/**
 * @param {object} rule 已验证的计算定义。
 * @param {Array<Array<number|string|boolean|null>>} rows 完整授权标量投影，最多 2000 行。
 * @returns {object} 同一组内逐行配对，缺失、无效与实算样本单独计数，无样本不返回假零。
 */
function summarize(rule, rows) {
  const { mode } = rule;
  if (options(rule)) return summarizeOperations(rule, rows, result);
  if (parameters(rule)) return calendar(rule, rows, result);
  const single = mode === "supply";
  const pack = single ? units(rule.pack) : 0n;
  const target = single ? units(rule.target) : 0n;
  let missing = 0, invalid = 0, hits = 0;
  let total = 0n, other = 0n, positive = 0n, negative = 0n, products = 0n;
  for (const [a, b] of rows) {
    if (a == null || (!single && b == null)) { missing++; continue; }
    if ((mode === "weighted" || mode === "ratio") && b <= 0) { invalid++; continue; }
    if ((mode === "gross" || mode === "accuracy") && (a < 0 || b < 0)) { invalid++; continue; }
    if (mode === "fill" && (a < 0 || b <= 0)) { invalid++; continue; }
    const x = units(a);
    const y = single ? 0n : units(b);
    total += x;
    other += y;
    if (single && a < rule.floor) {
      hits++;
      const shortage = target - x;
      negative += shortage;
      positive += ((shortage + pack - 1n) / pack) * pack;
    } else if (mode === "gap") {
      if (x < y) { hits++; negative += y - x; }
      if (x > y) positive += x - y;
    } else if (mode === "gross") {
      if (x < y) hits++;
    } else if (mode === "fill") {
      if (x >= y) hits++;
      positive += x < y ? x : y;
    } else if (mode === "accuracy") {
      positive += x > y ? x - y : y - x;
    } else if (mode === "value" || mode === "weighted") products += x * y;
  }
  const samples = rows.length - missing - invalid;
  const base = { count: rows.length, samples, missing, invalid };
  if (!samples) return { ...base, outputs: null };
  let outputs;
  if (single) outputs = [hits, result(negative, 324), result(positive, 324), result(positive - negative, 324)];
  if (mode === "gap") outputs = [hits, result(negative, 324), result(positive, 324), result(total - other, 324)];
  if (mode === "value") outputs = [result(total, 324), result(products, 648)];
  if (mode === "weighted") outputs = [result(other, 324), result(products, 324, other)];
  if (mode === "ratio") outputs = [result(total, 324), result(other, 324), result(total * 100n, 0, other)];
  if (mode === "gross") outputs = [result(total,324),result(other,324),result(total-other,324),result((total-other)*100n,0,total),hits];
  if (mode === "fill") outputs = [hits,result(other,324),result(positive,324),result(positive*100n,0,other)];
  if (mode === "accuracy") outputs = [result(other-total,324),result(positive,324),result(positive,324,BigInt(samples)),result(positive*100n,0,total)];
  return { ...base, outputs };
}

/**
 * @param {object} rule 已授权定义。 @param {object} data 内部一次完整查询结果。
 * @returns {object} 汇总和最多 100 个分组，不含来源行或行号。超限整体拒绝，禁止截断。
 */
function calculate(rule, data) {
  const groups = new Map();
  if (rule.group !== null) {
    for (const row of data.rows) {
      const label = row.at(-1);
      if (typeof label === "string" && label.length > 120) throw badRequest("分组文字过长，请换用简短分类列");
      if (!groups.has(label)) groups.set(label, []);
      if (groups.size > 100) throw new HttpError(422, "REPORT_GROUPS", "分组超过 100 项，请收窄范围");
      groups.get(label).push(row);
    }
  }
  return {
    checkedAt: data.checkedAt,
    total: summarize(rule, data.rows),
    groups: [...groups].map(([label, rows]) => ({ label, ...summarize(rule, rows) })),
  };
}
module.exports = { projection, calculate };
