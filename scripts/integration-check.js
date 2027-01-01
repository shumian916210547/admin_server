"use strict";

// 创建独立 PostgreSQL 集群并运行真实 HTTP/浏览器回归；从不复用现有 .env、数据目录或管理员。
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const root = path.resolve(__dirname, "..");
const servers = [];
let temporary;
let clusterStarted = false;
let parseServer;
let browser;

/** @param {string} name 必填，PostgreSQL 工具名称。 @returns {string} 环境指定目录或 PATH 中的可执行文件。 */
function pgTool(name) { return path.join(process.env.ADMIN_TEST_PG_BIN || "", name + (process.platform === "win32" ? ".exe" : "")); }

/**
 * 执行隔离进程；不输出子进程可能携带的连接配置或初始化账号。
 * @param {string} command 必填，可执行文件。
 * @param {string[]} args 必填，独立参数数组，不经 shell 拼接。
 * @param {string} label 必填，安全的步骤名称。
 * @returns {Promise<string>} 标准输出；启动或退出失败时仅抛出步骤名和退出码。
 */
function run(command, args, label) {
  return new Promise((resolve, reject) => {
    console.log(`RUN ${label}`);
    // pg_ctl 在 Windows 上可能让 PostgreSQL 继承管道句柄；忽略 stdio 避免等待后台服务退出才收到 close。
    const capture = command === process.execPath;
    const child = spawn(command, args, { cwd: root, env: process.env, windowsHide: true, stdio: capture ? ["ignore", "pipe", "pipe"] : "ignore" });
    let output = "";
    child.stdout?.on("data", (chunk) => { output += chunk; });
    child.stderr?.on("data", (chunk) => { output += chunk; });
    child.once("error", () => reject(new Error(`${label} 无法启动，请检查工具路径。`)));
    child.once("close", (code) => {
      if (code === 0) return resolve(output);
      for (const key of ["DATABASE_URI", "PARSE_APP_ID", "PARSE_MASTER_KEY", "AUTH_JWT_SECRET", "INITIAL_ADMIN_USERNAME", "INITIAL_ADMIN_PASSWORD"]) {
        if (process.env[key]) output = output.split(process.env[key]).join("[已脱敏]");
      }
      reject(new Error(`${label} 失败，退出码 ${code}。\n${output.slice(-4000)}`));
    });
  });
}

/** @returns {Promise<number>} 操作系统分配的空闲回环端口；无长期监听副作用。 */
async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** @param {http.Server} server 必填，测试 HTTP 服务。 @param {number} port 必填，空闲端口。 @returns {Promise<void>} 仅监听回环并登记清理。 */
async function listen(server, port) {
  if (!servers.includes(server)) servers.push(server);
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, "127.0.0.1", resolve); });
}

/**
 * 发起真实 BFF 请求，不伪造认证上下文；会话 Cookie 和 CSRF 仅在内存中保存。
 * @param {object} client 必填，包含 cookie/csrf 的测试客户端，允许空对象。
 * @param {string} target 必填，/api 开头的路径。
 * @param {{method?: string, body?: object, form?: FormData, csrf?: boolean, origin?: string}} [options] 可选，HTTP 参数。
 * @returns {Promise<{status: number, data: any, code?: string, errorMessage?: string, response: Response}>} 响应及业务数据；网络错误继续抛出。
 */
async function api(client, target, options = {}) {
  const method = options.method || "GET";
  const headers = { Origin: options.origin || process.env.PUBLIC_ORIGIN };
  if (client.cookie) headers.Cookie = client.cookie;
  if (client.csrf && options.csrf !== false) headers["X-CSRF-Token"] = client.csrf;
  if (options.body) headers["Content-Type"] = "application/json";
  const response = await fetch(`http://127.0.0.1:${process.env.PORT}${target}`, {
    method, headers, body: options.form || (options.body ? JSON.stringify(options.body) : undefined),
  });
  const cookie = response.headers.getSetCookie?.().filter((value) => value.startsWith(`${process.env.AUTH_COOKIE_NAME}=`)).at(-1);
  if (cookie) client.cookie = cookie.split(";", 1)[0];
  const json = response.headers.get("content-type")?.includes("application/json") ? await response.json() : null;
  return { errorMessage: json?.error?.message, status: response.status, data: json?.data, code: json?.error?.code, response };
}

/** @param {string} username 必填，随机测试账号。 @param {string} password 必填，随机测试密码。 @returns {Promise<object>} 真实登录的内存会话；不输出凭据。 */
async function login(username, password) {
  const client = {};
  const result = await api(client, "/api/auth/login", { method: "POST", body: { username, password } });
  assert.equal(result.status, 200, "隔离账号应能登录");
  client.csrf = result.data.csrfToken;
  client.sessionExpiresAt = result.data.sessionExpiresAt;
  assert(Number.isFinite(Date.parse(client.sessionExpiresAt)) && Date.parse(client.sessionExpiresAt) > Date.now(), "登录返回有效会话到期时间");
  assert.match(result.response.headers.get("set-cookie"), /HttpOnly/i);
  return client;
}

/**
 * 等待 Parse 已发起的异步连接池关闭完成，再回收本次测试创建的临时数据库。
 * @param {string} directory 必填，本进程创建并启动的临时 pgdata 绝对路径。
 * @returns {Promise<Error|undefined>} 正常排空后停止服务，返回 undefined。超时仅对本次集群执行快速清理，仍把超时报告为失败。
 */
async function stopCluster(directory) {
  try {
    await run(pgTool("pg_ctl"), ["-D", directory, "-m", "smart", "-w", "-t", "20", "stop"], "排空连接并停止临时数据库");
  } catch (error) {
    await run(pgTool("pg_ctl"), ["-D", directory, "-m", "fast", "-w", "-t", "20", "stop"], "清理排空超时的临时数据库");
    return error;
  }
}

/**
 * 用本轮临时库的行锁控制授权读取和写入的顺序，验证导入不会沿用已经过期的 ACL。
 * @param {object} admin 本轮隔离企业管理员会话，含 Cookie 和 CSRF，不写日志。
 * @returns {Promise<void>} 仅为本轮合成文档推进权限版本，断言失败也释放锁和连接。
 */
async function verifyImportLock(admin) {
  const created = await api(admin, "/api/collab/documents", { method: "POST", body: { name: "授权变更回归", accessMode: "members" } });
  assert.equal(created.status, 201);
  const target = `/api/collab/documents/${created.data.id}`;
  const client = new (require("pg").Client)({ connectionString: process.env.DATABASE_URI });
  await client.connect();
  let pending;
  try {
    await client.query("BEGIN");
    await client.query("UPDATE collab.documents SET access_version = access_version + 1 WHERE id = $1", [created.data.id]);
    const form = new FormData();
    form.append("file", new Blob(["列名\n测试"], { type: "text/csv" }), "access.csv");
    pending = api(admin, `${target}/import`, { method: "POST", form });
    let waiting = false;
    for (let i = 0; i < 100 && !waiting; i++) {
      const lock = await client.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND pg_backend_pid() = ANY(pg_blocking_pids(pid))");
      waiting = lock.rowCount > 0;
      if (!waiting) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(waiting, "文件导入必须到达行锁");
    await client.query("COMMIT");
    const rejected = await pending;
    assert.equal(rejected.status, 409);
    assert.equal(rejected.code, "COLLAB_ACCESS_VERSION_CONFLICT");
    const after = await api(admin, target);
    assert.equal(after.data.currentVersionId, created.data.currentVersionId);
    assert.equal(after.data.currentRevision, created.data.currentRevision);
    assert.equal(after.data.accessVersion, created.data.accessVersion + 1);
    console.log("PASS 真实行锁下拒绝授权过期的协同导入，无版本写入");
  } finally {
    await client.end();
    await pending;
  }
}

/**
 * 验证本人设备边界和真实个人中心操作。只在本轮隔离租户中注册账号。
 * @param {import("playwright").Page} page 必填，已在浏览器登录的测试管理员。
 * @param {object} foreign 必填，另一企业测试用户的会话。
 * @param {object} tenant 必填，另一企业的临时 Company，用于创建同租户普通成员。
 * @returns {Promise<void>} 校验成功后保留浏览器登录，其他临时数据随本轮集群销毁，失败抛出断言。
 */
async function verifyPersonalSessions(page, foreign, tenant) {
  const endpoint = "/api/account/sessions";
  const memberName = `member-${crypto.randomUUID()}`;
  const memberPassword = crypto.randomBytes(24).toString("hex");
  const account = await new (require("parse/node").User)().signUp({
    username: memberName, password: memberPassword, company: tenant,
  }, { useMasterKey: true });
  const member = await login(memberName, memberPassword);
  const second = await login(memberName, memberPassword);
  const third = await login(memberName, memberPassword);
  const own = await api(member, `${endpoint}?companyId=ignored&userId=ignored`);
  assert.equal(own.status, 200);
  assert.equal(own.data.sessions.length, 3);
  const [current, a, b] = own.data.sessions;
  assert.ok(current.current && !a.current && !b.current);
  assert.deepEqual(Object.keys(current).sort(), ["current", "deviceInfo", "expiresAt", "lastSeenAt", "objectId", "onlineAt"]);
  assert.equal((await api(member, "/api/online-members")).status, 403);
  assert.equal((await api({}, endpoint)).status, 401);
  const strangerId = (await api(foreign, endpoint)).data.sessions[0].objectId;
  const otherTenant = await login(process.env.INITIAL_ADMIN_USERNAME, process.env.INITIAL_ADMIN_PASSWORD);
  const foreignId = (await api(otherTenant, endpoint)).data.sessions[0].objectId;
  /** @param {string[]} objectIds 目标记录。 @param {boolean} [csrf] 仅负例关闭令牌。 @returns {Promise<object>} 普通成员的 HTTP 撤销响应，模拟真实客户端。 */
  const revoke = (objectIds, csrf = true) => api(member, `${endpoint}/revoke`, { method: "POST", csrf, body: { objectIds } });
  assert.equal((await revoke([a.objectId], false)).status, 403);
  for (const ids of [[], [a.objectId, a.objectId], [null], Array.from({ length: 51 }, (_, i) => String(i))]) {
    assert.equal((await revoke(ids)).status, 400);
  }
  for (const id of [strangerId, foreignId, current.objectId]) {
    assert.equal((await revoke([a.objectId, id])).status, 404);
  }
  assert.equal((await api(member, endpoint)).data.sessions.length, 3);
  const result = await revoke([a.objectId, b.objectId]);
  assert.equal(result.status, 200, "会话撤销应成功 " + result.code);
  assert.equal(result.data.revokedCount, 2);
  assert.equal((await revoke([a.objectId])).status, 404);
  for (const device of [second, third]) assert.equal((await api(device, "/api/auth/session")).status, 401);
  assert.equal((await api(foreign, endpoint)).status, 200);
  assert.equal((await api(member, endpoint)).data.sessions.length, 1);
  const originalTenant = (await api(otherTenant, "/api/auth/session")).data.company.objectId;
  assert.ok(originalTenant);
  const newCompany = await new (require("parse/node").Query)("Company").get(originalTenant, { useMasterKey: true });
  await account.save({ company: newCompany }, { useMasterKey: true });
  assert.equal((await api(member, "/api/auth/session")).status, 401);
  console.log("PASS 普通成员自助设备隔离、会话脱敏、CSRF、混合越权整批拒绝、批量撤销与换租户失效");

  await page.goto(`${process.env.PUBLIC_ORIGIN}/personalCenter`);
  await page.getByRole("tab", { name: "登录设备" }).click();
  const panel = page.getByRole("region", { name: "我的登录设备" });
  await panel.getByText("当前登录", { exact: true }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2));
  const single = panel.getByRole("button", { name: "退出此登录", exact: true });
  await single.click();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  assert.equal((await api(otherTenant, endpoint)).status, 200);
  if (await panel.getByLabel("其他登录范围").count()) {
    // 上一次真实请求已推进其他设备的最近活动，重新确认前必须拒绝旧选择。
    const changed = page.waitForResponse((res) => res.url().endsWith("/sessions/revoke"));
    await single.click();
    await page.getByRole("button", { name: "确认退出", exact: true }).click();
    assert.equal((await changed).status(), 409);
    await panel.getByText("当前登录", { exact: true }).waitFor();
    console.log("PASS 真实其他会话在确认前重新活动，旧单项退出返回 409，刷新后可再次确认");
  }
  await single.click();
  await page.getByRole("button", { name: "确认退出", exact: true }).click();
  await panel.getByText("没有其他有效登录").waitFor();
  assert.equal((await api(otherTenant, endpoint)).status, 401);
  const extra = await login(process.env.INITIAL_ADMIN_USERNAME, process.env.INITIAL_ADMIN_PASSWORD);
  const another = await login(process.env.INITIAL_ADMIN_USERNAME, process.env.INITIAL_ADMIN_PASSWORD);
  await panel.getByRole("button", { name: "刷新设备" }).click();
  await panel.getByRole("button", { name: "退出列表中的其他登录（2）" }).click();
  await page.getByRole("button", { name: "确认退出", exact: true }).click();
  await panel.getByText("没有其他有效登录").waitFor();
  assert.equal((await api(extra, endpoint)).status, 401);
  assert.equal((await api(another, endpoint)).status, 401);
  assert.equal((await page.request.get(`${process.env.PUBLIC_ORIGIN}/api/auth/session`)).status(), 200);
  if (process.env.ADMIN_TEST_DEVICE_AUDIT === "1") await require("./session-browser")({ page, panel, foreign, api });
  console.log("PASS 390px 个人中心真实取消、单条退出、刷新和批量退出，当前会话保持有效");
}

/**
 * 在隔离企业建立两级组织、同名异租户和多组织成员，检查复核计数及页面。
 * @param {object} admin 必填，临时企业管理员登录。
 * @param {object} foreign 必填，另一企业管理员登录。
 * @param {import("playwright").Page} page 真实登录的同源浏览器。
 * @returns {Promise<void>} 用真实测试数据验证隔离、去重、权限、分页与交互，失败中止，集群最终销毁。
 */
async function verifyMemberReview(admin, foreign, page) {
  const endpoint = "/api/organization/member-review";
  const Parse = require("parse/node");
  const master = { useMasterKey: true };
  /** @param {string} name 组织名。 @param {string} [parentId] 上级记录。 @returns {Promise<object>} 创建测试节点并返回 DTO，失败抛错。 */
  async function createNode(name, parentId) {
    const response = await api(admin, "/api/organization/nodes", {
      method: "POST", body: { name, parentId, type: parentId ? "department" : "headquarters" },
    });
    assert.equal(response.status, 201);
    return response.data;
  }
  const rootNode = await createNode("复核总部");
  const childNode = await createNode("复核分部", rootNode.objectId);
  const rootOrg = await new Parse.Query("Organization").get(rootNode.objectId, master);
  const subOrg = await new Parse.Query("Organization").get(childNode.objectId, master);
  const company = await new Parse.Query("Company").get((await api(admin, "/api/auth/session")).data.company.objectId, master);
  const role = await new Parse.Object("Role").save({ name: "复核岗位", company }, master);
  const password = crypto.randomBytes(24).toString("hex");
  const prefix = `review-${crypto.randomUUID()}`;
  for (let index = 0; index < 3; index++) {
    await new Parse.User().signUp({
      company, username: `${prefix}-${index}`, password, name: ["复核甲", "复核乙", "复核丙"][index],
      organization: index === 0 ? rootOrg : subOrg, organizationIds: index === 0 ? [rootOrg, subOrg] : [subOrg],
      organizationScopes: [index === 0 ? rootOrg : subOrg],
      organizationAdmin: index === 1, isDelete: index === 2, ...(index === 0 ? { role } : {}),
    }, master);
  }
  const member = await login(`${prefix}-0`, password);
  assert.equal((await api(member, endpoint)).status, 403);
  const base = `?organizationId=${rootNode.objectId}`;
  assert.equal((await api(foreign, endpoint + base)).status, 404);
  assert.equal((await api(foreign, `${endpoint}?keyword=${prefix}`)).data.count, 0);
  for (const option of ["category=unknown", "searchBy=email", "category=all&category=disabled", "pageSize=101"]) {
    assert.equal((await api(admin, `${endpoint}?${option}`)).status, 400);
  }
  const direct = await api(admin, endpoint + base);
  assert.equal(direct.data.count, 1);
  const scope = `${base}&includeDescendants=true`;
  const all = await api(admin, endpoint + scope);
  assert.deepEqual(all.data.summary, { all: 3, disabled: 1, delegates: 1, missingRole: 2 });
  assert.deepEqual(Object.keys(all.data.members[0]).sort(), ["delegate", "disabled", "hasRole", "name", "objectId", "username"]);
  const ids = new Set();
  for (const number of [1, 2]) {
    const result = await api(admin, `${endpoint}${scope}&category=missingRole&pageSize=1&page=${number}`);
    assert.equal(result.data.count, 2);
    ids.add(result.data.members[0].objectId);
  }
  assert.equal(ids.size, 2);
  const list = await api(admin, `/api/organization/members${scope}`);
  assert.equal(list.data.count, 3);
  const assigned = list.data.members.find((item) => item.username === `${prefix}-0`);
  assert.equal(assigned.roleId, role.id);
  assert.deepEqual(assigned.organizationIds.sort(), [rootOrg.id, subOrg.id].sort());
  console.log("PASS 组织复核权限、跨租户、直属和下级、多组织去重、最小字段及稳定分页");

  await page.goto(`${process.env.PUBLIC_ORIGIN}/system/member`);
  await page.getByText("复核总部", { exact: true }).first().click();
  await page.getByRole("button", { name: "成员复核", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "成员复核" });
  await dialog.getByRole("button", { name: /全部\s*3/ }).waitFor();
  await dialog.getByRole("button", { name: /已停用\s*1/ }).click();
  await dialog.getByText("复核丙", { exact: true }).waitFor();
  assert.equal(await dialog.locator(".member-review__list li").count(), 1);
  await dialog.locator(".el-select__wrapper").click();
  await page.locator(".el-select-dropdown:visible").getByRole("option", { name: "姓名", exact: true }).click();
  await dialog.getByPlaceholder("输入复核关键词").fill("复核乙");
  await dialog.getByRole("button", { name: "检索", exact: true }).click();
  await dialog.getByRole("button", { name: /全部\s*1/ }).waitFor();
  await dialog.getByText("复核乙", { exact: true }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await dialog.getByRole("button", { name: "重置", exact: true }).click();
  await dialog.getByRole("button", { name: /全部\s*3/ }).waitFor();
  assert.ok(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth + 2));
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 1440, height: 1000 });
  console.log("PASS 真实成员页面选择组织、分类下钻、姓名检索和窄屏重置");
  await require("./member-directory-browser")({ admin, foreign, member, page, api, prefix, rootOrg, subOrg, role });
  await require("./member-edit-browser")({ admin, foreign, member, page, api, id: assigned.objectId });
}

/**
 * 写入隔离企业的可筛选动态页，验证真实 BFF、Schema、权限过滤、排序和跨页 CSV。
 * @param {object} admin 必填，隔离企业管理员。
 * @param {object} other 必填，其他企业管理员。
 * @param {import("playwright").Page} page 登录同企业的真实页面。
 * @returns {Promise<void>} 失败抛错，所有种子、文件及服务随临时集群清理。
 */
