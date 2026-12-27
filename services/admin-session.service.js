"use strict";

const Parse = require("parse/node");
const { HttpError, badRequest, forbidden, notFound, unauthorized } = require("../lib/http-error");
const { config } = require("../config/env");
const { initializeParse } = require("./parse-runtime");
const { ensureOrganizationInfrastructure } = require("./organization.service");

initializeParse();

/** 仅由 BFF 使用的管理端会话 Schema；sessionId 永远不会返回给浏览器。 */
const ADMIN_SESSION_CLASS = "AdminSession";
/** Master Key 只在服务端会话登记、续期和撤销流程中使用。 */
const master = { useMasterKey: true };
/** 在线会话列表的硬上限，避免管理员页面读取无界的历史会话。 */
const MAX_ONLINE_SESSIONS = 10_000;
/** 冻结账号允许的最长时间，单位为分钟，最多 30 天。 */
const MAX_FREEZE_MINUTES = 30 * 24 * 60;
let schemaReadyPromise = null;

/**
 * 将可信认证上下文中的对象转换为 Parse Pointer JSON。
 * @param {string} className Pointer 目标 Parse 类名。
 * @param {string} objectId Pointer 目标 objectId。
 * @returns {{__type: "Pointer", className: string, objectId: string}} 可保存到 Parse 的指针。
 */
function pointer(className, objectId) {
  return { __type: "Pointer", className, objectId };
}

/**
 * 从 Parse Object 或序列化 Pointer 中提取 objectId。
 * @param {unknown} value 可能是 Parse Object、Pointer JSON 或空值。
 * @returns {string | null} 提取到的 objectId；无法提取时返回 null。
 */
function pointerId(value) {
  if (!value) return null;
  if (typeof value === "string") return value;
  return value.id || value.objectId || null;
}

/**
 * 确保管理端会话 Schema 在旧部署中具备所需字段；已有字段不会被覆盖或删除。
 * @returns {Promise<void>} Schema 可读写时兑现；Parse 配置或网络失败时抛出异常。
 */
async function ensureAdminSessionInfrastructure() {
  if (schemaReadyPromise) return schemaReadyPromise;

  schemaReadyPromise = (async () => {
    const fields = [
      { name: "company", type: "Pointer", options: { targetClass: "Company" } },
      { name: "user", type: "Pointer", options: { targetClass: "_User" } },
      { name: "sessionId", type: "String" },
      { name: "deviceInfo", type: "String" },
      { name: "lastSeenAt", type: "Date" },
      { name: "expiresAt", type: "Date" },
      { name: "revokedAt", type: "Date" },
      { name: "revokedReason", type: "String" },
    ];
    const schemas = await Parse.Schema.all(master);
    const definition = schemas.find((schema) => schema.className === ADMIN_SESSION_CLASS);
    const missingFields = fields.filter((field) => !definition?.fields?.[field.name]);
    if (!definition) {
      const schema = new Parse.Schema(ADMIN_SESSION_CLASS);
      fields.forEach((field) => schema.addField(field.name, field.type, field.options || {}));
      schema.setCLP(new Parse.CLP());
      await schema.save(master);
      return;
    }
    if (missingFields.length) {
      const schema = new Parse.Schema(ADMIN_SESSION_CLASS);
      missingFields.forEach((field) => schema.addField(field.name, field.type, field.options || {}));
      await schema.update(master);
    }
  })().catch((error) => {
    schemaReadyPromise = null;
    throw error;
  });

  return schemaReadyPromise;
}

/**
 * 将 User-Agent 压缩为管理员可读的设备描述，不保存完整请求头或 IP 等不必要信息。
 * @param {string | undefined} userAgent 浏览器 User-Agent 文本。
 * @returns {string} 例如“桌面端 · Windows · Chrome”；解析失败时返回“未知设备”。
 */
