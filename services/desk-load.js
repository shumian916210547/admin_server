"use strict";

const { isDeepStrictEqual } = require("node:util");
const { HttpError, badRequest, notFound } = require("../lib/http-error");


// 可用时间按周一到周日排列。首次使用不擅自指定工作时数或休息日。
const empty = { week: [0,0,0,0,0,0,0], overrides: [] };
/** @param {unknown} n 分钟。 @returns {boolean} 单日不超过 24 小时，可显式休息。 */
const minutes = (n) => Number.isInteger(n) && n >= 0 && n <= 1440;
/**
 * @param {object} command 当前个人设置，week 和 overrides 均为替换值。 @param {Function} valid 工作台日历校验。
 * @returns {object} 唯一的例外日期及周模板，不保留额外字段。无效时 400，不写库。
 */
function settings(command, valid) {
  const { week, overrides } = command;
  if (!Array.isArray(week) || week.length !== 7 || !week.every(minutes) ||
    !Array.isArray(overrides) || overrides.length > 30 || overrides.some(item => !valid(item?.day) || !minutes(item.minutes)) ||
    new Set(overrides.map(item => item.day)).size !== overrides.length) {
    throw badRequest("请填写七天可用分钟数（0 至 1440），例外日期最多 30 个且不能重复");
  }
  return { week, overrides: overrides.map(({ day, minutes }) => ({ day, minutes })).sort((a,b) => a.day.localeCompare(b.day)) };
}
/**
 * @param {object[]} tasks 已过滤撤权页面的本人待办。 @param {object} calendar 工作周和例外。
 * @param {object} command 起始日、天数和勾选的无日期事项。 @param {Function} valid 日期校验。
 * @returns {object} 逐日已排、未知、拟排、剩余和未容纳项。高优先级先排，同级保持原任务顺序。不修改数据。
 */
function preview(tasks, calendar, command, valid) {
  const { start, count, selected } = command;
  if (!valid(start) || !Number.isInteger(count) || count < 1 || count > 31 ||
      !Array.isArray(selected) || selected.length > 20 || selected.length !== new Set(selected).size) {
    throw badRequest("请检查起始日、1 至 31 天的窗口和最多二十个不同事项");
  }
  const ids = new Set(selected);
  const choices = tasks.filter(item => ids.has(item.id) && !item.done && !item.due && item.estimate);
  if (choices.length !== ids.size) throw notFound("请刷新后选择有估时、未完成且尚无日期的事项");
  const overrides = new Map(calendar.overrides.map(item => [item.day, item.minutes]));
  const days = [];
  const byDay = new Map();
  for (let i = 0; i < count; i++) {
    const date = new Date(Date.parse(start) + i * 86400000);
    const day = date.toISOString().slice(0, 10);
    if (!valid(day)) throw badRequest("日期窗口越界");
    const limit = overrides.get(day) ?? calendar.week[(date.getUTCDay() + 6) % 7];
    const row = { day, limit, used: 0, unknown: 0, added: 0 };
    days.push(row);
    byDay.set(day, row);
  }
  for (const task of tasks) {
    const row = byDay.get(task.due);
    if (!row || task.done) continue;
    if (!task.estimate) row.unknown++;
    else row.used += task.estimate;
  }
  const moves = [], left = [];
  const occupied = new Set(tasks.map(task => JSON.stringify([task.page, task.title, task.due])));
  choices.sort((a, b) => Number(b.priority === "high") - Number(a.priority === "high"));
  for (const item of choices) {
    const row = days.find(d => !d.unknown && d.used + d.added + item.estimate <= d.limit &&
      !occupied.has(JSON.stringify([item.page, item.title, d.day])));
    if (!row) { left.push(item.id); continue; }
    moves.push({ id: item.id, due: row.day });
    row.added += item.estimate;
    occupied.add(JSON.stringify([item.page, item.title, row.day]));
  }
  return { days, moves, left };
}
/**
 * @param {object} content 本人工作台内容。 @param {object[]} tasks 本次可见任务引用。
 * @param {object} command 已校验外层版本。 @param {Function} valid 日期检查。
 * @returns {void} 只改变内存，由工作台统一按版本写入。失效计划 409，不可见 404，输入无效 400。
 */
function changeLoad(content, tasks, command, valid) {
  if (command.action === "calendar") {
    content.calendar = settings(command, valid);
    return;
  }
  if (command.action === "effort") {
    const { estimate, spent } = command;
    const item = tasks.find(task => task.id === command.id);
    if (!item) throw notFound("当前事项不可用");
    if ((estimate !== null && (!minutes(estimate) || !estimate)) ||
      (spent !== null && (!Number.isInteger(spent) || spent < 0 || spent > 100000))) {
      throw badRequest("估时为 1 至 1440 分钟，实耗为 0 至 100000 分钟，留空清除");
    }
    if (item.journal && spent !== item.spent) throw badRequest("该事项已有日记录，请在记工簿核对后修改");
    if (estimate === null) delete item.estimate;
    else item.estimate = estimate;
    if (spent === null) delete item.spent;
    else item.spent = spent;
    return;
  }
  const proposal = preview(tasks, content.calendar || empty, command, valid);
  if (!proposal.moves.length || !isDeepStrictEqual(command.proposal, proposal)) throw new HttpError(409, "LOAD_CHANGED", "安排已经改变，请重新试排");
  const byId = new Map(tasks.map(item => [item.id, item]));
  for (const move of proposal.moves) byId.get(move.id).due = move.due;
}
module.exports = { empty, preview, changeLoad, settings };
