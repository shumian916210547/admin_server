"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

/** @param {object} ui 仅限可回收集群的管理员与常规交互工具。 @returns {Promise<void>} 真实七列工单从预检到一条普通成员记录，负例不计入开通成本。 */
module.exports = async function ticket({ page, width, click, fill, button, dialog, submit, press, measure, pick, field, navigate, signIn, origin, password }) {
  const source = process.env.ADMIN_TEST_TICKET;
  assert(["manual","library"].includes(source));
  const columns = [["qty","需求量","数字"], ["subject","工单主题"], ["priority","响应级别","数字"],
    ["dueAt","截止日期","日期"], ["resolved","已解决","是非"], ["part","物料编号"], ["field2","=待通知"]];
  const target = "/service/ServiceTicket";
  const box = dialog();
  /** @param {string} label 当前窗口按钮名。 @returns {Promise<void>} 指定弹窗操作一次。 */
  const act = (label) => click(button(label, box));
  await navigate("/system/table");
  measure("进入表格管理");
  await click(button("新建"));
  /** @returns {Promise<void>} 手工指定同一字段集合，默认均可展示，仅响应级别不作筛选。 */
  async function compose() {
    for (const [index, [key, label, type]] of columns.entries()) {
      await act("添加一行");
      const row = box.locator(".draft__field").nth(index);
      await fill(row.getByLabel("字段标识" + (index + 1)), key);
      await fill(row.getByLabel("字段名称" + (index + 1)), label);
      if (type) {
        await click(row.locator(".el-select"));
        await click(page.getByRole("option", { name: type, exact: true }));
      }
      if (key === "priority") await click(row.locator(".el-checkbox").filter({ hasText: "筛选" }));
    }
  }
  if (source === "library") {
    await compose();
    await act("组合与整理");
    await click(box.locator(".compose__library summary").first());
    await fill(box.getByLabel("私人模板名"), "服务需求");
    await act("保存为私人模板");
    await box.getByText(/第 1 版/).waitFor();
    await act("取消");
    await box.waitFor({ state: "hidden" });
    await page.reload();
    await button("新建").waitFor();
    measure("一次性私人模板准备与重载");
    await click(button("新建"));
  }
  await fill(box.getByPlaceholder("请输入表格名称"), "ServiceTicket");
  await fill(box.getByPlaceholder("请输入表格别名"), "服务工单");
  await click(field("生成路由").locator(".el-switch"));
  if (source === "manual") await compose();
  else {
    await act("组合与整理");
    await click(box.locator(".compose__library summary").first());
    await act("与草稿比较");
    await act("合并所选字段");
  }
  await act("预检草稿");
  await box.getByText(/预检通过.*7 个展示列.*6 个筛选项/).waitFor();
  for (const [index, [key, label, type]] of columns.entries()) {
    const row = box.locator(".draft__field").nth(index);
    assert.equal(await row.getByLabel("字段标识" + (index + 1)).inputValue(), key);
    assert.equal(await row.getByLabel("字段名称" + (index + 1)).inputValue(), label);
    assert((await row.locator(".el-select").textContent()).includes(type || "文本"));
    assert.equal(await row.getByRole("checkbox", { name: "筛选" }).isChecked(), key !== "priority");
  }
  measure("工单确认前-" + source);
  await submit();
  const schema = page.locator(".schema-page__table .el-table__row").filter({ hasText: "ServiceTicket" }).first();
  await schema.waitFor();
  measure("确认建表与路由");
  await click(button("引导开通", schema));
  await page.waitForURL(origin + "/system/module");
  const quick = process.env.ADMIN_TEST_QUICK === "1";
  await click(button(quick ? "携此页新建模块草稿" : "新建"));
  await fill(field("名称").locator("input"), "客户服务");
  await fill(field("路径").locator("input"), "service");
  if (quick) await field("子路由").getByText("服务工单", { exact: true }).first().waitFor();
  else await pick("子路由", "服务工单");
  await submit();
  if (!quick) await page.reload();
  await page.locator(".setup__head").getByText(target, { exact: true }).waitFor();
  measure("工单菜单挂载与刷新");
  await click(button("分配岗位"));
  await page.waitForURL(origin + "/system/position");
  await click(button(quick ? "起草本页查看和新增岗位" : "新增岗位"));
  await fill(box.getByPlaceholder("例如：区域运营专员"), "受理专员");
  const option = box.locator(".position-page__tree-title--page").filter({ has: page.getByText("服务工单", { exact: true }) }).first();
  const insert = option.locator('xpath=ancestor::*[@role="treeitem"][1]').locator(".position-page__tree-title--permission").filter({ hasText: /^新建$/ });
  if (quick) {
    assert(await option.getByRole("checkbox").isChecked());
    assert(await insert.getByRole("checkbox").isChecked());
    assert.equal(await box.getByRole("checkbox",{checked:true}).count(),3);
    await box.getByText("1 个页面已选").waitFor();
  } else {
    await click(option.locator(".el-checkbox"));
    await click(insert.locator(".el-checkbox"));
  }
  await submit("保存");
  measure("工单查询及新建岗位");
  await click(button("开通成员"));
  await page.waitForURL(origin + "/system/member");
  const seat = button("以受理专员新增成员 · 查看和新增");
  await click(quick ? seat : button("新增成员"));
  await fill(field("登录账号").locator("input"), "ticket-entry");
  await fill(field("初始密码").locator("input"), password);
  await fill(field("姓名").locator("input"), "专员甲");
  if (quick) {
    await field("岗位").getByText("受理专员", { exact: true }).first().waitFor();
    assert.equal(await field("关联组织").getByText("物料中心").count(), 0);
    assert.equal(await field("组织数据权限").getByText("物料中心").count(), 0);
    await box.getByText(/本页单页岗位 · 查看和新增/).waitFor();
  } else await pick("岗位", "受理专员");
  await click(field("关联组织").locator(".el-select"));
  await click(page.locator(".el-select-dropdown:visible .el-tree-node__content").filter({ hasText: "物料中心" }).locator(".el-checkbox"));
  await press("Escape");
  assert.equal(await box.locator(".scope-impact").count(), 0);
  await act("将已选末级组织填入范围");
  await box.getByText(/当前树预计覆盖 1 个启用组织/).waitFor();
  assert.equal(await button("将已选末级组织填入范围", box).count(), 0);
  await submit("保存");
  measure("工单首位成员");
  const member = page.locator(".member-page .el-table__row").filter({ hasText: "ticket-entry" }).first();
  if (quick) {
    const middle = page.locator(".member-page__middle");
    assert(await middle.evaluate(node => node.clientHeight >= 140));
    console.log("MEASURE 开通后成员列表可见高度",width,await middle.evaluate(node => node.clientHeight));
  }
  await click(button("访问诊断", member));
  await box.getByText("基本访问条件具备", { exact: true }).waitFor();
  await box.getByText("新增 · 允许", { exact: true }).waitFor();
  await box.getByText("编辑 · 未授权", { exact: true }).waitFor();
  await press("Escape");
  await box.waitFor({ state: "hidden" });
  measure("工单访问诊断");
  if (quick) {
    const seats = page.getByRole("region",{ name:"本页单页岗位" });
    await seat.waitFor();
    assert(await seats.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    if (process.env.ADMIN_TEST_SCREENSHOTS) await seats.screenshot({ path:path.join(process.env.ADMIN_TEST_SCREENSHOTS, "seats-" + width + ".png") });
    // 复核时中断网络，不允许创建成员，也不能关闭或丢失输入。待用户主动取消。
    await click(seat);
    await fill(field("登录账号").locator("input"), "ticket-cancelled");
    await fill(field("初始密码").locator("input"), password);
    await fill(field("姓名").locator("input"), "取消样本");
    await click(field("关联组织").locator(".el-select"));
    await click(page.locator(".el-select-dropdown:visible .el-tree-node__content").filter({ hasText:"物料中心" }).locator(".el-checkbox"));
    await press("Escape");
    await act("将已选末级组织填入范围");
    let saved = 0;
    /** @param {object} req 当前页面的请求。 @returns {void} 仅统计成员写入，绝不保留密码。 */
    const observe = req => { if (req.method() === "POST" && req.url().includes("/members")) saved++; };
    page.on("request", observe);
    let attempts = 0, unlock;
    const hold = new Promise(resolve => { unlock = resolve; });
    /** @param {object} route 开通检查请求。 @returns {Promise<void>} 暂停并断开本次复核，不模拟授权结果。 */
    const outage = async route => { attempts++; await hold; await route.abort("failed"); };
    await page.route("**/api/account/setup", outage);
    const pending = page.waitForRequest("**/api/account/setup");
    await button("保存", box).dblclick();
    await pending;
    try {
      assert(await button("取消", box).isDisabled());
      assert(await field("姓名").locator("input").isDisabled());
      await press("Escape");
      assert(await box.isVisible());
    } finally { unlock(); }
    await page.getByText(/无法确认原岗位权限/).first().waitFor();
    assert.equal(await field("姓名").locator("input").inputValue(),"取消样本");
    await page.unroute("**/api/account/setup", outage);
    assert.equal(saved,0);
    assert.equal(attempts,1);
    console.log("PASS 成员双击只发一次复核，待定时锁定表单与取消",width);
    await act("取消");
    page.off("request",observe);
    await box.waitFor({state:"hidden"});
    await click(button("重查配置"));
    await seat.waitFor();
    measure("确认失败单独测试");
    console.log("PASS 工单草稿明确选择两项权限，无自动组织授权，复核失败零写入且保留输入，可取消重新核对", width);
  }
  // 验证用负例另段统计，不计入首人开通。
  await click(button("分配岗位"));
  await page.waitForURL(origin + "/system/position");
  await click(button("新增岗位"));
  await fill(box.getByPlaceholder("例如：区域运营专员"), "未分配工单");
  await click(box.locator(".position-page__tree-title--page").filter({ has: page.getByText("首页", { exact: true }) }).first().locator(".el-checkbox"));
  await submit("保存");
  await click(button("开通成员"));
  await page.waitForURL(origin + "/system/member");
  await click(button("新增成员"));
  await fill(field("登录账号").locator("input"), "ticket-none");
  await fill(field("初始密码").locator("input"), password);
  await fill(field("姓名").locator("input"), "专员乙");
  await pick("岗位", "未分配工单");
  for (const label of ["关联组织", "组织数据权限"]) {
    await click(field(label).locator(".el-select"));
    await click(page.locator(".el-select-dropdown:visible .el-tree-node__content").filter({ hasText: "物料中心" }).locator(".el-checkbox"));
    await press("Escape");
  }
  await submit("保存");
  if (quick) {
    await seat.waitFor();
    assert.equal(await page.getByRole("region",{ name:"本页单页岗位" }).getByText(/未分配工单/).count(),0);
  }
  measure("仅负例准备");
  const panel = page.locator(".arrival");
  await click(panel.locator("summary"));
  await click(panel.getByLabel(/ticket-entry/));
  await click(panel.getByLabel(/ticket-none/));
  await click(button("核查所选成员", panel));
  await panel.getByText(/超出预期 新增/).waitFor();
  await panel.getByText(/岗位未选择页面/).waitFor();
  await click(panel.getByLabel("新增", { exact: true }));
  await panel.locator("article").first().waitFor({ state: "detached" });
  assert.equal(await panel.locator("article").count(), 0);
  await click(button("核查所选成员", panel));
  await panel.getByText(/符合 1 \/ 2/).waitFor();
  assert.equal(await button("复验并下载交接说明", panel).count(), 0);
  await click(panel.getByLabel(/ticket-none/));
  await click(button("核查所选成员", panel));
  await panel.getByText(/符合 1 \/ 1/).waitFor();
  if (process.env.ADMIN_TEST_AREAS === "1") {
    await fill(panel.getByLabel("查找预期组织"), "独立");
    await click(panel.getByLabel(/独立分区/));
    await button("复验并下载交接说明",panel).waitFor({ state: "detached" });
    await click(button("核查所选成员", panel));
    await panel.locator("article").getByText(/缺少组织 独立分区.*额外组织 1 个.*物料中心/).waitFor();
    await panel.getByText(/0 人可承接 · 无人覆盖/).waitFor();
    assert.equal(await button("复验并下载交接说明", panel).count(),0);
    await click(panel.getByLabel(/独立分区/));
    await fill(panel.getByLabel("查找预期组织"), "");
    await click(panel.getByLabel(/物料中心/));
    await click(button("核查所选成员", panel));
    await panel.getByText(/符合 1 \/ 1/).waitFor();
    await panel.getByText(/1 人可承接 · 仅一人/).waitFor();
    console.log("PASS 同为一个组织的范围错配被阻断，精确选择后实际覆盖由无人变为一人", width);
  }
  assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 2));
  const file = page.waitForEvent("download");
  await click(button("复验并下载交接说明", panel));
  const text = await fs.readFile(await (await file).path(), "utf8");
  assert(text.includes(target) && text.includes("查看、新增") && !/ticket-entry|独立分区|物料中心|专员甲|删除|编辑|https?:/i.test(text));
  if (process.env.ADMIN_TEST_SCREENSHOTS) await panel.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `checklist-${source}-${width}.png`) });
  await click(panel.locator("summary"));
  await panel.locator("article").first().waitFor({ state: "detached" });
  assert.equal(await panel.locator("article").count(), 0);
  measure("可选交接及负例核对");
  console.log("PASS 不自动配置范围、明确复用叶节点，交接核对两人缺失与超配、选择变化、复验文本脱敏与收起清理");
  const operator = await signIn("ticket-entry");
  await navigate(target);
  await click(button("新建"));
  await pick("所属组织", "物料中心");
  await fill(field("工单主题").locator("input"), "工单样本-24");
  await fill(field("响应级别").locator("input"), "2");
  await fill(field("需求量").locator("input"), "0");
  await fill(field("物料编号").locator("input"), "PART-001");
  await fill(field("截止日期").locator("input"), "2026-12-29 10:30:00");
  await press("Tab");
  await fill(field("=待通知").locator("input"), "已登记");
  await submit();
  const seen = operator.locator(".common-table__data").getByText("工单样本-24", { exact: true });
  await seen.first().waitFor();
  await operator.reload();
  await seen.first().waitFor();
  assert.equal(await seen.count(), 1);
  assert.equal(await button("修改").count(), 0);
  assert.equal(await button("删除").count(), 0);
  if (process.env.ADMIN_TEST_SCREENSHOTS) await operator.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `ticket-${source}-${width}.png`) });
  measure("工单操作者登录与首条记录重载");
  const stranger = await signIn("ticket-none");
  await click(button("搜索菜单"));
  await fill(dialog().getByPlaceholder("输入菜单、模块或路径"), target);
  await dialog().getByText(/没有匹配的可用菜单/).waitFor();
  const denied = await stranger.request.post(origin + "/api/data/query", {
    headers: { Origin: origin, "X-CSRF-Token": await stranger.evaluate(() => sessionStorage.getItem("shumian_admin_csrf")) },
    data: { className: "ServiceTicket" },
  });
  assert.equal(denied.status(), 403);
  assert(!(await denied.text()).includes("工单样本-24"));
  measure("仅负例验证");
  console.log("PASS 七列工单、授权操作者首条重载，未分配者无菜单及行，明确 API 403", source, width);
};
