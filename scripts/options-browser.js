"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");
/**
 * @param {object} ui 已开通台账的临时企业、真实业务表单和浏览器操作助手。
 * @returns {Promise<void>} 仅中断指定的组织选项读取，验证重查只读和关窗回收，不修改选项来源。
 */
module.exports = async function optionsBrowser({ page,width,button,dialog,click,fill,press,field,pick }) {
  const filters = page.locator(".common-table__filters");
  const expand = page.getByRole("button",{name:/^展开筛选/});
  if (await expand.isVisible()) await click(expand);
  const key = filters.getByPlaceholder("请输入名称", {exact:true});
  await fill(key,"未提交的筛选");
  const observed = [];
  let writes = 0;
  /** @param {object} request 浏览器请求。 @returns {boolean} 只查询业务选项读取类型。 */
  const organization = request => request.url().endsWith("/api/data/query") && request.postDataJSON()?.className === "Organization";
  /** @param {object} request 真实 HTTP 请求。 @returns {void} 不留任何请求头和行值。 */
  function record(request) {
    if (organization(request)) observed.push(request.postDataJSON());
    if (request.method() === "POST" && request.url().endsWith("/api/data/MaterialLedger")) writes++;
  }
  page.on("request",record);
  /** @returns {Promise<void>} 仅下一条组织请求断开，其他请求原样透传。 */
  async function failNext() {
    const pattern = "**/api/data/query";
    /** @param {object} route 路由。 @returns {Promise<void>} 单次故障后撤销监听。 */
    async function interrupt(route) {
      if (!organization(route.request())) return route.continue();
      await route.abort("failed");
      await page.unroute(pattern,interrupt);
    }
    await page.route(pattern,interrupt);
  }
  await failNext();
  await click(button("刷新关联选项",filters));
  await filters.getByText(/选项未载入 · 所属组织/).waitFor();
  await click(button("重试缺失选项",filters));
  await button("刷新关联选项",filters).waitFor();
  assert.equal(await key.inputValue(),"未提交的筛选");
  await fill(key,"");
  await failNext();
  await click(button("新建"));
  await dialog().getByText(/选项未载入 · 所属组织/).waitFor();
  await fill(field("名称").locator("input"),"临时盘点件");
  assert(await button("确认",dialog()).isDisabled());
  if (process.env.ADMIN_TEST_SCREENSHOTS) await dialog().screenshot({path:path.join(process.env.ADMIN_TEST_SCREENSHOTS,"choice-" + width + ".png")});
  await click(button("重试缺失选项",dialog()));
  await pick("所属组织","物料中心");
  assert.equal(await field("名称").locator("input").inputValue(),"临时盘点件");
  assert(await button("确认",dialog()).isEnabled());
  await click(button("取消",dialog()));
  await click(button("放弃草稿",page.locator(".el-message-box")));
  await dialog().waitFor({state:"hidden"});
  assert.equal(observed.length,4);
  const pending = page.waitForResponse(res => organization(res.request()) && res.status() === 200);
  await click(button("新建"));
  const response = (await (await pending).json()).data.data;
  assert(response.some(item => item.name === "物料中心"));
  assert(response.every(item => !item.company && !item.parent && !item.remark));
  assert.equal(observed.length,5);
  await fill(field("名称").locator("input"),"临时重开件");
  assert(observed.every(item => !item.includeAll && item.select?.join() === "name,objectId"));
  await pick("所属组织","物料中心");
  assert(await dialog().evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await click(button("取消",dialog()));
  await click(button("放弃草稿",page.locator(".el-message-box")));
  await dialog().waitFor({state:"hidden"});
  page.off("request",record);
  assert.equal(writes,0);
  console.log("PASS 业务关联仅投影组织名和标识，筛选和表单断线重试保留输入，重开重新授权且零写入",width);
};
