"use strict";

/** 仅用于受信任的本地镜像。所有示例身份、数据库及容器均为本次随机生成，不暴露宿主端口。 */
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { setTimeout: pause } = require("node:timers/promises");
const id = "shumian-" + crypto.randomBytes(8).toString("hex");
const image = process.argv[2];
const mode = process.argv[3] || "default";
const network = id + "-net";
const db = id + "-sql";
const app = id + "-app";
const volume = id + "-files";
const origin = "https://admin.example.invalid";
/** @returns {string} 生成仅在本次隔离测试进程中使用的随机值，无外部写入。 */
function secret() { return crypto.randomBytes(32).toString("hex"); }
const password = secret();
const settings = {
  PUBLIC_ORIGIN: origin, CORS_ORIGINS: origin,
  DATABASE_URI: `postgres://test:${password}@db:5432/smoke`,
  PARSE_APP_ID: secret(), PARSE_MASTER_KEY: secret(), AUTH_JWT_SECRET: secret(),
  INITIAL_ADMIN_USERNAME: id, INITIAL_ADMIN_PASSWORD: secret(),
  CAMERA_ENCRYPTION_KEY: crypto.randomBytes(32).toString("base64"),
};

/**
 * 调用本地 Docker CLI，只在失败时报告步骤，不输出带有连接串或令牌的原始日志。
 * @param {string[]} args 必填，无 shell 扩展的 CLI 参数。
 * @param {object} [env] 本次使用的合成环境值，以 -e 名称传递，避免写入命令行。
 * @param {boolean} [check] 失败时是否终止。就绪轮询与回收时才允许非零状态。
 * @returns {string|null} 命令输出或可重试失败的 null。可能创建和停止测试容器。
 */
function docker(args, env = {}, check = true) {
  const result = spawnSync("docker", args, { encoding: "utf8", timeout: 120000, env: { ...process.env, ...env } });
  if (result.status === 0) return result.stdout.trim();
  if (!check) return null;
  throw new Error(`Docker ${args[0]} 失败，状态 ${result.status}`);
}

/**
 * 在应用容器内通过进程的实际 HTTP 端口执行认证及文件验证，保持生产 Secure、HttpOnly 和 CSRF。
 * @returns {Promise<void>} 写入隔离 PNG 并按字节核对下载内容，注销后重放应拒绝。断言失败退出非零。
 */
async function exercise() {
  const assert = require("node:assert/strict");
  const base = "http://127.0.0.1:3000";
  const headers = { Origin: process.env.PUBLIC_ORIGIN };
  assert.equal(process.env.NODE_ENV, "production");
  assert.equal(process.getuid(), 1000);
  assert.equal((await fetch(base + "/healthz")).status, 200);
  const ready = await fetch(base + "/api/readiness");
  assert.equal(ready.status, 200);
  assert.equal((await ready.json()).data.status, "ready");
  const login = await fetch(base + "/api/auth/login", {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ username: process.env.INITIAL_ADMIN_USERNAME, password: process.env.INITIAL_ADMIN_PASSWORD }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie") || "";
  assert(/HttpOnly/i.test(cookie) && /Secure/i.test(cookie));
  headers.Cookie = cookie.split(";")[0];
  assert.equal((await fetch(base + "/api/files", { method: "POST", headers })).status, 403);
  headers["X-CSRF-Token"] = (await login.json()).data.csrfToken;
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aP1cAAAAASUVORK5CYII=", "base64");
  const body = new FormData();
  body.set("file", new Blob([bytes], { type: "image/png" }), "sample.png");
  const uploaded = await fetch(base + "/api/files", { method: "POST", headers, body });
  assert.equal(uploaded.status, 201);
  const file = (await uploaded.json()).data.url;
  assert(file.startsWith("/api/files/"));
  const downloaded = await fetch(base + file, { headers });
  assert.equal(downloaded.status, 200);
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), bytes);
  const logout = await fetch(base + "/api/auth/logout", { method: "POST", headers });
  assert(logout.ok);
  assert.equal((await fetch(base + file, { headers })).status, 401);
}

/**
 * 使用镜像原始 CMD 和默认用户启动。仅创建临时内部网络及非 root PostgreSQL，无真实服务依赖。
 * @returns {Promise<void>} 任何关键步骤失败均终止。始终回收本次创建的容器、网络和可选卷。
 */
