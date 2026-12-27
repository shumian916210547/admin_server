"use strict";
const Parse = require("parse/node");
const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { badRequest, forbidden, notFound, HttpError } = require("../lib/http-error");
const { master, pointer, objectId, getAuthContext, businessFields, authorizeAction, isOrganizationScopedClass } = require("./parse-data.service");
const { resolveAccessibleOrganizationIds } = require("./organization.service");
const { pool, conflict, preferences } = require("./workspace-db.service");

/** @param {string} sql 固定查询。 @param {unknown[]} args 参数。 @returns {Promise<object[]>} 冲突或存储异常不泄露底层 SQL。 */
async function read(sql, args) {
  try { return (await pool.query(sql, args)).rows; }
  catch (error) {
    if (error.code === "23505") throw new HttpError(409, "ACCESS_DUPLICATE", "此操作已有在办申请，请查看进度");
    throw new HttpError(503, "ACCESS_STORE", "权限工作区不可用，请核对迁移");
  }
}

/** @param {object} auth 会话。 @param {string} type 内部固定类名。 @returns {Parse.Query} 始终绑定当前企业。 */
function tenant(auth, type) { return new Parse.Query(type).equalTo("company", pointer("Company", auth.companyId)); }
/** @param {unknown} id 成员或路由 ID。 @returns {string} 通过校验的标识。 */
function identifier(id) {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw badRequest("请选择有效成员和业务页");
  return id;
}
/** @param {unknown} text 申请、决定或核验说明。 @returns {string} 简短纯文本，无控制字符。 */
function note(text) {
  if (typeof text !== "string" || !text.trim() || text.length > 300 || /[\x00-\x1f\x7f]/.test(text)) throw badRequest("请填写 1 至 300 字的单行说明");
  return text.trim();
}

/** @param {object} auth 会话。 @param {string} id 目标人员。 @returns {Promise<object>} 本人或管理员查询本企业普通成员。不可用账户不生成结论，拒绝代登录。 */
async function subject(auth, id) {
  identifier(id);
  if (id === auth.userId) {
    if (auth.isAdmin) throw forbidden("请核对普通成员，禁止自审");
    return auth;
  }
  if (!auth.isAdmin) throw forbidden();
  const user = await tenant(auth, "_User").equalTo("objectId", id).select("isDelete").first(master);
  if (!user || user.get("isDelete")) throw notFound("成员不可用");
  let target;
  try { target = await getAuthContext(id); }
  catch (error) { if ([401, 403].includes(error.status)) throw notFound("当前无法确认成员状态"); throw error; }
  if (target.isAdmin || target.companyId !== auth.companyId) throw notFound("请核对本企业普通成员");
  return target;
}

/**
 * @param {object} target 已核对公司和当前身份的普通成员。 @param {string} pageId 岗位分配的业务页。
 * @returns {Promise<object>} 实际读写权限、有效组织标识、岗位与页面快照，不读取业务值，不提供任何访问令牌。
 */
async function inspect(target, pageId) {
  identifier(pageId);
  if (!(target.role?.get("module") || []).some((route) => objectId(route) === pageId)) throw forbidden("页面未分配");
  const page = await tenant(target, "Route").equalTo("objectId", pageId).equalTo("pageComponent", "/Wrapper").first(master);
  if (!page) throw notFound();
  const name = page.get("targetClass");
  await businessFields(target, name);
  const matches = await tenant(target, "Route").equalTo("targetClass", name).limit(2).find(master);
  if (matches.length !== 1) throw badRequest("目标表路由不唯一，请管理员核对");
  const actions = ["query"];
  for (const key of ["insert", "edit", "remove"]) {
    try { await authorizeAction(target, name, key); actions.push(key); }
    catch (error) { if (error.status !== 403) throw error; }
  }
  const scoped = await isOrganizationScopedClass(name);
  const areas = scoped ? (await resolveAccessibleOrganizationIds(target)).sort() : null;
  if (areas && areas.length > 500) throw badRequest("有效组织超过 500，请联系管理员核对");
  return { person: target.userId, pageId, className: name, roleId: target.roleId, actions, areas };
}

/** @param {object} target 本人或管理员指定的普通成员。 @returns {Promise<object>} 只列已分配的本企业动态业务页，查询权在检查时单独验证。 */
async function pages(target) {
  const ids = (target.role?.get("module") || []).map(objectId).filter(Boolean);
  if (ids.length > 500) throw badRequest("页面过多，请管理员检查岗位");
  const rows = ids.length ? await tenant(target, "Route").containedIn("objectId", ids).equalTo("pageComponent", "/Wrapper")
    .select("name").limit(500).find(master) : [];
  return { role: target.role?.get("name") || "未分配", pages: rows.map((row) => ({ id: row.id, name: String(row.get("name") || "").slice(0, 80) })) };
}

