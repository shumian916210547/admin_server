"use strict";

const multer = require("multer");
const { config } = require("../config/env");
const { HttpError } = require("../lib/http-error");
const logger = require("../lib/logger");

/** 仅映射已知的 Express/body-parser 输入错误，绝不使用客户端正文中的错误消息。 */
const bodyErrors = new Map([
  ["entity.parse.failed", { status: 400, code: "BAD_REQUEST", message: "Malformed request body" }],
  ["request.size.invalid", { status: 400, code: "BAD_REQUEST", message: "Invalid request body size" }],
  ["request.aborted", { status: 400, code: "BAD_REQUEST", message: "Request body was interrupted" }],
  ["entity.too.large", { status: 413, code: "PAYLOAD_TOO_LARGE", message: "Request body exceeds the allowed size" }],
  ["parameters.too.many", { status: 413, code: "PAYLOAD_TOO_LARGE", message: "Too many form parameters" }],
  ["encoding.unsupported", { status: 415, code: "UNSUPPORTED_MEDIA_TYPE", message: "Unsupported request content encoding" }],
  ["charset.unsupported", { status: 415, code: "UNSUPPORTED_MEDIA_TYPE", message: "Unsupported request character set" }],
]);

/**
 * 将预期的请求、上传及 HTTP 错误转换为统一响应；未知错误不向浏览器泄露内部消息。
 * @param {Error} error Express 捕获的错误。
 * @param {import("express").Request} req 带 requestId 的请求。
 * @param {import("express").Response} res 当前 HTTP 响应。
 * @param {import("express").NextFunction} next 已发送响应头时交给 Express 关闭连接。
 * @returns {void} 写入或结束错误响应；不改变认证、授权或业务数据。
 */
function handleHttpError(error, req, res, next) {
  if (res.headersSent) return next(error);

  const bodyError = bodyErrors.get(error.type);
  const uploadError = error instanceof multer.MulterError;
  const uploadSizeError = uploadError && [
    "LIMIT_FILE_SIZE", "LIMIT_FIELD_VALUE", "LIMIT_FIELD_COUNT", "LIMIT_PART_COUNT",
  ].includes(error.code);
  const httpError = error instanceof HttpError;
  const status = httpError ? error.status : bodyError ? bodyError.status : uploadError
    ? (uploadSizeError ? 413 : 400) : 500;
  const code = httpError ? error.code : bodyError ? bodyError.code : uploadError ? "UPLOAD_ERROR" : "INTERNAL_ERROR";
  const message = httpError || uploadError ? error.message : bodyError ? bodyError.message : "An unexpected error occurred";

  // JSON 解析异常可能在 message/stack 内带有登录密码、令牌或其他提交内容。
  logger.error("http.error", {
    requestId: req.requestId,
    method: req.method,
    path: req.originalUrl?.split("?", 1)[0],
    status,
    code,
    error: bodyError ? message : error.message,
    stack: config.isProduction || bodyError ? undefined : error.stack,
  });
  if (res.destroyed) return;
  res.status(status).json({ error: { code, message }, requestId: req.requestId });
}

module.exports = { handleHttpError };
