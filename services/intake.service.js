"use strict";

const Parse = require("parse/node");
const { randomUUID, createHash } = require("node:crypto");
const { badRequest, forbidden, HttpError } = require("../lib/http-error");
const { pool, preferences, conflict } = require("./workspace-db.service");
const { resolveAccessibleOrganizationIds } = require("./organization.service");
const { businessFields, authorizeAction, applyOrganizationWriteScope, isOrganizationScopedClass,
  sanitizeAttributes, queryRecords, pointer, master, setAttributes } = require("./parse-data.service");
const { columnsOf, checkRules, inspect, validateBatch } = require("./intake-rules");
const { analyze } = require("./analysis.service");

/** @param {string} sql 固定参数查询。 @param {unknown[]} args 受限参数。 @returns {Promise<object[]>} 工作区读写，故障统一 503。 */
async function execute(sql, args) {
  try { return (await pool.query(sql, args)).rows; }
  catch { throw new HttpError(503, "INTAKE_STORAGE", "导入工作区不可用，请检查迁移与数据库"); }
}

/**
 * @param {object} auth 已认证会话。 @param {string} name 已授权的业务表。 @param {object[]} columns 真实列。
 * @param {object} change 可选的管理员规则替换，携带 revision。 @returns {Promise<object>} 企业规则快照，乐观冲突 409。
 */
async function policy(auth, name, columns, change) {
  const args = [auth.companyId, name];
  if (!change) {
    return (await execute("SELECT revision,rules FROM admin_workspace.quality_policy WHERE company_id=$1 AND class_name=$2", args))[0] ||
      { revision: 0, rules: [] };
  }
  if (!auth.isAdmin) throw forbidden();
  const rules = checkRules(change.rules, columns);
  for (const item of rules.filter((rule) => rule.kind === "min")) {
    const max = rules.find((rule) => rule.kind === "max" && rule.key === item.key);
    if (max && Number(max.value) < Number(item.value)) throw badRequest("最小值不能超过最大值");
  }
  if (!Number.isSafeInteger(change.revision) || change.revision < 0) throw badRequest("无效版本");
  args.push(JSON.stringify(rules));
  const sql = change.revision === 0 ?
    "INSERT INTO admin_workspace.quality_policy(company_id,class_name,rules,revision) VALUES($1,$2,$3,1) ON CONFLICT DO NOTHING" :
    "UPDATE admin_workspace.quality_policy SET rules=$3, revision=revision+1, changed_at=now() WHERE company_id=$1 AND class_name=$2 AND revision=$4";
  if (change.revision) args.push(change.revision);
  const [result] = await execute(sql + " RETURNING revision,rules", args);
  if (!result) throw conflict();
  return result;
}

/** @param {object} auth 有查询与新增授权的会话。 @returns {Promise<object[]>} 可写且启用的本企业组织，不能截断。 */
async function destinations(auth) {
  const scope = await resolveAccessibleOrganizationIds(auth);
  if (scope?.length === 0) return [];
  const query = new Parse.Query("Organization");
  query.equalTo("company", pointer("Company", auth.companyId));
  if (scope) query.containedIn("objectId", scope);
  query.select("name", "isActive");
  query.limit(501);
  const rows = await query.find(master);
  if (rows.length > 500) throw badRequest("可选组织过多，请缩小授权范围");
  return rows.filter((row) => row.get("isActive") !== false).map((row) => ({ id: row.id, label: row.get("name") }));
}

/**
 * @param {object} auth 查询及新增均已校验。 @param {string} name 真实业务类名。 @param {object} body 本人映射或读取参数。
 * @param {object[]} columns 允许列。 @returns {Promise<object>} 仅保存表头到字段的映射，无单元格内容。校验失败 400。
 */
