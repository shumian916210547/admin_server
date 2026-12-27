"use strict";

const Parse = require("parse/node");
const { randomUUID } = require("node:crypto");
const { HttpError, badRequest, forbidden, notFound } = require("../lib/http-error");
const { pool, preferences, conflict } = require("./workspace-db.service");
const { master, pointer, objectId, authorizeAction, businessFields } = require("./parse-data.service");
const { validateView } = require("./table-views.service");
const { condition, calculateCondition } = require("./condition-metrics");
const { analyze } = require("./analysis.service");
const { label, filters, metric, evaluate, evaluateCount } = require("./board-rules");

/** @param {object} auth 已认证上下文。 @param {string} name 业务表。 @returns {Promise<object>} 唯一动态路由，歧义拒绝共享；不改变个人视图。 */
async function page(auth, name) {
  const matches = await new Parse.Query("Route").equalTo("company", pointer("Company", auth.companyId))
    .equalTo("targetClass", name).limit(2).find(master);
  if (matches.length !== 1 || matches[0].get("pageComponent") !== "/Wrapper") throw badRequest("请先核对唯一业务页面");
  return matches[0];
}

/** @param {object} role 本企业岗位。 @param {object} route 对应生成页。 @returns {boolean} 仅限已分配此页的普通岗位。 */
function assigned(role, route) {
  return role && role.get("systemKey") !== "system.administrator" && (role.get("module") || []).some((v) => objectId(v) === route.id);
}

/** @param {object} auth 管理会话。 @param {object} route 对应生成页。 @returns {Promise<object[]>} 本企业选择该页的候选岗位。只发名称与 ID，实际提交另验查询权。 */
async function roles(auth, route) {
  if (!auth.isAdmin) throw forbidden();
  const result = await new Parse.Query("Role").equalTo("company", pointer("Company", auth.companyId))
    .containedIn("module", [pointer("Route", route.id)]).select("name", "module", "systemKey").limit(501).find(master);
  if (result.length > 500) throw badRequest("关联岗位超过 500，请先整理授权");
  return result.filter((role) => assigned(role, route)).map((role) => ({ id: role.id, label: String(role.get("name") || "").slice(0, 80) }));
}

/** @param {object} view 当前成功查询的有限条件和列。 @param {object} fields 当前元数据。
 * @returns {object} 只持久化视图定义与相关类型。不接收用户 ID、组织或原始行。 */
function snapshot(view, fields) {
  validateView(view, fields);
  const keys = [...view.columns, ...Object.keys(view.where)];
  return { view, types: Object.fromEntries(keys.map((key) => [key, fields[key].type])) };
}

/** @param {object} item 持久化定义。 @param {object} fields 实际字段。
 * @returns {boolean} 只有列、条件和类型均有效才可复用。 */
function current(item, fields) {
  try {
    const { types } = snapshot(item.view, fields);
    return Object.entries(types).every(([key, type]) => type === item.types[key]);
  } catch (error) { if (error.status === 400) return false; throw error; }
}

/** @param {string} sql 固定语句。 @param {unknown[]} args 查询参数。 @returns {Promise<object[]>} 存储错误 503，不显示原始 SQL。 */
async function run(sql, args) {
  try { return (await pool.query(sql, args)).rows; }
  catch { throw new HttpError(503, "ROLE_VIEW_STORE", "岗位视图暂不可用，请确认已迁移并刷新"); }
}

/** @param {unknown} value 候选发布标识。 @returns {boolean} 仅允许服务生成的 UUID。 */
function publicationId(value) {
  return typeof value === "string" && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
}

/**
 * @param {object} ctx 已认证会话与业务表。 @param {unknown} ids 管理员明确选择的当页标识。
 * @returns {Promise<object>} 对仍生效的同企同表记录按固定顺序加锁。只要有一条变化就不做更新，返回 409。
 */
