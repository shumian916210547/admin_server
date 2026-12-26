"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: sleep } = require("node:timers/promises");
const { once } = require("node:events");

/**
 * 只监听回环地址随机端口；不连接用户的数据库、已有运行服务或真实设备。
 * @param {import("node:http").Server} server 独立测试 HTTP 服务。
 * @returns {Promise<string>} 本次临时服务 HTTP 地址。
 */
async function startLocal(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
}

/**
 * 检查 HTTP 响应状态和 requestId 的一致性，以防错误处理泄露内容或丢失跟踪信息。
 * @param {Response} response fetch 响应。
 * @param {number} status 预期 HTTP 状态码。
 * @param {string} code 预期统一错误码。
 * @returns {Promise<object>} 已解析的 JSON 响应。
 */
async function assertError(response, status, code) {
  assert.equal(response.status, status);
  const json = await response.json();
  assert.equal(json.error.code, code);
  assert.equal(json.requestId, response.headers.get("x-request-id"));
  assert.match(response.headers.get("cache-control"), /no-store/);
  return json;
}

/**
 * 使用真实 BFF 和隔离的内部 Parse health 模拟器运行 HTTP、CORS、跟踪及探针回归。
 * @returns {Promise<void>} 所有断言通过后返回；失败退出非零，始终关闭临时服务并清理数据。
 */
