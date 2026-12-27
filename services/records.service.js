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
  const selected = new Set(ids);
  const result = await queryRecords(auth, { className: name, select: keys, limit: selected.size,
    filters: [{ field: "objectId", operator: "containedIn", value: [...selected] }] }, { count: false });
  const rows = new Map();
  for (const row of result.data) {
    if (!selected.has(row.objectId) || !row.updatedAt) continue;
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

/** @param {unknown} group 分组名称。 @returns {string} 无空名或控制字符的短文本。 */
function groupName(group) {
  if (typeof group !== "string" || !group.trim() || /[\x00-\x1f\x7f]/.test(group) || group.length > 32 || !group.isWellFormed()) throw badRequest("请输入 1 至 32 字的分组名");
  return group.trim();
}

/** @param {unknown} date 空串或业务日。 @returns {string} 存储日历日期，无时区转换。 */
function day(date) {
  if (date === "") return "";
  if (typeof date !== "string" || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date)
    || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) throw badRequest("跟进日无效");
  return date;
}

/** @param {object} item 本人且原行可读的引用。 @param {object} body 操作内容。 @param {string} version 原行当前版本。
 * @returns {void} 只更新个人工作区，不改动核对状态或业务字段。改期需要重新办理。
 */
function follow(item, body, version) {
  if (body.action === "plan") {
    const note = body.note;
    if (typeof note !== "string" || note.length > 240 || !note.isWellFormed() || /[\x00-\x1f\x7f]/.test(note)) throw badRequest("个人备注限 240 字单行文本");
    const date = day(body.due);
    if (date !== (item.due || "")) delete item.done;
    item.note = note.trim();
    item.due = date;
    return;
  }
  if (!item.due || (item.done === version) !== (body.action === "resume")) throw conflict();
  if (body.action === "finish") item.done = version;
  else delete item.done;
}

/**
 * @param {object} ctx 当前表和真实身份。 @param {object} body 单项或批量请求。 @param {object[]} items 本人已有引用。
 * @returns {Promise<void>} 单次按原行查询，所有输入与当前行一致才组装新增引用。上层统一按偏好版本写入。
 */
async function capture(ctx, body, items) {
  const list = body.action === "pin" ? [body] : body.rows;
  if (!Array.isArray(list) || !list.length || list.length > 20) throw badRequest("一次请选择 1 至 20 行");
  if (items.length + list.length > 60) throw badRequest("本表最多 60 项，请先移除旧记录");
  const group = groupName(body.group);
  const ids = list.map((row) => identifier(row?.rowId));
  if (new Set(ids).size !== ids.length) throw badRequest("本次有重复行");
  const actual = await visible(ctx, ids);
  const add = ids.map((rowId, index) => {
    const row = actual.get(rowId);
    if (!row) throw notFound();
    if (list[index].version !== row.version) throw conflict();
    if (items.some((entry) => entry.rowId === rowId && entry.org === row.org)) throw badRequest("已在记录夹，请直接调整分组");
    return { id: randomUUID(), group, rowId, org: row.org, seen: row.version };
  });
  items.unshift(...add);
}

/** @param {object} ctx 已认证范围。 @param {object} body 预览过的选择。 @param {object[]} items 本人偏好。
 * @returns {Promise<void>} 对当前可读的同组织引用逐一核验版本。清理仅允许仍失效的引用，选中项条件不符时整批不保存。
 */