async function retire({ auth, name }, ids) {
  if (!auth.isAdmin) throw forbidden();
  if (!Array.isArray(ids) || !ids.length || ids.length > 20 || new Set(ids).size !== ids.length || !ids.every(publicationId)) {
    throw badRequest("请选择 1 至 20 个不同的发布项");
  }
  const rows = await run(`WITH chosen AS MATERIALIZED (
    SELECT id FROM admin_workspace.role_view WHERE company_id=$1 AND class_name=$2 AND id=ANY($3::uuid[])
      AND withdrawn_at IS NULL AND valid_until>now() ORDER BY id FOR UPDATE
  ) UPDATE admin_workspace.role_view SET withdrawn_at=now()
    WHERE company_id=$1 AND class_name=$2 AND id IN (SELECT id FROM chosen)
    AND (SELECT count(*) FROM chosen)=$4 RETURNING id`, [auth.companyId, name, ids, ids.length]);
  if (rows.length !== ids.length) throw conflict();
  return { quantity: rows.length };
}

/**
 * @param {object} ctx 当前查询权与本表元数据。 @param {object} data 目录条件或单个生效项的标识。
 * @returns {Promise<object>} 按服务端岗位范围分页。历史只返回管理员可见元数据。失效项不下发配置。
 */
async function catalog({ auth, name, fields }, data) {
  const { mode = "active", term = "", pageNumber = 1, roleId = "" } = data;
  if (!["active", "soon", "expired", "withdrawn"].includes(mode) ||
      typeof term !== "string" || term.length > 36 || /[\x00-\x1f\x7f]/.test(term) ||
      !Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > 10000 ||
      typeof roleId !== "string" || (roleId && !/^[A-Za-z0-9_-]{1,64}$/.test(roleId))) throw badRequest("请核对目录条件和页码");
  const single = data.action === "resolve";
  if (single && (mode !== "active" || !publicationId(data.id))) throw badRequest("请选择有效发布项");
  const archived = ["expired", "withdrawn"].includes(mode);
  if ((archived || roleId) && !auth.isAdmin) throw forbidden();
  const route = await page(auth, name);
  if (!auth.isAdmin && !assigned(auth.role, route)) throw forbidden();
  const args = [auth.companyId, name];
  const where = ["company_id=$1", "class_name=$2"];
  if (single) where.push("id=$" + args.push(data.id));
  if (!auth.isAdmin || roleId) where.push("role_id=$" + args.push(auth.isAdmin ? roleId : auth.roleId));
  if (term.trim()) where.push("strpos(lower(label), lower($" + args.push(term.trim()) + "))>0");
  if (mode === "withdrawn") where.push("withdrawn_at IS NOT NULL");
  else {
    where.push("withdrawn_at IS NULL", mode === "expired" ? "valid_until<=now()" : "valid_until>now()");
    if (mode === "soon") where.push("valid_until<=now()+interval '168 hours'");
  }
  const order = { soon: "valid_until", active: "created_at DESC", expired: "valid_until DESC", withdrawn: "withdrawn_at DESC" };
  const fieldsSql = "id,role_id,label,valid_until,created_at" + (auth.isAdmin ? ",author,withdrawn_at" : "") + (archived ? "" : ",content");
  const rows = await run("SELECT " + fieldsSql + " FROM admin_workspace.role_view WHERE " + where.join(" AND ") +
    " ORDER BY " + order[mode] + ",id LIMIT 21 OFFSET $" + args.push(single ? 0 : (pageNumber - 1) * 20), args);
  const items = rows.slice(0, 20).flatMap(({ content, ...meta }) => {
    if (archived) return [{ ...meta, archived: true }];
    if (current(content, fields)) return [{ ...meta, view: content.view }];
    return auth.isAdmin && !single ? [{ ...meta, stale: true }] : [];
  });
  if (single) {
    if (!items.length) throw notFound("发布已失效，请刷新目录");
    return items[0];
  }
  return { items, more: rows.length > 20, admin: auth.isAdmin, roles: auth.isAdmin ? await roles(auth, route) : [] };
}

/**
 * @param {object} ctx 会话与本表配置。 @param {object} data publish 含有限条件与单岗位，withdraw 仅含 UUID，shared 读取实际授权。
 * @returns {Promise<object>} 只返回有效且未撤回的岗位定义；管理员可以清理失效定义。授权变化后不授予任何查询能力。
 */
