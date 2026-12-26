"use strict";

const { config } = require("../config/env");

/** 单次内部探测最多 2 秒，连续及并发探测复用 1 秒短缓存，不响应任意外部地址。 */
const probeTimeoutMs = 2000;
const cacheTimeMs = 1000;
const maxResponseBytes = 1024;
let cachedResult;
let pending;

/**
 * 通过独立的内部 Parse health 端点验证运行状态，不发业务数据、认证信息或数据库内容。
 * @returns {Promise<boolean>} HTTP 200 且状态为 ok 时为 true；超时、重定向、非正常响应返回 false。
 */
async function probeParse() {
  try {
    const url = new URL(config.parse.serverUrl);
    url.pathname = url.pathname.replace(/\/+$/, "") + "/health";
    url.search = "";
    url.hash = "";
    const response = await fetch(url, {
      signal: AbortSignal.timeout(probeTimeoutMs),
      redirect: "error",
    });
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      return false;
    }

    let size = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > maxResponseBytes) return false;
      chunks.push(Buffer.from(chunk));
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"))?.status === "ok";
  } catch {
    // 探针只返回状态，不记录可能包含内部地址或其他诊断详情的错误。
    return false;
  }
}

/**
 * 复用进行中的探测和短时结果，降低健康检查并发对内部 Parse 的压力。
 * @returns {Promise<boolean>} 当前内部 Parse 可用性；仅写进程内短缓存，不改变业务数据。
 */
async function getReadiness() {
  if (cachedResult && performance.now() - cachedResult.checkedAt < cacheTimeMs) {
    return cachedResult.ready;
  }
  if (!pending) {
    pending = probeParse().then((ready) => {
      cachedResult = { ready, checkedAt: performance.now() };
      return ready;
    }).finally(() => {
      pending = undefined;
    });
  }
  return pending;
}

module.exports = { getReadiness };
