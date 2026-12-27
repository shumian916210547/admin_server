"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

/**
 * @param {object} ui 合成台账、只读操作员、当前视口和首用交互助手。
 * @returns {Promise<void>} 在只读授权内下载和回读三个文件，不修改业务行。
 */
async function handover({ page, width, button, dialog, click, fill }) {
  /** @param {string} format 交接格式。 @returns {Promise<void>} 从业务页打开并选择两条。 */
  async function open(format) {
    await click(button("导出"));
    await fill(dialog().getByPlaceholder("在勾选的列中查找记录"), "待复核");
    await dialog().getByText("匹配 2 条").waitFor();
    await click(dialog().getByText("所属组织", { exact: true }).first());
    await click(button("选择全部匹配", dialog()));
    await dialog().getByText(/已选择 2 条/).waitFor();
    await click(dialog().getByText(/交接设置/));
    await dialog().getByLabel("输出格式").selectOption(format);
  }
  /** @returns {Promise<string>} 捕获实际下载内容。 */
  async function receive() {
    const file = page.waitForEvent("download");
    await click(button("确认", dialog()));
    const content = await fs.readFile(await (await file).path(), "utf8");
    await dialog().waitFor({ state: "hidden" });
    return content;
  }
  if (process.env.ADMIN_TEST_PICK === "1") {
    await click(button("导出"));
    const scope = dialog().getByLabel("交接查找列");
    const rule = dialog().getByLabel("交接匹配方式");
    const term = dialog().getByPlaceholder("在勾选的列中查找记录");
    await scope.selectOption("stock");
    await rule.selectOption("equal");
    await fill(term,"0");
    await dialog().getByText("匹配 1 条").waitFor();
    await rule.selectOption("filled");
    await dialog().getByText("匹配 3 条").waitFor();
    await rule.selectOption("empty");
    await dialog().getByText("匹配 0 条").waitFor();
    await scope.selectOption("name");
    await rule.selectOption("equal");
    await fill(term,"垫");
    await dialog().getByText("匹配 0 条").waitFor();
    await fill(term,"垫片");
    await click(button("选择全部匹配",dialog()));
    await dialog().getByText(/已选择 1 条/).waitFor();
    await click(button("清空行选择",dialog()));
    await click(button("撤销上次选行",dialog()));
    await dialog().getByText(/已选择 1 条/).waitFor();
    await click(dialog().getByText(/交接设置/));
    await dialog().getByLabel("遮盖name").check();
    await dialog().getByText("匹配 0 条").waitFor();
    await dialog().getByText(/已选择 0 条/).waitFor();
    assert.equal(await button("撤销上次选行",dialog()).count(),0);
    await fill(term,"****");
    await dialog().getByText("匹配 3 条").waitFor();
    assert(await dialog().evaluate(node => node.scrollWidth <= node.clientWidth + 2));
    if (process.env.ADMIN_TEST_SCREENSHOTS) await dialog().screenshot({path:path.join(process.env.ADMIN_TEST_SCREENSHOTS,"masked-"+width+".png")});
    await click(button("取消",dialog()));
    await dialog().waitFor({state:"hidden"});
    console.log("PASS 指定列整格匹配与缺值筛选保留零、撤销选行、遮盖后原词不命中且旧选择清空",width);
  }
  await open("json");
  await fill(dialog().getByLabel("stock输出标题"), "可用量");
  await dialog().getByLabel("遮盖name").check();
  await dialog().getByText("****", { exact: true }).first().waitFor();
  assert(await dialog().evaluate((box) => box.scrollWidth <= box.clientWidth + 2));
  if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `output-${width}.png`) });
  const raw = await receive();
  assert(!/垫片|螺母|支架|公司|organization|objectId|company/.test(raw));
  const result = JSON.parse(raw);
  assert.equal(result.format, "ledger-values-v1");
  const stock = result.columns.findIndex((col) => col.title === "可用量");
  const date = result.columns.findIndex((col) => col.type === "Date");
  assert.deepEqual(result.rows.map((item) => item[stock]).sort(), [0, 3]);
  assert(result.rows.every((item) => item.includes("****") && item[date].endsWith("Z")));
  await open("checklist");
  const text = await receive();
  assert(text.includes("螺母") && text.includes("垫片") && !text.includes("支架"));
  assert.equal(text.match(/实核/g).length, 2);
  await open("csv");
  await fill(dialog().getByLabel("name输出标题"), "=名称");
  const csv = await receive();
  assert(csv.includes("'=名称") && !csv.includes("支架") && csv.split("\r\n").length === 3);
  console.log("PASS 只读授权下交接设置与实文件，JSON 保留 0 和 ISO 时间、别名和遮盖不泄露原值，清点单两行，CSV 公式标题已转义");
}

