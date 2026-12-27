"use strict";

// 保留真实 Parse Query 编码器；只替换数据库传输和运行时初始化，不读取 .env 或写数据库。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const Parse = require("parse/node");
const filename = path.resolve(__dirname, "../services/parse-data.service.js");
const requireService = createRequire(filename);
const queries = [];
let savedDate;
let schemaReads = 0;
Parse.Schema.all = async () => (schemaReads++, [{ className: "RegressionRecord", fields: { at: { type: "Date" }, title: { type: "String" }, amount: { type: "Number" } } },
  { className: "_User", fields: { at: { type: "Date" } } }]);
/** @returns {Promise<Array>} 记录真实 Query 编码结果，返回空数据，不执行网络请求。 */
Parse.Query.prototype.find = async function () { queries.push(this.toJSON()); return []; };
Parse.Query.prototype.count = async function () { return 0; };
/** @returns {Promise<Parse.Object>} 截获写入的 Date 值；只更新内存对象 ID。 */
Parse.Object.prototype.save = async function () { savedDate = this.get("at"); this.id = "saved"; return this; };
const loaded = { exports: {} };
/** @param {string} id 必填，服务依赖标识。 @returns {object} 真实模块或隔离运行时替身。 */
function resolveImport(id) {
  if (id === "./parse-runtime") return { initializeParse() {} };
  if (id === "./organization.service") return { ORGANIZATION_CLASS: "Organization", resolveAccessibleOrganizationIds: async () => null };
  return requireService(id);
}
new Function("require", "module", "exports", fs.readFileSync(filename, "utf8"))(resolveImport, loaded, loaded.exports);

