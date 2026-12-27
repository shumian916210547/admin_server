const Parse = require("parse/node");
const { buildReport } = require("./governance.service");
const { HttpError, badRequest, forbidden, notFound, unauthorized } = require("../lib/http-error");
const { initializeParse } = require("./parse-runtime");
const { ORGANIZATION_CLASS, resolveAccessibleOrganizationIds } = require("./organization.service");

initializeParse();

const master = { useMasterKey: true };
const CLASS_NAME_PATTERN = /^_?[A-Za-z][A-Za-z0-9_]*$/;
const BLOCKED_CLASSES = new Set([
  "CameraOrganization", "CameraMember", "CameraVideo",
  "CameraDevice",
  "LoginActivity",
  "AdminSession",
  "_Session",
  "_Installation",
  "_Role",
  "_PushStatus",
  "_JobStatus",
]);
const PROTECTED_SCHEMA_CLASSES = new Set([
  "CameraOrganization", "CameraMember", "CameraVideo",
  "CameraDevice",
  "LoginActivity",
  "AdminSession",
  "Company",
  "Role",
  "Module",
  "Route",
  "Schema",
  "AllotPermission",
  "Permission",
  "ElementIcon",
  ORGANIZATION_CLASS,
]);
const CONFIGURATION_CLASSES = new Set([
  "Company",
  "Role",
  "Module",
  "Route",
  "Schema",
  "AllotPermission",
  ORGANIZATION_CLASS,
]);
const GLOBAL_READ_CLASSES = new Set(["ElementIcon", "Permission"]);
const USER_PRIVATE_FIELDS = new Set([
  "name",
  "nickname",
  "email",
  "avatar",
  "systemOptions",
]);
const SYSTEM_OPTIONS_FIELDS = new Set([
  "theme",
  "layout",
  "colorPreset",
  "primaryColor",
  "canvasColor",
  "surfaceColor",
  "inkColor",
  "textColor",
  "mutedColor",
  "borderColor",
  "successColor",
  "warningColor",
  "dangerColor",
  "glassEffect",
  "showLogo",
  "logoURL",
  "showTags",
  "refresh",
  "fullScreen",
]);
const SYSTEM_OPTIONS_COLOR_FIELDS = new Set([
  "primaryColor",
  "canvasColor",
  "surfaceColor",
  "inkColor",
  "textColor",
  "mutedColor",
  "borderColor",
  "successColor",
  "warningColor",
  "dangerColor",
]);
const SYSTEM_OPTIONS_BOOLEAN_FIELDS = new Set([
  "glassEffect",
  "showLogo",
  "showTags",
  "refresh",
  "fullScreen",
]);
const SYSTEM_OPTIONS_PRESETS = new Set(["ocean", "emerald", "violet", "sunset", "slate"]);
const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;
/**
 * 成员岗位、关联组织与组织数据范围只能经受控成员管理接口修改。通用数据 API 不得绕过
 * 同租户岗位校验、系统岗位保护或多组织范围校验。
 */
const MEMBER_MANAGED_USER_FIELDS = new Set([
  "role",
  "organization",
  "organizationIds",
  "organizationScopes",
  "organizationAdmin",
]);
const FORBIDDEN_ATTRIBUTES = new Set([
  "objectId",
  "createdAt",
  "updatedAt",
  "ACL",
  "sessionToken",
  "authData",
  "_hashed_password",
]);
const RESERVED_SCHEMA_FIELDS = new Set([
  "ACL",
  "authData",
  "company",
  "createdAt",
  "objectId",
  "sessionToken",
  "updatedAt",
]);
const DANGEROUS_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const FIELD_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/;

let schemaCache = null;
let schemaCacheExpiresAt = 0;

function ensureClassName(className) {
  if (typeof className !== "string" || !CLASS_NAME_PATTERN.test(className)) {
    throw badRequest("Invalid class name");
  }
  if (BLOCKED_CLASSES.has(className)) {
    throw forbidden("This Parse system class is not available through the API");
  }
  return className;
}

function objectId(value) {
  if (!value) return null;
  if (typeof value === "string") return value;
  return value.id || value.objectId || null;
}

function pointer(className, id) {
  if (!id) throw badRequest(`A valid ${className} identifier is required`);
  return { __type: "Pointer", className, objectId: id };
}

function resolveClass(className) {
  return className === "_User" ? Parse.User : className;
}

function isConfigurationClass(className) {
  return className === "_User" || CONFIGURATION_CLASSES.has(className);
}

function hasDangerousKey(value) {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(hasDangerousKey);
  return Object.keys(value).some(
    (key) => DANGEROUS_KEYS.has(key) || hasDangerousKey(value[key])
  );
}

/**
 * 递归规范化 BFF 输入，重建 Parse Pointer 与标准 Date 值并拒绝保留键。
 * @param {unknown} value 必填，JSON 属性或筛选值；Date 使用 {__type: "Date", iso: ISO8601}。
 * @returns {unknown} Parse 可写入/查询的数据，不修改输入。
 * @throws {import("../lib/http-error").HttpError} 保留键或无效 Date 编码时抛出 400。
 */
function normalizeValue(value) {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Parse.Object) {
    return pointer(value.className, value.id);
  }
  if (Array.isArray(value)) return value.map(normalizeValue);
  if (hasDangerousKey(value)) throw badRequest("Object payload contains a reserved key");
  if (value.__type === "Date") {
    const date = typeof value.iso === "string" ? new Date(value.iso) : new Date(NaN);
    if (!Number.isFinite(date.getTime())) throw badRequest("日期格式无效，请使用 ISO8601 时间。");
    return date;
  }
  if (value.objectId && value.className) {
    return pointer(value.className, value.objectId);
  }
  if (value.__type === "Pointer" && value.className && value.objectId) {
    return pointer(value.className, value.objectId);
  }

  return Object.entries(value).reduce((result, [key, child]) => {
    result[key] = normalizeValue(child);
    return result;
  }, {});
}

/**
 * 清洗当前用户的界面偏好对象，避免通用用户更新接口把未审核字段或不可信 CSS 值写入账户资料。
 * @param {unknown} value 前端提交的 systemOptions 对象；必须是普通对象而不是数组。
 * @returns {Record<string, unknown>} 只包含平台支持字段的规范化主题配置；未知字段会被忽略。
 * @throws {import("../lib/http-error").HttpError} 配置结构、颜色、枚举或字符串长度非法时抛出 400。
 */
function sanitizeSystemOptions(value) {
  if (!value || typeof value !== "object" || Array.isArray(value) || hasDangerousKey(value)) {
    throw badRequest("systemOptions must be a plain object");
  }

  const result = {};
  for (const [key, child] of Object.entries(value)) {
    if (!SYSTEM_OPTIONS_FIELDS.has(key) || child === undefined) continue;

    if (SYSTEM_OPTIONS_COLOR_FIELDS.has(key)) {
      if (child !== "" && (typeof child !== "string" || !HEX_COLOR_PATTERN.test(child))) {
        throw badRequest(`${key} must be an #RRGGBB color or an empty string`);
      }
      result[key] = typeof child === "string" ? child.toLowerCase() : child;
      continue;
    }

    if (SYSTEM_OPTIONS_BOOLEAN_FIELDS.has(key)) {
      if (typeof child !== "boolean") throw badRequest(`${key} must be a boolean`);
      result[key] = child;
      continue;
    }

    if (key === "theme") {
      if (!["light", "dark"].includes(child)) throw badRequest("theme must be light or dark");
      result[key] = child;
      continue;
    }

    if (key === "layout") {
      if (!["LeftLayout", "TopLayout"].includes(child)) {
        throw badRequest("layout must be LeftLayout or TopLayout");
      }
      result[key] = child;
      continue;
    }

    if (key === "colorPreset") {
      if (!SYSTEM_OPTIONS_PRESETS.has(child)) throw badRequest("Unknown color preset");
      result[key] = child;
      continue;
    }

    if (key === "logoURL") {
      if (typeof child !== "string" || child.length > 2_048) {
        throw badRequest("logoURL must be a string up to 2048 characters");
      }
      result[key] = child;
    }
  }
  return result;
}

