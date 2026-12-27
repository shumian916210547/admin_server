"use strict";

const { badRequest, notFound, forbidden } = require("../lib/http-error");
const { conflict } = require("./workspace-db.service");

/**
 * @param {object} content 本人的完整个人工作区，仅处理 tasks，不改模板、工时日历和其他偏好。
 * @param {object[]} visible 当前企业本人有权可见的任务引用。
 * @param {Set<string>} allowed 当前允许关联的菜单。@param {object} command 版本已校验，含显式选择与一种修改。
 * @returns {void} 验证完成后才替换内存数组，调用方按同一工作区版本保存。禁止把筛选条件当作全选。
 * @throws {Error} 400 参数或改后重复，403 目标不可用，404 任一项不可见，409 完成状态变化。
 */
function applyTaskBatch(content, visible, allowed, command) {
  const { selected, operation, value } = command;
  if (Object.keys(command).some(key => !["action", "revision", "selected", "operation", "value"].includes(key)) ||
      !Array.isArray(selected) || !selected.length || selected.length > 20 ||
      selected.some(id => typeof id !== "string" || !id || id.length > 64) || new Set(selected).size !== selected.length) {
    throw badRequest("请明确选择 1 至 20 个不同的事项");
  }
  const chosen = new Set(selected);
  const scope = visible.filter(item => chosen.has(item.id));
  if (scope.length !== selected.length) throw notFound("有事项已不可用，请重新读取");
  const closed = operation === "reopen" || operation === "removeDone";
  if (scope.some(item => item.done !== closed)) throw conflict();
  const change = {};
  if (operation === "route") {
    if (value !== null && !allowed.has(value)) throw forbidden("关联页面已不可用");
    change.page = value;
  } else if (operation === "priority" && ["normal", "high"].includes(value)) {
    change.priority = value;
  } else if (operation === "estimate" && Number.isInteger(value) && value >= 1 && value <= 1440) {
    change.estimate = value;
  } else if (operation === "unschedule" && value === null) {
    change.due = "";
  } else if (operation === "reopen" && value === null) {
    change.done = false;
  } else if (operation !== "removeDone" || value !== null) {
    throw badRequest("请检查批量操作与目标值");
  }
  if (operation === "removeDone") {
    content.tasks = content.tasks.filter(row => !chosen.has(row.id));
    return;
  }
  const key = Object.keys(change)[0];
  if (scope.some(item => item[key] === change[key])) throw badRequest("选择中含无需修改的事项，请重新核对");
  if (operation === "route" || operation === "unschedule") {
    const after = visible.map(row => chosen.has(row.id) ? { ...row, ...change } : row);
    if (after.some(row => chosen.has(row.id) && after.some(other => other.id !== row.id &&
        other.title === row.title && other.page === row.page && other.due === row.due))) {
      throw badRequest("修改后同一页面有同日同名事项，请先区分");
    }
  }
  content.tasks = content.tasks.map(item => chosen.has(item.id) ? { ...item, ...change } : item);
}

module.exports = { applyTaskBatch };
