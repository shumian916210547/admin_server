"use strict";

const { badRequest, HttpError } = require("../lib/http-error");
const { authorizeAction, queryRecords } = require("./parse-data.service");
const { checkRules, inspect } = require("./intake-rules");
const { referenced, blank } = require("./dependent-rules");
const { conflict } = require("./workspace-db.service");

/** @param {string} type 实际标量类型。 @param {unknown} value 当前表单值。 @returns {boolean} 不代填默认值，不裁剪输入，日期只收标准 UTC。 */
function scalar(type, value) {
  if (value === null) return true;
  if (type === "String") return typeof value === "string" && value.length <= 4096 && value.isWellFormed() && !value.includes("\0");
  if (type === "Boolean") return typeof value === "boolean";
  if (type === "Number") return Number.isFinite(value);
  return type === "Date" && typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}
/**
 * @param {object} rule 已按当前权限复验的规则。 @param {object} values 仅含规则涉及列的表单投影。
 * @returns {string|null} 不适用或缺值时说明未执行的原因，其他情况交给原检查逻辑。无读取或写入。
 */
function skipped({ key, kind, value }, values) {
  if (["required", "either", "exclusive"].includes(kind)) return null;
  if (kind === "whenTrue") return values[value] === true ? null : "inactive";
  if (kind === "requiredWith") return blank(values[value]) ? "inactive" : null;
  if (blank(values[key])) return "empty";
  if (["same","different","ceiling","pairUnique"].includes(kind) && blank(values[value])) return "empty";
  return null;
}
/**
 * @param {object} ctx 已验证查询权限的用户、表、可用列及当前企业规则。
 * @param {object} body formPlan 仅读取规则及所需列。formCheck 需匹配规则版本和精确列集合，编辑须提供可见原行标识和版本。
 * @returns {Promise<object>} 不创建导入票据、不改业务行。仅返回规则或异常原因，不回传同值行身份。越权 403，行或规则变化 409。
 */
async function formQuality({ auth, name, columns, current }, body) {
  const { mode, action, revision, values, objectId, updatedAt } = body;
  if (!["insert", "edit"].includes(mode)) throw badRequest("请选择新建或修改");
  await authorizeAction(auth, name, mode);
  const plan = action === "formPlan";
  const shape = ["action","className","mode", ...(plan ? [] : ["revision","values", ...(mode === "edit" ? ["objectId","updatedAt"] : [])])];
  if (Object.keys(body).some((key) => !shape.includes(key))) throw badRequest("未知的单条核查参数");
  const rules = checkRules(current.rules, columns);
  const keys = referenced(rules);
  if (plan) return { revision: current.revision, rules, keys };
  if (revision !== current.revision) throw conflict();
  if (!values || typeof values !== "object" || Array.isArray(values) || !keys.length || keys.length !== Object.keys(values).length ||
      keys.some((key) => !Object.hasOwn(values, key) || !scalar(columns.find((col) => col.key === key).type, values[key]))) {
    throw badRequest("请核对企业规则引用的列，日期须为 UTC，文本最长 4096 字符");
  }
  /** @param {object[]} terms 规则列或原行主键及已验标量组成的条件对。 @returns {Promise<object[]>} 当前可见范围内最多两条版本，无整表计数。 */
  async function matches(terms) {
    const filters = terms.map(([field, value]) => ({ field, operator: "equalTo", value }));
    const result = await queryRecords(auth, { className: name, filters, select: ["updatedAt"], limit: 2 }, { count: false });
    return result.data;
  }
  if (mode === "edit") {
    if (typeof objectId !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(objectId) || typeof updatedAt !== "string") throw badRequest("缺少原行版本");
    const [row] = await matches([["objectId", objectId]]);
    if (!row || row.updatedAt !== updatedAt) throw new HttpError(409, "FORM_VERSION", "原记录已变化或已不可见，请先核对最新版");
  }
  // checks 与当前规则顺序一一对应，禁止回传来源行、标识或候选值。旧客户端只读取 issues。
  const issues = [], checks = [];
  for (const rule of rules) {
    const { key, kind, value } = rule;
    const skip = skipped(rule, values);
    if (skip) { checks.push(skip); continue; }
    let reason = inspect([values],[rule])[0]?.reason;
    if (["unique","pairUnique"].includes(kind)) {
      const fields = kind === "unique" ? [key] : [key, value];
      const found = await matches(fields.map(field => [field, columns.find(col => col.key === field).type === "Date" ?
        { __type: "Date", iso: values[field] } : values[field]]));
      if (found.some(row => row.objectId !== objectId)) reason = kind === "unique" ?
        "当前可见范围内有其他记录使用同值" : "当前可见范围内有其他记录使用同一组合";
    }
    if (reason) issues.push({ key, reason });
    checks.push(reason ? "issue" : "pass");
  }
  return { revision, issues, checks };
}
module.exports = { formQuality };