function describeDevice(userAgent) {
  const value = typeof userAgent === "string" ? userAgent : "";
  const type = /mobile|android|iphone|ipad/i.test(value) ? "移动端" : "桌面端";
  const operatingSystem = /Windows/i.test(value)
    ? "Windows"
    : /Mac OS X/i.test(value) && !/iPhone|iPad|iPod/i.test(value)
      ? "macOS"
      : /Android/i.test(value)
        ? "Android"
        : /iPhone|iPad|iPod/i.test(value)
          ? "iOS"
          : /Linux/i.test(value)
            ? "Linux"
            : "未知系统";
  const browser = /Edg(?:A|iOS)?\//i.test(value)
    ? "Edge"
    : /(?:Chrome|CriOS)\//i.test(value)
      ? "Chrome"
      : /(?:Firefox|FxiOS)\//i.test(value)
        ? "Firefox"
        : /Safari\//i.test(value)
          ? "Safari"
          : "未知浏览器";
  return `${type} · ${operatingSystem} · ${browser}`;
}

/**
 * 返回请求的安全设备描述；不把完整 User-Agent 写入日志或响应。
 * @param {import("express").Request | undefined} req Express 请求对象，可为空。
 * @returns {string} 受长度限制的设备描述。
 */
function requestDeviceInfo(req) {
  return describeDevice(req?.get?.("user-agent"));
}

/**
 * 计算当前会话的滑动过期时间。
 * @param {Date} now 计算基准时间。
 * @returns {Date} 当前时间加上服务端会话 TTL 后的时间。
 */
function sessionExpiry(now) {
  return new Date(now.getTime() + config.auth.ttlSeconds * 1_000);
}

/**
 * 将在线会话记录转换为管理页面的脱敏 DTO；不返回 JWT、CSRF 或内部 sessionId。
 * @param {Parse.Object} record AdminSession 记录，必须已 include user。
 * @param {object} auth 管理员当前的企业与身份。 @param {Date} now 读取时间。
 * @returns {Record<string, unknown> | null} 只展示仍属于本企业的可用成员，缺少必要字段时不交付。
 */
function onlineSessionDto(record, auth, now) {
  const user = record.get("user");
  const userId = pointerId(user);
  if (!userId || pointerId(user.get?.("company")) !== auth.companyId ||
      user.get("isDelete") === true || user.get("frozenUntil") > now) return null;
  const createdAt = record.createdAt?.toISOString?.() || null;
  const lastSeenAt = record.get("lastSeenAt")?.toISOString?.() || createdAt;
  return {
    objectId: record.id,
    userId,
    username: user.get?.("username") || "",
    name: user.get?.("name") || user.get?.("nickname") || user.get?.("username") || "未命名成员",
    phone: user.get?.("phone") || user.get?.("mobilePhone") || "",
    onlineAt: createdAt,
    expiresAt: record.get("expiresAt")?.toISOString?.() || null,
    own: userId === auth.userId,
    lastSeenAt,
    deviceInfo: record.get("deviceInfo") || "未知设备",
  };
}

/**
 * 在用户登录成功后登记一个可撤销的管理端会话。
 * @param {{companyId: string, userId: string}} auth 当前登录成功后由服务端生成的认证上下文。
 * @param {{sessionId: string}} session createSession 生成的会话声明；sessionId 只用于服务端匹配 JWT jti。
 * @param {import("express").Request | undefined} req 登录请求，用于提取设备类型。
 * @returns {Promise<void>} 会话记录保存成功后兑现；失败时由登录调用方决定是否降级。
 */
async function registerAdminSession(auth, session, req) {
  await ensureAdminSessionInfrastructure();
  const now = new Date();
  const AdminSession = Parse.Object.extend(ADMIN_SESSION_CLASS);
  const record = new AdminSession();
  record.set("company", pointer("Company", auth.companyId));
  record.set("user", pointer("_User", auth.userId));
  record.set("sessionId", session.sessionId);
  record.set("deviceInfo", requestDeviceInfo(req));
  record.set("lastSeenAt", now);
  record.set("expiresAt", sessionExpiry(now));
  await record.save(null, master);
}

