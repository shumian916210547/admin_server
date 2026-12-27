const Parse = require("parse/node");
const { initializeParse } = require("./parse-runtime");

initializeParse();

const master = { useMasterKey: true };
const LOGIN_ACTIVITY_CLASS = "LoginActivity";
const ACTIVITY_LOOKBACK_DAYS = 30;
const { pool } = require("./workspace-db.service");
const { HttpError } = require("../lib/http-error");
let schemaReadyPromise = null;

/**
 * 将任意日期转为 UTC 自然日键，避免服务器时区改变时把同一天的活动拆分到不同统计桶。
 * @param {Date | string | number} value 需要归类的时间值；无效值会回退到当前时间。
 * @returns {string} ISO 日期格式的 UTC 自然日键，例如 2026-08-09。
 */
function toUtcDayKey(value) {
  const date = value instanceof Date ? value : new Date(value);
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
  return safeDate.toISOString().slice(0, 10);
}

/**
 * 取得指定 UTC 自然日向前若干天的起始时间。
 * @param {Date} reference 统计基准时间，通常传入请求开始时的当前时间。
 * @param {number} daysAgo 向前回溯的天数，0 表示当日零点。
 * @returns {Date} UTC 零点时间对象。
 */
function utcDayStart(reference, daysAgo = 0) {
  const date = new Date(reference);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() - daysAgo);
  return date;
}

/**
 * 生成连续自然日统计所需的日期键数组。
 * @param {Date} reference 统计基准时间。
 * @param {number} count 需要生成的自然日数量，最少为 1。
 * @returns {string[]} 从最早到最新排序的 UTC 日期键数组。
 */
function buildDayKeys(reference, count) {
  const safeCount = Math.max(Number(count) || 1, 1);
  return Array.from({ length: safeCount }, (_, index) =>
    toUtcDayKey(utcDayStart(reference, safeCount - index - 1))
  );
}

/**
 * 创建仅供 BFF 使用的登录活动 Schema。类级权限保持私有，避免它被低代码通用接口暴露。
 * @returns {Promise<void>} Schema 已存在或成功创建时完成；Parse 不可用时抛出异常。
 */
async function createLoginActivitySchema() {
  const schema = new Parse.Schema(LOGIN_ACTIVITY_CLASS);
  schema.addPointer("company", "Company");
  schema.addPointer("user", "_User");
  schema.addField("sessionId", "String");
  schema.setCLP(new Parse.CLP());
  await schema.save(master);
}

/**
 * 确保登录活动 Schema 已准备好，并兼容多进程首次登录时的并发建表竞争。
 * @returns {Promise<void>} 私有活动 Schema 可写可读时完成。
 */
async function ensureLoginActivitySchema() {
  if (schemaReadyPromise) return schemaReadyPromise;

  schemaReadyPromise = (async () => {
    const schemas = await Parse.Schema.all(master);
    if (schemas.some((schema) => schema.className === LOGIN_ACTIVITY_CLASS)) return;

    try {
      await createLoginActivitySchema();
    } catch (error) {
      const refreshedSchemas = await Parse.Schema.all(master);
      const wasCreatedByAnotherWorker = refreshedSchemas.some(
        (schema) => schema.className === LOGIN_ACTIVITY_CLASS
      );
      if (!wasCreatedByAnotherWorker) throw error;
    }
  })().catch((error) => {
    schemaReadyPromise = null;
    throw error;
  });

  return schemaReadyPromise;
}

/**
 * 记录一次已经完成身份验证的登录，用于后续显示用户自己的登录趋势与活跃天数。
 * @param {{company: Parse.Object, user: Parse.Object}} auth 认证中间件提供的可信会话上下文。
 * @param {string} sessionId 当前 JWT 的 jti，仅用于匹配当前会话起点，不向浏览器返回。
 * @returns {Promise<void>} 记录成功写入后完成；写入失败时抛出异常供调用方降级处理。
 */
async function recordLoginActivity(auth, sessionId) {
  await ensureLoginActivitySchema();
  const LoginActivity = Parse.Object.extend(LOGIN_ACTIVITY_CLASS);
  const activity = new LoginActivity();
  activity.set("company", auth.company);
  activity.set("user", auth.user);
  activity.set("sessionId", sessionId);
  await activity.save(null, master);
}

