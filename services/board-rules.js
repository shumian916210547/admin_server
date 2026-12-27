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
    if (Array.isArray(raw)) {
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
 * @param {{kind:string,low:number|null,high:number|null}} definition 有效指标。 @param {unknown[][]} rows 授权快照的一列值。
 * @returns {object} 动态结果，不保存业务行；数量以实际行数计算，其余忽略空值。无样本时不显示假零。
 */
function evaluate({ kind, low, high }, rows) {
  const numbers = rows.map((row) => row[0]).filter(Number.isFinite);
  let value = null;
  if (kind === "count") value = rows.length;
  else if (numbers.length) {
    const sum = numbers.reduce((a, b) => a + b, 0);
    value = kind === "maximum" ? Math.max(...numbers) : kind === "minimum" ? Math.min(...numbers) :
      kind === "sum" ? sum : sum / numbers.length;
  }
  if (value !== null && !Number.isFinite(value)) throw badRequest("结果超出可计算范围");
  const state = value === null ? "empty" : low !== null && value < low ? "low" : high !== null && value > high ? "high" : "ok";
  return { value, state, count: rows.length, samples: kind === "count" ? rows.length : numbers.length };
}
module.exports = { label, filters, metric, evaluate };
