"use strict";
const assert = require("node:assert/strict");

/**
 * @param {object} page 隔离管理员的浏览器页面。 @param {Function} update 在另一已授权会话请求内更新合成测试行。
 * @returns {Promise<void>} 只中断指定网络请求。真实版本复验、延迟中止与恢复失败时终止临时库试验。
 */
module.exports = async function verifyRevision(page, update) {
  const endpoint = "**/api/data/analysis/snapshot";
  const panel = page.getByRole("dialog", { name:"数据核对" });
  const download = panel.getByRole("button", { name:"导出核对结果" });
  let files = 0;
  /** @returns {void} 仅计事件次数，不留下载内容或标识。 */
  function count() { files++; }
  page.on("download",count);
  await page.getByRole("button",{ name:"数据核对" }).click();
  await panel.locator("tbody").getByText("金额", { exact:true }).waitFor();
  await page.route(endpoint, route => route.abort("failed"), { times:1 });
  await download.click();
  await panel.getByText(/核验未完成/).waitFor();
  assert.equal(files,0);
  const held = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route(endpoint,async route => {
    const res = await route.fetch({ maxRetries:0 }).catch(() => null);
    if (!res) { held.resolve(false); await route.abort(); return; }
    held.resolve((await res.json()).data?.current);
    await release.promise;
    await route.fulfill({ response:res }).catch(() => {});
  }, { times:1 });
  await download.click();
  try {
    assert.equal(await held.promise,true);
    await panel.getByRole("button",{ name:"缺失检查" }).click();
    await panel.getByText(/操作已取消/).waitFor();
  } finally { release.resolve(); }
  await update();
  await download.click();
  await panel.getByText(/核对来源已变化/).waitFor();
  assert.equal(await panel.locator("tbody").count(),0);
  assert.equal(files,0);
  await panel.getByRole("button",{ name:"重新读取" }).click();
  await panel.locator("tbody").getByText("金额", { exact:true }).waitFor();
  const ready = page.waitForEvent("download");
  await download.click();
  await ready;
  assert.equal(files,1);
  await page.keyboard.press("Escape");
  await panel.waitFor({state:"hidden"});
  page.off("download", count);
  console.log("PASS 下载断线、核验中切换方法和同值新版本均未交付旧文件，重读后成功一次");
};
