"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const Parse = require("parse/node");

/**
 * @param {object} context 一次性 PostgreSQL 企业、权限脚本创建的岗位和页面、两个管理员、已登录浏览器及内部请求函数。
 * @returns {Promise<void>} 验证容量、授权汇总和真实导出。断言失败中断，合成容量成员在退出前删除。
 */
module.exports = async function verifyContinuity({ admin, other, page, company, route, api, roleId }) {
  const master = { useMasterKey: true };
  const url = "/api/governance/report";
  const before = await api(admin, url);
  const store = require("../services/workspace-db.service").pool;
  const prefix = crypto.randomBytes(3).toString("hex");
  /** @param {number} first 首个序号。 @param {number} last 末序号。 @returns {Promise<object>} 仅在一次性集群插入无口令容量样本，返回待清理的合成主键。 */
  const sample = async (first, last) => store.query(`INSERT INTO "_User" ("objectId",username,"name","company","role","isDelete","frozenUntil")
    SELECT $1::text||lpad(i::text,4,'0'),$1::text||i::text,'接班容量',$2,$3,i=2,
    CASE WHEN i=1 THEN now()+interval '1 day' ELSE NULL END FROM generate_series($4::int,$5::int) AS i RETURNING "objectId"`,
  [prefix, company.id, roleId, first, last]);
  const created = [];
  try {
    created.push(...(await sample(1, 2)).rows);
    const small = (await api(admin, url)).data;
    const listed = small.matrix.find((row) => row.role === "业务检索岗");
    const oldSize = before.data.coverage.members;
    created.push(...(await sample(3, 503)).rows);
    const large = await api(admin, url);
    assert.equal(listed.members, 1);
    assert.equal(small.continuity.frozen, before.data.continuity.frozen + 1);
    assert.equal(large.status, 200);
    assert.equal(large.data.coverage.members, oldSize + 501);
    assert.equal(large.data.matrix.find((row) => row.role === "业务检索岗").members, 502);
    assert(!JSON.stringify(large.data).includes("接班容量"));
    assert(!JSON.stringify(large.data).includes(created[2].objectId));
    assert.equal((await api(other, url)).data.continuity.roles.some((r) => r.name === "业务检索岗"), false);
    created.push(...(await sample(504,5002)).rows);
    assert.equal((await api(admin, url)).status, 422);
    console.log("PASS 管理检查新增 503 名样本只计 501 人、无身份信息、异企隔离和 5000 人上限拒绝截断");
  } finally {
    await store.query('DELETE FROM "_User" WHERE "objectId"=ANY($1) AND company=$2', [created.map((row) => row.objectId), company.id]);
  }
  created.length = 0;
  const fixtures = [];
  /** @param {string} name 合成岗位名。 @param {string[]} rights 按钮。 @returns {Promise<object>} 新岗位，仅用于此检查。 */
  async function position(name, rights) {
    const role = await new Parse.Object("Role").save({ company, name, module: [route] }, master);
    fixtures.push(role);
    fixtures.push(await new Parse.Object("AllotPermission").save({ company, role, routes: [route], permissions: rights }, master));
    return role;
  }
  const downloads = [];
  const collect = (item) => downloads.push(item);
  page.on("download", collect);
  try {
    const twin = await position("空岗备查", ["permission:query"]);
    const editor = await position("录入值班岗", ["permission:query", "permission:edit"]);
    const id = crypto.randomBytes(5).toString("hex");
    created.push(...(await store.query(`INSERT INTO "_User" ("objectId",username,company,role,"isDelete")
      VALUES($1,$1,$2,$3,false) RETURNING "objectId"`, [id, company.id, editor.id])).rows);
    const panel = page.getByRole("dialog", { name: "企业配置检查" });
    const tab = (name) => panel.getByRole("button", { name: new RegExp("^" + name + " ") }).click();
    const select = async (label, name) => {
      const control = panel.getByLabel(label, { exact: true });
      await control.selectOption({ label: await control.locator("option").filter({ hasText: name }).innerText() });
    };
    const exportList = () => panel.getByRole("button", { name: "导出当前结果" }).click();
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
      await page.goto(process.env.PUBLIC_ORIGIN + "/home");
      await page.getByRole("button", { name: "企业配置检查" }).click();
      await tab("岗位职责");
      await panel.getByPlaceholder("搜索名称或说明").fill("录入值班岗");
      await panel.locator("article").filter({ hasText: "编辑 1 页" }).waitFor();
      await tab("页面覆盖");
      await panel.locator("article").filter({ hasText: /交易记录.*唯一编辑岗 录入值班岗/ }).waitFor();
      await tab("相同配置");
      await panel.locator("article").filter({ hasText: "空岗备查" }).filter({ hasText: "业务检索岗" }).waitFor();
      await tab("岗位对照");
      await select("基准岗位", "业务检索岗");
      await select("对照岗位", "录入值班岗");
      await panel.locator("article").filter({ hasText: /有差异.*交易记录.*查看、编辑/ }).waitFor();
      await tab("交接试算");
      await select("模拟暂离", "录入值班岗");
      await panel.locator("article").filter({ hasText: /待交接.*缺少 编辑.*剩余查询岗/ }).waitFor();
      assert(await panel.locator(".gov").evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      const geometry = await panel.locator(".gov").evaluate((el) => ({
        available: Math.floor(el.getBoundingClientRect().bottom),
        end: Math.ceil(el.querySelector("article").getBoundingClientRect().bottom),
      }));
      assert(geometry.end <= geometry.available + 1);
      console.log("STEP 交接首项底部和可视区下沿", width, JSON.stringify(geometry));
      if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `continuity-${width}.png`) });
      const next = page.waitForEvent("download");
      await exportList();
      const data = await fs.readFile(await (await next).path(), "utf8");
      assert(data.includes("缺少 编辑") && !data.includes(id) && !data.includes("空岗备查"));
      console.log("PASS 管理员浏览器岗位职责、唯一写岗、配置相同、双岗差异、缺项交接试算和最小下载", width);
    }
    await twin.save({ name: "空岗备查已调整" }, master);
    await exportList();
    await panel.getByText(/检查结果已变化，未生成文件/).waitFor();
    assert.equal(downloads.length, 2);
    assert.equal(await panel.getByLabel("模拟暂离", { exact: true }).evaluate((el) => el.selectedIndex), 0);
    console.log("PASS 检查结果在下载前变化，阻断旧文件并清空原选择");
  } finally {
    page.off("download", collect);
    await store.query('DELETE FROM "_User" WHERE "objectId"=ANY($1) AND company=$2', [created.map((row) => row.objectId), company.id]);
    for (const row of fixtures.reverse()) await row.destroy(master);
  }
  assert.deepEqual((await api(admin, url)).data.matrix, before.data.matrix);
};
