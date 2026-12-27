"use strict";

const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { badRequest, notFound } = require("../lib/http-error");
const { businessFields } = require("./parse-data.service");
const { preferences, conflict } = require("./workspace-db.service");

const modes = { list: [], create: ["label","format","columns","revision"], replace: ["id","format","columns","revision"], remove: ["id","revision"] };
const properties = ["key","type","title","mask","required","identity"];
/** @param {unknown} text 可见名称或列标题。 @param {number} max UTF-16 长度。 @returns {boolean} 拒绝控制字符和无效 Unicode。 */
function validText(text, max) {
  return typeof text === "string" && text.length <= max && !!text.trim() && text.isWellFormed() &&
    !/[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(text);
}
/** @param {object} fields 当前真实授权字段。 @param {object} item 仅列配置和交付格式。 @returns {boolean} 不接受字段外内容、指针、无效角色或已失效配置。 */
function usable(fields, item) {
  const { columns, format } = item;
  if (!["csv", "json", "checklist"].includes(format) ||
      !Array.isArray(columns) || !columns.length || columns.length > 32) return false;
  const names = new Set(), keys = new Set();
  let identities = 0;
  for (const col of columns) {
    if (!col || typeof col !== "object" || Object.keys(col).some((key) => !properties.includes(key)) ||
        typeof col.key !== "string" || !Object.hasOwn(fields, col.key) ||
        ["company","ACL","password","sessionToken","authData","operation","constructor","prototype","__proto__"].includes(col.key) ||
        !validText(col.title, 80) || keys.has(col.key) || names.has(col.title.trim()) ||
        [col.mask, col.required, col.identity].some((value) => typeof value !== "boolean")) return false;
    const field = fields[col.key];
    if (!field.isTable || field.type !== col.type || !["String", "Number", "Boolean", "Date"].includes(field.type) ||
        ["ElInputPassword", "ElUpload", "RichTextEditor"].includes(field.editComponent)) return false;
    if (col.identity) identities++;
    names.add(col.title.trim());
    keys.add(col.key);
  }
  return identities <= 3;
}
/**
 * @param {object} auth 本次已认证的企业会话。 @param {object} body 表名、动作、版本和私人交接定义。
 * @returns {Promise<object>} 每人每表至多六个方案。授权丢失拒读，隐藏或改型时只返回方案名、标识和失效标志。
 * 仅写工作区本人偏好，无行内容、检索词或权限变更。冲突 409，配置错误 400，目标不存在 404。
 */
async function presets(auth, body) {
  const { className, action, revision, id, label, format, columns } = body || {};
  if (typeof action !== "string" || !Object.hasOwn(modes, action) ||
    Object.keys(body).some((key) => !["action","className", ...modes[action]].includes(key))) throw badRequest("交接方案参数无效");
  const fields = await businessFields(auth, className);
  const scope = "delivery." + className;
  const prior = await preferences(auth, scope);
  const items = prior.content.items || [];
  let version = prior.revision;
  if (action !== "list") {
    if (revision !== version) throw conflict();
    const index = items.findIndex((item) => item.id === id);
    if (action !== "create" && index === -1) throw notFound("交接方案不存在");
    if (action === "remove") items.splice(index, 1);
    else {
      if (!usable(fields, body)) throw badRequest("请检查方案列、输出标题和标识，限 1 至 32 个可见基础列、最多三列组合标识");
      if (action === "create") {
        if (items.length >= 6 || !validText(label, 36) || items.some((item) => item.label.toLowerCase() === label.trim().toLowerCase())) {
          throw badRequest("限六个私人方案，名称须为 1 至 36 字且不重复");
        }
        items.push({ id: randomUUID(), label: label.trim(), format, columns });
      } else {
        const updated = { ...items[index], format, columns };
        if (isDeepStrictEqual(updated, items[index])) throw badRequest("方案内容没有变化");
        items[index] = updated;
      }
    }
    if (Buffer.byteLength(JSON.stringify(items)) > 90000) throw badRequest("方案过大，请缩短标题或减少列");
    version = (await preferences(auth, scope, { revision, content: { items } })).revision;
  }
  return { revision: version, items: items.map((item) => usable(fields, item) ? item : { id: item.id, label: item.label, stale: true }) };
}
module.exports = { presets };
