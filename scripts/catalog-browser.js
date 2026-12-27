"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

/**
 * @param {object} ctx 隔离企业以及已授权的管理页面。 @returns {Promise<void>} 只在测试集群配置业务模型，执行两种宽度的真实核查与本地下载。
 * 含私有控件、跨企业关系、间接影响及下载前漂移。无外部服务调用或生产变更。
 */
module.exports = async function verifyCatalog({ api,admin,reader,other,company,page }) {
  const Parse = require("parse/node"), master = { useMasterKey:true };
  const endpoint = "/api/schema-catalog";
  const scope = await new Parse.Query("Company").get((await api(other,"/api/auth/session")).data.company.objectId,master);
  /** @param {object} who 测试账号。 @param {object} [extra] 未知字段。 @param {boolean} [csrf] CSRF 开关。 @returns {Promise<object>} 实际 BFF 读取结果。 */
  const read = (who,extra={},csrf=true) => api(who,endpoint,{method:"POST",csrf,body:{action:"inventory",...extra}});
  assert.equal((await read({})).status,401);
  assert.equal((await read(admin,{},false)).status,403);
  assert.equal((await read(reader)).status,403);
  assert.equal((await read(admin,{companyId:scope.id})).status,400);
  const base = {type:"String",isTable:true,chineseName:"物料编码",componentOption:{defaultValue:"private-draft-marker"}};
  /** @param {string} name 业务类名。 @param {object} fields 合成配置。 @param {object} [user] 当前租户。 @param {object} [owner] 该租户标识。 @returns {Promise<object>} 建立一次性物理表与配置。 */
  async function build(name,fields,user=admin,owner=company) {
    const definitions = Object.entries(fields).map(([name,f]) => ({name,type:f.type,options:f.targetClass ? {targetClass:f.targetClass} : {}}));
    const made = await api(user,"/api/schema",{ method:"POST",body:{className:name,fields:definitions} });
    assert.equal(made.status,201,name);
    return new Parse.Object("Schema").save({company:owner,name,nickName:"样本"+name,fields},master);
  }
  await build("OtherEnterprise",{foreignOnly:base},other,scope);
  const extras = Object.fromEntries(Array.from({length:22},(_,n) => ["unit"+n,{type:"Number",chineseName:"规格"+n}]));
  const source = await build("ItemMaster",{ code:base,alias:{...base,isFilter:true,isTable:false},concealed:{ ...base,editComponent:"ElInputPassword" },
    secretKey:base, external:{type:"Pointer",targetClass:"OtherEnterprise"},...extras });
  await build("ItemDelivery",{code:{type:"Number",chineseName:"数字编码"},asset:{type:"Pointer",targetClass:"ItemMaster",chineseName:"物料"}});
  await build("ItemReturn",{bill:{type:"Pointer",targetClass:"ItemDelivery",chineseName:"配送单"}});
  const seen = await read(admin);
  assert.equal(seen.status,200);
  assert.equal(seen.response.headers.get("cache-control"),"no-store");
  assert(!/private-draft-marker|OtherEnterprise|concealed|foreignOnly|secretKey|external/.test(JSON.stringify(seen.data)));
  assert.deepEqual((await read(other)).data.tables.map(t => t.key),["OtherEnterprise"]);
  const {buildCatalog} = require("../services/schema-catalog");
  assert.throws(() => buildCatalog(Array(501),[],new Set()),{status:422});
  const physical = await Parse.Schema.all(master);
  const old = source.get("fields");
  assert.equal(buildCatalog([source,source],physical,new Set()).tables.length,0);
  const wide = new Parse.Object("Schema").set({name:"ItemMaster",fields:Object.fromEntries(Array.from({length:4001},(_,i)=>["item"+i,base]))});
  assert.throws(() => buildCatalog([wide],physical,new Set()),{status:422});
  console.log("PASS 字段目录管理员、匿名、CSRF、越权参数、外部关联和密码忽略、歧义与容量保护");
  const tab = await page.context().browser().newPage({ storageState:await page.context().storageState() });
  try {
    tab.setDefaultTimeout(15000);
    const downloads = [];
    tab.on("download",d => downloads.push(d));
    const dialog = tab.getByRole("dialog",{name:"企业字段目录"});
    const list = dialog.getByRole("list");
    const choose = value => dialog.getByLabel("核查方式").selectOption(value);
    const run = name => dialog.getByRole("button",{name,exact:true}).click();
    for (const width of [390,1440]) {
      await tab.setViewportSize({width,height:width===390?844:1000});
      await tab.goto(process.env.PUBLIC_ORIGIN + "/system/table");
      await tab.getByRole("button",{name:"字段目录",exact:true}).click();
      await list.getByText("ItemDelivery.asset",{exact:true}).waitFor();
      const keyword = dialog.getByPlaceholder("编码或显示名");
      await keyword.fill("规格");
      await dialog.getByText(/共 22 项/).waitFor();
      await run("下一页");
      assert.equal(await list.getByRole("listitem").count(),2);
      await keyword.fill("编码");
      await dialog.getByText(/共 3 项/).waitFor();
      await dialog.getByLabel("字段类型").selectOption("String");
      await dialog.getByText(/共 2 项/).waitFor();
      const wait = tab.waitForEvent("download");
      await run("下载匹配字典 JSON");
      const exported = JSON.parse(await fs.readFile(await (await wait).path(),"utf8"));
      assert.deepEqual(exported.fields.map(f => f.key),["alias","code"]);
      assert(!/private-draft-marker|componentOption|secretKey/.test(JSON.stringify(exported)));
      await keyword.fill("");
      await dialog.getByLabel("字段类型").selectOption("");
      await choose("check");
      await list.getByText(/同表显示名重复、可查但不在列表/).waitFor();
      await choose("compare");
      await dialog.getByLabel("左表").selectOption("ItemMaster");
      await dialog.getByLabel("右表").selectOption("ItemDelivery");
      await list.getByText(/类型 String → Number/).waitFor();
      assert.match(await list.innerText(),/仅左表/);
      assert.match(await list.innerText(),/仅右表/);
      await choose("impact");
      await list.getByText(/ItemReturn.bill/).waitFor();
      assert.match(await list.innerText(),/第 2 层/);
      assert(await dialog.evaluate(node => node.scrollWidth<=node.clientWidth+1));
      assert(await dialog.locator(".catalog").evaluate(node => node.scrollWidth<=node.clientWidth+1));
      if (process.env.ADMIN_TEST_SCREENSHOTS) await dialog.screenshot({path:path.join(process.env.ADMIN_TEST_SCREENSHOTS,"catalog-"+width+".png")});
      await choose("find");
      await source.save({fields:{...old,code:{...base,chineseName:"改名后"}}},master);
      const before = downloads.length;
      await run("下载匹配字典 JSON");
      await dialog.getByText(/目录已变化/).waitFor();
      assert.equal(downloads.length,before);
      await source.save({fields:old},master);
      await run("重新核对");
      await list.getByText("ItemDelivery.asset",{exact:true}).waitFor();
      await tab.keyboard.press("Escape");
      await dialog.waitFor({state:"hidden"});
      console.log("PASS 目录二十二列翻页、按名和类型检索、配置线索、两表差异、两级被引用、匹配字典下载及漂移阻断",width);
    }
  } finally { await tab.close(); }
};
