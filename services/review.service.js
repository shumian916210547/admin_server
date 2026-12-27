"use strict";
const { randomUUID } = require("node:crypto");
const { badRequest, forbidden, notFound, HttpError } = require("../lib/http-error");
const { businessFields, queryRecords } = require("./parse-data.service");
const { pool, conflict } = require("./workspace-db.service");
const { tryRowLock } = require("./row-guard.service");
const { inputs, filter, readableColumns } = require("./review-rules");

/**
 * @param {Function} handler 经领域授权、只使用固定参数 SQL 的工作区操作。
 * @returns {Promise<object>} 同一事务提交状态、审计与通知，不包含 Parse 业务写入。并发冲突 409，存储不可用 503。
 */
async function transact(handler) {
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const result = await handler(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    if (error instanceof HttpError) throw error;
    if (error.code === "23505") throw conflict();
    throw new HttpError(503, "REVIEW_STORE", "复核工作区暂不可用，请先刷新核对结果");
  } finally { client?.release(); }
}

/**
 * @param {object} ctx 可信身份、企业表与字段。 @param {string[]} ids 候选记录。 @param {boolean} [details] 是否需要展示业务值。
 * @returns {Promise<Map>} 仅返回当前用户通过正常查询入口能读取的行；列表只取标识和版本。业务值不入工作区。
 */
async function visible(ctx, ids, details = false) {
  if (!ids.length) return new Map();
  const wanted = new Set(ids);
  const keys = details ? ctx.columns.map((col) => col.key) : [];
  const result = await queryRecords(ctx.auth, { className: ctx.name, limit: 500, select: ["updatedAt", ...keys],
    filters: [{ field: "objectId", operator: "containedIn", value: [...wanted] }] }, { count: false });
  return new Map(result.data.filter((record) => wanted.has(record.objectId)).map((record) => [record.objectId, record]));
}

/** @param {object} ctx 可信上下文。 @param {string} id 待复核原记录。 @returns {Promise<object>} 以实际更新时间绑定送审版本，失效/越权均不显示。 */
async function original(ctx, id) {
  const row = (await visible(ctx, [id], true)).get(id);
  if (!row || typeof row.updatedAt !== "string") throw notFound("原记录不可访问");
  return { version: row.updatedAt, values: ctx.columns.map(({ key, label, type }) => {
    const value = type === "Date" ? row[key]?.iso : row[key];
    const scalar = ["number", "string", "boolean"].includes(typeof value);
    const full = scalar ? String(value) : "";
    return { key, label, text: full.slice(0, 512), cut: full.length > 512 };
  }) };
}

/** @param {object} ctx 会话和表。 @param {object} db 事务客户端。 @param {string} kind 事件。 @param {string} detail 说明。 @param {string|null} id 申请标识。 @returns {Promise<void>} 只追加本表审计。 */
async function log(ctx, db, kind, detail, id) {
  await db.query("INSERT INTO admin_workspace.review_event(company_id,class_name,actor,kind,detail,request_id) VALUES($1,$2,$3,$4,$5,$6)",
    [...ctx.scope, ctx.auth.userId, kind, detail, id]);
}

/** @param {object} ctx 管理员。 @param {object} data 已校验版本、启用开关与时限。 @returns {Promise<object>} 乐观更新并记账，旧申请截止时间保持不变。 */
async function configure(ctx, data) {
  return transact(async (db) => {
    const args = [...ctx.scope, data.enabled, data.hours];
    const sql = !data.revision ?
      "INSERT INTO admin_workspace.review_policy(company_id,class_name,enabled,hours,revision) VALUES($1,$2,$3,$4,1) ON CONFLICT DO NOTHING" :
      "UPDATE admin_workspace.review_policy SET enabled=$3,hours=$4,revision=revision+1 WHERE company_id=$1 AND class_name=$2 AND revision=$5";
    if (data.revision) args.push(data.revision);
    const result = await db.query(sql + " RETURNING enabled,hours,revision", args);
    if (!result.rowCount) throw conflict();
    await log(ctx, db, data.enabled ? "enabled" : "disabled", "处理时限 " + data.hours + " 小时", null);
    return result.rows[0];
  });
}

/**
 * @param {object} db 本次复核事务。 @param {object} ctx 经授权的表及用户。 @param {string} rowId 原记录。
 * @returns {Promise<string>} 取得互斥锁后按最新组织范围重查版本。不等待占用此行的写入，也不再借工作区连接。
 */
