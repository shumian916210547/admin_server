"use strict";

const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { badRequest, forbidden, notFound } = require("../lib/http-error");
const { checkDraftFields } = require("./parse-data.service");
const { preferences, conflict } = require("./workspace-db.service");

const scope = "schema-library:v1";
// 仅存标量建模定义，不接受动态组件、默认值、脚本或路由。禁用 PostgreSQL JSON 无法持久化的文本。
const keys = ["key", "label", "type", "show", "search"];
const invalid = /[\x00-\x1f\x7f]/;

/** @param {unknown} fields 输入定义。@returns {object[]} 1–32 个唯一字段，格式错抛 400，绝不写业务表。 */
function validated(fields) {
  if (!Array.isArray(fields) || !fields.length || fields.length > 32) throw badRequest("请提供 1 至 32 个模板字段");
  const issues = [];
  checkDraftFields(fields, issues, []);
  if (issues.length) throw badRequest(issues[0]);
  if (fields.some((field) => !field.label.isWellFormed() || invalid.test(field.label) ||
    Object.keys(field).some((key) => !keys.includes(key)))) throw badRequest("字段含无效文字或不支持的选项");
  return fields;
}

/**
 * @param {object} auth authenticate 生成的实时身份。@param {object} input list 只读。create、update、restore、remove 按快照版本处理。
 * @returns {Promise<object>} 本企业本管理员的私人模板、上一版和目录版本。写冲突 409，越权 403，未知项 404。
 * 不读取真实业务行。恢复仅交换两版字段，不会修改已建的物理表。
 */
async function schemaLibrary(auth, input) {
  if (!auth.isAdmin) throw forbidden();
  const { action, revision, fields, label, id } = input || {};
  const options = { list: [], create: ["revision", "label", "fields"], update: ["revision", "id", "fields"],
    restore: ["revision", "id"], remove: ["revision", "id"] };
  if (typeof action !== "string" || !Object.hasOwn(options, action) ||
      Object.keys(input).some((key) => key !== "action" && !options[action].includes(key))) throw badRequest("未知的模板操作或字段");
  const saved = await preferences(auth, scope);
  const items = saved.content.items || [];
  if (action === "list") return { items, revision: saved.revision };
  if (revision !== saved.revision) throw conflict();
  const at = new Date().toISOString();
  if (action === "create") {
    if (typeof label !== "string" || !label.trim() || label.length > 36 || !label.isWellFormed() || invalid.test(label) ||
        items.some((v) => v.label.toLowerCase() === label.trim().toLowerCase())) throw badRequest("请填写 1 至 36 字且不重复的模板名称");
    if (items.length >= 6) throw badRequest("每位管理员最多保存六个私人模板");
    items.push({ id: randomUUID(), label: label.trim(), fields: validated(fields), at });
  } else {
    const index = items.findIndex((v) => v.id === id);
    if (index < 0) throw notFound();
    const item = items[index];
    if (action === "remove") items.splice(index, 1);
    else {
      const next = validated(action === "update" ? fields : item.previous);
      if (isDeepStrictEqual(next, item.fields)) throw badRequest("模板内容没有变化");
      items[index] = { ...item, fields: next, previous: item.fields, at };
    }
  }
  // 为 jsonb 序列化后的空格和结构预留余量，低于工作区 128 KiB 约束。
  if (Buffer.byteLength(JSON.stringify(items)) > 90000) throw badRequest("模板内容过大，请减少字段");
  const updated = await preferences(auth, scope, { revision, content: { items } });
  return { revision: updated.revision, items: updated.content.items };
}
module.exports = { schemaLibrary };