async function shared({ auth, name, fields }, data) {
  const scope = [auth.companyId, name];
  if (data.action !== "shared" && !auth.isAdmin) throw forbidden();
  if (data.action === "withdraw") {
    if (typeof data.id !== "string" || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(data.id)) throw badRequest("无效视图");
    const [row] = await run("UPDATE admin_workspace.role_view SET withdrawn_at=now() WHERE company_id=$1 AND class_name=$2 AND id=$3 AND withdrawn_at IS NULL RETURNING id", [...scope, data.id]);
    if (!row) throw notFound();
    return row;
  }
  const route = await page(auth, name);
  if (["publish", "replace"].includes(data.action)) {
    if (typeof data.role !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(data.role) ||
      !Number.isInteger(data.days) || data.days < 1 || data.days > 90) throw badRequest("请选择岗位和 1 至 90 天有效期");
    const role = await new Parse.Query("Role").equalTo("company", pointer("Company", auth.companyId)).equalTo("objectId", data.role).first(master);
    if (!assigned(role, route)) throw forbidden("岗位未获页面授权");
    await authorizeAction({ companyId: auth.companyId, roleId: role.id, role, isAdmin: false }, name, "query");
    const view = snapshot(data.view, fields);
    if (data.action === "replace") {
      if (!publicationId(data.id)) throw badRequest("请选择要替换的发布项");
      // 原目标仍有效且岗位未变才允许换版，每个发布标识只能成功替换一次。新增失败会回滚撤回。
      const [row] = await run(`WITH prior AS (
        UPDATE admin_workspace.role_view SET withdrawn_at=now()
        WHERE company_id=$1 AND class_name=$2 AND role_id=$4 AND id=$9 AND withdrawn_at IS NULL AND valid_until>now()
        RETURNING id)
        INSERT INTO admin_workspace.role_view(company_id,class_name,id,role_id,author,label,content,valid_until)
        SELECT $1,$2,$3,$4,$5,$6,$7,now()+$8::integer*interval '1 day' FROM prior RETURNING id`,
      [...scope, randomUUID(), role.id, auth.userId, label(data.label), JSON.stringify(view), data.days, data.id]);
      if (!row) throw conflict();
      return row;
    }
    const result = await run(`INSERT INTO admin_workspace.role_view(company_id,class_name,id,role_id,author,label,content,valid_until)
      VALUES($1,$2,$3,$4,$5,$6,$7,now()+$8::integer*interval '1 day') RETURNING id`,
    [...scope, randomUUID(), role.id, auth.userId, label(data.label), JSON.stringify(view), data.days]);
    return result[0];
  }
  if (!auth.isAdmin && !assigned(auth.role, route)) throw forbidden();
  const args = auth.isAdmin ? scope : [...scope, auth.roleId];
  const rows = await run(`SELECT id,label,content,role_id,valid_until FROM admin_workspace.role_view
    WHERE company_id=$1 AND class_name=$2 AND withdrawn_at IS NULL AND valid_until>now()` +
    (auth.isAdmin ? "" : " AND role_id=$3") + " ORDER BY created_at DESC,id LIMIT 101", args);
  const available = auth.isAdmin ? await roles(auth, route) : [];
  const items = rows.slice(0, 100).flatMap((row) => {
    const { content, ...meta } = row;
    if (current(content, fields)) return [{ ...meta, view: content.view }];
    return auth.isAdmin ? [{ ...meta, stale: true }] : [];
  });
  return { items, roles: available, more: rows.length > 100, admin: auth.isAdmin };
}

/**
 * @param {object} ctx 身份及表字段。 @param {object} item 已复验的指标定义。 @param {Map} queries 单个请求内的查询。
 * @returns {Promise<object>} 同一投影和条件在一次检查中复用快照，包括失败。计数不拉取业务行。保留其他统计的 500 行与字节限制。
 */