/**
 * 校验 JWT 对应的会话是否仍有效，并刷新在线心跳和滑动过期时间；旧部署未登记的会话会自动补登记。
 * @param {{jti?: string, sub?: string}} session 已通过 JWT 签名、issuer 和 audience 校验的声明。
 * @param {{companyId: string, userId: string}} auth 已通过账号与租户校验的认证上下文。
 * @param {import("express").Request | undefined} req 当前请求，用于补登记旧会话的设备类型。
 * @returns {Promise<void>} 会话有效且心跳保存完成后兑现。
 * @throws {import("../lib/http-error").HttpError} 会话被强制撤销、已过期或声明与用户不匹配时抛出 401。
 */
async function validateAndTouchAdminSession(session, auth, req) {
  if (typeof session?.jti !== "string" || session.jti.length > 128) throw unauthorized("Your session is invalid");
  await ensureAdminSessionInfrastructure();
  const query = new Parse.Query(ADMIN_SESSION_CLASS);
  query.equalTo("sessionId", session.jti);
  query.equalTo("user", pointer("_User", auth.userId));
  const record = await query.first(master);
  if (!record) {
    await registerAdminSession(auth, { sessionId: session.jti }, req);
    return;
  }

  const expiresAt = record.get("expiresAt");
  if (pointerId(record.get("company")) !== auth.companyId || record.get("revokedAt") || (expiresAt instanceof Date && expiresAt.getTime() <= Date.now())) {
    throw unauthorized("Your session has been revoked");
  }
  const now = new Date();
  record.set("lastSeenAt", now);
  record.set("expiresAt", sessionExpiry(now));
  await record.save(null, master);
}

/**
 * 撤销主动退出的当前会话，保留撤销标记，确保旧 Cookie 不能重新登记并恢复使用。
 * @param {{companyId: string, userId: string, sessionId: string}} auth 必填，authenticate 已验证的企业、用户和 JWT jti。
 * @returns {Promise<void>} 仅撤销当前设备会话，不影响同账号其他会话；写入失败则拒绝退出成功响应。
 * @throws {import("../lib/http-error").HttpError} 会话缺失为 401；Schema 或存储失败继续抛出，由路由统一处理。
 */
async function revokeCurrentAdminSession(auth) {
  await ensureAdminSessionInfrastructure();
  const query = new Parse.Query(ADMIN_SESSION_CLASS);
  query.equalTo("company", pointer("Company", auth.companyId));
  query.equalTo("user", pointer("_User", auth.userId));
  query.equalTo("sessionId", auth.sessionId);
  const record = await query.first(master);
  if (!record) throw unauthorized("Your session is unavailable");
  record.set("revokedAt", new Date());
  record.set("revokedReason", "用户主动退出");
  await record.save(null, master);
}

/**
 * 规范化在线成员操作目标，确保目标用户属于当前企业且不是被伪造的跨租户用户。
 * @param {{companyId: string, isAdmin?: boolean}} auth 当前管理员认证上下文。
 * @param {unknown} userId URL 中的目标成员 objectId。
 * @returns {Promise<Parse.Object>} 当前企业内的目标用户。
 * @throws {import("../lib/http-error").HttpError} 非管理员、标识无效或用户不属于当前企业时抛出 400/403/404。
 */
async function getTenantUser(auth, userId) {
  if (!auth?.isAdmin) throw forbidden("仅系统管理员可以管理在线成员");
  if (typeof userId !== "string" || !userId.trim() || userId.trim().length > 128) {
    throw badRequest("成员标识格式无效");
  }
  const query = new Parse.Query(Parse.User);
  query.equalTo("company", pointer("Company", auth.companyId));
  query.equalTo("objectId", userId.trim());
  query.notEqualTo("isDelete", true);
  const user = await query.first(master);
  if (!user) throw notFound("成员不存在或不属于当前企业");
  return user;
}

