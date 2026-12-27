"use strict";
const Parse = require("parse/node");
const { badRequest, forbidden, notFound } = require("../lib/http-error");
const { preferences } = require("./workspace-db.service");
const { businessFields, getAuthContext, pointer, master, objectId, isOrganizationScopedClass, readRolePermissions } = require("./parse-data.service");
const { resolveAccessibleOrganizationIds, areaInspector } = require("./organization.service");

/** @param {object} auth 企业管理员。 @param {string} type 固定表名。 @returns {Parse.Query} 已绑定企业的元数据查询，不访问业务行。 */
function tenant(auth, type) {
  return new Parse.Query(type).equalTo("company", pointer("Company", auth.companyId));
}

/**
 * @param {object} auth 当前企业管理员。 @param {string} routeId 已核对的唯一业务页。 @param {string} moduleId 当前挂载。
 * @returns {Promise<object>} 仅列单页、单模块、单条受管配置的查看或填报岗位。查询溢出时不作不完整的权限推断。
 * 只读两张企业配置表。不查询已任职的人员，也不用于替代正式成员授权。
 */
async function choices(auth, routeId, moduleId) {
  const roles = await tenant(auth, "Role").equalTo("positionManaged", true)
    .containedIn("module", [pointer("Route", routeId)]).select("name", "systemKey", "module")
    .ascending("objectId").limit(41).find(master);
  if (roles.length > 40) return { limited: true, items: [] };
  const eligible = roles.filter(role => {
    const links = role.get("module");
    return !role.get("systemKey") && typeof role.get("name") === "string" && role.get("name").trim() &&
      Array.isArray(links) && links.length === 2 &&
      links.some(p => p?.className === "Route" && p.id === routeId) &&
      links.some(p => p?.className === "Module" && p.id === moduleId);
  });
  if (!eligible.length) return { items: [] };
  const records = await tenant(auth, "AllotPermission")
    .containedIn("role", eligible.map(role => pointer("Role", role.id)))
    .select("role", "routes", "routePermissions", "positionManaged").limit(81).find(master);
  if (records.length > 80) return { limited: true, items: [] };
  const items = [];
  for (const role of eligible) {
    const matched = records.filter(row => objectId(row.get("role")) === role.id);
    if (matched.length !== 1 || matched[0].get("positionManaged") !== true) continue;
    const links = matched[0].get("routes");
    const mapping = matched[0].get("routePermissions");
    if (!Array.isArray(links) || links.length !== 1 || links[0]?.className !== "Route" || links[0].id !== routeId ||
        !mapping || Object.keys(mapping).length !== 1 || !Object.hasOwn(mapping,routeId)) continue;
    const codes = mapping[routeId];
    if (!Array.isArray(codes) || !codes.includes("permission:query") ||
        !codes.every(code => ["permission:query","permission:insert"].includes(code))) continue;
    items.push({ id: role.id, name: role.get("name"), insert: codes.includes("permission:insert") });
  }
  return { items };
}

/**
 * @param {object} auth 当前管理员。 @param {string} name 企业业务表名。 @param {boolean} [withChoices] 仅成员页显式请求可选的单页岗位。
 * @returns {Promise<object>} 读实时路由与菜单挂载。只认唯一生成页，歧义时不做可访问推断。无写入。
 */
async function inspectPage(auth, name, withChoices = false) {
  await businessFields(auth, name);
  const matches = await tenant(auth, "Route").equalTo("targetClass", name).limit(2).find(master);
  const page = matches[0];
  if (matches.length !== 1 || page.get("pageComponent") !== "/Wrapper") {
    return { name, problem: matches.length > 1 ? "多个页面指向同一表，请先核对路由" : "请先绑定唯一的动态业务页面" };
  }
  const [menus, scoped] = await Promise.all([
    tenant(auth, "Module").containedIn("routes", [pointer("Route", page.id)]).equalTo("menu", true).limit(2).find(master),
    isOrganizationScopedClass(name),
  ]);
  const safe = (path) => typeof path === "string" && /^[A-Za-z0-9][A-Za-z0-9_/-]*$/.test(path);
  const mounted = !["home", "personalCenter", "404"].includes(menus[0]?.get("path")) && page.get("menu") === true && safe(page.get("path")) && menus.length === 1 && safe(menus[0].get("path"));
  return { name, title: String(page.get("name") || name).slice(0, 80), pageId: page.id, scoped, areaReview: scoped, mounted,
    canDraftMenu: !menus.length && page.get("menu") === true && safe(page.get("path")),
    ...(mounted && withChoices ? { choices: await choices(auth, page.id, menus[0].id) } : {}),
    path: mounted ? "/" + menus[0].get("path") + "/" + page.get("path") : "",
    problem: mounted ? "" : "请确认页面及模块菜单均已显示，路径有效且只有一个可见挂载" };
}

/**
 * @param {object} auth 企业管理员。 @param {object} page 当前企业生成页检查结果。 @param {string} id 待检查的普通成员标识。
 * @param {object} [batch] 仅本次名单的同企业用户状态、组织索引和岗位按钮。
 * @returns {Promise<object>} 仅输出当前四项权限、菜单和组织范围的核对结果。无身份切换、令牌、业务行或成员资料。跨企 404。
 */