async function lockedVersion(db, ctx, rowId) {
  const locked = await tryRowLock(db, ctx.auth, ctx.name, rowId);
  const row = (await visible(ctx, [rowId])).get(rowId);
  if (!row || typeof row.updatedAt !== "string") throw notFound("原记录不可访问");
  // 先确认当前可见性，避免从争用提示推测其他组织的记录活动。
  if (!locked) throw new HttpError(409, "ROW_BUSY", "原记录正在保存，请稍后重新核对");
  return row.updatedAt;
}

/** @param {object} ctx 当前有查询权限的申请人。 @param {object} data 原记录、版本、事由及类型。 @returns {Promise<object>} 仅在管理员明确开启时创建独立申请。同一人同一行限一张在办。 */
async function submit(ctx, data) {
  return transact(async (db) => {
    if (await lockedVersion(db, ctx, data.rowId) !== data.version) throw conflict();
    const policy = (await db.query("SELECT enabled,hours,revision FROM admin_workspace.review_policy WHERE company_id=$1 AND class_name=$2 FOR SHARE", ctx.scope)).rows[0];
    if (!policy?.enabled) throw forbidden("本表未开放送审");
    if (data.revision !== policy.revision) throw conflict();
    const id = randomUUID();
    const created = await db.query(`INSERT INTO admin_workspace.review_request
      (company_id,class_name,id,applicant,row_id,row_version,reason,topic,deadline)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,now() + $9::integer * interval '1 hour') RETURNING id,deadline`,
    [...ctx.scope, id, ctx.auth.userId, data.rowId, data.version, data.text, data.topic, policy.hours]);
    await log(ctx, db, "opened", data.text, id);
    return created.rows[0];
  });
}

/** @param {object} ctx 请求人或管理员。 @param {string} id 申请。 @returns {Promise<object>} 必须同时属于本人或管理员可见申请、当前企业表、当前可见原记录。 */
async function detail(ctx, id) {
  const { auth } = ctx;
  const item = await transact(async (db) => (await db.query(`SELECT * FROM admin_workspace.review_request
    WHERE company_id=$1 AND class_name=$2 AND id=$3 AND (applicant=$4 OR $5::boolean)`,
  [...ctx.scope, id, auth.userId, auth.isAdmin])).rows[0]);
  if (!item) throw notFound();
  const source = await original(ctx, item.row_id);
  return { ...item, source, mine: auth.userId === item.applicant, changed: source.version !== item.row_version };
}

/**
 * @param {object} ctx 已认证上下文。 @param {object} data withdraw 本人撤回，approved/returned 企业管理员处理，禁止自审。
 * @returns {Promise<object>} 版本不符不得同意；状态条件更新仅允许一个处理者成功。同步追加事件和个人通知。
 */
async function close(ctx, data) {
  const item = await detail(ctx, data.id);
  const withdrawing = data.action === "withdrawn";
  if (withdrawing ? !item.mine : (!ctx.auth.isAdmin || item.mine)) throw forbidden();
  if (item.state !== "pending") throw conflict();
  return transact(async (db) => {
    if (data.action === "approved" && (item.changed || item.row_version !== data.version ||
        await lockedVersion(db, ctx, item.row_id) !== data.version)) {
      throw new HttpError(409, "REVIEW_CHANGED", "送审后原记录已更新，请退回并重新送审");
    }
    const result = await db.query(`UPDATE admin_workspace.review_request SET state=$4,closer=$5,conclusion=$6,closed_at=now()
      WHERE company_id=$1 AND class_name=$2 AND id=$3 AND state='pending' RETURNING id,state`,
    [...ctx.scope, data.id, data.action, ctx.auth.userId, data.text]);
    if (!result.rowCount) throw conflict();
    await log(ctx, db, data.action, data.text, data.id);
    if (!withdrawing) await db.query(`INSERT INTO admin_workspace.review_notice(company_id,class_name,request_id,recipient)
      VALUES($1,$2,$3,$4)`, [...ctx.scope, data.id, item.applicant]);
    return result.rows[0];
  });
}

/** @param {object} ctx 收件人。 @param {object} data 通知 ID、目标状态和原版本。 @returns {Promise<object>} 权限复查后仅变更本人通知状态。 */
async function mark(ctx, data) {
  const item = await detail(ctx, data.id);
  if (!item.mine) throw forbidden();
  return transact(async (db) => {
    const result = await db.query(`UPDATE admin_workspace.review_notice SET state=$5,revision=revision+1
      WHERE company_id=$1 AND class_name=$2 AND request_id=$3 AND recipient=$4 AND revision=$6 RETURNING revision,state`,
    [...ctx.scope, data.id, ctx.auth.userId, data.state, data.revision]);
    if (!result.rowCount) throw conflict();
    return result.rows[0];
  });
}

