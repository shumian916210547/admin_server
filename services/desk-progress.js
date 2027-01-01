"use strict";

const { randomUUID } = require("node:crypto");
const { badRequest, notFound } = require("../lib/http-error");

/** @param {unknown} value 步骤或行动说明。@returns {string} 规范单行文本，空白或超长抛 400，不写入。 */
function line(value) {
  if (typeof value !== "string" || value.length > 60 || !value.trim() || !value.isWellFormed() || /[\x00-\x1f\x7f]/.test(value)) {
    throw badRequest("步骤及跟进说明须为 1 至 60 字的单行文字");
  }
  return value.trim();
}

/** @param {object} input 命令或单个步骤。@param {string[]} keys 必填字段。@returns {void} 未知或缺失字段抛 400。 */
function exact(input, keys) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== keys.length ||
      keys.some(key => !Object.hasOwn(input, key))) throw badRequest("请检查执行内容");
}

/**
 * @param {object} content 认证用户的私有工作区。@param {object[]} tasks 本次可见任务的原始引用。
 * @param {object} command 已验版本的步骤或跟进命令。@param {Function} valid 日历校验。
 * @returns {void} 只改内存，外层按工作区版本保存。不可见 404，无效任务或操作 400。
 */
function progress(content, tasks, command, valid) {
  const { action, id, steps, index, day, kind, reason, next } = command;
  const fields = {
    steps: ["steps"], promoteStep: ["index"], follow: ["day", "kind", "reason", "next"],
    deferFollow: ["day"], resolveFollow: [],
  };
  exact(command, ["action", "revision", "id", ...fields[action]]);
  const task = tasks.find(item => item.id === id);
  if (!task) throw notFound("事项已不可用");
  if (task.done) throw badRequest("请先重新打开事项");
  if (action === "steps") {
    if (!Array.isArray(steps) || steps.length > 12) throw badRequest("每项最多保存 12 个步骤");
    const result = steps.map(step => {
      exact(step, ["title", "done"]);
      if (typeof step.done !== "boolean") throw badRequest("步骤状态无效");
      return { title: line(step.title), done: step.done };
    });
    if (new Set(result.map(step => step.title)).size !== result.length) throw badRequest("同一事项内的步骤请勿重名");
    const count = content.tasks.reduce((sum, item) => sum + (item === task ? 0 : item.steps?.length || 0), 0);
    if (count + result.length > 180) throw badRequest("工作台最多保留 180 个步骤，请先整理");
    if (result.length) task.steps = result;
    else delete task.steps;
  } else if (action === "promoteStep") {
    const step = task.steps?.[index];
    if (!Number.isInteger(index) || !step || step.done) throw badRequest("只能拆出当前未完成的步骤");
    if (content.tasks.length >= 60) throw badRequest("请先整理待办，最多保留 60 项");
    if (tasks.some(other => other.page === task.page && other.due === task.due && other.title === step.title)) {
      throw badRequest("同页同日已有同名待办，请修改步骤名称");
    }
    content.tasks.push({ id: randomUUID(), title: step.title, page: task.page, priority: task.priority, due: task.due, done: false });
    task.steps.splice(index, 1);
    if (!task.steps.length) delete task.steps;
  } else if (action === "follow") {
    if (!valid(day) || !["waiting", "blocked", "review"].includes(kind)) throw badRequest("请选择跟进类型和有效日期");
    task.follow = { day, kind, reason: line(reason), next: line(next), deferrals: task.follow?.deferrals || 0 };
  } else if (action === "deferFollow") {
    if (!task.follow || !valid(day) || day <= task.follow.day) throw badRequest("请选择晚于原跟进日的新日期");
    task.follow = { ...task.follow, day, deferrals: task.follow.deferrals + 1 };
  } else {
    if (!task.follow) throw badRequest("该事项已无待跟进内容");
    delete task.follow;
  }
}

/**
 * @param {object[]} tasks 操作后的本人任务。@param {Set<string>} closed 原先已完成的标识。
 * @returns {void} 仅给本次转为完成的任务记录服务器时刻，重开移除时刻；不推测历史完成日。
 * @throws {Error} 存在未完成步骤或未解决跟进则 400，调用方不会保存部分结果。
 */
function markCompletion(tasks, closed) {
  const finished = tasks.filter(item => item.done && !closed.has(item.id));
  if (finished.some(item => item.follow || item.steps?.some(step => !step.done))) {
    throw badRequest("请先完成各步骤并解决跟进，再完成事项");
  }
  const now = new Date().toISOString();
  for (const task of finished) task.completedAt = now;
  for (const task of tasks) if (!task.done && closed.has(task.id)) delete task.completedAt;
}

module.exports = { progress, markCompletion };