async function mapping(auth, name, body, columns) {
  const scope = "intake-map:" + name;
  if (!body) return preferences(auth, scope);
  const { headers, keys, revision } = body;
  if (!Number.isInteger(revision) || revision < 0 || !Array.isArray(headers) || !headers.length ||
    headers.length > 32 || headers.some((v) => typeof v !== "string" || !v.trim() || v.length > 80) ||
    new Set(headers).size !== headers.length || !Array.isArray(keys) || keys.length !== headers.length ||
    keys.some((key) => key !== "" && !columns.some((col) => col.key === key)) ||
    new Set(keys.filter(Boolean)).size !== keys.filter(Boolean).length) throw badRequest("请检查表头与映射");
  return preferences(auth, scope, { revision, content: keys.some(Boolean) ? { headers, keys } : {} });
}

/**
 * @param {object} ctx 会话、类名、真实列、规则及经检查的组织模式。 @param {object} body 只接受字段和原始文本。
 * @returns {Promise<object>} 按已授权记录检查已有值，校验组织和配置，生成只用于核验同批输入的摘要。不会写业务数据。
 */
async function preflight({ auth, name, columns, policy: current, scoped }, body) {
  const rules = checkRules(current.rules, columns);
  const { rows, issues } = validateBatch(body, columns, rules);
  const ownership = {};
  if (scoped) {
    if (typeof body.organization !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(body.organization)) throw badRequest("请选择所属组织");
    ownership.organization = pointer("Organization", body.organization);
    await applyOrganizationWriteScope(auth, name, ownership);
  } else if (body.organization) throw badRequest("此表未启用组织范围");
  if (!issues.length) {
    for (const { key } of rules.filter((rule) => rule.kind === "unique")) {
      const type = columns.find((field) => field.key === key).type;
      const values = rows.map((row) => row[key]).filter((value) => value != null);
      if (!values.length) continue;
      const value = type === "Date" ? values.map((iso) => ({ __type: "Date", iso })) : values;
      const result = await queryRecords(auth, { className: name, filters: [{ field: key, operator: "containedIn", value }], select: [key], limit: 500 });
      if (result.count !== result.data.length) throw badRequest("同值记录过多或数据变化，请复核后重试");
      const existing = new Set(result.data.map((item) => item[key]?.iso || item[key]));
      rows.forEach((row, index) => {
        if (existing.has(row[key])) issues.push({ line: index + 1, key, reason: "当前授权范围内已有同值" });
      });
    }
  }
  const fingerprint = createHash("sha256").update(JSON.stringify([current.revision, columns, ownership, rows])).digest("hex");
  return { rows, issues, fingerprint, ownership };
}

/**
 * @param {object} ctx 已重新鉴权的写入上下文。 @param {object} checked 此请求重新校验的行及组织。
 * @param {string} ticket 10 分钟内本人预检凭据。 @returns {Promise<object>} 一次性领取后执行 Parse 事务，未知结果禁止自动重试。
 */
async function commit({ auth, name, columns, policy: current }, { rows, fingerprint, ownership }, ticket) {
  if (typeof ticket !== "string" || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(ticket)) throw badRequest("请重新预检");
  const records = [];
  for (const row of rows) {
    const attributes = {};
    for (const [key, value] of Object.entries(row)) {
      attributes[key] = columns.find((field) => field.key === key).type === "Date" ? { __type: "Date", iso: value } : value;
    }
    const record = new Parse.Object(name);
    setAttributes(record, await sanitizeAttributes(name, attributes, auth, "create"));
    setAttributes(record, ownership);
    record.set("company", pointer("Company", auth.companyId));
    records.push(record);
  }
  const ids = [auth.companyId, auth.userId, name, ticket];
  const where = " WHERE company_id=$1 AND user_id=$2 AND class_name=$3 AND id=$4";
  const taken = await execute("UPDATE admin_workspace.intake SET state='processing',changed_at=now()" + where +
    " AND fingerprint=$5 AND state='ready' AND created_at>now()-interval '10 minutes' " +
    "AND COALESCE((SELECT revision FROM admin_workspace.quality_policy WHERE company_id=$1 AND class_name=$3),0)=$6 RETURNING id",
    [...ids, fingerprint, current.revision]);
  if (!taken.length) throw new HttpError(409, "INTAKE_CONFLICT", "预检已过期、输入变化或已经执行，请先核对回执");
  try {
    const saved = await Parse.Object.saveAll(records, { ...master, transaction: true });
    if (saved.length !== records.length || saved.some((record) => !record.id)) throw new Error("incomplete");
    const [receipt] = await execute("UPDATE admin_workspace.intake SET state='committed',changed_at=now()" + where +
      " AND state='processing' RETURNING id,quantity,state", ids);
    if (!receipt) throw new Error("receipt");
    return receipt;
  } catch {
    await execute("UPDATE admin_workspace.intake SET state='uncertain',changed_at=now()" + where + " AND state='processing'", ids).catch(() => {});
    throw new HttpError(503, "INTAKE_UNKNOWN", "无法确认整批结果，请核对回执和原表，勿重复导入");
  }
}