/**
 * @param {object} ctx 当前真实权限和表。 @param {object} body 收件人明确选定的消息版本和目标状态。
 * @returns {Promise<object>} 只操作本人授权业务行的通知，单页最多六个。版本、收件人或可见性变化时拒绝整批，不修改审批。
 */
async function markMany(ctx, body) {
  const { messages, state } = body;
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > 6) throw badRequest("请勾选本页 1 到 6 条通知");
  for (const item of messages) {
    inputs({ action: "mark", id: item?.id, revision: item?.revision, state });
    if (item.revision > 2147483647) throw badRequest("通知版本无效");
  }
  const ids = messages.map((item) => item.id);
  if (new Set(ids).size !== ids.length) throw badRequest("不能重复选择同一条通知");
  const base = [...ctx.scope, ctx.auth.userId, ids];
  const rows = await transact(async (db) => (await db.query(`SELECT id,row_id FROM admin_workspace.review_request
    WHERE company_id=$1 AND class_name=$2 AND applicant=$3 AND id=ANY($4::uuid[])`, base)).rows);
  if (rows.length !== ids.length) throw forbidden();
  const allowed = await visible(ctx, rows.map((row) => row.row_id));
  if (rows.some((row) => !allowed.has(row.row_id))) throw forbidden();
  return transact(async (db) => {
    const result = await db.query(`WITH selected AS MATERIALIZED (
        SELECT request_id FROM admin_workspace.review_notice n
        JOIN unnest($4::uuid[], $5::integer[]) AS source(id,version)
          ON n.request_id=source.id AND n.revision=source.version
        WHERE n.company_id=$1 AND n.class_name=$2 AND n.recipient=$3 ORDER BY request_id FOR UPDATE OF n
      ) UPDATE admin_workspace.review_notice SET state=$6, revision=revision+1
        WHERE company_id=$1 AND class_name=$2 AND recipient=$3 AND request_id IN (SELECT request_id FROM selected)
        AND state<>$6 AND (SELECT count(*) FROM selected)=$7`, [...base, messages.map((item) => item.revision), state, ids.length]);
    if (!result.rowCount) throw conflict();
    return { quantity: result.rowCount };
  });
}

/**
 * @param {object} ctx 认证企业、表名与真实列。 @param {object[]} results 有界的工作区候选。
 * @returns {Promise<Map>} 去重后分组读取当前权限可见的行版本，Parse 查询上限每组 500。不缓存、不在 SQL 事务内等待其他服务。
 */
async function allowedRows(ctx, results) {
  const ids = [...new Set(results.map((row) => row.row_id).filter(Boolean))];
  const merged = new Map();
  for (let i = 0; i < ids.length; i += 500) {
    const part = await visible(ctx, ids.slice(i, i + 500));
    for (const [id, row] of part) merged.set(id, row);
  }
  return merged;
}

/**
 * @param {object} body 可选原记录、分段、办理人和时限。 @param {unknown[]} args 参数占位表。 @param {string} user 当前会话用户标识。
 * @returns {string} 本表固定谓词，不接受客户端指定操作人或列。非法组合返回 400。
 */
function refine(body, args, user) {
  const { rowId = "", window = "", assignment = "", part } = body;
  if (part !== undefined && (!Number.isInteger(part) || part < 1 || part > 20)) throw badRequest("请核对清单分段");
  let extra = "";
  if (rowId !== "") {
    inputs({ action: "source", rowId });
    extra += " AND r.row_id=$" + args.push(rowId);
  }
  if (assignment !== "") {
    if (body.action !== "queue" || !["mine", "others"].includes(assignment)) throw badRequest("请核对送审人条件");
    extra += " AND r.applicant" + (assignment === "mine" ? "=" : "<>") + "$" + args.push(user);
  }
  if (window !== "") {
    if (!["queue", "mine"].includes(body.action)) throw badRequest("当前清单不支持期限筛选");
    if (window === "soon") extra += " AND r.state='pending' AND r.deadline>=now() AND r.deadline<=now()+interval '24 hours'";
    else if (window === "late") extra += " AND r.state='pending' AND r.deadline<now()";
    else if (window === "breach") extra += " AND r.state IN ('approved','returned') AND r.closed_at>r.deadline";
    else throw badRequest("请选择有效期限");
  }
  return extra;
}

/**
 * @param {object} ctx 可信企业表与用户。 @param {object} body mine、inbox 仅本人，queue 和 audit 仅管理员。
 * @returns {Promise<object>} 以事件/申请创建或通知时间过滤，旧入口最多 500 项，新分段模式先核验最多 2000 项，再按 100 项返回，只统计可见记录。
 */
