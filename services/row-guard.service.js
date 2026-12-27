"use strict";

const { pool } = require("./workspace-db.service");
const { HttpError } = require("../lib/http-error");

/**
 * 串行化同一企业业务行的通用修改和删除，包括旧客户端。只在 BFF 持有 PostgreSQL
 * 事务级互斥锁，Parse 仍自行提交。锁冲突立即返回，避免占用连接排队等同一行。
 * @param {object} auth 已通过操作授权的会话。
 * @param {string} className 已验证的业务类名。
 * @param {string} id 业务行标识，实际行仍须按组织与企业重新读取。
 * @param {Function} action 接收锁状态断言的异步回调，读范围、核对版本后写入。
 * @returns {Promise<unknown>} 透传结果及业务异常。锁不可用返回 409 或 503，不尝试无锁写入。
 */
async function guardRow(auth, className, id, action) {
  let client;
  let locked;
  let lost = false;
  /** @returns {void} 在连接被借出期间处理数据库断开事件，防止进程因未捕获事件退出。 */
  function disconnected() { lost = true; }
  /** @returns {void} 已知连接断开时禁止继续提交后续写入。 */
  function ensureHeld() {
    if (lost) throw new HttpError(503, "ROW_UNAVAILABLE", "记录锁已丢失，请重新核对");
  }
  try {
    client = await pool.connect();
    client.on("error", disconnected);
    await client.query("BEGIN");
    locked = await tryRowLock(client, auth, className, id);
  } catch {
    client?.off("error", disconnected);
    client?.release(true);
    throw new HttpError(503, "ROW_UNAVAILABLE", "暂时无法核对记录，请稍后重试");
  }
  try {
    if (!locked) throw new HttpError(409, "ROW_BUSY", "该行正在保存，请稍后重新核对");
    return await action(ensureHeld);
  } finally {
    // SQL 只用来持锁。释放失败须丢弃连接，不能把成功的 Parse 写入报告为失败而诱发重复提交。
    let discard = false;
    try { await client.query("ROLLBACK"); } catch { discard = true; }
    client.off("error", disconnected);
    client.release(discard || lost);
  }
}

/**
 * @param {object} client 调用方持有的事务连接。 @param {object} auth 已授权会话。
 * @param {string} className 业务表。 @param {string} id 行标识。
 * @returns {Promise<boolean>} 编辑、删除与送审、同意共用同一行锁，事务结束时自动释放。
 */
async function tryRowLock(client, auth, className, id) {
  const result = await client.query("SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS locked", [
    JSON.stringify(["business", auth.companyId, className, id]),
  ]);
  return result.rows[0].locked;
}

module.exports = { guardRow, tryRowLock };
