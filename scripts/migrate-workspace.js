"use strict";

const { readFile } = require("node:fs/promises");
const { pool } = require("../services/workspace-db.service");

/**
 * 运维授权的离线入口，无参数。幂等建立私有工作区，不修改 Parse 类或业务记录。
 * @returns {Promise<void>} 关闭连接。权限不足或数据库故障只报告失败并设置非零退出码。
 */
async function main() {
  try {
    await pool.query(await readFile(require.resolve("../migrations/workspace/001_preferences.sql"), "utf8"));
    await pool.query(await readFile(require.resolve("../migrations/workspace/002_intake.sql"), "utf8"));
    await pool.query(await readFile(require.resolve("../migrations/workspace/003_review.sql"), "utf8"));
    await pool.query(await readFile(require.resolve("../migrations/workspace/004_history.sql"), "utf8"));
    await pool.query(await readFile(require.resolve("../migrations/workspace/005_roles.sql"), "utf8"));
    await pool.query(await readFile(require.resolve("../migrations/workspace/006_access.sql"), "utf8"));
    await pool.query(await readFile(require.resolve("../migrations/workspace/007_threads.sql"), "utf8"));
    console.log("个人工作区迁移完成");
  } catch {
    console.error("个人工作区迁移失败，请检查数据库连接及建表权限");
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
main();
