"use strict";
const { randomUUID } = require("node:crypto");
const { HttpError, badRequest, forbidden, notFound } = require("../lib/http-error");
const { conflict, pool } = require("./workspace-db.service");

/** @param {Function} task 锁定策略与单一组织下的一行讨论，参数均绑定。
 * @returns {Promise<object>} 原子更新，连接、存储与竞争失败不返回底层错误。
 */
async function transact(task) {
  let db;
  try {
    db = await pool.connect();
    await db.query("BEGIN");
    const result = await task(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    if (db) await db.query("ROLLBACK").catch(() => {});
    if (error instanceof HttpError) throw error;
    if (error.code === "23505") throw conflict();
    throw new HttpError(503, "THREADS_STORE", "暂时无法打开讨论，请检查迁移并重新载入");
  } finally { db?.release(); }
}

/**
 * @param {object} auth 本企业实际身份。 @param {object} state 已锁定的当前讨论。 @param {object} body 修改请求，含客户端所见版本。
 * @returns {void} 只变更内存中的本行讨论。收起讨论后仍允许作者撤回，撤回不保留旧正文。
 */
function edit(auth, state, body) {
  if (body.revision !== state.revision) throw conflict();
  const { action, text, id } = body;
  if (action === "post") {
    if (state.closed) throw forbidden("讨论已结清");
    if (state.posts.length >= 100) throw badRequest("本行已达 100 条上限");
    if (typeof text !== "string" || !text.trim() || text.length > 400 || /[\x00-\x1f\x7f]/.test(text)) throw badRequest("请填写 1 到 400 字的单行留言");
    state.posts.push({ id: randomUUID(), author: auth.userId, at: new Date().toISOString(), text: text.trim(), version: body.version });
  } else if (action === "redact") {
    const post = state.posts.find((item) => item.id === id);
    if (!post || post.removed) throw notFound();
    if (post.author !== auth.userId && !auth.isAdmin) throw forbidden();
    delete post.text;
    post.removed = new Date().toISOString();
    post.removedBy = auth.userId;
  } else {
    if (!auth.isAdmin) throw forbidden();
    if (!state.posts.length || state.closed === (action === "resolve")) throw conflict();
    state.closed = action === "resolve";
  }
}

/**
 * @param {object} ctx 已授权业务表与企业。 @param {object} body 策略或本行讨论动作。
 * @param {object} [source] 按真实业务查询得到的当前行。 @returns {Promise<object>} 默认关闭，企业内按组织分离讨论，关闭时隐藏原文，重新启用同范围可见。
 */
async function threads({ auth, name }, body, source) {
  const { action } = body;
  const table = [auth.companyId, name];
  return transact(async (db) => {
    if (action === "toggle") {
      if (!auth.isAdmin) throw forbidden();
      if (typeof body.enabled !== "boolean" || !Number.isInteger(body.revision) || body.revision < 0) throw badRequest("请刷新讨论设置");
      const params = [...table, body.enabled, auth.userId];
      let sql = "INSERT INTO admin_workspace.thread_policy(company_id,class_name,enabled,actor,revision) VALUES($1,$2,$3,$4,1)";
      if (body.revision) {
        sql = "UPDATE admin_workspace.thread_policy SET enabled=$3,actor=$4,updated_at=now(),revision=revision+1 WHERE company_id=$1 AND class_name=$2 AND revision=$5";
        params.push(body.revision);
      }
      const result = await db.query(sql + " RETURNING enabled,revision", params);
      if (!result.rowCount) throw conflict();
      return result.rows[0];
    }
    const policy = (await db.query("SELECT enabled,revision FROM admin_workspace.thread_policy WHERE company_id=$1 AND class_name=$2 FOR SHARE", table))
      .rows[0] || { enabled: false, revision: 0 };
    if (action === "policy") return { ...policy, admin: auth.isAdmin };
    if (!policy.enabled) throw forbidden("本表未启用讨论");
    if (body.policy !== policy.revision) throw conflict();
    const scope = [...table, body.rowId, source.org];
    const where = " WHERE company_id=$1 AND class_name=$2 AND row_id=$3 AND org_key=$4";
    const saved = (await db.query("SELECT posts,closed,revision FROM admin_workspace.record_thread" + where +
      (action === "discussion" ? "" : " FOR UPDATE"), scope)).rows[0] || { posts: [], closed: false, revision: 0 };
    if (action === "discussion") {
      return { ...saved, version: source.version, posts: saved.posts.map((item) => ({ ...item, mine: item.author === auth.userId })) };
    }
    if (body.version !== source.version) throw conflict();
    edit(auth, saved, body);
    const write = saved.revision ?
      "UPDATE admin_workspace.record_thread SET posts=$5,closed=$6,changed_by=$7,updated_at=now(),revision=revision+1" + where :
      "INSERT INTO admin_workspace.record_thread(company_id,class_name,row_id,org_key,posts,closed,changed_by,revision) VALUES($1,$2,$3,$4,$5,$6,$7,1)";
    const result = await db.query(write + " RETURNING revision", [...scope, JSON.stringify(saved.posts), saved.closed, auth.userId]);
    return result.rows[0];
  });
}
module.exports = { threads };
