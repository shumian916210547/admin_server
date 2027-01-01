"use strict";

const { Pool } = require("pg");
const { config } = require("../config/env");
const { HttpError } = require("../lib/http-error");
const logger = require("../lib/logger");

const pool = new Pool({
  connectionString: config.parse.databaseUri, max: 3,
  connectionTimeoutMillis: 2500, statement_timeout: 3000, idleTimeoutMillis: 15000,
});

/** 空闲连接中断，无需身份。@param {Error} error 原始异常，不记录凭据。 @returns {void} 仅记录脱敏事件。 */
function disconnected(error) {
  logger.warn("workspace.database_disconnected", { reconnectOnNextRequest: true });
}
pool.on("error", disconnected);

/** @returns {HttpError} 无参数，生成不含连接信息的版本冲突错误，无写入。 */
function conflict() {
  return new HttpError(409, "WORKSPACE_CONFLICT", "其他窗口已修改，请刷新后再试");
}

/**
 * 仅供已完成领域授权的服务调用，使用认证上下文和固定参数化查询。首次写入只接受版本 0。
 * @param {{companyId:string,userId:string}} auth 必填，来自 authenticate。
 * @param {string} scope 必填，调用方构造的业务范围，不接收客户端指定的身份。
 * @param {{revision:number,content:object}} [change] 省略时只读，否则原子比较更新。
 * @param {import("pg").PoolClient|import("pg").Pool} [db] 已授权的内部事务连接或共享连接池，不接受请求参数。
 * @returns {Promise<{revision:number,content:object}>} 最新快照。并发写入返回 409，迁移缺失或数据库故障返回 503。
 */
async function preferences(auth, scope, change, db = pool) {
  const args = [auth.companyId, auth.userId, scope];
  const where = "company_id=$1 AND user_id=$2 AND scope=$3";
  let sql = `SELECT revision, content FROM admin_workspace.preferences WHERE ${where}`;
  if (change) {
    args.push(JSON.stringify(change.content));
    if (change.revision === 0) {
      sql = `INSERT INTO admin_workspace.preferences(company_id,user_id,scope,content,revision)
        VALUES($1,$2,$3,$4,1) ON CONFLICT DO NOTHING RETURNING revision,content`;
    } else {
      args.push(change.revision);
      sql = `UPDATE admin_workspace.preferences SET content=$4, revision=revision+1, updated_at=now()
        WHERE ${where} AND revision=$5 RETURNING revision,content`;
    }
  }
  try {
    const { rows } = await db.query(sql, args);
    if (change && !rows.length) throw conflict();
    return rows[0] || { revision: 0, content: {} };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    // PostgreSQL 对 JSONB 文本按实际字节限制，不能用前端字符数提前截断。
    if (change && scope === "desk" && error.code === "23514" && error.constraint === "preferences_content_check") {
      throw new HttpError(422, "DESK_FULL", "个人工作台容量已满，请先整理不再使用的事项或模板");
    }
    throw new HttpError(503, "WORKSPACE_UNAVAILABLE", "个人工作区暂不可用，请检查迁移和数据库连接");
  }
}

module.exports = { pool, preferences, conflict };