function sanitizeSerialized(value, inheritedClassName, isNested = false) {
  if (value === null || value === undefined || typeof value !== "object") return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => sanitizeSerialized(item, undefined, true));
  const className = typeof value.className === "string" ? value.className : inheritedClassName;
  const result = Object.entries(value).reduce((safeValue, [key, child]) => {
    if (!DANGEROUS_KEYS.has(key)) safeValue[key] = sanitizeSerialized(child, undefined, true);
    return safeValue;
  }, {});
  if (className === "_User") {
    delete result.password;
    delete result.sessionToken;
    delete result.authData;
    delete result._hashed_password;
    if (isNested) {
      delete result.email;
      delete result.systemOptions;
    }
  }
  return result;
}

function serialize(record, className) {
  const json = record && typeof record.toJSON === "function" ? record.toJSON() : record;
  return sanitizeSerialized(json, className);
}

// 只在本进程共享物理 Schema 目录，绝不合并用户、企业或岗位查询。
let pendingDirectory = null;

/**
 * @returns {Promise<Map<string, object>>} 冷读共用同一请求。目录失效后等待读取最新一代，旧响应不覆盖新缓存。
 * @throws {Error} 获取失败向所有等待者传播，不保留失败结果，也不复用过期目录。
 */
async function allSchemas() {
  if (schemaCache && schemaCacheExpiresAt > Date.now()) return schemaCache;
  if (pendingDirectory) return pendingDirectory;
  const task = Promise.resolve().then(() => Parse.Schema.all(master)).then((schemas) => {
    if (pendingDirectory !== task) return allSchemas();
    schemaCache = new Map(schemas.map((schema) => [schema.className, schema]));
    schemaCacheExpiresAt = Date.now() + 60_000;
    return schemaCache;
  }).finally(() => { if (pendingDirectory === task) pendingDirectory = null; });
  pendingDirectory = task;
  return task;
}

/** @returns {void} 使本进程的目录和未完成请求同时失效，不影响其他进程。 */
function clearSchemaCache() {
  pendingDirectory = null;
  schemaCache = null;
  schemaCacheExpiresAt = 0;
}

async function allowedFields(className) {
  const schema = (await allSchemas()).get(className);
  if (!schema) throw notFound(`Parse class ${className} does not exist`);
  return new Set(Object.keys(schema.fields || {}));
}

/**
 * @param {object} query 服务端固定类型的单项查询，结果仅在本次身份验证内使用。
 * @param {string} id 已从会话或受信指针解析的标识。
 * @returns {Promise<object|null>} 真实不存在时返回空。读取故障拒绝请求并标记暂时不可用，避免误判注销或降权。
 */
async function authObject(query, id) {
  try { return await query.get(id, master); }
  catch (error) {
    if (error?.code === Parse.Error.OBJECT_NOT_FOUND) return null;
    throw new HttpError(503, "AUTH_LOOKUP_UNAVAILABLE", "暂时无法核验会话，请稍后重试");
  }
}

/**
 * @param {string} userId 已签名会话或受控诊断目标。 @returns {Promise<object>} 重新读取企业、岗位和账号状态。
 * 只取原始指针，用单独的实时查询判定企业与岗位，不展开管理员账号、角色子路由或跨企业引用。
 */
async function getAuthContext(userId) {
  const userQuery = new Parse.Query(Parse.User);
  const user = await authObject(userQuery, userId);
  if (!user || user.get("isDelete") === true) {
    throw unauthorized("Your account is unavailable");
  }
  const frozenUntil = user.get("frozenUntil");
  if (frozenUntil && new Date(frozenUntil).getTime() > Date.now()) {
    throw unauthorized("Your account is frozen");
  }

  const companyId = objectId(user.get("company"));
  if (!companyId) throw forbidden("Your account is not assigned to a company");

  const companyQuery = new Parse.Query("Company");
  companyQuery.select("name", "admin");
  const company = await authObject(companyQuery, companyId);
  if (!company) throw forbidden("Your company is unavailable");

  let roleId = objectId(user.get("role"));
  let role = null;
  if (roleId) {
    const roleQuery = new Parse.Query("Role");
    roleQuery.select("company", "name", "systemKey", "module", "positionManaged");
    role = await authObject(roleQuery, roleId);
    if (!role || objectId(role.get("company")) !== companyId) {
      role = null;
      roleId = null;
    }
  }

  const administratorIds = (company.get("admin") || []).map(objectId).filter(Boolean);
  const isAdmin = administratorIds.includes(user.id) || role?.get("systemKey") === "system.administrator";

  return {
    user,
    userId: user.id,
    company,
    companyId,
    role,
    roleId,
    isAdmin,
  };
}

/**
 * 判断业务类是否显式配置了指向 Organization 的组织字段。只有这类表才启用组织范围过滤，
 * 因而不会破坏未纳入组织管理的历史业务数据。
 * @param {string} className 已通过 ensureClassName 校验的 Parse 类名。
 * @returns {Promise<boolean>} 存在 targetClass 为 Organization 的 organization Pointer 字段时返回 true。
 * @throws {Error} Schema 读取失败时抛出，调用方必须中止请求而不能放宽数据范围。
 */
async function isOrganizationScopedClass(className) {
  if (GLOBAL_READ_CLASSES.has(className) || isConfigurationClass(className)) return false;
  const schema = (await allSchemas()).get(className);
  const organizationField = schema?.fields?.organization;
  return organizationField?.type === "Pointer" && organizationField.targetClass === ORGANIZATION_CLASS;
}

/**
 * 在 Company 租户边界基础上追加成员组织范围。系统管理员保持 Company 全量视图；普通成员仅能
 * 读取其被分配组织以及这些组织的全部下级节点的数据。
 * @param {Parse.Query} query 正在构建的 Parse 查询。
 * @param {string} className 已校验的数据类名。
 * @param {{companyId: string, isAdmin?: boolean, user?: Parse.Object, roleId?: string}} auth 可信认证上下文。
 * @returns {Promise<void>} 作用域条件已写入 query 后兑现。
 * @throws {Error} 组织树读取异常时抛出，调用方将安全失败而不会返回未过滤的数据。
 */
async function applyTenantScope(query, className, auth) {
  if (GLOBAL_READ_CLASSES.has(className)) return;

  if (className === "Company") {
    query.equalTo("objectId", auth.companyId);
    return;
  }
  if (className === "_User") {
    query.equalTo("company", pointer("Company", auth.companyId));
    if (!auth.isAdmin) query.equalTo("objectId", auth.userId);
    return;
  }
  if (className === "AllotPermission" && !auth.isAdmin) {
    if (!auth.roleId) throw forbidden("Your account has no role");
    query.equalTo("role", pointer("Role", auth.roleId));
  }

  query.equalTo("company", pointer("Company", auth.companyId));
  if (!(await isOrganizationScopedClass(className))) return;

  const organizationIds = await resolveAccessibleOrganizationIds(auth);
  if (organizationIds === null) return;
  if (!organizationIds.length) {
    // objectId 不可能由正常 UI 生成该保留值；使用永不匹配条件而不是忽略组织范围。
    query.equalTo("objectId", "__organization_scope_empty__");
    return;
  }
  query.containedIn(
    "organization",
    organizationIds.map((organizationId) => pointer(ORGANIZATION_CLASS, organizationId))
  );
}

