"use strict";

/**
 * 校验业务视图与核对共用的候选值集合，拒绝重复、对象、空项及多行值。
 * @param {unknown} values 从视图或分析请求中读取的内容。
 * @returns {boolean} 只能是 1 至 30 个各不相同、最多 200 字的单行文本。
 */
function isTextSelection(values) {
  return Array.isArray(values) && values.length > 0 && values.length <= 30 && new Set(values).size === values.length &&
    values.every((item) => typeof item === "string" && item.isWellFormed() && item.trim() && item.length <= 200 && !/[\x00\r\n]/.test(item));
}
module.exports = { isTextSelection };
