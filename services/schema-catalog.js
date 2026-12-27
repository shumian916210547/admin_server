"use strict";
const { HttpError } = require("../lib/http-error");
const sensitive = /password|passwd|secret|token|authdata|privatekey|credential|apikey/i;
const hidden = new Set(["company","organization","createdAt","updatedAt","objectId","operation","ACL","prototype","constructor"]);
const identifier = /^[A-Za-z][A-Za-z0-9_]{0,95}$/;
const kinds = new Set(["Boolean","Date","String","Number","Array","Object","Pointer","Relation","GeoPoint","Polygon","File"]);

/** @param {unknown} input 来自元数据的短名称。 @returns {string} 不接收对象、控制符或超长名称。 */
function title(input) {
  return typeof input === "string" && input.length <= 80 && !/[\x00-\x1f\x7f]/.test(input) ? input.trim() : "";
}

/** @returns {never} 不生成静默截断的跨表结论。 */
function tooLarge() {
  throw new HttpError(422,"CATALOG_LIMIT","超过清单上限（500 份配置或 4000 个字段），请按单表核对");
}

/**
 * @param {object[]} rows 本企业受控 Schema 查询。 @param {object[]} physical 服务端物理目录。
 * @param {Set<string>} blocked 平台及内部表。 @returns {object} 只投影受支持、已声明的业务字段。
 * 关联目标须在当前可见目录且与物理结构一致。缺失或歧义只计数。绝不输出默认值、组件选项或物理独有字段。
 */
function buildCatalog(rows,physical,blocked) {
  if (rows.length > 500) tooLarge();
  const definitions = new Map(physical.map(row => [row.className,row.fields]));
  const local = new Map();
  for (const row of rows) {
    const key = row.get("name");
    if (typeof key !== "string" || !identifier.test(key) || blocked.has(key) || hidden.has(key)) continue;
    local.set(key, local.has(key) ? null : row);
  }
  const tables = new Map();
  let skipped = 0, count = 0;
  for (const [key,row] of local) {
    const fields = row?.get("fields");
    const owner = definitions.get(key)?.company;
    if (!fields || typeof fields !== "object" || Array.isArray(fields) || owner?.type !== "Pointer" || owner.targetClass !== "Company") {
      skipped++;
      continue;
    }
    tables.set(key,{ key, label:title(row.get("nickName")), fields:[] });
  }
  for (const table of tables.values()) {
    const config = local.get(table.key).get("fields");
    const real = definitions.get(table.key);
    for (const key of Object.keys(config).sort()) {
      if (++count > 4000) tooLarge();
      const field = config[key];
      if (hidden.has(key) || sensitive.test(key) || !identifier.test(key) ||
          field?.editComponent === "ElInputPassword" || field?.componentOption?.showPassword) continue;
      const def = Object.hasOwn(real,key) ? real[key] : null;
      if (!field || !kinds.has(field.type) || field.type !== def?.type) { skipped++; continue; }
      const column = {
        key, label:title(field.chineseName), type:def.type, listed:field.isTable === true,
        search:field.isFilter === true, required:field.required === true, disabled:field.componentOption?.disabled === true,
      };
      if (["Pointer","Relation"].includes(def.type)) {
        if (!tables.has(def.targetClass) || def.targetClass !== field.targetClass) { skipped++; continue; }
        column.target = def.targetClass;
      }
      table.fields.push(column);
    }
  }
  return { tables:[...tables.values()].sort((a,b) => a.key.localeCompare(b.key,"en")), skipped };
}
module.exports = { buildCatalog };