async function verifyDynamicQuery(admin, other, page) {
  const Parse = require("parse/node");
  const master = { useMasterKey: true };
  const className = "PublishRegression";
  const company = await new Parse.Query("Company").get((await api(admin, "/api/auth/session")).data.company.objectId, master);
  const route = await new Parse.Object("Route").save({
    company, targetClass: className, pageComponent: "/Wrapper", name: "交易记录", path: "rows", menu: true, rank: 1,
  }, master);
  await new Parse.Object("Module").save({ company, name: "业务查询", path: "business", menu: true, routes: [route], rank: 20 }, master);
  await new Parse.Object("Schema").save({
    company, name: className, nickName: "交易记录", fields: {
      name: { type: "String", chineseName: "名称", isFilter: true, isTable: true, editComponent: "ElInput" },
      amount: { type: "Number", chineseName: "金额", isFilter: true, isTable: true, editComponent: "ElInputNumber" },
    },
  }, master);
  const values = [-2.5, -1.25, ...Array.from({ length: 12 }, (_, index) => index)];
  for (const amount of values) {
    const name = amount === 11 ? "订单甲" : amount === 10 ? "订单甲明细" : `记录${amount}元`;
    const inserted = await api(admin, `/api/data/${className}`, { method: "POST", body: { attributes: { amount, name } } });
    assert.equal(inserted.status, 201);
  }
  const lower = { field: "amount", operator: "greaterThanOrEqualTo", value: -1.25 };
  const upper = { field: "amount", operator: "lessThanOrEqualTo", value: 0 };
  const query = { className, filters: [upper, lower], sort: { field: "amount", direction: "asc" } };
  const found = await api(admin, "/api/data/query", { method: "POST", body: query });
  assert.equal(found.status, 200);
  assert.equal(found.data.count, 2);
  assert.deepEqual(found.data.data.map((item) => item.amount), [-1.25, 0]);
  assert.deepEqual(found.data.sort, query.sort);
  if (process.env.ADMIN_TEST_NARROW === "1") await require("./query-shape-check")({ api, admin, other, query, found });
  if (process.env.ADMIN_TEST_OUTPUT === "1") {
    const ids = found.data.data.map((item) => item.objectId);
    const filter = { field: "objectId", operator: "containedIn", value: ids };
    const body = { className, filters: [filter], select: ["updatedAt"], limit: 2, exportColumns: ["amount"] };
    /** @param {object} client 内存会话。 @param {object} patch 请求变体。 @param {boolean} csrf 是否携带 CSRF。 @returns {Promise<object>} 实际复核结果。 */
    const check = (client, patch = {}, csrf = true) => api(client, "/api/data/query", { method: "POST", body: { ...body, ...patch }, csrf });
    if (process.env.ADMIN_TEST_PICK === "1") {
      const read = Parse.Query.prototype.find;
      let configReads = 0;
      try {
        /** @param {...unknown} args 只计数企业字段查询。 @returns {Promise<unknown>} 原查询不变。 */
        Parse.Query.prototype.find = function(...args) {
          if (this.className === "Schema") configReads++;
          return read.apply(this,args);
        };
        assert.equal((await check(admin,{limit:0})).status,400);
        assert.equal(configReads,0);
        assert.equal((await check(admin)).status,200);
        assert.equal(configReads,1);
        console.log("PASS 无效复验清单不再查询字段，合法复验一次实时读取");
      } finally { Parse.Query.prototype.find = read; }
    }
    const result = await check(admin);
    assert.equal(result.status, 200);
    assert(result.data.exportVerified);
    assert.equal(result.data.count, 2);
    assert.equal(result.response.headers.get("cache-control"), "no-store");
    for (const item of result.data.data) {
      assert.deepEqual(Object.keys(item).sort(), ["objectId", "updatedAt"]);
      assert.equal(item.updatedAt, found.data.data.find((row) => row.objectId === item.objectId).updatedAt);
    }
    assert.equal((await check({})).status, 401);
    assert.equal((await check(other)).status, 404);
    assert.equal((await check(admin, {}, false)).status, 403);
    assert.equal((await check(admin, { className: "_User" })).status, 403);
    for (const patch of [{ includeAll: true }, { limit: 3 }, { select: ["name"] },
      { filters: [{ ...filter, value: [ids[0], ids[0]] }] }, { filters: [{ ...filter, value: [ids[0], {}] }] },
      { filters: [{ ...filter, value: Array.from({ length: 501 }, (_, i) => "id" + i) }], limit: 501 }]) {
      assert.equal((await check(admin, patch)).status, 400);
    }
    assert.equal((await check(admin, { exportColumns: ["company"] })).status, 409);
    console.log("PASS 导出复验仅返回标识和版本，禁止缓存、匿名、CSRF 缺失、跨企、平台表、列漂移和超量");
  }
  if (process.env.ADMIN_TEST_SEARCH === "1") {
    const path = "/api/data/analysis/snapshot";
    const filter = { field: "name", operator: "containedIn", value: ["订单甲", "记录0元"] };
    const body = { className, filters: [filter], columns: ["amount"], sort: query.sort };
    const snapshot = await api(admin, path, { method: "POST", body });
    assert.equal(snapshot.status, 200);
    assert.deepEqual(snapshot.data.rows, [[0], [11]]);
    assert.equal((await api(other, path, { method: "POST", body })).status, 404);
    assert.equal((await api(admin, path, { method: "POST", body, csrf: false })).status, 403);
    for (const item of [{ value: [] }, { value: ["订单甲", "订单甲"] }, { value: [{}] }, { field: "amount" }, { field: "company" }]) {
      assert.equal((await api(admin, path, { method: "POST", body: { ...body, filters: [{ ...filter, ...item }] } })).status, 400);
    }
    const listing = { ...filter, value: ["订单甲", "未收录", "记录0元"] };
    /** @param {object} actor 会话。 @param {object} patch 可选参数变体。 @param {boolean} csrf 是否提供令牌。 @returns {Promise<object>} 隔离核对结果。 */
    const coverage = (actor, patch = {}, csrf = true) => api(actor, "/api/data/analysis/coverage", {
      method: "POST", csrf, body: { ...body, filters: [listing], columns: ["name"], ...patch },
    });
    const stats = await coverage(admin);
    assert.equal(stats.status, 200);
    assert.deepEqual(Object.keys(stats.data).sort(), ["checkedAt", "counts"]);
    assert.deepEqual(stats.data.counts, [1, 0, 1]);
    assert.equal(stats.response.headers.get("cache-control"), "no-store");
    const restrict = { field: "amount", operator: "equalTo", value: 0 };
    assert.deepEqual((await coverage(admin, { filters: [listing, restrict] })).data.counts, [0, 0, 1]);
    assert.equal((await coverage({})).status, 401);
    assert.equal((await coverage(other)).status, 404);
    assert.equal((await coverage(admin, {}, false)).status, 403);
    for (const patch of [{ columns: ["amount", "name"] }, { filters: [listing, listing] }, { filters: [] },
      { filters: [{ ...listing, value: ["重复", "重复"] }] }, { limit: 10 }, { verifyRevision: "a".repeat(64) },
      { columns: ["company"], filters: [{ ...listing, field: "company" }] }]) {
      assert.equal((await coverage(admin, patch)).status, 400);
    }
    console.log("PASS 逐值计数 1、0、1，叠加金额零后 0、0、1，匿名、跨企、CSRF、重复项、伪列和附带参数拒绝，禁止缓存且无原行");
    console.log("PASS 清单核对精确匹配、投影和零值，错企、CSRF、错误类型和嵌套拒绝");
  }
  if (process.env.ADMIN_TEST_EDITING === "1") {
    const row = found.data.data[1];
    const target = `/api/data/${className}/${row.objectId}`;
    const body = { attributes: { name: "版本验证" }, ifUpdatedAt: row.updatedAt };
    assert.equal((await api(other, target, { method: "PUT", body })).status, 404);
    assert.equal((await api(admin, target, { method: "PUT", body, csrf: false })).status, 403);
    for (const bad of [null, 0, [], "2025-01-01", "2025-02-31T00:00:00.000Z"]) {
      assert.equal((await api(admin, target, { method: "PUT", body: { ...body, ifUpdatedAt: bad } })).status, 400);
    }
    const attempts = await Promise.all([1, 2].map(() => api(admin, target, { method: "PUT", body })));
    assert.deepEqual(attempts.map((item) => item.status).sort(), [200, 409]);
    const saved = attempts.find((item) => item.status === 200).data;
    assert.notEqual(saved.updatedAt, row.updatedAt);
    for (const method of ["PUT", "DELETE"]) {
      const stale = await api(admin, target, { method, body });
      assert.equal(stale.status, 409);
      assert.equal(stale.code, "ROW_CHANGED");
    }
    const restored = await api(admin, target, { method: "PUT", body: { attributes: { name: row.name }, ifUpdatedAt: saved.updatedAt } });
    assert.equal(restored.status, 200);
    assert.equal(restored.data.amount, 0);
    console.log("PASS 同版并发恰一成功，过期改删、非法版本、跨企业和 CSRF 拒绝，零值未改");
  }
  if (process.env.ADMIN_TEST_ANALYSIS === "1") {
    const endpoint = "/api/data/analysis/snapshot";
    const body = { ...query, columns: ["amount"] };
    const snapshot = await api(admin, endpoint, { method: "POST", body });
    assert.equal(snapshot.status, 200);
    assert.deepEqual(snapshot.data.rows, [[-1.25], [0]]);
    if (process.env.ADMIN_TEST_REVISION === "1") {
      const check = { ...body, verifyRevision: snapshot.data.revision };
      assert.match(check.verifyRevision, /^[a-f0-9]{64}$/);
      const response = await api(admin, endpoint, { method: "POST", body: check });
      assert.equal(response.data.current, true);
      assert.deepEqual(Object.keys(response.data).sort(), ["checkedAt", "current"]);
      assert.equal(response.response.headers.get("cache-control"), "no-store");
      assert.equal((await api({}, endpoint, { method:"POST", body:check })).status, 401);
      assert.equal((await api(admin, endpoint, { method:"POST", csrf:false, body:check })).status, 403);
      assert.equal((await api(other, endpoint, { method:"POST", body:check })).status, 404);
      assert.equal((await api(admin, endpoint, { method:"POST", body:{ ...check,verifyRevision:true } })).status, 400);
      const changed = await api(admin, endpoint, { method:"POST", body:{ ...check,sort:{field:"amount",direction:"desc"} } });
      assert.equal(changed.data.current, false);
      console.log("PASS 核对复验仅回状态和时间，匿名、CSRF、跨企与非法版本拒绝，逆序判为变化");
    }
    assert.equal(snapshot.response.headers.get("cache-control"), "no-store");
    assert.equal((await api({}, endpoint, { method: "POST", body })).status, 401);
    assert.equal((await api(admin, endpoint, { method: "POST", csrf: false, body })).status, 403);
    assert.equal((await api(other, endpoint, { method: "POST", body })).status, 404);
    assert.equal((await api(admin, endpoint, { method: "POST", body: { ...body, className: "_User" } })).status, 403);
    for (const bad of [{ countOnly: true }, { columns: ["amount", "amount"] }, { columns: ["company"] }, { includeAll: true }, { skip: 1 },
      { filters: [{ field: "company", operator: "equalTo", value: "foreign" }] },
      { filters: [{ field: "name", operator: "equalTo", value: { invalid: true } }] }]) {
      assert.equal((await api(admin, endpoint, { method: "POST", body: { ...body, ...bad } })).status, 400);
    }
    console.log("PASS 核对授权与投影、查询排序、CSRF、企业和保留字段边界");
  }

  assert.equal((await api(other, "/api/data/query", { method: "POST", body: query })).data.count, 0);
  for (const invalid of [
    { sort: { field: "company", direction: "asc" } }, { sort: { field: "amount", direction: "bad" } },
    { descending: "amount" }, { filters: [{ ...upper, value: "0" }] },
    { filters: [lower, { ...upper, value: -2 }] }, { filters: [lower, lower] },
  ]) {
    assert.equal((await api(admin, "/api/data/query", { method: "POST", body: { ...query, ...invalid } })).status, 400);
  }
  console.log("PASS 真实数值区间含零与负数、排序、跨租户及冲突筛选拒绝");

  await page.goto(`${process.env.PUBLIC_ORIGIN}/business/rows`);
  const rows = page.locator(".common-table__data-wrap .el-table__body-wrapper");
  await rows.getByText("订单甲", { exact: true }).first().waitFor();
  if (process.env.ADMIN_TEST_ANALYSIS === "1" && process.env.ADMIN_TEST_REVISION === "1") {
    await require("./revision-browser")(page, async () => {
      const row = (await api(admin, '/api/data/query', { method:'POST', body:query })).data.data[1];
      const res = await api(admin, "/api/data/" + className + "/" + row.objectId, {
        method:"PUT", body:{ attributes:{ amount:0 }, ifUpdatedAt:row.updatedAt },
      });
      assert.equal(res.status, 200);
      assert.notEqual(res.data.updatedAt,row.updatedAt);
    });
  }
  const form = page.locator(".common-table__filters");
  const search = form.getByRole("button", { name: "查询", exact: true });
  const name = form.getByPlaceholder("请输入名称", { exact: true });
  await name.fill("订单甲");
  await form.getByText("精确匹配", { exact: true }).click();
  await search.click();
  await page.getByText(/共\s*1\s*条/).first().waitFor();
  assert.equal(await rows.getByText("订单甲明细", { exact: true }).count(), 0);
  await form.getByRole("button", { name: "重置", exact: true }).click();
  await page.getByText(/共\s*14\s*条/).first().waitFor();
  await form.getByText("区间", { exact: true }).click();
  await form.getByPlaceholder("最小值", { exact: true }).fill("-1.25");
  await form.getByPlaceholder("最大值", { exact: true }).fill("10");
  await form.locator(".common-table__order").click();
  await page.getByRole("option", { name: "金额升序" }).click();
  await search.click();
  await rows.getByText("记录-1.25元", { exact: true }).first().waitFor();
  assert.match(await rows.locator("tr").first().innerText(), /记录-1\.25元/);
  if (process.env.ADMIN_TEST_BOARDS === "1") {
    await page.getByRole("button", { name: /^个人视图（/ }).click();
    const fields = page.locator(".el-dialog:visible");
    const order = fields.locator(".views__row").filter({ hasText: "排序列" }).locator('input[type="checkbox"]');
    assert(await order.isDisabled());
    await fields.getByRole("button", { name: "隐藏匹配列" }).click();
    assert(await order.isChecked());
    assert.equal(await fields.locator('.views__row input[type="checkbox"]:checked').count(), 1);
    await page.keyboard.press("Escape");
    await fields.waitFor({ state: "hidden" });
    console.log("PASS 批量隐藏保留当前排序字段，退出草稿不修改原表");
  }
  await name.fill("未提交关键词");
  await page.locator(".el-pager").getByText("2", { exact: true }).click();
  await rows.getByText("订单甲明细", { exact: true }).first().waitFor();
  await form.getByRole("button", { name: "导出", exact: true }).click();
  const dialog = page.locator(".el-dialog:visible");
  await dialog.getByText(/已加载 2 条/).waitFor();
  await dialog.getByText("本次查询全部页", { exact: true }).click();
  await dialog.getByText(/已加载 12 条/).waitFor();
  await dialog.locator(".el-table__header-wrapper .el-checkbox").first().click();
  await dialog.getByText(/已选择 12 条/).waitFor();
  const download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "确认", exact: true }).click();
  const file = await (await download).path();
  const csv = await require("node:fs/promises").readFile(file, "utf8");
  assert.equal(csv.split("\r\n").length, 13);
  assert(csv.includes("记录-1.25元") && csv.includes("订单甲明细"));
  assert(!csv.includes("记录-2.5元") && !csv.includes('"订单甲"'));
  assert(csv.indexOf("记录-1.25元") < csv.indexOf("订单甲明细"));
  await dialog.waitFor({ state: "hidden" });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await form.evaluate((element) => element.scrollWidth <= element.clientWidth + 2));
  await page.setViewportSize({ width: 1440, height: 1000 });
  if ((process.env.ADMIN_TEST_SETUP === "1" || process.env.ADMIN_TEST_FLOW === "1" || process.env.ADMIN_TEST_BOARDS === "1" || process.env.ADMIN_TEST_ACCESS === "1" || process.env.ADMIN_TEST_RECORDS === "1" || process.env.ADMIN_TEST_VIEWS === "1" || process.env.ADMIN_TEST_INTAKE === "1" || process.env.ADMIN_TEST_GOVERNANCE === "1")) await verifyViews(admin, other, page, company, route);
  if (process.env.ADMIN_TEST_CALENDAR_REPORT === "1") {
    await require("./calendar-browser").dates({ className, company, admin, other, api, page });
  }
  if (process.env.ADMIN_TEST_ANALYSIS === "1") {
    // 仅在隔离集群填充，先核对恰好 500 条，再验证 501 条不会返回截断结果。
    const data = { className, columns: ["amount"], filters: [{ field: "name", operator: "equalTo", value: "核对容量" }] };
    const endpoint = "/api/data/analysis/snapshot";
    const batch = Array.from({ length: 500 }, (_, amount) => new Parse.Object(className).set({ company, name: "核对容量", amount }));
    await Parse.Object.saveAll(batch, { ...master, batchSize: 50 });
    /**
     * @param {string} label 探针场景。 @param {boolean} capped 模拟显式配置 Parse 返回上限的保护分支。
     * @returns {Promise<object>} 保留实际权限和数据库调用，统计目标表 SDK 的方法与限制值，异常时恢复环境。
     */
    async function measuredRead(label, capped = false) {
      const before = process.env.PARSE_SERVER_MAX_LIMIT;
      const observed = { find: 0, count: 0, limit: 0 };
      const original = {};
      if (capped) process.env.PARSE_SERVER_MAX_LIMIT = "500";
      try {
        for (const key of ["find", "count"]) {
          original[key] = Parse.Query.prototype[key];
          /** @param {...unknown} args 实际 SDK 实参。 @returns {Promise<unknown>} 原始结果或原始异常。 */
          Parse.Query.prototype[key] = function (...args) {
            if (this.className === className) {
              observed[key]++;
              if (key === "find") observed.limit = this.toJSON().limit;
            }
            return original[key].apply(this, args);
          };
        }
        const result = await api(admin, endpoint, { method: "POST", body: data });
        console.log("MEASURE 核对业务表", label, JSON.stringify(observed));
        assert.deepEqual(observed, capped || before !== undefined
          ? { find: 1, count: 1, limit: 500 } : { find: 1, count: 0, limit: 501 });
        return result;
      } finally {
        Object.assign(Parse.Query.prototype, original);
        if (before === undefined) delete process.env.PARSE_SERVER_MAX_LIMIT;
        else process.env.PARSE_SERVER_MAX_LIMIT = before;
      }
    }
    const ordinary = await api(admin, "/api/data/query", { method: "POST", body: {
      className, filters: data.filters, complete: true, limit: 10,
    } });
    assert.equal(ordinary.status, 200);
    assert.equal(ordinary.data.count, 500);
    assert.equal(ordinary.data.data.length, 10);
    console.log("PASS 通用查询伪造 complete 仍按页只取 10 条及真实总数 500");
    const complete = await measuredRead("500 行");
    assert.equal(complete.status, 200);
    assert.equal(complete.data.rows.length, 500);
    if (process.env.ADMIN_TEST_REVISION === "1") {
      const verified = await api(admin, endpoint, { method:"POST", body:{ ...data,verifyRevision:complete.data.revision } });
      assert.equal(verified.data.current,true);
      const bytes = result => Buffer.byteLength(JSON.stringify(result.data));
      assert(bytes(verified) < 80);
      console.log("PASS 五百行核对复验 data 字节", bytes(complete), "→", bytes(verified));
    }
    await new Parse.Object(className).save({ company, name: "核对容量", amount: 500 }, master);
    const blocked = await measuredRead("501 行");
    assert.equal((await measuredRead("显式配置保护", true)).status, 422);
    assert.equal(blocked.status, 422);
    assert.equal(blocked.code, "ANALYSIS_LIMIT");
    assert.equal(blocked.data, undefined);
    if (process.env.ADMIN_TEST_OUTPUT === "1") {
      await require("./output-browser").scale(page, () => batch[0].save({ amount: 0 }, master));
    }
    const bigText = "a".repeat(18000);
    const large = Array.from({ length: 60 }, () => new Parse.Object(className).set({ company, name: bigText, amount: 501 }));
    await Parse.Object.saveAll(large, { ...master, batchSize: 10 });
    const excessive = await api(admin, endpoint, { method: "POST", body: {
      className, columns: ["name"], filters: [{ field: "amount", operator: "equalTo", value: 501 }],
    } });
    assert.equal(excessive.status, 422);
    assert.equal(excessive.code, "ANALYSIS_BYTES");
    if (process.env.ADMIN_TEST_METRICS === "1") {
      // 单独运行 ANALYSIS 与 METRICS，保留每人每分钟 30 次的真实生产限流。
      const send = (client, action, values = {}, csrf = true) => api(client, "/api/boards", {
        method: "POST", csrf, body: { className, ...values, action },
      });
      const view = { columns: ["name", "amount"], pageSize: 10, density: "small", exact: { name: true },
        where: { name: "核对容量" }, sort: null };
      const card = { revision: 0, label: "样本行数", kind: "count", key: "amount", view, low: 0, high: 500 };
      assert.equal((await send(admin, "preview", card, false)).status, 403);
      assert.equal((await send(other, "preview", card)).status, 404);
      assert.equal((await send(admin, "preview", { ...card, key: "company" })).status, 400);
      const counters = { find: 0, count: 0 };
      const original = {};
      for (const key of Object.keys(counters)) {
        original[key] = Parse.Query.prototype[key];
        Parse.Query.prototype[key] = function (...args) {
          if (this.className === className) counters[key]++;
          return original[key].apply(this, args);
        };
      }
      try {
        const trial = (await send(admin, "preview", card)).data;
        assert.equal(trial.result.value, 501);
        assert.equal(trial.result.state, "high");
        assert.deepEqual(counters, { find: 0, count: 1 });
        assert(!JSON.stringify(trial).includes("核对容量"));
        assert.equal((await send(admin, "metrics")).data.items.length, 0);
        assert.equal((await send(admin, "add", card)).status, 200);
        for (const [index, kind] of ["sum", "maximum"].entries()) {
          assert.equal((await send(admin, "add", { ...card, kind, revision: index+1, label: kind })).status, 200);
        }
        const read = (await send(admin, "measure")).data;
        assert.equal(read.items[0].result.value, 501);
        assert(read.items.slice(1).every((row) => row.error.includes("500") && !row.result));
        assert.deepEqual(counters, { find: 1, count: process.env.PARSE_SERVER_MAX_LIMIT === undefined ? 2 : 3 });
        console.log("PASS 行数试算 501 项只发 count 1 次、find 0 次，不存储。两张数值卡明确超限，合计 find 1 次");
        const target = { ...card, revision: 3, id: read.items[1].id, label: "阈值比对", kind: "sum",
          view: { ...view, where: { name: "订单甲" } } };
        assert.equal((await send(admin, "amend", { ...target, id: "invalid" })).status, 404);
        assert.equal((await send(admin, "amend", { ...target, label: "maximum" })).status, 400);
        const race = await Promise.all([send(admin, "amend", target), send(admin, "amend", target)]);
        assert.deepEqual(race.map((v) => v.status).sort(), [200, 409]);
        assert.equal((await send(admin, "detail", target)).status, 409);
        const current = { id: target.id, revision: 4 };
        const item = (await send(admin, "inspect", current)).data;
        assert.equal(item.items.length, 1);
        assert.equal(item.items[0].id, target.id);
        assert.equal(item.items[0].result.value, 11);
        assert.equal((await send(admin, "first", current)).status, 200);
        assert.equal((await send(admin, "first", current)).status, 409);
        const list = (await send(admin, "metrics")).data.items;
        assert.equal(list[0].id, current.id);
        assert.equal(list[0].result, undefined);
        assert.equal((await send(admin, "detail", { ...current, revision: 5 })).data.items.length, 1);
        assert.equal((await send(admin, "preview", { ...card, view: { ...view, where: { amount: 501 }, exact: {} },
          key: "name", revision: 5 })).data.result.value, 60);
        console.log("PASS 更新保留标识、不同名限制、同版本竞争、旧详情拒绝、次序持久化、单项实读及超 1 MiB 文本的计数");
        // 一次性数据库模拟旧列类型，仅改本账号本表的指标元数据，不改动 Parse schema。
        const owner = (await api(admin, "/api/auth/session")).data.user.objectId;
        const patch = await require("../services/workspace-db.service").pool.query(
          `UPDATE admin_workspace.preferences SET content=jsonb_set(content,'{items,0,types,amount}','"String"'::jsonb),
             revision=revision+1 WHERE company_id=$1 AND user_id=$2 AND scope=$3 AND revision=5`,
          [company.id, owner, "metrics:" + className]);
        assert.equal(patch.rowCount, 1);
        const stale = (await send(admin, "metrics")).data.items[0];
        assert(stale.stale && !stale.definition && !stale.view);
        assert.equal((await send(admin, "inspect", { ...current, revision: 6 })).status, 409);
        assert.equal((await send(admin, "amend", { ...target, revision: 6 })).status, 200);
        const repaired = (await send(admin, "detail", { ...current, revision: 7 })).data.items[0];
        assert.equal(repaired.id, current.id);
        assert.equal(repaired.definition.key, "amount");
        console.log("PASS 指标旧类型失效隐藏定义、按原标识修复，旧项无法单独取数");
      } finally { Object.assign(Parse.Query.prototype, original); }
    }
    if (process.env.ADMIN_TEST_DIAGNOSIS === "1") {
      const names = ["QX Supplier", "QX Supplier", "QX SUPPLIER", "QX 隐\u200b形", "QX " + "长".repeat(175) + "核对尾部",
        "QX 甲", "QX 乙", "QX 丙", "QX 丁", "QX 缺数"];
      const seeds = names.map((name, index) => new Parse.Object(className).set({ company, name,
        ...(index === 9 ? {} : { amount: index === 8 ? 100 : index }) }));
      await Parse.Object.saveAll(seeds, master);
      await page.reload();
      await name.fill("QX");
      await search.click();
      await page.getByText(/共\s*10\s*条/).first().waitFor();
      await page.getByRole("button", { name: "数据核对", exact: true }).click();
      await dialog.getByText(/本次查询共 10 条/).waitFor();
      await dialog.getByRole("button", { name: "记录对比", exact: true }).click();
      await dialog.getByLabel("搜索行号或内容").fill("核对尾部");
      await dialog.locator(".check__pick").getByText(/核对尾部/).waitFor();
      assert.equal(await dialog.locator(".check__pick .el-checkbox").count(), 1);
      await dialog.getByRole("button", { name: "专项诊断", exact: true }).click();
      const mode = dialog.getByLabel("专项检查方式");
      await mode.selectOption("variants");
      const group = dialog.locator("tbody tr").filter({ hasText: "qx supplier" });
      await group.getByRole("button", { name: "查看 3 行" }).waitFor();
      await mode.selectOption("invisible");
      await dialog.getByText("U+200B", { exact: true }).waitFor();
      await mode.selectOption("missing");
      await dialog.locator("tbody").getByText("金额", { exact: true }).waitFor();
      assert.equal(await dialog.locator("tbody tr").count(), 1);
      await mode.selectOption("outliers");
      await dialog.locator("tbody").getByText("100", { exact: true }).waitFor();
      await dialog.getByText("偏高", { exact: true }).waitFor();
      assert.equal(await dialog.locator("tbody tr").count(), 1);
      await dialog.getByRole("button", { name: "查看 1 行" }).click();
      const detail = page.getByRole("dialog", { name: "来源明细" });
      await detail.getByText("QX 丁", { exact: true }).waitFor();
      await page.keyboard.press("Escape");
      await detail.waitFor({ state: "hidden" });
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      console.log("PASS 真实授权十条样本，长文本末尾搜索、三项相似写法、零宽字符码位、缺数行、离群值与原行下钻");
    }
    if (process.env.ADMIN_TEST_LEDGER === "1") {
      await require("./ledger-browser")({ className, company, admin, other, api, page });
    }
    if (process.env.ADMIN_TEST_OPERATIONS === "1") {
      await require("./operations-browser")({ className, company, page });
    }
    if (process.env.ADMIN_TEST_REPORTS === "1") {
      await require("./report-browser").capacity({ className, company, admin, other, api, page });
    }
    console.log("PASS 真实 500 条完整核对与 501 条、超过 1 MiB 拒绝截断");
  }
  if (process.env.ADMIN_TEST_BOUNDARY === "1") await require("./page-boundary")({ api,page,admin,other,company });
  console.log("PASS 真实动态页精确匹配、重置、数值区间、排序、未提交编辑隔离、跨页 CSV 内容与窄屏");
}

