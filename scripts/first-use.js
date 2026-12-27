"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

/**
 * 在隔离集群基础初始化后立即执行。只用正式浏览器界面配置业务数据和权限，不写入预置业务夹具。
 * @param {import("playwright").Browser} browser 隔离测试 Chromium。
 * @returns {Promise<void>} 建表、记录和账号随临时集群清理。页面错误或断言失败终止。
 */
module.exports = async function firstUse(browser) {
  const width = Number(process.env.ADMIN_TEST_WIDTH || 1440);
  assert([1440, 390].includes(width));
  const viewport = { width, height: width === 390 ? 844 : 1000 };
  const origin = process.env.PUBLIC_ORIGIN;
  assert.match(origin, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/);
  const password = crypto.randomBytes(24).toString("hex") + "Az!";
  const counts = { clicks: 0, fills: 0, keys: 0 };
  let start = performance.now();
  const total = start;
  const errors = [];
  console.log("RUN 仅通过管理界面建立业务表，宽度", width);
  let page;
  let second;
  /** @param {string} label 已完成阶段名。 @returns {void} 仅输出操作计数和本次自动化耗时，重置阶段计数。 */
  function measure(label) {
    const now = performance.now();
    console.log("STEP", label, JSON.stringify({ ...counts, ms: Math.round(now - start) }));
    start = now;
    counts.clicks = counts.fills = counts.keys = 0;
  }
  /** @param {object} item 可交互的 Playwright 定位器。 @returns {Promise<void>} 记录一次成功点击，不强制跳过可见性。 */
  async function click(item) { await item.click(); counts.clicks++; }
  /** @param {object} item 输入框。 @param {string} text 输入值。 @returns {Promise<void>} 记录一次表单填写，不输出原值。 */
  async function fill(item, text) { await item.fill(text); counts.fills++; }
  /** @param {string} key 键或组合键。 @returns {Promise<void>} 记录一次键盘操作。 */
  async function press(key) { await page.keyboard.press(key); counts.keys++; }
  /** @param {string} name 按钮名。 @param {object} [root] 检索范围。 @returns {object} 唯一可用按钮定位器。 */
  function button(name, root = page) { return root.getByRole("button", { name, exact: true }); }
  /** @returns {object} 当前显示的对话框，不操作隐藏表单。 */
  function dialog() { return page.locator(".el-dialog:visible"); }
  /** @param {string} label 标签。 @returns {object} 当前对话框表单行。 */
  function field(label) { return dialog().locator(".el-form-item").filter({ has: page.locator(".el-form-item__label").filter({ hasText: new RegExp("^" + label + "$") }) }); }
  /** @param {string} label 字段标签。 @param {string} choice 选项。 @returns {Promise<void>} 选择可见选项。 */
  async function pick(label, choice) {
    await click(field(label).locator(".el-select"));
    await click(page.getByRole("option", { name: choice, exact: true }));
    await press("Escape");
  }
  /** @param {string} [name] 提交按钮。 @returns {Promise<void>} 等待对话框完成，无写入重试。 */
  async function submit(name = "确认") {
    await click(button(name, dialog()));
    await dialog().waitFor({ state: "hidden" });
  }
  /** @param {string} username 合成账户。 @param {string} secret 合成口令。 @param {object} [client] 独立浏览器。 @returns {Promise<void>} 新建无共享存储的上下文并通过表单登录。 */
  async function login(username, secret, client = browser) {
    page = await client.newPage({ viewport, reducedMotion: "reduce", serviceWorkers: "block" });
    page.setDefaultTimeout(20000);
    page.on("pageerror", (error) => errors.push(error.name));
    await page.goto(origin + "/login");
    /** @returns {Promise<number>} 通过浏览器资源时间线检查受保护页面布局的请求次数。 */
    const layouts = () => page.evaluate(() => performance.getEntriesByType("resource").filter((entry) => /[/]assets[/]Layout-[^/]+[.]js$/.test(entry.name)).length);
    if (process.env.ADMIN_TEST_SPLIT === "1") {
      await page.getByLabel("账号").waitFor();
      assert.equal(await layouts(), 0);
    }
    await fill(page.getByLabel("账号"), username);
    await fill(page.getByLabel("密码"), secret);
    await click(button("登录"));
    await page.waitForURL(/\/home$/);
    await page.getByRole("region", { name: "我的工作台" }).waitFor();
    if (process.env.ADMIN_TEST_SPLIT === "1") {
      assert.equal(await layouts(), 1);
      console.log("PASS 受保护布局在登录后首次加载");
    }
  }
  /** @param {string} route 当前用户授权站内路径。 @returns {Promise<void>} 通过顶栏菜单检索进入，不注入路由。 */
  async function navigate(route) {
    await click(button("搜索菜单"));
    await fill(dialog().getByPlaceholder("输入菜单、模块或路径"), route);
    await click(dialog().locator(".finder__target").filter({ hasText: route }));
    await page.waitForURL(origin + route);
    await dialog().waitFor({ state: "hidden" });
    await page.locator("h1").first().waitFor();
  }
  /**
   * 验证草稿失败恢复、下载与回读、撤销和预检只读性，不提交业务变更。
   * @returns {Promise<void>} 测试完成时保留模板，后续用物料模板替换。
   */
  async function checkBlueprint() {
    await click(button("服务工单", dialog()));
    const waitFile = page.waitForEvent("download");
    await click(button("下载草稿", dialog()));
    const file = await waitFile;
    const json = await fs.readFile(await file.path(), "utf8");
    assert.equal(JSON.parse(json).fields.length, 4);
    assert(!/ServiceTicket|company|password/i.test(json));
    await click(button("客户跟进", dialog()));
    await click(button("导入与复用", dialog()));
    await dialog().locator('input[type="file"]').setInputFiles({ name: "sample.json", mimeType: "application/json", buffer: Buffer.from(json) });
    await dialog().locator(".draft__sample").getByText("工单主题", { exact: true }).waitFor();
    await click(button("撤销替换", dialog()));
    await dialog().locator(".draft__sample").getByText("客户简称", { exact: true }).waitFor();
    await click(button("导入与复用", dialog()));
    await fill(dialog().locator("textarea"), "sample\t单号\t文本\nsample\t数量\t数字");
    await click(button("导入字段", dialog()));
    await click(button("预检草稿", dialog()));
    await dialog().getByText(/字段标识重复/).waitFor();
    assert(await button("确认", dialog()).isDisabled());
    await fill(dialog().locator(".draft__field").nth(1).locator("input").first(), "qty");
    await click(button("预检草稿", dialog()));
    await dialog().getByText(/预检通过/).waitFor();
    await fill(dialog().getByPlaceholder("请输入表格名称"), "Company");
    assert(await button("确认", dialog()).isDisabled());
    await click(button("预检草稿", dialog()));
    await dialog().getByText(/非平台表名/).waitFor();
    await click(button("取消", dialog()));
    await dialog().waitFor({ state: "hidden" });
    assert.equal(await page.locator(".schema-page__table").getByText("客户跟进", { exact: true }).count(), 0);
    console.log("PASS 模板、导入导出、撤销、重复键、保留名、修改失效和取消");
  }
  try {
    await login(process.env.INITIAL_ADMIN_USERNAME, process.env.INITIAL_ADMIN_PASSWORD);
    if (process.env.ADMIN_TEST_IDENTITY === "1") {
      const minimal = await page.evaluate(() => {
        const value = JSON.parse(sessionStorage.getItem("shumian_admin_auth_context"));
        return !localStorage.getItem("role") && !value.company.admin && !value.user.role?.module &&
          value.isAdmin && value.company.objectId && value.user.objectId && true;
      });
      assert.equal(minimal,true);
      console.log("PASS 登录后浏览器无持久岗位副本、企业管理员明细和岗位重复展开",width);
    }
    measure("管理员登录");
    await navigate("/system/organization");
    await click(button("新建根组织"));
    await fill(dialog().getByPlaceholder("例如：华北区域公司"), "物料中心");
    await submit("保存");
    measure("建立组织");
    if (process.env.ADMIN_TEST_TICKET && process.env.ADMIN_TEST_AREAS === "1") {
      await click(button("新建根组织"));
      await fill(dialog().getByPlaceholder("例如：华北区域公司"), "独立分区");
      await submit("保存");
      measure("独立组织负例准备");
    }
    if (process.env.ADMIN_TEST_TICKET) {
      await require("./ticket-browser")({ page, dialog, width, click, fill, button, submit, press, measure, pick, field, navigate, origin, password,
        /** @param {string} id 仅限本夹具。 @returns {Promise<object>} 全新上下文走正常登录，不共享会话。 */
        async signIn(id) { await login(id, password); return page; },
      });
      assert.deepEqual(errors, []);
      console.log("PASS", width, Math.round(performance.now() - total));
      return;
    }
    await navigate("/system/table");
    await click(button("新建"));
    if (process.env.ADMIN_TEST_COMPOSER === "1") {
      await require("./composer-browser")({ page, dialog, width, click, fill, button, submit });
      await click(button("新建"));
    }
    if (process.env.ADMIN_TEST_DRAFT === "1") {
      await checkBlueprint();
      await click(button("新建"));
    }
    if (process.env.ADMIN_TEST_STARTER === "1") {
      await click(button("物料台账", dialog()));
      await click(button("预检草稿", dialog()));
      await dialog().getByText(/预检通过/).waitFor();
      assert(await dialog().evaluate((element) => element.scrollWidth <= element.clientWidth + 2));
      if (process.env.ADMIN_TEST_SCREENSHOTS) await dialog().screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `draft-${width}.png`) });
      await submit();
      await page.locator(".schema-page__table .el-table__row").filter({ hasText: "MaterialLedger" }).first().waitFor();
      measure("模板建表与生成路由");
      if (process.env.ADMIN_TEST_NARROW === "1") {
        const row = page.locator(".schema-page__table .el-table__row").filter({ hasText:"MaterialLedger" }).first();
        await row.getByText("正常",{exact:true}).waitFor();
        const pending = page.waitForResponse(response => {
          if (!response.url().endsWith("/api/data/query")) return false;
          const body = response.request().postDataJSON();
          return body.resultMode === "probe" && body.className === "MaterialLedger";
        });
        await click(button("检测状态"));
        assert.deepEqual((await (await pending).json()).data,{ accessible:true });
        await row.getByText("正常",{exact:true}).waitFor();
        console.log("PASS 空表访问检测仅返回正常状态，未发送业务行",width);
        measure("独立手动检测");
      }
    } else {
      await fill(dialog().getByPlaceholder("请输入表格名称"), "MaterialLedger");
      await fill(dialog().getByPlaceholder("请输入表格别名"), "物料台账");
      await click(field("生成路由").locator(".el-switch"));
      await submit();
      const row = page.locator(".schema-page__table .el-table__row").filter({ hasText: "MaterialLedger" }).first();
      await row.waitFor();
      measure("建立表与生成路由");
      for (const [key, name, type, editor] of [
        ["name", "名称", "字符串", "单行输入框"], ["status", "状态", "字符串", "单行输入框"],
        ["stock", "库存", "数字", "数字输入框"], ["updatedOn", "更新日期", "日期", "日期选择"],
      ]) {
        await click(button("新建字段", row));
        await fill(dialog().getByPlaceholder("请输入字段名称"), key);
        await pick("字段类型", type);
        await fill(dialog().getByPlaceholder("请输入中文字段名称"), name);
        await pick("编辑组件", editor);
        await click(field("筛选字段").locator(".el-switch"));
        await click(field("表格展示").locator(".el-switch"));
        await submit();
        measure("配置" + name);
      }
    }
    if (process.env.ADMIN_TEST_DRAFT === "1") {
      await click(button("新建"));
      await click(button("导入与复用", dialog()));
      await click(dialog().locator(".draft__source"));
      await click(page.getByRole("option", { name: "物料台账", exact: true }));
      await click(button("复制结构", dialog()));
      assert.equal(await dialog().locator(".draft__field").count(), 4);
      await fill(dialog().getByPlaceholder("请输入表格名称"), "MaterialLedger");
      await fill(dialog().getByPlaceholder("请输入表格别名"), "复制台账");
      await click(button("预检草稿", dialog()));
      await dialog().getByText(/表名不可用/).waitFor();
      await click(button("取消", dialog()));
      await dialog().waitFor({ state: "hidden" });
      console.log("PASS 已有表复制排除系统及组织字段，重名检查且不改写原表");
    }
    const guided = process.env.ADMIN_TEST_SETUP === "1";
    if (guided) {
      const row = page.locator(".schema-page__table .el-table__row").filter({ hasText: "MaterialLedger" }).first();
      await click(button("引导开通", row));
      await page.waitForURL(origin + "/system/module");
      await page.getByRole("region", { name: "业务页开通引导" }).getByText(/物料台账/).first().waitFor();
    } else await navigate("/system/module");
    await click(button("新建"));
    await fill(field("名称").locator("input"), "存货作业");
    await fill(field("路径").locator("input"), "inventory");
    await pick("子路由", "物料台账");
    await submit();
    await page.reload();
    await page.getByText("存货作业", { exact: true }).first().waitFor();
    measure("挂载菜单并刷新");
    if (guided) {
      await page.locator(".setup__head").getByText("/inventory/MaterialLedger", { exact: true }).waitFor();
      await click(button("分配岗位"));
      await page.waitForURL(origin + "/system/position");
    } else await navigate("/system/position");
    const handoff = process.env.ADMIN_TEST_HANDOFF === "1";
    const roles = [["库存只读", "物料台账", "ledger-reader"], ["未分配台账", "首页", "ledger-other"]];
    if (handoff) roles.push(["库存编辑", "物料台账", "ledger-editor"]);
    for (const [role, target] of roles) {
      await click(button("新增岗位"));
      await fill(dialog().getByPlaceholder("例如：区域运营专员"), role);
      const option = dialog().locator(".position-page__tree-title--page").filter({ has: page.getByText(target, { exact: true }) }).first();
      await click(option.locator(".el-checkbox"));
      if (role === "库存编辑") {
        const tree = option.locator('xpath=ancestor::*[@role="treeitem"][1]');
        await click(tree.locator(".position-page__tree-title--permission").filter({ hasText: /^编辑$/ }).locator(".el-checkbox"));
      }
      await submit("保存");
      measure("分配" + role);
    }
    if (guided) {
      await click(button("开通成员"));
      await page.waitForURL(origin + "/system/member");
    } else await navigate("/system/member");
    for (const [role, , name] of roles) {
      await click(button("新增成员"));
      await fill(field("登录账号").locator("input"), name);
      await fill(field("初始密码").locator("input"), password);
      await fill(field("姓名").locator("input"), role + "操作员");
      await pick("岗位", role);
      for (const label of ["关联组织", "组织数据权限"]) {
        await click(field(label).locator(".el-select"));
        await click(page.locator(".el-select-dropdown:visible .el-tree-node__content").filter({ hasText: "物料中心" }).locator(".el-checkbox"));
        await press("Escape");
      }
      await submit("保存");
      measure("新增" + role + "成员");
    }
    if (guided) {
      for (const [account, ready] of [["ledger-reader", true], ["ledger-other", false]]) {
        const row = page.locator(".member-page .el-table__row").filter({ hasText: account }).first();
        await click(button("访问诊断", row));
        await dialog().getByText(ready ? "基本访问条件具备" : "访问条件未满足", { exact: true }).waitFor();
        await dialog().getByText(ready ? "查看 · 允许" : "查看 · 未授权", { exact: true }).waitFor();
        for (const action of ["新增", "编辑", "删除"]) await dialog().getByText(action + " · 未授权", { exact: true }).waitFor();
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        await page.locator(".el-message:visible").first().waitFor({ state: "hidden" });
        assert.equal(await page.locator(".el-notification:visible").count(), 0);
        if (ready && process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `setup-${width}.png`) });
        await press("Escape");
        await dialog().waitFor({ state: "hidden" });
      }
      await click(button("结束引导"));
      await page.locator(".setup").waitFor({ state: "hidden" });
      await page.reload();
      await button("新增成员").waitFor();
      assert.equal(await page.locator(".setup").count(), 0);
      measure("独立验证两名成员配置并结束引导");
    }
    const target = "/inventory/MaterialLedger";
    await navigate(target);
    for (const [name, status, stock] of [["垫片", "待复核", "0"], ["螺母", "待复核", "3"], ["支架", "已复核", "12"]]) {
      await click(button("新建"));
      await pick("所属组织", "物料中心");
      await fill(field("名称").locator("input"), name);
      await fill(field("状态").locator("input"), status);
      await fill(field("库存").locator("input"), stock);
      await fill(field("更新日期").locator("input"), "2026-12-26 10:30:00");
      await press("Tab");
      await submit();
      await page.locator(".common-table__data").getByText(name, { exact: true }).first().waitFor();
    }
    measure("录入三条物料");
    if (process.env.ADMIN_TEST_OPTIONS === "1") {
      await require("./options-browser")({ page,width,button,dialog,click,fill,press,field,pick });
    }
    if (process.env.ADMIN_TEST_ACK === "1") {
      await require("./ack-browser")({ page, width, click, fill, button, dialog, field, pick, press });
      assert.deepEqual(errors, []);
      console.log("PASS", width, Math.round(performance.now() - total));
      return;
    }
    if (process.env.ADMIN_TEST_FORM_RULES === "1") {
      await require("./form-quality-check").form({ page, width, click, fill, button, dialog, field, press });
      measure("表单自查与纠正");
    }
    if (handoff) {
      const admin = page;
      await require("./handoff-browser")({ admin, width, click, fill, button, dialog, press, field, submit,
        /** @param {string} user 测试成员。 @returns {Promise<object>} 通过正常 UI 登录、导航到授权页面。 */
        async visit(user) {
          await login(user, password);
          if (user !== "ledger-other") await navigate(target);
          return page;
        },
        /** @param {object} active 已登录页面。 @returns {void} 切换操作者，不共享令牌。 */
        use(active) { page = active; },
      });
      assert.deepEqual(errors, []);
      console.log("PASS", width, Math.round(performance.now() - total));
      return;
    }
    if (process.env.ADMIN_TEST_PREPARE === "1") {
      await require("./prepare-browser")({ page, width, click, fill, button, dialog, press });
      measure("来料整理和三条入账");
      assert.deepEqual(errors, []);
      console.log("PASS", width, Math.round(performance.now() - total));
      return;
    }
    const cards = process.env.ADMIN_TEST_CARDS === "1";
    if (cards) await require("./card-browser").preview({ page, width, button, dialog, click });
    if (process.env.ADMIN_TEST_SEARCH === "1") {
      await require("./search-browser")({ page, width, button, dialog, click, fill, press });
      measure("检索与恢复");
    }
    if (process.env.ADMIN_TEST_EDITING === "1") {
      await require("./entry-browser")({ page, width, button, dialog, click, fill, press, pick, field, submit });
      measure("连续录入和版本冲突");
    }
    if (process.env.ADMIN_TEST_INTAKE === "1") {
      const panel = page.getByRole("dialog", { name: "导入与质量" });
      const approve = () => click(page.locator(".el-message-box").getByRole("button", { name: "确认执行" }));
      await click(button("导入与质量"));
      await click(button("企业规则", panel));
      await click(button("添加规则", panel));
      await panel.getByLabel("规则字段").selectOption({ value: "stock" });
      await panel.getByLabel("检查方式").selectOption({ value: "min" });
      await fill(panel.getByLabel("规则参数"), "1");
      await click(button("保存企业规则", panel));
      await approve();
      await panel.getByText(/企业规则版本 1/).waitFor();
      if (process.env.ADMIN_TEST_POLICY === "1") {
        const confirmSave = () => click(page.locator(".el-message-box").getByRole("button", { name: "保存新版本" }));
        await click(button("版本与移交", panel));
        const exported = page.waitForEvent("download");
        await click(button("导出规则包", panel));
        const source = JSON.parse(await fs.readFile(await (await exported).path(), "utf8"));
        assert.deepEqual(source.fields, [{ key: "stock", type: "Number" }]);
        assert.deepEqual(Object.keys(source).sort(), ["fields", "format", "rules"]);
        const input = panel.getByLabel("读取规则包");
        await input.setInputFiles({ name: "rules.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(source)) });
        await click(button("比较规则包", panel));
        await panel.getByText(/规则相同/).waitFor();
        source.rules[0].value = "6";
        source.fields[0].key = source.rules[0].key = "quantity";
        await input.setInputFiles({ name: "rules.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(source)) });
        await panel.getByLabel("对应quantity").selectOption("stock");
        await click(button("比较规则包", panel));
        await panel.getByText(/1 → 6/).waitFor();
        assert(await panel.locator(".policy").evaluate((box) => box.scrollWidth <= box.clientWidth + 2));
        if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `policy-${width}.png`) });
        await click(button("应用规则包", panel));
        await confirmSave();
        await panel.getByText(/当前版本 2/).waitFor();
        await click(button("查看版本历史", panel));
        await click(button("对比版本 1", panel));
        await panel.getByText(/6 → 1/).waitFor();
        await click(button("恢复为新版本", panel));
        await confirmSave();
        await panel.getByText(/当前版本 3/).waitFor();
        await click(button("企业规则", panel));
        assert.equal(await panel.getByLabel("规则参数").inputValue(), "1");
        console.log("PASS 实际下载再读、无变化、异名字段映射、规则差异、确认移交与恢复");
      }
      await fill(panel.getByLabel("规则参数"), "6");
      await click(button("试算当前查询", panel));
      await panel.getByText(/试算 3 条，新增 1 项，解除 0 项，持续 1 项/).waitFor();
      const trialFile = page.waitForEvent("download");
      await click(button("导出变动清单", panel));
      const delta = await fs.readFile(await (await trialFile).path(), "utf8");
      assert(delta.includes("低于最小值 6") && !delta.includes("螺母"));
      await fill(panel.getByLabel("规则参数"), "0");
      assert.equal(await panel.getByText(/试算 3 条/).count(), 0);
      await click(button("试算当前查询", panel));
      await panel.getByText(/试算 3 条，新增 0 项，解除 1 项/).waitFor();
      await click(button("放弃修改", panel));
      if (process.env.ADMIN_TEST_BUSINESS_RULES === "1") await require("./business-rules-check").browser({ panel,page,click,button,fill,width });
      const column = panel.getByLabel("规则字段");
      const mode = panel.getByLabel("检查方式");
      assert.equal(await mode.first().locator("option[value=prefix]").count(), 0);
      await mode.first().selectOption("step");
      await fill(panel.getByLabel("规则参数"), "2");
      await click(button("添加规则", panel));
      await column.nth(1).selectOption("status");
      await mode.nth(1).selectOption("different");
      const refField = panel.getByLabel("关联字段");
      assert.equal(await refField.locator("option[value=stock]").count(), 0);
      await refField.selectOption("name");
      await click(button("添加规则", panel));
      await column.nth(2).selectOption("updatedOn");
      await mode.nth(2).selectOption("weekday");
      await click(button("试算当前查询", panel));
      await panel.getByText(/试算 3 条，新增 4 项，解除 1 项，持续 0 项/).waitFor();
      await panel.getByText(/应为 2 的整数倍/).waitFor();
      assert.equal(await panel.getByText(/UTC 日期为周末/).count(), 3);
      assert(await panel.evaluate((box) => box.scrollWidth <= box.clientWidth + 2));
      await panel.getByText(/试算 3 条，新增 4 项/).scrollIntoViewIfNeeded();
      if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, "rules-" + width + ".png") });
      await mode.nth(1).selectOption("exclusive");
      await refField.selectOption("stock");
      await click(button("试算当前查询", panel));
      await panel.getByText(/试算 3 条，新增 7 项/).waitFor();
      await mode.nth(1).selectOption("requiredWith");
      await refField.selectOption("stock");
      await mode.nth(2).selectOption("required");
      await column.nth(2).selectOption("name");
      await mode.nth(2).selectOption("prefix");
      await fill(panel.getByLabel("规则参数").last(), "螺");
      await click(button("试算当前查询", panel));
      await panel.getByText(/试算 3 条，新增 3 项/).waitFor();
      console.log("PASS 三行物料试算倍数、关联列、周末、字面开头、互斥与条件必填，库存零参与，类型选项无误");
      await click(button("放弃修改", panel));
      await click(button("质量检查", panel));
      await click(button("检查当前查询", panel));
      await panel.getByText(/检查 3 条，发现 1 项问题/).waitFor();
      await click(button("批量新增", panel));
      const download = page.waitForEvent("download");
      await click(button("下载空模板", panel));
      const csv = await fs.readFile(await (await download).path(), "utf8");
      assert(csv.includes('"stock"') && !csv.includes("organization") && !csv.includes("垫片"));
      const select = panel.getByLabel("导入所属组织");
      const destination = await select.locator("option").filter({ hasText: "物料中心" }).getAttribute("value");
      await select.selectOption(destination);
      const csrf = await page.evaluate(() => sessionStorage.getItem("shumian_admin_csrf"));
      const denied = await page.request.post(origin + "/api/intake", { headers: { Origin: origin, "X-CSRF-Token": csrf },
        data: { action: "preview", className: "MaterialLedger", organization: "nonexistent", keys: ["name"], cells: [["未知组织"]] } });
      assert.equal(denied.status(), 403);
      await fill(panel.getByLabel("源数据"), "名称\t库存\t状态\n销钉\t0\t已复核");
      await click(button("解析粘贴表格", panel));
      await click(button("检查本批", panel));
      await panel.getByText(/低于最小值/).waitFor();
      const pending = page.waitForEvent("download");
      await click(button("下载问题清单", panel));
      const line = await fs.readFile(await (await pending).path(), "utf8");
      assert(line.includes("低于最小值") && !line.includes("销钉"));
      await panel.locator('input[type="file"]').setInputFiles({ name: "materials.csv", mimeType: "text/csv",
        buffer: Buffer.from('货品,库存,状态,更新日期,忽略\r\n=暂缓,0,旧,2026-12-26,不可上传\r\n"销钉,铜",0,旧,2026-12-26,不可上传\r\n波珠,4,旧,2026-12-25,不可上传') });
      await panel.getByLabel("映射货品").selectOption("name");
      await click(button("记住映射", panel));
      await button("忘记映射", panel).waitFor();
      await click(button("解析 CSV", panel));
      assert.equal(await panel.getByLabel("映射货品").inputValue(), "name");
      assert.equal(await page.locator(".el-message--success:visible").filter({ hasText: /规则已更新|已保存映射|企业规则已保存/ }).count(), 0);
      await click(button("修正草稿", panel));
      await click(button("暂缓本条", panel));
      const deferred = page.waitForEvent("download");
      await click(button("另存暂缓清单", panel));
      const deferredText = await fs.readFile(await (await deferred).path(), "utf8");
      assert(deferredText.includes("'=暂缓") && !deferredText.includes("不可上传") && !deferredText.includes("波珠"));
      await click(button("检查本批", panel));
      await panel.getByText(/第 2 条 · 库存 · 低于最小值/).waitFor();
      await click(button("定位修正", panel));
      const qty = panel.getByLabel("修正库存");
      assert(await qty.evaluate((el) => document.activeElement === el));
      await fill(qty, "2");
      await click(panel.getByText("按列替换或填空"));
      await panel.getByLabel("目标源列").selectOption("2");
      await fill(panel.getByLabel("精确查找"), "旧");
      await fill(panel.getByLabel("替换为"), "已复核");
      await panel.getByText(/原数据行 2、3/).waitFor();
      await click(button("应用到匹配行", panel));
      await panel.getByText(/暂缓 1 条 · 已改 3 格/).waitFor();
      await click(button("还原原稿", panel));
      await panel.getByText(/暂缓 0 条 · 已改 0 格/).waitFor();
      await click(button("撤销上一步", panel));
      await panel.getByText(/暂缓 1 条 · 已改 3 格/).waitFor();
      await click(panel.getByText(/核对修改明细/));
      assert(await panel.locator(".repair").evaluate((box) => box.scrollWidth <= box.clientWidth + 2));
      if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `repair-${width}.png`) });
      await click(button("检查本批", panel));
      await panel.getByText(/预检通过 2 条/).waitFor();
      await click(button("恢复本条", panel).or(button("暂缓本条", panel)));
      assert.equal(await button("确认新增 2 条", panel).count(), 0);
      await click(button("撤销上一步", panel));
      await click(button("收起修正", panel));
      console.log("PASS 企业规则增减试算与导出、暂缓分流、精确修正、批量替换、行号还原、还原撤销和旧票失效");
      const preview = page.waitForRequest((request) => request.url().endsWith("/api/intake") && request.postDataJSON()?.action === "preview");
      await click(button("检查本批", panel));
      assert(!(await preview).postData().includes("不可上传"));
      assert.deepEqual((await preview).postDataJSON().cells, [["销钉,铜", "2", "已复核", "2026-12-26"], ["波珠", "4", "已复核", "2026-12-25"]]);
      await panel.getByText(/预检通过 2 条/).waitFor();
      assert(await panel.locator(".intake").evaluate((box) => box.scrollWidth <= box.clientWidth + 2));
      if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `intake-${width}.png`) });
      await click(button("确认新增 2 条", panel));
      await click(page.locator(".el-message-box").getByRole("button", { name: "返回" }));
      await click(button("确认新增 2 条", panel));
      await approve();
      await panel.getByText("已入账 · 2 条").waitFor();
      await press("Escape");
      await panel.waitFor({ state: "hidden" });
      await page.locator(".common-table__data").getByText("销钉,铜", { exact: true }).first().waitFor();
      await page.getByText(/共\s*5\s*条/).first().waitFor();
      console.log("PASS 管理员规则、已有行检查、TSV/CSV、映射、组织隔离、忽略列不上传、预览、取消、确认和真实刷新");
    }

    const boards = process.env.ADMIN_TEST_BOARDS === "1";
    if (boards) {
      const adminForm = page.locator(".common-table__filters");
      const status = adminForm.locator(".el-form-item").filter({ hasText: "状态" });
      await fill(status.locator("input.el-input__inner"), "待复核");
      await click(status.getByText("精确匹配", { exact: true }));
      await click(button("查询", adminForm));
      await page.getByText(/共\s*2\s*条/).first().waitFor();
      await click(button("岗位与指标"));
      await click(button("发布当前视图", dialog()));
      await fill(dialog().getByLabel("方案名称"), "岗位待核");
      const option = dialog().getByLabel("接收岗位").locator("option").filter({ hasText: "库存只读" });
      await dialog().getByLabel("接收岗位").selectOption(await option.getAttribute("value"));
      await click(button("确认发布", dialog()));
      await click(page.locator(".el-message-box").getByRole("button", { name: "继续执行" }));
      await button("撤回发布", dialog()).waitFor();
      const proceed = () => click(page.locator(".el-message-box").getByRole("button", { name: "继续执行" }));
      await click(dialog().getByText("对照当前页面"));
      await dialog().getByText("布局与条件相同").waitFor();
      await click(button("以当前视图替换", dialog()));
      assert(await dialog().getByLabel("接收岗位").isDisabled());
      await fill(dialog().getByLabel("方案名称"), "短期轮值");
      await fill(dialog().getByLabel("有效天数"), "3");
      await click(button("确认替换", dialog()));
      await proceed();
      await dialog().getByText("短期轮值", { exact: true }).waitFor();
      const statusFilter = dialog().getByLabel("发布状态");
      await statusFilter.selectOption("soon");
      await fill(dialog().getByLabel("发布名称片段"), "轮值");
      await click(button("查找发布", dialog()));
      await dialog().getByText(/当前结果 · 七天内到期 · 轮值/).waitFor();
      await dialog().getByLabel("选择发布短期轮值").check();
      await click(button("撤回所选 1 项", dialog()));
      await proceed();
      await dialog().getByText("本页暂无可用项目").waitFor();
      await statusFilter.selectOption("withdrawn");
      await fill(dialog().getByLabel("发布名称片段"), "");
      await click(button("查找发布", dialog()));
      await dialog().getByText(/当前结果 · 已撤回/).waitFor();
      assert.equal(await dialog().locator("article").count(), 2);
      assert.equal(await button("应用岗位视图", dialog()).count(), 0);
      const catalog = page.waitForEvent("download");
      await click(button("导出当页目录", dialog()));
      const info = await fs.readFile(await (await catalog).path(), "utf8");
      assert(info.includes("短期轮值") && info.includes("岗位待核") && !info.includes("待复核"));
      assert(await dialog().locator(".board").evaluate((box) => box.scrollWidth <= box.clientWidth + 2));
      if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `catalog-${width}.png`) });
      await statusFilter.selectOption("active");
      await click(button("查找发布", dialog()));
      await click(button("发布当前视图", dialog()));
      await fill(dialog().getByLabel("方案名称"), "岗位待核");
      await dialog().getByLabel("接收岗位").selectOption(await option.getAttribute("value"));
      await click(button("确认发布", dialog()));
      await proceed();
      await button("撤回发布", dialog()).waitFor();
      console.log("PASS 真实发布对照、固定岗位更替、到期检索、选择撤回、历史目录与排除原条件的导出");
      await press("Escape");
      await dialog().waitFor({ state: "hidden" });
    }
    const records = process.env.ADMIN_TEST_RECORDS === "1";
    if (records) {
      await click(button("记录夹与讨论"));
      await click(button("逐行讨论", dialog()));
      await click(button("启用本表讨论", dialog()));
      await click(button("确定操作"));
      await button("停用本表讨论", dialog()).waitFor();
      await press("Escape");
      await dialog().waitFor({ state: "hidden" });
    }
    const reviewing = process.env.ADMIN_TEST_FLOW === "1";
    const approver = page;
    /** @returns {Promise<void>} 仅确认明确呈现的复核动作。 */
    const confirmReview = async () => click(page.locator(".el-message-box").getByRole("button", { name: "确认操作" }));
    if (reviewing) {
      await click(button("业务复核"));
      await click(button("设置", dialog()));
      await click(dialog().getByLabel("开放本表送审"));
      await click(button("保存复核设置", dialog()));
      await confirmReview();
      await dialog().getByText(/当前配置版本 1/).waitFor();
      await press("Escape");
      await dialog().waitFor({ state: "hidden" });
    } else if (!records) await page.close();
    await login("ledger-reader", password);
    await navigate(target);
    const table = page.locator(".common-table__data");
    await table.getByText("支架", { exact: true }).first().waitFor();
    for (const label of ["新建", "修改", "删除"]) assert.equal(await button(label).count(), 0);
    if (process.env.ADMIN_TEST_CALENDAR_REPORT === "1") {
      await require("./calendar-browser").material({ page, width, click, fill, button, dialog, press });
      measure("日期对账与交接");
    }
    if (process.env.ADMIN_TEST_REPORTS === "1") {
      await require("./report-browser").material({ page, width, click, fill, button, dialog, press });
      measure("按状态补货试算");
    }
    if (process.env.ADMIN_TEST_PRESETS === "1") {
      await require("./preset-browser").check({ page, width, button, dialog, click, fill, press });
      measure("个人交付方案");
    }
    if (process.env.ADMIN_TEST_OUTPUT === "1") {
      await require("./output-browser").handover({ page, width, button, dialog, click, fill });
      measure("只读交接");
    }
    if (records) {
      /** @param {string} name 本页物料名称。 @returns {Promise<void>} 在正式界面通过当前可见值选择。 */
      const pickRow = async (name) => {
        const list = dialog().getByLabel("选择本页行");
        const option = list.locator("option").filter({ hasText: name });
        await option.waitFor({ state: "attached" });
        await list.selectOption(await option.getAttribute("value"));
      };
      await click(button("记录夹与讨论"));
      for (const [index, name] of ["垫片","螺母"].entries()) {
        await pickRow(name);
        await fill(dialog().getByLabel("保存分组名"), "日常核对");
        await click(button("收入记录夹", dialog()));
        await dialog().getByText(`显示 ${index+1} / ${index+1} 项`).waitFor();
      }
      const checklist = dialog().getByLabel(/加入对照/);
      await click(checklist.nth(0));
      await click(checklist.nth(1));
      await click(dialog().getByLabel("只看差异"));
      await dialog().getByText("库存 · 有差异").waitFor();
      assert.equal(await dialog().getByText(/状态 · 相同/).count(), 0);
      assert(await dialog().locator(".folder").evaluate((box) => box.scrollWidth <= box.clientWidth + 2));
      if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `folder-${width}.png`) });
      await click(button("移动分组", dialog()).first());
      await fill(page.locator(".el-message-box:visible input"), "重点");
      await click(button("确认移动"));
      await dialog().getByText("重点 · 已核对").waitFor();
      await click(button("编辑个人跟进", dialog()).first());
      await fill(dialog().getByLabel("个人备注"), "盘点包装[0]");
      await fill(dialog().getByLabel("跟进日"), "2000-01-01");
      await click(button("保存跟进", dialog()));
      await dialog().getByText("个人备注 · 盘点包装[0]").waitFor();
      const search = dialog().getByLabel("检索记录夹");
      const status = dialog().getByLabel("按跟进进度筛选");
      await fill(search, "[0]");
      await dialog().getByText("显示 1 / 2 项").waitFor();
      await status.selectOption("已逾期");
      await dialog().getByText("已逾期 · 2000-01-01").waitFor();
      await click(button("完成跟进", dialog()));
      await dialog().getByText("显示 0 / 2 项").waitFor();
      await status.selectOption("已完成");
      await click(button("重开跟进", dialog()));
      await dialog().getByText("显示 0 / 2 项").waitFor();
      await status.selectOption("待跟进");
      await dialog().getByText("已逾期 · 2000-01-01").waitFor();
      assert(await dialog().locator(".folder").evaluate((box) => box.scrollWidth <= box.clientWidth + 2));
      if (process.env.ADMIN_TEST_SCREENSHOTS) {
        await dialog().locator(".folder article").last().scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `followup-${width}.png`) });
      }
      await click(button("逐行讨论", dialog()));
      await pickRow("垫片");
      assert.equal(await button("停用本表讨论",dialog()).count(), 0);
      await fill(dialog().getByLabel("记录留言"), "请核查库位");
      await click(button("发布留言", dialog()));
      await dialog().getByText("请核查库位").waitFor();
      const member = page;
      page = approver;
      await click(button("记录夹与讨论"));
      await dialog().getByText("显示 0 / 0 项").waitFor();
      assert.equal(await dialog().getByText(/盘点包装/).count(), 0);
      await click(dialog().getByText("批量收入本页记录"));
      for (const name of ["垫片", "螺母"]) await click(dialog().locator(".folder__candidates label").filter({ hasText: name }));
      await click(button("预览收入 2 行", dialog()));
      const prompt = page.locator(".folder-confirm:visible");
      const preview = await prompt.innerText();
      assert(preview.includes("垫片") && preview.includes("螺母") && !preview.includes("支架"));
      await click(button("取消", prompt));
      await dialog().getByText("显示 0 / 0 项").waitFor();
      await click(button("预览收入 2 行", dialog()));
      await click(button("确定操作", prompt));
      await dialog().getByText("显示 2 / 2 项").waitFor();
      assert.equal(await dialog().locator(".folder__candidates input:disabled").count(), 2);
      await click(button("本段合并到分组", dialog()));
      await fill(page.locator(".el-message-box:visible input"), "常用件");
      await click(button("确认移动"));
      await click(button("确定操作", prompt));
      await dialog().getByText("常用件 · 已核对").nth(1).waitFor();
      console.log("PASS 私人备注、字面搜索、日期队列、完成重开、批量预览取消与确认、已收入排除和合组");
      await click(button("逐行讨论", dialog()));
      const events = [];
      /** @param {object} resource 浏览器网络请求。 @returns {void} 只记工作区动作名，不输出请求正文。 */
      const actions = (resource) => {
        if (resource.url().endsWith("/api/records") && resource.method() === "POST") events.push(resource.postDataJSON().action);
      };
      await button("汇总本页讨论", dialog()).waitFor();
      page.on("request", actions);
      await click(button("汇总本页讨论", dialog()));
      await dialog().getByText("匹配 1 条讨论").waitFor();
      await dialog().getByLabel("讨论范围").selectOption("joined");
      await dialog().getByText("匹配 0 条讨论").waitFor();
      await dialog().getByLabel("讨论范围").selectOption("open");
      await click(button("进入讨论", dialog()));
      await dialog().getByText("请核查库位", { exact: true }).waitFor();
      await click(button("回复这条", dialog()));
      assert(await dialog().getByLabel("记录留言").evaluate((el) => el === document.activeElement));
      await fill(dialog().getByLabel("记录留言"), "库位已核实");
      assert(await dialog().getByLabel("选择本页行").isDisabled());
      assert(await button("刷新内容", dialog()).isDisabled());
      await click(button("发送回复", dialog()));
      await dialog().getByText("库位已核实", { exact: true }).waitFor();
      page.off("request", actions);
      assert.deepEqual(events, ["digest", "discussion", "post", "discussion"]);
      console.log("PASS 讨论摘要一次请求，进入和回复共三次，无重复策略请求，焦点进入回复框");
      for (let i = 0; i < 7; i++) {
        await fill(dialog().getByLabel("记录留言"), "复查序号 " + i);
        await click(button("发布留言", dialog()));
        await dialog().getByText("复查序号 " + i, { exact: true }).waitFor();
      }
      assert.equal(await dialog().locator(".folder article").count(), 8);
      await click(button("较早留言", dialog()));
      await dialog().getByText("请核查库位", { exact: true }).waitFor();
      await fill(dialog().getByLabel("查找留言"), "核实");
      await dialog().getByText("匹配 1 条留言").waitFor();
      await dialog().getByText("库位已核实", { exact: true }).waitFor();
      await fill(dialog().getByLabel("查找留言"), "");
      await click(button("标为已读", dialog()));
      await button("标为未读", dialog()).waitFor();
      await click(button("结清讨论", dialog()));
      await button("重新打开讨论", dialog()).waitFor();
      await press("Escape");
      await dialog().waitFor({ state: "hidden" });
      page = member;
      await click(button("刷新内容", dialog()));
      await dialog().getByText("库位已核实", { exact: true }).waitFor();
      await dialog().getByText(/已结清 ·/).waitFor();
      assert.equal(await button("发布留言", dialog()).count(), 0);
      await dialog().getByLabel("留言类型").selectOption("reply");
      await dialog().getByText("匹配 1 条留言").waitFor();
      await dialog().getByText("回复我 · 请核查库位").waitFor();
      await click(button("标为已读", dialog()));
      await button("标为未读", dialog()).waitFor();
      await click(button("汇总本页讨论", dialog()));
      await dialog().getByLabel("讨论范围").selectOption("unread");
      await dialog().getByText("匹配 0 条讨论").waitFor();
      await dialog().getByLabel("讨论范围").selectOption("replies");
      await dialog().getByText("匹配 1 条讨论").waitFor();
      assert(await dialog().locator(".folder").evaluate((box) => box.scrollWidth <= box.clientWidth + 2));
      await dialog().locator(".digest article").scrollIntoViewIfNeeded();
      if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, "discussion-" + width + ".png") });
      await click(button("进入讨论", dialog()));
      await click(button("标为未读", dialog()));
      await button("标为已读", dialog()).waitFor();
      await dialog().getByLabel("留言类型").selectOption("mine");
      assert.equal(await button("撤回留言", dialog()).count(), 1);
      await click(button("撤回留言", dialog()));
      await click(button("确定操作"));
      await dialog().getByText("回复 · 原留言已撤回").waitFor();
      assert.equal(await dialog().getByText(/请核查库位/).count(), 0);
      await click(button("较早留言", dialog()));
      await dialog().getByText(/已撤回 ·/).waitFor();
      await click(button("汇总本页讨论", dialog()));
      await dialog().getByLabel("讨论范围").selectOption("replies");
      await dialog().getByText("匹配 0 条讨论").waitFor();
      console.log("PASS 同一行 9 条只渲染 8 条，早期留言可查，跨账号定向回复与已读、未读，撤回后引用和提示均不残留");
      await press("Escape");
      await dialog().waitFor({ state: "hidden" });
      console.log("PASS 记录夹私有分组、对照差异、逐行双账号回复与结清、撤回");
    }
    if (reviewing) {
      await click(button("业务复核"));
      await click(button("发起复核", dialog()));
      assert.equal(await button("设置", dialog()).count(), 0);
      assert.equal(await button("复核事件", dialog()).count(), 0);
      const selector = dialog().getByLabel("当前页记录");
      await selector.selectOption({ index: 1 });
      await dialog().getByText(/当前记录/).waitFor();
      const reviewRow = await selector.inputValue();
      await fill(dialog().getByLabel("复核说明"), "=复核登记数量");
      await click(button("提交复核", dialog()));
      await confirmReview();
      await dialog().locator("article").getByText("待处理").waitFor();
      await dialog().getByLabel("按原记录查询").selectOption(reviewRow);
      await click(button("查询清单", dialog()));
      await dialog().getByText("匹配 1 项").waitFor();
      const operator = page;
      page = approver;
      await click(button("业务复核"));
      await dialog().locator("article").getByText("=复核登记数量").waitFor();
      await dialog().getByLabel("按送审人筛选").selectOption("mine");
      await click(button("查询清单", dialog()));
      await dialog().getByText("匹配 0 项").waitFor();
      await dialog().getByLabel("按送审人筛选").selectOption("others");
      await dialog().getByLabel("办理期限").selectOption("soon");
      await click(button("查询清单", dialog()));
      await dialog().getByText("匹配 1 项").waitFor();
      await dialog().getByLabel("仅送审后有变化的待办").check();
      await dialog().getByText(/当前条件下暂无记录/).waitFor();
      await dialog().getByLabel("仅送审后有变化的待办").uncheck();
      const reportFile = page.waitForEvent("download");
      await click(button("下载复核清单", dialog()));
      const tasks = await fs.readFile(await (await reportFile).path(), "utf8");
      assert(tasks.includes("待处理") && !tasks.includes("登记数量") && !tasks.includes(reviewRow));
      await click(button("查看申请", dialog()));
      await dialog().getByText(/当前记录/).waitFor();
      await fill(dialog().getByLabel("复核说明"), "已核实登记信息");
      assert(await dialog().locator(".review").evaluate((box) => box.scrollWidth <= box.clientWidth + 2));
      if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `review-${width}.png`) });
      await click(button("同意复核", dialog()));
      await confirmReview();
      await dialog().getByText(/当前条件下暂无记录/).waitFor();
      await dialog().getByLabel("筛选状态").selectOption("approved");
      await click(button("查询清单", dialog()));
      await click(dialog().getByText("按主题核对办理时效"));
      await dialog().getByText(/数值核对 · 办结 1 项 · 超时 0 项/).waitFor();
      if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `timing-${width}.png`) });
      await click(button("复核事件", dialog()));
      await dialog().getByText("匹配 3 项").waitFor();
      const pending = page.waitForEvent("download");
      await click(button("下载事件记录", dialog()));
      const csv = await fs.readFile(await (await pending).path(), "utf8");
      assert(csv.includes("已核实登记信息") && csv.includes("'=复核登记数量"));
      await press("Escape");
      await dialog().waitFor({ state: "hidden" });
      if (!records) await page.close();
      page = operator;
      await click(button("收件箱", dialog()));
      await dialog().locator("article").getByText("已核实登记信息").waitFor();
      await dialog().getByLabel("勾选本页通知").check();
      await button("批量更新 1 条", dialog()).waitFor();
      await dialog().getByLabel("消息批量状态").selectOption("new");
      assert(await button("批量更新 0 条", dialog()).isDisabled());
      await dialog().getByLabel("消息批量状态").selectOption("read");
      await click(button("批量更新 1 条", dialog()));
      await confirmReview();
      console.log("PASS 复核原行、排除自审、近期办理、原记录变更筛选、清单下载、主题耗时和本人消息批量更新");
      await dialog().getByText(/当前条件下暂无记录/).waitFor();
      await dialog().getByLabel("筛选状态").selectOption("read");
      await click(button("查询清单", dialog()));
      await click(button("归档消息", dialog()));
      await dialog().getByText(/当前条件下暂无记录/).waitFor();
      await dialog().getByLabel("筛选状态").selectOption("archived");
      await click(button("查询清单", dialog()));
      await click(button("恢复到已读", dialog()));
      await dialog().getByText(/当前条件下暂无记录/).waitFor();
      await press("Escape");
      await dialog().waitFor({ state: "hidden" });
      console.log("PASS 真实双账号送审、管理员处理、事件导出公式防护、个人通知已读及归档恢复");
    }
    if (process.env.ADMIN_TEST_ANALYSIS === "1") {
      await click(button("数据核对"));
      const panel = page.getByRole("dialog", { name: "数据核对" });
      await panel.getByText(/本次查询共 3 条 · 4 列/).waitFor();
      await click(button("日期趋势", panel));
      await panel.locator("tbody").getByText("2026-12-26", { exact: true }).waitFor();
      await panel.getByLabel("统计周期").selectOption({ label: "按月" });
      await panel.locator("tbody").getByText("2026-12", { exact: true }).waitFor();
      await click(button("分组汇总", panel));
      await panel.getByLabel("分组字段").selectOption({ label: "状态" });
      const openRows = panel.locator("tbody tr").filter({ hasText: "待复核" });
      await openRows.getByText("3", { exact: true }).waitFor();
      await click(button("查看 2 行", openRows));
      const details = page.getByRole("dialog", { name: "来源明细" });
      await details.getByText("垫片", { exact: true }).waitFor();
      assert.equal(await details.getByText("支架", { exact: true }).count(), 0);
      await press("Escape");
      await details.waitFor({ state: "hidden" });
      if (process.env.ADMIN_TEST_DETAILS === "1") {
        await click(button("查看 2 行", openRows));
        await require("./drill-browser")({ page, details, width });
        await press("Escape");
        await details.waitFor({ state: "hidden" });
        await click(button("查看 2 行", openRows));
        await details.getByText("本组匹配 2 / 2 行", {exact:true}).waitFor();
        assert.equal(await details.getByLabel("检索本组明细").inputValue(), "");
        assert.equal(await details.getByLabel("明细排序").inputValue(), "-1");
        await press("Escape");
        await details.waitFor({ state: "hidden" });
        console.log("PASS 来源仅限本组，按库存排序保留行号，零值小计与无匹配可区分，未再取数且重开清理",width);
      }
      await click(button("交叉表", panel));
      await panel.getByLabel("分组字段").selectOption({ label: "名称" });
      await panel.getByLabel("列维度").selectOption({ label: "状态" });
      await panel.locator("thead").getByText("已复核", { exact: true }).waitFor();
      assert.equal(await panel.locator("tbody tr").count(), 3);
      await click(button("记录对比", panel));
      for (const label of ["垫片", "螺母"]) {
        await fill(panel.getByPlaceholder("搜索行号或内容"), label);
        await click(panel.locator(".check__pick .el-checkbox").filter({ hasText: label }));
      }
      await panel.locator("tbody").getByText("库存", { exact: true }).waitFor();
      assert.equal(await panel.locator("tbody").getByText("状态", { exact: true }).count(), 0);
      await click(panel.getByText("仅看差异", { exact: true }));
      await panel.locator("tbody").getByText("状态", { exact: true }).waitFor();
      await click(button("专项诊断", panel));
      const method = panel.getByLabel("专项检查方式");
      await panel.getByLabel("依据列").selectOption({ label: "状态" });
      await panel.getByLabel("对应列").selectOption({ label: "名称" });
      await panel.locator("tbody").getByText("待复核", { exact: true }).waitFor();
      assert.equal(await panel.locator("tbody tr").count(), 1);
      await method.selectOption("age");
      await panel.locator("thead").getByText(/更新日期 距 .* UTC/).waitFor();
      assert.equal(await panel.locator("tbody tr").count(), 1);
      await method.selectOption("spread");
      await panel.locator("thead").getByText("P90", { exact: true }).waitFor();
      await panel.locator("tbody").getByText("10.2", { exact: true }).waitFor();
      await method.selectOption("share");
      await panel.getByLabel("依据列").selectOption({ label: "状态" });
      const contributors = panel.locator("tbody tr");
      await contributors.first().getByText("已复核", { exact: true }).waitFor();
      assert.deepEqual((await contributors.first().locator("td").allTextContents()).slice(0,4), ["已复核", "12", "80.00%", "80.00%"]);
      assert(await panel.locator(".check").evaluate((node) => node.scrollWidth <= node.clientWidth + 2));
      if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `quality-${width}.png`) });
      await fill(panel.getByLabel("筛选核对结果"), "已复核");
      await panel.getByText(/匹配 1 \/ 2 项/).waitFor();
      const report = page.waitForEvent("download");
      await click(button("导出核对结果", panel));
      const reportText = await fs.readFile(await (await report).path(), "utf8");
      assert(reportText.includes("已复核") && reportText.includes("贡献集中度") && !reportText.includes("待复核") && !reportText.includes("支架"));
      await click(button("选择核对列", panel));
      await click(button("清空核对列", panel));
      await click(panel.locator(".check__select label").filter({ hasText: "库存" }));
      const read = page.waitForResponse((response) => response.url().endsWith("/api/data/analysis/snapshot"));
      await click(button("读取所选 1 列", panel));
      await panel.getByText(/本次查询共 3 条 · 1 列/).waitFor();
      assert.deepEqual((await read).request().postDataJSON().columns, ["stock"]);
      assert.equal(await panel.locator("tbody").getByText("已复核", { exact: true }).count(), 0);
      console.log("PASS 同一状态对应不同名称、UTC 日龄、库存分位与集中度、局部筛选下载、重新授权只读库存列");
      await press("Escape");
      await panel.waitFor({ state: "hidden" });
      measure("全表核对与比较");
    }
    if (process.env.ADMIN_TEST_INTAKE === "1") {
      await click(button("导入与质量"));
      const panel = page.getByRole("dialog", { name: "导入与质量" });
      await button("质量检查", panel).waitFor();
      assert.equal(await button("批量新增", panel).count(), 0);
      await click(button("企业规则", panel));
      assert.equal(await button("保存企业规则", panel).count(), 0);
      assert.equal(await button("版本与移交", panel).count(), 0);
      await press("Escape");
      await panel.waitFor({ state: "hidden" });
    }
    if (boards) {
      await click(button("岗位与指标"));
      await dialog().getByText("岗位待核").waitFor();
      assert.equal(await button("发布当前视图", dialog()).count(), 0);
      assert.equal(await dialog().getByLabel("发布状态").locator("option").count(), 2);
      assert.equal(await button("导出当页目录", dialog()).count(), 0);
      await click(dialog().getByText("对照当前页面"));
      await dialog().getByText(/条件 状态/).waitFor();
      await click(button("应用岗位视图", dialog()));
      await page.getByText(/共\s*2\s*条/).first().waitFor();
      assert.equal(await table.getByText("支架", { exact: true }).count(), 0);
      await click(button("岗位与指标"));
      await click(button("我的指标", dialog()));
      await click(button("新建指标", dialog()));
      await fill(dialog().getByLabel("方案名称"), "待复核库存总量");
      await dialog().getByLabel("统计方式").selectOption("sum");
      await dialog().getByLabel("指标字段").selectOption("stock");
      await fill(dialog().getByLabel("指标上限"), "2");
      await click(button("保存指标", dialog()));
      await dialog().getByText("待复核库存总量").waitFor();
      await click(button("检查全部指标", dialog()));
      await dialog().getByText("3 · 高于上限", { exact: true }).waitFor();
      assert(await dialog().locator(".board").evaluate((box) => box.scrollWidth <= box.clientWidth + 1));
      const pending = page.waitForEvent("download");
      await click(button("导出本次指标", dialog()));
      const csv = await fs.readFile(await (await pending).path(), "utf8");
      assert(csv.includes("高于上限") && !csv.includes("垫片") && csv.includes('"3","2"'));
      if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `board-${width}.png`) });
      await click(button("查看指标明细", dialog()));
      await dialog().waitFor({ state: "hidden" });
      await page.getByText(/共\s*2\s*条/).first().waitFor();
      await click(button("恢复原表"));
      await page.getByText(process.env.ADMIN_TEST_INTAKE === "1" ? /共\s*5\s*条/ : /共\s*3\s*条/).first().waitFor();
      if (width === 390 && !await page.locator(".common-table__filters").isVisible()) await click(button("展开筛选 · 0 项"));
      await click(button("岗位与指标"));
      await click(button("我的指标", dialog()));
      await click(button("编辑指标", dialog()));
      await fill(dialog().getByLabel("指标上限"), "3");
      await click(button("试算草稿", dialog()));
      await dialog().getByText(/试算 3 · 范围内/).waitFor();
      await fill(dialog().getByLabel("指标上限"), "1");
      await dialog().getByText(/试算 3 · 范围内/).waitFor({ state: "hidden" });
      await click(button("更新指标", dialog()));
      await click(button("继续执行"));
      await dialog().getByText(/上限 1$/).waitFor();
      await click(button("单项检查", dialog()));
      await dialog().getByText("本次只检查一项").waitFor();
      await dialog().getByText(/超出上限 2/).waitFor();
      await click(button("返回指标清单", dialog()));
      await click(button("派生指标", dialog()));
      await click(button("改用本页条件与布局", dialog()));
      await fill(dialog().getByLabel("方案名称"), "全量库存");
      await fill(dialog().getByLabel("指标上限"), "");
      await click(button("保存指标", dialog()));
      await dialog().getByText("全量库存").waitFor();
      await click(button("移至首位", dialog()));
      await dialog().getByText("已移至首位").waitFor();
      await click(button("检查全部指标", dialog()));
      const all = process.env.ADMIN_TEST_INTAKE === "1" ? 21 : 15;
      await dialog().getByText(all + " · 范围内", { exact: true }).waitFor();
      assert.equal(await dialog().locator("article strong").first().innerText(), "全量库存");
      await dialog().getByLabel("基准指标").selectOption({ label: "待复核库存总量" });
      await dialog().getByLabel("对照指标").selectOption({ label: "全量库存" });
      const diff = dialog().getByText(`差额 ${all - 3} · 相对变化 ${(all - 3) / 3 * 100}%`);
      await diff.waitFor();
      assert(await dialog().locator(".board").evaluate((box) => box.scrollWidth <= box.clientWidth + 1));
      if (process.env.ADMIN_TEST_SCREENSHOTS) {
        await diff.scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `metric-${width}.png`) });
      }
      await click(dialog().getByLabel(/只看需核查项/));
      await dialog().getByText("没有同时符合所选条件的核查项。").waitFor();
      await press("Escape");
      await dialog().waitFor({ state: "hidden" });
      const emptyForm = page.locator(".common-table__filters");
      await fill(emptyForm.locator(".el-form-item").filter({ hasText: "状态" }).locator("input.el-input__inner"), "未分配状态");
      await click(button("查询", emptyForm));
      await page.locator(".common-table__data .el-table__empty-block").waitFor();
      await click(button("岗位与指标"));
      await click(button("我的指标", dialog()));
      await click(button("派生指标", dialog()).first());
      await click(button("改用本页条件与布局", dialog()));
      await fill(dialog().getByLabel("方案名称"), "空样本核查");
      await click(button("保存指标", dialog()));
      await dialog().getByText("空样本核查").waitFor();
      await click(button("检查全部指标", dialog()));
      await click(dialog().getByLabel("只看需核查项（1）"));
      await dialog().getByText("需核查 · 没有匹配行").waitFor();
      assert.equal(await dialog().locator("article").count(), 1);
      const issuesFile = page.waitForEvent("download");
      await click(button("导出本次指标", dialog()));
      const issues = await fs.readFile(await (await issuesFile).path(), "utf8");
      assert(issues.includes("没有匹配行") && !issues.includes("全量库存") && !issues.includes("未分配状态"));
      await press("Escape");
      await dialog().waitFor({ state: "hidden" });
      console.log("PASS 筛出唯一空样本卡，导出排除正常项及原筛选值");
      console.log("PASS 原筛选试算、草稿变化清读数、编辑、单项检查、阈值差额、派生重绑定、排序、双指标变化与需核查项");
      console.log("PASS 真实管理员发布与只读岗位应用，阈值、样本、指标下载和按原查询钻取");
    }
    if (process.env.ADMIN_TEST_MONITOR === "1") await require("./monitoring-check").browserCheck({ page, width, dialog, click, button, fill, press });
    const form = page.locator(".common-table__filters");
    await fill(form.locator(".el-form-item").filter({ hasText: "状态" }).locator("input.el-input__inner"), "待复核");
    await click(form.locator(".el-form-item").filter({ hasText: "状态" }).getByText("精确匹配", { exact: true }));
    await click(button("查询", form));
    await page.getByText(/共\s*2\s*条/).first().waitFor();
    await click(page.getByRole("button", { name: /^个人视图（/ }));
    if (boards) {
      const search = dialog().getByPlaceholder("查找字段名或标识");
      const order = () => dialog().locator(".views__row .el-checkbox__label").allTextContents();
      const initial = await order();
      await fill(search, "t");
      const first = dialog().locator(".views__row:visible").first();
      const nameBefore = await first.locator(".el-checkbox__label").textContent();
      await click(first.getByRole("button", { name: /^下移/ }));
      assert.notEqual(await first.locator(".el-checkbox__label").textContent(), nameBefore);
      const moved = await order();
      assert.equal(moved.filter((v, i) => initial[i] !== v).length, 2);
      await click(first.getByRole("button", { name: /^下移/ }));
      assert.deepEqual(await order(), initial);
      await fill(search, "stock");
      await dialog().getByText("库存", { exact: true }).waitFor();
      assert.equal(await dialog().getByText("状态", { exact: true }).isVisible(), false);
      await click(button("隐藏匹配列", dialog()));
      assert.equal(await dialog().locator(".views__row:visible input").first().isChecked(), false);
      await click(button("显示匹配列", dialog()));
      await fill(search, "不存在字段");
      await dialog().getByText(/没有匹配的列/).waitFor();
      await fill(search, "");
    }
    await fill(dialog().getByPlaceholder("视图名称，如待处理订单"), "待复核物料");
    for (const key of ["所属组织", "更新日期"]) await click(dialog().getByText(key, { exact: true }));
    if (cards) {
      await dialog().getByLabel("阅读方式").selectOption("cards");
      await dialog().getByLabel("卡片分组").selectOption("status");
      await dialog().getByLabel("卡片首屏列数").selectOption("2");
    }
    await click(button("保存新视图", dialog()));
    await click(button("设为默认", dialog()));
    await button("取消默认", dialog()).waitFor();
    measure("只读筛选与保存");
    if (process.env.ADMIN_TEST_ORGANIZER === "1") await require("./view-organizer-check").browser({ page,width,dialog,click,button,fill });
    await page.close();
    const executablePath = process.env.ADMIN_UI_BROWSER_EXECUTABLE;
    second = await browser.browserType().launch({ headless: true, ...(executablePath
      ? { executablePath }
      : { channel: process.env.ADMIN_UI_BROWSER_CHANNEL || (process.platform === "win32" ? "msedge" : undefined) }) });
    await login("ledger-reader", password, second);
    await navigate(target);
    if (process.env.ADMIN_TEST_ORGANIZER === "1") {
      await page.getByRole("button", { name: "交接副本",exact: true }).waitFor();
      const shortcuts = page.getByRole("button",{ name: /^(交接副本|待复核物料 · 默认)$/ });
      assert.deepEqual(await shortcuts.allInnerTexts(),["交接副本","待复核物料 · 默认"]);
      console.log("PASS 固定副本优先显示，跨浏览器默认查询仍用原视图");
    }
    if (cards) await require("./card-browser").restored({ page, width, button, dialog, click });
    await page.getByText(/共\s*2\s*条/).first().waitFor();
    const data = page.locator(".common-table__data");
    await data.getByText("垫片", { exact: true }).first().waitFor();
    await data.getByText("螺母", { exact: true }).first().waitFor();
    assert.equal(await data.getByText("支架", { exact: true }).count(), 0);
    assert.equal(await data.getByText("更新日期", { exact: true }).count(), 0);
    assert.equal(await data.getByText("操作", { exact: true }).count(), 0);
    if (width === 390) {
      await click(button("展开筛选 · 1 项"));
      await page.locator(".common-table__filters").waitFor();
      await click(button("收起筛选 · 1 项"));
    }
    if (records) {
      await click(button("记录夹与讨论"));
      await dialog().getByText("显示 2 / 2 项").waitFor();
      await dialog().getByText("个人备注 · 盘点包装[0]").waitFor();
      await dialog().getByText("已逾期 · 2000-01-01").waitFor();
      console.log("PASS 第二浏览器恢复同一行私人跟进和备注");
      await dialog().getByLabel("按分组筛选").selectOption("日常核对");
      await dialog().getByText("显示 1 / 2 项").waitFor();
      assert.equal(await dialog().getByText(/更新日期 ·/).count(), 0);
      await click(button("移出记录夹", dialog()));
      await click(button("确定操作"));
      await dialog().getByText("显示 1 / 1 项").waitFor();
      await press("Escape");
      await dialog().waitFor({ state: "hidden" });
      console.log("PASS 第二浏览器按原记录分组恢复、隐藏列不显示、移除个人引用不改业务行");
    }
    const view = await page.request.get(origin + "/api/account/views/MaterialLedger");
    assert.equal(view.status(), 200);
    const privateViews = (await view.json()).data;
    if (process.env.ADMIN_TEST_ORGANIZER === "1") {
      assert.deepEqual(privateViews.items.map(item => item.name),["待复核物料","交接副本"]);
      assert.equal(privateViews.defaultId,privateViews.items[0].id);
      assert(privateViews.items[1].pinned && privateViews.items[1].category === "周报");
      assert.deepEqual(privateViews.items[1].view,privateViews.items[0].view);
      assert.deepEqual(privateViews.items[1].cards,privateViews.items[0].cards);
      assert(!privateViews.items[1].previous);
    } else assert.equal(privateViews.items.length,1);
    const csrf = await page.evaluate(() => sessionStorage.getItem("shumian_admin_csrf"));
    assert(csrf);
    if (process.env.ADMIN_TEST_STARTER === "1") {
      const check = await page.request.post(origin + "/api/schema/preflight", {
        headers: { Origin: origin, "X-CSRF-Token": csrf }, data: { className: "MaterialLedger" },
      });
      assert.equal(check.status(), 403);
    }
    const denied = await page.request.post(origin + "/api/data/MaterialLedger", {
      headers: { Origin: origin, "X-CSRF-Token": csrf }, data: { attributes: { name: "拒绝写入" } },
    });
    assert.equal(denied.status(), 403);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 2));
    if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `ledger-${width}.png`) });
    if (process.env.ADMIN_TEST_ANALYSIS === "1") {
      const response = page.waitForResponse((res) => res.url().endsWith("/api/data/analysis/snapshot"));
      await click(button("数据核对"));
      const panel = page.getByRole("dialog", { name: "数据核对" });
      const fetched = await response;
      assert.equal(fetched.status(), 200);
      assert.deepEqual((await fetched.json()).data.columns.map((column) => column.key).sort(), ["name", "status", "stock"]);
      await panel.getByText(/本次查询共 2 条 · 3 列/).waitFor();
      await panel.locator("tbody").getByText("库存", { exact: true }).waitFor();
      assert.deepEqual(await panel.locator("tbody td").allTextContents(), ["库存", "2", "3", "1.5", "1.5", "0", "3", "查看 2 行"]);
      await click(button("缺失检查", panel));
      assert.equal(await panel.locator("tbody").getByText("0.0%", { exact: true }).count(), 3);
      await click(button("组合判重", panel));
      await click(panel.getByText("状态", { exact: true }));
      await panel.locator("tbody").getByText("待复核", { exact: true }).waitFor();
      await click(panel.locator(".el-checkbox").filter({ hasText: "名称" }));
      await panel.getByText(/没有符合本项/).waitFor();
      await click(button("阈值检查", panel));
      await fill(panel.getByPlaceholder("下限"), "1");
      await panel.getByText("低于下限", { exact: true }).waitFor();
      assert.equal(await panel.locator("tbody tr").count(), 1);
      assert(await panel.locator(".check").evaluate((node) => node.scrollWidth <= node.clientWidth + 2));
      if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `analysis-${width}.png`) });
      const download = page.waitForEvent("download");
      await click(button("导出核对结果", panel));
      const csv = await fs.readFile(await (await download).path(), "utf8");
      assert(csv.includes("库存") && csv.includes("低于下限") && !csv.includes("更新日期") && !csv.includes("支架"));
      let transmitted = false;
      /** @param {object} request 浏览器请求。 @returns {void} 只检查合成标记是否外发，绝不输出请求数据。 */
      const observe = (request) => { if (request.postData()?.includes("外部件") || decodeURI(request.url()).includes("外部件")) transmitted = true; };
      page.on("request", observe);
      await click(button("清单对账", panel));
      await panel.getByLabel("标识字段").selectOption({ label: "名称" });
      await fill(panel.getByLabel("实测清单"), "垫片\t1\n螺母\t3\n外部件\t12");
      await panel.getByText("仅实测表", { exact: true }).waitFor();
      if (process.env.ADMIN_TEST_REVISION === "1") {
        await click(button("核验时效", panel));
        await panel.getByText(/权限与来源版本已核验/).waitFor();
        assert((await panel.getByLabel("实测清单").inputValue()).includes("外部件"));
        assert.equal(transmitted, false);
        assert(await panel.locator(".check").evaluate(el => el.scrollWidth <= el.clientWidth + 2));
        if (process.env.ADMIN_TEST_SCREENSHOTS) await panel.screenshot({ path:path.join(process.env.ADMIN_TEST_SCREENSHOTS,"checked-" + width + ".png") });
        console.log("PASS 只读视图手动核验未上传外部对账清单且保留输入",width);
      }
      await panel.getByText("超出容差", { exact: true }).waitFor();
      assert.equal(await panel.locator("tbody tr").count(), 2);
      await fill(panel.getByLabel("允许差额"), "1");
      await panel.getByText("超出容差", { exact: true }).waitFor({ state: "hidden" });
      await fill(panel.getByLabel("实测清单"), "垫片\t1\n垫片\t2");
      await panel.getByText(/重复标识/).waitFor();
      await panel.getByText("仅台账", { exact: true }).waitFor();
      if (process.env.ADMIN_TEST_COUNTS === "1") {
        await require("./counts-browser")({ page, panel, button, click, fill, width });
        assert.equal(transmitted,false);
      }
      await click(button("清空实测清单", panel));
      assert.equal(await panel.getByLabel("实测清单").inputValue(), "");
      if (process.env.ADMIN_TEST_COVERAGE === "1") {
        await require("./coverage-browser")({ page, panel, button, click, fill, width });
      }
      page.off("request", observe);
      assert.equal(transmitted, false);
      await click(button("重新读取", panel));
      await panel.locator("tbody").getByText("库存", { exact: true }).waitFor();
      await press("Escape");
      await panel.waitFor({ state: "hidden" });
      measure("私有视图范围内的核对与导出");
    }
    await click(button("导出"));
    await dialog().getByText(/已加载 2 条/).waitFor();
    await click(dialog().locator(".el-table__header-wrapper .el-checkbox").first());
    const pending = page.waitForEvent("download");
    await click(button("确认", dialog()));
    const text = await fs.readFile(await (await pending).path(), "utf8");
    assert.equal(text.split("\r\n").length, 3);
    assert(text.includes("名称") && text.includes("状态") && text.includes("库存") && !text.includes("更新日期") && !text.includes("所属组织"));
    assert(text.includes("垫片") && text.includes("螺母") && !text.includes("支架") && !text.includes("已复核"));
    const rows = text.split("\r\n").map((line) => line.replace(/[\uFEFF"]/g, "").split(","));
    const stock = rows[0].indexOf("库存");
    for (const [label, quantity] of [["垫片", "0"], ["螺母", "3"]]) {
      assert.equal(rows.find((parts) => parts.includes(label))[stock], quantity);
    }
    measure("独立浏览器恢复、只读拒写和可见列导出");
    if (process.env.ADMIN_TEST_ACCESS === "1") {
      await page.goto(origin + "/home");
      await click(button("权限中心"));
      await dialog().getByText("岗位 · 库存只读").waitFor();
      await dialog().getByLabel("选择业务页面").selectOption({ index: 1 });
      await dialog().getByText(/当前授权 · MaterialLedger/).waitFor();
      await dialog().getByText(/查询 · 有效组织 1 个/).waitFor();
      await click(button("记为个人基准", dialog()));
      await dialog().getByText(/权限未变/).waitFor();
      await click(button("重新检查", dialog()));
      await click(button("清除基准", dialog()));
      await button("记为个人基准", dialog()).waitFor();
      await fill(dialog().getByLabel("办理事由"), "轮值维护台账");
      await click(button("提交变更申请", dialog()));
      await dialog().getByText("申请增加编辑权 · 轮值维护台账").waitFor();
      assert.equal(await button("批准办理", dialog()).count(), 0);
      await page.close();
      await login(process.env.INITIAL_ADMIN_USERNAME, process.env.INITIAL_ADMIN_PASSWORD);
      await click(button("权限中心"));
      await fill(dialog().getByPlaceholder("姓名片段或 #完整标识"), "不存在的成员");
      await click(button("查找成员", dialog()));
      await dialog().getByText(/第 1 组 · 0 人/).waitFor();
      await fill(dialog().getByPlaceholder("姓名片段或 #完整标识"), "只读操作员");
      await press("Enter");
      await dialog().getByText(/第 1 组 · 1 人/).waitFor();
      const member = dialog().getByLabel("选择普通成员");
      const option = member.locator("option").filter({ hasText: "库存只读操作员" });
      await option.waitFor({ state: "attached" });
      await member.selectOption(await option.getAttribute("value"));
      await dialog().getByText("岗位 · 库存只读").waitFor();
      await dialog().getByLabel("选择业务页面").selectOption({ index: 1 });
      await dialog().getByLabel("核查结论").selectOption("adjust");
      await fill(dialog().getByLabel("办理事由"), "核对轮值安排");
      await fill(dialog().getByLabel("复查间隔（天）"), "3");
      await click(button("登记复查", dialog()));
      await click(button("比对现行权限", dialog()));
      await dialog().getByText("与登记一致").waitFor();
      const record = dialog().locator("article").first();
      await record.getByText(/库存只读操作员/).waitFor();
      await record.getByText(/物料台账 · 需要调整/).waitFor();
      await click(record.getByText("核对标识"));
      await record.getByText(/MaterialLedger · 成员/).waitFor();
      await click(record.getByText("核对标识"));
      const layout = () => dialog().locator(".access").evaluate((box) => box.scrollWidth <= box.clientWidth + 1);
      assert(await layout());
      if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `access-${width}.png`) });
      await click(button("待办概览", dialog()));
      await dialog().getByRole("button", { name: /1 七天内到期/ }).waitFor();
      assert(await layout());
      if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `backlog-${width}.png`) });
      await click(dialog().getByRole("button", { name: /1 七天内到期/ }));
      await click(dialog().getByText("导出当页凭据"));
      const ledgerFile = page.waitForEvent("download");
      await click(button("下载当页台账", dialog()));
      const ledger = await fs.readFile(await (await ledgerFile).path(), "utf8");
      assert(ledger.includes("MaterialLedger") && !ledger.includes("核对轮值安排") && !ledger.includes("操作员"));
      await click(button("对比上次登记", dialog()));
      await dialog().getByText("这是首次登记").waitFor();
      await click(button("发起新复查", dialog()));
      await dialog().getByText(/当前授权 · MaterialLedger/).waitFor();
      assert.equal(await dialog().getByLabel("办理事由").inputValue(), "");
      await fill(dialog().getByLabel("办理事由"), "暂时保留");
      await click(button("登记复查", dialog()));
      await click(button("对比上次登记", dialog()).first());
      await dialog().getByText(/复查建议调整 → 复查建议保留 · 授权未变化/).waitFor();
      await click(button("变更办理", dialog()));
      await click(dialog().getByText("组合查找"));
      await dialog().getByLabel("变更方向").selectOption("return");
      await click(button("应用组合", dialog()));
      await dialog().getByText("当前条件下没有记录").waitFor();
      await dialog().getByLabel("变更方向").selectOption("add");
      await dialog().getByLabel("申请操作").selectOption("edit");
      await fill(dialog().getByPlaceholder("完整表名"), "MaterialLedger");
      await click(button("应用组合", dialog()));
      await dialog().getByText(/生效条件 · MaterialLedger · 编辑 · 增加/).waitFor();
      await click(button("核对现行权限", dialog()));
      await dialog().getByText(/现行 · 岗位/).waitFor();
      await fill(dialog().getByLabel("办理说明"), "允许进入变更流程");
      await click(button("批准办理", dialog()));
      await click(button("确认办理"));
      await dialog().locator("article").getByText(/已批准待核验/).waitFor();
      await fill(dialog().getByLabel("办理说明"), "核实当前授权");
      await click(button("核验并结案", dialog()));
      await click(button("确认办理"));
      await dialog().getByText(/权限现状与本步骤不符/).waitFor();
      assert(await layout());
      await fill(dialog().getByLabel("办理说明"), "轮值取消，终止流程");
      await click(button("停止办理", dialog()));
      await click(button("确认办理"));
      await dialog().locator("article").getByText(/已停止/).waitFor();
      await click(button("办理轨迹", dialog()));
      for (const event of ["已停止", "已批准待核验", "复查建议保留", "复查建议调整", "提交申请"]) await dialog().locator("article strong").filter({ hasText: event }).waitFor();
      assert(await layout());
      if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `trail-${width}.png`) });
      await click(button("返回原清单", dialog()));
      await dialog().locator("article").getByText(/已停止/).waitFor();
      await dialog().getByText(/生效条件 · MaterialLedger · 编辑 · 增加/).waitFor();
      await click(dialog().getByText("导出当页凭据"));
      const caseFile = page.waitForEvent("download");
      await click(button("下载当页台账", dialog()));
      const cases = await fs.readFile(await (await caseFile).path(), "utf8");
      assert(cases.includes("已停止") && !cases.includes("轮值取消") && !cases.includes("维护台账"));
      console.log("PASS 成员检索、待办概览与未来七天、两种清单最小导出、复查带入、方向和权项组合、跨表轨迹与返回");
      console.log("PASS 成员权限自查和申请、管理员登记及比对、批准后无变更拒绝结案、手工停止");
      measure("权限中心隔离测试");
    }
    await page.close();
    await login("ledger-other", password);
    if (process.env.ADMIN_TEST_ACCESS === "1") {
      await click(button("权限中心"));
      await dialog().getByText("尚未分配动态业务页").waitFor();
      assert.equal(await button("变更办理", dialog()).count(), 0);
      await click(button("我的申请", dialog()));
      await dialog().getByText("当前条件下没有记录").waitFor();
      await press("Escape");
      await dialog().waitFor({ state: "hidden" });
    }
    if (boards) {
      const forbidden = await page.request.post(origin + "/api/boards", {
        headers: { Origin: origin, "X-CSRF-Token": await page.evaluate(() => sessionStorage.getItem("shumian_admin_csrf")) },
        data: { className: "MaterialLedger", action: "shared" },
      });
      assert.equal(forbidden.status(), 403);
    }
    await click(button("搜索菜单"));
    await fill(dialog().getByPlaceholder("输入菜单、模块或路径"), target);
    await dialog().getByText(/没有匹配的可用菜单/).waitFor();
    assert.equal((await page.request.get(origin + "/api/account/views/MaterialLedger")).status(), 403);
    const rejected = await page.request.post(origin + "/api/data/query", {
      headers: { Origin: origin, "X-CSRF-Token": await page.evaluate(() => sessionStorage.getItem("shumian_admin_csrf")) },
      data: { className: "MaterialLedger" },
    });
    assert.equal(rejected.status(), 403);
    if (reviewing) {
      const result = await page.request.post(origin + "/api/review", {
        headers: { Origin: origin, "X-CSRF-Token": await page.evaluate(() => sessionStorage.getItem("shumian_admin_csrf")) },
        data: { className: "MaterialLedger", action: "inbox" },
      });
      assert.equal(result.status(), 403);
    }
    if (process.env.ADMIN_TEST_ANALYSIS === "1") {
      const forbidden = await page.request.post(origin + "/api/data/analysis/snapshot", {
        headers: { Origin: origin, "X-CSRF-Token": await page.evaluate(() => sessionStorage.getItem("shumian_admin_csrf")) },
        data: { className: "MaterialLedger", columns: ["stock"] },
      });
      assert.equal(forbidden.status(), 403);
    }
    measure("未分配台账的账号");
    if (process.env.ADMIN_TEST_ENTRY === "1") await require("./entry-check")(browser, password, width);

    if (records) {
      // 主要台账及权限验收已结束。由最初的管理员在隔离租户编辑两行，再处理失效个人引用。
      await page.close();
      page = approver;
      await page.reload();
      const row = (name) => page.locator(".common-table__data .el-table__row").filter({ hasText: name }).first();
      await row("垫片").waitFor({ state: "attached" });
      const sizes = await page.locator(".common-table").first().evaluate((element) => {
        const height = (part) => Math.round(element.querySelector(".common-table__" + part).getBoundingClientRect().height);
        return { full: Math.round(element.getBoundingClientRect().height), top: height("top"), table: height("data-wrap"), bottom: height("bottom") };
      });
      console.log("STEP 行操作前可用高度", width, JSON.stringify(sizes));
      assert(sizes.table >= 140);
      for (const name of ["垫片", "螺母"]) {
        await click(button("修改", row(name)));
        await fill(field("名称").locator("input"), name + "新批次");
        await submit();
        await row(name + "新批次").waitFor();
      }
      await click(button("记录夹与讨论"));
      await click(button("核对本段更新（2）", dialog()));
      await click(button("确定操作"));
      await dialog().getByText("常用件 · 已核对").nth(1).waitFor();
      await press("Escape");
      await dialog().waitFor({ state: "hidden" });
      for (const name of ["垫片新批次", "螺母新批次"]) {
        await click(button("删除", row(name)));
        await click(button("删除", page.locator(".el-popconfirm:visible")));
        await row(name).waitFor({ state: "hidden" });
      }
      await click(button("记录夹与讨论"));
      await click(button("清理本段失效引用（2）", dialog()));
      await click(button("确定操作"));
      await dialog().getByText("显示 0 / 0 项").waitFor();
      console.log("PASS 管理员业务页实改两行、成组核对新版本，移除两个合成样本后成组清理本人失效引用");
    }
    console.log("PASS", width, Math.round(performance.now() - total));
    assert.deepEqual(errors, []);
  } finally {
    await second?.close();
  }
};
