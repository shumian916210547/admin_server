"use strict";

const { badRequest, HttpError } = require("../lib/http-error");
const { units } = require("./board-rules");

// 每种业务口径只能接收下列参数，空数组代表只需要一列数值。
const shapes = new Map([
  ["distribution", []], ["concentration", []], ["flows", []], ["specification", ["low", "high"]],
  ["sellThrough", ["second"]], ["cartons", ["second"]], ["inspection", ["second"]],
  ["clearance", ["second"]], ["roundTrip", ["second", "tolerance"]],
]);

/** @param {object} rule 外部输入，字段权限由 analyze 统一校验。@returns {string[]|undefined} 模型字段列表，阈值错误抛 400。 */
function options(rule) {
  if (rule.mode === "specification" &&
      (!Number.isFinite(rule.low) || !Number.isFinite(rule.high) || rule.low > rule.high)) {
    throw badRequest("请提供有效的规格上下限，下限不能大于上限");
  }
  if (rule.mode === "roundTrip" && (!Number.isFinite(rule.tolerance) || rule.tolerance < 0)) {
    throw badRequest("请填写非负核差容限");
  }
  return shapes.get(rule.mode);
}

/** @param {bigint} count 整件合计。@returns {number} 整数超出安全表示范围则 422，不交付舍入件数。 */
function integer(count) {
  if (!Number.isSafeInteger(Number(count))) throw new HttpError(422, "REPORT_RANGE", "整件数量过大，请缩小查询范围");
  return Number(count);
}

/**
 * @param {object} rule 已授权模型。@param {Array[]} rows 当前分组的完整投影。@param {Function} result 受检十进制转数值。
 * @returns {object} 缺值、不适用分开计。业务约束之外不补零，结果无分母为 null。不写入。
 */
function summarizeOperations(rule, rows, result) {
  const { mode, low, high, tolerance } = rule;
  const paired = shapes.get(mode).includes("second");
  const discrete = mode === "cartons" || mode === "inspection";
  const limit = mode === "roundTrip" ? units(tolerance) : 0n;
  let missing = 0, invalid = 0;
  const values = [];
  for (const [a, b] of rows) {
    if (a == null || (paired && b == null)) { missing++; continue; }
    if ((discrete && (![a, b].every(Number.isSafeInteger) || a < 0 || b < 0)) ||
        (mode === "cartons" && b === 0) || (mode === "inspection" && (!a || b > a)) ||
        (mode === "concentration" && a < 0) ||
        (["sellThrough", "clearance"].includes(mode) && (a < 0 || b < 0))) {
      invalid++;
      continue;
    }
    values.push([a, b]);
  }
  const samples = values.length;
  const base = { count: rows.length, samples, missing, invalid };
  if (!samples) return { ...base, outputs: null };
  /** @param {bigint} a 分子。@param {bigint} b 分母。@returns {number|null} 百分数，无基数为空。 */
  const percent = (a, b) => result(a * 100n, 0, b);
  /** @param {bigint} scaled 对齐的金额或数量。@returns {number} 输出有限十进制数。 */
  const amount = scaled => result(scaled, 324);
  let outputs;
  if (mode === "distribution") {
    const sorted = values.map(([a]) => a).sort((a, b) => a - b);
    /** @param {number} p 整数百分位。@returns {number} 最近秩，不在观测值间插值。 */
    const quantile = p => sorted[Math.ceil(samples * p / 100) - 1];
    outputs = [sorted[0], quantile(25), quantile(50), quantile(90), quantile(95), sorted.at(-1)];
  } else if (mode === "concentration") {
    const sorted = values.map(([a]) => a).sort((a, b) => b - a).map(units);
    const total = sorted.reduce((sum, value) => sum + value, 0n);
    let cumulative = 0n, index = 0;
    while (cumulative * 5n < total * 4n) cumulative += sorted[index++];
    outputs = [amount(total), percent(sorted[0], total), total ? index : null, percent(BigInt(index), total ? BigInt(samples) : 0n)];
  } else if (mode === "specification") {
    const below = values.filter(([a]) => a < low).length;
    const above = values.filter(([a]) => a > high).length;
    const passed = samples - below - above;
    outputs = [below, passed, above, percent(BigInt(passed), BigInt(samples))];
  } else if (mode === "cartons") {
    let full = 0n, loose = 0n, extra = 0n, space = 0n;
    for (const [a, b] of values) {
      const count = BigInt(a), size = BigInt(b), rem = count % size;
      full += count / size;
      if (rem) { loose += rem; extra++; space += size - rem; }
    }
    outputs = [full, loose, full + extra, space].map(integer);
  } else {
    // x、y 为两列合计，其他累计量按业务口径分别收集，不把异行的差异相互抵消。
    let x = 0n, y = 0n, positive = 0n, negative = 0n, hits = 0;
    for (const [a, b] of values) {
      const first = discrete ? BigInt(a) : units(a), second = !paired ? 0n : discrete ? BigInt(b) : units(b);
      x += first;
      y += second;
      if (mode === "flows") {
        if (first > 0n) positive += first;
        else if (first < 0n) negative -= first;
        else hits++;
      } else if (mode === "inspection" && second > 0n) hits++;
      else if (mode === "sellThrough" && !second && first > 0n) hits++;
      else if (mode === "clearance") {
        if (first > second) positive += first - second;
        else if (first < second) negative += second - first;
        else hits++;
      } else if (mode === "roundTrip") {
        const diff = second - first;
        if (diff > limit) positive += diff;
        else if (diff < -limit) negative -= diff;
        else hits++;
      }
    }
    if (mode === "flows") outputs = [amount(positive), amount(negative), amount(x), amount(positive + negative), hits];
    if (mode === "inspection") outputs = [integer(x), integer(y), integer(x - y), hits, result(y * 1000000n, 0, x)];
    if (mode === "sellThrough") outputs = [amount(x), amount(y), percent(x, x + y), hits];
    if (mode === "clearance") outputs = [hits, amount(positive), amount(negative), amount(x - positive), percent(x - positive, x)];
    if (mode === "roundTrip") outputs = [hits, samples - hits, amount(positive), amount(negative), percent(BigInt(hits), BigInt(samples))];
  }
  return { ...base, outputs };
}

module.exports = { options, summarizeOperations };
