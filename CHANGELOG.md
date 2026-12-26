# 版本说明

## 1.1.0（2026-12-26，PST）

配套前端：`vue_admin` 0.2.0。联合版本说明，未执行生产部署。

### 功能与修复

- 新增匿名 `/api/readiness`，内部 Parse 限时探测，响应 200/503、无内部细节，支持缓存与重试；存活检查保持原有行为。
- 登录与会话恢复的 `data.sessionExpiresAt` 返回最近签发 JWT 的 ISO UTC 到期时间，滑动续期行为不变；旧前端可忽略此新增字段。
- 改进认证 Cookie 解析、JWT 声明和 CSRF 校验；无效或重复认证 Cookie 拒绝，未授权写操作不放行。
- 请求 ID、CORS、no-store、HTTP 错误映射及上传/下载异常处理增强；单文件 multipart 限制额外字段 16 个、每字段 64 KiB、总 part 数 18。
- 修复已知生产依赖漏洞，移除未使用 nodemon 开发依赖（继续使用 Node `--watch`）。

- 协同导入在文档行锁中复核授权版本，过期时返回 409。已获授权的编辑者导入归档文档稳定返回 409，未授权请求仍拒绝。
- 增加可显式要求的合成视频及 Chromium 验收、临时数据库连接排空和全依赖审计。CI 的 Actions 使用 Node 24，应用测试使用 Node 20。

### 升级指南

1. 备份 PostgreSQL、受控文件存储及现用版本配置。保留原 Cookie 名、认证密钥、CORS、内部 Parse 地址和上传大小配置；不迁移真实秘密到客户端。无新增业务 Schema 或数据库迁移要求。
2. 执行 `npm ci`、`npm run check`、`npm run security:check`、`npm run test:http`、`npm run test:regression`、`npm run audit:prod`，在隔离环境构建配套前端并运行 `npm run test:integration`。
3. 先升级后端，观察 `/healthz` 和 `/api/readiness`（后者仅验证基础 Parse 服务，不代表所有业务可用），确认认证、写操作 CSRF、文件 MIME/大小/字段数及旧前端兼容，再升级前端。
4. 对重复/无效认证 Cookie 用户清除旧站点 Cookie 后重新登录；非标准超量 multipart 客户端需减少字段，不能禁用限制。回滚应用版本和配置，不盲目恢复数据库；如已产生新业务写入，应先保留数据并评估兼容。

实体摄像头、ONLYOFFICE 部署集成需要独立验收，不能以普通 API/浏览器回归代替。

### 兼容与恢复

| 组合 | 行为 |
| --- | --- |
| admin_server 1.1.0 + vue_admin 0.2.0 | 推荐组合，先升级服务端，再切换静态文件。用真实登录、CSV 下载、健康探测和会话退出复核。 |
| 旧页面 + 1.1.0 | 继续使用原 Cookie 和 CSRF 流程。新响应字段可以忽略，重复 Cookie 需清理后重新登录。 |
| 0.2.0 + 缺少 readiness 的旧后端 | 健康卡提示旧版不支持。回滚时先恢复旧静态文件。 |

已有 0.2.0/1.1.0 候选环境没有新增数据迁移。新建环境须配置数据库，执行 `npm run migrate:collab` 与 `npm run migrate:camera`。升级前保存 PostgreSQL 可恢复备份、文件目录、旧配置和两仓构建，先在隔离环境验证，回滚应用时保留新增业务数据。实体摄像头、现场容量和已部署 ONLYOFFICE 不在自动验收范围。