/**
 * 将服务端授权范围与客户端筛选条件合并为 Parse `$and` 查询。不能在同一个 Query 上依次写入
 * 同名字段：Parse 的 equalTo 会覆盖已有条件，可能让客户端筛选替换 Company、Role 或 Organization
 * 的强制边界。全局类没有授权条件时直接返回筛选查询，避免生成无意义的空 `$and` 分支。
 * @param {Parse.Query} scopeQuery 已应用 Company、角色、当前用户或组织范围的服务端查询。
 * @param {Parse.Query} criteriaQuery 仅包含客户端筛选或可信 objectId 条件的独立查询。
 * @returns {Parse.Query} 同时满足授权范围与附加条件的安全查询。
 */
function combineScopeAndCriteria(scopeQuery, criteriaQuery) {
  return hasQueryConditions(scopeQuery) ? Parse.Query.and(scopeQuery, criteriaQuery) : criteriaQuery;
}

/**
 * 判断 Parse Query 是否包含实际的 `where` 条件。被服务端忽略的 `company` 筛选不会写入查询，
 * 此时无需产生带空分支的 `$and` 结构。
 * @param {Parse.Query} query 待检查的 Parse 查询对象。
 * @returns {boolean} 至少存在一项实际 where 条件时返回 true。
 */
function hasQueryConditions(query) {
  return Object.keys(query.toJSON().where || {}).length > 0;
}

/**
 * 按服务端 Company、岗位页面分配与逐页面按钮权限校验数据/领域操作，管理员沿用平台授权规则。
 * 领域服务可使用受保护的虚拟 targetClass（如 CameraDevice）复用 RBAC；本方法不会绕过通用 API 的类名白名单。
 * @param {object} auth 必填，可信认证上下文，包含 companyId、roleId、role、isAdmin。
 * @param {string} className 必填，已由调用方约束的数据类名或领域权限目标，对应 Route.targetClass。
 * @param {string} action 必填，query/insert/edit/remove 等动作，不含 permission: 前缀。
 * @returns {Promise<void>} 授权通过时兑现，仅查询真实 Route/Role/AllotPermission，无写入。
 * @throws {import("../lib/http-error").HttpError} 未分配页面、按钮或配置操作不允许时 403；数据源异常继续抛出。
 */
async function authorizeAction(auth, className, action) {
  if (className === ORGANIZATION_CLASS && action !== "query") {
    throw forbidden("组织节点只能通过受控组织管理接口维护");
  }
  if (auth.isAdmin) return;

  if (isConfigurationClass(className)) {
    if (action === "query" && ["Company", "Module", "Route", "Schema", "AllotPermission", "Role", ORGANIZATION_CLASS].includes(className)) {
      return;
    }
    if (className === "_User" && ["query", "edit"].includes(action)) return;
    throw forbidden();
  }

  const granted = await readRolePermissions(auth, className);
  if (!granted.has(`permission:${action}`)) throw forbidden();
}

/**
 * @param {object} auth 已按企业验证的普通成员上下文。 @param {string} className 通过调用方白名单的业务目标。
 * @returns {Promise<Set<string>>} 一次读取当前岗位在本表的有效按钮。与 authorizeAction 共用解析，不授予管理员或平台特例。
 * @throws {import("../lib/http-error").HttpError} 未分配页面或岗位时拒绝。无写操作，不跨请求保留权限。
 */
async function readRolePermissions(auth, className) {
  // 身份必须携带本次已装载且同企业的岗位，单独的历史指针不足以证明权限。
  if (!auth.roleId || typeof auth.role?.get !== "function" || objectId(auth.role) !== auth.roleId || objectId(auth.role.get("company")) !== auth.companyId) throw forbidden();
  const routeQuery = new Parse.Query("Route");
  routeQuery.equalTo("targetClass", className);
  routeQuery.equalTo("company", pointer("Company", auth.companyId));
  const route = await routeQuery.first(master);
  if (!route) throw forbidden();

  // 新岗位管理页保存 positionManaged 时，Role.module 既是动态菜单来源也是服务端操作的第一道
  // 页面授权边界。这样即使历史 AllotPermission 残留，已移除的页面也不能继续直接调用数据 API。
  if (auth.role?.get("positionManaged") === true) {
    const authorizedRouteIds = new Set((auth.role.get("module") || []).map(objectId).filter(Boolean));
    if (!authorizedRouteIds.has(route.id)) throw forbidden();
  }

  const permissionQuery = new Parse.Query("AllotPermission");
  permissionQuery.equalTo("company", pointer("Company", auth.companyId));
  permissionQuery.equalTo("role", pointer("Role", auth.roleId));
  permissionQuery.containedIn("routes", [pointer("Route", route.id)]);
  permissionQuery.limit(1_000);
  const permissions = await permissionQuery.find(master);
  const managedPermissions = permissions.filter((permission) => permission.get("positionManaged") === true);
  const effectivePermissions = managedPermissions.length ? managedPermissions : permissions;
  const granted = new Set();
  for (const permission of effectivePermissions) {
    const routePermissions = permission.get("routePermissions");
    const pagePermissions = Array.isArray(routePermissions?.[route.id])
      ? routePermissions[route.id]
      : permission.get("permissions") || [];
    if (Array.isArray(pagePermissions)) {
      for (const item of pagePermissions) if (typeof item === "string") granted.add(item);
    }
  }
  return granted;
}

/**
 * 将已授权查询的客户端筛选添加到独立 Query；company 始终忽略，数值和时间区间严格匹配真实 Schema。
 * @param {Parse.Query} query 必填，不包含租户授权条件的筛选 Query。
 * @param {string} className 必填，已通过类名和操作权限校验的类名。
 * @param {{field: string, operator: string, value: unknown}} filter 必填，字段、白名单运算符与值。
 * @returns {Promise<void>} 只修改筛选 Query，不写数据库。
 * @throws {import("../lib/http-error").HttpError} 字段、运算符、日期或数组长度非法时抛出 400。
 */
async function addFilter(query, className, filter) {
  if (!filter || typeof filter !== "object") throw badRequest("Invalid query filter");
  const { field, operator, value } = filter;
  if (typeof field !== "string" || !field || DANGEROUS_KEYS.has(field)) {
    throw badRequest("Invalid query field");
  }
  // Tenant isolation is authoritative on the server.
  if (field === "company") return;

  const definition = (await allSchemas()).get(className)?.fields?.[field];
  /**
   * 规范化单个筛选值，字符串 Pointer ID 按真实 Schema 补齐目标类。
   * @param {unknown} rawValue 必填，客户端原始筛选值。
   * @returns {unknown} Parse 筛选值；非法编码由 normalizeValue 抛出 400。
   */
  const normalizeFilterValue = (rawValue) => {
    if (definition?.type === "Pointer" && typeof rawValue === "string") {
      return pointer(definition.targetClass, rawValue);
    }
    return normalizeValue(rawValue);
  };

  switch (operator) {
    case "greaterThanOrEqualTo":
    case "lessThanOrEqualTo": {
      if (definition?.type === "Number") {
        if (!Number.isFinite(value)) throw badRequest("数值区间必须使用有限数字。");
        query[operator](field, value);
        break;
      }
      const date = normalizeFilterValue(value);
      if (definition?.type !== "Date" || !(date instanceof Date)) {
        throw badRequest("时间范围筛选仅支持日期字段和有效日期值。");
      }
      query[operator](field, date);
      break;
    }
    case "equalTo":
      query.equalTo(field, normalizeFilterValue(value));
      break;
    case "containedIn":
      if (!Array.isArray(value) || value.length > 500) {
        throw badRequest("containedIn accepts at most 500 values");
      }
      query.containedIn(field, value.map(normalizeFilterValue));
      break;
    case "contains":
      if (typeof value !== "string" || value.length > 256) {
        throw badRequest("contains accepts a string up to 256 characters");
      }
      query.contains(field, value);
      break;
    default:
      throw badRequest("Unsupported query operator");
  }
}

