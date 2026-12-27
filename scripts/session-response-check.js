"use strict";
const assert = require("node:assert/strict");

/** @param {object} ctx 隔离库两种登录身份和请求助手。 @returns {Promise<void>} 观察实际请求和解码后的 JSON 长度，绝不输出会话内容。 */
module.exports = async function verifySession({ api,admin,reader }) {
  const Parse = require("parse/node");
  for (const [who,user] of [["admin",admin],["reader",reader]]) {
    const { get } = Parse.Query.prototype;
    let joins = 0;
    try {
      /** @param {...unknown} args 原读取参数。 @returns {Promise<object>} 不改动服务响应。 */
      Parse.Query.prototype.get = function(...args) {
        if (["_User","Company","Role"].includes(this.className) && this.toJSON().include) joins++;
        return get.apply(this,args);
      };
      const resp = await api(user,"/api/auth/session");
      assert.equal(resp.status,200);
      const body = resp.data;
      console.log("MEASURE 会话恢复", who, "JSON 字节",Buffer.byteLength(JSON.stringify(body)), "展开读取",joins,
        "公司管理员明细",Array.isArray(body.company.admin) && body.company.admin.some(a => !!a.username),
        "岗位展开",!!body.user.role?.module);
      assert.equal(resp.response.headers.get("cache-control"),"no-store");
      assert.equal(joins,0);
      assert.deepEqual(Object.keys(body.company).sort(),["name","objectId"]);
      assert.equal(body.user.company.objectId, body.company.objectId);
      assert.equal(body.user.company.name,undefined);
      assert(!body.user.role?.module);
      assert.equal(body.user.role?.objectId,body.role?.objectId);
      assert.equal(body.isAdmin,who === "admin");
      if (who === "reader") assert(body.role.module.length >= 1);
      for (const link of body.role?.module || []) assert.deepEqual(Object.keys(link).sort(),["__type","className","objectId"]);
    } finally { Parse.Query.prototype.get = get; }
  }
  const get = Parse.Query.prototype.get;
  try {
    for (const stage of ["_User","Company","Role"]) {
      /** @param {...unknown} args 原调用参数。 @returns {Promise<object>} 只在当前进程模拟一次指定依赖暂不可用，拒绝访问，不签发会话。 */
      Parse.Query.prototype.get = function(...args) {
        if (this.className === stage) return Promise.reject(new Error("temporary identity lookup failure"));
        return get.apply(this,args);
      };
      const denied = await api(reader,"/api/auth/session");
      assert.equal(denied.status,503);
      assert.equal(denied.code,"AUTH_LOOKUP_UNAVAILABLE");
      assert.equal(denied.response.headers.get("set-cookie"),null);
      assert.equal(denied.data,undefined);
    }
  } finally { Parse.Query.prototype.get = get; }
  assert.equal((await api(reader,"/api/auth/session")).status,200);
  console.log("PASS 两类会话仅含必要本人字段与路由指针，企业、成员或岗位读取中断均拒绝且不续签，恢复后原会话可用");
};