/**
 * 查询当前企业仍有有效 JWT 的在线会话，并返回按最近心跳排序的成员设备列表。
 * @param {{companyId: string, isAdmin?: boolean}} auth 当前管理员认证上下文。
 * @returns {Promise<{sessions: Array<Record<string, unknown>>, count: number, checkedAt:string, limited:boolean, selection:boolean}>} 列表、已交付数量、读取时点和上限提示。
 * @throws {import("../lib/http-error").HttpError} 非管理员或会话 Schema 查询失败时抛出。
 */
async function listOnlineMemberSessions(auth) {
  if (!auth?.isAdmin) throw forbidden("仅系统管理员可以查看在线成员");
  await ensureAdminSessionInfrastructure();
  const query = new Parse.Query(ADMIN_SESSION_CLASS);
  query.equalTo("company", pointer("Company", auth.companyId));
  query.doesNotExist("revokedAt");
  const now = new Date();
  query.greaterThan("expiresAt", now);
  const member = new Parse.Query(Parse.User);
  member.equalTo("company", pointer("Company", auth.companyId));
  member.notEqualTo("isDelete", true);
  query.matchesQuery("user", member);
  query.include("user");
  query.select(["createdAt", "lastSeenAt", "expiresAt", "deviceInfo", "user.company", "user.isDelete",
    "user.frozenUntil", "user.username", "user.phone", "user.mobilePhone", "user.name", "user.nickname"]);
  query.descending("lastSeenAt", "objectId");
  query.limit(MAX_ONLINE_SESSIONS + 1);
  const records = await query.find(master);
  // 再核对实际展开的成员，避免两次读取之间的转移暴露其他企业的最新资料。
  const sessions = records.slice(0, MAX_ONLINE_SESSIONS).map((row) => onlineSessionDto(row, auth, now)).filter(Boolean);
  return { sessions, selection: true, count: sessions.length, checkedAt: now.toISOString(), limited: records.length > MAX_ONLINE_SESSIONS };
}

/** 管理员一次确认最多二十个会话。整账号操作也按此上限逐批提交，避免无界并发。 */
const REVOKE_LIMIT = 20;

/**
 * @param {object} auth 已认证且已校验管理员身份的企业上下文。
 * @param {string} userId 已按本企业复验的目标账号。@param {Date} now 撤销起始时点。
 * @param {boolean} legacy 整账号撤销还须处理缺少到期字段的旧登记。
 * @returns {Parse.Query} 服务端固定会话范围。不查询已过期或已撤销记录，不读取内部会话号。
 */
function accountSessions(auth, userId, now, legacy) {
  const live = new Parse.Query(ADMIN_SESSION_CLASS).greaterThan("expiresAt", now);
  const query = legacy ? Parse.Query.or(live, new Parse.Query(ADMIN_SESSION_CLASS).doesNotExist("expiresAt")) : live;
  query.equalTo("company", pointer("Company", auth.companyId));
  query.equalTo("user", pointer("_User", userId));
  query.doesNotExist("revokedAt");
  query.select("lastSeenAt", "createdAt", "deviceInfo");
  return query;
}

/**
 * @param {Parse.Object[]} rows 已限定本企业及账号的未撤销登记，最多二十条。
 * @param {Date} at 操作时点。@returns {Promise<void>} 单批事务写入撤销时间和固定原因，失败继续抛出。
 */
async function invalidateGroup(rows, at) {
  for (const row of rows) row.set({ revokedAt: at, revokedReason: "管理员强制下线" });
  await Parse.Object.saveAll(rows, { ...master, transaction: true });
}

/**
 * @param {object} auth 已验证身份。@param {string} userId 当前企业目标成员，管理员本人由个人设备页处理。
 * @param {object} body 仅接收 1–20 个同一成员的会话记录标识与上次活动时间，不接受登录凭据或范围参数。
 * @returns {Promise<{revokedCount:number}>} 复读全部选项并在一个事务内撤销，不兜底为整账号操作。
 * @throws {HttpError} 参数异常 400，非管理员或本人 403，目标不可用 404，快照变化 409，存储错误向上抛出。
 */
