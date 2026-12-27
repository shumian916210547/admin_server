"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");

/** @param {object} ctx 隔离的管理员、普通成员、第二租户和 API 助手。 @returns {Promise<void>} 只创建临时企业规则，不保存草稿。 */
async function check({ api, admin, other, reader }) {
  const className = "PublishRegression";
  /** @param {object} user 当前测试身份。 @param {object} body 核查动作。 @param {boolean} csrf 是否携带令牌。 @returns {Promise<object>} 真实应答。 */
  const send = (user, body, csrf = true) => api(user, "/api/intake", { method: "POST", body: { className, ...body }, csrf });
  const plan = { action: "formPlan", mode: "insert" };
  assert.equal((await send({}, plan)).status, 401);
  assert.equal((await send(other, plan)).status, 404);
  assert.equal((await send(reader, plan)).status, 403);
  assert.equal((await send(reader, { ...plan, mode: "edit" })).status, 403);
  assert.equal((await send(admin, plan, false)).status, 403);
  assert.equal((await send(admin, plan)).data.keys.length, 0);
  const rules = [{ key: "name", kind: "unique" }, { key: "amount", kind: "min", value: "0" }];
  assert.equal((await send(admin, { action: "policy", rules, revision: 0 })).status, 200);
  assert.deepEqual((await send(admin, plan)).data.keys.sort(), ["amount", "name"]);
  const draft = { action: "formCheck", mode: "insert", revision: 1, values: { name: "订单甲", amount: -1 } };
  for (const values of [{ name: "漏列" }, { ...draft.values, company: "foreign" }, { ...draft.values, amount: [1] }]) {
    assert.equal((await send(admin, { ...draft, values })).status, 400);
  }
  assert.equal((await send(admin, { ...draft, objectId: "bad" })).status, 400);
  assert.equal((await send(admin, { ...draft, revision: 0 })).status, 409);
  const result = (await send(admin, draft)).data;
  assert.equal(result.issues.length, 2);
  assert.deepEqual(result.checks,["issue","issue"]);
  const incomplete = await send(admin,{ ...draft, values: { name: null,amount: 0 } });
  assert.deepEqual(incomplete.data.checks,["empty","pass"]);
  assert.deepEqual(incomplete.data.issues,[]);
  assert(!/订单甲|objectId|updatedAt/.test(JSON.stringify(result)));
  const matches = await api(admin, "/api/data/query", { method: "POST", body: { className,
    filters: [{ field: "name", operator: "equalTo", value: "订单甲" }] } });
  const { objectId, updatedAt } = matches.data.data[0];
  const edit = { ...draft, mode: "edit", objectId, updatedAt, values: { name: "订单甲", amount: 0 } };
  assert.deepEqual((await send(admin, edit)).data.issues, []);
  assert.equal((await send(admin, { ...edit, updatedAt: new Date(0).toISOString() })).status, 409);
  assert.equal((await send(admin, { ...edit, objectId: "absent" })).status, 409);
  const duplicate = await send(admin, { ...edit, values: { name: "订单甲明细", amount: 0 } });
  assert.equal(duplicate.data.issues[0].key, "name");
  assert.deepEqual((await send(admin, { action: "history" })).data.items, []);
  const links = [{ key: "name",kind: "pairUnique",value: "amount" },{ key: "amount",kind: "requiredWith",value: "name" }];
  assert.equal((await send(admin,{ action: "policy",revision: 1,rules: links })).status,200);
  for (const [name,amount,states] of [[null,0,["empty","inactive"]],["甲",null,["empty","issue"]],
    ["订单甲",11,["issue","pass"]],["订单甲",10,["pass","pass"]]]) {
    const checked = await send(admin,{ ...draft,revision: 2, values: { name,amount } });
    assert.deepEqual(checked.data.checks,states);
    assert(!/订单甲|objectId|updatedAt/.test(JSON.stringify(checked.data)));
  }
  console.log("PASS 企业自查逐条判定通过、需核对、条件未触发及缺值，组合查重不回显业务值与身份");
  console.log("PASS 表单规则匿名、只读、CSRF、跨企、非法投影、完整列、规则与行版本，编辑排除自身且仅提示其他同值，无入账历史");
}

