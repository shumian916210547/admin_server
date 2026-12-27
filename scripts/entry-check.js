"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");

/**
 * @param {import("playwright").Browser} browser 隔离 Chromium。 @param {string} password 当前合成台账成员口令，不输出。
 * @param {number} width 390 或 1440。 @returns {Promise<void>} 核对首次进入和拒绝路径、脚本加载、表单重入和键盘焦点。
 */
module.exports = async function checkEntry(browser, password, width) {
  const origin = process.env.PUBLIC_ORIGIN;
  assert.match(origin, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/);
  const route = "/inventory/MaterialLedger";
  const viewport = { width, height: width === 390 ? 844 : 1000 };
  const fatal = [];
  for (const variant of ["allowed", "blocked", "home", "interrupted"]) {
    const page = await browser.newPage({ viewport, reducedMotion: "reduce", serviceWorkers: "block" });
    page.setDefaultTimeout(18000);
    let submits = 0;
    page.on("pageerror", (error) => fatal.push(error.name));
    page.on("request", (request) => { if (request.url() === origin + "/api/auth/login") submits++; });
    try {
      await page.goto(origin + route + "?discard=1#local");
      const account = page.getByLabel("账号", { exact: true });
      const secret = page.getByLabel("密码", { exact: true });
      await account.waitFor();
      const resume = page.getByRole("checkbox", { name: /登录后返回原页面/ });
      assert(await resume.isChecked());
      /** @returns {Promise<number>} 本次页面实际加载的管理组件包数，排除登录表单依赖。 */
      const controls = () => page.evaluate(() => performance.getEntriesByType("resource").filter((r) => r.name.includes("/assets/protected-elements-")).length);
      assert.equal(await controls(), 0);
      if (variant === "allowed") {
        const summary = await page.evaluate(() => {
          const entries = performance.getEntriesByType("resource").filter((r) => r.name.includes("/assets/"));
          const bytes = (end) => entries.filter((r) => r.name.endsWith(end)).reduce((sum, r) => sum + r.decodedBodySize, 0);
          return { js: bytes(".js"), css: bytes(".css") };
        });
        assert(summary.js > 0 && summary.css > 0);
        console.log("PASS 登录表单首次可交互的同源 assets 解码字节", JSON.stringify(summary));
        await page.getByRole("button", { name: "登录", exact: true }).click();
        await page.waitForFunction(() => document.activeElement.autocomplete === "username");
        await account.fill("ledger-reader");
        await account.press("Enter");
        await page.waitForFunction(() => document.activeElement.autocomplete === "current-password");
        assert.equal(submits, 0);
        await secret.fill("invalid-synthetic-attempt");
        await secret.press("Enter");
        await page.getByRole("alert").filter({ hasText: "登录失败" }).waitFor();
        assert.equal(await account.inputValue(), "ledger-reader");
        assert(await secret.evaluate((input) => input === document.activeElement));
        assert(await secret.evaluate((element) => {
          const wrapper = element.closest(".el-input__wrapper");
          return getComputedStyle(wrapper).outlineStyle === "solid" && getComputedStyle(element).outlineStyle === "none"
            && document.documentElement.scrollWidth <= innerWidth + 1;
        }));
        if (process.env.ADMIN_TEST_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, `login-${width}.png`) });
        submits = 0;
      }
      if (variant === "interrupted") {
        await page.route("**/assets/protected-elements-*.js", (intercept) => intercept.abort(), { times: 1 });
      }
      if (variant === "home") await resume.uncheck();
      await account.fill(variant === "blocked" ? "ledger-other" : "ledger-reader");
      await secret.fill(password);
      await secret.press("Enter");
      if (variant === "allowed") await page.keyboard.press("Enter");
      if (variant === "interrupted") {
        const notice = page.getByRole("alert").filter({ hasText: "页面资源未加载完整" });
        await notice.waitFor();
        assert.equal(await secret.inputValue(), "");
        await notice.getByRole("button", { name: "重新加载" }).click();
      }
      const target = variant === "allowed" ? route : variant === "blocked" ? "/404" : "/home";
      await page.waitForURL(origin + target);
      if (variant === "allowed") {
        // 卡片偏好保存在服务端。深链接重登须恢复原来的两条只读记录。
        if (process.env.ADMIN_TEST_CARDS === "1") {
          const cards = page.getByRole("region", { name: "业务卡片" });
          await cards.getByText("仅整理本页 2 行 · 1 组").waitFor();
          assert.equal(await cards.locator("article").count(), 2);
          assert.equal(await cards.getByRole("button", { name: /修改|删除/ }).count(), 0);
          assert.equal(await cards.getByText("更新日期", { exact: true }).count(), 0);
          console.log("PASS 深链接恢复默认业务卡片的两条只读记录与隐藏列", width);
        } else await page.locator(".common-table__data").first().waitFor();
        await page.evaluate(() => document.activeElement.blur());
        await page.keyboard.press("Tab");
        assert.equal(await page.evaluate(() => document.activeElement?.innerText), "跳到主要内容");
        await page.keyboard.press("Enter");
        assert.equal(await page.evaluate(() => document.activeElement.id), "workspace-content");
      }
      if (variant === "blocked") {
        assert.equal(await page.locator(".common-table__data").count(), 0);
        assert.equal(await page.getByRole("region", { name: "业务卡片" }).count(), 0);
        assert.equal((await page.request.get(origin + "/api/account/views/MaterialLedger")).status(), 403);
      }
      assert.equal(await controls(), 1);
      assert.equal(submits, 1);
      console.log("PASS 登录入口", variant, width);
    } finally { await page.close(); }
  }
  assert.deepEqual(fatal, []);
};