async function organize(ctx, body, items) {
  const list = body.rows;
  if (!Array.isArray(list) || !list.length || list.length > 60) throw badRequest("请选择记录夹中的条目");
  const target = list.map((input) => items.find((item) => item.id === input?.id));
  if (target.includes(undefined)) throw notFound();
  if (new Set(target).size !== list.length) throw badRequest("选择不能重复");
  const actual = await visible(ctx, target.map((item) => item.rowId));
  const remove = body.action === "clean";
  const group = body.action === "regroup" ? groupName(body.group) : "";
  for (const [index, item] of target.entries()) {
    const row = actual.get(item.rowId);
    const available = row && row.org === item.org;
    if (remove) {
      if (available) throw conflict();
      items.splice(items.indexOf(item), 1);
    } else {
      if (!available) throw notFound();
      if (list[index].version !== row.version) throw conflict();
      if (group) item.group = group;
      else {
        if (item.seen === row.version) throw conflict();
        item.seen = row.version;
      }
    }
  }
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
        note: item.note || "", due: item.due || "", finished: Boolean(item.due && item.done === row.version),
        reopened: Boolean(item.due && item.done && item.done !== row.version),
        version: row.version, changed: item.seen !== row.version, values: row.values };
    });
    return { revision: saved.revision, tracking: true, columns, entries };
  }
  if (body.revision !== saved.revision) throw conflict();
  if (["pin", "capture"].includes(body.action)) await capture(ctx, body, items);
  else if (["clean", "regroup", "acknowledge"].includes(body.action)) await organize(ctx, body, items);
  else {
    const item = items.find((entry) => entry.id === body.id);
    if (!item) throw notFound();
    if (body.action === "unpin") items.splice(items.indexOf(item), 1);
    else {
      const row = (await visible(ctx, [item.rowId])).get(item.rowId);
      if (!row || row.org !== item.org) throw notFound();
      if (body.version !== row.version) throw conflict();
      if (body.action === "seen") item.seen = row.version;
      else if (body.action === "move") item.group = groupName(body.group);
      else follow(item, body, row.version);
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
 * @param {object} ctx 已复核的企业、查询权限、可见业务表及标量列。
 * @param {object} body 最近二十次保存的标识与标准 UTC 版本，同一记录可有多次保存。
 * @returns {Promise<object>} 一次去重读取，按输入顺序只报告版本关系。仅单项主动查看时返回选列现值。
 * 标识不可读或已删除统一 unavailable，不返回原行标识、组织、作者或时间。不写入记录夹。
 */
async function savedRows(ctx, body) {
  const { rows } = body;
  if (Object.keys(body).some(key => !["action", "rows", "className", "keys"].includes(key)) ||
      !Array.isArray(rows) || !rows.length || rows.length > 20 || (ctx.columns.length && rows.length !== 1)) {
    throw badRequest("请选择至多二十次保存，查看现值时请选择一条");
  }
  const ids = rows.map(item => {
    const id = identifier(item?.id);
    const value = item.version;
    if (Object.keys(item).length !== 2 || typeof value !== "string" || value.length !== 24 ||
        !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) throw badRequest("保存版本无效");
    return id;
  });
  const current = await visible(ctx, [...new Set(ids)]);
  const states = rows.map(({ id, version }) => {
    const record = current.get(id);
    return !record ? "unavailable" : record.version === version ? "same" : "changed";
  });
  if (ctx.columns.length && current.has(ids[0])) return { states, values: current.get(ids[0]).values };
  return { states };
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
  if (action === "savedRows") return savedRows(ctx, body);
  if (["folder", "pin", "unpin", "move", "seen", "capture", "plan", "finish", "resume", "regroup", "acknowledge", "clean"].includes(action)) return folder(ctx, body);
  if (["policy", "toggle"].includes(action)) return threads(ctx, body);
  if (action === "digest") {
    if (!Array.isArray(body.ids) || !body.ids.length || body.ids.length > 100 ||
        new Set(body.ids).size !== body.ids.length) throw badRequest("请选择本页 1 到 100 条不同记录");
    const sources = await visible({ ...ctx, columns: [] }, body.ids.map(identifier));
    return threads(ctx, body, sources);
  }
  if (!["readThread", "unreadThread", "discussion", "post", "redact", "resolve", "reopen"].includes(action)) throw badRequest("未知操作");
  const id = identifier(body.rowId);
  const row = (await visible({ ...ctx, columns: [] }, [id])).get(id);
  if (!row) throw notFound("记录已不可用");
  return threads(ctx, body, row);
}
module.exports = { records };
