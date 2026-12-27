"use strict";

const { createHash } = require("node:crypto");
const { badRequest, forbidden, notFound, HttpError } = require("../lib/http-error");
const { pool, conflict } = require("./workspace-db.service");
const { normalize, bundle, translate, compare } = require("./policy-format");

/** @param {string} sql 服务内固定语句。 @param {unknown[]} args 参数。 @returns {Promise<object[]>} 存储错误统一返回 503。 */
async function run(sql, args) {
  try { return (await pool.query(sql, args)).rows; }
  catch { throw new HttpError(503, "POLICY_STORAGE", "无法访问规则历史，请复查迁移与存储"); }
}

/**
 * @param {object} ctx 认证管理员、业务表名与已授权列。 @param {object} data 当前版本与完整目标规则。
 * @param {string} [source] 内部来源。 @param {number|null} [restored] 还原历史版本号。
 * @returns {Promise<object>} 同一 SQL 原子更新规则与新增历史版本；冲突返回 409，失败不会单独写当前版本。
 */
async function savePolicy({ auth, name, columns }, data, source = "editor", restored = null) {
  if (!auth.isAdmin) throw forbidden();
  const rules = normalize(data.rules, columns);
  if (!Number.isSafeInteger(data.revision) || data.revision < 0) throw badRequest("无效版本");
  const args = [auth.companyId, name, JSON.stringify(rules), JSON.stringify(bundle(rules, columns).fields), auth.userId, source, restored];
  const sql = !data.revision ?
    "INSERT INTO admin_workspace.quality_policy(company_id,class_name,rules,revision) VALUES($1,$2,$3,1) ON CONFLICT DO NOTHING" :
    "UPDATE admin_workspace.quality_policy SET rules=$3, revision=revision+1, changed_at=now() WHERE company_id=$1 AND class_name=$2 AND revision=$8";
  if (data.revision) args.push(data.revision);
  const [result] = await run(`WITH written AS (${sql} RETURNING company_id,class_name,revision,rules,changed_at)
    INSERT INTO admin_workspace.policy_history(company_id,class_name,revision,rules,fields,actor,source,restored_from,changed_at)
    SELECT company_id,class_name,revision,rules,$4,$5,$6,$7,changed_at FROM written RETURNING revision,rules`, args);
  if (!result) throw conflict();
  return result;
}

/**
 * @param {object} ctx 当前企业管理员、本表授权列、已保存规则。 @param {object} body historyList、exportPolicy、comparePolicy、applyPolicy。
 * @returns {Promise<object>} 最新 50 个快照或移交差异。仅显式应用才写入，按最新权限、列类型、版本与差异重新计算。
 */
async function transferPolicy({ auth, name, columns, current }, body) {
  if (!auth.isAdmin) throw forbidden();
  const scope = [auth.companyId, name];
  if (body.action === "historyList") {
    const items = await run(`SELECT revision,rules,actor,source,restored_from,changed_at,fields IS NOT NULL AS typed
      FROM admin_workspace.policy_history WHERE company_id=$1 AND class_name=$2 ORDER BY revision DESC LIMIT 50`, scope);
    return { items, current };
  }
  if (body.action === "exportPolicy") {
    if (!current.rules.length) throw badRequest("请先保存非空规则");
    return bundle(current.rules, columns);
  }
  if (body.revision !== current.revision) throw conflict();
  const restore = body.origin === "restore";
  let incoming;
  if (restore) {
    if (!Number.isSafeInteger(body.version) || body.version < 1 || body.mode !== "replace") throw badRequest("请选择有效的历史版本");
    const [prior] = await run("SELECT rules,fields FROM admin_workspace.policy_history WHERE company_id=$1 AND class_name=$2 AND revision=$3",
      [...scope, body.version]);
    if (!prior) throw notFound();
    if (!prior.fields) throw badRequest("升级前没有字段类型快照，请人工核对");
    incoming = translate({ format: "admin-quality-v1", ...prior }, columns, prior.fields.map((field) => field.key));
  } else {
    if (body.origin !== "import") throw badRequest("请选择来源");
    incoming = translate(body.file, columns, body.binding);
    if (!incoming.length) throw badRequest("不能通过空文件清除规则");
  }
  const changes = compare(current.rules, incoming, body.mode, columns);
  const fingerprint = createHash("sha256").update(JSON.stringify([scope, auth.userId, current.revision, columns,
    body.origin, restore ? body.version : 0, body.mode, changes])).digest("hex");
  if (body.action === "comparePolicy") return { changes: changes.changes, changed: changes.changed, fingerprint };
  if (body.action !== "applyPolicy" || !changes.changed || body.fingerprint !== fingerprint) throw conflict();
  return savePolicy({ auth, name, columns }, { rules: changes.rules, revision: current.revision }, body.origin, restore ? body.version : null);
}

module.exports = { savePolicy, transferPolicy };
