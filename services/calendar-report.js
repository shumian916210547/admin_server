"use strict";
const { badRequest } = require("../lib/http-error");
const { units } = require("./board-rules");

// 每个模型只接受指定参数，避免日期与数值列交叉解释。day 为窗口末日或核算日。
const definitions = new Map([
  ["aging", ["Number", ["day"]]], ["forecast", ["Number", ["day"]]],
  ["change", ["Number", ["day", "span"]]], ["cycle", ["Date", []]],
  ["punctual", ["Date", ["day"]]], ["load", ["Date", ["day", "span"]]],
]);
/** @param {string} iso 通过校验的标准日期或时间。 @returns {number} UTC 自 1970 年起的整数日。 */
const dateKey = (iso) => Math.floor(Date.parse(iso) / 86400000);
/** @param {object} rule 已校验字段列表前的外部输入。 @returns {string[]|null} 日期模型的附加参数；日历或天数不合法抛 400。 */
function parameters(rule) {
  const spec = definitions.get(rule.mode);
  if (!spec) return null;
  const names = spec[1];
  if (names.includes("day") && (typeof rule.day !== "string" || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(rule.day) ||
      !Number.isFinite(Date.parse(rule.day)) || new Date(rule.day).toISOString().slice(0, 10) !== rule.day)) {
    throw badRequest("请选择真实的 UTC 日期");
  }
  if (names.includes("span") && (!Number.isInteger(rule.span) || rule.span < 1 || rule.span > 366)) {
    throw badRequest("窗口天数必须是 1 到 366 的整数");
  }
  return names;
}
/** @param {object} rule 已通过参数校验的汇总定义。 @param {string} key 非分组列。 @returns {string} 所需的展示类型。 */
function columnType(rule, key) {
  const spec = definitions.get(rule.mode);
  return spec ? (key === rule.key ? "Date" : spec[0]) : "Number";
}
/**
 * @param {object} rule 通过投影与类型检查的日期报告参数。
 * @param {Array<Array>} rows 已授权完整读取的日期和金额或第二日期。 @param {Function} result 受检十进制换算。
 * @returns {object} 分组或整体汇总，仅对有效行计算。无比较基数时增长率为 null。越界报错，不写库。
 */
function calendar(rule, rows, result) {
  const { mode, span } = rule;
  const end = rule.day ? dateKey(rule.day) : null;
  const money = [0n, 0n, 0n, 0n];
  const counts = [0, 0, 0, 0];
  const lengths = [];
  const events = mode === "load" ? new Int32Array(span + 1) : null;
  let missing = 0, invalid = 0;
  for (const [date, value] of rows) {
    if (date === null || (value === null && mode !== "punctual")) { missing++; continue; }
    const start = dateKey(date);
    const age = end - start;
    if (mode === "aging" || mode === "forecast") {
      if (value < 0) { invalid++; continue; }
      const index = mode === "aging" ? (age <= 0 ? 0 : age <= 30 ? 1 : age <= 60 ? 2 : 3)
        : (age > 0 ? 0 : age >= -6 ? 1 : age >= -29 ? 2 : 3);
      money[index] += units(value);
    } else if (mode === "change") {
      if (age < 0 || age >= span * 2) { invalid++; continue; }
      const index = age < span ? 0 : 1;
      counts[index]++;
      money[index] += units(value);
    } else if (mode === "punctual") {
      const done = value === null ? null : dateKey(value);
      const open = done === null || done > end;
      counts[open ? (age > 0 ? 2 : 3) : (done <= start ? 0 : 1)]++;
    } else {
      const finish = dateKey(value);
      if (finish < start) { invalid++; continue; }
      if (mode === "cycle") lengths.push(finish - start);
      else {
        // 首尾均占用。差分扫描不按每条记录展开整段日期。
        const left = Math.max(0, start - end + span - 1);
        const right = Math.min(span - 1, finish - end + span - 1);
        if (right < left) { invalid++; continue; }
        events[left]++;
        events[right + 1]--;
      }
    }
  }
  const base = { count: rows.length, samples: rows.length - missing - invalid, missing, invalid };
  if (!base.samples) return { ...base, outputs: null };
  let outputs;
  if (mode === "aging" || mode === "forecast") outputs = money.map((n) => result(n, 324));
  if (mode === "change") {
    const [current, prior] = money;
    const comparable = counts[0] && counts[1];
    outputs = [counts[0] ? result(current, 324) : null, counts[1] ? result(prior, 324) : null,
      comparable ? result(current - prior, 324) : null,
      comparable && prior > 0n ? result((current - prior) * 100n, 0, prior) : null];
  }
  if (mode === "punctual") outputs = counts;
  if (mode === "cycle") {
    lengths.sort((a, b) => a - b);
    const n = lengths.length;
    outputs = [lengths.reduce((sum, days) => sum + days, 0) / n,
      (lengths[Math.floor(n / 2)] + lengths[Math.floor((n - 1) / 2)]) / 2,
      lengths[Math.ceil(n * 0.9) - 1], lengths[n - 1]];
  }
  if (mode === "load") {
    let concurrent = 0, peak = 0, covered = 0, overlaps = 0, total = 0;
    for (let i = 0; i < span; i++) {
      concurrent += events[i];
      if (concurrent) covered++;
      if (concurrent > 1) overlaps++;
      peak = Math.max(peak, concurrent);
      total += concurrent;
    }
    outputs = [covered, total, peak, overlaps];
  }
  return { ...base, outputs };
}
module.exports = { parameters, columnType, calendar };
