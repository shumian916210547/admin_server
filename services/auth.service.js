const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const { config } = require("../config/env");
const { unauthorized } = require("../lib/http-error");

/**
 * 只解析本服务的认证 Cookie，避免其他 Cookie 的坏编码干扰登录；重复认证 Cookie 不可确定来源。
 * @param {string | undefined} header 当前请求的 Cookie 原始头。
 * @returns {string | null} 唯一且可解码的会话令牌，否则返回 null；不写入用户输入或日志。
 */
function sessionCookieToken(header) {
  if (typeof header !== "string") return null;
  let token = null;
  for (const entry of header.split(";")) {
    const separator = entry.indexOf("=");
    if (separator < 0 || entry.slice(0, separator).trim() !== config.auth.cookieName) continue;
    if (token !== null) return null;
    try {
      token = decodeURIComponent(entry.slice(separator + 1).trim());
    } catch {
      return null;
    }
    if (!token) return null;
  }
  return token;
}

/**
 * 读取本服务刚签发的 JWT 到期时间，用于会话提示；不返回 JWT 或会话 ID。
 * @param {string} token 刚由 signSessionToken 签发的可信令牌。
 * @returns {string} 与 JWT exp 秒值一致的 ISO 8601 时间。
 */
function sessionExpiryIso(token) {
  return new Date(jwt.decode(token).exp * 1000).toISOString();
}

/**
 * 为已通过验证的用户创建带 CSRF 令牌的持久化会话；Cookie 默认采用 30 天滑动有效期。
 * @param {string} userId Parse _User 的 objectId，必须来自服务端认证流程。
 * @returns {{token: string, csrfToken: string, sessionId: string, expiresAt: string}} HttpOnly Cookie 的 JWT、前端写操作所需 CSRF 令牌、仅供服务端审计关联的会话 ID 和 JWT 到期时间。
 */
function createSession(userId) {
  const csrfToken = crypto.randomBytes(32).toString("hex");
  const sessionId = crypto.randomUUID();
  const token = signSessionToken({ sub: userId, csrf: csrfToken, jti: sessionId });

  return { token, csrfToken, sessionId, expiresAt: sessionExpiryIso(token) };
}

/**
 * 使用既有会话声明签发新的 JWT，使有效操作可以把会话过期时间滑动到当前时间之后。
 * @param {{sub: string, csrf: string, jti: string}} session 已通过签名校验的会话声明。
 * @returns {string} 继承用户、CSRF 和稳定会话 ID 的新 JWT；不改变身份边界。
 * @throws {Error} JWT 密钥或会话声明不符合签发要求时抛出。
 */
function signSessionToken(session) {
  return jwt.sign(
    {
      sub: session.sub,
      csrf: session.csrf,
      jti: session.jti,
    },
    config.auth.jwtSecret,
    {
      algorithm: "HS256",
      expiresIn: config.auth.ttlSeconds,
      issuer: "shumian-admin-api",
      audience: "shumian-admin-web",
    }
  );
}

/**
 * 为已验证的会话重新生成 Cookie，保持 jti 稳定以便登录活动统计继续关联同一会话。
 * @param {import("express").Response} res Express 响应对象，用于写入 Set-Cookie。
 * @param {{sub: string, csrf: string, jti: string}} session 已通过 readSession 校验的会话声明。
 * @returns {string} 写入新的 HttpOnly Cookie 并返回准确到期时间；不返回 Token 给浏览器脚本。
 */
function renewSessionCookie(res, session) {
  const token = signSessionToken(session);
  setSessionCookie(res, token);
  return sessionExpiryIso(token);
}

/**
 * 验证认证 Cookie 中的唯一 JWT 及必要声明。
 * @param {import("express").Request} req 请求对象，仅使用 Cookie 作为凭据。
 * @returns {{sub: string, csrf: string, jti: string, exp: number}} 已验证的会话声明。
 * @throws {import("../lib/http-error").HttpError} 缺失、重复、编码异常、失效或声明不完整时为 401，不泄露凭据。
 */
function readSession(req) {
  const token = sessionCookieToken(req.headers.cookie);
  if (!token) throw unauthorized();

  try {
    const session = jwt.verify(token, config.auth.jwtSecret, {
      algorithms: ["HS256"],
      issuer: "shumian-admin-api",
      audience: "shumian-admin-web",
    });
    if (typeof session.sub !== "string" || !session.sub ||
        typeof session.jti !== "string" || !session.jti || session.jti.length > 128 ||
        typeof session.csrf !== "string" || !/^[a-f0-9]{64}$/.test(session.csrf) ||
        !Number.isSafeInteger(session.exp)) {
      throw unauthorized("Your session is invalid");
    }
    return session;
  } catch {
    throw unauthorized("Your session has expired or is invalid");
  }
}

function sessionCookieOptions() {
  return {
    httpOnly: true,
    secure: config.isProduction,
    sameSite: "strict",
    maxAge: config.auth.ttlSeconds * 1000,
    path: "/",
  };
}

function setSessionCookie(res, token) {
  res.cookie(config.auth.cookieName, token, sessionCookieOptions());
}

function clearSessionCookie(res) {
  res.clearCookie(config.auth.cookieName, {
    httpOnly: true,
    secure: config.isProduction,
    sameSite: "strict",
    path: "/",
  });
}

module.exports = {
  createSession,
  readSession,
  renewSessionCookie,
  setSessionCookie,
  clearSessionCookie,
};
