"use strict";

const { createHash } = require("node:crypto");
const { badRequest, HttpError } = require("../lib/http-error");
const { isTextSelection } = require("./text-selection");
const { businessFields, queryRecords } = require("./parse-data.service");

const { columnType } = require("./calendar-report");
const { projection, calculate } = require("./report-rules");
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
 * @param {Array<object>} data 已授权、限制行数的 Parse 查询结果。 @param {string[]} columns 已验证的展示列。
 * @param {object} fields 授权列类型。 @returns {Array<Array>} 逐行计算完整二维 JSON 的 UTF-8 字节数。
 * @throws {HttpError} 超过 1 MiB 当行终止，避免二次序列化整批数据，不改变上游查询大小。
 */
function boundedRows(data, columns, fields) {
  const rows = [];
  let bytes = 2;
  for (const source of data) {
    const row = columns.map((key) => {
      const value = source[key];
      return value == null ? null : scalar(value, fields[key].type);
    });
    bytes += (rows.length ? 1 : 0) + Buffer.byteLength(JSON.stringify(row));
    if (bytes > 1024 * 1024) throw new HttpError(422, "ANALYSIS_BYTES", "核对内容超过 1 MiB，请减少字段或行数");
    rows.push(row);
  }
  return rows;
}

/**
 * @param {object} auth 认证中间件上下文。 @param {object} input 业务表名、当前展示列、已提交筛选和排序。
 * @param {{publicSnapshot?:boolean,countOnly?:boolean,report?:object}} [options] report 仅为服务内部汇总定义，不传给客户端。 行数卡只读授权总量，不返回原行。公开核对接口通过 publicSnapshot 开启复验，仅返回是否一致和检查时间。
 * @returns {Promise<object>} 核对至多 500 行、24 列，内部试算最多 2000 行、3 列的可见值，无对象 ID 或指针，无持久化。
 * @throws {HttpError} 继承查询权限和租户/组织边界，非法条件 400，容量或计数变化 422。
 */
async function analyze(auth, input, options = {}) {
  const { className, columns, filters = [], sort } = input || {};
  const checking = Object.hasOwn(input || {}, "verifyRevision");
  const allowedInputs = ["className", "columns", "filters", "sort"];
  if (checking && options.publicSnapshot && typeof input.verifyRevision === "string" && /^[a-f0-9]{64}$/.test(input.verifyRevision)) {
    allowedInputs.push("verifyRevision");
  }
  if (!input || typeof input !== "object" || Object.keys(input).some(key => !allowedInputs.includes(key)) ||
      !Array.isArray(columns) || !columns.length || columns.length > 24 || new Set(columns).size !== columns.length ||
      columns.some(key => typeof key !== "string") || !Array.isArray(filters) || filters.length > 40) {
    throw badRequest("请选择 1 至 24 个已授权的业务展示列并使用有效筛选");
  }
  const fields = await businessFields(auth, className);
  const allowed = new Set(Object.keys(fields).filter((key) =>
    /^[a-zA-Z][a-zA-Z0-9_]*$/.test(key) && !reserved.has(key) && fields[key].editComponent !== "ElInputPassword" && isScalar(fields[key])));
  if (columns.some((key) => !allowed.has(key) || !fields[key].isTable)) {
    throw badRequest("请选择 1 至 24 个已授权的业务展示列并使用有效筛选");
  }
  const reporting = !!options.report;
  const bound = reporting ? 2000 : 500;
  if (reporting && columns.some((key) =>
      (key === options.report.group ? !["String", "Boolean"].includes(fields[key].type) : fields[key].type !== columnType(options.report, key)))) {
    throw badRequest("请按模型选择日期或数字列，分组需要文本或是非列");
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
  const result = await queryRecords(auth, { className, filters: checked, ...order, limit: bound, select: columns }, { countOnly: options.countOnly, report: reporting, complete: true });
  if (options.countOnly === true) return { count: result.count, checkedAt: new Date().toISOString() };
  if (result.count > bound || result.count !== result.data.length) {
    throw new HttpError(422, "ANALYSIS_LIMIT", "超过 " + bound + " 条或查询期间数量变化，请收窄条件后重试");
  }
  const rows = boundedRows(result.data, columns, fields);
  const snapshot = { checkedAt: new Date().toISOString(), columns: columns.map((key) => ({ key, type: fields[key].type })), rows };
  if (!options.publicSnapshot) return snapshot;
  // 版本只用于比较，不充当授权。每次均重新获取权限、组织范围、字段与有序行。
  const revision = createHash("sha256");
  revision.update(JSON.stringify([auth.companyId, auth.userId, className, snapshot.columns, columns.map(key => fields[key].chineseName)]));
  for (let i = 0; i < rows.length; i++) {
    const { objectId, updatedAt } = result.data[i];
    if (!objectId || !Number.isFinite(Date.parse(updatedAt))) throw new HttpError(422, "ANALYSIS_VERSION", "无法核实记录版本");
    revision.update(JSON.stringify([objectId, updatedAt, rows[i]]));
  }
  const tag = revision.digest("hex");
  if (checking) return { current: input.verifyRevision === tag, checkedAt: snapshot.checkedAt };
  return { ...snapshot, revision: tag };
}

/**
 * @param {object} auth 已认证用户。 @param {object} input 汇总定义与当前筛选。
 * @returns {Promise<object>} 调用受限内部投影，只输出汇总。复用授权、类型、字节与行数校验。
 */
async function report(auth, input) {
  const columns = projection(input);
  const data = await analyze(auth, { className: input.className, columns, filters: input.filters }, { report: input });
  return calculate(input, data);
}
/**
 * @param {object} auth 当前真实会话。 @param {object} input 业务表、原筛选、排序和唯一待查清单列。
 * @returns {Promise<object>} 只返回与清单顺序一致的逐项计数和核对时间，空缺不推断授权范围之外的存在性。
 * @throws {HttpError} 复用核对的权限、组织、行列与容量边界。无法精确对齐的结果拒绝整次交付。
 */
async function listCoverage(auth, input) {
  const { columns, filters } = input || {};
  if (!Array.isArray(columns) || columns.length !== 1 || typeof columns[0] !== "string" ||
      !Array.isArray(filters) || filters.length > 40) throw badRequest("请选择一个已应用清单");
  const matches = filters.filter((item) => item?.field === columns[0]);
  if (matches.length !== 1 || matches[0].operator !== "containedIn" || !isTextSelection(matches[0].value)) {
    throw badRequest("请按原清单核对，不能重复指定同一列");
  }
  const snapshot = await analyze(auth, input);
  const counts = new Map(matches[0].value.map((key) => [key, 0]));
  for (const [value] of snapshot.rows) {
    if (!counts.has(value)) throw new HttpError(422, "COVERAGE_MISMATCH", "清单与结果不能精确对应，请重新查询");
    counts.set(value, counts.get(value) + 1);
  }
  return { counts: [...counts.values()], checkedAt: snapshot.checkedAt };
}

module.exports = { analyze, report, boundedRows, listCoverage };