/**
 * @param {object} page 临时管理员的真实浏览器页。
 * @param {Function} update 隔离集群受控变更一行的异步回调。
 * @returns {Promise<void>} 在既有 501 条测试行上实测预览上限、选择、复验分段、原行变更阻断。
 */
async function scale(page, update) {
  await page.goto(process.env.PUBLIC_ORIGIN + "/business/rows");
  const form = page.locator(".common-table__filters");
  await form.getByPlaceholder("请输入名称", { exact: true }).fill("核对容量");
  await form.getByRole("button", { name: "查询", exact: true }).click();
  await page.getByText(/共\s*501\s*条/).first().waitFor();
  const panel = page.locator(".el-dialog:visible");
  /** @returns {Promise<void>} 等待完整列表到达，不跳过网络。 */
  async function open() {
    await form.getByRole("button", { name: "导出", exact: true }).click();
    await panel.getByText("本次查询全部页", { exact: true }).click();
    await panel.getByText(/已加载 501 条/).waitFor();
    assert.equal(await panel.locator(".el-table__row").count(), 50);
    await panel.getByRole("button", { name: "选择全部匹配" }).click();
    await panel.getByText(/已选择 501 条/).waitFor();
  }
  if (process.env.ADMIN_TEST_PAGING === "1") {
    // 仅挂起请求发送时点，所有响应来自真实 Parse/BFF，不替换数据。
    const path = "**/api/data/query";
    const offsets = [], projections = [];
    let hold;
    /** @returns {{promise: Promise<void>, resolve: Function}} 仅用于本轮请求放行，不依赖运行时 Promise 扩展。 */
    function barrier() {
      let resolve;
      const promise = new Promise((done) => { resolve = done; });
      return { promise, resolve };
    }
    /** @param {object} route 真实请求。 @returns {Promise<void>} 记录偏移并在测试选择暂停后原样放行。 */
    const observe = async (route) => {
      const body = route.request().postDataJSON();
      if (body.className === "PublishRegression" && body.limit === 500) {
        offsets.push(body.skip || 0);
        projections.push({ fields:body.select.slice().sort(), expand:body.includeAll });
        if (hold) hold.request = route.request();
        if (hold) {
          hold.received.resolve();
          await hold.resume.promise;
        }
      }
      await route.continue();
    };
    await page.route(path, observe);
    try {
      await form.getByRole("button", { name: "导出", exact: true }).click();
      const lean = process.env.ADMIN_TEST_PICK === "1";
      for (const mode of (lean ? ["flight","stop","continue"] : ["stop","continue"])) {
        hold = { received: barrier(), resume: barrier() };
        if (mode === (lean ? "flight" : "stop")) await panel.getByText("本次查询全部页", { exact: true }).click();
        else await panel.getByRole("button", { name: "重新加载" }).click();
        await page.getByRole("button", { name: "暂停读取" }).waitFor();
        const timer = AbortSignal.timeout(15000);
        await Promise.race([hold.received.promise, new Promise((resolve, reject) =>
          timer.addEventListener("abort", () => reject(new Error("未收到受控分页请求")), { once: true }))]);
        if (mode === "flight") {
          const pending = hold.request;
          const failed = page.waitForEvent("requestfailed",req => req === pending);
          await panel.getByRole("button",{name:"停止读取"}).click();
          hold.resume.resolve();
          hold = null;
          await panel.getByText(/未保留部分结果/).waitFor();
          await failed;
          assert.match(pending.failure()?.errorText || "",/ABORTED/);
          assert.deepEqual(offsets.splice(0),[0]);
          console.log("PASS 停止跨页读取已中止在途请求，未交付部分行");
          continue;
        }
        await panel.getByRole("button", { name: "暂停读取" }).click();
        hold.resume.resolve();
        hold = null;
        await panel.getByText(/已暂停 · 500 \/ 501/).waitFor();
        assert(await panel.getByRole("button", { name: "确认", exact: true }).isDisabled());
        assert.equal(await panel.locator(".el-table__row").count(), 0);
        if (mode === "stop") {
          await panel.getByRole("button", { name: "停止读取" }).click();
          await panel.getByText(/未保留部分结果/).waitFor();
          assert.deepEqual(offsets, [0]);
        } else await panel.getByRole("button", { name: "继续读取" }).click();
      }
      await panel.getByText(/已加载 501 条/).waitFor();
      assert.deepEqual(offsets, [0,0,500]);
      if (lean) {
        for (const shape of projections) assert.deepEqual(shape,{fields:["amount","name","updatedAt"],expand:false});
        console.log("PASS 全部跨页标量预览仅查询金额、名称和版本，不展开额外关联");
        await panel.getByRole("button",{name:"选择全部匹配"}).click();
        await panel.getByRole("button",{name:"清空行选择"}).click();
        await panel.getByRole("button",{name:"撤销上次选行"}).click();
        await panel.getByText(/已选择 501 条/).waitFor();
        await panel.getByRole("button",{name:"清空行选择"}).click();
        console.log("PASS 501 行跨段撤销恢复");
      }
      await panel.getByLabel("起始序号").fill("498");
      await panel.getByLabel("截止序号").fill("502");
      await panel.getByRole("button", { name: "选入区间" }).click();
      await panel.getByText(/有效的起止序号/).waitFor();
      await panel.getByLabel("截止序号").fill("501");
      await panel.getByRole("button", { name: "选入区间" }).click();
      await panel.getByText(/已选择 4 条/).waitFor();
      await panel.getByLabel("起始序号").fill("499");
      await panel.getByLabel("截止序号").fill("500");
      await panel.getByRole("button", { name: "移出区间" }).click();
      await panel.getByText(/已选择 2 条/).waitFor();
      await panel.getByLabel("预览段号").fill("11");
      await panel.getByLabel("预览段号").press("Enter");
      await panel.getByText("预览 11 / 11").waitFor();
      assert.equal(await panel.locator(".el-table__row").count(), 1);
      await panel.getByRole("button", { name: "取消", exact: true }).click();
      await panel.waitFor({ state: "hidden" });
      console.log("PASS 501 行实表中途暂停、停止、从头重查与继续，请求偏移 0、0、500，跨段区间增减和键盘直达末段");
    } finally {
      hold?.resume.resolve();
      await page.unroute(path, observe);
    }
  }
  await open();
  await panel.getByRole("button", { name: "下一段" }).click();
  await panel.getByText("预览 2 / 11").waitFor();
  await panel.locator(".el-table__body-wrapper .el-checkbox").first().click();
  await panel.getByText(/已选择 500 条/).waitFor();
  await panel.getByRole("button", { name: "选择全部匹配" }).click();
  const batches = [];
  /** @param {object} req 真实浏览器请求。 @returns {void} 只记录分段行数。 */
  function count(req) {
    if (req.url().endsWith("/api/data/query") && req.postDataJSON().exportColumns) batches.push(req.postDataJSON().limit);
  }
  page.on("request", count);
  const download = page.waitForEvent("download");
  await panel.getByRole("button", { name: "确认", exact: true }).click();
  const csv = await fs.readFile(await (await download).path(), "utf8");
  assert.equal(csv.split("\r\n").length, 502);
  assert.deepEqual(batches, [500, 1]);
  page.off("request", count);
  await panel.waitFor({ state: "hidden" });
  await open();
  await update();
  const unexpected = [];
  /** @param {object} file 不应生成的文件。 @returns {void} 捕捉误下载。 */
  const collect = (file) => unexpected.push(file);
  page.on("download", collect);
  await panel.getByRole("button", { name: "确认", exact: true }).click();
  await panel.getByText(/记录、展示列或授权已变化/).waitFor();
  assert.equal(await panel.locator(".el-table__row").count(), 0);
  assert.equal(unexpected.length, 0);
  page.off("download", collect);
  await panel.getByRole("button", { name: "取消", exact: true }).click();
  await panel.waitFor({ state: "hidden" });
  console.log("PASS 501 行实表预览 50 行、跨段选择、500+1 复验完整文件 501 行，提交前更新阻止整批下载");
}
module.exports = { handover, scale };