/** @param {object} auth 本企业普通成员。 @param {object} body 申请的操作、理由。 @returns {Promise<object>} 只记录实际权限的反向变更意愿，拒绝重复在办。 */
async function submit(auth, body) {
  if (auth.isAdmin || !["insert", "edit", "remove"].includes(body.capability)) throw forbidden();
  const current = await inspect(auth, body.pageId);
  if (!isDeepStrictEqual(body.expected, current)) throw conflict();
  const requested = !current.actions.includes(body.capability);
  const rows = await read(`INSERT INTO admin_workspace.access_case(id,company_id,person,page_id,class_name,capability,requested,reason)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,state`, [randomUUID(), auth.companyId, auth.userId, current.pageId,
    current.className, body.capability, requested, note(body.note)]);
  return rows[0];
}

/**
 * @param {object} auth 本人仅可撤回，管理员可处理他人申请。 @param {object} body ID、目标动作、说明。
 * @returns {Promise<object>} 仅条件更新申请，确认生效需按当时权限重新核实；不写 Role、成员、授权或业务记录。
 */
async function transition(auth, body) {
  const { action, id } = body;
  if (typeof id !== "string" || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) throw badRequest("无效申请");
  const cancel = action === "cancelled";
  if (!cancel && !auth.isAdmin) throw forbidden();
  const args = [auth.companyId, id];
  const [row] = await read("SELECT * FROM admin_workspace.access_case WHERE company_id=$1 AND id=$2", args);
  if (!row || (cancel && row.person !== auth.userId)) throw notFound();
  if (!cancel && row.person === auth.userId) throw forbidden();
  if (action === "verified" || action === "accepted") {
    const target = await subject(auth, row.person);
    const now = await inspect(target, row.page_id);
    if (now.className !== row.class_name || (action === "verified") !== (now.actions.includes(row.capability) === row.requested)) {
      throw new HttpError(409, "ACCESS_MISMATCH", "权限现状与本步骤不符，请先核实原页面和岗位");
    }
  }
  let sql;
  const where = " WHERE company_id=$1 AND id=$2";
  if (cancel) {
    sql = "UPDATE admin_workspace.access_case SET state='cancelled',finished_at=now()" + where + " AND state='open' AND person=$3";
    args.push(auth.userId);
  } else {
    args.push(auth.userId, note(body.note), action);
    sql = ["denied", "accepted"].includes(action) ?
      "UPDATE admin_workspace.access_case SET reviewer=$3,decision=$4,state=$5,decided_at=now()" + where + " AND state='open'" :
      "UPDATE admin_workspace.access_case SET verified_by=$3,final_note=$4,state=$5,finished_at=now()" + where + " AND state='accepted'";
  }
  const [changed] = await read(sql + " RETURNING id,state", args);
  if (!changed) throw conflict();
  return changed;
}

/**
 * @param {object} auth 管理员身份。 @param {object} body 拟复核成员、页面、核查意见、有效天数、原始快照。
 * @returns {Promise<object>} 同一快照只能确认当前看到的实际权限。保留每次记录，历史结论不能代替在线鉴权。
 */
async function certify(auth, body) {
  if (!["retain", "adjust"].includes(body.decision) || !Number.isInteger(body.days) || body.days < 1 || body.days > 365) {
    throw badRequest("请选择结论和 1 至 365 天复查周期");
  }
  const snapshot = await inspect(await subject(auth, body.person), body.pageId);
  if (!isDeepStrictEqual(snapshot, body.expected)) throw conflict();
  const [row] = await read(`INSERT INTO admin_workspace.certification(id,company_id,person,page_id,class_name,reviewer,due_at,reason,decision,captured)
    VALUES($1,$2,$3,$4,$5,$6,now()+$7::integer*interval '1 day',$8,$9,$10) RETURNING id`,
  [randomUUID(), auth.companyId, body.person, body.pageId, snapshot.className, auth.userId, body.days,
    note(body.note), body.decision, JSON.stringify(snapshot)]);
  return row;
}

/** @param {unknown} page 从 1 开始的页号。 @returns {number} 每次 20 条，越界报 400。 */
function offset(page = 1) {
  if (!Number.isSafeInteger(page) || page < 1 || page > 10000) throw badRequest("请核对页数");
  return (page - 1) * 20;
}

