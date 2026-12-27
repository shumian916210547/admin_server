"use strict";

const { isTextSelection } = require("./text-selection");
const { randomUUID } = require("node:crypto");
const { badRequest, notFound, HttpError } = require("../lib/http-error");
const { preferences, conflict } = require("./workspace-db.service");
const { businessFields } = require("./parse-data.service");

/** 仅保存可重放的查询标量，不持久化记录、Pointer、令牌、租户、Parse 运算符或页码。 */
const types = ["String", "Boolean", "Number", "Date"];
const reserved = new Set(["operation", "company", "ACL", "authData", "sessionToken", "password", "constructor", "prototype"]);

/** @param {unknown} input 要验证的普通对象。 @param {string[]} keys 允许键。 @returns {void} 多余键或嵌套类型错误抛 400。无副作用。 */
function shape(input, keys) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
    Object.keys(input).some((key) => !keys.includes(key))) throw badRequest("视图内容格式不正确");
}

/** @param {unknown} value 输入标量。 @param {string} type Schema 类型。 @returns {boolean} 判断是否可安全重放，无写入。 */
function valid(value, type) {
  if (type === "Number") return Number.isFinite(value);
  if (type === "Boolean") return typeof value === "boolean";
  if (type === "String") return typeof value === "string" && value.length > 0 && value.length <= 200 && value.isWellFormed() && !value.includes("\0");
  return type === "Date" && typeof value === "string" && /^\d{4}-\d\d-\d\dT/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

/**
 * 验证保存内容或重放已有视图。仅接受当前企业已配置且与物理 Schema 一致的展示列与筛选项。
 * @param {object} input 仅含 where、exact、sort、columns、density、pageSize。
 * @param {object} fields 已授权业务字段映射。
 * @returns {object} 通过时返回原配置，过期字段、不安全条件及超限返回 400，无写入。
 */
function validateView(input, fields) {
  shape(input, ["where", "exact", "sort", "columns", "density", "pageSize"]);
  const { where, exact, sort, columns, density, pageSize } = input;
  const names = Object.keys(fields).filter((key) => /^[A-Za-z][A-Za-z0-9_]*$/.test(key) && !reserved.has(key) &&
    fields[key].editComponent !== "ElInputPassword");
  const filterable = names.filter((key) => fields[key].isFilter && fields[key].editComponent && types.includes(fields[key].type));
  shape(where, filterable);
  shape(exact, Object.keys(where).filter((key) => fields[key].type === "String"));
  if (Object.values(exact).some((v) => v !== true) || Object.keys(where).length > 20 ||
    ![10, 20, 50, 100].includes(pageSize) || !["small", "default", "large"].includes(density) ||
    !Array.isArray(columns) || columns.length < 1 || columns.length > 64 || new Set(columns).size !== columns.length ||
    columns.some((key) => !names.includes(key) || !fields[key].isTable) || Buffer.byteLength(JSON.stringify(input)) > 6000) {
    throw badRequest("请检查显示列、页面大小或视图长度");
  }
  if (sort !== null) {
    shape(sort, ["field", "direction"]);
    if (!columns.includes(sort.field) || !types.includes(fields[sort.field].type) || !["asc", "desc"].includes(sort.direction)) {
      throw badRequest("排序列须可见且支持排序");
    }
  }
  for (const [key, value] of Object.entries(where)) {
    const type = fields[key].type;
    if (valid(value, type)) continue;
    if (type === "String" && !exact[key] && fields[key].editComponent === "ElInput" && isTextSelection(value)) continue;
    if (Array.isArray(value) && value.length === 2 && ["Number", "Date"].includes(type) &&
      value.some((item) => item !== null) && value.every((item) => (type === "Number" && item === null) || valid(item, type)) &&
      (value.includes(null) || value[0] <= value[1])) continue;
    throw badRequest("筛选条件类型、长度或区间无效");
  }
  return input;
}

/**
 * @param {object|undefined} cards 同一私有视图的卡片展示偏好，不改变筛选语义。
 * @param {object} view 已验证视图。 @param {object} fields 当前企业可见字段。
 * @returns {object|undefined} 缺省为标准表格，分组只限展示的短标量列。禁止口令列。
 */
function cardLayout(cards, view, fields) {
  if (cards === undefined) return;
  shape(cards, ["mode", "group", "brief"]);
  const { mode, group, brief } = cards;
  const allowed = group === null || (typeof group === "string" && view.columns.includes(group) &&
    ["String", "Boolean"].includes(fields[group]?.type) && !["ElInputPassword", "RichTextEditor", "ElUpload"].includes(fields[group].editComponent));
  if (!allowed || !["cards", "narrow"].includes(mode) || ![0, 2, 4].includes(brief) ||
      view.columns.some((key) => fields[key].editComponent === "ElInputPassword")) throw badRequest("请检查卡片范围与可见分组列");
  return { mode, group, brief };
}

/** @param {object} item 限本人读取的条件与布局。 @param {object} fields 已授权列。
 * @returns {object|null} 有效定义或空。过期条件和上一版从不返回。非校验错误向外传播。
 */
function replayable(item, fields) {
  if (!item) return null;
  try {
    validateView(item.view, fields);
    if (Object.keys(item.types).some((key) => item.types[key] !== fields[key]?.type)) return null;
    const cards = cardLayout(item.cards, item.view, fields);
    return { view: item.view, ...(cards ? { cards } : {}) };
  } catch (error) {
    if (!(error instanceof HttpError) || error.status !== 400) throw error;
    return null;
  }
}

/** @param {object} item 有效配置。 @returns {object} 只复制查询与布局，避免历史链、默认和固定状态传递。 */
function definition(item) {
  return { view: item.view, types: item.types, cards: item.cards };
}

/**
 * 在每次读取时标记失效视图，禁止返回已移除字段的历史条件。
 * @param {object} snapshot 受公司、账号和表隔离的快照。 @param {object} fields 当前授权元数据。
 * @returns {object} 给本人使用的视图列表，无写入。非验证错误继续上抛。
 */
function present({ revision, content }, fields) {
  const items = (content.items || []).map(item => {
    const active = replayable(item, fields);
    return { id: item.id, name: item.name, ...(active || { stale: true }),
      ...(item.pinned ? { pinned: true } : {}), ...(item.category ? { category: item.category } : {}),
      ...(item.previous ? { previous: replayable(item.previous, fields) ? "ready" : "stale" } : {}) };
  });
  return { revision, defaultId: content.defaultId || null, items, cardLayouts: true, organizer: true };
}

/**
 * 已认证用户的私有业务视图。每次读取和修改先按当前授权、表结构和企业配置检查。
 * @param {object} auth 服务端身份。 @param {string} className 路由表名。
 * @param {object} [command] 省略时只读。包含 revision、action 和对应的 id/name/view，默认项可清空。
 * @returns {Promise<object>} 完整本人快照。输入非法 400，未授权 403，不存在 404，重名或并发 409，数据库不可用 503。
 */
async function tableViews(auth, className, command) {
  const fields = await businessFields(auth, className);
  const scope = "table:" + className;
  const state = await preferences(auth, scope);
  if (command === undefined) return present(state, fields);
  shape(command, ["revision", "action", "id", "name", "view", "cards"]);
  const { revision, action, id, name, view } = command;
  if (revision !== state.revision) throw conflict();
  const items = state.content.items || [];
  let defaultId = state.content.defaultId || null;
  const index = items.findIndex((item) => item.id === id);
  if (action === "create") {
    if (id !== undefined || items.length >= 15) throw badRequest("每张表最多保存 15 个个人视图");
  } else if (index < 0 && !(action === "default" && id === null)) {
    throw notFound("个人视图不存在");
  }
  if (["create", "rename", "copy"].includes(action)) {
    if (typeof name !== "string" || !name.trim() || !name.isWellFormed() || name.length > 36 || /[\x00-\x1f\x7f]/.test(name)) {
      throw badRequest("请输入 1 至 36 字的视图名称");
    }
    if (items.some((item) => (action !== "rename" || item.id !== id) && item.name.toLowerCase() === name.trim().toLowerCase())) {
      throw new HttpError(409, "VIEW_NAME", "该视图名称已使用");
    }
  }
  const item = items[index];
  if (["copy","classify","pin","unpin","restore","forget"].includes(action)) {
    shape(command, ["revision","action","id", ...(["copy","classify"].includes(action) ? ["name"] : [])]);
  }
  if (action === "copy") {
    if (items.length >= 15 || !replayable(item, fields)) throw badRequest("请检查空间与原视图是否可用");
    items.push({ ...definition(item), id: randomUUID(), name: name.trim() });
  } else if (action === "classify") {
    if (typeof name !== "string" || name.length > 20 || !name.isWellFormed() || /[\x00-\x1f\x7f]/.test(name)) {
      throw badRequest("分类最多 20 个字符，留空移出分类");
    }
    if (name.trim()) item.category = name.trim();
    else delete item.category;
  } else if (action === "pin") {
    if (!replayable(item, fields) || items.filter(entry => entry !== item && entry.pinned).length >= 3) throw badRequest("最多固定三个有效视图，请先取消其他固定项");
    item.pinned = true;
  } else if (action === "unpin") {
    delete item.pinned;
  } else if (action === "restore" || action === "forget") {
    if (!item.previous) throw badRequest("没有保留的上次配置");
    if (action === "restore") {
      if (!replayable(item.previous, fields)) throw badRequest("上次配置已失效，请检查字段");
      Object.assign(item, definition(item.previous));
    }
    delete item.previous;
  } else if (action === "create" || action === "replace" || action === "checkpoint") {
    validateView(view, fields);
    const cards = cardLayout(command.cards, view, fields);
    const keys = [...view.columns, ...Object.keys(view.where)];
    const types = Object.fromEntries(keys.map((key) => [key, fields[key].type]));
    if (action === "create") items.push({ id: randomUUID(), name: name.trim(), view, types, cards });
    else {
      if (action === "checkpoint" && replayable(item, fields)) item.previous = definition(item);
      else delete item.previous;
      Object.assign(item, { view, types, cards });
    }
  } else if (action === "rename") {
    items[index].name = name.trim();
  } else if (action === "delete") {
    items.splice(index, 1);
    if (defaultId === id) defaultId = null;
  } else if (action === "default") {
    if (id && present(state, fields).items[index].stale) throw badRequest("请先修复失效视图");
    defaultId = id;
  } else {
    throw badRequest("不支持的个人视图操作");
  }
  if (Buffer.byteLength(JSON.stringify(items)) > 105000) throw badRequest("已超出视图空间，请减少列或清理旧视图");
  return present(await preferences(auth, scope, { revision, content: { items, defaultId } }), fields);
}

module.exports = { tableViews, validateView };