async function diagnose(auth, page, id, batch) {
  if (!page.pageId) throw badRequest("请先核对业务路由");
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw badRequest("请选择本企业成员");
  const user = batch ? batch.members.get(id) : await tenant(auth, "_User").equalTo("objectId", id).select("isDelete", "frozenUntil").first(master);
  if (!user) throw notFound("找不到本企业成员");
  if (user.get("isDelete") === true) return { blocked: "成员已停用" };
  if (new Date(user.get("frozenUntil")).getTime() > Date.now()) return { blocked: "成员处于冻结期" };
  let target;
  try { target = await getAuthContext(id); }
  catch (error) {
    if ([401, 403].includes(error.status)) return { blocked: "无法核验成员状态，请稍后重查" };
    throw error;
  }
  if (target.companyId !== auth.companyId) throw notFound();
  if (target.isAdmin) return { blocked: "管理员享有企业权限，请选择普通成员" };
  if (!target.role) return { blocked: "当前成员未分配有效岗位" };
  const listed = (target.role.get("module") || []).some((route) => objectId(route) === page.pageId);
  let permissions;
  // 成员仍逐一重查身份。仅在同一请求、页面、企业与已装载岗位菜单状态相同的情况下复用按钮读取。
  const key = JSON.stringify([target.roleId, listed, target.role.get("positionManaged") === true]);
  try {
    permissions = batch?.buttons.get(key);
    if (!permissions) {
      permissions = await readRolePermissions(target, page.name);
      batch?.buttons.set(key, permissions);
    }
  }
  catch (error) {
    if (error.status !== 403) throw error;
    permissions = new Set();
  }
  const actions = {};
  for (const code of ["query", "insert", "edit", "remove"]) actions[code] = permissions.has("permission:" + code);
  const scope = batch?.inspect ? batch.inspect(target) : { areas: page.scoped ? (await resolveAccessibleOrganizationIds(target)).length : null };
  return { listed, actions, ...scope, ready: Boolean(page.mounted && listed && actions.query && scope.areas !== 0) };
}

/**
 * @param {object} auth 已登录用户，必须为企业管理员。
 * @param {object} body action 为 read、start、finish 、diagnose 或 cohort。cohort 使用 memberIds（本企业最多八个不同成员），按输入顺序只读核对。写入本人进度要求当前 revision。
 * @returns {Promise<object>} 实时状态。只存本企业业务表名，不缓存权限和成员，无新授权。陈旧版本返回 409。
 */
async function setup(auth, body) {
  if (!auth.isAdmin) throw forbidden();
  const scope = "page-setup";
  const { action, revision, className, memberId } = body || {};
  if (!["start", "finish", "read", "diagnose", "cohort"].includes(action)) throw badRequest("未知操作");
  const write = ["start", "finish"].includes(action);
  if (write && (!Number.isSafeInteger(revision) || revision < 0)) throw badRequest("请刷新开通进度");
  if (action === "finish") {
    const done = await preferences(auth, scope, { revision, content: {} });
    return { revision: done.revision };
  }
  const previous = await preferences(auth, scope);
  const name = action === "start" ? className : previous.content.name;
  if (!name && action === "read") return { revision: previous.revision };
  if (!name) throw badRequest("请先选择业务表");
  let page;
  try { page = await inspectPage(auth, name, ["read", "diagnose"].includes(action) && body.seats === true); }
  catch (error) {
    if (action === "read" && error.status === 404) return { revision: previous.revision, page: { name, problem: "业务表已失效，请结束后重新选择" } };
    throw error;
  }
  if (action === "start") {
    const saved = await preferences(auth, scope, { revision, content: { name } });
    return { revision: saved.revision, page };
  }
  if (previous.revision !== revision && ["diagnose", "cohort"].includes(action)) throw badRequest("开通目标已变化，请刷新");
  if (action === "cohort") {
    const ids = body.memberIds;
    if (!Array.isArray(ids) || !ids.length || ids.length > 8 || new Set(ids).size !== ids.length ||
        ids.some((id) => typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id))) {
      throw badRequest("请选择一至八名不同成员");
    }
    if (body.areaIds !== undefined && (!page.scoped || !Array.isArray(body.areaIds) || !body.areaIds.length)) {
      throw badRequest("请选择组织范围业务表及要核对的组织");
    }
    const users = await tenant(auth, "_User").containedIn("objectId", ids).select("isDelete","frozenUntil").limit(ids.length).find(master);
    const members = new Map(users.map(user => [user.id,user]));
    if (!ids.every(id => members.has(id))) throw notFound("找不到本企业成员");
    const inspect = page.scoped ? await areaInspector(auth, body.areaIds || []) : null;
    const batch = { members, inspect, buttons: new Map() };
    const checks = [];
    for (const id of ids) checks.push(await diagnose(auth, page, id, batch));
    return { revision, page, checks };
  }
  if (action === "diagnose") {
    return { revision, page, result: await diagnose(auth, page, memberId) };
  }
  return { revision: previous.revision, page };
}

module.exports = { setup };