/**
 * @param {object} auth 当前企业管理员。 @param {object} body 名称片段或 #成员标识、页号。
 * @returns {Promise<object>} 先过滤不可办理账号再分页。服务端指定本企业，只返回标识与姓名。角色异常过多拒绝猜测。
 */
async function directory(auth, body) {
  if (!auth.isAdmin) throw forbidden();
  const { term = "" } = body;
  if (typeof term !== "string" || term.length > 65 || /[\x00-\x1f\x7f]/.test(term)) throw badRequest("请缩短成员搜索条件");
  const skip = offset(body.page);
  const roles = await tenant(auth, "Role").equalTo("systemKey", "system.administrator").select("objectId").limit(101).find(master);
  if (roles.length > 100) throw badRequest("管理员岗位异常，请核对配置");
  const admins = (auth.company.get("admin") || []).map(objectId).filter(Boolean);
  const q = Parse.Query.or(new Parse.Query("_User").doesNotExist("frozenUntil"),
    new Parse.Query("_User").lessThanOrEqualTo("frozenUntil", new Date()))
    .equalTo("company", pointer("Company", auth.companyId)).notEqualTo("isDelete", true);
  if (roles.length) q.notContainedIn("role", roles);
  if (admins.length) q.notContainedIn("objectId", admins);
  const key = term.trim();
  if (key.startsWith("#")) q.equalTo("objectId", identifier(key.slice(1)));
  else if (key) q.contains("name", key);
  const records = await q.select("name").ascending("name", "objectId").limit(21).skip(skip).find(master);
  return { more: records.length > 20, people: records.slice(0, 20).map((user) =>
    ({ id: user.id, name: String(user.get("name") || "成员").slice(0, 60) })) };
}

/** @param {object} auth 当前企业管理员。 @returns {Promise<object>} 一次查询生成待处理分布，七天从各申请当前办理阶段开始。到期按每人每页最新复查，不写权限。 */
async function backlog(auth) {
  const [summary] = await read(`WITH latest AS (
    SELECT DISTINCT ON (person,page_id) due_at,decision FROM admin_workspace.certification
    WHERE company_id=$1 ORDER BY person,page_id,created_at DESC,id)
    SELECT * FROM (
      SELECT count(*) FILTER(WHERE state='open')::int AS open,
        count(*) FILTER(WHERE state='accepted')::int AS accepted,
        count(*) FILTER(WHERE COALESCE(decided_at,created_at)<=now()-interval '168 hours')::int AS stale
      FROM admin_workspace.access_case WHERE company_id=$1 AND state IN ('open','accepted')
    ) cases CROSS JOIN (
      SELECT count(*) FILTER(WHERE due_at<=now())::int AS due,
        count(*) FILTER(WHERE due_at>now() AND due_at<=now()+interval '168 hours')::int AS soon,
        count(*) FILTER(WHERE decision='adjust')::int AS adjust FROM latest
    ) certificates`, [auth.companyId]);
  return summary;
}

/**
 * @param {object} auth 企业管理员。 @param {object} body 成员标识、页面标识和页号。
 * @returns {Promise<object>} 依原始时间合并申请、批准/拒绝、核验/停止/撤回及复查登记，保留历史目标类名，不复制业务行或授权快照。
 */
async function timeline(auth, body) {
  const args = [auth.companyId, identifier(body.person), identifier(body.pageId), offset(body.page)];
  const rows = await read(`WITH cases AS (
    SELECT * FROM admin_workspace.access_case WHERE company_id=$1 AND person=$2 AND page_id=$3
  ), events AS (
    SELECT id,created_at AS at,0 AS step,class_name,capability,requested,'submitted' AS event,person AS actor,reason AS note FROM cases
    UNION ALL SELECT id,decided_at,1,class_name,capability,requested,
      CASE WHEN state='denied' THEN 'denied' ELSE 'accepted' END,reviewer,decision FROM cases WHERE decided_at IS NOT NULL
    UNION ALL SELECT id,finished_at,2,class_name,capability,requested,state,COALESCE(verified_by,person),final_note
      FROM cases WHERE finished_at IS NOT NULL
    UNION ALL SELECT id,created_at,3,class_name,NULL,NULL,decision,reviewer,reason
      FROM admin_workspace.certification WHERE company_id=$1 AND person=$2 AND page_id=$3
  ) SELECT * FROM events ORDER BY at DESC,step DESC,id LIMIT 21 OFFSET $4`, args);
  return { more: rows.length > 20, items: rows.slice(0, 20) };
}