async function revokeMemberSelection(auth, userId, body) {
  const user = await getTenantUser(auth, userId);
  if (auth.userId === user.id) throw forbidden("请在个人登录设备中管理自己的会话");
  const rows = body?.sessions;
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > REVOKE_LIMIT || Object.keys(body).length !== 1) {
    throw badRequest("请选择同一成员的一至二十个会话");
  }
  const expected = new Map();
  for (const row of rows) {
    const { objectId, lastSeenAt } = row || {};
    if (typeof objectId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(objectId) || expected.has(objectId) ||
        typeof lastSeenAt !== "string" || lastSeenAt.length !== 24 || !Number.isFinite(Date.parse(lastSeenAt)) ||
        Object.keys(row).length !== 2) throw badRequest("会话选择或活动时间无效");
    expected.set(objectId, lastSeenAt);
  }
  await ensureAdminSessionInfrastructure();
  const now = new Date();
  const query = accountSessions(auth, user.id, now, false);
  query.containedIn("objectId", [...expected.keys()]);
  query.limit(REVOKE_LIMIT);
  const records = await query.find(master);
  if (records.length !== expected.size || records.some((row) =>
    expected.get(row.id) !== (row.get("lastSeenAt") || row.createdAt)?.toISOString())) {
    throw new HttpError(409, "ACTIVITY_CHANGED", "会话或活动时间已改变，请刷新后重新选择");
  }
  await getTenantUser(auth, user.id);
  await invalidateGroup(records, now);
  return { revokedCount: records.length };
}

/**
 * @param {object} auth 已认证管理员。@param {unknown} userId 当前企业内目标用户标识。
 * @returns {Promise<{userId:string,revokedCount:number}>} 按请求开始时点逐批撤销。新登录仍需冻结账号才能阻止。
 * @throws {HttpError} 权限、身份、存储错误或达到安全上限且仍有剩余时拒绝。已完成的批次不会回滚。
 */
async function forceLogoutOnlineMember(auth, userId) {
  const user = await getTenantUser(auth, userId);
  await ensureAdminSessionInfrastructure();
  const now = new Date();
  let revokedCount = 0;
  while (revokedCount <= MAX_ONLINE_SESSIONS) {
    const query = accountSessions(auth, user.id, now, true);
    query.lessThanOrEqualTo("createdAt", now);
    query.ascending("objectId");
    query.limit(REVOKE_LIMIT);
    const rows = await query.find(master);
    if (!rows.length) return { userId: user.id, revokedCount };
    if (revokedCount + rows.length > MAX_ONLINE_SESSIONS) break;
    if (revokedCount) await getTenantUser(auth, user.id);
    await invalidateGroup(rows, now);
    revokedCount += rows.length;
  }
  throw new HttpError(409, "REVOKE_INCOMPLETE", "部分会话已撤销，请刷新核对剩余会话");
}

/**
 * 校验冻结时长并冻结目标账号，同时撤销其当前全部在线会话。
 * @param {{companyId: string, isAdmin?: boolean}} auth 当前管理员认证上下文。
 * @param {unknown} userId 目标成员 objectId。
 * @param {unknown} durationMinutes 冻结时长，单位为分钟，范围 1 至 43200。
 * @param {unknown} [until] 可选 UTC ISO 恢复时刻。与分钟互斥，须在未来 1 分钟至 30 天内。
 * @returns {Promise<{userId: string, frozenUntil: string}>} 冻结截止时间和目标用户标识。
 * @throws {import("../lib/http-error").HttpError} 时长无效、目标不存在或写入失败时抛出 400/403/404。
 */