/** @returns {Promise<void>} 验证真实 Parse 日期编码及租户交集；失败退出非零，没有持久化副作用。 */
async function main() {
  const { queryRecords, createRecord } = loaded.exports;
  const auth = { isAdmin: true, companyId: "tenant-a", userId: "member-a" };
  for (const role of [null, "old", { id: "old", get: () => ({ id: "tenant-b" }) }, { id: "new", get: () => ({ id: "tenant-a" }) }]) {
    await assert.rejects(loaded.exports.readRolePermissions({ ...auth, isAdmin: false, roleId: "old", role }, "RegressionRecord"), { status: 403 });
  }
  assert.equal(queries.length,0);
  console.log("PASS 缺失、未装载、跨企业和标识错位的岗位均在读取按钮前拒绝");
  const draft = {
    className: "Company", nickName: "保留表", organizationScoped: true, generate: true,
    fields: ["code", "Code", "operation"].map((key) => ({ key, label: "编号", type: "String", show: false, search: false })),
  };
  const invalid = await loaded.exports.inspectDraft(auth, { ...draft, className: "TestDraft" });
  assert.equal(schemaReads, 0);
  assert.equal(queries.length, 0);
  assert.deepEqual(invalid.targets.filter((item) => item.part === "key").map((item) => item.row), [2, 3]);
  assert(invalid.warnings.some((note) => note.includes("第 2 行与第 1 行")));
  console.log("PASS 无效字段草稿跳过全局 Schema、企业与路由查询，关联重复标题的原行和问题位置");
  const check = await loaded.exports.inspectDraft(auth, draft);
  assert(check.issues.some((issue) => issue.includes("重复")));
  assert(check.issues.some((issue) => issue.includes("系统字段")));
  assert(check.issues.some((issue) => issue.includes("可见业务列")));
  assert(check.warnings.some((note) => note.includes("分配岗位")));
  await assert.rejects(loaded.exports.inspectDraft({ ...auth, isAdmin: false }, draft), { status: 403 });
  await assert.rejects(loaded.exports.inspectDraft(auth, { ...draft, fields: Array(33).fill({}) }), { status: 400 });
  console.log("PASS 草稿预检要求管理员，校验重复、保留字段、无展示列及上限");
  const date = { __type: "Date", iso: "2026-11-01T00:00:00.000Z" };
  await queryRecords(auth, { className: "RegressionRecord", filters: [
    { field: "company", operator: "equalTo", value: "tenant-b" },
    { field: "at", operator: "greaterThanOrEqualTo", value: date },
    { field: "at", operator: "lessThanOrEqualTo", value: { ...date, iso: "2026-11-02T00:00:00.000Z" } },
  ] });
  const encoded = JSON.stringify(queries.at(-1).where);
  assert(encoded.includes('"$gte":{"__type":"Date"'));
  assert(encoded.includes('"$lte":{"__type":"Date"'));
  assert(encoded.includes("tenant-a"));
  assert(!encoded.includes("tenant-b"));
  console.log("PASS 日期区间正确编码且客户端 company 无法替换服务端租户");

  const lower = { field: "amount", operator: "greaterThanOrEqualTo", value: -1.25 };
  const upper = { field: "amount", operator: "lessThanOrEqualTo", value: 0 };
  const sorted = { className: "RegressionRecord", filters: [upper, lower], sort: { field: "amount", direction: "asc" } };
  assert.deepEqual((await queryRecords(auth, sorted)).sort, sorted.sort);
  assert.equal(queries.at(-1).order, "amount,objectId");
  assert.deepEqual(queries.at(-1).where.$and[1].amount, { $gte: -1.25, $lte: 0 });
  await queryRecords(auth, { ...sorted, sort: { field: "title", direction: "desc" } });
  assert.equal(queries.at(-1).order, "-title,-objectId");
  await queryRecords(auth, { className: "RegressionRecord", descending: "createdAt,objectId" });
  assert.equal(queries.at(-1).order, "-createdAt,-objectId");
  const before = queries.length;
  for (const invalid of [
    ...[null, "0", Infinity, false, date].map((value) => ({ filters: [{ ...lower, value }] })),
    { skip:100001 },{ skip:-1 },{ skip:1.25 },{ skip:false },{ skip:null },{ skip:"9.1" },
    { filters:[{field:"title",operator:"equalTo",value:"甲"},{field:"title",operator:"contains",value:"乙"}] },
    { filters: [lower, lower] }, { filters: [upper, { ...lower, value: 1 }] },
    { filters: [upper, { ...lower, operator: "equalTo" }] },
    { filters: [{ ...lower, field: "at", value: date }, { ...upper, field: "at", value: { ...date, iso: "2024-01-01T00:00:00Z" } }] },
    { sort: undefined, descending: "company.name" }, { sort: undefined, descending: false },
    { descending: "title" }, { sort: null }, { sort: { field: "title", direction: "invalid" } },
    ...["password", "company", "unknown", "company.name", "sessionToken", "title,amount", "__proto__"].map(
      (field) => ({ sort: { field, direction: "asc" } })
    ),
  ]) {
    await assert.rejects(queryRecords(auth, { ...sorted, ...invalid }), (error) => error.status === 400);
  }
  assert.equal(queries.length, before);
  console.log("PASS 数字闭区间和稳定双向排序，错误条件与保留字段在读数据前拒绝");

  await createRecord(auth, "RegressionRecord", { at: date, title: "回归测试" });
  assert(savedDate instanceof Date);
  assert.equal(savedDate.toISOString(), date.iso);
  console.log("PASS Parse 写入获得 Date 实例而非空对象或普通 JSON");

  await assert.rejects(queryRecords(auth, { className: "RegressionRecord", filters: [
    { field: "title", operator: "greaterThanOrEqualTo", value: date },
  ] }), (error) => error.status === 400);
  await assert.rejects(queryRecords(auth, { className: "RegressionRecord", filters: [
    { field: "at", operator: "equalTo", value: { __type: "Date", iso: "invalid" } },
  ] }), (error) => error.status === 400);
  await assert.rejects(queryRecords(auth, { className: "RegressionRecord", filters: [
    { field: "at", operator: "$where", value: "invalid" },
  ] }), (error) => error.status === 400);
  console.log("PASS 错误日期、非日期区间与未知运算符均被拒绝");

  await queryRecords({ ...auth, isAdmin: false }, { className: "_User", filters: [
    { field: "objectId", operator: "equalTo", value: "member-b" },
    { field: "at", operator: "greaterThanOrEqualTo", value: date },
  ] });
  const scoped = JSON.stringify(queries.at(-1).where);
  assert(scoped.includes("member-a") && scoped.includes("member-b") && scoped.includes('"$and"'));
  console.log("PASS 新日期条件仍与当前用户范围取交集，不能覆盖授权条件");

  // 通过实际的组织范围判断入口验证并发与缓存失效，隔离替换的仅为 Schema 传输。
  const { isOrganizationScopedClass, clearSchemaCache } = loaded.exports;
  const schemaSource = Parse.Schema.all;
  const physical = [{ className: "CacheProbe", fields: { organization: { type: "Pointer", targetClass: "Organization" } } }];
  /** @returns {Promise<boolean>} 同一个业务类是否受组织边界约束。 */
  const probeScope = () => isOrganizationScopedClass("CacheProbe");
  let requests = 0;
  try {
    clearSchemaCache();
    Parse.Schema.all = async () => { requests++; return physical; };
    assert((await Promise.all(Array.from({ length: 32 }, probeScope))).every(Boolean));
    console.log("MEASURE 并发 32 个范围读取，全局 Schema 传输次数", requests);
    assert.equal(requests, 1);
    clearSchemaCache();
    const pending = Promise.withResolvers();
    let first = true;
    Parse.Schema.all = async () => {
      if (first) { first = false; return pending.promise; }
      return physical;
    };
    const late = probeScope();
    await Promise.resolve();
    clearSchemaCache();
    assert.equal(await probeScope(), true);
    pending.resolve([{ className: "CacheProbe", fields: {} }]);
    const lateResult = await late;
    const after = await probeScope();
    console.log("MEASURE 配置失效前的慢请求与后续范围判断", lateResult, after);
    assert(lateResult && after);
    clearSchemaCache();
    Parse.Schema.all = async () => { throw new Error("临时配置故障"); };
    await assert.rejects(probeScope(), /临时配置故障/);
    Parse.Schema.all = async () => physical;
    assert.equal(await probeScope(), true);
    console.log("PASS 并发只读目录合并、失效前迟到目录不会覆盖新组织边界、故障拒绝后立即可重试");
  } finally { Parse.Schema.all = schemaSource; clearSchemaCache(); }
  require("parse-server");
  const { makeExecutableSchema } = require("@graphql-tools/schema");
  const { graphql } = require("graphql");
  const schema = makeExecutableSchema({ typeDefs: "type Query { ready: Boolean! }", resolvers: { Query: { ready: () => true } } });
  const result = await graphql({ schema, source: "{ ready }" });
  assert.equal(result.data?.ready, true);
  assert.equal(result.errors, undefined);
  console.log("PASS 安全依赖更新后 Parse Server 加载与 GraphQL Schema/查询兼容");
  for (const parent of ["google-gax", "teeny-request"]) {
    const fromParent = createRequire(require.resolve(parent));
    assert.match(fromParent("uuid").v4(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    require(parent);
  }
  console.log("PASS Google/Firebase 推送依赖使用修复后的 UUID，保留 CommonJS v4 调用兼容性");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
