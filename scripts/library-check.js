"use strict";
const assert = require("node:assert/strict");

/**
 * @param {object} ctx 仅限隔离回归，包含两个企业管理员、同企业只读用户及认证 API 助手。
 * @returns {Promise<void>} 检查越权、版本冲突及回退，临时提升与还原仅作用于测试企业。失败抛错。
 */
module.exports = async function verifyLibrary({ api, admin, other, reader, company, account }) {
  /** @param {object} actor 会话。@param {object} body 受检请求。@param {boolean} [csrf] 是否提供令牌。@returns {Promise<object>} 真实 BFF 返回。 */
  const send = (actor, body, csrf = true) => api(actor, "/api/schema-library", { method: "POST", csrf, body });
  const list = { action: "list" };
  const field = { key: "qty", type: "Number", label: "数量", show: true, search: false };
  const create = { action: "create", revision: 0, fields: [field], label: "试算" };
  assert.equal((await send({}, list)).status, 401);
  assert.equal((await send(admin, create, false)).status, 403);
  assert.equal((await send(reader, list)).status, 403);
  assert.equal((await send(reader, create)).status, 403);
  for (const body of [{ companyId: "x" }, { fields: [{ ...field, defaultValue: "x" }] }, { fields: [{ ...field, key: "company" }] },
    { fields: [{ ...field, type: "Pointer" }] }, { fields: [field, { ...field, key: "QTY" }] }, { fields: [{ ...field, show: false }] },
    { fields: [{ ...field, label: "x\u0000" }] }, { fields: [{ ...field, editComponent: "ElInput" }] }, { label: "\ud800" }]) {
    assert.equal((await send(admin, { ...create, ...body })).status, 400);
  }
  const pair = await Promise.all([send({ ...admin }, create), send({ ...admin }, create)]);
  assert.deepEqual(pair.map((res) => res.status).sort(), [200, 409]);
  const { id } = (await send(admin, list)).data.items[0];
  const remove = { action: "remove", revision: 0, id };
  assert.deepEqual((await send(other, list)).data, { items: [], revision: 0 });
  assert.equal((await send(other, remove)).status, 404);
  const master = { useMasterKey: true };
  const original = company.get("admin") || [];
  try {
    await company.save({ admin: [...original, account] }, master);
    assert.deepEqual((await send(reader, list)).data, { items: [], revision: 0 });
    assert.equal((await send(reader, remove)).status, 404);
  } finally { await company.save({ admin: original }, master); }
  assert.equal((await send(reader, list)).status, 403);
  const update = { action: "update", id, revision: 1, fields: [{ ...field, search: true }] };
  assert.equal((await send(admin, update)).status, 200);
  assert.equal((await send(admin, update)).status, 409);
  const restored = (await send(admin, { action: "restore", id, revision: 2 })).data.items[0];
  assert.deepEqual(restored.fields, [field]);
  assert.deepEqual(restored.previous, update.fields);
  assert.equal((await send(admin, { ...remove, revision: 3 })).status, 200);
  assert.deepEqual((await send(admin, list)).data.items, []);
  console.log("PASS 管理员字段模板越权、同企另一管理员、跨企已知标识、撤权、CSRF、并发一成一拒、历史互换及删除");
};
