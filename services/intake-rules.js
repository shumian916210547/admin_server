"use strict";
const { linked, unchanged, pair, evaluate, blank } = require("./dependent-rules");
const { badRequest } = require("../lib/http-error");

const excluded = new Set(["company", "organization", "objectId", "createdAt", "updatedAt", "ACL", "password", "authData", "sessionToken", "operation", "prototype", "constructor"]);
const supported = ["Number", "String", "Boolean", "Date"];

/**
 * @param {object} fields 已授权且与物理结构一致的 Schema 元数据。
 * @returns {object[]} 可显示且可编辑的业务标量列，不接受指针、虚拟列或系统字段。无写入。
 */
function columnsOf(fields) {
  return Object.entries(fields).filter(([key, field]) => /^[A-Za-z][A-Za-z0-9_]*$/.test(key) &&
    !excluded.has(key) && supported.includes(field.type) && field.isTable && field.editComponent &&
    !["ElInputPassword", "ElUpload", "RichTextEditor"].includes(field.editComponent) && !field.componentOption?.disabled)
    .map(([key, field]) => ({ key, type: field.type, label: String(field.chineseName || key).slice(0, 80), required: field.required === true }));
}

/**
 * @param {string} text 表格单元格。 @param {string} type 真实标量类型。
 * @param {boolean} [strict] 数字入账和新步长要求值可精确回读。旧阈值规则兼容既有数值语义。
 * @returns {string|number|boolean|null} 空白保留为空，数值与日期严格解析，非法值返回 undefined。无副作用。
 */
function convert(text, type, strict = true) {
  if (typeof text !== "string" || text.length > 512 || !text.isWellFormed() || text.includes("\u0000")) return undefined;
  const value = text.trim();
  if (!value) return null;
  if (type === "String") return value;
  if (type === "Number") {
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(value)) return undefined;
    const number = Number(value);
    if (Math.abs(number) > Number.MAX_SAFE_INTEGER || (number === 0 && /[1-9]/.test(value))) return undefined;
    return !strict || unchanged(value, number) ? number : undefined;
  }
  if (type === "Boolean") {
    if (["是", "true", "1"].includes(value)) return true;
    if (["否", "false", "0"].includes(value)) return false;
    return undefined;
  }
  const iso = /^\d{4}-\d\d-\d\d$/.test(value) ? value + "T00:00:00.000Z" : value;
  if (type === "Date" && /^\d{4}-\d\d-\d\dT/.test(iso) && Number.isFinite(Date.parse(iso)) && new Date(iso).toISOString() === iso) return iso;
}

/** @param {object[]} rules 管理员规则。 @param {object[]} columns 可见业务列。 @returns {object[]} 固定规则格式，拒绝未知类型、重复配置与过量内容，失败 400。 */
function checkRules(rules, columns) {
  if (!Array.isArray(rules) || rules.length > 12) throw badRequest("每张表最多 12 条质量规则");
  const seen = new Set();
  if (rules.filter(item => item?.kind === "pairUnique").length > 1) throw badRequest("每张表最多一个组合查重规则");
  return rules.map((rule) => {
    const { key, kind, value = "" } = rule || {};
    const column = columns.find((item) => item.key === key);
    if (typeof key !== "string" || typeof kind !== "string") throw badRequest("请提供字段与规则类型");
    const target = key + "/" + kind;
    if (!column || seen.has(target) || typeof value !== "string" || value.length > 160 || !value.isWellFormed() || value.includes("\u0000")) throw badRequest("规则字段已变化、重复或参数过长，请重新配置");
    seen.add(target);
    if (linked.has(kind)) return pair(rule, columns);
    if (column.type === "String" && kind === "code" && /^[A9./_-]{1,64}$/.test(value) && /[A9]/.test(value)) return { key, kind, value };
    if (column.type === "String" && kind === "plainText") return { key, kind, value: "" };
    if (column.type === "Date" && ["weekday", "monthEnd"].includes(kind)) return { key, kind, value: "" };
    if (column.type === "String" && kind === "prefix" && value.trim() && !/[\x00-\x1f\x7f]/.test(value)) {
      return { key, kind, value: value.trim() };
    }
    const number = convert(value, "Number", kind === "step");
    if (column.type === "Number" && kind === "step" && number > 0) return { key, kind, value: value.trim() };
    if (kind === "required" || kind === "unique") return { key, kind, value: "" };
    if (column.type === "Number" && ["min", "max"].includes(kind) && Number.isFinite(number)) return { key, kind, value: value.trim() };
    if (column.type === "String" && kind === "length" && Number.isInteger(number) && number > 0 && number <= 512) return { key, kind, value: String(number) };
    if (column.type === "String" && kind === "oneOf" && value.split("|").every((part) => part.trim())) {
      return { key, kind, value: value.split("|").map((part) => part.trim()).join("|") };
    }
    throw badRequest("规则参数与字段类型不匹配");
  });
}