async function freezeOnlineMember(auth, userId, durationMinutes, until) {
  const user = await getTenantUser(auth, userId);
  await ensureOrganizationInfrastructure();
  const minutes = typeof durationMinutes === "number" ? durationMinutes :
    typeof durationMinutes === "string" && /^\d{1,5}$/.test(durationMinutes) ? Number(durationMinutes) : NaN;
  const now = Date.now();
  let frozenUntil;
  if (until !== undefined) {
    const stamp = typeof until === "string" && until.length === 24 ? Date.parse(until) : NaN;
    if (durationMinutes !== undefined || !Number.isFinite(stamp) || new Date(stamp).toISOString() !== until ||
        stamp - now < 60_000 || stamp - now > MAX_FREEZE_MINUTES * 60_000) throw badRequest("请只选择未来一分钟至三十天内的恢复时间");
    frozenUntil = new Date(stamp);
  } else if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_FREEZE_MINUTES) {
    throw badRequest(`冻结时长必须是 1 到 ${MAX_FREEZE_MINUTES} 分钟之间的整数`);
  } else frozenUntil = new Date(now + minutes * 60_000);
  user.set("frozenUntil", frozenUntil);
  await user.save(null, master);
  await forceLogoutOnlineMember(auth, user.id);
  return { userId: user.id, frozenUntil: frozenUntil.toISOString() };
}

/** 单次最多展示和撤销 50 条已确认的其他会话，避免无界查询和写入。 */
const DEVICE_PAGE_SIZE = 50;

/**
 * 限定当前用户在当前租户的有效会话，尚未执行查询。
 * @param {{userId:string,companyId:string,sessionId:string}} auth 必填，已验证的认证上下文。
 * @param {boolean} [revoked] 内部查询已撤销记录，默认仅查询有效会话。
 * @returns {Parse.Query} 使用服务端范围构造的查询，不接收客户端身份，无写入。
 */
function personalSessionQuery(auth, revoked = false) {
  const query = new Parse.Query(ADMIN_SESSION_CLASS);
  query.equalTo("company", pointer("Company", auth.companyId));
  query.equalTo("user", pointer("_User", auth.userId));
  if (revoked) query.exists("revokedAt");
  else {
    query.doesNotExist("revokedAt");
    query.greaterThan("expiresAt", new Date());
  }
  return query;
}

/** @param {Parse.Object} record 已校验归属的服务端记录。
 * @returns {string} 已撤销的说明只取预定义种类，拒绝转发自由文本。
 */
function reasonOf(record) {
  const reason = record.get("revokedReason");
  return ["用户主动退出", "管理员强制下线", "本人退出其他设备"].includes(reason) ? reason : "其他退出";
}

/**
 * @param {{userId:string,companyId:string,sessionId:string}} auth 真实认证上下文。
 * @param {{scope?:string,page?:string}} [options] 仅允许活动、最近七天未活动、一天内到期或已撤销。页码 1–200。
 * @returns {Promise<object>} 当前登录置顶。仅返回脱敏设备信息和时间，不读取原 UA、内部 sessionId 或用户资料。
 * 无需总数查询。页面变化时可能跨页重复，最终按指定 ID 和活动时间复验。请求无效 400，当前会话失效 401。
 */