/**
 * 检查区间两端，避免同字段精确条件或重复上下界被 Parse 悄悄覆盖。
 * @param {Array<object>} filters 必填，已限制长度的客户端筛选，不含任何授权依据。
 * @returns {void} 不访问数据库。忽略由服务端控制的企业条件。
 * @throws {import("../lib/http-error").HttpError} 重复、冲突或数值下界大于上界时返回 400。
 */
function validateIntervals(filters) {
  const fields = new Map();
  for (const filter of filters) {
    if (!filter || filter.field === "company") continue;
    const { field, operator, value } = filter;
    const current = fields.get(field) || new Map();
    const interval = operator === "greaterThanOrEqualTo" || operator === "lessThanOrEqualTo";
    if (interval && (current.has(operator) || current.has("other"))) throw badRequest("同一字段的范围条件冲突。");
    if (!interval && (current.has("greaterThanOrEqualTo") || current.has("lessThanOrEqualTo"))) {
      throw badRequest("同一字段不可混用范围与其他条件。");
    }
    if (!interval && current.has("other")) throw badRequest("同一字段请只选择一种筛选条件；多值请使用清单");
    current.set(interval ? operator : "other", value);
    fields.set(field, current);
    const lower = current.get("greaterThanOrEqualTo");
    const upper = current.get("lessThanOrEqualTo");
    if (Number.isFinite(lower) && Number.isFinite(upper) && lower > upper) throw badRequest("数值下界不能大于上界。");
    if (lower?.__type === "Date" && upper?.__type === "Date" && normalizeValue(lower) > normalizeValue(upper)) {
      throw badRequest("开始时间不能晚于结束时间。");
    }
  }
}

/**
 * 对已授权查询应用排序。新协议只允许真实的标量列，用 objectId 打破并列，兼容原倒序参数。
 * @param {Parse.Query} query 必填，已有租户及授权约束的查询。
 * @param {string} className 必填，通过授权的类名。
 * @param {{sort?:{field:string,direction:string},descending?:string}} input 查询请求，两种排序协议互斥。
 * @returns {Promise<void>} 只改变排序，不读取业务行。字段或方向无效时抛出 400。
 */
async function applyOrder(query, className, input) {
  if (input.sort === undefined && input.descending === undefined) return;
  const fields = (await allSchemas()).get(className)?.fields || {};
  /**
   * 只允许单层标识符，严禁租户、认证、指针展开和原型属性。
   * @param {string} field 待检查字段名。
   * @returns {boolean} 已知系统排序列或 Schema 声明的可排序字段。
   */
  function canSort(field) {
    if (typeof field !== "string" || !FIELD_NAME_PATTERN.test(field) || DANGEROUS_KEYS.has(field)) return false;
    if (["objectId", "createdAt", "updatedAt"].includes(field)) return true;
    return !RESERVED_SCHEMA_FIELDS.has(field) && field !== "password" && Object.hasOwn(fields, field) &&
      ["Number", "String", "Date", "Boolean"].includes(fields[field].type);
  }
  if (input.sort === undefined) {
    if (typeof input.descending !== "string" || input.descending.length > 1024) throw badRequest("倒序字段无效。");
    const keys = input.descending.split(",");
    if (keys.length > 5 || !keys.every(canSort)) throw badRequest("倒序字段无效。");
    query.descending(input.descending);
    return;
  }
  const { sort } = input;
  if (input.descending !== undefined || !sort || typeof sort !== "object" || Array.isArray(sort) ||
      !canSort(sort.field) || !["asc", "desc"].includes(sort.direction)) throw badRequest("排序字段或方向无效。");
  const keys = sort.field === "objectId" ? ["objectId"] : [sort.field, "objectId"];
  if (sort.direction === "asc") query.ascending(keys);
  else query.descending(keys);
}

/**
 * 在服务端租户、角色和组织范围内执行通用数据查询。客户端筛选始终构建在独立 Query 中，再与
 * 强制范围以 `$and` 合并，确保筛选相同字段也不会覆盖授权约束。
 * @param {{companyId: string, isAdmin?: boolean, userId?: string, roleId?: string}} auth authenticate 中间件提供的可信认证上下文。
 * @param {{className: string, filters?: Array<Record<string, unknown>>, includeAll?: boolean, include?: string[], select?: string[], descending?: string, sort?: {field:string,direction:string}, limit?: number, skip?: number}} input 查询条件；className 必填，filters 最多 50 项。
 * @param {{count?:boolean,countOnly?:boolean,report?:boolean,complete?:boolean}} [options] 仅服务内部选择计数、汇总或完整读取，外部输入不得传入。完整读取遇到额外行抛出 422。
 * @returns {Promise<{data: Array<Record<string, unknown>>, count?: number, sort?: object}>} 当前页、范围内总数及显式指定的排序。
 * @throws {import("../lib/http-error").HttpError} 类名、筛选、权限或分页参数不合法时抛出 400/403。
 */
async function queryRecords(auth, input, options = {}) {
  const className = ensureClassName(input?.className);
  await authorizeAction(auth, className, "query");

  const filters = input?.filters ?? [];
  if (!Array.isArray(filters) || filters.length > 50) {
    throw badRequest("filters 必须是最多 50 项的数组");
  }

  validateIntervals(filters);
  // 准确页码是跨页选择和导出的前提。旧版允许十进制字符串，继续接受；不偷偷换到上限位置。
  const raw = input.skip === undefined ? 0 : input.skip;
  const skip = typeof raw === "string" && /^[0-9]{1,6}$/.test(raw) ? Number(raw) : raw;
  if (!Number.isSafeInteger(skip) || skip < 0 || skip > 100_000) throw badRequest("页码超出可读取范围，请收窄条件");
  const scopeQuery = new Parse.Query(resolveClass(className));
  await applyTenantScope(scopeQuery, className, auth);
  const filterQuery = new Parse.Query(resolveClass(className));
  for (const filter of filters) {
    await addFilter(filterQuery, className, filter);
  }
  const query = hasQueryConditions(filterQuery) ? combineScopeAndCriteria(scopeQuery, filterQuery) : scopeQuery;

  if (input.includeAll) query.includeAll();
  if (Array.isArray(input.include) && input.include.length) query.include(input.include);
  if (Array.isArray(input.select) && input.select.length) query.select(input.select.slice(0, 50));
  await applyOrder(query, className, input);

  const order = input.sort ? { sort: { field: input.sort.field, direction: input.sort.direction } } : {};
  if (options.countOnly === true) return { count: await query.count(master), data: [], ...order };
  const limit = Math.min(Math.max(Number(input.limit) || 100, 1), options.report === true ? 2000 : 500);
  // 只对内部请求的完整列表探测额外一行。显式配置 Parse 上限时保留总数交叉验证，防止截断被当成完整结果。
  const complete = options.complete === true && skip === 0 && process.env.PARSE_SERVER_MAX_LIMIT === undefined;
  query.limit(complete ? limit + 1 : limit);
  query.skip(skip);

  const [records, count] = await Promise.all([query.find(master), complete || options.count === false ? undefined : query.count(master)]);
  if (complete && records.length > limit) {
    throw new HttpError(422, "ANALYSIS_LIMIT", "超过 " + limit + " 条，请收窄条件后重试");
  }
  return {
    data: records.map((record) => serialize(record, className)),
    ...(complete ? { count: records.length } : count === undefined ? {} : { count }),
    ...order,
  };
}

