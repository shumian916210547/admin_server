"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");

/**
 * @param {object} ctx 隔离企业管理员、其他企业、只读身份及请求函数，在两条记录入账后执行。
 * @returns {Promise<void>} 写入一次合成规则，查重不回显他人内容。所有试算和预检不改变行数。
 */
async function check({ send, admin, other, reader, api }) {
  const rules = [
    { key: "name", kind: "pairUnique", value: "amount" },
    { key: "name", kind: "either", value: "amount" }, { key: "name", kind: "plainText" },
  ];
  const state = await send(admin,"options");
  assert.equal(state.status,200);
  const policy = { revision: state.data.policy.revision, rules };
  assert.equal((await send(reader,"policy",policy)).status,403);
  assert.equal((await send(other,"policy",policy)).status,404);
  assert.equal((await send(admin,"policy",policy,false)).status,403);
  assert.equal((await send(admin,"policy",{ ...policy, rules: [{ ...rules[0],value: "company" }] })).status,400);
  assert.equal((await send(admin,"policy",policy)).status,200);
  const file = (await send(admin,"exportPolicy")).data;
  assert.deepEqual(file.fields.map(col => col.key).sort(), ["amount","name"]);
  const compared = await send(admin,"comparePolicy",{ revision: policy.revision + 1, origin: "import",mode: "replace",file,
    binding: file.fields.map(col => col.key) });
  assert.equal(compared.status,200);
  assert.equal(compared.data.changed,false);
  const values = { name: "订单甲", amount: 11 };
  const form = { revision: policy.revision + 1, mode: "insert", values };
  assert.equal((await send(reader,"formCheck",form)).status,403);
  const duplicate = (await send(admin,"formCheck",form)).data;
  assert.equal(duplicate.issues.length,1);
  assert(!/订单甲|objectId/.test(JSON.stringify(duplicate)));
  assert.deepEqual((await send(admin,"formCheck",{ ...form,values: { name: "订单甲",amount: 10 } })).data.issues,[]);
  const found = await api(admin, "/api/data/query", { method: "POST", body: { className: "PublishRegression",
    filters: [{ field: "name", operator: "equalTo", value: "订单甲" }] } });
  const { objectId,updatedAt } = found.data.data[0];
  assert.deepEqual((await send(admin,"formCheck",{ ...form, mode: "edit", objectId, updatedAt })).data.issues,[]);
  const batch = { keys: ["name","amount"],cells: [["订单甲","11"],["订单甲","10"],["新件","0"],["新件","0"],["隐\u200B藏","0"]] };
  const bad = await send(admin,"preview",batch);
  assert.deepEqual(bad.data.issues.map(row => row.line).sort(),[1,3,4,5]);
  assert(!bad.data.ticket && !JSON.stringify(bad.data).includes("订单甲"));
  const clean = { ...batch, cells: [["订单甲","10"],["订单甲明细","11"]] };
  const first = (await send(admin,"preview",clean)).data;
  assert(first.ticket);
  assert.equal((await send(admin,"commit",{ ...batch, ticket: first.ticket })).status,409);
  const scan = (await send(reader,"scan")).data;
  assert.equal(scan.total,16);
  assert.deepEqual(scan.issues,[]);
  console.log("PASS 授权内组合查重、非笛卡尔误报、原行排除、同批首行、隐形字符、提交复检、跨企业与规则包回读");
}

/** @param {object} ctx 真实物料台账的规则面板与输入函数，已存在三行。 @returns {Promise<void>} 只试算，结束前放弃本次草稿。 */
async function browser({ panel, page, click, button, fill, width }) {
  const field = panel.getByLabel("规则字段"), mode = panel.getByLabel("检查方式"), other = panel.getByLabel("关联字段");
  const trial = () => click(button("试算当前查询",panel));
  await field.first().selectOption("name");
  await mode.first().selectOption("same");
  assert.equal(await other.first().locator("option[value=stock]").count(),0);
  await other.first().selectOption("status");
  await click(button("添加规则",panel));
  await field.nth(1).selectOption("status");
  await mode.nth(1).selectOption("different");
  await other.nth(1).selectOption("name");
  await panel.getByText(/要求两列同时相同和不同/).waitFor();
  await mode.nth(1).selectOption("pairUnique");
  await other.nth(1).selectOption("updatedOn");
  assert.equal(await panel.getByText(/要求两列同时相同和不同/).count(),0);
  await trial();
  await panel.getByText(/应与 status 一致/).first().waitFor();
  await mode.first().selectOption("either");
  await other.first().selectOption("stock");
  await trial();
  await panel.getByText(/试算 3 条/).waitFor();
  await mode.first().selectOption("code");
  await fill(panel.getByLabel("规则参数"), "AA-999");
  await click(button("添加规则",panel));
  await field.nth(2).selectOption("updatedOn");
  await mode.nth(2).selectOption("monthEnd");
  await trial();
  await panel.getByText(/不符合编码格式 AA-999/).first().waitFor();
  assert.equal(await panel.getByText(/不是 UTC 月末/).count(),3);
  assert.equal(await panel.getByText(/不符合编码格式/).count(),3);
  assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 2));
  if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS,"business-rules-" + width + ".png") });
  await click(button("放弃修改",panel));
  console.log("PASS 业务草稿冲突消除、列确认、组合列、备选、编码与 UTC 月末三条实测",width);
}
module.exports = { check, browser };
