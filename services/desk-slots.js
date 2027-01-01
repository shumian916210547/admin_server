"use strict";
const { badRequest, notFound } = require("../lib/http-error");

/** @param {object} a 时段。@param {object} b 时段。@returns {boolean} 同日半开区间相交才冲突，允许首尾相接。 */
function overlaps(a, b) {
  return a.day === b.day && a.from < b.to && b.from < a.to;
}

/**
 * @param {object} content 已认证本人的工作台。@param {object[]} visible 经本次菜单授权的任务引用。
 * @param {object} command 已核对 revision 的 slots 指令，rows 为 1 至 20 对 id 和 slot，null 表示取消时段。
 * @param {Function} valid 本地日历校验器。@returns {void} 每个待办至多保留一段，验证最终状态后整批替换，不改变截止日或工时。
 * @throws {Error} 输入错误、重叠、完成后新增为 400，不可见事项为 404。只检查受影响的可见时段。
 */
function changeSlots(content, visible, command, valid) {
  const rows = command.rows;
  if (Object.keys(command).length !== 3 || !Array.isArray(rows) || !rows.length || rows.length > 20 ||
      new Set(rows.map(row => row?.id)).size !== rows.length) throw badRequest("请明确选择 1 至 20 个不同事项");
  const changes = new Map();
  for (const row of rows) {
    if (!row || Object.keys(row).length !== 2 || typeof row.id !== "string") throw badRequest("请核对时段清单");
    const current = visible.find(task => task.id === row.id);
    if (!current) throw notFound("时段所属事项不可用");
    const next = { ...current };
    const slot = row.slot;
    if (slot === null) {
      if (!current.slot) throw badRequest("该事项没有待取消的时段");
      delete next.slot;
    } else {
      if (current.done || !slot || Object.keys(slot).length !== 3 || !valid(slot.day) ||
          !Number.isInteger(slot.from) || !Number.isInteger(slot.to) || slot.from < 0 || slot.to > 1440 || slot.from >= slot.to ||
          (slot.day === "9999-12-31" && slot.to === 1440)) throw badRequest("请选择未完成事项和同日有效时段");
      next.slot = { day: slot.day, from: slot.from, to: slot.to };
    }
    changes.set(row.id, next);
  }
  const planned = visible.map(task => changes.get(task.id) || task);
  for (const next of changes.values()) {
    if (next.slot && planned.some(item => item.id !== next.id && item.slot && overlaps(next.slot, item.slot))) {
      throw badRequest("时段与其他可见事项重叠，请调整后再保存");
    }
  }
  content.tasks = content.tasks.map(item => changes.get(item.id) || item);
}

module.exports = { changeSlots };
