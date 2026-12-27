"use strict";

const { randomUUID } = require("node:crypto");
const { badRequest, notFound } = require("../lib/http-error");

/** @param {object} content 本人的工作区。 @param {Set} ids 当前授权页。 @returns {object[]} 对任一步失权即隐藏整个模板。 */
function available(content, ids) {
  return (content.checklists || []).filter((entry) => entry.steps.every(({ page }) => !page || ids.has(page)));
}

/** @param {object} value 模板或步骤。 @param {string[]} keys 唯一可接受字段。 @returns {void} 不接受外部路径、用户身份或额外字段。 */
function requireKeys(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
    Object.keys(value).length !== keys.length || !keys.every((key) => Object.hasOwn(value, key))) throw badRequest("模板内容格式有误");
}

/**
 * @param {object} input 名称与各项相对日期。 @param {Set} ids 授权页面。 @param {Function} fields 单项校验。
 * @returns {object} 只返回规范字段，校验整组后才交给上层保存。
 */
function normalize(input, ids, fields) {
  requireKeys(input, ["name", "steps"]);
  const { name, steps } = input;
  if (typeof name !== "string" || name.length > 36 || !Array.isArray(steps) || steps.length < 2 || steps.length > 10) {
    throw badRequest("请提供模板名称和 2 至 10 个步骤");
  }
  const title = fields({ title: name, due: "", priority: "normal", page: null }, ids).title;
  const normalized = steps.map((step) => {
    requireKeys(step, ["title", "offset", "priority", "page"]);
    if (!Number.isInteger(step.offset) || step.offset < 0 || step.offset > 365) throw badRequest("请核对每步的天数");
    const { title, priority, page } = fields({ ...step, due: "" }, ids);
    return { title, priority, page, offset: step.offset };
  });
  if (new Set(normalized.map((step) => JSON.stringify([step.title, step.page, step.offset]))).size !== steps.length) {
    throw badRequest("同页同日步骤重复");
  }
  return { name: title, steps: normalized };
}

/** @param {string} start 首日。 @param {number} offset 自然日偏移。 @param {boolean} defer 周末顺延。 @returns {string} UTC 日历运算，越界拒绝。 */
function deadline(start, offset, defer) {
  const date = new Date(Date.parse(start) + offset * 86400000);
  if (defer) {
    const day = date.getUTCDay();
    if (day === 6 || !day) date.setUTCDate(date.getUTCDate() + (day ? 2 : 1));
  }
  if (date.getUTCFullYear() > 9999) throw badRequest("截止日期越界");
  return date.toISOString().slice(0, 10);
}

/**
 * @param {object} content 本人工作区副本。 @param {Set} ids 当前菜单。 @param {object} command 模板保存、删除或启动。
 * @param {Function} fields 单项输入校验。 @param {Function} calendarDay 公历校验。
 * @returns {void} 外层按单一 revision 保存；整批重算日期，任一碰撞、越权或预览不符时不写入。
 */
function changeChecklist(content, ids, command, fields, calendarDay) {
  const { action, id } = command;
  const catalog = available(content, ids);
  const match = catalog.find((entry) => entry.id === id);
  if (!match && (action !== "saveChecklist" || id !== null)) throw notFound("模板已不可用");
  if (action === "dropChecklist") {
    content.checklists = content.checklists.filter((entry) => entry.id !== id);
    return;
  }
  if (action === "saveChecklist") {
    const next = normalize(command.template, ids, fields);
    if (catalog.some((entry) => entry !== match && entry.name === next.name)) throw badRequest("请更换模板名称");
    if (match) Object.assign(match, next);
    else {
      content.checklists ??= [];
      if (content.checklists.length >= 8) throw badRequest("最多保留 8 套私人模板");
      content.checklists.push({ id: randomUUID(), ...next });
    }
    return;
  }
  const { start, defer, dates } = command;
  if (action !== "runChecklist" || !calendarDay(start) || typeof defer !== "boolean" || !Array.isArray(dates) ||
    dates.length !== match.steps.length || content.tasks.length + dates.length > 60) throw badRequest("请核对日期与容量，最多保留 60 项待办");
  const batch = randomUUID();
  const items = match.steps.map(({ title, priority, page, offset }, i) => {
    const due = deadline(start, offset, defer);
    if (dates[i] !== due) throw badRequest("计划与预览不符，请重新核对");
    return { id: randomUUID(), title, priority, page, due, batch, done: false };
  });
  for (const item of items) {
    if (content.tasks.some((other) => other.page === item.page && other.title === item.title && other.due === item.due)) {
      throw badRequest("同页同日存在同名事项，整批未创建");
    }
    content.tasks.push(item);
  }
}
module.exports = { available, changeChecklist };