async function list(ctx, body) {
  const { state, from, to, topic } = filter(body);
  const args = [...ctx.scope, state, from, to, topic];
  const audit = body.action === "audit", inbox = body.action === "inbox", mine = body.action === "mine";
  const columns = "r.id,r.row_id,r.row_version,r.topic,r.created_at,r.deadline,r.closed_at,r.state,r.reason,r.conclusion";
  const sql = audit ? `SELECT e.serial_no,e.actor,e.kind,e.detail,e.happened_at,e.request_id AS id,r.row_id,r.topic
    FROM admin_workspace.review_event e LEFT JOIN admin_workspace.review_request r ON r.id=e.request_id
    WHERE e.company_id=$1 AND e.class_name=$2 AND ($3='' OR e.kind=$3)` :
    inbox ? `SELECT ${columns},n.state AS mail,n.sent_at,n.revision FROM admin_workspace.review_notice n
      JOIN admin_workspace.review_request r ON n.request_id=r.id WHERE n.company_id=$1 AND n.class_name=$2
      AND ($3='' OR n.state=$3) AND n.recipient=$7 AND r.applicant=$7` :
      `SELECT ${columns} FROM admin_workspace.review_request r WHERE r.company_id=$1 AND r.class_name=$2
      AND ($3='' OR r.state=$3)${mine ? " AND r.applicant=$7" : ""}`;
  if (inbox || mine) args.push(ctx.auth.userId);
  const date = audit ? "e.happened_at" : inbox ? "n.sent_at" : "r.created_at";
  const order = audit ? "e.serial_no DESC" : date + " DESC,r.id";
  const extra = refine(body, args, ctx.auth.userId);
  const limit = body.part === undefined ? 500 : 2000;
  const results = await transact(async (db) => (await db.query(sql + ` AND ($4::date IS NULL OR ${date}>=($4::date::timestamp AT TIME ZONE 'UTC'))
    AND ($5::date IS NULL OR ${date}<(($5::date+1)::timestamp AT TIME ZONE 'UTC'))
    AND ($6='' OR r.topic=$6) ${extra} ORDER BY ${order} LIMIT ${limit + 1}`, args)).rows);
  if (results.length > limit) throw new HttpError(422, "REVIEW_LIMIT", "超出清单处理上限，请按原记录、日期、主题或状态收窄查询");
  const allowed = await allowedRows(ctx, results);
  const rows = results.filter((row) => (audit && !row.id) || allowed.has(row.row_id));
  const offset = body.part ? (body.part - 1) * 100 : 0;
  const items = rows.slice(offset, offset + (body.part ? 100 : limit)).map(({ row_version, ...row }) => {
    if (!audit && !inbox && body.part && row.state === "pending") {
      row.changed = allowed.get(row.row_id).updatedAt !== row_version;
    }
    return row;
  });
  return { items, asOf: new Date().toISOString(), ...(body.part ? { total: rows.length, part: body.part } : {}) };
}

/**
 * @param {object} auth BFF 会话。 @param {object} body 动作、当前业务表和操作参数。
 * @returns {Promise<object>} 复核工作区结果。每次检查真实表、查询权限和身份，业务行只读。普通成员不得查看他人队列。
 */
async function review(auth, body) {
  const data = inputs(body || {});
  const action = data.action;
  if (["queue", "audit", "configure", "approved", "returned"].includes(action) && !auth.isAdmin) throw forbidden();
  const name = body.className;
  const fields = await businessFields(auth, name);
  const ctx = { auth, name, scope: [auth.companyId, name], columns: readableColumns(fields) };
  if (action === "info") {
    const policy = await transact(async (db) => (await db.query(
      "SELECT enabled,hours,revision FROM admin_workspace.review_policy WHERE company_id=$1 AND class_name=$2", ctx.scope)).rows[0]);
    return { admin: auth.isAdmin, policy: policy || { enabled: false, hours: 24, revision: 0 } };
  }
  if (action === "configure") return configure(ctx, data);
  if (action === "source") return original(ctx, data.rowId);
  if (action === "submit") return submit(ctx, data);
  if (action === "detail") {
    const item = await detail(ctx, data.id);
    if (!auth.isAdmin) { delete item.applicant; delete item.closer; }
    delete item.company_id;
    return item;
  }
  if (action === "markMany") return markMany(ctx, body);
  if (action === "mark") return mark(ctx, data);
  if (["queue", "mine", "audit", "inbox"].includes(action)) return list(ctx, body);
  return close(ctx, data);
}
module.exports = { review };
