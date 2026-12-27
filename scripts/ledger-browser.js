"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs/promises");

/**
 * @param {object} ctx 临时业务表、合成租户、已授权会话及页面。只为本次集成测试准备带日期的混序收支。
 * @returns {Promise<void>} 使用真实筛选、核对和下载入口。跨企业、CSRF、金额或投影不符均抛错，数据随临时集群销毁。
 */
module.exports = async function testLedger({ className, company, admin, other, api, page }) {
  const Parse = require("parse/node");
  const master = { useMasterKey:true };
  const metadata = await new Parse.Query("Schema").equalTo("company",company).equalTo("name",className).first(master);
  await metadata.save({fields:{ ...metadata.get("fields"),
    posted:{type:"Date",chineseName:"记账日期",isTable:true,editComponent:"ElDatePicker"},
  }},master);
  const name = "收支合成样本";
  const values = [["2027-01-02",4],["2026-12-30",-5.1],["2026-12-30",0.1],["2027-01-03",-8]];
  await Parse.Object.saveAll(values.map(([date,amount]) =>
    new Parse.Object(className).set({company,name,amount,posted:new Date(date+"T10:00:00.000Z")})),master);
  const url = "/api/data/analysis/snapshot";
  const body = { className, filters:[{field:"name",operator:"equalTo",value:name}], columns:["posted","amount"] };
  assert.equal((await api(other,url,{method:"POST",body})).status,404);
  assert.equal((await api(admin,url,{method:"POST",body,csrf:false})).status,403);
  const prior = page.viewportSize();
  for (const width of [390,1440]) {
    await page.setViewportSize({width,height:888});
    await page.goto(process.env.PUBLIC_ORIGIN+"/business/rows");
    const form = page.locator(".common-table__filters");
    await form.getByPlaceholder("请输入名称",{exact:true}).fill(name);
    await form.getByRole("button",{name:"查询",exact:true}).click();
    await page.getByText(/共\s*4\s*条/).first().waitFor();
    await page.getByRole("button",{name:"数据核对",exact:true}).click();
    const panel = page.getByRole("dialog",{name:"数据核对"});
    await panel.getByRole("button",{name:"流水核对"}).click();
    const method = panel.getByLabel("流水核对类型");
    const rows = panel.locator("tbody tr");
    await panel.getByText(/请输入首个过账日/).waitFor();
    await panel.getByLabel("期初数").fill("3");
    await rows.first().getByText("2026-12-30").waitFor();
    assert.deepEqual((await rows.first().locator("td").allTextContents()).slice(0,7),["2026-12-30","2","3","0.1","5.1","-5","-2"]);
    await method.selectOption("gaps");
    await rows.first().getByText("2026-12-31").waitFor();
    await rows.first().getByText("2027-01-01").waitFor();
    await rows.first().getByRole("button",{name:"查看 3 行"}).click();
    const details = page.getByRole("dialog",{name:"来源明细"});
    await details.getByText("本组匹配 3 / 3 行").waitFor();
    await page.keyboard.press("Escape");
    await details.waitFor({state:"hidden"});
    const region = panel.getByRole("region",{name:"核对结果",exact:true});
    if (width === 390 && process.env.ADMIN_TEST_MARKS === "1") {
      const offset = await region.evaluate(box => { box.scrollLeft = box.scrollWidth; return box.scrollLeft; });
      assert(offset > 0);
    }
    await method.selectOption("breaches");
    await panel.getByLabel("余额警戒线").fill("2");
    await rows.last().getByText("截至末日未恢复").waitFor();
    if (width === 390 && process.env.ADMIN_TEST_MARKS === "1") {
      assert.equal(await region.evaluate(box => box.scrollLeft),0);
      console.log("PASS 390 从空档表尾切换到低余额，自动回到新结果第一列");
    }
    assert.deepEqual((await rows.first().locator("td").allTextContents()).slice(0,6),["2026-12-30","2027-01-01","3","-2","4","2027-01-02"]);
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth+2));
    if (process.env.ADMIN_TEST_SCREENSHOTS) await panel.screenshot({path:path.join(process.env.ADMIN_TEST_SCREENSHOTS,"balance-"+width+".png")});
    if (process.env.ADMIN_TEST_MARKS === "1") {
      await require("./marks-browser")({page,panel,rows,width});
    }
    await method.selectOption("closing");
    if (process.env.ADMIN_TEST_MARKS === "1") assert.equal(await panel.getByLabel("按核对标记筛选").count(),0);
    await panel.getByLabel("实结数").fill("-6.1");
    await rows.getByText("短少").waitFor();
    await rows.getByText("-0.1",{exact:true}).waitFor();
    const download = page.waitForEvent("download");
    const check = page.waitForRequest(req => req.url().endsWith(url) && req.method()==="POST");
    await panel.getByRole("button",{name:"导出核对结果"}).click();
    const csv = await fs.readFile(await (await download).path(),"utf8");
    const sent = (await check).postDataJSON();
    assert(sent.verifyRevision && !JSON.stringify(sent).includes("-6.1"));
    assert(csv.includes("短少") && csv.includes("期初 3") && !csv.includes(name));
    await panel.getByLabel("实结数").fill("-6");
    await rows.getByText("一致").waitFor();
    await panel.getByLabel("期初数").fill("3e");
    await panel.getByText(/请输入首个过账日/).waitFor();
    assert.equal(await rows.count(),0);
    await page.keyboard.press("Escape");
    await panel.waitFor({state:"hidden"});
    console.log("PASS 流水跨年日结、低余额三天后恢复与未恢复、空档首尾三笔、短少 0.1 和对平，复验未传实结数且不附明细",width);
  }
  await page.setViewportSize(prior);
};