/**
 * @param {object} body 本企业或本人筛选。 @param {unknown[]} args SQL 参数。 @param {boolean} cases 是否申请。
 * @returns {string} 只拼接固定字段和参数下标，禁止由客户端指定任意 SQL 字段或企业。
 */
function conditions(body, args, cases) {
  let extra = "";
  if (body.person !== undefined) extra += " AND person=$" + args.push(identifier(body.person));
  if (body.className !== undefined) {
    if (typeof body.className !== "string" || !/^[A-Za-z][A-Za-z0-9_]{0,127}$/.test(body.className)) throw badRequest("请输入完整业务表标识");
    extra += " AND class_name=$" + args.push(body.className);
  }
  if (body.capability !== undefined) {
    if (!cases || !["insert", "edit", "remove"].includes(body.capability)) throw badRequest("请选择有效操作权");
    extra += " AND capability=$" + args.push(body.capability);
  }
  if (body.requested !== undefined) {
    if (!cases || typeof body.requested !== "boolean") throw badRequest("请选择申请方向");
    extra += " AND requested=$" + args.push(body.requested);
  }
  return extra;
}

/**
 * @param {object} auth 已核验企业管理员。 @param {string} id 复查单标识。
 * @returns {Promise<object>} 比较本企业同人同页紧邻的两次登记，不使用当前权限替代历史。无上次登记返回空，缺单报 404。
 */
async function previous(auth, id) {
  if (typeof id !== "string" || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) throw badRequest("无效复查编号");
  const [pair] = await read(`SELECT c.captured AS latest,c.decision,old.captured AS earlier,old.created_at,old.decision AS prior
    FROM admin_workspace.certification c LEFT JOIN LATERAL (
      SELECT captured,created_at,decision FROM admin_workspace.certification p
      WHERE p.company_id=c.company_id AND p.person=c.person AND p.page_id=c.page_id
        AND (p.created_at<c.created_at OR (p.created_at=c.created_at AND p.id>c.id))
      ORDER BY p.created_at DESC,p.id LIMIT 1
    ) old ON true WHERE c.company_id=$1 AND c.id=$2`, [auth.companyId, id]);
  if (!pair) throw notFound();
  const { earlier, latest } = pair;
  if (!earlier) return { previous: null };
  return { previous: { at: pair.created_at, from: pair.prior, to: pair.decision,
    role: earlier.roleId !== latest.roleId, target: earlier.className !== latest.className,
    scope: !isDeepStrictEqual(earlier.areas, latest.areas),
    gained: latest.actions.filter((op) => !earlier.actions.includes(op)),
    lost: earlier.actions.filter((op) => !latest.actions.includes(op)) } };
}

/** @param {object} auth 当前会话。 @param {object} body 页码与筛选类型。 @returns {Promise<object>} 企业或个人申请，管理员按到期时间检查每人每页最新结论。 */
async function list(auth, body) {
  const { page = 1, filter = "all" } = body;
  const args = [auth.companyId, offset(page)];
  let sql;
  if (body.action === "cases") {
    if (!["all", "stale", "open", "accepted", "verified", "denied", "cancelled", "stopped"].includes(filter)) throw badRequest("请核对筛选条件");
    sql = "SELECT * FROM admin_workspace.access_case WHERE company_id=$1";
    if (!auth.isAdmin) sql += " AND person=$" + args.push(auth.userId);
    sql += conditions(body, args, true);
    if (filter === "stale") sql += " AND state IN ('open','accepted') AND COALESCE(decided_at,created_at)<=now()-interval '168 hours'";
    else if (filter !== "all") sql += " AND state=$" + args.push(filter);
    sql += " ORDER BY created_at DESC,id";
  } else {
    if (!auth.isAdmin) throw forbidden();
    if (!["all", "due", "soon", "adjust", "history"].includes(filter)) throw badRequest("请核对筛选条件");
    sql = `WITH records AS (
      SELECT *,row_number() OVER(PARTITION BY person,page_id ORDER BY created_at DESC,id) AS version_rank
      FROM admin_workspace.certification WHERE company_id=$1)
      SELECT *,due_at<=now() AS due FROM records WHERE true`;
    sql += conditions(body, args, false);
    if (filter !== "history") sql += " AND version_rank=1";
    if (filter === "soon") sql += " AND due_at>now() AND due_at<=now()+interval '168 hours'";
    if (filter === "due") sql += " AND due_at<=now()";
    if (filter === "adjust") sql += " AND decision='adjust'";
    sql += filter === "history" ? " ORDER BY created_at DESC,id" : " ORDER BY due_at,id";
  }
  const rows = await read(sql + " LIMIT 21 OFFSET $2", args);
  const items = rows.slice(0, 20);
  // 先分页再关联，按本企业最多两次查询取当前名称。保留原标识，避免把同名当成同一人。
  if (auth.isAdmin && items.length) {
    const [people, pages] = await Promise.all([
      tenant(auth, "_User").containedIn("objectId", [...new Set(items.map((row) => row.person))]).select("name").find(master),
      tenant(auth, "Route").containedIn("objectId", [...new Set(items.map((row) => row.page_id))]).select("name", "targetClass").find(master),
    ]);
    for (const row of items) {
      const person = people.find((item) => item.id === row.person);
      const page = pages.find((item) => item.id === row.page_id && item.get("targetClass") === row.class_name);
      row.memberName = String(person?.get("name") || row.person).slice(0, 60);
      row.pageName = String(page?.get("name") || row.class_name).slice(0, 80);
    }
  }
  return { items, more: rows.length > 20 };
}