/**
 * @param {object} admin 测试企业管理员。 @param {object} other 其他企业管理员。
 * @param {object} reader 无管理权的操作员。 @param {object} page 已登录管理员浏览器。
 * @param {object} company 合成租户指针。 @returns {Promise<void>} 核验只读报告、差异、导出和配置入口，不写真实数据。
 */
async function verifyGovernance(admin, other, reader, page, company) {
  const Parse = require("parse/node");
  const master = { useMasterKey: true };
  const url = "/api/governance/report";
  assert.equal((await api({}, url)).status, 401);
  assert.equal((await api(reader, url)).status, 403);
  const foreign = await api(other, url + "?company=" + company.id);
  assert.equal(foreign.status, 200);
  assert(!JSON.stringify(foreign.data).includes("业务检索岗"));
  const before = await api(admin, url);
  assert.equal(before.status, 200);
  assert(!JSON.stringify(before.data).includes("reader-"));
  assert(before.data.matrix.some((item) => item.role === "业务检索岗" && item.members === 1 && item.query && item.listed && !item.write.length));
  const orphan = await new Parse.Object("Route").save({
    company, name: "=缺失台账", pageComponent: "/Wrapper", targetClass: "MissingInventory", path: "missing", menu: false,
  }, master);
  await page.goto(process.env.PUBLIC_ORIGIN + "/home");
  await page.getByRole("button", { name: "企业配置检查" }).click();
  const panel = page.getByRole("dialog", { name: "企业配置检查" });
  const search = panel.getByPlaceholder("搜索名称或说明");
  await search.fill("缺失台账");
  await panel.getByText(/找不到企业业务表/).waitFor();
  assert.equal(await panel.locator("article").count(), 3);
  const downloading = page.waitForEvent("download");
  await panel.getByRole("button", { name: "导出当前结果" }).click();
  const csv = await fs.readFile(await (await downloading).path(), "utf8");
  assert(csv.includes("'=缺失台账") && !csv.includes("业务检索岗"));
  await panel.getByRole("button", { name: /岗位授权/ }).click();
  await panel.getByText("业务检索岗 → 交易记录").waitFor();
  await panel.locator(".el-select").click();
  await page.getByRole("option", { name: "包含删除" }).click();
  await panel.getByText("共 0 项").waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await panel.getByRole("button", { name: /组织覆盖/ }).click();
  await panel.getByText(/不展开下级/).waitFor();
  assert(await panel.locator(".gov").evaluate((element) => element.scrollWidth <= element.clientWidth + 2));
  await orphan.destroy(master);
  await panel.getByRole("button", { name: "重新检查" }).click();
  await panel.getByRole("button", { name: "问题变化 3" }).click();
  await panel.getByText(/消失 3 项/).waitFor();
  if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, "governance.png") });
  await panel.locator(".gov__steps button").filter({ hasText: "业务表" }).click();
  await page.waitForURL(/\/system\/table$/);
  const after = (await api(admin, url)).data;
  assert.deepEqual(after.coverage, before.data.coverage);
  assert.deepEqual(after.matrix, before.data.matrix);

  console.log("PASS 企业检查匿名、普通成员和跨租户边界，岗位矩阵、筛选导出、差异、390px 与配置入口");
}

/**
 * @param {object} admin 合成管理员。 @param {object} other 外企业。 @param {object} reader 当前只读成员。
 * @param {object} company 临时企业指针，仅用于同值记录容量夹具。
 * @returns {Promise<void>} 验证预检、规则并发、只读与租户边界。只写隔离企业的模拟数据。
 */
async function verifyIntake(admin, other, reader, company) {
  const name = "PublishRegression";
  const send = (client, action, params = {}, csrf = true) => api(client, "/api/intake", {
    method: "POST", csrf, body: { className: name, ...params, action },
  });
  const batch = { keys: ["name", "amount"], cells: [["甲件", "21"], ["乙件", "22.5"]] };
  assert.equal((await send({}, "options")).status, 401);
  assert.equal((await send(admin, "preview", batch, false)).status, 403);
  assert.equal((await send(other, "options")).status, 404);
  assert.equal((await send(admin, "options", { className: "_User" })).status, 403);
  assert.equal((await send(reader, "options")).data.writable, false);
  for (const action of ["preview", "commit", "history", "policy", "map"]) assert.equal((await send(reader, action, batch)).status, 403);
  const base = { revision: 0, rules: [{ kind: "unique", key: "name" }, { kind: "min", key: "amount", value: "0" }] };
  assert.equal((await send(admin, "policy", base)).status, 200);
  assert.equal((await send(admin, "policy", base)).status, 409);
  const trial = { revision: 1, rules: [{ key: "amount", kind: "min", value: "999" }] };
  assert.equal((await send(reader, "trial", trial)).status, 403);
  assert.equal((await send(other, "trial", trial)).status, 404);
  assert.equal((await send(admin, "trial", trial, false)).status, 403);
  assert.equal((await send(admin, "trial", { ...trial, revision: 0 })).status, 409);
  assert.equal((await send(admin, "trial", { ...trial, rules: [{ key: "company", kind: "required" }] })).status, 400);
  const delta = (await send(admin, "trial", trial)).data;
  assert.equal(delta.total, 14);
  assert(delta.added > 0 && !JSON.stringify(delta).includes("记录"));
  assert.equal((await send(admin, "options")).data.policy.revision, 1);
  const scan = await send(reader, "scan");
  assert.equal(scan.data.issues.length, 2);
  assert(!JSON.stringify(scan.data).includes("记录"));
  const invalid = await send(admin, "preview", { ...batch, cells: [["重复", "0"], ["重复", "-1"]] });
  assert.equal(invalid.data.issues.length, 3);
  assert.equal(invalid.data.ticket, undefined);
  assert.equal((await send(admin, "preview", { keys: ["company"], cells: [["test"]] })).status, 400);
  const first = await send(admin, "preview", batch);
  assert.equal(first.status, 200);
  const ticket = first.data.ticket;
  assert.equal((await send(admin, "commit", { ...batch, ticket, cells: [["内容变化", "4"]] })).status, 409);
  assert.equal((await send(admin, "policy", { revision: 1, rules: base.rules })).status, 200);
  assert.equal((await send(admin, "commit", { ...batch, ticket })).status, 409);
  const fresh = await send(admin, "preview", batch);
  const results = await Promise.all([1, 2].map(() => send(admin, "commit", { ...batch, ticket: fresh.data.ticket })));
  assert.deepEqual(results.map((res) => res.status).sort(), [200, 409]);
  const history = (await send(admin, "history")).data.items;
  assert.equal(history.length, 1);
  assert.equal(history[0].state, "committed");
  assert.equal(history[0].quantity, 2);
  assert.equal((await send(admin, "preview", batch)).data.issues.length, 2);
  const Parse = require("parse/node");
  const master = { useMasterKey: true };
  const { rowIds } = results.find((res) => res.status === 200).data;
  assert.equal(history[0].rowIds, undefined);
  assert.equal(new Set(rowIds).size, 2);
  const committed = await Promise.all(rowIds.map((id) => new Parse.Query(name).get(id, master)));
  assert.deepEqual(committed.map((record) => record.get("name")), ["甲件", "乙件"]);
  assert(committed.every((record) => record.get("company").id === company.id));
  console.log("PASS 同批两条按保存次序返回真实行标识，本人历史无行清单，重复提交被拦截");
  const volume = Array.from({ length: 501 }, () => new Parse.Object(name).set({ name: "大量同值", amount: 7, company }));
  await Parse.Object.saveAll(volume, master);
  try {
    const count = Parse.Query.prototype.count;
    const find = Parse.Query.prototype.find;
    let totals = 0, reads = 0;
    /** @param {Array} args 原始参数。 @returns {Promise} 只记录合成业务表总数查询，不替换结果。 */
    Parse.Query.prototype.count = function (...args) {
      if (this.className === name) totals++;
      return count.apply(this, args);
    };
    /** @param {Array} args 原始参数。 @returns {Promise} 透传并计数，检查有界查询。 */
    Parse.Query.prototype.find = function (...args) {
      if (this.className === name) reads++;
      return find.apply(this, args);
    };
    let skew;
    try {
      skew = await send(admin, "preview", { ...batch, cells: [["大量同值", "-5"], ["甲件", "0"], ["新单", "7"]] });
    } finally {
      Parse.Query.prototype.count = count;
      Parse.Query.prototype.find = find;
    }
    assert.equal(totals, 0);
    assert.equal(reads, 2);
    console.log("PASS 501 同值混合三行预检，实际查重 find 2、额外 count 0");
    assert.deepEqual(skew.data.issues.map((item) => [item.line, item.reason]), [
      [1, "低于最小值 0"], [1, "当前授权范围内已有同值"], [2, "当前授权范围内已有同值"],
    ]);
    assert.equal((await send(admin, "preview", { ...batch, cells: [["大量同值", "7"]] })).data.issues.length, 1);
    assert.equal((await send(admin, "trial", { ...trial, revision: 2 })).status, 422);
  } finally { await Parse.Object.destroyAll(volume, master); }
  console.log("PASS 规则草稿同批试算、授权、版本、无写入、超限拒绝及 501 条同值与其他输入错误同时定位");
  const changed = await send(admin, "map", { headers: ["名称", "库存"], keys: batch.keys, revision: 0 });
  assert.equal(changed.status, 200);
  assert.deepEqual((await send(admin, "options")).data.mapping.content.keys, batch.keys);
  if (process.env.ADMIN_TEST_POLICY === "1") {
    for (const action of ["historyList", "exportPolicy", "comparePolicy", "applyPolicy"]) {
      assert.equal((await send(reader, action)).status, 403);
      assert.equal((await send(other, action)).status, 404);
      assert.equal((await send(admin, action, {}, false)).status, 403);
    }
    const file = (await send(admin, "exportPolicy")).data;
    assert.deepEqual(Object.keys(file).sort(), ["fields", "format", "rules"]);
    assert.equal(file.format, "admin-quality-v1");
    assert.equal((await send(admin, "historyList")).data.items.length, 2);
    const source = { format: file.format, fields: [{ key: "inventory", type: "Number" }], rules: [{ key: "inventory", kind: "min", value: "2" }] };
    const patch = { revision: 2, mode: "overlay", origin: "import", file: source, binding: ["amount"] };
    assert.equal((await send(admin, "comparePolicy", { ...patch, binding: ["name"] })).status, 400);
    assert.equal((await send(admin, "comparePolicy", { ...patch, file: { ...source, companyId: "x" } })).status, 400);
    const preview = (await send(admin, "comparePolicy", patch)).data;
    assert.equal(preview.changes.find((item) => item.key === "amount").action, "update");
    assert.equal(preview.changes.find((item) => item.key === "name").action, "keep");
    assert.equal((await send(admin, "applyPolicy", { ...patch, mode: "replace", fingerprint: preview.fingerprint })).status, 409);
    const pair = await Promise.all([1, 2].map(() => send(admin, "applyPolicy", { ...patch, fingerprint: preview.fingerprint })));
    assert.deepEqual(pair.map((res) => res.status).sort(), [200, 409]);
    const restore = { revision: 3, mode: "replace", origin: "restore", version: 1 };
    const result = await send(admin, "comparePolicy", restore);
    assert.equal(result.status, 200);
    const restored = await send(admin, "applyPolicy", { ...restore, fingerprint: result.data.fingerprint });
    assert.equal(restored.data.revision, 4);
    assert.deepEqual(restored.data.rules, file.rules);
    const list = (await send(admin, "historyList")).data.items;
    assert.deepEqual(list.map((row) => row.source), ["restore", "import", "editor", "editor"]);
    assert.equal(list[0].restored_from, 1);
    assert.equal((await send(admin, "comparePolicy", { ...restore, revision: 4 })).data.changed, false);
    const extra = { revision: 4, rules: [
      { key: "amount", kind: "step", value: "0.1" }, { key: "name", kind: "prefix", value: "甲" },
      { key: "name", kind: "requiredWith", value: "amount" },
    ] };
    assert.equal((await send(admin, "policy", { ...extra, rules: [{ key: "name", kind: "requiredWith", value: "company" }] })).status, 400);
    assert.equal((await send(admin, "policy", extra)).status, 200);
    const reviewed = await send(reader, "scan");
    assert.equal(reviewed.status, 200);
    assert(reviewed.data.issues.some((item) => item.reason === "不符合指定开头"));
    const bad = await send(admin, "preview", { ...batch, cells: [["", "0"], ["乙", "0.31"], ["甲", "0.10000000000000001"]] });
    assert.deepEqual(bad.data.issues.map((item) => item.reason).sort(),
      ["填写 amount 时本列必填", "应为 0.1 的整数倍", "不符合指定开头", "数值转换会损失精度，请先修正"].sort());
    assert.equal(bad.data.ticket, undefined);
    const copied = (await send(admin, "exportPolicy")).data;
    const compareCopy = { mode: "replace", origin: "import", revision: 5, file: copied, binding: copied.fields.map((item) => item.key) };
    assert.equal((await send(admin, "comparePolicy", compareCopy)).data.changed, false);
    const later = { ...restore, revision: 5 };
    const prior = (await send(admin, "comparePolicy", later)).data;
    const undo = (await send(admin, "applyPolicy", { ...later, fingerprint: prior.fingerprint })).data;
    assert.deepEqual(undo.rules, file.rules);
    assert.equal(undo.revision, 6);
    console.log("PASS 扩展规则管理员保存、只读检查、禁止保留列、异常无预检票、导出回读和回退旧规则生成版本 6");
    console.log("PASS 规则历史、跨企/只读/CSRF、异名移交、预览篡改、并发提交和恢复生成新版本");
  }
  if (process.env.ADMIN_TEST_BUSINESS_RULES === "1") await require("./business-rules-check").check({ send, admin, other, reader, api });
  console.log("PASS 质量规则版本与授权行检查，映射复用、匿名/跨企/只读/CSRF、篡改、同票并发、真实批量事务和回执");
}

