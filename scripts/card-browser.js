"use strict";
const path = require("node:path");
const assert = require("node:assert/strict");

/** @param {object} ui 真实首次使用页及点击助手。 @returns {Promise<void>} 恢复临时表格呈现，不改变筛选或保存偏好。 */
async function table({ page, button, dialog, click }) {
  await click(page.getByRole("button", { name: /^个人视图（/ }));
  await dialog().getByLabel("阅读方式").selectOption("table");
  await click(button("仅应用布局", dialog()));
  await page.locator(".common-table__data").waitFor();
}

/**
 * @param {object} ui 管理员已录入三条物料的页面。 @returns {Promise<void>} 核对两组、原顺序、折叠和权限入口，无写入。
 */
async function preview(ui) {
  const { page, button, dialog, click, width } = ui;
  const wrap = page.locator(".common-table__data-wrap");
  const before = await wrap.evaluate((box) => {
    const el = box.querySelector(".el-scrollbar__wrap");
    return el ? el.scrollWidth - el.clientWidth : 0;
  });
  await click(page.getByRole("button", { name: /^个人视图（/ }));
  await dialog().getByLabel("阅读方式").selectOption("cards");
  await dialog().getByLabel("卡片分组").selectOption("status");
  await dialog().getByLabel("卡片首屏列数").selectOption("2");
  await click(button("仅应用布局", dialog()));
  const cards = page.getByRole("region", { name: "业务卡片" });
  await cards.getByText("仅整理本页 3 行 · 2 组").waitFor();
  const item = cards.locator("article").filter({ hasText: "垫片" });
  await click(cards.getByRole("button", { name: /收起.*待复核/ }));
  assert.equal(await cards.locator("article").count(), 1);
  await click(cards.getByRole("button", { name: /展开.*待复核/ }));
  assert.equal(await cards.locator("article").count(), 3);
  assert.equal(await cards.locator("article details dl").count(), 0);
  await click(cards.locator(".cards__tools summary"));
  await cards.getByLabel("本页关键词").fill("0");
  await item.waitFor();
  await cards.getByLabel("本页关键词").fill("");
  await cards.getByLabel("重点列", { exact: false }).first().selectOption({ label: "库存" });
  await cards.getByText("库存小计 3 · 有效 2/2").waitFor();
  await cards.getByLabel("组内顺序").selectOption("desc");
  const section = cards.locator(".cards__section").filter({ hasText: "待复核" });
  assert.match(await section.locator("article").first().innerText(), /螺母/);
  const line = await item.getAttribute("data-line");
  await click(button("收起各组", cards));
  assert.equal(await cards.locator("article").count(), 0);
  await cards.getByLabel("跳到本页原行").fill(line);
  await click(button("定位卡片", cards));
  assert(await item.evaluate(el => el === document.activeElement));
  await click(button("展开各组", cards));
  await cards.getByLabel("只看重点列未填写").check();
  await cards.getByText(/当前页没有符合条件/).waitFor();
  await click(button("恢复全部卡片", cards));
  assert.equal(await cards.locator("article").count(), 3);
  await click(cards.locator(".cards__tools summary"));
  console.log("PASS 卡片暂查、折叠列按需渲染、重点列小计、原行跳转和无结果恢复", width);
  await click(item.locator("summary"));
  await item.getByText("0", { exact: true }).waitFor();
  assert.equal(await item.getByRole("button", { name: "修改" }).count(), 1);
  const after = await wrap.evaluate((box) => box.scrollWidth - box.clientWidth);
  assert(after <= 2);
  await click(item.getByRole("button", { name: "修改" }));
  await dialog().locator("input").first().waitFor();
  assert(await dialog().locator("input").evaluateAll((inputs) => inputs.some((el) => el.value === "垫片")));
  await page.keyboard.press("Escape");
  await dialog().waitFor({ state: "hidden" });
  await table(ui);
  console.log("PASS 三条卡片两组、折叠展开、零库存与修改原行，宽度、表格横向滚动差及卡片差", width, before, after);
}

/**
 * @param {object} ui 新进程内的只读成员，已应用已保存的两条物料查询。
 * @returns {Promise<void>} 核验隐藏列、角色、键盘、窄屏和跨宽度无需重新请求，恢复表格再走原导出验证。
 */
async function restored(ui) {
  const { page, width } = ui;
  const cards = page.getByRole("region", { name: "业务卡片" });
  await cards.getByText("仅整理本页 2 行 · 1 组").waitFor();
  const rows = cards.locator("article");
  assert.equal(await rows.count(), 2);
  assert.equal(await cards.getByRole("button", { name: /修改|删除|查看/ }).count(), 0);
  assert.equal(await cards.getByText("更新日期", { exact: true }).count(), 0);
  await rows.first().focus();
  await page.keyboard.press("ArrowDown");
  assert(await rows.last().evaluate((el) => el === document.activeElement));
  await page.keyboard.press("Home");
  assert(await rows.first().evaluate((el) => el === document.activeElement));
  await rows.first().locator("summary").click();
  await rows.first().getByText("库存", { exact: true }).waitFor();
  assert(await cards.evaluate((el) => el.scrollWidth <= el.clientWidth + 2));
  if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, "cards-" + width + ".png") });
  let requests = 0;
  /** @param {object} req 浏览器请求。 @returns {void} 只记业务查询次数。 */
  const count = (req) => { if (req.url().endsWith("/api/data/query")) requests++; };
  page.on("request", count);
  await page.getByRole("button", { name: /^个人视图（/ }).click();
  await ui.dialog().getByLabel("阅读方式").selectOption("narrow");
  await ui.button("仅应用布局", ui.dialog()).click();
  for (const position of [1440, 390, 1440, width]) {
    await page.setViewportSize({ width: position, height: 844 });
    await (position > 640 ? page.locator(".common-table__data") : cards).waitFor();
  }
  await table(ui);
  page.off("request", count);
  assert.equal(requests, 0);
  console.log("PASS 第二浏览器恢复个人卡片，隐藏列与只读限制、键盘移动、切换 390 和 1440 无业务查询、保留两条筛选");
}
module.exports = { preview, restored };
