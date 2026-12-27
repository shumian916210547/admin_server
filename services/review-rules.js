"use strict";
const { badRequest } = require("../lib/http-error");
const { columnsOf } = require("./intake-rules");
const topics = ["accuracy", "missing", "duplicate", "other"];
const decisions = ["approved", "returned", "withdrawn"];
const statuses = ["pending", ...decisions];
const mail = ["new", "read", "archived"];
const events = ["enabled", "disabled", "opened", ...decisions];

/** @param {object} fields 本企业物理结构与配置交集。 @returns {object[]} 仅简单展示列；截取前 24 个字段，不返回指针或账户属性。 */
function readableColumns(fields) { return columnsOf(fields).slice(0, 24); }

/** @param {object} body 客户端操作体。 @returns {object} 校验过的有限参数；状态、时限、版号或标识非法返回 400。 */
function inputs(body) {
  const { action, revision, text, id, rowId, version, topic, hours, enabled, state } = body;
  if (!["info", "configure", "source", "submit", "detail", "mine", "queue", "audit", "inbox", "mark", "markMany", ...decisions].includes(action)) {
    throw badRequest("未知复核操作");
  }
  if (["configure", "submit", "mark"].includes(action) && (!Number.isSafeInteger(revision) || revision < 0)) throw badRequest("请刷新版本");
  if (["detail", "mark", ...decisions].includes(action) && (typeof id !== "string" || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))) throw badRequest("申请标识错误");
  if (["source", "submit"].includes(action) && (typeof rowId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(rowId))) throw badRequest("请选择有效业务行");
  if (["submit", "approved"].includes(action) && (typeof version !== "string" || !Number.isFinite(Date.parse(version)) || new Date(version).toISOString() !== version)) {
    throw badRequest("请核对原记录版本");
  }
  if (["submit", ...decisions].includes(action) && (typeof text !== "string" || !text.trim() || text.length > 320 || text.includes("\0"))) throw badRequest("说明需填写 1 至 320 字");
  if (action === "configure" && (typeof enabled !== "boolean" || !Number.isInteger(hours) || hours < 1 || hours > 720)) throw badRequest("时限为 1 至 720 个整小时");
  if (action === "submit" && !topics.includes(topic)) throw badRequest("请选择复核主题");
  if (action === "mark" && !mail.includes(state)) throw badRequest("未知收件箱状态");
  return { action, revision, text: typeof text === "string" ? text.trim() : "", id, rowId, version, topic, hours, enabled, state };
}

/** @param {object} body 列表筛选值。 @returns {object} 固定枚举及 UTC 日期上下界，拒绝未知值和无效日期。 */
function filter({ action, state = "", from = "", to = "", topic = "" }) {
  const choices = action === "inbox" ? mail : action === "audit" ? events : statuses;
  if (state !== "" && !choices.includes(state)) throw badRequest("请选择有效状态");
  if (topic !== "" && !topics.includes(topic)) throw badRequest("请选择有效主题");
  for (const value of [from, to]) {
    if (value !== "" && (typeof value !== "string" || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString().slice(0, 10) !== value)) throw badRequest("请使用有效的 UTC 日期");
  }
  if (from && to && from > to) throw badRequest("开始不能晚于结束");
  return { state, from: from || null, to: to || null, topic };
}
module.exports = { inputs, filter, readableColumns };