/**
 * 复用真实动态页和独立账号，覆盖隔离、版本并发、撤权和字段失效。仅写本次临时集群。
 * @param {object} admin 本企业管理员。 @param {object} other 另一企业管理员。
 * @param {import("playwright").Page} page 登录的 Chromium 页。 @param {object} company 本企业 Parse 对象。
 * @param {object} route 已建立的动态路由。 @returns {Promise<void>} 断言失败终止回归。
 */
async function verifyViews(admin, other, page, company, route) {
  const Parse = require("parse/node");
  const master = { useMasterKey: true };
  const endpoint = "/api/account/views/PublishRegression";
  const view = { columns: ["amount", "name"], density: "default", pageSize: 20, where: { amount: [0, 10] }, exact: {}, sort: null };
  const body = { revision: 0, action: "create", name: "正向核对", view };
  assert.equal((await api({}, endpoint)).status, 401);
  assert.equal((await api(admin, endpoint, { method: "POST", csrf: false, body })).status, 403);
  assert.equal((await api(admin, "/api/account/views/AdminSession")).status, 403);
  assert.equal((await api(other, endpoint)).status, 404);
  if (process.env.ADMIN_TEST_CARDS === "1") {
    const preset = { mode: "cards", brief: 2, group: "name" };
    for (const cards of [{ ...preset, mode: "script" }, { ...preset, group: "amount" }, { ...preset, group: "company" },
      { ...preset, brief: 1 }, { ...preset, keys: ["name"] }, { ...preset, group: ["name"] }]) {
      assert.equal((await api(admin, endpoint, { method: "POST", body: { ...body, cards } })).status, 400);
    }
    assert.equal((await api(admin, endpoint, { method: "POST", body: {
      ...body, cards: preset, view: { ...view, columns: ["amount"] },
    } })).status, 400);
    assert.equal((await api(other, endpoint, { method: "POST", body: { ...body, cards: preset } })).status, 404);
    console.log("PASS 卡片布局拒绝错类型、非显示列、非法摘要长度、附加字段和其他企业");
  }
  for (const bad of [{ columns: ["company"] }, { where: { amount: [3, 0] } }, { where: { name: { $ne: "x" } } },
    { columns: ["name", "name"] }, { pageSize: 1 }, { where: { unknown: "x" } }, { sort: { field: "company", direction: "asc" } }]) {
    assert.equal((await api(admin, endpoint, { method: "POST", body: { ...body, view: { ...view, ...bad } } })).status, 400);
  }
  const role = await api(admin, "/api/positions", {
    method: "POST", body: { name: "业务检索岗", pagePermissions: [{ routeId: route.id, permissions: ["permission:query"] }] },
  });
  assert.equal(role.status, 201);
  const password = crypto.randomBytes(24).toString("hex");
  const username = `reader-${crypto.randomUUID()}`;
  const account = await new Parse.User().signUp({ company, username, password, role: await new Parse.Query("Role").get(role.data.objectId, master) }, master);
  const reader = await login(username, password);
  if (process.env.ADMIN_TEST_CATALOG === "1") await require("./catalog-browser")({ api,admin,reader,other,company,page });
  if (process.env.ADMIN_TEST_IDENTITY === "1") await require("./session-response-check")({ api,admin,reader });
  if (process.env.ADMIN_TEST_SAVES === "1") {
    const className = "PublishRegression";
    const result = await api(reader,"/api/data/query",{ method: "POST", body: { className, limit: 1 } });
    const { objectId: id, updatedAt: version } = result.data.data[0];
    const saved = { id, version };
    /** @param {object} user 合成身份。 @param {object} [extra] 额外字段。 @param {boolean} [csrf] 是否使用令牌。 @returns {Promise<object>} 真实核对响应。 */
    const verify = (user,extra = {},csrf = true) => api(user,"/api/records", { method:"POST", csrf,
      body: { action:"savedRows", className, rows:[saved], ...extra } });
    assert.equal((await verify({})).status,401);
    assert.equal((await verify(reader,{},false)).status,403);
    assert.equal((await verify(other)).status,404);
    for (const extra of [{ keys:["company"] }, { keys:["password"] }, { rows:[] }, { rows:Array(21).fill(saved) },
      { rows:[{ id,version:0 }] }, { rows:[{ id,version,role:"admin" }] }, { companyId:"not-accepted" }, { rows:[saved,saved], keys:["amount"] }]) {
      assert.equal((await verify(reader,extra)).status,400);
    }
    const mixed = await verify(reader,{ rows:[saved,{id,version:new Date(0).toISOString()},{id:"missing",version}] });
    assert.deepEqual(mixed.data,{ states:["same","changed","unavailable"] });
    assert.deepEqual((await verify(reader,{ rows:[{id:"missing",version}],keys:["amount"] })).data,{states:["unavailable"]});
    assert.equal((await verify(reader,{ keys:["amount"] })).data.values.length,1);
    console.log("PASS 保存复核只读与跨企、CSRF、顺序、重复标识、未知列、不可用及超限，批量仅返回状态");
  }
  if (process.env.ADMIN_TEST_FORM_RULES === "1") await require("./form-quality-check").check({ api, admin, reader, other });
  if (process.env.ADMIN_TEST_PRESETS === "1") await require("./preset-browser").verify({ api, admin, reader, other, company });
  if (process.env.ADMIN_TEST_MONITOR === "1") await require("./monitoring-check").apiCheck({ api, admin, reader, other, view, company });
  if (process.env.ADMIN_TEST_COMPOSER === "1") await require("./library-check")({ api, admin, other, reader, company, account });
  if (process.env.ADMIN_TEST_SETUP === "1") {
    const send = (client, action, values = {}, csrf = true) => api(client, "/api/account/setup", {
      method: "POST", csrf, body: { ...values, action },
    });
    const start = { revision: 0, className: "PublishRegression" };
    assert.equal((await send({}, "read")).status, 401);
    assert.equal((await send(reader, "read")).status, 403);
    assert.equal((await send(admin, "start", start, false)).status, 403);
    assert.equal((await send(other, "start", start)).status, 404);
    assert.equal((await send(admin, "start", { ...start, className: "_User" })).status, 403);
    const saved = await send(admin, "start", start);
    assert.equal(saved.data.page.path, "/business/rows");
    assert.equal((await send(admin, "start", start)).status, 409);
    assert.equal((await send(other, "read")).data.page, undefined);
    assert.deepEqual((await send(admin, "read")).data, saved.data);
    if (process.env.ADMIN_TEST_QUICK === "1") {
      const request = { seats:true, revision:1 };
      assert.equal((await send(reader,"read",request)).status,403);
      assert.equal((await send(admin,"read",request,false)).status,403);
      assert.equal((await send(other,"read",request)).data.page,undefined);
      const menu = (await send(admin,"read",request)).data.page;
      assert.equal(menu.canDraftMenu,false);
      assert.deepEqual(menu.choices.items,[{id:role.data.objectId,name:"业务检索岗",insert:false}]);
      assert(!JSON.stringify(menu.choices).includes(account.id));
      assert.equal((await send(admin,"read")).data.page.choices,undefined);
      const more = await api(admin, "/api/positions", {
        method:"POST",body:{name:"不应推荐的编辑岗",pagePermissions:[{routeId:route.id,permissions:["permission:query","permission:edit"]}]},
      });
      assert.equal(more.status,201);
      assert.deepEqual((await send(admin,"read",request)).data.page.choices,menu.choices);
      assert.equal((await api(admin, "/api/positions/" + more.data.objectId, { method:"DELETE" })).status,204);
      console.log("PASS 单页候选仅管理员可读，不含人员，不含编辑岗位，按需返回与跨企业隔离");
    }
    const member = { revision: 1, memberId: account.id };
    const foreign = (await api(other, "/api/auth/session")).data.user.objectId;
    assert.equal((await send(admin, "diagnose", { ...member, memberId: foreign })).status, 404);
    assert.equal((await send(reader, "diagnose", member)).status, 403);
    assert.equal((await send(admin, "diagnose", { ...member, revision: 0 })).status, 400);
    const group = { revision: 1, memberIds: [account.id] };
    assert.equal((await send(reader, "cohort", group)).status, 403);
    assert.equal((await send(admin, "cohort", group, false)).status, 403);
    assert.equal((await send(admin, "cohort", { ...group, revision: 0 })).status, 400);
    for (const memberIds of [[], [account.id, account.id], [".."], Array.from({ length: 9 }, (_, i) => "test" + i)]) {
      assert.equal((await send(admin, "cohort", { ...group, memberIds })).status, 400);
    }
    const mixed = await send(admin, "cohort", { ...group, memberIds: [account.id, foreign] });
    assert.equal(mixed.status, 404);
    assert.equal(mixed.data, undefined);
    const find = Parse.Query.prototype.find;
    let reads = 0, checked;
    /** @param {...unknown} args 临时集群的 Parse 查询选项。 @returns {Promise<Array>} 原样查询，仅读取权限投影请求次数。 */
    Parse.Query.prototype.find = function (...args) {
      if (this.className === "AllotPermission") reads++;
      return find.apply(this, args);
    };
    try { checked = (await send(admin, "diagnose", member)).data.result; }
    finally { Parse.Query.prototype.find = find; }
    assert.equal(reads, 1);
    const cohort = await send(admin, "cohort", group);
    assert.deepEqual(cohort.data.checks, [checked]);
    if (process.env.ADMIN_TEST_AREAS === "1") await require("./area-check")({ account,company,send,admin,group });
    assert(!JSON.stringify(cohort.data).includes(account.id));
    console.log("PASS 交接只读权限、跨企整批拒绝、重复和容量防护，四动作实际查询 AllotPermission 一次");
    assert.deepEqual(checked, { listed: true, ready: true, areas: null, actions: { query: true, insert: false, edit: false, remove: false } });
    await account.save({ frozenUntil: new Date(Date.now() + 60000) }, master);
    assert.equal((await send(admin, "diagnose", member)).data.result.blocked, "成员处于冻结期");
    await account.save({ frozenUntil: new Date(0), isDelete: true }, master);
    assert.equal((await send(admin, "diagnose", member)).data.result.blocked, "成员已停用");
    await account.save({ isDelete: false }, master);
    assert.equal((await send(admin, "finish", { revision: 1 })).status, 200);
    assert.equal((await send(admin, "read")).data.page, undefined);
    console.log("PASS 引导恢复、管理员限制、跨租户、CSRF、版本冲突、诊断权限、冻结、停用和结束");
  }
  if (process.env.ADMIN_TEST_FLOW === "1") {
    const className = "PublishRegression";
    const send = (client, action, values = {}, csrf = true) => api(client, "/api/review", {
      method: "POST", csrf, body: { className, ...values, action },
    });
    const rows = (await api(reader, "/api/data/query", { method: "POST", body: { className, limit: 3 } })).data.data;
    const rowId = rows[0].objectId;
    const cfg = { enabled: true, revision: 0, hours: 12 };
    assert.equal((await send({}, "info")).status, 401);
    assert.equal((await send(reader, "info", {}, false)).status, 403);
    assert.equal((await send(other, "info")).status, 404);
    assert.equal((await send(reader, "info", { className: "Company" })).status, 403);
    assert.equal((await send(reader, "configure", cfg)).status, 403);
    for (const action of ["queue", "audit"]) assert.equal((await send(reader, action)).status, 403);
    const original = await send(reader, "source", { rowId });
    assert.equal(original.status, 200);
    assert.equal((await send(reader, "source", { rowId: "unknown" })).status, 404);
    const version = original.data.version;
    const body = { revision: 1, rowId, version, topic: "accuracy", text: "请核对" };
    assert.equal((await send(reader, "submit", body)).status, 403);
    assert.equal((await send(admin, "configure", cfg)).status, 200);
    assert.equal((await send(admin, "configure", cfg)).status, 409);
    /** @param {Function} exercise 保持编辑锁的同时调用真实 BFF。 @returns {Promise<void>} 退出后释放。 */
    async function duringEdit(exercise) {
      await require("../services/row-guard.service").guardRow({ companyId: company.id }, className, rowId, exercise);
    }
    await duringEdit(async () => assert.equal((await send(reader, "submit", body)).status, 409));
    assert.equal((await send(reader, "mine")).data.items.length, 0);
    const first = await send(reader, "submit", body);
    assert.equal(first.status, 200);
    const id = first.data.id;
    assert.equal((await send(reader, "submit", body)).status, 409);
    assert.equal((await send(admin, "mine")).data.items.length, 0);
    assert.equal((await send(admin, "queue", { state: "pending" })).data.items.length, 1);
    assert.equal((await send(other, "detail", { id })).status, 404);
    const decision = { id, version, text: "复核完成" };
    assert.equal((await send(reader, "approved", decision)).status, 403);
    assert.equal((await send(admin, "withdrawn", decision)).status, 403);
    await duringEdit(async () => assert.equal((await send(admin, "approved", decision)).status, 409));
    assert.equal((await send(reader, "inbox")).data.items.length, 0);
    assert.equal((await send(admin, "queue", { state: "pending" })).data.items.length, 1);
    console.log("PASS 业务写锁占用时送审及同意均返回 409，无额外申请、办结或通知");
    const outcomes = await Promise.all(["approved", "returned"].map((action) => send(admin, action, decision)));
    assert.deepEqual(outcomes.map((r) => r.status).sort(), [200, 409]);
    const inbox = (await send(reader, "inbox", { state: "new" })).data.items;
    assert.equal(inbox.length, 1);
    assert.equal((await send(admin, "inbox")).data.items.length, 0);
    assert.equal((await send(admin, "mark", { id, revision: 1, state: "read" })).status, 403);
    assert.equal((await send(reader, "mark", { id, revision: 1, state: "read" })).status, 200);
    assert.equal((await send(reader, "mark", { id, revision: 1, state: "archived" })).status, 409);
    assert.equal((await send(reader, "mark", { id, revision: 2, state: "archived" })).status, 200);
    assert.equal((await send(reader, "inbox", { state: "archived" })).data.items.length, 1);
    assert.equal((await send(reader, "mark", { id, revision: 3, state: "new" })).status, 200);
    const self = await send(admin, "submit", body);
    assert.equal((await send(admin, "approved", { ...decision, id: self.data.id })).status, 403);
    assert.equal((await send(admin, "withdrawn", { ...decision, id: self.data.id })).status, 200);
    const again = await send(reader, "submit", body);
    const originalRow = await new Parse.Query(className).get(rowId, master);
    await originalRow.save({ amount: originalRow.get("amount") }, master);
    if (originalRow.updatedAt.toISOString() === version) await originalRow.save({ name: originalRow.get("name") }, master);
    const changed = (await send(admin, "queue", { part: 1, window: "soon" })).data;
    assert.equal(changed.total, 1);
    assert.equal(changed.items[0].changed, true);
    assert.equal(changed.items[0].row_version, undefined);
    assert.equal((await send(reader, "mine", { part: 1, window: "late" })).data.total, 0);
    assert.equal((await send(admin, "approved", { ...decision, id: again.data.id })).status, 409);
    assert.equal((await send(admin, "returned", { ...decision, id: again.data.id })).status, 200);
    const store = require("../services/workspace-db.service").pool;
    const letters = (await send(reader, "inbox", { rowId, part: 1 })).data.items.map(({ id, revision }) => ({ id, revision }));
    assert.equal(letters.length, 2);
    const plan = { messages: letters, state: "archived" };
    assert.equal((await send(reader, "markMany", plan, false)).status, 403);
    assert.equal((await send(reader, "markMany", { ...plan, messages: [...letters, letters[0]] })).status, 400);
    assert.equal((await send(admin, "markMany", plan)).status, 403);
    assert.equal((await send(other, "markMany", plan)).status, 404);
    assert.equal((await send(reader, "markMany", { ...plan, messages: [letters[0], { ...letters[1], revision: 100 }] })).status, 409);
    assert.equal((await send(reader, "inbox", { state: "new" })).data.items.length, 2);
    const parallel = await Promise.all([send(reader, "markMany", plan), send(reader, "markMany", plan)]);
    assert.deepEqual(parallel.map((result) => result.status).sort(), [200, 409]);
    assert.equal((await send(reader, "inbox", { state: "archived" })).data.items.length, 2);
    assert.equal((await send(reader, "mine", { part: 21 })).status, 400);
    assert.equal((await send(reader, "mine", { assignment: "others" })).status, 400);
    assert.equal((await send(admin, "audit", { rowId, part: 1 })).data.total, 6);
    assert.equal((await send(admin, "queue", { assignment: "mine", part: 1 })).data.total, 1);
    assert.equal((await send(admin, "queue", { assignment: "others", part: 1 })).data.total, 2);
    assert.equal((await send(admin, "queue", { rowId: "missing", part: 1 })).data.total, 0);
    assert.equal((await send(admin, "queue", { rowId: rows[1].objectId, part: 1 })).data.total, 0);
    // 临时库内复制 501 个已办样本，外加一条失效引用，验证先核验行权限再计数和切段。
    const volume = await store.query(`INSERT INTO admin_workspace.review_request
        (id,company_id,class_name,applicant,row_id,row_version,topic,state,reason,created_at,deadline,closed_at)
        SELECT gen_random_uuid(),company_id,class_name,applicant,CASE WHEN i=502 THEN 'missing' ELSE row_id END,
        row_version,'other','returned','分段验收',now()-interval '3 hours',now()-interval '1 hour',now()
        FROM admin_workspace.review_request CROSS JOIN generate_series(1,502) AS i WHERE id=$1 RETURNING id`, [id]);
    try {
      assert.equal((await send(reader, "mine", { topic: "other" })).status, 422);
      const firstPart = (await send(reader, "mine", { topic: "other", part: 1, window: "breach" })).data;
      const tail = (await send(reader, "mine", { topic: "other", part: 6, window: "breach" })).data;
      assert.equal(firstPart.total, 501);
      assert.equal(firstPart.items.length, 100);
      assert.equal(tail.items.length, 1);
      assert.equal(tail.items[0].row_id, rowId);
      assert(!firstPart.items.some((item) => item.id === tail.items[0].id));
      assert.equal((await send(admin, "mine", { topic: "other", part: 1 })).data.total, 0);
    } finally { await store.query("DELETE FROM admin_workspace.review_request WHERE company_id=$1 AND id=ANY($2::uuid[])", [company.id, volume.rows.map((item) => item.id)]); }
    console.log("PASS 501 个可见已办与失效引用分段、按行回溯、排除本人、办理时限、批量通知所属与并发冲突全批拒绝");
    const events = (await send(admin, "audit")).data.items;
    assert.equal(events.length, 7);
    assert.equal((await send(admin, "audit", { state: "opened" })).data.items.length, 3);
    assert.equal((await send(admin, "configure", { ...cfg, revision: 1, enabled: false })).status, 200);
    assert.equal((await send(reader, "submit", { ...body, version: originalRow.updatedAt.toISOString() })).status, 403);
    console.log("PASS 送审开关、匿名/CSRF/租户、禁自审、并发决策、原记录变更、本人消息、归档恢复和事务事件");
  }
  if (process.env.ADMIN_TEST_BOARDS === "1") {
    const send = (client, action, values = {}, csrf = true) => api(client, "/api/boards", {
      method: "POST", csrf, body: { className: "PublishRegression", ...values, action },
    });
    const publish = { role: role.data.objectId, days: 7, label: "待核", view };
    assert.equal((await send({}, "shared")).status, 401);
    assert.equal((await send(admin, "publish", publish, false)).status, 403);
    assert.equal((await send(other, "shared")).status, 404);
    assert.equal((await send(reader, "publish", publish)).status, 403);
    assert.equal((await send(admin, "publish", { ...publish, role: "other" })).status, 403);
    assert.equal((await send(admin, "publish", { ...publish, days: 91 })).status, 400);
    assert.equal((await send(admin, "publish", { ...publish, view: { ...view, company: "foreign" } })).status, 400);
    const first = await send(admin, "publish", publish);
    assert.equal(first.status, 200);
    const shared = await send(reader, "shared");
    assert.equal(shared.data.items.length, 1);
    assert.deepEqual(shared.data.items[0].view, view);
    assert.deepEqual(shared.data.roles, []);
    assert.equal((await send(reader, "withdraw", { id: first.data.id })).status, 403);
    assert.equal((await send(admin, "withdraw", { id: first.data.id })).status, 200);
    assert.equal((await send(reader, "shared")).data.items.length, 0);
    const second = await send(admin, "publish", publish);
    await require("../services/workspace-db.service").pool.query("UPDATE admin_workspace.role_view SET valid_until=now()-interval '1 second' WHERE id=$1", [second.data.id]);
    assert.equal((await send(reader, "shared")).data.items.length, 0);
    const store = require("../services/workspace-db.service").pool;
    const oldest = (await send(admin, "publish", { ...publish, label: "早期%_" })).data.id;
    const many = await store.query(`INSERT INTO admin_workspace.role_view(id,company_id,class_name,role_id,author,label,content,valid_until)
      SELECT gen_random_uuid(),company_id,class_name,role_id,author,'同名视图',content,valid_until
      FROM admin_workspace.role_view CROSS JOIN generate_series(1,100) WHERE id=$1 RETURNING id`, [oldest]);
    const legacy = (await send(admin, "shared")).data;
    assert(!legacy.items.some((item) => item.id === oldest));
    const single = (await send(admin, "resolve", { id: legacy.items[0].id })).data;
    assert.deepEqual(single.view, legacy.items[0].view);
    const bytes = [legacy, single].map((payload) => Buffer.byteLength(JSON.stringify(payload)));
    assert(bytes[1] * 20 < bytes[0]);
    console.log("PASS 同一管理员应用时复核配置，旧清单和单项响应 data 的 UTF-8 字节数", ...bytes);
    const last = (await send(reader, "catalog", { pageNumber: 6 })).data;
    assert.deepEqual(last.items.map((item) => item.id), [oldest]);
    assert.equal(last.more, false);
    assert.equal(last.items[0].author, undefined);
    assert.equal((await send(reader, "catalog", { mode: "soon", term: "%_" })).data.items[0].id, oldest);
    assert.deepEqual((await send(reader, "resolve", { id: oldest })).data.view, view);
    for (const action of ["replace", "retire"]) {
      assert.equal((await send(reader, action, { ...publish, id: oldest, ids: [oldest] })).status, 403);
      assert.equal((await send(admin, action, {}, false)).status, 403);
    }
    assert.equal((await send(other, "resolve", { id: oldest })).status, 404);
    assert.equal((await send(reader, "catalog", { roleId: publish.role })).status, 403);
    assert.equal((await send(reader, "catalog", { mode: "withdrawn" })).status, 403);
    assert.equal((await send(reader, "catalog", { mode: "expired" })).status, 403);
    assert.equal((await send(reader, "resolve", { id: second.data.id })).status, 404);
    assert.equal((await send(admin, "catalog", { mode: "expired" })).data.items[0].view, undefined);
    assert.equal((await send(admin, "catalog", { pageNumber: 0 })).status, 400);
    const revised = await Promise.all([1, 2].map(() => send(admin, "replace", { ...publish, id: oldest, label: "修订" })));
    assert.deepEqual(revised.map((item) => item.status).sort(), [200, 409]);
    const next = revised.find((item) => item.status === 200).data.id;
    assert.equal((await send(reader, "resolve", { id: oldest })).status, 404);
    assert.equal((await send(admin, "retire", { ids: [next, next] })).status, 400);
    assert.equal((await send(admin, "retire", { ids: [next, oldest] })).status, 409);
    assert.equal((await send(admin, "retire", { ids: [next, second.data.id] })).status, 409);
    assert.equal((await send(reader, "resolve", { id: next })).data.label, "修订");
    assert.equal((await send(admin, "retire", { ids: [next, many.rows[0].id] })).data.quantity, 2);
    assert.equal((await send(reader, "resolve", { id: next })).status, 404);
    const past = (await send(admin, "catalog", { mode: "withdrawn", term: "修订", roleId: publish.role })).data.items;
    assert.equal(past.length, 1);
    assert.equal(past[0].view, undefined);
    await store.query("DELETE FROM admin_workspace.role_view WHERE company_id=$1 AND id=ANY($2::uuid[])", [company.id, many.rows.map(({ id }) => id)]);
    console.log("PASS 第 101 个发布可检索与应用、字面条件、角色和历史最小披露、并发换版及过期混入拒绝整批撤回");
    const card = { kind: "sum", label: "正向合计", view, key: "amount", low: null, high: 54, revision: 0 };
    assert.equal((await send(reader, "add", { ...card, key: "name" })).status, 400);
    assert.equal((await send(reader, "add", { ...card, low: 56 })).status, 400);
    const saved = await send(reader, "add", card);
    assert.equal(saved.status, 200);
    assert.equal((await send(reader, "add", card)).status, 409);
    assert.equal((await send(admin, "metrics")).data.items.length, 0);
    const secondCard = await send(reader, "add", { ...card, kind: "maximum", label: "最大单笔", revision: 1 });
    assert.equal(secondCard.status, 200);
    const items = (await send(reader, "measure")).data.items;
    assert.equal(items[1].result.value, 10);
    assert.equal(items[1].result.at, items[0].result.at);
    assert.equal(items[0].result.value, 55);
    assert.equal(items[0].result.count, 11);
    assert.equal(items[0].result.state, "high");
    assert.equal((await send(reader, "metrics")).data.items[0].result, undefined);
    assert.equal((await send(reader, "remove", { id: items[0].id, revision: 2 })).status, 200);
    assert.equal((await send(reader, "remove", { id: items[1].id, revision: 3 })).status, 200);
    assert.equal((await send(reader, "metrics")).data.items.length, 0);
    console.log("PASS 岗位发布管理员边界、跨企/CSRF、主动撤回与过期、指标隔离及区间求和、版本并发和清理");
  }
  if (process.env.ADMIN_TEST_ACCESS === "1") {
    const send = (client, action, values = {}, csrf = true) => api(client, "/api/access", {
      method: "POST", csrf, body: { ...values, action },
    });
    const target = { person: account.id, pageId: route.id };
    const foreign = (await api(other, "/api/auth/session")).data.user.objectId;
    assert.equal((await send({}, "pages")).status, 401);
    assert.equal((await send(reader, "pages", {}, false)).status, 403);
    assert.equal((await send(reader, "pages", { person: foreign })).status, 403);
    assert.equal((await send(reader, "inspect", { pageId: "missing" })).status, 403);
    assert.equal((await send(admin, "pages", { person: foreign })).status, 404);
    assert.equal((await send(admin, "pages")).status, 403);
    for (const action of ["previous", "directory", "timeline", "backlog", "people", "certify", "certificates", "recheck"]) assert.equal((await send(reader, action)).status, 403);
    assert((await send(admin, "people")).data.people.some((item) => item.id === account.id));
    assert.equal((await send(admin, "backlog", {}, false)).status, 403);
    assert.equal((await send(admin, "directory", { term: "#" + foreign })).data.people.length, 0);
    assert.equal((await send(admin, "directory", { term: "#" + account.id })).data.people[0].id, account.id);
    assert.equal((await send(admin, "directory", { page: -1 })).status, 400);
    assert.equal((await send(reader, "cases", { person: foreign })).status, 403);
    const store = require("../services/workspace-db.service").pool;
    // 仅在集成脚本刚创建的一次性 PostgreSQL 写入无口令、无会话的同名容量样本。
    const prefix = crypto.randomBytes(3).toString("hex");
    const volume = await store.query(`INSERT INTO "_User" ("objectId",username,"name","company","role","isDelete","frozenUntil")
      SELECT $1::text||lpad(i::text,4,'0'),$1::text||i::text,'容量[同名]',$2,$3,i=502,
      CASE WHEN i=503 THEN now()+interval '1 day' ELSE NULL END FROM generate_series(1,503) AS i RETURNING "objectId"`,
    [prefix, company.id, role.data.objectId]);
    try {
      assert.equal((await send(admin, "people")).status, 400);
      const first = (await send(admin, "directory", { term: "容量[" })).data;
      const end = (await send(admin, "directory", { term: "容量[", page: 26 })).data;
      assert.equal(first.people.length, 20);
      assert.equal(first.more, true);
      assert.deepEqual(Object.keys(first.people[0]).sort(), ["id", "name"]);
      assert.equal(end.more, false);
      assert.deepEqual(end.people.map((row) => row.id), [prefix + "0501"]);
      assert.equal((await send(other, "directory", { term: "容量[" })).data.people.length, 0);
    } finally { await store.query('DELETE FROM "_User" WHERE "objectId"=ANY($1) AND "company"=$2', [volume.rows.map((row) => row.objectId), company.id]); }
    console.log("PASS 503 个同名样本，旧入口超限，新目录按字面搜索和末页排序，排除冻结、已删除及其他企业成员");
    assert.equal((await send(reader, "pages")).data.pages[0].id, route.id);
    const expected = (await send(reader, "inspect", target)).data;
    assert.deepEqual(expected.actions, ["query"]);
    assert.deepEqual((await send(admin, "inspect", target)).data, expected);
    const captured = { ...target, revision: 0, expected };
    assert.equal((await send(reader, "remember", captured)).status, 200);
    assert.equal((await send(reader, "remember", captured)).status, 409);
    assert.equal((await send(admin, "comparison", target)).status, 403);
    assert.deepEqual((await send(reader, "comparison", target)).data.diff.gained, []);
    assert.equal((await send(admin, "recheck", { id: "wrong" })).status, 400);
    const submission = { ...target, expected, capability: "edit", note: "维护价格" };
    assert.equal((await send(reader, "submit", { ...submission, expected: {} })).status, 409);
    assert.equal((await send(reader, "submit", { ...submission, note: "\n" })).status, 400);
    const ticket = (await send(reader, "submit", submission)).data;
    assert.equal((await send(reader, "submit", submission)).status, 409);
    await store.query("UPDATE admin_workspace.access_case SET created_at=now()-interval '169 hours' WHERE id=$1", [ticket.id]);
    assert.equal((await send(admin, "backlog")).data.stale, 1);
    assert.equal((await send(admin, "cases", { filter: "stale", person: account.id, capability: "edit", requested: true, className: "PublishRegression" })).data.items.length, 1);
    assert.equal((await send(reader, "cases", { capability: "remove" })).data.items.length, 0);
    assert.equal((await send(reader, "cases", { requested: "false" })).status, 400);
    const decision = { id: ticket.id, note: "按实际需要调整" };
    assert.equal((await send(reader, "accepted", decision)).status, 403);
    assert.equal((await send(admin, "cancelled", decision)).status, 404);
    assert.equal((await send(other, "accepted", decision)).status, 404);
    assert.equal((await send(other, "cases")).data.items.length, 0);
    const race = await Promise.all([send(admin, "accepted", decision), send(admin, "accepted", decision)]);
    assert.deepEqual(race.map((res) => res.status).sort(), [200, 409]);
    assert.equal((await send(admin, "verified", decision)).status, 409);
    assert.deepEqual((await send(reader, "inspect", target)).data, expected);
    const assessment = { ...target, expected, days: 7, decision: "adjust", note: "待补编辑权" };
    assert.equal((await send(admin, "certify", { ...assessment, days: 0 })).status, 400);
    const cert = (await send(admin, "certify", assessment)).data;
    assert.deepEqual((await send(admin, "backlog")).data, { open: 0, accepted: 1, stale: 0, due: 0, soon: 1, adjust: 1 });
    assert.equal((await send(admin, "certificates", { filter: "soon" })).data.items[0].id, cert.id);
    assert.equal((await send(other, "recheck", cert)).status, 404);
    assert.equal((await send(admin, "recheck", cert)).data.changed, false);
    assert.equal((await send(admin, "certificates", { filter: "adjust" })).data.items.length, 1);
    await require("../services/workspace-db.service").pool.query("UPDATE admin_workspace.certification SET due_at=now() WHERE id=$1", [cert.id]);
    assert.equal((await send(admin, "certificates", { filter: "due" })).data.items.length, 1);
    const setRole = (permissions) => api(admin, "/api/positions/" + role.data.objectId, {
      method: "PUT", body: { name: "业务检索岗", pagePermissions: [{ routeId: route.id, permissions }] },
    });
    assert.equal((await setRole(["permission:query", "permission:edit"])).status, 200);
    assert.equal((await send(admin, "verified", decision)).data.state, "verified");
    assert.equal((await send(admin, "recheck", cert)).data.changed, true);
    assert.equal((await send(admin, "certify", assessment)).status, 409);
    const current = (await send(reader, "inspect", target)).data;
    assert(current.actions.includes("edit"));
    const personal = (await send(reader, "comparison", target)).data;
    assert.deepEqual(personal.diff.gained, ["edit"]);
    assert.equal(personal.diff.areas, undefined);
    assert.equal((await send(reader, "forget", { ...target, revision: 1, expected: current })).data.diff, null);
    console.log("PASS 个人基准拒绝代理与过期写入，只显示新增权项，支持清除");
    const renewed = await send(admin, "certify", { ...assessment, expected: current, decision: "retain" });
    assert.equal(renewed.status, 200);
    const delta = (await send(admin, "previous", renewed.data)).data.previous;
    assert.deepEqual(delta.gained, ["edit"]);
    assert.equal(delta.from, "adjust");
    assert.equal(delta.to, "retain");
    assert.equal((await send(admin, "previous", cert)).data.previous, null);
    assert.equal((await send(other, "previous", renewed.data)).status, 404);
    assert.equal((await send(admin, "certificates", { filter: "due" })).data.items.length, 0);
    assert.equal((await send(admin, "certificates", { filter: "history" })).data.items.length, 2);
    assert.equal((await send(admin, "backlog")).data.adjust, 0);
    assert.deepEqual((await send(admin, "timeline", target)).data.items.map((row) => row.event), ["retain", "verified", "adjust", "accepted", "submitted"]);
    assert.equal((await send(other, "timeline", target)).data.items.length, 0);
    console.log("PASS 申请组合筛选、分阶段等待、最近结论到期概览、申请至复查轨迹与跨企隔离");
    const giveBack = (await send(reader, "submit", { ...submission, expected: current })).data;
    assert.equal((await send(reader, "cases", { filter: "open" })).data.items[0].requested, false);
    assert.equal((await send(reader, "cancelled", giveBack)).status, 200);
    assert.equal((await send(admin, "accepted", { ...decision, id: giveBack.id })).status, 409);
    const rejected = (await send(reader, "submit", { ...submission, expected: current })).data;
    assert.equal((await send(admin, "denied", { ...decision, id: rejected.id })).status, 200);
    assert.equal((await setRole(["permission:query"])).status, 200);
    console.log("PASS 权限自查、拒绝跨企与越权、变更意愿、竞争决策、批准不授权、实际岗位变更核验、到期和快照漂移、交回与拒绝");
  }
  if (process.env.ADMIN_TEST_RECORDS === "1") {
    const className = "PublishRegression";
    const send = (client, action, values = {}, csrf = true) => api(client, "/api/records", {
      method: "POST", csrf, body: { className, keys: ["name", "amount"], ...values, action },
    });
    const existing = (await api(reader, "/api/data/query", { method: "POST", body: { className, limit: 1 } })).data.data[0];
    const rowId = existing.objectId;
    const version = existing.updatedAt;
    const pin = { revision: 0, rowId, version, group: "待办" };
    assert.equal((await send({}, "folder")).status, 401);
    assert.equal((await send(reader, "policy", {}, false)).status, 403);
    assert.equal((await send(other, "folder")).status, 404);
    assert.equal((await send(reader, "pin", { ...pin, rowId: "missing" })).status, 404);
    assert.equal((await send(reader, "pin", { ...pin, version: "" })).status, 409);
    for (const keys of [["company"], ["bad"], ["name", "name"]]) assert.equal((await send(admin, "folder", { keys })).status, 400);
    assert.equal((await send(reader, "pin", pin)).status, 200);
    assert.equal((await send(reader, "pin", pin)).status, 409);
    assert.equal((await send(admin, "folder")).data.entries.length, 0);
    const entry = (await send(reader, "folder")).data.entries[0];
    assert.deepEqual(entry.values.map((v) => v.text), [existing.name, String(existing.amount)]);
    assert.equal(entry.changed, false);
    const move = { id: entry.id, group: "重点", revision: 1, version };
    assert.equal((await send(reader, "move", move)).status, 200);
    const source = await new Parse.Query(className).get(rowId, master);
    await source.save({ name: existing.name }, master);
    const changed = (await send(reader, "folder")).data.entries[0];
    assert.equal(changed.group, "重点");
    assert.equal(changed.changed, true);
    assert.equal((await send(reader, "seen", { ...move, revision: 2 })).status, 409);
    assert.equal((await send(reader, "seen", { ...move, revision: 2, version: changed.version })).status, 200);
    assert.equal((await send(reader, "folder")).data.entries[0].changed, false);
    assert.equal((await send(reader, "unpin", { ...move, revision: 3 })).status, 200);
    const toggle = { revision: 0, enabled: true };
    const post = { rowId, policy: 1, revision: 0, text: "库存异常", version: changed.version };
    assert.equal((await send(reader, "post", post)).status, 403);
    assert.equal((await send(reader, "toggle", toggle)).status, 403);
    assert.equal((await send(admin, "toggle", toggle)).status, 200);
    assert.equal((await send(admin, "toggle", toggle)).status, 409);
    assert.equal((await send(reader, "post", { ...post, text: "  " })).status, 400);
    assert.equal((await send(reader, "post", { ...post, version })).status, 409);
    const race = await Promise.all([send(reader, "post", post), send(reader, "post", post)]);
    assert.deepEqual(race.map((response) => response.status).sort(), [200, 409]);
    const first = (await send(admin, "discussion", post)).data.posts[0];
    assert.equal(first.mine, false);
    assert.equal(first.text, post.text);
    assert.equal((await send(other, "discussion", post)).status, 404);
    assert.equal((await send(reader, "resolve", { ...post, revision: 1 })).status, 403);
    const batch = { ids: [rowId, "missing"], policy: 1 };
    assert.equal((await send(admin, "digest", batch, false)).status, 403);
    assert.equal((await send(other, "digest", batch)).status, 404);
    for (const ids of [[], [rowId, rowId], Array.from({ length: 101 }, (_, i) => "row" + i), [{}]]) {
      assert.equal((await send(admin, "digest", { ...batch, ids })).status, 400);
    }
    const answer = { ...post, text: "跟进中", revision: 1, replyTo: first.id };
    assert.equal((await send(admin, "post", { ...answer, replyTo: "missing" })).status, 404);
    const marks = await Promise.all([send(admin, "readThread", answer), send(admin, "readThread", answer)]);
    assert.deepEqual(marks.map((item) => item.status).sort(), [200, 409]);
    assert.equal((await send(admin, "digest", batch)).data.entries[0].read, true);
    assert.equal((await send(admin, "post", answer)).status, 200);
    assert.equal((await send(admin, "readThread", answer)).status, 409);
    const digest = (await send(reader, "digest", batch)).data.entries;
    assert.equal(digest.length, 1);
    assert.equal(digest[0].replied, true);
    assert.equal(digest[0].joined, true);
    assert.equal(digest[0].count, 2);
    assert(!JSON.stringify(digest).includes(post.text));
    assert(!JSON.stringify(digest).includes(first.author));
    assert.equal((await send(admin, "discussion", post)).data.read, false);
    assert.equal((await send(admin, "digest", batch)).data.entries[0].replied, false);
    console.log("PASS 讨论摘要只含可见行且无正文和作者，跨企、CSRF、重复和超 100 行拒绝，同版已读竞争只成功一次，新版本重开未读，定向回复仅提示原作者");
    const reply = (await send(reader, "discussion", post)).data.posts[1];
    assert.equal(reply.replyTo, first.id);
    assert.equal((await send(reader, "redact", { ...post, id: reply.id, revision: 2 })).status, 403);
    assert.equal((await send(admin, "resolve", { ...post, revision: 2 })).status, 200);
    assert.equal((await send(reader, "post", { ...post, revision: 3 })).status, 403);
    assert.equal((await send(reader, "redact", { ...post, id: first.id, revision: 3 })).status, 200);
    assert(!JSON.stringify((await send(admin, "discussion", post)).data).includes(post.text));
    assert.equal((await send(admin, "reopen", { ...post, revision: 4 })).status, 200);
    assert.equal((await send(admin, "post", { ...answer, revision: 5 })).status, 404);
    assert.equal((await send(admin, "digest", batch)).data.entries[0].count, 1);
    assert.equal((await send(admin, "toggle", { revision: 1, enabled: false })).status, 200);
    assert.equal((await send(admin, "digest", batch)).status, 403);
    assert.equal((await send(reader, "discussion", post)).status, 403);
    console.log("PASS 私人分组、版本变化与重新核对、列限制、跨企、CSRF、讨论开关与并发、代撤拒绝、结清重开、撤回无原文");
    // 临时实例中透传 Parse 的真实 count 调用。确认入口参数无法抑制正常总数，且按行回查不再额外统计。
    const count = Parse.Query.prototype.count;
    let calls = 0;
    Parse.Query.prototype.count = function (...args) {
      if (this.className === className) calls++;
      return count.apply(this, args);
    };
    let rows;
    try {
      const found = await api(reader, "/api/data/query", { method: "POST", body: { className, limit: 2, count: false } });
      assert(found.data.count >= 2);
      rows = found.data.data.map((row) => ({ rowId: row.objectId, version: row.updatedAt }));
      assert.equal(calls, 1);
      const bulk = { rows, revision: 4, group: "候检" };
      assert.equal((await send(reader, "capture", bulk, false)).status, 403);
      assert.equal((await send(other, "capture", bulk)).status, 404);
      for (const invalid of [[], [null], [rows[0], rows[0]], Array(21).fill(rows[0])]) {
        assert.equal((await send(admin, "capture", { ...bulk, revision: 0, rows: invalid })).status, 400);
      }
      assert.equal((await send(admin, "capture", { ...bulk, revision: 0, rows: [rows[0], { ...rows[1], version: "" }] })).status, 409);
      assert.equal((await send(admin, "capture", { ...bulk, revision: 0, rows: [rows[0], { rowId: "missing" }] })).status, 404);
      const conflict = await Promise.all([send(reader, "capture", bulk), send(reader, "capture", bulk)]);
      assert.deepEqual(conflict.map((res) => res.status).sort(), [200, 409]);
      assert.equal((await send(reader, "capture", { ...bulk, revision: 5 })).status, 400);
      assert.equal((await send(reader, "folder")).data.entries.length, 2);
      assert.equal(calls, 1);
    } finally { Parse.Query.prototype.count = count; }
    const pair = (await send(reader, "folder")).data.entries.map(({ id, version }) => ({ id, version }));
    const plan = { ...pair[0], note: "核实包装规格", due: "2028-02-29", revision: 5 };
    for (const invalid of [{ due: "2026-02-29" }, { due: null }, { note: "x\n" }, { note: "长".repeat(241) }]) {
      assert.equal((await send(reader, "plan", { ...plan, ...invalid })).status, 400);
    }
    assert.equal((await send(admin, "plan", { ...plan, revision: 0 })).status, 404);
    assert.equal((await send(reader, "plan", plan)).status, 200);
    assert.equal((await send(reader, "finish", { ...plan, revision: 6 })).status, 200);
    assert.equal((await send(reader, "resume", { ...plan, revision: 7 })).status, 200);
    assert.equal((await send(reader, "finish", { ...plan, revision: 8 })).status, 200);
    assert.equal((await send(reader, "folder")).data.entries[0].finished, true);
    assert.deepEqual((await send(admin, "folder")).data.entries, []);
    const regroup = { revision: 9, rows: pair, group: "排班" };
    assert.equal((await send(reader, "clean", regroup)).status, 409);
    assert.equal((await send(reader, "regroup", { ...regroup, rows: [pair[0], pair[0]] })).status, 400);
    assert.equal((await send(reader, "regroup", { ...regroup, rows: [pair[0], { ...pair[1], version: "" }] })).status, 409);
    assert.equal((await send(reader, "folder")).data.entries[0].group, "候检");
    assert.equal((await send(reader, "regroup", regroup)).status, 200);
    for (const row of rows) {
      const current = await new Parse.Query(className).get(row.rowId, master);
      await current.save({ name: current.get("name") }, master);
    }
    const again = (await send(reader, "folder")).data.entries;
    assert.equal(again[0].note, plan.note);
    assert.equal(again[0].due, plan.due);
    assert(again[0].reopened && !again[0].finished && again.every((row) => row.changed && row.group === "排班"));
    assert.equal((await send(reader, "acknowledge", { ...regroup, revision: 10 })).status, 409);
    const targets = again.map(({ id, version }) => ({ id, version }));
    assert.equal((await send(reader, "acknowledge", { revision: 10, rows: targets })).status, 200);
    assert((await send(reader, "folder")).data.entries.every((row) => !row.changed && !row.finished));
    assert.equal((await send(reader, "plan", { ...targets[0], revision: 11, note: "", due: "" })).status, 200);
    assert.equal((await send(reader, "folder")).data.entries[0].note, "");
    console.log("PASS 私有跟进跨人隔离、改期与清空、完成和重开、原行变动恢复待办、批量收入竞争和整批回滚、分组及核对。普通查询 count 1，按行回查额外 count 0");
    const scoped = "FolderOrganizationTest";
    await new Parse.Schema(scoped).addString("name").addPointer("company", "Company").addPointer("organization", "Organization").save(master);
    require("../services/parse-data.service").clearSchemaCache();
    await new Parse.Object("Schema").save({ company, name: scoped, nickName: "组织记录夹", fields: {
      name: { type: "String", isTable: true, editComponent: "ElInput", chineseName: "名称" },
    } }, master);
    const areas = [];
    for (const name of ["甲组", "乙组"]) {
      const created = await api(admin, "/api/organization/nodes", { method: "POST", body: { name, type: "headquarters" } });
      assert.equal(created.status, 201);
      areas.push(await new Parse.Query("Organization").get(created.data.objectId, master));
    }
    const row = await new Parse.Object(scoped).save({ company, name: "原组织资料", organization: areas[0] }, master);
    const item = { className: scoped, keys: ["name"], rowId: row.id, version: row.updatedAt.toISOString(), revision: 0, group: "甲组私有", policy: 1 };
    assert.equal((await send(admin, "pin", item)).status, 200);
    assert.equal((await send(admin, "toggle", { ...item, enabled: true })).status, 200);
    assert.equal((await send(admin, "post", { ...item, text: "甲组内部说明" })).status, 200);
    const ref = (await send(admin, "folder", item)).data.entries[0];
    const privateNote = { ...item, id: ref.id, note: "甲组跟进", due: "2027-05-02", revision: 1 };
    assert.equal((await send(admin, "plan", privateNote)).status, 200);
    const scopedBatch = { ...item, ids: [row.id] };
    assert.equal((await send(admin, "digest", scopedBatch)).data.entries[0].stale, false);
    await row.save({ name: "原组织更新" }, master);
    assert.equal((await send(admin, "digest", scopedBatch)).data.entries[0].stale, true);
    await row.save({ organization: areas[1] }, master);
    assert.deepEqual((await send(admin, "digest", scopedBatch)).data.entries, []);
    console.log("PASS 变更后无人跟进的讨论可识别，转组织后连可见管理员也查不到上一组织摘要");
    assert.equal((await send(admin, "plan", { ...privateNote, revision: 2 })).status, 404);
    assert.equal((await send(admin, "discussion", item)).data.posts.length, 0);
    const hidden = (await send(admin, "folder", item)).data.entries[0];
    assert.deepEqual(Object.keys(hidden).sort(), ["id", "unavailable"]);
    await row.destroy(master);
    assert.equal((await send(admin, "discussion", item)).status, 404);
    const cleanup = { ...item, rows: [{ id: hidden.id }], revision: 2 };
    assert.equal((await send(admin, "clean", cleanup)).status, 200);
    assert.equal((await send(admin, "folder", item)).data.entries.length, 0);
    console.log("PASS 同企业行换组织后原分组、行号与讨论均不可见，删除后不可重开，失效引用可移除");
  }
  if (process.env.ADMIN_TEST_INTAKE === "1") await verifyIntake(admin, other, reader, company);
  if (process.env.ADMIN_TEST_GOVERNANCE === "1") {
    const context = await browser.newContext({ storageState: await page.context().storageState(), reducedMotion: "reduce", serviceWorkers: "block" });
    const second = await context.newPage();
    try {
      await verifyGovernance(admin, other, reader, second, company);
      if (process.env.ADMIN_TEST_CONTINUITY === "1") {
        await require("./continuity-check")({ admin, other, page: second, company, route, api, roleId: role.data.objectId });
      }
    } finally {
      await context.close();
    }
  }
  const results = await Promise.all([1, 2].map(() => api({ ...reader }, endpoint, { method: "POST", body })));
  assert.deepEqual(results.map((item) => item.status).sort(), [200, 409]);
  assert.equal((await api(reader, endpoint)).data.items.length, 1);
  assert.equal((await api(admin, endpoint)).data.items.length, 0);
  if (process.env.ADMIN_TEST_ORGANIZER === "1") {
    await require("./view-organizer-check").apiCheck({ reader, admin, other, api, endpoint });
  }
  let taskId, listId;
  if (process.env.ADMIN_TEST_DESK === "1") {
    const task = { title: "权限测试", priority: "normal", due: "", page: route.id };
    const added = await api(reader, "/api/account/desk", { method: "POST", body: { action: "add", revision: 0, task } });
    assert.equal(added.status, 200);
    assert.equal(added.data.tasks.length, 1);
    taskId = added.data.tasks[0].id;
    if (process.env.ADMIN_TEST_CHECKLISTS === "1") {
      const step = { page: route.id, offset: 0, priority: "normal", title: "岗位检查" };
      const saved = await api(reader, "/api/account/desk", { method: "POST", body: { action: "saveChecklist",
        revision: added.data.revision, id: null, template: { name: "权限专用", steps: [step, { ...step, page: null }] } } });
      assert.equal(saved.status, 200);
      listId = saved.data.checklists[0].id;
      const own = await api(admin, "/api/account/desk", { method: "POST", body: { action: "checklists" } });
      assert.deepEqual(own.data.checklists, []);
    }
    assert.equal((await api(admin, "/api/account/desk")).data.tasks.length, 0);
  }
  account.unset("role");
  await account.save(null, master);
  if (process.env.ADMIN_TEST_NARROW === "1") {
    for (const resultMode of ["rows","count","probe"]) {
      assert.equal((await api(reader,"/api/data/query",{ method:"POST",body:{ className:"PublishRegression",resultMode } })).status,403);
    }
    console.log("PASS 撤岗后既有会话行、总数与探测均拒绝");
  }
  if (process.env.ADMIN_TEST_PRESETS === "1") {
    assert.equal((await api(reader, "/api/export-presets", { method: "POST",
      body: { action: "list", className: "PublishRegression" } })).status, 403);
    console.log("PASS 撤岗后旧会话不能读个人交接方案");
  }
  if (process.env.ADMIN_TEST_RECORDS === "1") {
    for (const action of ["folder", "policy", "discussion", "plan", "capture", "clean", "regroup", "digest"]) {
      assert.equal((await api(reader, "/api/records", { method: "POST", body: { action, className: "PublishRegression" } })).status, 403);
    }
    console.log("PASS 撤岗后原会话不能再读记录夹和讨论");
  }
  if (process.env.ADMIN_TEST_ACCESS === "1") {
    assert.equal((await api(reader, "/api/access", { method: "POST", body: { action: "inspect", pageId: route.id } })).status, 403);
    assert.equal((await api(reader, "/api/access", { method: "POST", body: { action: "comparison", pageId: route.id } })).status, 403);
    const items = (await api(admin, "/api/access", { method: "POST", body: { action: "certificates" } })).data.items;
    assert.equal((await api(admin, "/api/access", { method: "POST", body: { action: "recheck", id: items[0].id } })).status, 403);
    console.log("PASS 撤岗阻断权限快照重查与已登录本人自检");
  }
  if (process.env.ADMIN_TEST_BOARDS === "1") {
    for (const action of ["shared", "measure", "metrics"]) {
      assert.equal((await api(reader, "/api/boards", { method: "POST", body: { className: "PublishRegression", action } })).status, 403);
    }
    console.log("PASS 撤权后旧登录无法读取岗位视图和本人指标");
  }
  if (process.env.ADMIN_TEST_FLOW === "1") {
    for (const action of ["info", "inbox", "mine"]) {
      const result = await api(reader, "/api/review", { method: "POST", body: { action, className: "PublishRegression" } });
      assert.equal(result.status, 403);
    }
    console.log("PASS 已登录普通账号撤权后无法读取送审申请和通知");
  }
  if (process.env.ADMIN_TEST_DESK === "1") {
    const restricted = await api(reader, "/api/account/desk");
    assert.deepEqual(restricted.data.tasks, []);
    assert.deepEqual(restricted.data.pages, []);
    if (process.env.ADMIN_TEST_LOAD === "1") {
      assert(taskId);
      for (const action of ["effort","previewLoad","scheduleLoad"]) {
        assert.equal((await api(reader, "/api/account/desk", { method: "POST", body: {
          action, id: taskId, selected: [taskId], start: "2026-12-28", count: 3, estimate: 1, spent: null, revision: restricted.data.revision,
        } })).status, 404);
      }
      console.log("PASS 旧会话撤权后不可修改工时、查看旧事项试排或提交日期");
    }
    if (process.env.ADMIN_TEST_CHECKLISTS === "1") {
      const list = await api(reader, "/api/account/desk", { method: "POST", body: { action: "checklists" } });
      assert(listId);
      assert.deepEqual(list.data.checklists, []);
      for (const action of ["dropChecklist", "runChecklist", "saveChecklist"]) {
        assert.equal((await api(reader, "/api/account/desk", { method: "POST", body: {
          action, id: listId, revision: list.data.revision,
        } })).status, 404);
      }
      console.log("PASS 同企业人员清单隔离，撤岗后整套隐藏，已知模板标识也不能启动、覆盖或删除");
    }
    if (process.env.ADMIN_TEST_PLANNING === "1") {
      assert(taskId);
      for (const action of ["settle","reschedule"]) {
        assert.equal((await api(reader, "/api/account/desk", { method: "POST", body: {
          action, revision: restricted.data.revision, rows: [{ id: taskId, due: "2028-01-11" }],
        } })).status, 404);
      }
      console.log("PASS 撤岗后原会话不能改期或结清不可见待办");
    }
    console.log("PASS 工作台同租户用户隔离和撤权后关联事项隐藏");
  }
  assert.equal((await api(reader, endpoint)).status, 403);
  assert.equal((await api(reader, endpoint, { method: "POST", body })).status, 403);
  console.log("PASS 个人视图并发写入、同企隔离、跨企、撤权、CSRF、字段和条件校验");
  const launch = page.getByRole("button", { name: /^个人视图（/ });
  await launch.click();
  const dialog = page.getByRole("dialog", { name: "个人视图" });
  await dialog.getByPlaceholder("视图名称，如待处理订单").fill("金额复核");
  await dialog.getByRole("button", { name: "上移金额" }).click();
  await dialog.getByText("宽松", { exact: true }).click();
  await dialog.getByRole("button", { name: "保存新视图" }).click();
  await dialog.getByRole("button", { name: "设为默认" }).click();
  await dialog.getByText("取消默认", { exact: true }).waitFor();
  await run(process.execPath, ["scripts/migrate-workspace.js"], "已有视图时重复迁移");
  const saved = (await api(admin, endpoint)).data;
  assert.deepEqual(saved.items[0].view.where, { amount: [-1.25, 10] });
  assert.equal(saved.items[0].view.density, "large");
  assert.deepEqual(saved.items[0].view.columns, ["amount", "name"]);
  if (process.env.ADMIN_TEST_RECOVER_VIEWS === "1") await require("./view-recovery-browser")(page);
  await page.reload();
  await page.getByText(/共\s*12\s*条/).first().waitFor();
  const header = page.locator(".common-table__data .el-table__header-wrapper th");
  assert.match(await header.first().innerText(), /金额/);
  await page.locator(".common-table__data.el-table--large").waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await launch.click();
  await dialog.getByText("名称", { exact: true }).click();
  assert.equal(await dialog.getByRole("checkbox", { name: "名称" }).isChecked(), false);
  assert(await dialog.evaluate((box) => box.scrollWidth <= box.clientWidth + 2));
  if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, "views-mobile.png") });
  await dialog.getByRole("button", { name: "仅应用布局" }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await header.getByText("名称", { exact: true }).count(), 0);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole("button", { name: "导出", exact: true }).click();
  const exporter = page.locator(".el-dialog:visible");
  await exporter.getByText(/已加载 10 条/).waitFor();
  await exporter.locator(".el-table__body-wrapper .el-checkbox").first().click();
  const waitDownload = page.waitForEvent("download");
  await exporter.getByRole("button", { name: "确认", exact: true }).click();
  const text = await fs.readFile(await (await waitDownload).path(), "utf8");
  assert(text.includes("金额") && !text.includes("名称") && !text.includes("记录-1.25元"));
  await exporter.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "恢复原表" }).click();
  await page.getByText(process.env.ADMIN_TEST_INTAKE === "1" ? /共\s*16\s*条/ : /共\s*14\s*条/).first().waitFor();
  await page.getByRole("button", { name: "金额复核 · 默认" }).click();
  await page.getByText(/共\s*12\s*条/).first().waitFor();
  const record = await new Parse.Query("Schema").equalTo("name", "PublishRegression").equalTo("company", company).first(master);
  const fields = record.get("fields");
  await record.save({ fields: { ...fields, amount: { ...fields.amount, isFilter: false } } }, master);
  const stale = (await api(admin, endpoint)).data.items[0];
  assert(stale.stale && !stale.view);
  if (process.env.ADMIN_TEST_ORGANIZER === "1") {
    await record.save({ fields: { ...fields, amount: { ...fields.amount, editComponent: "ElInputPassword" } } }, master);
    const hidden = (await api(admin,endpoint)).data.items[0];
    assert(hidden.stale && !hidden.view);
    const command = { revision: saved.revision, id: stale.id, action: "copy", name: "禁止复制" };
    assert.equal((await api(admin,endpoint,{ method: "POST",body: command })).status,400);
    await record.save({ fields: { ...fields, amount: { ...fields.amount, isFilter: false } } }, master);
    console.log("PASS 已保存的列变为密码控件后旧视图失效、不回显、不允许复制");
  }
  const deleted = await api(admin, endpoint, { method: "POST", body: { revision: saved.revision, action: "delete", id: stale.id } });
  assert.deepEqual(deleted.data.items, []);
  assert.equal(deleted.data.defaultId, null);
  await record.save({ fields }, master);
  console.log("PASS 真实浏览器保存成功条件、默认恢复、列顺序与间距、390px 布局、原表切换、字段失效与清理");
}

