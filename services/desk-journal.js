"use strict";

const { badRequest, notFound } = require("../lib/http-error");

/**
 * 用日记录和未分配分钟计算新的总数。保留原来的显式零，删除末条时恢复缺省或原值。
 * @param {object} task 已授权事项。@param {object} journal 日历日到正整数分钟的字典。
 * @param {number|null} base 旧累计中没有工作日的分钟，null 表示从未填过。
 * @returns {object} 返回完整副本，不改原任务；超出限额抛 400。
 */
function rebuild(task, journal, base) {
  const entries = Object.values(journal);
  const spent = entries.reduce((sum, value) => sum + value, base ?? 0);
  if (entries.length > 31 || spent > 100000) throw badRequest("每项最多记 31 天，累计实耗不得超过 100000 分钟");
  const next = { ...task, journal, unallocated: base, spent };
  if (!entries.length) {
    delete next.journal;
    delete next.unallocated;
    if (base === null) delete next.spent;
  }
  return next;
}

/** @param {object} task 已授权的任务。@returns {number|null} 未归日的实耗，兼容旧记录，无写入。 */
function remainder(task) {
  return task.journal ? task.unallocated : task.spent ?? null;
}

/**
 * @param {object} content 本人工作区。@param {object[]} visible 本次授权后的任务引用。
 * @param {object} command 已核对版本的 journal 命令，set 替换当日，assign 从累计划入，move 移至其他事项或日期，remove 撤销。
 * @param {Function} valid 公历日检查。@returns {void} 全部通过后才替换内存，外层按 revision 原子保存。
 * @throws {Error} 400 输入或容量不合法，404 任务不可见。跨日及跨任务操作不覆盖已有记录。
 */
function changeJournal(content, visible, command, valid) {
  const { operation, id, day, minutes, target, date } = command;
  const keys = ["action", "revision", "operation", "id", "day"];
  if (operation === "move") keys.push("target", "date");
  else if (operation !== "remove") keys.push("minutes");
  if (!["set", "assign", "move", "remove"].includes(operation) || !valid(day) ||
      Object.keys(command).length !== keys.length || !keys.every(key => Object.hasOwn(command, key))) {
    throw badRequest("请检查工作日和记工操作");
  }
  const item = visible.find(row => row.id === id);
  if (!item) throw notFound("记工事项不可用");
  const journal = { ...item.journal };
  const previous = journal[day];
  let base = remainder(item);
  const changes = new Map();
  if (operation === "set" || operation === "assign") {
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) throw badRequest("每日请填 1 至 1440 整分钟");
    if (operation === "assign") {
      if (previous || minutes > (base ?? 0)) throw badRequest("请选择未记工的日期，划入量不能超过未分配实耗");
      base -= minutes;
    }
    journal[day] = minutes;
  } else {
    if (!previous) throw badRequest("当天没有可处理的记录");
    delete journal[day];
    if (operation === "move") {
      const destination = visible.find(row => row.id === target);
      if (!destination) throw notFound("目标事项不可用");
      if (!valid(date) || destination.journal?.[date]) throw badRequest("目标日期无效或已有记工，请核对后再移记");
      if (destination === item) journal[date] = previous;
      else changes.set(target, rebuild(destination, { ...destination.journal, [date]: previous }, remainder(destination)));
    }
  }
  changes.set(id, rebuild(item, journal, base));
  const result = content.tasks.map(row => changes.get(row.id) || row);
  if (result.reduce((sum, row) => sum + Object.keys(row.journal || {}).length, 0) > 240) {
    throw badRequest("个人工作台最多保留 240 条日记录，请先整理");
  }
  const checkDay = operation === "move" ? date : day;
  const total = visible.reduce((sum, row) => sum + ((changes.get(row.id) || row).journal?.[checkDay] || 0), 0);
  if (total > 1440 && operation !== "remove" && !(operation === "set" && minutes < previous) &&
      !(operation === "move" && date === day)) throw badRequest("当天可见记工合计超过 24 小时，请核对");
  content.tasks = result;
}

module.exports = { changeJournal };