async function listPersonalSessions(auth, options = {}) {
  const { scope = "active", page = "1" } = options;
  if (!["active", "idle", "expiring", "revoked"].includes(scope) || typeof page !== "string" ||
      !/^[1-9][0-9]{0,2}$/.test(page) || Number(page) > 200) throw badRequest("请选择有效设备范围和页码");
  const currentQuery = personalSessionQuery(auth);
  currentQuery.equalTo("sessionId", auth.sessionId);
  const ended = scope === "revoked";
  const others = personalSessionQuery(auth, ended);
  others.notEqualTo("sessionId", auth.sessionId);
  const now = Date.now();
  if (scope === "idle") others.lessThanOrEqualTo("lastSeenAt", new Date(now - 7 * 86400000));
  if (scope === "expiring") others.lessThanOrEqualTo("expiresAt", new Date(now + 86400000));
  if (scope === "expiring") others.ascending("expiresAt");
  else others.descending(ended ? "revokedAt" : "lastSeenAt");
  others.addDescending("objectId");
  const fields = ["createdAt", "lastSeenAt", "expiresAt", "deviceInfo"];
  currentQuery.select(...fields);
  others.select(...fields, ...(ended ? ["revokedAt", "revokedReason"] : []));
  others.skip((Number(page) - 1) * DEVICE_PAGE_SIZE);
  others.limit(DEVICE_PAGE_SIZE + 1);
  const [current, records] = await Promise.all([currentQuery.first(master), others.find(master)]);
  if (!current) throw unauthorized();
  return {
    scope, page: Number(page), checkedAt: new Date(now).toISOString(),
    hasMore: records.length > DEVICE_PAGE_SIZE,
    sessions: [current, ...records.slice(0, DEVICE_PAGE_SIZE)].map((record) => ({
      objectId: record.id,
      current: record.id === current.id,
      deviceInfo: record.get("deviceInfo") || "未知设备",
      onlineAt: record.createdAt.toISOString(),
      lastSeenAt: record.get("lastSeenAt")?.toISOString() || null,
      expiresAt: record.get("expiresAt").toISOString(),
      ...(ended && record.id !== current.id ? { revokedAt: record.get("revokedAt").toISOString(), reason: reasonOf(record) } : {}),
    })),
  };
}

/**
 * 只撤销用户已明确确认的其他设备会话。撤销标记保留，避免旧 Cookie 被重新登记。
 * @param {{userId:string,companyId:string,sessionId:string}} auth 必填，已认证且通过 CSRF 的本人上下文。
 * @param {unknown} objectIds 必填，1 至 50 个互异的 AdminSession 记录 ID，禁止传入当前会话。
 * @param {unknown} [activity] 对应每个 ID 的最后活动时间数组，省略兼容旧客户端。变动时整批 409。
 * @returns {Promise<{revokedCount:number}>} 全部写入后返回数量。非法输入 400，目标越界或状态改变统一 404。
 * 存储失败时不报告成功，客户端应重查实际状态。未选中的会话不受影响。
 */
async function revokePersonalSessions(auth, objectIds, activity) {
  if (!Array.isArray(objectIds) || !objectIds.length || objectIds.length > DEVICE_PAGE_SIZE ||
      objectIds.some((id) => typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) ||
      new Set(objectIds).size !== objectIds.length) {
    throw badRequest("请选择有效且不重复的登录设备");
  }
  if (activity !== undefined && (!Array.isArray(activity) || activity.length !== objectIds.length ||
      activity.some((value) => value !== null && (typeof value !== "string" || !Number.isFinite(Date.parse(value)) ||
        new Date(value).toISOString() !== value)))) throw badRequest("请重新核对登录时间");
  const query = personalSessionQuery(auth);
  query.notEqualTo("sessionId", auth.sessionId);
  query.containedIn("objectId", objectIds);
  query.limit(objectIds.length);
  const records = await query.find(master);
  if (records.length !== objectIds.length) throw notFound("设备会话不可用，请刷新列表");
  if (activity && records.some((record) => activity[objectIds.indexOf(record.id)] !== (record.get("lastSeenAt")?.toISOString() || null))) {
    throw new HttpError(409, "ACTIVITY_CHANGED", "登录活动已变化，请刷新后重新确认");
  }
  const now = new Date();
  for (const record of records) {
    record.set("revokedAt", now);
    record.set("revokedReason", "本人退出其他设备");
  }
  await Parse.Object.saveAll(records, { ...master, transaction: true });
  return { revokedCount: records.length };
}

module.exports = {
  listPersonalSessions,
  revokePersonalSessions,
  ADMIN_SESSION_CLASS,
  describeDevice,
  ensureAdminSessionInfrastructure,
  registerAdminSession,
  validateAndTouchAdminSession,
  revokeCurrentAdminSession,
  listOnlineMemberSessions,
  revokeMemberSelection,
  forceLogoutOnlineMember,
  freezeOnlineMember,
};
