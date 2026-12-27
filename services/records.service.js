"use strict";
const { randomUUID } = require("node:crypto");
const { badRequest, notFound } = require("../lib/http-error");
const { businessFields, queryRecords, isOrganizationScopedClass, objectId } = require("./parse-data.service");
const { columnsOf } = require("./intake-rules");
const { conflict, preferences } = require("./workspace-db.service");
const { threads } = require("./threads.service");

/** @param {object} ctx 限定表、身份和列。 @param {string[]} ids 当前需要查看的行。
 * @returns {Promise<Map>} 每次按现行租户、组织、页面权限批量读取。只向调用方传递可见标量，不写业务值副本。
 */
async function visible(ctx, ids) {
  if (!ids.length) return new Map();
  const { auth, name, columns } = ctx;
  const scoped = await isOrganizationScopedClass(name);
  const keys = ["updatedAt", ...columns.map((item) => item.key)];
  if (scoped) keys.push("organization");
  const result = await queryRecords(auth, { className: name, select: keys, limit: 60,
    filters: [{ field: "objectId", operator: "containedIn", value: [...new Set(ids)] }] });
  const rows = new Map();
  for (const row of result.data) {
    if (!ids.includes(row.objectId) || !row.updatedAt) continue;
    const org = scoped ? objectId(row.organization) : "unscoped";
    if (scoped && !org) continue;
    const values = columns.map(({ key, type }) => {
      const raw = type === "Date" ? row[key]?.iso : row[key];
      if (!["number", "string", "boolean"].includes(typeof raw)) return { text: null };
      const text = String(raw);
      return { text: text.slice(0, 256), partial: text.length > 256 };
    });
    rows.set(row.objectId, { version: row.updatedAt, org: scoped ? "org:" + org : org, values });
  }
  return rows;
}

/** @param {object} ctx 认证身份与表。 @param {object} body 单条新增、移动、确认、移除或读取。
 * @returns {Promise<object>} 记录夹按本人、企业和业务表隔离。不可读项只给随机的删除标识，无历史组织、行 ID 和分组。
 */
async function folder(ctx, body) {
  const { auth, name, columns } = ctx;
  const scope = "folder:" + name;
  const saved = await preferences(auth, scope);
  const items = saved.content.items || [];
  if (body.action === "folder") {
    const actual = await visible(ctx, items.map((item) => item.rowId));
    const entries = items.map((item) => {
      const row = actual.get(item.rowId);
      if (!row || row.org !== item.org) return { id: item.id, unavailable: true };
      return { id: item.id, group: item.group, rowId: item.rowId, seen: item.seen,
        version: row.version, changed: item.seen !== row.version, values: row.values };
    });
    return { revision: saved.revision, columns, entries };
  }
  if (body.revision !== saved.revision) throw conflict();
  const item = items.find((entry) => entry.id === body.id);
  if (body.action !== "pin" && !item) throw notFound();
  if (body.action === "unpin") items.splice(items.indexOf(item), 1);
  else {
    const rowId = body.action === "pin" ? identifier(body.rowId) : item.rowId;
    const row = (await visible(ctx, [rowId])).get(rowId);
    if (!row || (body.action !== "pin" && row.org !== item.org)) throw notFound();
    if (body.version !== row.version) throw conflict();
    if (body.action === "seen") item.seen = row.version;
    else {
      const group = body.group;
      if (typeof group !== "string" || !group.trim() || /[\x00-\x1f\x7f]/.test(group) || group.length > 32) throw badRequest("请输入 1 至 32 字的分组名");
      if (body.action === "move") item.group = group.trim();
      else {
        if (items.length >= 60) throw badRequest("本表最多 60 项，请先移除旧记录");
        if (items.some((other) => other.rowId === rowId && other.org === row.org)) throw badRequest("已在记录夹，请直接调整分组");
        items.unshift({ id: randomUUID(), group: group.trim(), rowId, org: row.org, seen: row.version });
      }
    }
  }
  const updated = await preferences(auth, scope, { revision: saved.revision, content: { items } });
  return { revision: updated.revision };
}

/** @param {unknown} id 业务行号。 @returns {string} 严格单一记录标识。 */
function identifier(id) {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw badRequest("请从业务页选择记录");
  return id;
}

/**
 * @param {object} auth 真实会话。 @param {object} body 表名、选择的可见列与操作。
 * @returns {Promise<object>} 仅允许已配置的业务表。个人分组与逐行讨论分别持久化，不共享用户偏好。
 */
async function records(auth, body) {
  const { className: name, action, keys = [] } = body || {};
  const fields = await businessFields(auth, name);
  const eligible = columnsOf(fields);
  if (!Array.isArray(keys) || keys.length > 12 || new Set(keys).size !== keys.length) throw badRequest("请选择不超过 12 个比较字段");
  const columns = keys.map((key) => eligible.find((col) => col.key === key));
  if (columns.some((col) => !col)) throw badRequest("只能查看配置好的业务标量列");
  const ctx = { auth, name, columns };
  if (["folder", "pin", "unpin", "move", "seen"].includes(action)) return folder(ctx, body);
  if (["policy", "toggle"].includes(action)) return threads(ctx, body);
  if (!["discussion", "post", "redact", "resolve", "reopen"].includes(action)) throw badRequest("未知操作");
  const id = identifier(body.rowId);
  const row = (await visible(ctx, [id])).get(id);
  if (!row) throw notFound("记录已不可用");
  return threads(ctx, body, row);
}
module.exports = { records };