/**
 * 为隔离企业建立普通岗位及 11 位成员，验证普通成员与其他企业不能预览，且页面预览不写入。
 * @param {object} admin 隔离企业管理员会话。
 * @param {object} foreign 另一企业管理员会话。
 * @param {import("playwright").Page} page 已真实登录的隔离浏览器。
 * @returns {Promise<void>} 全程使用临时数据，失败中止并由上层清理。
 */
async function verifyPositionPreview(admin, foreign, page) {
  const Parse = require("parse/node");
  const master = { useMasterKey: true };
  const company = await new Parse.Query("Company").get((await api(admin, "/api/auth/session")).data.company.objectId, master);
  const foreignCompany = await new Parse.Query("Company").get((await api(foreign, "/api/auth/session")).data.company.objectId, master);
  assert.equal((await api(admin, "/api/schema", {
    method: "POST", body: { className: "RolePreviewBusiness", fields: [{ name: "name", type: "String" }] },
  })).status, 201);
  const route = await new Parse.Object("Route").save({
    company, name: "权限测试页", path: "impact", targetClass: "RolePreviewBusiness", pageComponent: "/Wrapper",
  }, master);
  const second = await new Parse.Object("Route").save({ company, name: "辅助页", path: "secondary", pageComponent: "/Wrapper" }, master);
  const crossRoute = await new Parse.Object("Route").save({ company: foreignCompany, name: "异企页面", path: "other", pageComponent: "/Wrapper" }, master);
  const current = { routeId: route.id, permissions: ["permission:query"] };
  const created = await api(admin, "/api/positions", {
    method: "POST", body: { name: "授权预览岗", pagePermissions: [current] },
  });
  assert.equal(created.status, 201);
  const role = await new Parse.Query("Role").get(created.data.objectId, master);
  const path = `/api/positions/${role.id}/preview`;
  const password = crypto.randomBytes(24).toString("hex");
  const prefix = `preview-${crypto.randomUUID()}`;
  for (let index = 0; index < 11; index++) {
    const sequence = String(index).padStart(2, "0");
    await new Parse.User().signUp({
      company, username: `${prefix}-${sequence}`, password, name: `岗位成员${sequence}`, role, isDelete: index === 10,
    }, master);
  }
  const member = await login(`${prefix}-00`, password);
  const body = { name: "新名称", pagePermissions: [
    { routeId: route.id, permissions: ["permission:query", "permission:edit"] },
    { routeId: second.id, permissions: ["permission:query"] },
  ] };
  assert.equal((await api(member, path, { method: "POST", body })).status, 403);
  assert.equal((await api(admin, path, { method: "POST", body, csrf: false })).status, 403);
  assert.equal((await api(foreign, path, { method: "POST", body })).status, 404);
  for (const invalid of [{ page: 0 }, { page: "2" }, { pagePermissions: [current, current] }, {
    pagePermissions: [{ routeId: crossRoute.id, permissions: ["permission:query"] }],
  }]) {
    assert.equal((await api(admin, path, { method: "POST", body: { ...body, ...invalid } })).status, 400);
  }
  const first = await api(admin, path, { method: "POST", body });
  assert.equal(first.status, 200);
  assert.equal(first.response.headers.get("cache-control"), "no-store");
  assert.equal(first.data.total, 11);
  assert.equal(first.data.disabled, 1);
  assert.equal(first.data.members.length, 10);
  assert.deepEqual(Object.keys(first.data.members[0]).sort(), ["disabled", "name", "objectId", "username"]);
  assert.deepEqual(first.data.changes.map((item) => item.kind), ["update", "add"]);
  assert.deepEqual(first.data.changes[0].added, ["permission:edit"]);
  const next = await api(admin, path, { method: "POST", body: { page: 2, pagePermissions: [] } });
  assert.equal(next.data.members.length, 1);
  assert.equal(next.data.members[0].disabled, true);
  assert.equal(next.data.changes[0].kind, "remove");
  assert.deepEqual(next.data.changes[0].removed, ["permission:query"]);
  const restricted = { className: "RolePreviewBusiness", sort: { field: "createdAt", direction: "desc" } };
  assert.equal((await api(member, "/api/data/query", { method: "POST", body: restricted })).status, 200);
  assert.equal((await api(member, "/api/data/RolePreviewBusiness", { method: "POST", body: { attributes: { name: "未授权" } } })).status, 403);
  console.log("PASS 岗位预览检查管理员、CSRF、跨租户、按钮增减、关联成员分页和最小字段");

  await page.goto(`${process.env.PUBLIC_ORIGIN}/system/position`);
  const row = page.locator(".el-table__body-wrapper tr").filter({ hasText: "授权预览岗" }).first();
  await row.getByRole("button", { name: "编辑权限", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "编辑岗位权限" });
  await dialog.getByPlaceholder("例如：区域运营专员").fill("草稿岗位");
  const currentNode = dialog.locator(".el-tree-node__content").filter({ hasText: "权限测试页" }).first();
  assert.equal(await currentNode.getByRole("checkbox", { name: "权限测试页" }).isChecked(), true);
  await currentNode.locator(".el-checkbox").click();
  assert.equal(await currentNode.getByRole("checkbox", { name: "权限测试页" }).isChecked(), false);
  await dialog.getByRole("button", { name: "预览变更" }).click();
  const preview = page.getByRole("dialog", { name: "岗位变更预览" });
  await preview.getByText("授权预览岗 → 草稿岗位", { exact: true }).waitFor();
  await preview.getByText(/移除页面.*权限测试页/).waitFor();
  await preview.getByText(/关联成员 11 人，其中停用 1 人/).waitFor();
  await preview.locator(".el-pager").getByText("2", { exact: true }).click();
  await preview.getByText(/岗位成员10/).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await preview.evaluate((element) => element.scrollWidth <= element.clientWidth + 2));
  await preview.getByRole("button", { name: "返回编辑" }).click();
  await preview.waitFor({ state: "hidden" });
  assert.equal(await dialog.getByPlaceholder("例如：区域运营专员").inputValue(), "草稿岗位");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  const stored = (await api(admin, "/api/positions/overview")).data.positions.find((item) => item.objectId === role.id);
  assert.equal(stored.name, "授权预览岗");
  assert.deepEqual(stored.pagePermissions, [current]);
  console.log("PASS 真实岗位编辑、预览差异与第 2 页、390px 返回保留草稿、取消后授权未变");

  const grant = await new Parse.Query("AllotPermission").equalTo("role", role).first(master);
  // 临时数据模拟历史错配，确保外企业的授权记录永远不授予本企业操作权限。
  await grant.save({ company: foreignCompany }, master);
  assert.equal((await api(member, "/api/data/query", { method: "POST", body: restricted })).status, 403);
  await grant.save({ company }, master);
  assert.equal((await api(member, "/api/data/query", { method: "POST", body: restricted })).status, 200);
  console.log("PASS 当前企业与岗位授权取交集，外企业历史记录不生效");

  await row.getByRole("button", { name: "编辑权限", exact: true }).click();
  await currentNode.locator(".el-checkbox").click();
  const saved = page.waitForResponse((response) => response.url().endsWith(`/api/positions/${role.id}`) && response.request().method() === "PUT");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  assert.equal((await saved).status(), 200);
  await dialog.waitFor({ state: "hidden" });
  assert.equal((await api(member, "/api/data/query", { method: "POST", body: restricted })).status, 403);
  console.log("PASS 真实岗位页显式保存撤回页面后，旧登录后续业务查询被拒绝");
}

