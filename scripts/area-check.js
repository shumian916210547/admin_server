"use strict";
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

/**
 * @param {object} ctx 隔离集群真实登录的管理员及同岗位合成成员。 @returns {Promise<void>} 只观察底层真实查询次数，清理本次新建的测试成员。
 */
module.exports = async function verify({ account, company, send, admin, group }) {
  const Parse = require("parse/node");
  const master = { useMasterKey: true };
  const extra = await new Parse.User().signUp({ company, role: account.get("role"),
    username: "area-" + crypto.randomUUID(), password: crypto.randomBytes(24).toString("hex") }, master);
  const batch = { ...group, memberIds: [account.id,extra.id] };
  const { find, first } = Parse.Query.prototype;
  let permissionReads = 0, checks = 0;
  /** @param {object} q Parse 查询。 @returns {boolean} 仅统计交接前按企业核对成员的请求，忽略主键认证。 */
  const member = q => q.className === "_User" && !!q.toJSON().where.company;
  try {
    /** @param {...unknown} args 原始只读请求。 @returns {Promise<Array>} 不修改服务应答。 */
    Parse.Query.prototype.find = function (...args) {
      if (this.className === "AllotPermission") permissionReads++;
      if (member(this)) checks++;
      return find.apply(this, args);
    };
    /** @param {...unknown} args 原始单条读取。 @returns {Promise<object>} 不修改服务应答。 */
    Parse.Query.prototype.first = function (...args) {
      if (member(this)) checks++;
      return first.apply(this,args);
    };
    const result = await send(admin,"cohort",batch);
    assert.equal(result.status,200);
    assert.equal(result.data.checks.length,2);
    assert(result.data.checks.every(item => item.ready && item.actions.query && !item.actions.insert));
    console.log("MEASURE 同岗两成员交接 企业名单读取", checks, "岗位操作读取",permissionReads);
    assert.deepEqual([checks, permissionReads],[1,1]);
    await extra.save({ frozenUntil: new Date(Date.now() + 60000) },master);
    const next = (await send(admin,"cohort",batch)).data;
    assert(next.checks[0].ready && next.checks[1].blocked === "成员处于冻结期");
    const invalid = await send(admin,"cohort",{ ...batch, areaIds: ["no-area"] });
    assert.equal(invalid.status,400);
    console.log("PASS 同岗共享仅限一次诊断请求，后续冻结立即生效，非组织表拒绝范围参数");
  } finally {
    Parse.Query.prototype.first = first;
    Parse.Query.prototype.find = find;
    await extra.destroy(master);
  }
};