async function sanitizeAttributes(className, attributes, auth, mode) {
  if (!attributes || typeof attributes !== "object" || Array.isArray(attributes)) {
    throw badRequest("attributes must be an object");
  }
  if (hasDangerousKey(attributes)) throw badRequest("Object payload contains a reserved key");

  const fields = await allowedFields(className);
  const result = {};
  const allowUserCredentials = className === "_User" && auth.isAdmin && mode === "create";

  for (const [key, value] of Object.entries(attributes)) {
    if (FORBIDDEN_ATTRIBUTES.has(key) || key === "company") continue;
    if (className === "_User" && MEMBER_MANAGED_USER_FIELDS.has(key)) {
      throw forbidden("成员岗位与组织范围只能通过成员管理功能维护");
    }
    if (className === "_User" && key === "systemOptions") {
      // systemOptions 是用户私有偏好，不依赖低代码 Schema 是否已被旧数据库补齐；
      // 这里由 BFF 维护显式字段契约，避免前端把整个用户对象作为写入边界。
      result[key] = sanitizeSystemOptions(value);
      continue;
    }
    if (className === "_User" && !auth.isAdmin && !USER_PRIVATE_FIELDS.has(key)) {
      throw forbidden("You can only edit your own profile fields");
    }
    if (!fields.has(key) && !(allowUserCredentials && ["username", "password", "email"].includes(key))) {
      throw badRequest(`Field ${key} is not part of ${className}`);
    }
    result[key] = normalizeValue(value);
  }

  await validateTenantPointers(auth, result);
  return result;
}

function collectPointers(value, pointers = [], depth = 0) {
  if (depth > 10) throw badRequest("Object payload is nested too deeply");
  if (!value || typeof value !== "object") return pointers;
  if (Array.isArray(value)) {
    value.forEach((item) => collectPointers(item, pointers, depth + 1));
    return pointers;
  }
  if (value.__type === "Pointer" && value.className && value.objectId) {
    pointers.push(value);
    return pointers;
  }
  Object.values(value).forEach((item) => collectPointers(item, pointers, depth + 1));
  return pointers;
}

/**
 * 校验写入载荷中的所有 Pointer 都位于当前会话允许的租户与组织范围内。每个 objectId 条件在独立
 * Query 中构建，防止它覆盖 applyTenantScope 添加的当前用户或组织范围条件。
 * @param {{companyId: string, isAdmin?: boolean, userId?: string, roleId?: string}} auth 可信认证上下文。
 * @param {Record<string, unknown>} attributes 已完成基础字段清洗的待写入属性。
 * @returns {Promise<void>} 所有 Pointer 合法时兑现。
 * @throws {import("../lib/http-error").HttpError} 引用数量超限、格式错误或存在越权引用时抛出 400/403。
 */
async function validateTenantPointers(auth, attributes) {
  const pointers = collectPointers(attributes);
  const uniquePointers = new Map();
  for (const value of pointers) {
    const className = ensureClassName(value.className);
    uniquePointers.set(`${className}:${value.objectId}`, { className, objectId: value.objectId });
  }
  if (uniquePointers.size > 100) throw badRequest("Too many referenced records");

  await Promise.all(
    [...uniquePointers.values()].map(async (value) => {
      if (GLOBAL_READ_CLASSES.has(value.className)) return;
      const scopeQuery = new Parse.Query(resolveClass(value.className));
      await applyTenantScope(scopeQuery, value.className, auth);
      const objectIdQuery = new Parse.Query(resolveClass(value.className));
      objectIdQuery.equalTo("objectId", value.objectId);
      const query = combineScopeAndCriteria(scopeQuery, objectIdQuery);
      const record = await query.first(master);
      if (!record) throw forbidden("A referenced record is outside your tenant scope");
    })
  );
}

function setAttributes(record, attributes) {
  for (const [key, value] of Object.entries(attributes)) {
    if (value !== undefined) record.set(key, value);
  }
}

/**
 * 校验并补齐组织范围业务记录的 organization 字段。普通成员只能写入被授权的组织；未显式选择时，
 * 系统使用其主组织作为安全默认值。系统管理员仍需提供一个同租户有效组织，避免产生无法授权的数据。
 * @param {{isAdmin?: boolean, user?: Parse.Object}} auth 可信认证上下文。
 * @param {string} className 当前写入的 Parse 类名。
 * @param {Record<string, unknown>} attributes 已通过字段和租户 Pointer 校验的属性对象，会被原地补齐。
 * @param {Parse.Object | undefined} existingRecord 编辑场景中的当前记录；创建场景传 undefined。
 * @returns {Promise<void>} 组织字段通过校验或完成补齐后兑现。
 * @throws {import("../lib/http-error").HttpError} 组织缺失、不可用或超出成员范围时抛出 400/403。
 */
async function applyOrganizationWriteScope(auth, className, attributes, existingRecord) {
  if (!(await isOrganizationScopedClass(className))) return;
  const requestedOrganizationId = objectId(attributes.organization);
  let organizationId = requestedOrganizationId || objectId(existingRecord?.get("organization"));
  if (!organizationId && !auth.isAdmin) organizationId = objectId(auth.user?.get("organization"));
  if (!organizationId) throw badRequest("组织范围业务数据必须指定所属组织");

  // 新建记录或主动迁移记录时，必须写入同企业且仍启用的组织。编辑历史记录时若未调整其
  // 已停用组织，仍允许完成归档等必要维护，避免停用组织造成存量数据无法修正。
  if (!existingRecord || requestedOrganizationId) {
    const organizationQuery = new Parse.Query(ORGANIZATION_CLASS);
    organizationQuery.equalTo("company", pointer("Company", auth.companyId));
    organizationQuery.equalTo("objectId", organizationId);
    const organization = await organizationQuery.first(master);
    if (!organization) throw forbidden("所选组织不属于当前企业");
    if (organization.get("isActive") === false) throw badRequest("所选组织已停用，不能承接新的业务数据");
  }

  const accessibleOrganizationIds = await resolveAccessibleOrganizationIds(auth);
  if (accessibleOrganizationIds !== null && !accessibleOrganizationIds.includes(organizationId)) {
    throw forbidden("所选组织不在当前账号的管理范围内");
  }
  attributes.organization = pointer(ORGANIZATION_CLASS, organizationId);
}

/**
 * 在可信会话允许的范围内获取一条记录。目标 objectId 与强制 Company/角色/组织条件采用独立 Query
 * 再合并，避免同名 objectId 条件覆盖普通成员的“仅本人”限制。
 * @param {{companyId: string, isAdmin?: boolean, userId?: string, roleId?: string}} auth 可信认证上下文。
 * @param {string} className 已完成类名校验的数据类。
 * @param {string} id 目标记录 objectId。
 * @returns {Promise<Parse.Object>} 位于授权范围内的 Parse 记录。
 * @throws {import("../lib/http-error").HttpError} 标识缺失或目标不在可访问范围内时抛出 400/404。
 */