/**
 * 从真实首页使用键盘、移动工作台和待办。仅在隔离数据库写合成内容。
 * @param {object} admin 真实企业管理员。 @param {object} other 另一租户管理员。
 * @param {import("playwright").Page} page 真实登录后的首页。 @returns {Promise<void>} 断言失败中止集成。
 */
async function verifyDesk(admin, other, page) {
  const url = "/api/account/desk";
  const snapshot = await api(admin, url);
  assert.equal(snapshot.status, 200);
  assert.equal(snapshot.data.tracking, false);
  assert(snapshot.data.pages.length >= 6);
  const pageId = snapshot.data.pages[0];
  const base = { method: "POST", body: { revision: snapshot.data.revision, action: "pin", page: pageId } };
  assert.equal((await api({}, url)).status, 401);
  assert.equal((await api(admin, url, { ...base, csrf: false })).status, 403);
  assert.equal((await api(other, url, { ...base, body: { ...base.body, revision: (await api(other, url)).data.revision } })).status, 403);
  assert.equal((await api(admin, url, { method: "POST", body: { ...base.body, action: "visit" } })).status, 403);
  assert.equal((await api(admin, url, { method: "POST", body: { ...base.body, page: "https://example.invalid" } })).status, 403);
  const task = { title: "核对", priority: "high", due: "2026-02-31", page: null };
  assert.equal((await api(admin, url, { method: "POST", body: { revision: snapshot.data.revision, action: "add", task } })).status, 400);
  await page.keyboard.press("Control+k");
  const finder = page.getByRole("dialog", { name: "搜索菜单" });
  const input = finder.getByPlaceholder("输入菜单、模块或路径");
  await input.fill("system/member");
  await finder.getByRole("button", { name: "固定成员管理" }).click();
  await finder.getByRole("button", { name: "取消固定成员管理" }).waitFor();
  await input.fill("system/position");
  await finder.getByRole("button", { name: "固定岗位管理" }).click();
  await finder.getByText("置顶", { exact: true }).click();
  await finder.getByText("置顶", { exact: true }).waitFor({ state: "hidden" });
  await input.press("Escape");
  await finder.waitFor({ state: "hidden" });
  assert.match(await page.locator(".quick-action").first().innerText(), /岗位管理/);
  const desk = page.getByRole("region", { name: "我的工作台" });
  await desk.getByText("跨设备同步", { exact: true }).click();
  await desk.getByText(/访问一个业务页面后/).waitFor();
  await desk.getByRole("button", { name: "添加待办" }).click();
  const form = page.getByRole("dialog", { name: "添加待办" });
  await form.getByPlaceholder("例如复核新成员的岗位").fill("复核成员岗位");
  await form.locator(".el-select").click();
  await page.getByRole("option", { name: /系统.*成员管理/ }).first().click();
  await form.locator("input[type=date]").fill("2020-02-29");
  await form.getByText("重要", { exact: true }).click();
  await form.getByRole("button", { name: "保存待办" }).click();
  await desk.getByText("复核成员岗位", { exact: true }).waitFor();
  await page.reload();
  await desk.getByRole("button", { name: "逾期 1" }).click();
  await desk.getByText(/已逾期/).waitFor();
  assert.equal((await api(other, url)).data.tasks.length, 0);
  const saved = (await api(admin, url)).data;
  assert.equal(saved.tasks[0].priority, "high");
  assert.equal(saved.pins.length, 2);
  assert.equal((await api(admin, url, base)).status, 409);
  assert(saved.tasks[0].page);
  await page.setViewportSize({ width: 390, height: 844 });
  await desk.scrollIntoViewIfNeeded();
  assert(await desk.evaluate((box) => box.scrollWidth <= box.clientWidth + 2));
  if (process.env.ADMIN_TEST_SCREENSHOTS) await desk.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, "workbench.png") });
  await desk.getByText("前往成员管理", { exact: true }).click();
  await page.waitForURL(/\/system\/member$/);
  await page.waitForFunction(async () => (await (await fetch("/api/account/desk")).json()).data?.recent?.length === 1, null, { polling: 400 });
  await page.getByRole("button", { name: "搜索菜单", exact: true }).click();
  await input.fill("system/position");
  await input.press("ArrowDown");
  await input.press("Enter");
  await page.waitForURL(/\/system\/position$/);
  await page.waitForFunction(async () => (await (await fetch("/api/account/desk")).json()).data?.recent?.length === 2, null, { polling: 400 });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`${process.env.PUBLIC_ORIGIN}/home`);
  await desk.getByText("清空最近访问", { exact: true }).click();
  await page.locator(".el-message-box").getByRole("button", { name: "确认" }).click();
  await desk.getByText(/访问一个业务页面后/).waitFor();
  await desk.getByText("跨设备同步", { exact: true }).click();
  await page.locator(".el-message-box").getByRole("button", { name: "确认" }).click();
  await desk.getByText(/开启后仅记住/).waitFor();
  await desk.locator(".desk__row .el-checkbox").click();
  await page.waitForFunction(() => document.activeElement === document.querySelector(".desk h2"));
  console.log("PASS 结单后空列表焦点回到工作台标题");
  await desk.getByRole("button", { name: "已完成 1" }).click();
  await desk.getByText("清理已完成", { exact: true }).click();
  await page.locator(".el-message-box").getByRole("button", { name: "确认" }).click();
  await desk.getByText("此分类暂无事项。").waitFor();
  const end = (await api(admin, url)).data;
  assert.equal(end.tracking, false);
  assert.deepEqual(end.recent, []);
  assert.deepEqual(end.tasks, []);
  if (process.env.ADMIN_TEST_SLOTS === "1") {
    await require("./slots-browser")({ admin, other, api, page, desk, url });
    end.revision = (await api(admin, url)).data.revision;
  }
  if (process.env.ADMIN_TEST_PROGRESS === "1") {
    await require("./progress-browser")({ admin, other, api, page, desk, url });
    end.revision = (await api(admin, url)).data.revision;
  }
  if (process.env.ADMIN_TEST_JOURNAL === "1") {
    await require("./journal-browser")({ admin, other, api, page, desk, url });
    end.revision = (await api(admin, url)).data.revision;
  }
  if (process.env.ADMIN_TEST_TASK_BATCH === "1") {
    await require("./task-batch-browser")({ admin, other, api, page, desk, url });
    end.revision = (await api(admin, url)).data.revision;
  }
  if (process.env.ADMIN_TEST_TASK_REVIEW === "1") {
    await require("./task-review-browser")({ admin, other, api, page, desk, url });
    end.revision = (await api(admin, url)).data.revision;
  }
  if (process.env.ADMIN_TEST_LOAD === "1") {
    await require("./load-check")({ admin, other, api, page, desk, url, pageId });
    end.revision = (await api(admin, url)).data.revision;
  }
  if (process.env.ADMIN_TEST_PLANNING === "1") {
    await require("./planning-check")({ admin, other, api, page, desk, url, end, pageId });
  }
  if (process.env.ADMIN_TEST_CHECKLISTS === "1") {
    await require("./checklists-browser")({ admin, other, api, page, desk, url, pageId });
  }
  console.log("PASS 工作台键盘与窄屏检索、固定置顶、跨租户、版本冲突、关联待办、逾期、同步与清空");
}

