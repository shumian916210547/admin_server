"use strict";

const { badRequest, HttpError } = require("../lib/http-error");
const { isTextSelection } = require("./text-selection");
const { businessFields, queryRecords } = require("./parse-data.service");

const reserved = new Set(["company", "organization", "operation", "ACL", "objectId", "authData", "sessionToken", "password", "constructor", "prototype"]);
/** @param {object} field 授权字段定义。 @returns {boolean} 仅允许简单类型，不展开指针。 */
const isScalar = (field) => ["Number", "Boolean", "String", "Date"].includes(field?.type);

/**
 * @param {unknown} value 客户端筛选值或已授权的数据。 @param {string} type 物理字段与元数据一致的类型。
 * @returns {string|number|boolean} 只接受原始标量或标准日期。类型错误抛出 400，不透传嵌套对象。
 */
function scalar(value, type) {
  if (type === "Number" && Number.isFinite(value)) return value;
  if (type === "String" && typeof value === "string") return value;
  if (type === "Boolean" && typeof value === "boolean") return value;
  if (type === "Date") {
    const iso = value?.__type === "Date" ? value.iso : value;
    if (typeof iso === "string" && Number.isFinite(Date.parse(iso)) && new Date(iso).toISOString() === iso) return iso;
  }
  throw badRequest("字段数据类型已变化，请检查配置后重新查询");
}

/**
 * @param {object} auth 认证中间件上下文。 @param {object} input 业务表名、当前展示列、已提交筛选和排序。
 * @param {{countOnly?:boolean}} [options] 行数卡只读授权总量，不返回原行。公开核对接口不提供此选项。
 * @returns {Promise<object>} 单次查询内至多 500 行、24 列的可见值，无对象 ID 或指针，无持久化。
 * @throws {HttpError} 继承查询权限和租户/组织边界，非法条件 400，容量或计数变化 422。
 */
async function analyze(auth, input, options = {}) {
  const { className, columns, filters = [], sort } = input || {};
  const fields = await businessFields(auth, className);
  const allowed = new Set(Object.keys(fields).filter((key) =>
    /^[a-zA-Z][a-zA-Z0-9_]*$/.test(key) && !reserved.has(key) && isScalar(fields[key])));
  if (Object.keys(input).some((key) => !["className", "columns", "filters", "sort"].includes(key)) ||
    !Array.isArray(columns) || !columns.length || columns.length > 24 || new Set(columns).size !== columns.length ||
    columns.some((key) => !allowed.has(key) || !fields[key].isTable) || !Array.isArray(filters) || filters.length > 40) {
    throw badRequest("请选择 1 至 24 个已授权的业务展示列并使用有效筛选");
  }
  const checked = filters.map((item) => {
    const { field, operator, value } = item || {};
    if (operator === "containedIn" && allowed.has(field) && fields[field].isFilter && fields[field].editComponent === "ElInput" &&
        fields[field].type === "String" && isTextSelection(value)) return { field, operator, value };
    if (!allowed.has(field) || !fields[field].isFilter || !fields[field].editComponent ||
      !["equalTo", "contains", "greaterThanOrEqualTo", "lessThanOrEqualTo"].includes(operator) ||
      (operator === "contains" && fields[field].type !== "String")) throw badRequest("当前筛选不支持核对，请调整条件");
    const type = fields[field].type;
    const clean = scalar(value, type);
    return { field, operator, value: type === "Date" ? { __type: "Date", iso: clean } : clean };
  });
  if (sort !== undefined && (!sort || !(allowed.has(sort.field) || ["createdAt", "updatedAt", "objectId"].includes(sort.field)))) {
    throw badRequest("无法核对该排序字段");
  }
  const order = sort === undefined ? { descending: "createdAt,objectId" } : { sort };
  const result = await queryRecords(auth, { className, filters: checked, ...order, limit: 500, select: columns }, { countOnly: options.countOnly });
  if (options.countOnly === true) return { count: result.count, checkedAt: new Date().toISOString() };
  if (result.count > 500 || result.count !== result.data.length) {
    throw new HttpError(422, "ANALYSIS_LIMIT", "超过 500 条或查询期间数量变化，请收窄条件后重试");
  }
  const rows = result.data.map((row) => columns.map((key) => row[key] == null ? null : scalar(row[key], fields[key].type)));
  if (Buffer.byteLength(JSON.stringify(rows)) > 1024 * 1024) {
    throw new HttpError(422, "ANALYSIS_BYTES", "核对内容超过 1 MiB，请减少字段或行数");
  }
  return { checkedAt: new Date().toISOString(), columns: columns.map((key) => ({ key, type: fields[key].type })), rows };
}

module.exports = { analyze };