/**
 * @param {object} auth 已认证的会话。 @param {object} body className、action 和对应参数。
 * @returns {Promise<object>} 元数据、规则检查、个人映射或执行结果。查询必须授权，写入额外要求新增，维护规则要求企业管理员。
 */
async function intake(auth, body) {
  const { className: name, action } = body || {};
  const fields = await businessFields(auth, name);
  const columns = columnsOf(fields);
  if (action === "policy") return policy(auth, name, columns, body);
  const current = await policy(auth, name, columns);
  // company 只能由会话补齐，organization 由本入口严格校验，不作为原始单元格。
  const incompatible = Object.entries(fields).some(([key, field]) =>
    !["company", "organization", "objectId", "createdAt", "updatedAt"].includes(key) &&
    field.required === true && !columns.some((col) => col.key === key));
  if (action === "options") {
    let writable = true;
    try { await authorizeAction(auth, name, "insert"); }
    catch (error) { if (error.status === 403) writable = false; else throw error; }
    const scoped = await isOrganizationScopedClass(name);
    writable = writable && !incompatible;
    return { columns, policy: current, writable, incompatible, admin: auth.isAdmin, scoped,
      organizations: writable && scoped ? await destinations(auth) : [],
      mapping: writable ? await mapping(auth, name, null, columns) : null };
  }
  if (action === "scan") {
    const rules = checkRules(current.rules, columns);
    if (!rules.length) throw badRequest("管理员尚未设置规则");
    const keys = [...new Set(rules.map((rule) => rule.key))];
    const data = await analyze(auth, { className: name, columns: keys, filters: body.filters, sort: body.sort });
    const rows = data.rows.map((row) => Object.fromEntries(keys.map((key, index) => [key, row[index]])));
    return { total: rows.length, revision: current.revision, issues: inspect(rows, rules) };
  }
  await authorizeAction(auth, name, "insert");
  if (action === "map") return mapping(auth, name, body, columns);
  if (action === "history") {
    return { items: await execute("SELECT id,state,quantity,changed_at FROM admin_workspace.intake WHERE company_id=$1 AND user_id=$2 AND class_name=$3 AND state<>'ready' ORDER BY changed_at DESC,id LIMIT 30", [auth.companyId, auth.userId, name]) };
  }
  if (!["preview", "commit"].includes(action)) throw badRequest("未知操作");
  if (incompatible) throw badRequest("存在无法批量录入的必填列，请逐条新增");
  const ctx = { auth, name, policy: current, columns, scoped: await isOrganizationScopedClass(name) };
  const checked = await preflight(ctx, body);
  if (checked.issues.length) {
    if (action === "commit") throw new HttpError(409, "INTAKE_CHANGED", "检查条件已经变化，请重新预检");
    return { issues: checked.issues };
  }
  if (action === "commit") return commit(ctx, checked, body.ticket);
  const id = randomUUID();
  const owner = [auth.companyId, auth.userId, name];
  await execute("DELETE FROM admin_workspace.intake WHERE state='ready' AND created_at<now()-interval '10 minutes' AND company_id=$1 AND user_id=$2 AND class_name=$3", owner);
  await execute("INSERT INTO admin_workspace.intake(company_id,user_id,class_name,id,fingerprint,quantity) VALUES ($1,$2,$3,$4,$5,$6)",
    [...owner, id, checked.fingerprint, checked.rows.length]);
  return { ticket: id, rows: checked.rows, issues: [], revision: current.revision };
}

module.exports = { intake };
