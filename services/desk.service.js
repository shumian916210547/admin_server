"use strict";
const { empty, preview, changeLoad } = require("./desk-load");

const { changeSlots } = require("./desk-slots");
const { progress, markCompletion } = require("./desk-progress");
const { changeJournal } = require("./desk-journal");
const { applyTaskBatch } = require("./task-batch");
const Parse = require("parse/node");
const { available, changeChecklist } = require("./desk-checklists");
const { randomUUID } = require("node:crypto");
const { master, pointer, objectId } = require("./parse-data.service");
const { preferences, conflict } = require("./workspace-db.service");
const { badRequest, forbidden, notFound, HttpError } = require("../lib/http-error");

/**
 * 只从当前企业启用的模块和可访问子菜单提取标识。业务操作仍须逐请求由领域服务授权。
 * @param {object} auth 必填，来自 authenticate 的可信公司和角色。 @returns {Promise<Set<string>>} 当前可见页面 ID。
 * @throws {Error} 超过 500 个模块时明确提示，禁止使用截断数据覆盖个人设置。只读元数据。
 */
async function menuIds(auth) {
  const permitted = new Set((auth.role?.get("module") || []).map(objectId));
  const query = new Parse.Query("Module");
  query.equalTo("company", pointer("Company", auth.companyId));
  query.equalTo("menu", true);
  query.notEqualTo("path", "home");
  query.include("routes");
  query.limit(501);
  const modules = await query.find(master);
  if (modules.length > 500) throw new HttpError(422, "DESK_LIMIT", "模块过多，请联系管理员整理菜单");
  const ids = new Set();
  for (const group of modules) {
    for (const route of group.get("routes") || []) {
      if (route?.className === "Route" && objectId(route.get("company")) === auth.companyId &&
        route.get("menu") === true && (auth.isAdmin || permitted.has(route.id))) ids.add(route.id);
    }
  }
  return ids;
}

/**
 * 校验待办内容，不接受 URL、客户身份、服务端标识或额外属性。
 * @param {object} input 用户提交的标题、日期、优先级和目标页面。 @param {Set<string>} ids 当前授权菜单。
 * @returns {object} 新的最小化任务摘要。输入格式错误 400，目标不可用 403，无写入。
 */
function taskFields(input, ids) {
  const { title, due, priority, page } = input || {};
  if (typeof title !== "string" || !title.trim() || title.length > 72 || !title.isWellFormed() || /[\x00-\x1f\x7f]/.test(title) ||
    !["normal", "high"].includes(priority) || typeof due !== "string" ||
    (due && !calendarDay(due, true))) throw badRequest("请检查标题、优先级与截止日期");
  if (page !== null && !ids.has(page)) throw forbidden("目标页面不可用");
  return { title: title.trim(), due, priority, page };
}

/**
 * 将工作台限制在当前菜单内，移除已撤权的链接和关联任务，绝不返回隐藏内容。
 * @param {object} content 个人完整工作区。 @param {Set<string>} ids 授权菜单 ID。
 * @returns {object} 用于响应的副本，原始数据保留，恢复授权后可见。
 */
function visible(content, ids) {
  return {
    pages: [...ids],
    pins: content.pins.filter((id) => ids.has(id)),
    recent: content.recent.filter((id) => ids.has(id)),
    tracking: content.tracking,
    tasks: content.tasks.filter((task) => !task.page || ids.has(task.page)),
  };
}

/** @param {string} due 个人日历日。 @param {boolean} [legacy=false] 原单项兼容四位年份。 @returns {boolean} 不做本地时区转换，不接受不存在的公历日期。 */
function calendarDay(due, legacy = false) {
  return typeof due === "string" && (legacy || due >= "1000-01-01") && /^\d{4}-\d{2}-\d{2}$/.test(due) && Number.isFinite(Date.parse(due)) &&
    new Date(due).toISOString().slice(0, 10) === due;
}

/**
 * @param {object} content 当前本人工作区。 @param {Set} ids 当前可见菜单。 @param {object} command 已预览的批次。
 * @throws {HttpError} 无效输入 400、无权创建 403、不可见 404、状态过期 409。
 * @returns {void} 有限日期创建、批量改期和完成只修改内存副本，外层统一按偏好版本提交。未知或失权标识均返回 404。
 */
function schedule(content, ids, command) {
  if (command.action === "series") {
    const { dates, task } = command;
    if (!Array.isArray(dates) || dates.length < 2 || dates.length > 12 ||
      dates.some((date,i) => !calendarDay(date) || (i && date <= dates[i-1]))) throw badRequest("请选择 2 至 12 个依次递增的日期");
    if (content.tasks.length + dates.length > 60) throw badRequest("请先整理待办，最多保留 60 项");
    const info = taskFields(task, ids);
    if (info.due !== dates[0]) throw badRequest("首次日期与预览不符");
    if (content.tasks.some((item) => item.title === info.title && item.page === info.page && dates.includes(item.due))) {
      throw badRequest("同页同日已有同名事项，请先核对清单");
    }
    for (const due of dates) content.tasks.push({ ...info, id: randomUUID(), due, done: false });
    return;
  }
  const { rows } = command;
  if (!Array.isArray(rows) || !rows.length || rows.length > 20 || new Set(rows.map((entry) => entry?.id)).size !== rows.length) {
    throw badRequest("请选择 1 至 20 个不同的事项");
  }
  const current = visible(content, ids).tasks;
  const chosen = rows.map((entry) => current.find((item) => item.id === entry?.id));
  if (chosen.includes(undefined)) throw notFound("事项已不可用");
  if (chosen.some((item) => item.done)) throw conflict();
  if (command.action === "settle") {
    for (const item of chosen) item.done = true;
    return;
  }
  if (rows.some((entry, i) => !calendarDay(entry.due) || chosen[i].due === entry.due)) throw badRequest("请为每一项选择新的有效日期");
  const planned = content.tasks.map((item) => {
    const index = chosen.indexOf(item);
    return index < 0 ? item : { ...item, due: rows[index].due };
  });
  if (planned.some((item,i) => chosen.includes(content.tasks[i]) &&
    planned.some((other,j) => i !== j && other.page === item.page && other.title === item.title && other.due === item.due))) {
    throw badRequest("改期后同页同日有同名事项，请重新安排");
  }
  content.tasks = planned;
}