async function getScopedRecord(auth, className, id) {
  if (typeof id !== "string" || !id) throw badRequest("A record identifier is required");
  const scopeQuery = new Parse.Query(resolveClass(className));
  await applyTenantScope(scopeQuery, className, auth);
  const objectIdQuery = new Parse.Query(resolveClass(className));
  objectIdQuery.equalTo("objectId", id);
  const query = combineScopeAndCriteria(scopeQuery, objectIdQuery);
  const record = await query.first(master);
  if (!record) throw notFound();
  return record;
}

/**
 * 创建一条经 Schema、操作权限和租户 Pointer 校验的记录，服务端强制绑定会话企业。
 * @param {object} auth 必填，authenticate 提供的可信用户、企业和管理员上下文。
 * @param {string} classNameInput 必填，目标 Parse 类名；不能为受阻止的内部类。
 * @param {Record<string, unknown>} attributes 必填，待创建字段，Date 使用 Parse 编码。
 * @returns {Promise<object>} 脱敏后的创建结果；普通类使用 Parse.Object 实例，用户通过 signUp 创建。
 * @throws {import("../lib/http-error").HttpError} 字段/凭据不合法为 400，权限或租户引用越界为 403；底层写入错误继续抛出。
 */
async function createRecord(auth, classNameInput, attributes) {
  const className = ensureClassName(classNameInput);
  await authorizeAction(auth, className, "insert");
  if (className === "_User" && !auth.isAdmin) throw forbidden();

  const safeAttributes = await sanitizeAttributes(className, attributes, auth, "create");
  await applyOrganizationWriteScope(auth, className, safeAttributes);
  const record = className === "_User" ? new Parse.User() : new Parse.Object(className);
  setAttributes(record, safeAttributes);

  if (className === "_User") {
    record.set("company", pointer("Company", auth.companyId));
    if (!record.get("username") || !record.get("password")) {
      throw badRequest("username and password are required when creating a user");
    }
    await record.signUp(null, master);
  } else {
    if (!GLOBAL_READ_CLASSES.has(className)) record.set("company", pointer("Company", auth.companyId));
    await record.save(null, master);
  }
  return serialize(record, className);
}

/**
 * 对业务行先取得互斥锁，再按现有企业与组织范围读回。旧调用可以省略时间，平台类沿用原流程。
 * @param {object} auth 操作已授权的会话。
 * @param {string} className 受控表名。
 * @param {string} id 行标识。
 * @param {string|undefined} expected 列表返回的 updatedAt 原始 ISO 字符串，不能为 null。
 * @param {Function} write 接受已校验 Parse.Object 和可选锁断言的异步回调。
 * @returns {Promise<unknown>} 透传写入结果。越界 404，版本格式错误 400，过期 409，不返回行内容。
 */
async function writeScoped(auth, className, id, expected, write) {
  /** @param {Function} [ensureHeld] 锁状态断言。 @returns {Promise<unknown>} 重读授权范围，匹配版本后才调用 write。 */
  async function perform(ensureHeld) {
    const record = await getScopedRecord(auth, className, id);
    if (expected !== undefined) {
      if (typeof expected !== "string" || expected.length !== 24 || !Number.isFinite(Date.parse(expected)) ||
          new Date(expected).toISOString() !== expected) throw badRequest("记录版本格式无效");
      if (record.updatedAt?.toISOString() !== expected) {
        throw new HttpError(409, "ROW_CHANGED", "记录已被修改，请核对最新内容后再提交");
      }
    }
    ensureHeld?.();
    return write(record, ensureHeld);
  }
  if (className.startsWith("_") || PROTECTED_SCHEMA_CLASSES.has(className)) return perform();
  return require("./row-guard.service").guardRow(auth, className, id, perform);
}

/**
 * @param {object} auth 认证会话。
 * @param {string} classNameInput 表名。
 * @param {string} id 记录标识。
 * @param {object} attributes 仅本次要写入的属性。
 * @param {string} [expected] 编辑前的版本。
 * @returns {Promise<object>} 检查编辑许可与引用范围后保存。禁止写入时抛出 403 或 404。
 */
async function updateRecord(auth, classNameInput, id, attributes, expected) {
  const className = ensureClassName(classNameInput);
  await authorizeAction(auth, className, "edit");
  if (className === "_User" && !auth.isAdmin && id !== auth.userId) throw forbidden();

  return writeScoped(auth, className, id, expected, async (record, ensureHeld) => {
    const safeAttributes = await sanitizeAttributes(className, attributes, auth, "update");
    await applyOrganizationWriteScope(auth, className, safeAttributes, record);
    setAttributes(record, safeAttributes);
    ensureHeld?.();
    await record.save(null, master);
    return serialize(record, className);
  });
}

/**
 * @param {object} auth 认证会话。
 * @param {string} classNameInput 表名。
 * @param {string} id 记录标识。
 * @param {string} [expected] 确认删除前的版本。
 * @returns {Promise<void>} 检查删除授权后删除当前版本。禁止自删、越界或过期操作。
 */
async function deleteRecord(auth, classNameInput, id, expected) {
  const className = ensureClassName(classNameInput);
  await authorizeAction(auth, className, "remove");
  if (className === "_User" && id === auth.userId) {
    throw forbidden("You cannot delete your own account");
  }
  await writeScoped(auth, className, id, expected, (record) => record.destroy(master));
}

function privateClp() {
  return new Parse.CLP();
}

function ensureMutableSchemaClass(className) {
  const safeClassName = ensureClassName(className);
  if (safeClassName.startsWith("_") || PROTECTED_SCHEMA_CLASSES.has(safeClassName)) {
    throw forbidden("This schema is managed by the platform");
  }
  return safeClassName;
}

function schemaOptions(rawOptions = {}) {
  const options = {};
  if (rawOptions.required !== undefined) options.required = Boolean(rawOptions.required);
  if (rawOptions.targetClass) {
    ensureClassName(rawOptions.targetClass);
    options.targetClass = rawOptions.targetClass;
  }
  if (rawOptions.defaultValue !== undefined && rawOptions.defaultValue !== "") {
    options.defaultValue = normalizeValue(rawOptions.defaultValue);
  }
  return options;
}

function addSchemaField(schema, field) {
  if (
    !field ||
    typeof field.name !== "string" ||
    !FIELD_NAME_PATTERN.test(field.name) ||
    DANGEROUS_KEYS.has(field.name) ||
    RESERVED_SCHEMA_FIELDS.has(field.name)
  ) {
    throw badRequest("Invalid schema field name");
  }
  const supportedTypes = new Set([
    "String",
    "Number",
    "Boolean",
    "Date",
    "Object",
    "Array",
    "GeoPoint",
    "Polygon",
    "File",
    "Pointer",
    "Relation",
  ]);
  if (!supportedTypes.has(field.type)) throw badRequest("Unsupported schema field type");
  schema.addField(field.name, field.type, schemaOptions(field.options));
}

/**
 * 阻止将已启用组织范围的数据表退化为仅 Company 隔离。组织字段一旦承载业务数据与成员范围授权，
 * 删除它会使历史记录失去组织边界；需要停用该能力时必须通过受控的数据迁移方案执行。
 * @param {string} className 已通过 ensureMutableSchemaClass 校验的业务类名。
 * @param {string} fieldName 管理员请求删除的字段名。
 * @returns {Promise<void>} 字段非组织范围字段时正常兑现。
 * @throws {import("../lib/http-error").HttpError} 删除当前组织范围字段时抛出 403。
 */
