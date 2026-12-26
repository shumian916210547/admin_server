"use strict";

const crypto = require("crypto");
const logger = require("../lib/logger");

/** 允许常见的 UUID、跟踪 ID 和代理 ID，限制长度并排除空格、逗号与不可信格式。 */
const requestIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

/**
 * 统一请求跟踪、缓存保护和访问日志；无效外部请求 ID 会重新生成。
 * @param {import("express").Request} req 当前 HTTP 请求。
 * @param {import("express").Response} res 当前 HTTP 响应。
 * @param {import("express").NextFunction} next Express 后续中间件。
 * @returns {void} 写入跟踪 ID 及默认 no-store，正常或异常断开均只记录一次；无业务数据副作用。
 */
function requestContext(req, res, next) {
  const suppliedId = req.get("x-request-id");
  req.requestId = typeof suppliedId === "string" && requestIdPattern.test(suppliedId)
    ? suppliedId : crypto.randomUUID();
  const startedAt = process.hrtime.bigint();
  res.setHeader("x-request-id", req.requestId);
  // 所有公共 BFF 端点默认为动态响应；敏感租户数据不能交由浏览器或共享代理缓存。
  res.setHeader("Cache-Control", "no-store");
  let recorded = false;

  /**
   * 记录完成或被客户端中途断开的请求，避免 finish 与 close 双重计数。
   * @param {boolean} aborted 是否未正常完成响应。
   * @returns {void} 仅写结构化访问日志；未发送状态码以 null 表示。
   */
  function recordRequest(aborted) {
    if (recorded) return;
    recorded = true;
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    logger.info("http.request", {
      requestId: req.requestId,
      method: req.method,
      path: req.originalUrl.split("?", 1)[0],
      status: aborted && !res.headersSent ? null : res.statusCode,
      durationMs: Math.round(durationMs * 100) / 100,
      ip: req.ip,
      ...(aborted ? { aborted: true } : {}),
    });
  }

  res.once("finish", () => recordRequest(false));
  res.once("close", () => recordRequest(!res.writableFinished));
  next();
}

module.exports = { requestContext };