async function readMetric({ auth, name, fields, monitoring }, { view, definition }, queries) {
  const countOnly = definition.kind === "count";
  const query = { className: name, columns: [definition.key], filters: filters(view, fields) };
  // AND 条件及同一精确清单的顺序不改变含义，缓存仅活到本次已授权请求结束。
  const normalized = query.filters.map((item) => JSON.stringify(item.operator === "containedIn"
    ? { ...item, value: [...item.value].sort() } : item)).sort();
  const key = JSON.stringify([countOnly, definition.key, normalized]);
  if (!queries.has(key)) queries.set(key, analyze(auth, query, { countOnly }));
  const value = await queries.get(key);
  const result = monitoring ? calculateCondition(definition, value.rows, value.checkedAt) : countOnly ? evaluateCount(definition, value.count) : evaluate(definition, value.rows);
  return { ...result, at: value.checkedAt };
}

/**
 * @param {object} ctx 已鉴权上下文。 @param {object} data 本人指标操作。
 * @returns {Promise<object>} 沿用六张卡片和相同存储形状。试算不持久化。原位更新、次序、单项检查与钻取必须匹配当前版本。
 */
async function monitors(ctx, data) {
  const { auth, name, fields } = ctx;
  // 新种类必须分区，避免旧 API 将陌生统计误当作求和。
  const scope = (ctx.monitoring ? "monitoring:" : "metrics:") + name;
  const saved = await preferences(auth, scope);
  const items = saved.content.items || [];
  const { action, id } = data;
  const index = items.findIndex((item) => item.id === id);
  if (!["metrics", "measure"].includes(action) && data.revision !== saved.revision) throw conflict();
  if (["remove", "amend", "first", "inspect", "detail"].includes(action) && index < 0) throw notFound();
  if (["add", "remove", "amend", "preview", "first"].includes(action)) {
    if (action === "remove") items.splice(index, 1);
    else if (action === "first") {
      if (index === 0) throw badRequest("已位于最前");
      items.unshift(...items.splice(index, 1));
    } else {
      const item = snapshot(data.view, fields);
      const definition = (ctx.monitoring ? condition : metric)(data, fields, item.view);
      if (action === "preview") return { result: await readMetric(ctx, { ...item, definition }, new Map()) };
      const title = label(data.label);
      const amend = action === "amend";
      if ((!amend && items.length >= 6) || items.some((row, pos) => (!amend || pos !== index) && row.label === title)) {
        throw badRequest("每张表最多六个指标，名称不能重复");
      }
      items[amend ? index : items.length] = { ...item, id: amend ? id : randomUUID(), label: title, definition };
    }
    const updated = await preferences(auth, scope, { revision: saved.revision, content: { items } });
    return { revision: updated.revision };
  }
  const result = [], queries = new Map();
  const single = action === "inspect" || action === "detail";
  for (const item of single ? [items[index]] : items) {
    const { id, label, definition, view } = item;
    let usable = current(item, fields);
    if (ctx.monitoring && usable) {
      try { condition(definition, fields, view); }
      catch (error) { if (error.status !== 400) throw error; usable = false; }
    }
    if (!usable) {
      if (single) throw conflict();
      result.push({ id, label, stale: true });
      continue;
    }
    const entry = { id, label, definition, view };
    if (action === "measure" || action === "inspect") {
      try { entry.result = await readMetric(ctx, item, queries); }
      catch (error) {
        if (![400, 422].includes(error.status)) throw error;
        entry.error = error.message;
      }
    }
    result.push(entry);
  }
  return { revision: saved.revision, items: result, metricTools: true, monitorTools: true };
}

/** @param {object} auth 登录上下文。 @param {object} body 操作体与 className。 @returns {Promise<object>} 每次检查当前查询权，工作区之外不写数据。 */
async function boards(auth, body) {
  const { className: name, action } = body || {};
  const ctx = { auth, name, fields: await businessFields(auth, name) };
  if (action === "retire") return retire(ctx, body.ids);
  if (["catalog", "resolve"].includes(action)) return catalog(ctx, body);
  if (["shared", "publish", "withdraw", "replace"].includes(action)) return shared(ctx, body);
  const monitoring = typeof action === "string" && action.startsWith("monitor.");
  const op = monitoring ? action.slice(8) : action;
  if (["add", "remove", "metrics", "measure", "preview", "amend", "inspect", "detail", "first"].includes(op)) {
    return monitors({ ...ctx, monitoring }, { ...body, action: op });
  }
  throw badRequest("未知操作");
}
module.exports = { boards };