/**
 * 计算连续活跃自然日数量；当前已打开首页的日期视作活跃，以避免跨零点会话被错误中断。
 * @param {Set<string>} activeDayKeys 有登录记录的 UTC 自然日集合。
 * @param {Date} now 本次统计使用的统一当前时间。
 * @returns {number} 连续活跃天数，最小为 1。
 */
function calculateConsecutiveActiveDays(activeDayKeys, now) {
  const currentDayKey = toUtcDayKey(now);
  activeDayKeys.add(currentDayKey);
  let consecutiveDays = 0;

  for (let offset = 0; offset < ACTIVITY_LOOKBACK_DAYS; offset += 1) {
    const dayKey = toUtcDayKey(utcDayStart(now, offset));
    if (!activeDayKeys.has(dayKey)) break;
    consecutiveDays += 1;
  }

  return consecutiveDays;
}

/**
 * 由经过认证的 BFF 读取私有统计类，固定 SQL 仅适用于本项目 Parse 的 PostgreSQL 适配器。
 * @param {{company: Parse.Object,user: Parse.Object,sessionId:string}} auth 可信企业、本人指针与当前会话，绝不采纳请求查询串。
 * @param {Date} now 请求的 UTC 统计基准，未来自然日不纳入。
 * @returns {Promise<object[]>} 近 30 个自然日聚合与更早的一组，最多 31 行。数据库错误统一转为可重试的 503，不返回原始事件或内部标识。
 */
async function readDailyTotals(auth, now) {
  try {
    const result = await pool.query(
      `SELECT CASE WHEN "createdAt" >= $4::timestamptz
                   THEN to_char("createdAt" AT TIME ZONE 'UTC','YYYY-MM-DD') END AS day,
              count(*) AS hits, min("createdAt") AS first, max("createdAt") AS last,
              min("createdAt") FILTER (WHERE "sessionId"=$3) AS started
         FROM "LoginActivity"
        WHERE "company"=$1 AND "user"=$2 AND "createdAt" < $5::timestamptz
        GROUP BY 1`,
      [auth.company.id, auth.user.id, auth.sessionId, utcDayStart(now, ACTIVITY_LOOKBACK_DAYS - 1), utcDayStart(now, -1)]
    );
    return result.rows;
  } catch {
    throw new HttpError(503, "ACTIVITY_UNAVAILABLE", "登录统计暂不可用，请稍后重试");
  }
}

/**
 * @param {{company:Parse.Object,user:Parse.Object,sessionId:string}} auth 已认证且在职的会话上下文。
 * @returns {Promise<object>} 本人登录概览，保留原字段，新增连续 30 天 UTC 实际登录次数、首末时间。建表或查询失败向上抛出。
 */
async function getDashboardOverview(auth) {
  await ensureLoginActivitySchema();
  const now = new Date();
  const rows = await readDailyTotals(auth, now);
  const byDay = new Map(rows.map(row => [row.day, row]));
  const dailyActivity = buildDayKeys(now, ACTIVITY_LOOKBACK_DAYS).map(date => {
    const row = byDay.get(date);
    return {
      date, count: Number(row?.hits || 0),
      firstAt: row?.first.toISOString() || null, lastAt: row?.last.toISOString() || null,
    };
  });
  const loginDays = dailyActivity.filter(item => item.count > 0).map(item => item.date);
  const activeDayKeys = new Set([...loginDays, toUtcDayKey(now)]);
  const recent = dailyActivity.slice(-7);
  return {
    totalLogins: rows.reduce((sum, row) => sum + Number(row.hits), 0),
    loginToday: recent.at(-1).count,
    activeDaysLast30: activeDayKeys.size,
    consecutiveActiveDays: calculateConsecutiveActiveDays(activeDayKeys, now),
    currentSessionStartedAt: rows.find(row => row.started)?.started.toISOString() || null,
    lastLoginAt: rows.length ? new Date(Math.max(...rows.map(row => row.last.getTime()))).toISOString() : null,
    weeklyActivity: recent.map(({ date, count }) => ({
      date, label: Number(date.slice(5, 7)) + "/" + Number(date.slice(8, 10)), count,
    })),
    loginDays, dailyActivity,
  };
}

module.exports = {
  getDashboardOverview,
  recordLoginActivity,
};