async function main() {
  assert(image && /^[a-z0-9][a-z0-9._/:-]+$/.test(image), "请指定已构建的本地镜像标签");
  assert(["default", "mounted", "volume"].includes(mode));
  const inspect = JSON.parse(docker(["image", "inspect", image, "--format", "{{json .Config}}"]));
  assert.deepEqual(inspect.Cmd, ["node", "app.js"]);
  assert.equal(inspect.User, "node");
  const mount = mode === "mounted" ? ["--tmpfs", "/app/resources:uid=1000,gid=1000,mode=0700", "--tmpfs", "/app/logs:uid=1000,gid=1000,mode=0700"]
    : mode === "volume" ? ["--mount", `type=volume,src=${volume},dst=/app/resources`] : [];
  const envArgs = Object.keys(settings).flatMap((key) => ["-e", key]);
  let networkCreated = false;
  let createdVolume = false;
  try {
    docker(["network", "create", "--internal", network]);
    networkCreated = true;
    if (mode === "volume") {
      docker(["volume", "create", volume]);
      createdVolume = true;
    }
    docker(["run", "--pull=never", "-d", "--name", db, "--network", network, "--network-alias", "db",
      "--user", "postgres", "--tmpfs", "/var/lib/postgresql/data:uid=70,gid=70,mode=0700",
      "-e", "POSTGRES_PASSWORD", "-e", "POSTGRES_USER=test", "-e", "POSTGRES_DB=smoke", "postgres:17-alpine"],
    { POSTGRES_PASSWORD: password });
    for (let i = 0; i < 45; i++) {
      if (docker(["exec", db, "pg_isready", "-h", "127.0.0.1", "-U", "test", "-d", "smoke"], {}, false)) break;
      await pause(600);
    }
    docker(["exec", db, "pg_isready", "-h", "127.0.0.1", "-U", "test", "-d", "smoke"]);
    const basic = ["run", "--pull=never", "--network", network, ...mount, ...envArgs];
    const meta = docker([...basic, "--rm", image, "sh", "-c",
      'id; node -v; for dir in /app /app/resources /app/logs; do if test -d "$dir"; then stat -c "%n %u:%g %a" "$dir"; else echo "$dir missing"; fi; done; command -v ffmpeg || echo "ffmpeg missing"'], settings);
    console.log(mode, meta);
    docker([...basic, "-d", "--name", app, image], settings);
    console.log("RUN Docker CMD node app.js");
    for (let index = 0; index < 45; index++) {
      if (docker(["inspect", app, "--format", "{{.State.Running}}"]) !== "true") {
        const failure = spawnSync("docker", ["logs", app], { encoding: "utf8" });
        const message = failure.stdout + failure.stderr;
        const safe = message.match(/EACCES[^\n]{0,80}\/app\/(?:resources|logs)[^\n']*|Cannot find module '[a-z0-9./-]+'|EAI_AGAIN db|ENOTFOUND db/);
        throw new Error(safe?.[0] || "应用启动失败");
      }
      if (docker(["exec", app, "node", "-e", 'fetch("http://127.0.0.1:3000/healthz").then(r=>process.exit(r.ok?0:1))'], {}, false) !== null) break;
      await pause(600);
    }
    for (const script of ["seed-initial-data", "migrate-collab", "migrate-camera", "migrate-workspace"]) {
      console.log("RUN", script);
      docker(["exec", app, "node", `scripts/${script}.js`]);
    }
    docker(["exec", app, "node", "-e", `(${exercise.toString()})().catch(()=>process.exit(1))`]);
    console.log("PASS 生产模式健康与就绪，Secure/HttpOnly 登录，CSRF，文件上传下载、退出及重放拒绝");
    if (process.argv.includes("--media")) {
      docker(["exec", app, "sh", "-ec",
        "mkdir -p resources/cameras resources/collab; test -w resources/cameras; test -w resources/collab; ffmpeg -v error -f lavfi -i color=size=160x90:rate=8 -t 1 -c:v libx264 -y resources/cameras/check.mp4; ffprobe -v error -show_streams resources/cameras/check.mp4 | grep -q codec_name=h264"]);
      console.log("PASS 容器内 node 用户可写协同及录像目录，FFmpeg/libx264 合成 MP4 并核对编码");
    }
    docker(["stop", "--time", "15", app]);
    assert.equal(docker(["inspect", app, "--format", "{{.State.ExitCode}}"]), "0");
    console.log("PASS SIGTERM 正常退出");
  } finally {
    for (const container of [app, db]) docker(["rm", "-f", "-v", container], {}, false);
    if (networkCreated) docker(["network", "rm", network]);
    if (createdVolume) docker(["volume", "rm", volume]);
  }
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