/**
 * 读写本人的跨设备工作台，不接受客户端身份或跳转路径。近期记录需本人显式启用。
 * @param {object} auth 必填，已登录身份。 @param {object} [command] 省略为读，否则含 revision、action 和操作参数。
 * @returns {Promise<object>} 限本人且过滤撤权页面后的快照。输入错误 400，越权 403，缺失 404，冲突 409，迁移故障 503。
 */
async function desk(auth, command) {
  const [ids, state] = await Promise.all([menuIds(auth), preferences(auth, "desk")]);
  const content = { pins: [], recent: [], tracking: false, tasks: [], ...state.content };
  let revision = state.revision;
  // 预览、保存和普通读取始终返回一致的能力，避免试排后丢失工作台入口。
  const capabilities = { journalSupport: true, taskBatch: true, planning: true, checklistSupport: true, progressSupport: true, slotSupport: true };
  const capacity = content.calendar || empty;
  if (command?.action === "previewLoad") {
    if (command.revision !== revision) throw conflict();
    const snapshot = visible(content, ids);
    const proposal = preview(snapshot.tasks, capacity, command, calendarDay);
    return { revision, ...capabilities, capacity, proposal, ...snapshot };
  }
  const catalog = ["checklists", "saveChecklist", "dropChecklist", "runChecklist"].includes(command?.action);
  if (command !== undefined && command?.action !== "checklists") {
    const { action, page, id, enabled, task } = command;
    if (command.revision !== revision) throw conflict();
    if (["pin", "unpin", "promote", "visit"].includes(action) && !ids.has(page)) throw forbidden("目标页面不可用");
    const pins = content.pins.filter((item) => ids.has(item));
    const closed = new Set(content.tasks.filter(item => item.done).map(item => item.id));
    if (action === "slots") {
      changeSlots(content, visible(content, ids).tasks, command, calendarDay);
    } else if (["steps", "promoteStep", "follow", "deferFollow", "resolveFollow"].includes(action)) {
      progress(content, visible(content, ids).tasks, command, calendarDay);
    } else if (action === "journal") {
      changeJournal(content, visible(content, ids).tasks, command, calendarDay);
    } else if (action === "taskBatch") {
      applyTaskBatch(content, visible(content, ids).tasks, ids, command);
    } else if (["calendar","effort","scheduleLoad"].includes(action)) {
      changeLoad(content, visible(content, ids).tasks, command, calendarDay);
    } else if (catalog) {
      changeChecklist(content, ids, command, taskFields, calendarDay);
    } else if (action === "pin" || action === "unpin") {
      const next = pins.filter((item) => item !== page);
      if (action === "pin") next.push(page);
      if (next.length > 8) throw badRequest("最多固定 8 个入口");
      content.pins = next;
    } else if (action === "promote") {
      if (!pins.includes(page)) throw notFound();
      content.pins = [page, ...pins.filter((item) => item !== page)];
    } else if (action === "tracking" && typeof enabled === "boolean") {
      content.tracking = enabled;
      if (!enabled) content.recent = [];
    } else if (action === "clearRecent") {
      content.recent = [];
    } else if (action === "visit") {
      if (!content.tracking) throw forbidden("尚未启用最近访问");
      content.recent = [page, ...content.recent.filter((item) => ids.has(item) && item !== page)].slice(0, 6);
    } else if (["series", "reschedule", "settle"].includes(action)) {
      schedule(content, ids, command);
    } else if (action === "add") {
      if (content.tasks.length >= 60) throw badRequest("最多保留 60 项待办，请先清理已完成事项");
      content.tasks.push({ id: randomUUID(), ...taskFields(task, ids), done: false });
    } else if (action === "clearDone") {
      content.tasks = content.tasks.filter((item) => !item.done || (item.page && !ids.has(item.page)));
    } else if (["edit", "finish", "remove"].includes(action)) {
      const found = visible(content, ids).tasks.find((item) => item.id === id);
      if (!found) throw notFound("待办不存在");
      if (action === "edit") Object.assign(found, taskFields(task, ids));
      else if (action === "finish" && typeof enabled === "boolean") found.done = enabled;
      else if (action === "remove") content.tasks = content.tasks.filter((item) => item.id !== id);
      else throw badRequest("待办状态无效");
    } else throw badRequest("不支持的工作台操作");
    if (["finish", "settle", "taskBatch"].includes(action)) markCompletion(content.tasks, closed);
    revision = (await preferences(auth, "desk", { revision, content })).revision;
  }
  return { revision, ...capabilities, capacity: content.calendar || empty, ...visible(content, ids),
    ...(catalog ? { checklists: available(content, ids) } : {}) };
}

module.exports = { desk, menuIds, taskFields };