async function assertOrganizationScopeFieldCanBeRemoved(className, fieldName) {
  if (fieldName === "organization" && (await isOrganizationScopedClass(className))) {
    throw forbidden("组织范围字段受平台保护；请先完成受控数据迁移，不能直接删除");
  }
}

async function createSchema(auth, input) {
  const className = ensureMutableSchemaClass(input?.className);
  if (!auth.isAdmin) throw forbidden();
  if ((await allSchemas()).has(className)) throw badRequest(`Parse class ${className} already exists`);

  const schema = new Parse.Schema(className);
  schema.addPointer("company", "Company");
  (input.fields || []).forEach((field) => {
    // The compatibility client still sends this conventional field. The BFF
    // owns it so a caller cannot change its target or omit tenant scoping.
    if (field?.name === "company") {
      if (field.type !== "Pointer" || field.options?.targetClass !== "Company") {
        throw badRequest("The company field is managed by the platform");
      }
      return;
    }
    addSchemaField(schema, field);
  });
  schema.setCLP(privateClp());
  await schema.save(master);
  clearSchemaCache();
  return { className };
}

async function updateSchema(auth, classNameInput, input) {
  const className = ensureMutableSchemaClass(classNameInput);
  if (!auth.isAdmin) throw forbidden();
  if (!(await allSchemas()).has(className)) throw notFound(`Parse class ${className} does not exist`);

  const addFields = input?.addFields ?? [];
  const deleteFields = input?.deleteFields ?? [];
  if (!Array.isArray(addFields) || !Array.isArray(deleteFields) || addFields.length + deleteFields.length > 100) {
    throw badRequest("Schema 字段变更必须是最多 100 项的字段数组");
  }
  const schema = new Parse.Schema(className);
  for (const field of addFields) {
    addSchemaField(schema, field);
  }
  for (const fieldName of deleteFields) {
    if (typeof fieldName !== "string" || !FIELD_NAME_PATTERN.test(fieldName) || RESERVED_SCHEMA_FIELDS.has(fieldName)) {
      throw badRequest("This schema field cannot be deleted");
    }
    await assertOrganizationScopeFieldCanBeRemoved(className, fieldName);
    schema.deleteField(fieldName);
  }
  schema.setCLP(privateClp());
  await schema.update(master);
  clearSchemaCache();
  return { className };
}

async function removeSchema(auth, classNameInput, purge) {
  const className = ensureMutableSchemaClass(classNameInput);
  if (!auth.isAdmin) throw forbidden();
  if (!(await allSchemas()).has(className)) throw notFound(`Parse class ${className} does not exist`);
  const schema = new Parse.Schema(className);
  if (purge) await schema.purge(master);
  await schema.delete(master);
  clearSchemaCache();
}

async function listSchemaDefinitions(auth) {
  if (!auth.isAdmin) throw forbidden();
  const schemas = await allSchemas();
  return [...schemas.values()]
    .filter((schema) => !BLOCKED_CLASSES.has(schema.className))
    .map((schema) => ({
    className: schema.className,
    fields: sanitizeSerialized(schema.fields || {}),
    }));
}

async function assertUserInTenant(auth, userId) {
  if (userId === auth.userId) return;
  if (!auth.isAdmin) throw forbidden();
  await getScopedRecord(auth, "_User", userId);
}

async function hardenAllClassPermissions() {
  const schemas = await allSchemas();
  const changed = [];
  for (const schemaDefinition of schemas.values()) {
    const schema = new Parse.Schema(schemaDefinition.className);
    schema.setCLP(privateClp());
    await schema.update(master);
    changed.push(schemaDefinition.className);
  }
  clearSchemaCache();
  return changed;
}

/**
 * 授权动态业务表后，取本租户 Schema 配置与实际字段的交集。平台类和无租户字段的类不进入工作区。
 * @param {object} auth 必填，来自 authenticate。 @param {string} input 必填，动态表名。
 * @returns {Promise<object>} 有效字段映射，无写入。无权限 403，Schema 缺失、重复或不匹配 404。
 */
async function businessFields(auth, input) {
  const className = ensureClassName(input);
  if (className.startsWith("_") || isConfigurationClass(className) || GLOBAL_READ_CLASSES.has(className)) throw forbidden();
  await authorizeAction(auth, className, "query");
  const lookup = new Parse.Query("Schema");
  lookup.equalTo("company", pointer("Company", auth.companyId));
  lookup.equalTo("name", className);
  lookup.limit(2);
  const matches = await lookup.find(master);
  if (matches.length !== 1) throw notFound("当前企业尚未配置唯一的业务表");
  const actual = (await new Parse.Schema(className).get(master)).fields;
  if (actual.company?.type !== "Pointer" || actual.company.targetClass !== "Company") throw notFound("业务表缺少租户边界");
  const metadata = matches[0].get("fields") || {};
  return Object.fromEntries(Object.entries(metadata).filter(([key, field]) =>
    Object.hasOwn(actual, key) && field?.type && field.type === actual[key].type));
}

/**
 * @param {object[]} fields 已做数组检查的字段定义。@param {string[]} issues 输出错误。@param {string[]} warnings 输出提示。
 * @returns {object} 输入定位及展示、筛选数量。仅供管理员的预检和私人模板共用。格式无效抛 400，不查库。
 */
function checkDraftFields(fields, issues, warnings) {
  const targets = [];
  const labels = new Map();
  const seen = new Set();
  let visible = 0;
  let filters = 0;
  const reserved = new Set([...RESERVED_SCHEMA_FIELDS, ...DANGEROUS_KEYS, "organization", "operation", "password", "sessionToken", "authData"]);
  for (const [index, field] of fields.entries()) {
    const prefix = `第 ${index + 1} 行`;
    if (!field || typeof field.key !== "string" || typeof field.label !== "string" ||
      !["String", "Number", "Date", "Boolean"].includes(field.type) ||
      typeof field.show !== "boolean" || typeof field.search !== "boolean") throw badRequest(prefix + "字段格式不支持");
    const key = field.key.toLowerCase();
    if (!/^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(field.key) || reserved.has(field.key) || key === "company") {
      issues.push(prefix + "字段标识无效或属于系统字段");
      targets.push({ row: index + 1, part: "key" });
    } else if (seen.has(key)) {
      issues.push(prefix + "字段标识重复");
      targets.push({ row: index + 1, part: "key" });
    }
    seen.add(key);
    const label = field.label.trim().normalize("NFKC").toLowerCase();
    if (!label || field.label.length > 36) {
      issues.push(prefix + "中文名称须为 1 至 36 个字符");
      targets.push({ row: index + 1, part: "label" });
    } else if (labels.has(label)) {
      warnings.push(prefix + "与第 " + labels.get(label) + " 行名称相同，请核对显示与导出标题");
      targets.push({ row: index + 1, part: "label" });
    } else labels.set(label, index + 1);
    if (field.show) visible++;
    if (field.search) filters++;
  }
  if (fields.length && !visible) issues.push("至少保留一个可见业务列");
  if (!filters) warnings.push("当前没有可筛选的业务字段");
  return { targets, visible, filters };
}