/**
 * @param {object} auth 本人。 @param {object} body 页面、已看到的快照与版本。
 * @returns {Promise<object>} 只返回实际还可访问的页面相对本人基准的变化。不回传以前的岗位、组织标识。
 */
async function personal(auth, body) {
  if (auth.isAdmin) throw forbidden();
  const current = await inspect(auth, body.pageId);
  const scope = "my-access:" + current.pageId;
  let saved = await preferences(auth, scope);
  if (body.action !== "comparison") {
    if (body.revision !== saved.revision || !isDeepStrictEqual(body.expected, current)) throw conflict();
    const content = body.action === "forget" ? {} : { current, at: new Date().toISOString() };
    saved = await preferences(auth, scope, { content, revision: saved.revision });
  }
  const before = saved.content.current;
  const diff = before ? {
    role: current.roleId !== before.roleId,
    target: current.className !== before.className,
    scope: !isDeepStrictEqual(current.areas, before.areas),
    gained: current.actions.filter((key) => !before.actions.includes(key)),
    lost: before.actions.filter((key) => !current.actions.includes(key)),
    at: saved.content.at,
  } : null;
  return { current, diff, revision: saved.revision };
}

/**
 * @param {object} auth 已认证会话，企业、身份取自后端。 @param {object} body 单个动作，普通成员只能查看本人。
 * @returns {Promise<object>} 在现有权限之外不授予业务权，不代为登录，不写入岗位或组织。
 */
async function access(auth, body) {
  const { action, person = auth.userId, pageId } = body || {};
  if (!auth.isAdmin && person !== auth.userId) throw forbidden();
  if (action === "pages") return pages(await subject(auth, person));
  if (action === "inspect") return inspect(await subject(auth, person), pageId);
  if (["comparison", "remember", "forget"].includes(action)) return personal(auth, body);
  if (action === "submit") return submit(auth, body);
  if (["cases", "certificates"].includes(action)) return list(auth, body);
  if (["accepted", "verified", "denied", "cancelled", "stopped"].includes(action)) return transition(auth, body);
  if (!auth.isAdmin) throw forbidden();
  if (action === "previous") return previous(auth, body.id);
  if (action === "directory") return directory(auth, body);
  if (action === "backlog") return backlog(auth);
  if (action === "timeline") return timeline(auth, body);
  if (action === "people") {
    const people = await tenant(auth, "_User").notEqualTo("isDelete", true).select("name", "role.systemKey")
      .include("role").ascending("name").limit(501).find(master);
    if (people.length > 500) throw badRequest("成员超过 500，请在原管理页按人核对");
    const admins = (auth.company.get("admin") || []).map(objectId);
    return { people: people.filter((user) => !admins.includes(user.id) && user.get("role")?.get("systemKey") !== "system.administrator")
      .map((user) => ({ id: user.id, name: String(user.get("name") || "成员").slice(0, 60) })) };
  }
  if (action === "certify") return certify(auth, body);
  if (action === "recheck") {
    if (typeof body.id !== "string" || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(body.id)) throw badRequest("无效复查编号");
    const [row] = await read("SELECT * FROM admin_workspace.certification WHERE company_id=$1 AND id=$2", [auth.companyId, identifier(body.id)]);
    if (!row) throw notFound();
    const current = await inspect(await subject(auth, row.person), row.page_id);
    return { changed: !isDeepStrictEqual(current, row.captured), current };
  }
  throw badRequest("未知操作");
}
module.exports = { access };
