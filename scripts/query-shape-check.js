"use strict";
const assert = require("node:assert/strict");

/**
 * @param {object} ctx 一次性企业、授权范围和数值区间实查结果。
 * @returns {Promise<void>} 保留原 Parse 查询，仅在本进程累计业务类访问次数。失败中止并恢复原方法。
 */
module.exports = async function verifyShape({ api, admin, other, query, found }) {
  const proto = require("parse/node").Query.prototype;
  const { find, count } = proto;
  let finds = 0, counts = 0, projection;
  /** @param {object} user 合成账号。 @param {object} body 业务查询。 @param {boolean} csrf 令牌开关。 @returns {Promise<object>} 本地 API 实际结果。 */
  const send = (user,body,csrf=true) => api(user,"/api/data/query",{ method:"POST",body,csrf });
  try {
    /** @param {...unknown} args 查询参数。 @returns {Promise<unknown>} 原方法结果，不改变权限。 */
    proto.find = function(...args) {
      if (this.className === query.className) { finds++; projection = this.toJSON().keys; }
      return find.apply(this,args);
    };
    /** @param {...unknown} args 查询参数。 @returns {Promise<unknown>} 原方法结果。 */
    proto.count = function(...args) {
      if (this.className === query.className) counts++;
      return count.apply(this,args);
    };
    for (const [mode,expected] of [[undefined,[1,1]],["rows",[1,0]],["count",[0,1]],["probe",[1,0]]]) {
      counts = finds = 0;
      const body = mode === "probe" ? { className:query.className, resultMode:mode, select:["name"], limit:2000 } : { ...query,resultMode:mode };
      const response = await send(admin,body);
      assert.equal(response.status,200);
      const data = response.data;
      assert.deepEqual([finds,counts],expected);
      if (mode) assert.equal(response.response.headers.get("cache-control"),"no-store");
      if (mode === "probe") {
        assert.equal(projection,"objectId");
        assert.deepEqual(data,{ accessible:true });
      } else {
        assert.deepEqual(data.data,mode === "count" ? [] : found.data.data);
        assert.equal(data.count,mode === "rows" ? undefined : 2);
        assert.deepEqual(data.sort,query.sort);
      }
      console.log("MEASURE 查询",mode || "combined","find",finds,"count",counts,"结果 JSON 字节",Buffer.byteLength(JSON.stringify(data)));
      assert.equal((await send({},body)).status,401);
      assert.equal((await send(admin,body,false)).status,403);
      const foreign = await send(other,body);
      assert.equal(foreign.status,200);
      if (mode === "probe") assert.deepEqual(foreign.data,{accessible:true});
      else {
        assert.deepEqual(foreign.data.data,[]);
        assert.equal(foreign.data.count,mode === "rows" ? undefined : 0);
      }
    }
    for (const resultMode of [true,null,[],"report","probe",{ countOnly:true }]) {
      assert.equal((await send(admin,{ ...query,resultMode })).status,400);
    }
    assert.equal((await send(admin,{ ...query,resultMode:"rows",exportColumns:["amount"] })).status,400);
    console.log("PASS 行、总数和不回行业务探测与默认分页分离，保留排序、租户、匿名、CSRF 与导出边界");
  } finally { proto.find = find; proto.count = count; }
};
