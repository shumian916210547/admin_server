"use strict";
const { badRequest } = require("../lib/http-error");
const { units } = require("./board-rules");

const scalar = ["Number", "String", "Date", "Boolean"];
// 每种读数只接受固定类型，不接收公式、当前时间、脚本或未经复核的数字转换。
const support = {
  coverage: scalar, distinct: scalar, excess: scalar, pass: ["Boolean"], overdue: ["Date"],
  runway: ["Date"], deviation: ["Number"], deficit: ["Number"], zero: ["Number"],
};

/** @param {object} input 指标字段、上下限及类型。@param {object} fields 已授权元数据。@param {object} view 已校验视图。
 * @returns {object} 可存储定义。隐藏列、密码组件、非法类型或越界阈值抛 400。无业务写入。
 */
function condition(input, fields, view) {
  const { key, kind, low, high } = input;
  if (typeof key !== "string" || !view.columns.includes(key) || typeof kind !== "string" ||
      !Object.hasOwn(support, kind) || !support[kind].includes(fields[key]?.type) ||
      [key, ...Object.keys(view.where)].some((name) => fields[name]?.editComponent === "ElInputPassword") ||
      [low, high].some((v) => v !== null && (!Number.isFinite(v) || v < 0 || (["pass", "coverage"].includes(kind) && v > 100))) ||
      (low !== null && high !== null && low > high)) throw badRequest("请核对运营指标类型、字段与非负阈值，百分比上限为 100");
  return { kind, key, low, high };
}

/** @param {number[]} values 非空有限数。@returns {number} 全体有效数值的总体标准差。归一化后再计算，避免极大值平方溢出。 */
function deviation(values) {
  const scale = Math.max(...values.map(Math.abs));
  if (!scale) return 0;
  const scaled = values.map((v) => v / scale);
  const mean = scaled.reduce((total, v) => total + v, 0) / scaled.length;
  const variance = scaled.reduce((total, v) => total + (v - mean) ** 2, 0) / scaled.length;
  return scale * Math.sqrt(Math.min(1, variance));
}

/** @param {object} definition 已复验指标。@param {unknown[][]} rows 500 行以内单列快照。@param {string} at 服务器 ISO 时间。
 * @returns {object} 只返回读数、状态、覆盖行数及样本数，不暴露源值。空样本不作零。超范围抛 400。
 */
function calculateCondition({ kind, low, high }, rows, at) {
  const count = rows.length;
  const values = rows.map((row) => row[0]).filter((v) => v != null && (typeof v !== "string" || v.trim().length));
  const samples = values.length;
  let value = null;
  if (kind === "coverage") value = count ? samples * 100 / count : null;
  else if (samples) {
    switch (kind) {
      case "distinct": value = new Set(values).size; break;
      case "excess": value = samples - new Set(values).size; break;
      case "pass": value = values.filter((v) => v === true).length * 100 / samples; break;
      case "zero": value = values.filter((v) => v === 0).length; break;
      case "deficit": value = Number(String(values.reduce((sum, v) => v < 0 ? sum - units(v) : sum, 0n)) + "e-324"); break;
      case "deviation": value = deviation(values); break;
      case "overdue":
      case "runway": {
        const now = Math.floor(Date.parse(at) / 86400000);
        const days = values.map((v) => Math.floor(Date.parse(v) / 86400000) - now);
        const future = days.filter((v) => v >= 0);
        if (kind === "overdue") value = days.length - future.length;
        else if (future.length) value = Math.min(...future);
        break;
      }
      default: throw badRequest("不支持的运营指标");
    }
  }
  if (value !== null && !Number.isFinite(value)) throw badRequest("运营读数超出可计算范围");
  const state = value === null ? "empty" : low !== null && value < low ? "low" : high !== null && value > high ? "high" : "ok";
  return { count, samples, value, state };
}
module.exports = { condition, calculateCondition };
