"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");

/**
 * @param {object} page 隔离管理员真实 Chromium 页。 @param {object} dialog 已播放同源 H.264 的当前窗口。
 * @param {Function} pass 汇总已通过检查。
 * @returns {Promise<void>} 在真实媒体流上用界面定位、标记、循环和删除。仅记录秒数，不留媒体地址。
 */
module.exports = async function playback(page, dialog, pass) {
  const panel = dialog.getByRole("region", { name: "本地录像复看" });
  const video = dialog.locator("video");
  /** @param {string} name 按钮标签。 @returns {object} 当前复看窗口下的唯一按钮。 */
  const button = name => panel.getByRole("button", { name, exact: true });
  /** @param {string} seconds 目标秒数。 @returns {Promise<void>} 从键盘请求定位并检查视频已就绪、已暂停。 */
  async function seek(seconds) {
    await panel.getByLabel("定位秒数").fill(seconds);
    await panel.getByLabel("定位秒数").press("Enter");
    await page.waitForFunction(value => {
      const el = document.querySelector("video");
      return el.paused && !el.seeking && Math.abs(el.currentTime - value) < 0.11;
    }, Number(seconds));
  }
  await panel.waitFor();
  assert(await video.evaluate(el => el.duration >= 1.5));
  for (const width of [1440,390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await seek("0.3");
    await panel.getByLabel("标记名称").fill("设备检查");
    await button("标记此刻").click();
    await panel.getByLabel("标记名称").fill("重复");
    await button("标记此刻").click();
    await panel.getByText("此刻已有标记").waitFor();
    await seek("1.2");
    await panel.getByRole("button", { name: /^设备检查 · / }).click();
    await page.waitForFunction(() => Math.abs(document.querySelector("video").currentTime - 0.3) < 0.11);
    await panel.getByLabel("定位秒数").fill("-1");
    await button("定位并暂停").click();
    await panel.getByText(/请输入从零开始/).waitFor();
    await panel.getByLabel("起点秒数").fill("0.2");
    await panel.getByLabel("终点秒数").fill("0.5");
    await button("循环回放").click();
    await panel.getByText(/至少 0.5 秒/).waitFor();
    await panel.getByLabel("终点秒数").fill("1.1");
    await button("循环回放").click();
    await page.waitForFunction(() => {
      const el = document.querySelector("video");
      return !el.paused && el.currentTime > 0.75;
    });
    await page.waitForFunction(() => {
      const el = document.querySelector("video");
      return !el.paused && el.currentTime >= 0.19 && el.currentTime < 0.6;
    });
    await button("结束循环").click();
    await page.waitForFunction(() => document.querySelector("video").currentTime >= 1.25);
    await seek("0.9");
    assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1));
    if (process.env.ADMIN_TEST_SCREENSHOTS) await dialog.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, "review-video-" + width + ".png") });
    await button("移除标记 设备检查").click();
    assert.equal(await panel.getByRole("listitem").count(), 0);
    pass("本地录像键盘定位、重名时刻阻止、回到标记、循环回绕与结束后向前播放 " + width);
  }
};
