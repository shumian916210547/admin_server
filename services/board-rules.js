"use strict";
const { badRequest } = require("../lib/http-error");

/** @param {unknown} input 名称。 @returns {string} 去除首尾空白，拒绝控制字符、空名称与超长值。 */
function label(input) {
  if (typeof input !== "string" || !input.trim() || input.length > 36 || /[\x00-\x1f\x7f]/.test(input)) throw badRequest("请输入不超过 36 字的名称");
  return input.trim();
}

/**
 * @param {object} view 已通过 validateView 的查询。 @param {object} fields 当前企业业务字段。
 * @returns {object[]} 重建最近一次成功查询的有限标量筛选。保留 0、false、日期区间与显式精确匹配。
 */
function filters(view, fields) {
  const items = [];
  for (const [field, raw] of Object.entries(view.where)) {
    const type = fields[field].type;
    if (Array.isArray(raw) && type === "String") {
      items.push({ field, operator: "containedIn", value: raw });
    } else if (Array.isArray(raw)) {
      raw.forEach((value, index) => {
        if (value !== null) items.push({ field, value, operator: index ? "lessThanOrEqualTo" : "greaterThanOrEqualTo" });
      });
    } else {
      const operator = type === "String" && !view.exact[field] ? "contains" : "equalTo";
      items.push({ field, value: raw, operator });
    }
  }
  return items;
}

/** @param {object} input 度量、列、上下边界。 @param {object} fields 当前业务元数据。 @param {object} view 合法视图。 @returns {object} 只保留标量配置，越界抛 400。 */
function metric(input, fields, view) {
  const { kind, key, low, high } = input;
  const type = typeof key === "string" ? fields[key]?.type : undefined;
  if (typeof key !== "string" || !view.columns.includes(key) || !["count", "sum", "average", "minimum", "maximum"].includes(kind) ||
    !(kind === "count" ? ["Number", "String", "Date", "Boolean"].includes(type) : type === "Number") ||
    [low, high].some((v) => v !== null && !Number.isFinite(v)) || (low !== null && high !== null && low > high)) {
    throw badRequest("请核对指标、可见字段及上下限");
  }
  return { kind, key, low, high };
}

/**
 * @param {number} value 已校验有限数。
 * @returns {bigint} 以最短十进制表示转换成 10^-324 为单位的整数，避免分组和乘积在中间步骤溢出。
 */
function units(value) {
  const [decimal, exponent = "0"] = value.toString().split("e");
  const [integer, fraction = ""] = decimal.split(".");
  return BigInt(integer + fraction) * 10n ** BigInt(324 + Number(exponent) - fraction.length);
}

/**
 * @param {number[]} values 至多 500 个非空有限数。 @param {boolean} mean 是否平均。
 * @returns {number} 以输入数值的最短十进制表示累加，按最小量级对齐，最后转为 JS 数值。
 * 额外保留 36 位小数供平均使用。避免逐项二进制舍入令 0.1 加 0.2 误报越界及中间和溢出。非财务定点运算。
 */
function aggregate(values, mean) {
  let total = 0n;
  for (const value of values) total += units(value);
  return mean ? Number(String(total * 10n ** 36n / BigInt(values.length)) + "e-360") : Number(String(total) + "e-324");
}

/** @param {object} definition 已校验阈值。 @param {number} count 授权总行数。 @returns {object} 计数不依赖投影列内容。 */
function evaluateCount({ low, high }, count) {
  if (!Number.isSafeInteger(count) || count < 0) throw badRequest("行数超出可计算范围");
  const state = low !== null && count < low ? "low" : high !== null && count > high ? "high" : "ok";
  return { value: count, state, count, samples: count };
}

/**
 * @param {{kind:string,low:number|null,high:number|null}} definition 有效指标。 @param {unknown[][]} rows 授权快照的一列值。
 * @returns {object} 动态结果，不保存业务行；数量以实际行数计算，其余忽略空值。无样本时不显示假零。
 */
function evaluate({ kind, low, high }, rows) {
  const numbers = rows.map((row) => row[0]).filter(Number.isFinite);
  let value = null;
  if (kind === "count") return evaluateCount({ low, high }, rows.length);
  else if (numbers.length) {
    value = kind === "maximum" ? Math.max(...numbers) : kind === "minimum" ? Math.min(...numbers) :
      aggregate(numbers, kind === "average");
  }
  if (value !== null && !Number.isFinite(value)) throw badRequest("结果超出可计算范围");
  const state = value === null ? "empty" : low !== null && value < low ? "low" : high !== null && value > high ? "high" : "ok";
  return { value, state, count: rows.length, samples: numbers.length };
}
module.exports = { units, label, filters, metric, evaluate, evaluateCount };
