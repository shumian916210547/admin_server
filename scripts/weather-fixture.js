"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");

/**
 * @param {object} page 隔离 Chromium，拦截公开天气域名，不访问真实位置或提供方。
 * @returns {Promise<object>} 可观察请求及控制外部合成样本。业务 API 和静态资源保留真实同源。
 */
module.exports = async function fixture(page) {
  const state = { requests: [], sample: "normal", ip: [] };
  const context = page.context();
  await context.grantPermissions([], { origin: process.env.PUBLIC_ORIGIN });
  await context.setGeolocation({ latitude: 40.23451, longitude: 110.54321 });
  await page.route("https://ipapi.co/**", async route => {
    state.ip.push(route.request().headers());
    await route.fulfill({ json: { city: "合成城市", latitude: 20.76543, longitude: 108.23648 } });
  });
  await page.route("https://api.open-meteo.com/**", async route => {
    state.requests.push({ query: new URL(route.request().url()).searchParams, headers: route.request().headers() });
    if (state.sample === "slow") return state.held(route);
    if (state.sample === "error") return route.abort("failed");
    const current = state.sample === "normal" ? { temperature_2m: 18, wind_speed_10m: 0, weather_code: 1 } :
      { temperature_2m: null, wind_speed_10m: null, weather_code: null };
    await route.fulfill({ json: { current: { ...current, time: "2026-12-27T09:30" }, timezone: "Asia/Shanghai" } });
  });
  /** @returns {Promise<void>} 在真实登录后的首页操作天气与概览，定位均为浏览器合成坐标。 */
  state.verify = async () => {
    const card = page.locator(".weather-card");
    const source = card.getByLabel("天气位置来源");
    /** @param {string} name 天气操作。@returns {object} 仅定位当前卡片。 */
    const button = name => card.getByRole("button", { name, exact: true });
    const reload = page.getByRole("button", { name: "刷新概览", exact: true });
    assert.equal(state.requests.length + state.ip.length, 0);
    const overview = page.waitForResponse(res => res.url().endsWith("/api/dashboard/overview"));
    await reload.click();
    assert.equal((await overview).status(), 200);
    assert.equal(state.requests.length + state.ip.length, 0);
    console.log("MEASURE 初次登录及再刷新业务概览累计 IP 与天气请求", state.ip.length, state.requests.length);
    await button("查询天气").click();
    await card.getByText("18°", { exact: true }).waitFor();
    await card.getByText("风速 0 km/h").waitFor();
    await card.getByText(/09:30（Asia\/Shanghai）/).waitFor();
    assert.equal(state.requests[0].query.get("latitude"), "39.9042");
    assert.equal(state.ip.length, 0);
    state.sample = "empty";
    await button("刷新天气").click();
    await card.getByText("天气未知").waitFor();
    assert.equal(await card.locator("strong").innerText(), "--");
    await card.getByText("风速 --").waitFor();
    console.log("PASS 仅配置城市、保留观测时区和零风速，空温度、风速与天气码均为未知");
    state.sample = "normal";
    await source.selectOption("device");
    await button("查询天气").click();
    await card.getByText(/本次查询未完成/).waitFor();
    assert.equal(state.ip.length, 0);
    assert.equal(state.requests.length, 2);
    await context.grantPermissions(["geolocation"], { origin: process.env.PUBLIC_ORIGIN });
    await button("查询天气").click();
    await card.getByText("设备所在区域").waitFor();
    assert.equal(state.requests.at(-1).query.get("latitude"), "40.23");
    assert.equal(state.requests.at(-1).query.get("longitude"), "110.54");
    assert.equal(state.ip.length, 0);
    await page.setViewportSize({ width: 390, height: 844 });
    await source.selectOption("ip");
    await button("查询天气").click();
    await card.getByText("合成城市", { exact: true }).waitFor();
    assert.equal(state.requests.at(-1).query.get("latitude"), "20.77");
    assert.equal(state.ip.length, 1);
    for (const h of [...state.ip, ...state.requests.map(item => item.headers)]) {
      assert(!h.referer && !h.cookie && !h.authorization);
    }
    assert(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1));
    if (process.env.ADMIN_TEST_SCREENSHOTS) await card.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, "weather-390.png") });
    console.log("PASS 拒绝后无 IP 兜底，手选设备及 IP 只送两位坐标，不含来源页、Cookie 或授权头，390 卡片无溢出");
    await button("清除天气").click();
    assert.equal(await card.getByText("合成城市").count(), 0);
    await source.selectOption("config");
    state.sample = "slow";
    const started = new Promise(resolve => { state.held = resolve; });
    await button("查询天气").click();
    const delayed = await started;
    const aborted = page.waitForEvent("requestfailed", req => req.url() === delayed.request().url());
    await button("取消查询").click();
    await aborted;
    await delayed.fulfill({ json: { current: { temperature_2m: 88 } } }).catch(() => undefined);
    state.sample = "error";
    await button("查询天气").click();
    await card.getByText(/本次查询未完成/).waitFor();
    state.sample = "normal";
    await button("查询天气").click();
    await card.getByText("18°", { exact: true }).waitFor();
    assert(!/88°/.test(await card.innerText()));
    await page.setViewportSize({ width: 1440, height: 1000 });
    const map = page.locator(".location-panel");
    assert.equal(await map.locator("#dashboardMap").count(), 0);
    await map.getByRole("button", { name: "加载地图" }).click();
    await map.locator(".location-panel__status").getByText(/暂未配置地图服务密钥/).waitFor();
    if (process.env.ADMIN_TEST_SCREENSHOTS) await card.screenshot({ path: path.join(process.env.ADMIN_TEST_SCREENSHOTS, "weather-1440.png") });
    console.log("PASS 清除、在途取消、异常重试，旧响应未覆盖。地图按需挂载，缺 Key 降级 1440");
    const isolated = await context.browser().newContext({ storageState: await context.storageState(), serviceWorkers: "block" });
    const disabled = await isolated.newPage();
    await disabled.route("**/config.js", async route => {
      const response = await route.fetch();
      await route.fulfill({ response, body: (await response.text()).replace("enabled: true", "enabled: false").replace("mapEnabled: true", "mapEnabled: false") });
    });
    await disabled.route("https://**/*", route => route.abort());
    await disabled.goto(process.env.PUBLIC_ORIGIN + "/home");
    await disabled.getByRole("region", { name: "系统健康" }).getByText("基础服务就绪", { exact: true }).waitFor();
    assert.equal(await disabled.locator(".weather-card,.location-panel").count(), 0);
    await isolated.close();
    console.log("PASS 隔离站点两项运行时禁用，首页健康与业务入口仍在");
  };
  return state;
};
