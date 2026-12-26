# 版本说明

## 1.3.0（2026-12-26，PST）

### 组织成员复核

`GET /api/organization/member-review` 只面向当前企业系统管理员。`organizationId` 与 `includeDescendants` 限定组织，`category` 接受 all、disabled、delegates 或 missingRole，`searchBy` 仅支持 username、name，`keyword` 最长 64 字符。分类统计包含同范围的全部匹配记录，明细按创建时间与 ID 倒序分页，最多 100 行。复核不返回联系方式或组织权限明细。普通成员查询只取必要字段，不展开岗位与组织对象。

### 升级、兼容与回滚

| 组合 | 行为 |
| --- | --- |
| admin_server 1.3.0 + vue_admin 0.4.0 | 配套版本。系统管理员在“成员管理”选择组织和是否包含下级，打开“成员复核”。同一成员在一个分类内只算一次，分类可以重叠。未设岗位指没有岗位指针，不代表没有任何权限。 |
| 新服务端与上一版前端 | 原入口和请求继续工作，先升级服务端。 |
| 新前端与上一版服务端 | 新入口无法获取汇总时显示不可用，原成员列表仍可用。 |

1. 从 1.2.0 / 0.3.0 升级前，保存 PostgreSQL 一致性备份、文件存储、配置及上一版静态产物。无需新增数据库迁移。新建环境仍按 README 初始化。
2. 用 Node 20.19+（20.x）或 22.12+ 执行两仓 `npm ci`、安全检查、离线回归及全量审计，运行后端 `npm run check`、`npm run test:http` 和前端 `npm run build`、`npm run test:toolchain`。
3. 在具备非 root PostgreSQL、Chromium 和相邻前端产物的隔离环境验证。在后端执行 `ADMIN_TEST_REVIEW=1 npm run test:integration`。覆盖普通成员拒绝、跨企业组织、直属和下级、多组织去重、分页、姓名检索及 390px 展示。
4. 异常时先恢复旧静态产物，再按需回退服务端与配置。本模块只读，回退不需修改岗位或重建组织。不覆盖新增业务数据。

本次仅发布源码版本。实体设备、现场容量及已部署 ONLYOFFICE 需独立验收。

## 1.2.0（2026-12-26，PST）

### 个人登录设备管理

登录后调用 `GET /api/account/sessions` 查看本人当前会话和最近 50 次其他有效登录。只返回设备摘要、记录 ID 和活动时间。`POST /api/account/sessions/revoke` 需 CSRF，提交已确认的 `objectIds`（1–50 个互异记录 ID）。当前会话、非本人、已失效或跨企业目标均在写入前整批拒绝。客户端不能指定身份。用户更换企业后，旧企业签发且已登记的登录会被拒绝。

### 升级、兼容与回滚

| 组合 | 行为 |
| --- | --- |
| admin_server 1.2.0 + vue_admin 0.3.0 | 配套版本。打开“个人中心 → 登录设备”，按设备和登录时间辨认会话。可退出一条或列表中的其他登录，不会退出确认后新建的会话。撤销从下次请求起生效，写入异常时请刷新核对每一项。 |
| 新服务端与上一版前端 | 原入口和请求继续工作，先升级服务端。 |
| 新前端与上一版服务端 | 设备页提示版本不支持，基本资料仍可使用。 |

1. 从 1.1.0 / 0.2.0 升级前，保存 PostgreSQL 一致性备份、文件存储、配置及上一版静态产物。无需新增数据库迁移。新建环境仍按 README 初始化。
2. 用 Node 20.19+（20.x）或 22.12+ 执行两仓 `npm ci`、安全检查、离线回归及全量审计，运行后端 `npm run check`、`npm run test:http` 和前端 `npm run build`、`npm run test:toolchain`。
3. 在具备非 root PostgreSQL、Chromium 和相邻前端产物的隔离环境验证。在后端单独执行 `ADMIN_TEST_ACCOUNT=1 npm run test:integration`，检查普通成员权限、换租户、无 CSRF、跨企业、批量撤销、390px 取消和确认。领域回归另开临时集群执行，避免叠加登录尝试触发限流。
4. 异常时先恢复旧静态产物，再按需回退服务端与配置。已撤销的登录不得恢复，请让用户重新登录。不覆盖新增业务数据。

本次仅发布源码版本。实体设备、现场容量及已部署 ONLYOFFICE 需独立验收。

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