/** @returns {Promise<void>} 执行持久化、安全边界及真实 SPA 验证，finally 回收全部测试服务和临时集群。 */
async function main() {
  const dist = path.resolve(root, "../vue_admin/dist");
  try { await fs.access(path.join(dist, "index.html")); }
  catch { throw new Error("请先在相邻 vue_admin 仓库执行 npm run build。"); }
  temporary = await fs.mkdtemp(path.join(os.tmpdir(), "shumian-integration-"));
  const databasePort = await freePort();
  const internalPort = await freePort();
  const publicPort = await freePort();
  const frontendPort = await freePort();
  await fs.writeFile(path.join(temporary, "empty.env"), "", "utf8");
  Object.assign(process.env, {
    ENV_FILE: path.join(temporary, "empty.env"), DOTENV_CONFIG_QUIET: "true", NODE_ENV: "development",
    DATABASE_URI: `postgres://qa_owner@127.0.0.1:${databasePort}/qa_admin`, COLLAB_DATABASE_URI: "",
    PARSE_APP_ID: crypto.randomUUID(), PARSE_MASTER_KEY: crypto.randomBytes(32).toString("hex"),
    AUTH_JWT_SECRET: crypto.randomBytes(32).toString("hex"), AUTH_COOKIE_NAME: "isolated_admin_session",
    PARSE_INTERNAL_HOST: "127.0.0.1", PARSE_INTERNAL_PORT: String(internalPort),
    PARSE_INTERNAL_URL: `http://127.0.0.1:${internalPort}/parse`, PORT: String(publicPort),
    PUBLIC_ORIGIN: `http://127.0.0.1:${frontendPort}`, CORS_ORIGINS: `http://127.0.0.1:${frontendPort}`,
    COLLAB_ALLOWED_ORIGINS: `http://127.0.0.1:${frontendPort}`, OFFICE_DOCUMENT_SERVER_URL: "", OFFICE_INTERNAL_URL: "", OFFICE_JWT_SECRET: "",
    UPLOAD_STORAGE_DIR: path.join(temporary, "uploads"), COLLAB_STORAGE_DIR: path.join(temporary, "collab"),
    CAMERA_STORAGE_DIR: path.join(temporary, "camera"), CAMERA_ENCRYPTION_KEY: crypto.randomBytes(32).toString("base64"),
    INITIAL_ADMIN_USERNAME: `qa-${crypto.randomUUID()}`, INITIAL_ADMIN_PASSWORD: crypto.randomBytes(24).toString("hex"),
  });
  try {
    const dataDirectory = path.join(temporary, "pgdata");
    await run(pgTool("initdb"), ["-D", dataDirectory, "-U", "qa_owner", "-A", "trust", "--no-locale", "-E", "UTF8"], "创建临时数据库集群");
    // 测试客户端只使用回环 TCP，关闭不需要的 Unix 套接字，避免依赖系统运行目录。
    const socketOption = process.platform === "win32" ? "" : " -c unix_socket_directories=";
    await run(pgTool("pg_ctl"), ["-D", dataDirectory, "-l", path.join(temporary, "postgres.log"), "-w", "-t", "30", "-o", `-h 127.0.0.1 -p ${databasePort} -F${socketOption}`, "start"], "启动临时数据库");
    clusterStarted = true;
    await run(pgTool("createdb"), ["-h", "127.0.0.1", "-p", String(databasePort), "-U", "qa_owner", "qa_admin"], "创建测试库");
    const express = require("express");
    const logger = require("../lib/logger");
    logger.info = logger.warn = logger.error = () => {};
    parseServer = require("../services/parse-runtime").createParseServer();
    await parseServer.start();
    assert.equal(parseServer.config.enableLiveQueryClassLevelPermissionRoles, false);
    console.log("PASS 已启动的 Parse 实例不凭角色类权限开放订阅");
    const internal = express();
    internal.use("/parse", parseServer.app);
    parseServer.server = http.createServer(internal);
    await listen(parseServer.server, internalPort);
    await run(process.execPath, ["scripts/seed-initial-data.js"], "隔离数据初始化");
    await run(process.execPath, ["scripts/migrate-collab.js"], "隔离协同迁移");
    if (process.env.ADMIN_TEST_POLICY === "1") {
      // 仅在上面刚创建的临时数据库建立上一版工作区，保留一条无身份的合成旧规则。
      const { pool } = require("../services/workspace-db.service");
      for (const file of ["001_preferences", "002_intake"]) {
        await pool.query(await fs.readFile(path.join(root, "migrations/workspace", file + ".sql"), "utf8"));
      }
      await pool.query("INSERT INTO admin_workspace.quality_policy(company_id,class_name,revision,rules) VALUES ($1,$2,7,$3)",
        ["legacy-test", "OldLedger", JSON.stringify([{ key: "stock", kind: "min", value: "1" }])]);
      assert(process.env.npm_execpath, "请从 npm run test:integration 运行迁移验收");
      await run(process.execPath, [process.env.npm_execpath, "run", "migrate:workspace"], "执行 npm run migrate:workspace");
    }
    await run(process.execPath, ["scripts/migrate-workspace.js"], "个人工作区迁移");
    if (process.env.ADMIN_TEST_POLICY === "1") {
      const { pool } = require("../services/workspace-db.service");
      const legacy = await pool.query("SELECT revision,source,fields,actor,rules FROM admin_workspace.policy_history WHERE company_id=$1", ["legacy-test"]);
      assert.deepEqual(legacy.rows, [{ revision: 7, source: "legacy", fields: null, actor: null, rules: [{ key: "stock", kind: "min", value: "1" }] }]);
      console.log("PASS 旧工作区实际 npm 迁移与重复执行，保留当前版本且不补造操作人和类型");
    }
    await run(process.execPath, ["scripts/migrate-camera.js"], "隔离视频迁移");
    await listen(http.createServer(require("../app-factory").createPublicApp()), publicPort);
    console.log("PASS 独立 PostgreSQL/Parse/BFF 启动与首次初始化，现有环境未改动");

    /**
     * 在隔离端口启动配套构建和真实 Chromium，无参数。代理不替换业务响应。
     * @returns {Promise<void>} 写入本次浏览器句柄。启动异常继续抛出，由外层 finally 统一关闭。
     */
    async function startBrowser() {
      const frontend = express();
      // 转发原始请求流；保持 SPA 与 BFF 同源，不替换任何业务响应。
      frontend.use("/api", (req, res) => {
        const upstream = http.request({ hostname: "127.0.0.1", port: publicPort, path: req.originalUrl, method: req.method, headers: req.headers }, (response) => {
          res.writeHead(response.statusCode, response.headers); response.pipe(res);
        });
        upstream.on("error", () => { res.status(502).end(); });
        req.pipe(upstream);
      });
      // 仅在隔离测试中使用配套 Web 手册的完整关闭示例，保持构建产物及业务代理不变。
      if (process.env.ADMIN_TEST_WEATHER === "off") {
        const example = path.resolve(dist, "../docs/config.restricted.example.js");
        await fs.access(example);
        /** @param {object} req 本地站点的配置请求。@param {object} res 仅发送公开示例。@returns {void} 读取错误交给 Express。 */
        frontend.get("/config.js", (req, res) => res.sendFile(example));
      }
      frontend.use(express.static(dist));
      frontend.use((req, res) => res.sendFile(path.join(dist, "index.html")));
      await listen(http.createServer(frontend), frontendPort);
      const { chromium } = require("playwright");
      // 允许使用已安装的 Chromium；未指定时保留 Playwright 默认浏览器及 Windows Edge 行为。
      const browserExecutable = process.env.ADMIN_UI_BROWSER_EXECUTABLE;
      browser = await chromium.launch({ headless: true, ...(browserExecutable
        ? { executablePath: browserExecutable }
        : { channel: process.env.ADMIN_UI_BROWSER_CHANNEL || (process.platform === "win32" ? "msedge" : undefined) }) });
    }

    // 首次使用场景独立运行，避免带入常规回归创建的业务类、路由和权限。
    if (process.env.ADMIN_TEST_FIRST_USE === "1") {
      await startBrowser();
      await require("./first-use")(browser);
      return;
    }

    const admin = await login(process.env.INITIAL_ADMIN_USERNAME, process.env.INITIAL_ADMIN_PASSWORD);
    const session = await api(admin, "/api/auth/session");
    assert.equal(session.status, 200);
    assert(Date.parse(session.data.sessionExpiresAt) >= Date.parse(admin.sessionExpiresAt), "滑动会话到期时间不得提前");
    const renewedToken = decodeURIComponent(admin.cookie.slice(admin.cookie.indexOf("=") + 1));
    assert.equal(Date.parse(session.data.sessionExpiresAt), require("jsonwebtoken").decode(renewedToken).exp * 1000, "恢复会话返回值与新 JWT 一致");
    assert.equal((await api({}, "/api/data/query", { method: "POST", body: { className: "Module" } })).status, 401);
    assert.equal((await api(admin, "/api/data/query", { method: "POST", body: { className: "Module" }, csrf: false })).status, 403);
    assert.equal((await api(admin, "/api/auth/session", { origin: "https://untrusted.invalid" })).status, 403);
    console.log("PASS 真实登录/会话恢复、匿名拒绝、CSRF 与来源白名单");

    const className = "PublishRegression";
    assert.equal((await api(admin, "/api/schema", { method: "POST", body: { className, fields: [
      { name: "name", type: "String" }, { name: "at", type: "Date" }, { name: "active", type: "Boolean" }, { name: "amount", type: "Number" },
      ...(process.env.ADMIN_TEST_CALENDAR_REPORT === "1" ? [{ name: "finish", type: "Date" }] : []),
      ...(process.env.ADMIN_TEST_REPORTS === "1" || process.env.ADMIN_TEST_OPERATIONS === "1" ? [{ name: "basis", type: "Number" }] : []),
    ] } })).status, 201);
    const row = await api(admin, `/api/data/${className}`, { method: "POST", body: { attributes: {
      name: "持久化测试", at: { __type: "Date", iso: "2026-11-01T12:00:00.000Z" }, active: false,
    } } });
    assert.equal(row.status, 201);
    const id = row.data.objectId;
    const query = { className, filters: [{ field: "at", operator: "greaterThanOrEqualTo", value: { __type: "Date", iso: "2026-11-01T00:00:00.000Z" } }] };
    const listed = await api(admin, "/api/data/query", { method: "POST", body: query });
    assert.equal(listed.status, 200);
    assert.equal(listed.data.count, 1);
    assert.equal(listed.data.data[0].active, false);
    assert.equal((await api(admin, `/api/data/${className}/${id}`, { method: "PUT", body: { attributes: { name: "已修改" } } })).status, 200);
    console.log("PASS 真实 Schema 创建、普通记录新增、Date/false 持久化、区间查询与修改");

    const Parse = require("parse/node");
    const master = { useMasterKey: true };
    const company = await new Parse.Object("Company").save({ name: "隔离企业 B" }, master);
    const username = `other-${crypto.randomUUID()}`;
    const password = crypto.randomBytes(24).toString("hex");
    const user = await new Parse.User().signUp({ username, password, company }, master);
    await company.save({ admin: [user] }, master);
    const other = await login(username, password);
    const foreignQuery = await api(other, "/api/data/query", { method: "POST", body: query });
    assert.equal(foreignQuery.status, 200);
    assert.equal(foreignQuery.data.count, 0);
    assert.equal((await api(other, `/api/data/${className}/${id}`, { method: "PUT", body: { attributes: { name: "越权" } } })).status, 404);
    assert.equal((await api(other, `/api/data/${className}/${id}`, { method: "DELETE" })).status, 404);
    console.log("PASS 第二真实租户无法查询、修改或删除首租户记录");

    const rejectedFile = new FormData();
    rejectedFile.set("file", new Blob(["<script>fixture</script>"], { type: "text/html" }), "fixture.html");
    assert.equal((await api(admin, "/api/files", { method: "POST", form: rejectedFile })).status, 400);
    const acceptedFile = new FormData();
    acceptedFile.set("file", new Blob([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aP1cAAAAASUVORK5CYII=", "base64")], { type: "image/png" }), "fixture.png");
    const uploaded = await api(admin, "/api/files", { method: "POST", form: acceptedFile });
    assert.equal(uploaded.status, 201);
    assert.equal((await api(admin, uploaded.data.url)).status, 200);
    assert.equal((await api(other, uploaded.data.url)).status, 404);
    assert.equal((await api(admin, `/api/data/${className}/${id}`, { method: "DELETE" })).status, 204);
    assert.equal((await api(admin, "/api/data/query", { method: "POST", body: query })).data.count, 0);
    console.log("PASS 文件白名单、真实上传下载、跨租户拒绝及删除持久化");

    if (process.env.ADMIN_TEST_FULL_DOMAIN === "1" || process.env.ADMIN_TEST_COLLAB === "1") {
      await verifyImportLock(admin);
      const collabResult = await run(process.execPath, ["scripts/collab-three-cycle-test.js"], "隔离协同三轮回归");
      assert.match(collabResult, /COLLAB_THREE_CYCLE_PASS/);
      console.log(collabResult.match(/COLLAB_THREE_CYCLE_PASS[^\r\n]*/)[0]);
    }
    // 默认仅跑工作区。选择媒体后要求整条真实链路完成，绝不把可选依赖缺失算作成功。
    const requireMedia = process.env.ADMIN_TEST_CAMERA_MEDIA === "1" || process.env.CAMERA_TEST_BROWSER === "1";
    if (requireMedia || process.env.ADMIN_TEST_FULL_DOMAIN === "1" || process.env.ADMIN_TEST_CAMERA === "1") {
      process.env.CAMERA_TEST_BROWSER = requireMedia ? "1" : "0";
      process.env.CAMERA_TEST_API_ONLY = requireMedia ? "0" : "1";
      const cameraResult = await run(process.execPath, ["scripts/camera-test.js"], requireMedia ? "隔离摄像头媒体与浏览器回归" : "隔离摄像头 API/工作区回归");
      assert.doesNotMatch(cameraResult, /^SKIP/m);
      assert.match(cameraResult, requireMedia ? /摄像头回归通过：\d+ 组（合成媒体与浏览器）/ : /摄像头回归通过：\d+ 组（仅 API 与工作区）/);
      console.log(cameraResult.split(/\r?\n/).filter((line) => /^(PASS |摄像头回归通过)/.test(line)).join("\n"));
    }

    if (process.env.ADMIN_TEST_FINDER === "1") {
      const tenant = await new Parse.Query("Company").get(session.data.company.objectId, master);
      const group = await new Parse.Query("Module").equalTo("company", tenant).equalTo("path", "system").first(master);
      assert(group);
      const probes = Array.from({ length: 54 }, (_, i) => new Parse.Object("Route").set({
        name: "环检站点" + String(i + 1).padStart(2, "0"), path: "site-" + (i + 1), rank: 500 + i,
        menu: true, pageComponent: "/system/online-member/index", targetClass: "_User", company: tenant,
      }));
      await Parse.Object.saveAll(probes, master);
      await group.save({ routes: [...group.get("routes"), ...probes] }, master);
      console.log("RUN 向隔离企业增加 54 个合成授权菜单，不改变其他企业或普通岗位");
    }
    await startBrowser();
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce", serviceWorkers: "block" });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const restricted = process.env.ADMIN_TEST_WEATHER === "off";
    let externalRequests = 0;
    let locationRequests = 0;
    if (restricted) {
      // 不记录地址、请求头或坐标。只允许临时配套站点的 HTTP 流量，所有其他网络请求先计数再拦截。
      /** @param {object} route 浏览器测试的每次 HTTP 请求。@returns {Promise<void>} 仅放行临时站点，拦截失败则测试失败。 */
      await page.context().route(/^https?:/, route => {
        if (new URL(route.request().url()).origin === process.env.PUBLIC_ORIGIN) return route.continue();
        externalRequests += 1;
        return route.abort("blockedbyclient");
      });
      // 无参数的隔离浏览器计数器，只在本次进程内累加定位调用次数，无法注册则终止测试。
      await page.exposeFunction("recordLocationAttempt", () => { locationRequests += 1; });
      // 每个测试文档在应用运行前安装无参数探针，调用仅上报尝试，不读取设备位置。
      await page.addInitScript(() => {
        for (const name of ["getCurrentPosition", "watchPosition"]) {
          Object.defineProperty(navigator.geolocation, name, { value: () => window.recordLocationAttempt() });
        }
      });
    }
    const weatherTest = process.env.ADMIN_TEST_WEATHER === "1" ? await require("./weather-fixture")(page) : null;
    await page.goto(`${process.env.PUBLIC_ORIGIN}/login`);
    /** @param {string} stage 阶段。 @returns {Promise<void>} 仅汇总同源构建产物解码字节数，不记录地址、凭据、业务值。 */
    async function bytes(stage) {
      const measured = await page.evaluate(() => {
        const assets = performance.getEntriesByType("resource").filter((entry) => entry.name.startsWith(location.origin + "/assets/"));
        const total = (suffix) => assets.filter((entry) => entry.name.endsWith(suffix)).reduce((n, entry) => n + entry.decodedBodySize, 0);
        return { js: total(".js"), css: total(".css"), controls: assets.filter((entry) => entry.name.includes("/assets/protected-elements-")).length };
      });
      assert(measured.js > 0 && measured.css > 0);
      if (process.env.ADMIN_TEST_ENTRY === "1") assert.equal(measured.controls, stage === "login" ? 0 : 1);
      console.log("PASS 入口资源解码字节", stage, JSON.stringify(measured));
    }
    await page.getByLabel("账号").waitFor();
    await bytes("login");
    await page.getByLabel("账号").fill(process.env.INITIAL_ADMIN_USERNAME);
    await page.getByLabel("密码").fill(process.env.INITIAL_ADMIN_PASSWORD);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await page.waitForURL(/\/home$/);
    const healthCard = page.getByRole("region", { name: "系统健康" });
    await healthCard.getByText("基础服务就绪", { exact: true }).waitFor();
    await bytes("home");
    if (weatherTest) await weatherTest.verify();
    if (restricted) {
      assert(await page.evaluate(() => {
        const { weather, mapEnabled } = window.__SHUMIAN_CONFIG__;
        return [weather.enabled, weather.allowDevice, weather.allowIp, mapEnabled].every(flag => flag === false);
      }));
      const response = page.waitForResponse(res => res.url().endsWith("/api/dashboard/overview"));
      await page.getByRole("button", { name: "刷新概览", exact: true }).click();
      assert.equal((await response).status(), 200);
      assert.equal(await page.locator(".weather-card,.location-panel").count(), 0);
      console.log("PASS 从登录前使用手册的关闭示例，概览刷新 200，天气和地图均未挂载");
    }
    if (process.env.ADMIN_TEST_ACTIVITY === "1") await require("./activity-browser")({ page, admin, other, api });
    if (process.env.ADMIN_TEST_FINDER === "1") await require("./finder-browser")({ page, admin, other, api });
    if (process.env.ADMIN_TEST_DESK === "1") await verifyDesk(admin, other, page);
    const ready = await api({}, "/api/readiness");
    assert.equal(ready.status, 200);
    assert.equal(ready.data.status, "ready");
    assert.equal(ready.response.headers.get("cache-control"), "no-store");
    // 停止隔离 Parse HTTP 监听，而非伪造 API 响应；恢复后继续真实系统测试。
    await new Promise((resolve) => { parseServer.server.closeAllConnections(); parseServer.server.close(resolve); });
    try {
      // 就绪服务最多缓存 1 秒，等待短缓存过期后进行真实的失败/恢复检测。
      await new Promise((resolve) => setTimeout(resolve, 1100));
      const unavailable = await api({}, "/api/readiness");
      assert.equal(unavailable.status, 503);
      assert.equal(unavailable.data.status, "unavailable");
      assert.equal(unavailable.response.headers.get("retry-after"), "1");
      await healthCard.getByRole("button", { name: "重新检测" }).click();
      await healthCard.getByText("基础服务暂未就绪", { exact: true }).waitFor();
    } finally {
      await listen(parseServer.server, internalPort);
    }
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await healthCard.getByRole("button", { name: "重新检测" }).click();
    await healthCard.getByText("基础服务就绪", { exact: true }).waitFor();
    assert.equal((await page.request.get(`${process.env.PUBLIC_ORIGIN}/api/auth/session`)).status(), 200);
    console.log("PASS 真实就绪端点、健康卡不可用与恢复重试，不破坏登录会话");
    for (const target of ["system/module", "system/table", "system/organization", "system/member", "system/position", "system/online-member", "camera/organizations", "camera/devices", "camera/members", "camera/video", "collab/spreadsheet"]) {
      await page.goto(`${process.env.PUBLIC_ORIGIN}/${target}`);
      await page.waitForFunction(() => !document.querySelector(".page-loading__indicator"));
      await page.locator("h1").waitFor();
      assert(!await page.getByText("页面运行异常", { exact: true }).count(), `${target} 无运行异常`);
      if (target === "system/module") {
        await page.getByRole("button", { name: "导出", exact: true }).click();
        const dialog = page.locator(".el-dialog:visible");
        await dialog.getByRole("radio", { name: "当前显示页" }).waitFor({ state: "attached" });
        assert(await dialog.getByRole("radio", { name: "当前显示页" }).isChecked());
        await dialog.locator(".el-table__body-wrapper .el-checkbox").first().click();
        await dialog.getByText(/已选择 1 条/).waitFor();
        const fullQuery = page.waitForResponse((response) => response.url().endsWith("/api/data/query") &&
          response.request().postDataJSON()?.className === "Module");
        await dialog.getByText("全部授权记录", { exact: true }).click();
        assert.equal((await fullQuery).status(), 200);
        await dialog.getByText(/已选择 0 条/).waitFor();
        await dialog.locator(".el-table__body-wrapper .el-checkbox").first().click();
        const download = page.waitForEvent("download");
        await dialog.getByRole("button", { name: "确认", exact: true }).click();
        assert((await download).suggestedFilename().endsWith(".csv"));
        console.log("PASS 真实数据 CSV 当前页默认、显式全量范围、清除旧选择及下载");
      }
    }
    if (process.env.ADMIN_TEST_QUERY === "1" || process.env.ADMIN_TEST_ANALYSIS === "1" || (process.env.ADMIN_TEST_SETUP === "1" || process.env.ADMIN_TEST_FLOW === "1" || process.env.ADMIN_TEST_BOARDS === "1" || process.env.ADMIN_TEST_ACCESS === "1" || process.env.ADMIN_TEST_RECORDS === "1" || process.env.ADMIN_TEST_VIEWS === "1" || process.env.ADMIN_TEST_INTAKE === "1" || process.env.ADMIN_TEST_GOVERNANCE === "1")) await verifyDynamicQuery(admin, other, page);
    if (restricted) {
      assert.equal(externalRequests, 0);
      assert.equal(locationRequests, 0);
      console.log("PASS 登录至授权页面跨源 HTTP 与设备定位尝试均为零");
    }
    if (process.env.ADMIN_TEST_ROSTER === "1") await require("./roster-browser")({ admin, api, other, page, login });
    if (process.env.ADMIN_TEST_DIAGNOSTICS === "1") await require("./schema-health-browser")({page,api,admin,other});
    if (process.env.ADMIN_TEST_ORG_DIRECTORY === "1") await require("./organization-browser")({ admin, other, page, api });
    if (process.env.ADMIN_TEST_ORG_GUARD === "1") await require("./organization-guard-browser")({ admin, other, page, api, login });
    if (process.env.ADMIN_TEST_POSITION === "1") await verifyPositionPreview(admin, other, page);
    if (process.env.ADMIN_TEST_REVIEW === "1") await verifyMemberReview(admin, other, page);
    assert.deepEqual(errors, []);
    console.log("PASS 真实浏览器登录、动态路由装配与 11 个系统/视频/协同页面加载，无 API 模拟");
    const originalCookie = admin.cookie;
    await api(admin, "/api/auth/logout", { method: "POST" });
    assert.equal((await api(admin, "/api/auth/session")).status, 401);
    assert.equal((await api({ cookie: originalCookie }, "/api/auth/session")).status, 401);
    assert.equal((await page.request.get(`${process.env.PUBLIC_ORIGIN}/api/auth/session`)).status(), 200);
    console.log("PASS 真实退出撤销会话，后续请求被拒绝");
    if (process.env.ADMIN_TEST_ACCOUNT === "1") {
      await verifyPersonalSessions(page, other, company);
      assert.deepEqual(errors, []);
    }
  } finally {
    try {
      await browser?.close();
      for (const server of servers.reverse()) {
        if (server === parseServer?.server) continue;
        await new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });
      }
      if (parseServer) {
        await require("../services/workspace-db.service").pool.end();
        await require("../services/camera-db.service").pool.end();
        await require("../services/collab-database.service").closeCollabPool();
        await parseServer.handleShutdown();
      }
    } finally {
      const shutdownError = clusterStarted && await stopCluster(path.join(temporary, "pgdata"));
      const resolved = path.resolve(temporary);
      if (!resolved.startsWith(`${path.resolve(os.tmpdir())}${path.sep}shumian-integration-`)) throw new Error("拒绝清理非隔离目录");
      await fs.rm(resolved, { recursive: true, force: true });
      if (shutdownError) throw shutdownError;
    }
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