async function main() {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "admin-http-test-"));
  const servers = [];
  try {
    let mode = "ok";
    let probes = 0;
    const internal = http.createServer((req, res) => {
      probes++;
      assert.equal(req.url, "/parse/health");
      assert.equal(req.headers.authorization, undefined);
      assert.equal(req.headers["x-parse-master-key"], undefined);
      if (mode === "timeout") return;
      if (mode === "redirect") {
        res.writeHead(302, { Location: "/do-not-follow" });
        return res.end();
      }
      res.setHeader("Content-Type", "application/json");
      if (mode === "unavailable") res.statusCode = 503;
      res.end(mode === "oversize" ? "x".repeat(2048) : JSON.stringify({ status: mode, internalInfo: "not-for-browser" }));
    });
    servers.push(internal);
    const internalUrl = await startLocal(internal);
    const origin = "http://localhost:4200";
    const collabOrigin = "http://localhost:4300";

    await fs.writeFile(path.join(temporary, "empty.env"), "");
    Object.assign(process.env, {
      ENV_FILE: path.join(temporary, "empty.env"), DOTENV_CONFIG_QUIET: "true", NODE_ENV: "development",
      DATABASE_URI: "postgres://isolated@127.0.0.1:1/no_db",
      COLLAB_DATABASE_URI: "", PARSE_APP_ID: crypto.randomUUID(),
      PARSE_MASTER_KEY: crypto.randomBytes(32).toString("hex"), AUTH_JWT_SECRET: crypto.randomBytes(32).toString("hex"),
      PARSE_INTERNAL_URL: internalUrl + "/parse/", PUBLIC_ORIGIN: origin, CORS_ORIGINS: origin,
      COLLAB_ALLOWED_ORIGINS: collabOrigin, OFFICE_DOCUMENT_SERVER_URL: "", OFFICE_INTERNAL_URL: "",
      CAMERA_ENCRYPTION_KEY: "", UPLOAD_STORAGE_DIR: path.join(temporary, "uploads"),
      COLLAB_STORAGE_DIR: path.join(temporary, "collab"), CAMERA_STORAGE_DIR: path.join(temporary, "camera"),
    });

    const logger = require("../lib/logger");
    const errors = [];
    const requests = [];
    logger.error = (event, fields) => errors.push({ event, ...fields });
    logger.info = (event, fields) => requests.push({ event, ...fields });
    const app = require("../app-factory").createPublicApp();
    const server = http.createServer(app);
    servers.push(server);
    const url = await startLocal(server);

    // 保留合法代理 ID；长、重复或含不可信分隔符的 ID 改为 UUID，错误和响应头保持一致。
    const health = await fetch(url + "/api/health", { headers: { "x-request-id": "proxy:trace-123" } });
    assert.equal(health.status, 200);
    assert.equal(health.headers.get("x-request-id"), "proxy:trace-123");
    assert.equal((await health.json()).requestId, "proxy:trace-123");
    assert.match(health.headers.get("cache-control"), /no-store/);
    assert.match(health.headers.get("vary"), /Origin/i);
    for (const value of ["a".repeat(129), "invalid id", "first, second"]) {
      const response = await fetch(url + "/healthz", { headers: { "x-request-id": value } });
      assert.match(response.headers.get("x-request-id"), /^[0-9a-f-]{36}$/i);
      assert.equal((await response.json()).requestId, response.headers.get("x-request-id"));
    }

    // CORS 显式来源、跨源可读 requestId、Vary 和协同独立白名单保持正确。
    const cors = await fetch(url + "/api/health", { headers: { Origin: origin } });
    assert.equal(cors.headers.get("access-control-allow-origin"), origin);
    assert.match(cors.headers.get("access-control-expose-headers"), /x-request-id/i);
    assert.match(cors.headers.get("vary"), /origin/i);
    const preflight = await fetch(url + "/api/collab/documents", {
      method: "OPTIONS", headers: { Origin: collabOrigin, "Access-Control-Request-Method": "POST" },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), collabOrigin);
    await assertError(await fetch(url + "/api/health", { headers: { Origin: "https://untrusted.invalid" } }), 403, "FORBIDDEN");
    await assertError(await fetch(url + "/api/auth/session"), 401, "UNAUTHORIZED");

    const secret = "body-redaction-sentinel";
    const malformed = await fetch(url + "/api/auth/login", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: `{"password":"${secret}" invalid}`,
    });
    const malformedJson = await assertError(malformed, 400, "BAD_REQUEST");
    assert.equal(malformedJson.error.message, "Malformed request body");
    assert.ok(!JSON.stringify(errors).includes(secret));
    const tooLarge = await fetch(url + "/api/auth/login", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ input: "x".repeat(1024 * 1024) }),
    });
    await assertError(tooLarge, 413, "PAYLOAD_TOO_LARGE");
    await assertError(await fetch(url + "/api/auth/login", {
      method: "POST", headers: { "Content-Type": "application/json; charset=unsupported" }, body: "{}",
    }), 415, "UNSUPPORTED_MEDIA_TYPE");

    // 验证正常 health 与独立 readiness 的语义；并发访问只有一次后台 probe。
    const results = await Promise.all(Array.from({ length: 5 }, () => fetch(url + "/api/readiness")));
    for (const response of results) {
      assert.equal(response.status, 200);
      const json = await response.json();
      assert.deepEqual(json.data, { status: "ready" });
      assert.equal(json.requestId, response.headers.get("x-request-id"));
      assert.match(response.headers.get("cache-control"), /no-store/);
    }
    assert.equal(probes, 1);
    assert.equal((await fetch(url + "/api/readiness")).status, 200);
    assert.equal(probes, 1);
    for (const failure of ["unavailable", "invalid-status", "oversize", "redirect", "timeout"]) {
      mode = failure;
      await sleep(1100);
      const started = performance.now();
      const response = await fetch(url + "/api/readiness");
      assert.equal(response.status, 503);
      assert.equal(response.headers.get("retry-after"), "1");
      assert.deepEqual((await response.json()).data, { status: "unavailable" });
      assert.ok(performance.now() - started < 4000, "probe must be bounded");
      assert.equal((await fetch(url + "/healthz")).status, 200);
    }
    mode = "ok";
    await sleep(1100);
    assert.equal((await fetch(url + "/api/readiness")).status, 200);

    // 使用相同 middleware 与真实 multer 的隔离路由，验证文件超限与已发送 header 后的异常。
    const express = require("express");
    const multer = require("multer");
    const { requestContext } = require("../middleware/request-context");
    const { originGuard } = require("../middleware/origin");
    const { handleHttpError } = require("../middleware/error-handler");
    const mini = express();
    mini.use(requestContext);
    mini.use((req, res, next) => { res.vary("Accept-Encoding"); next(); });
    mini.use(originGuard);
    mini.post("/upload", multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 } }).single("file"), (req, res) => res.sendStatus(200));
    mini.get("/stream", (req, res, next) => { res.write("partial"); next(new Error("stream failed")); });
    mini.get("/abort", (req, res) => { res.write("start"); });
    mini.use(handleHttpError);
    let delegated = false;
    mini.use((error, req, res, next) => { delegated = true; res.end(); });
    const miniServer = http.createServer(mini);
    servers.push(miniServer);
    const miniUrl = await startLocal(miniServer);
    const form = new FormData();
    form.append("file", new Blob(["too-large"]), "test.txt");
    const upload = await fetch(miniUrl + "/upload", { method: "POST", body: form, headers: { Origin: origin } });
    assert.match(upload.headers.get("vary"), /Accept-Encoding/i);
    assert.match(upload.headers.get("vary"), /Origin/i);
    await assertError(upload, 413, "UPLOAD_ERROR");
    const stream = await fetch(miniUrl + "/stream");
    assert.equal(await stream.text(), "partial");
    assert.equal(delegated, true);

    await new Promise((resolve, reject) => {
      const request = http.get(miniUrl + "/abort", { headers: { "X-Request-Id": "abort-regression" } }, (response) => {
        response.once("data", () => { response.destroy(); resolve(); });
      });
      request.once("error", reject);
    });
    await sleep(100);
    assert.equal(requests.filter((entry) => entry.requestId === "abort-regression" && entry.aborted).length, 1);
    assert.equal(requests.filter((entry) => entry.requestId === "abort-regression").length, 1);
    assert.equal(requests.filter((entry) => entry.requestId === "proxy:trace-123").length, 1);
    console.log("PASS HTTP regression: request IDs, no-store, CORS, body/upload error mapping, redaction, sent headers, aborted requests, readiness success/failure/recovery/timeout/concurrency");
  } finally {
    for (const server of servers.reverse()) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    await fs.rm(temporary, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