/**
 * 管理员在表格向导中检查名称、字段、菜单冲突和显示设置。仅读取元数据，不尝试建表。
 * @param {object} auth 必填，已登录管理员。 @param {object} draft 表标识、中文名称、是否生成路由及标量字段列表。
 * @returns {Promise<object>} 最小问题列表及各类字段数量。不返回外部租户信息，非管理员 403，超限或结构错误 400。
 */
async function inspectDraft(auth, draft) {
  if (!auth.isAdmin) throw forbidden();
  const { className, nickName, fields, generate, organizationScoped } = draft || {};
  if (!Array.isArray(fields) || fields.length > 32 || typeof generate !== "boolean" || typeof organizationScoped !== "boolean" ||
    typeof className !== "string" || typeof nickName !== "string") throw badRequest("请提交完整草稿，最多 32 个字段");
  const issues = [];
  const warnings = [];
  if (!nickName.trim() || nickName.length > 48) issues.push("表格别名须为 1 至 48 个字符");
  if (!/^[A-Za-z][A-Za-z0-9_]{0,47}$/.test(className) || BLOCKED_CLASSES.has(className) || PROTECTED_SCHEMA_CLASSES.has(className) ||
      DANGEROUS_KEYS.has(className)) issues.push("请使用字母开头的非平台表名，最长 48 位");
  const { targets, visible, filters } = checkDraftFields(fields, issues, warnings);
  if (!organizationScoped) warnings.push("已关闭组织分级，仅保留企业隔离");
  if (generate) warnings.push("生成路由后仍需加入模块并分配岗位");
  // 先校验纯输入。非法草稿无需访问全局 Schema、企业元数据或路由。
  if (!issues.length) {
    const company = pointer("Company", auth.companyId);
    const [definitions, existing, link] = await Promise.all([
      allSchemas(), new Parse.Query("Schema").equalTo("company", company).equalTo("name", className).first(master),
      generate ? new Parse.Query("Route").equalTo("company", company).equalTo("targetClass", className).first(master) : null,
    ]);
    if (definitions.has(className) || existing) issues.push("表名不可用，请更换标识或检查已有表");
    if (link) issues.push("当前企业已有指向该表的路由，请检查模块管理");
  }
  return { issues, warnings, targets, visible, filters, total: fields.length };
}

/**
 * 从单个企业读取配置检查所需的最小元数据，不执行系统修复、不读取业务行、不返回用户身份。
 * @param {object} auth 已认证且必须为企业管理员。 @returns {Promise<object>} 检查问题、覆盖计数、角色矩阵和检查时间。
 * @throws {HttpError} 非管理员 403。单类超出检查上限时返回 422，不返回不完整结论。
 */
async function governanceReport(auth) {
  if (!auth.isAdmin) throw forbidden();
  const company = pointer("Company", auth.companyId);

  /**
   * @param {string} name 固定的元数据类名。 @param {string[]} keys 所需字段，排除个人信息和凭据。
   * @returns {Promise<object[]>} 超过 500 条时拒绝生成快照。查询失败按原错误处理。
   */
  async function load(name, keys) {
    const query = new Parse.Query(resolveClass(name));
    query.equalTo("company", company);
    query.select(keys);
    query.ascending("objectId");
    query.limit(501);
    const list = await query.find(master);
    if (list.length > 500) throw new HttpError(422, "GOVERNANCE_LIMIT", "本企业配置超过单类 500 条检查上限，请分项检查");
    return list.map((row) => ({ id: row.id, ...Object.fromEntries(keys.map((key) => [key, row.get(key)])) }));
  }

  /**
   * @returns {Promise<object[]>} 仅加载本企业非删除成员的权限相关字段，按主键依次取 500 人并多读一条判尾。
   * @throws {HttpError} 超过 5000 或有重复时拒绝整份结论。分页不提供跨请求事务快照，重要交接前应重新核对。
   */
  async function loadMembers() {
    const keys = ["role", "organization", "organizationIds", "organizationScopes", "frozenUntil"];
    const result = new Map();
    let after;
    for (;;) {
      const query = new Parse.Query(Parse.User);
      query.equalTo("company", company).notEqualTo("isDelete", true).select(keys).ascending("objectId").limit(501);
      if (after) query.greaterThan("objectId", after);
      const batch = await query.find(master);
      if (result.size + batch.length > 5000) throw new HttpError(422, "GOVERNANCE_LIMIT", "非删除成员超过 5000 人，请分项检查");
      for (const row of batch.slice(0, 500)) {
        if (result.has(row.id)) throw new HttpError(409, "GOVERNANCE_CHANGED", "成员清单已变化，请重新检查");
        result.set(row.id, { id: row.id, ...Object.fromEntries(keys.map((key) => [key, row.get(key)])) });
        after = row.id;
      }
      if (batch.length <= 500) return [...result.values()];
    }
  }

  const [modules, routes, schemas, roles, grants, orgs, members, definitions] = await Promise.all([
    load("Module", ["menu", "routes", "name"]),
    load("Route", ["pageComponent", "name", "menu", "targetClass"]),
    load("Schema", ["name", "nickName", "fields"]),
    load("Role", ["name", "module", "systemKey", "positionManaged"]),
    load("AllotPermission", ["role", "routes", "permissions", "routePermissions", "positionManaged"]),
    load("Organization", ["name", "isActive", "parent"]),
    loadMembers(),
    Parse.Schema.all(master),
  ]);
  const ignored = new Set([...PROTECTED_SCHEMA_CLASSES, ...BLOCKED_CLASSES, ...GLOBAL_READ_CLASSES, "_User"]);
  return buildReport({
    modules, routes, roles, grants, orgs, members,
    schemas: schemas.filter((item) => typeof item.name === "string" && item.name && !ignored.has(item.name) && !item.name.startsWith("_")),
    definitions: new Map(definitions.map((definition) => [definition.className, definition.fields])),
    admins: new Set((auth.company.get("admin") || []).map(objectId)),
  });
}

/**
 * @param {object} auth 当前请求核实的企业管理员。 @param {object} input 仅允许 inventory。
 * @returns {Promise<object>} 当前企业字段清单，不查询业务行，不缓存租户记录或返回外部引用。
 * 仅用一次真实物理目录查询和一次本企业配置查询，超过限制拒绝出具部分清单。
 */
async function schemaCatalog(auth, input) {
  if (!auth.isAdmin) throw forbidden();
  if (input?.action !== "inventory" || Object.keys(input).length !== 1) throw badRequest("只支持读取当前企业字段清单");
  const query = new Parse.Query("Schema").equalTo("company", pointer("Company", auth.companyId))
    .select("name", "nickName", "fields").ascending("objectId").limit(501);
  const [rows, physical] = await Promise.all([query.find(master), Parse.Schema.all(master)]);
  const blocked = new Set([...BLOCKED_CLASSES, ...PROTECTED_SCHEMA_CLASSES, ...GLOBAL_READ_CLASSES]);
  return require("./schema-catalog").buildCatalog(rows, physical, blocked);
}

module.exports = {
  schemaCatalog,
  governanceReport,
  inspectDraft,
  checkDraftFields,
  businessFields,
  master,
  pointer,
  objectId,
  serialize,
  getAuthContext,
  queryRecords,
  createRecord,
  updateRecord,
  deleteRecord,
  createSchema,
  updateSchema,
  removeSchema,
  listSchemaDefinitions,
  hardenAllClassPermissions,
  clearSchemaCache,
  assertUserInTenant,
  authorizeAction,
  readRolePermissions,
  applyOrganizationWriteScope,
  isOrganizationScopedClass,
  sanitizeAttributes,
  setAttributes,
};