/**
 * @param {object[]} rows 已转换的业务行。 @param {object[]} rules 标准化规则。
 * @returns {object[]} 仅含行号、字段与原因的异常集。空值交由必填规则处理，不把 0 或 false 当作空。
 */
function inspect(rows, rules) {
  const issues = [];
  for (const { key, kind, value } of rules) {
    const seen = new Map();
    rows.forEach((row, index) => {
      const item = Object.hasOwn(row, key) ? row[key] : undefined;
      const empty = blank(item);
      let reason = evaluate({ key, kind, value }, row);
      if (empty && kind === "required") reason = "必填值缺失";
      if (!empty) {
        if (kind === "min" && item < Number(value)) reason = "低于最小值 " + value;
        if (kind === "max" && item > Number(value)) reason = "超过最大值 " + value;
        if (kind === "length" && Array.from(item).length > Number(value)) reason = "字符数超过 " + value;
        if (kind === "oneOf" && !value.split("|").includes(item)) reason = "不在允许的取值中";
        if (kind === "unique" || (kind === "pairUnique" && Object.hasOwn(row, value) && !blank(row[value]))) {
          const identity = kind === "unique" ? item : JSON.stringify([item, row[value]]);
          if (seen.has(identity)) {
            const first = seen.get(identity);
            reason = kind === "unique" ? "范围内重复" : "与 " + value + " 的组合重复";
            if (first !== null) issues.push({ line: first, key, reason });
            seen.set(identity, null);
          } else seen.set(identity, index + 1);
        }
      }
      if (reason) issues.push({ line: index + 1, key, reason });
    });
  }
  return issues;
}

/**
 * @param {object} payload 映射后的原始列与二维文本。 @param {object[]} columns 当前模板列。 @param {object[]} rules 企业规则。
 * @returns {{rows: object[], issues: object[]}} 预检完整批次，不自动跳行或分批。形状、列或体积错误返回 400。
 */
function validateBatch({ keys, cells }, columns, rules) {
  if (!Array.isArray(keys) || !keys.length || keys.length > 24 || new Set(keys).size !== keys.length ||
    !Array.isArray(cells) || !cells.length || cells.length > 20 || keys.some((key) => !columns.some((field) => field.key === key))) {
    throw badRequest("请提供 1 至 20 行和 1 至 24 个不重复的可用列");
  }
  const fields = keys.map((key) => columns.find((field) => field.key === key));
  const issues = [];
  const invalid = new Set();
  const rows = cells.map((line, index) => {
    if (!Array.isArray(line) || line.length !== keys.length) throw badRequest("列数不一致");
    const row = {};
    fields.forEach(({ key, type }, i) => {
      const value = convert(line[i], type);
      if (value === undefined) {
        invalid.add(index + 1 + "/" + key);
        const reason = type === "Number" && typeof line[i] === "string" && Number.isFinite(convert(line[i], type, false))
          ? "数值转换会损失精度，请先修正" : "类型或长度错误";
        issues.push({ line: index + 1, key, reason });
      }
      if (value != null) row[key] = value;
    });
    if (!Object.keys(row).length && line.every((cell) => typeof cell === "string" && !cell.trim())) issues.push({ line: index + 1, key: "", reason: "空行不可导入" });
    return row;
  });
  const mandatory = columns.filter((col) => col.required && !rules.some((rule) => rule.key === col.key && rule.kind === "required"));
  issues.push(...inspect(rows, [...rules, ...mandatory.map(({ key }) => ({ key, kind: "required" }))])
    .filter((issue) => !invalid.has(issue.line + "/" + issue.key)));
  return { rows, issues };
}

/**
 * @param {object[]} rows 同一查询快照中的已授权行。 @param {object[]} before 当前规则。 @param {object[]} after 草稿。
 * @returns {object} 按行号、列与规则类型计算问题增减，不传回业务值。阈值改变但仍违规计为持续。
 */
function trialIssues(rows, before, after) {
  const collect = (rules) => new Map(rules.flatMap((rule) => inspect(rows, [rule]).map((issue) =>
    [[issue.line, issue.key, rule.kind].join("/"), { ...issue, kind: rule.kind }])));
  const saved = collect(before);
  const draft = collect(after);
  const changes = [];
  let retained = 0;
  for (const [key, issue] of draft) {
    if (saved.has(key)) retained++;
    else changes.push({ ...issue, status: "added" });
  }
  for (const [key, issue] of saved) if (!draft.has(key)) changes.push({ ...issue, status: "resolved" });
  return { changes, retained, added: draft.size - retained, resolved: saved.size - retained };
}

module.exports = { trialIssues, columnsOf, convert, checkRules, inspect, validateBatch };
