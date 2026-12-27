"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");

/**
 * @param {object} ctx 集成脚本的临时 PG 和测试企业。 @returns {Promise<void>} 合成十万条以上的同名业务行。
 * 仅在 runner 专用本机数据库插入。真实 API 和页面检索，不经过生产或外部数据源。
 */
module.exports = async function pageBoundary({ api,page,admin,other,company }) {
  const url = new URL(process.env.DATABASE_URI);
  assert.equal(url.hostname,"127.0.0.1");
  assert.equal(url.pathname,"/qa_admin");
  assert.equal(url.username,"qa_owner");
  const pool = require("../services/workspace-db.service").pool;
  const added = await pool.query(`INSERT INTO "PublishRegression" ("objectId","name","amount","createdAt","updatedAt","company")
    SELECT 's'||lpad(i::text,9,'0'),'大页合成',i,now(),now(),$1 FROM generate_series(1,100023) AS i`,[company.id]);
  assert.equal(added.rowCount,100023);
  const key = { field:"name",operator:"equalTo",value:"大页合成" };
  const query = {className:"PublishRegression",filters:[key],descending:"createdAt,objectId",limit:10};
  /** @param {object} client 测试账号。 @param {object} patch 可选分页条件。 @returns {Promise<object>} 实际分页。 */
  const send = (client,patch) => api(client,"/api/data/query",{method:"POST",body:{...query,...patch}});
  assert.equal((await send(other,{})).data.count,0);
  const last = await send(admin,{skip:100000});
  assert.equal(last.data.count,100023);
  assert.deepEqual(last.data.data.map(row => row.amount),[23,22,21,20,19,18,17,16,15,14]);
  for (const skip of [100001,-1,null,false,1.25]) assert.equal((await send(admin,{skip})).status,400);
  for (const operator of ["contains","equalTo","containedIn"]) {
    assert.equal((await send(admin,{ filters:[key,{ ...key,operator,value:operator==="containedIn"?["同名"]:"其他" }] })).status,400);
  }
  console.log("PASS 100023 行授权内同名样本，上限十行顺序正确，其他企业零，非法偏移与重复条件拒绝");
  const size = page.viewportSize();
  const pager = page.locator(".common-table__pagination");
  for (const width of [1440,390]) {
    await page.setViewportSize({width,height:width===390?844:1000});
    await page.goto(process.env.PUBLIC_ORIGIN+"/business/rows");
    const expand = page.getByRole("button",{name:/展开筛选/});
    await page.locator(".common-table__data").waitFor();
    if (await expand.isVisible()) await expand.click();
    const form = page.locator(".common-table__filters");
    await form.getByPlaceholder("请输入名称",{exact:true}).fill("大页合成");
    await form.getByRole("button",{name:"查询",exact:true}).click();
    await page.getByText(/实际匹配 100023 条 · 可翻阅前 100010 条/).waitFor();
    const jump = pager.locator(".el-pagination__jump input");
    const received = page.waitForResponse(r => r.url().endsWith("/api/data/query") && r.request().postDataJSON().skip === 100000);
    await jump.fill("10001"); await jump.press("Enter");
    const result = await (await received).json();
    assert.deepEqual(result.data.data.map(row => row.objectId),last.data.data.map(row => row.objectId));
    await page.locator(".common-table__data .el-table__body-wrapper").getByText("23",{exact:true}).first().waitFor();
    assert(await pager.locator(".btn-next").isDisabled());
    const bounds = await pager.evaluate(node => [node.clientWidth,node.scrollWidth,node.getBoundingClientRect().bottom <= innerHeight + 2]);
    console.log("MEASURE 大清单分页栏宽、内容宽和屏内",width,bounds);
    assert(bounds[0] >= bounds[1]-2 && bounds[2]);
    if (process.env.ADMIN_TEST_SCREENSHOTS) await page.locator(".common-table__bottom").screenshot({path:path.join(process.env.ADMIN_TEST_SCREENSHOTS,"paging-"+width+".png")});
    await pager.locator(".btn-prev").click();
    await page.locator(".common-table__data .el-table__body-wrapper").getByText("33",{exact:true}).first().waitFor();
    console.log("PASS 真实十万行筛选保留总数、键盘到最后可读页、阻止越界且可回上页",width);
  }
  if (size) await page.setViewportSize(size);
};