/** @param {object} ui 已建三条记录的管理员与浏览器交互助手。 @returns {Promise<void>} 真实设置规则，试填和纠正，放弃草稿后检查原行。 */
async function form({ page, width, click, fill, button, dialog, field, press }) {
  const box = dialog();
  await click(button("导入与质量"));
  await click(button("企业规则", box));
  for (const [key, kind, value] of [["stock","step","3"], ["status","oneOf","待复核|已复核"], ["name","unique",""]]) {
    await click(button("添加规则", box));
    await box.getByLabel("规则字段").last().selectOption(key);
    await box.getByLabel("检查方式").last().selectOption(kind);
    if (value) await fill(box.getByLabel("规则参数").last(), value);
  }
  await click(button("保存企业规则", box));
  await click(page.locator(".el-message-box").getByRole("button", { name: "确认执行" }));
  await box.getByText(/企业规则版本 1/).waitFor();
  await press("Escape");
  await box.waitFor({ state: "hidden" });
  await click(button("新建"));
  await fill(field("名称").locator("input"), "支架");
  await fill(field("状态").locator("input"), "错误状态");
  await fill(field("库存").locator("input"), "4");
  await press("Tab");
  await click(box.getByText("录入规则与自查"));
  const panel = box.locator(".form-check");
  await panel.getByText(/规则版本 1/).waitFor();
  const check = button("核查本次填写", box);
  const req = page.waitForRequest(r => r.url().endsWith("/intake") && r.postDataJSON().action === "formCheck");
  await click(check);
  assert.deepEqual(Object.keys((await req).postDataJSON().values).sort(), ["name","status","stock"]);
  await panel.getByText("请核对 3 个问题").waitFor();
  const scope = panel.getByText("查重仅限当前可见记录，不保证全库唯一。");
  await scope.waitFor();
  assert.equal(await panel.getByText(/需核对 ·/).count(),3);
  assert(await box.evaluate(el => el.scrollWidth <= el.clientWidth + 2));
  if (process.env.ADMIN_TEST_SCREENSHOTS) await panel.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `draft-check-${width}.png`) });
  await click(button("定位库存", panel));
  assert(await field("库存").locator("input").evaluate(el => document.activeElement === el));
  await fill(field("库存").locator("input"), "0");
  await press("Tab");
  await panel.locator(".form-check__result").waitFor({ state: "detached" });
  await click(button("填入待复核", panel));
  assert.equal(await field("状态").locator("input").inputValue(), "待复核");
  await fill(field("名称").locator("input"), "备用支架");
  await click(check);
  await panel.getByText("本次未发现规则问题").waitFor();
  await scope.waitFor();
  await panel.getByText(/已核查 3 项，未执行 0 项/).waitFor();
  await click(button("取消", box));
  await click(button("放弃草稿"));
  await box.waitFor({ state: "hidden" });
  const table = page.locator(".common-table__data");
  assert.equal(await table.getByText("备用支架").count(), 0);
  await click(button("修改", table.locator(".el-table__row").filter({ hasText: "支架" }).first()));
  await click(box.getByText("录入规则与自查"));
  await panel.getByText(/规则版本 1/).waitFor();
  await click(check);
  await panel.getByText("本次未发现规则问题").waitFor();
  await scope.waitFor();
  await panel.getByText(/已核查 3 项，未执行 0 项/).waitFor();
  await click(button("取消", box));
  await box.waitFor({ state: "hidden" });
  for (const [kind,revision] of [["pairUnique",2],["required",3]]) {
    await click(button("导入与质量"));
    await click(button("企业规则", box));
    await box.getByLabel("检查方式").nth(2).selectOption(kind);
    if (kind === "pairUnique") await box.getByLabel("关联字段").selectOption("stock");
    await click(button("保存企业规则",box));
    await click(page.locator(".el-message-box").getByRole("button", { name: "确认执行" }));
    await box.getByText("企业规则版本 " + revision,{ exact:false }).waitFor();
    await press("Escape");
    await box.waitFor({ state: "hidden" });
    await click(button("新建"));
    await fill(field("名称").locator("input"), "支架");
    await fill(field("库存").locator("input"), "12");
    await press("Tab");
    await click(box.getByText("录入规则与自查"));
    await panel.getByText("规则版本 " + revision, { exact:false }).waitFor();
    await click(check);
    await panel.getByText(/已核查 2 项，未执行 1 项/).waitFor();
    if (kind === "pairUnique") {
      await scope.waitFor();
      await panel.getByText(/当前可见范围内有其他记录使用同一组合/).waitFor();
      await fill(field("库存").locator("input"), "15");
      await press("Tab");
      await panel.locator(".form-check__result").waitFor({ state: "detached" });
      await click(check);
      await panel.getByText("已检查的规则未发现问题").waitFor();
      await scope.waitFor();
      await panel.getByText(/缺值未检查/).waitFor();
      assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 2));
      if (process.env.ADMIN_TEST_SCREENSHOTS) await panel.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS,"scope-" + width + ".png") });
    } else {
      assert.equal(await scope.count(),0);
    }
    await click(button("取消",box));
    await click(button("放弃草稿"));
    await box.waitFor({ state: "hidden" });
  }
  console.log("PASS 单列和组合查重命中与通过均有范围说明，未配置查重时不展示，未填项未报告通过",width);
  console.log("PASS 浏览器企业规则仅发三列，定位与枚举选填、重复和步长纠正、零值重查与原行自排除，未提交业务草稿", width);
}
module.exports = { check, form };
