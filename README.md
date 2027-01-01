# Shumian Admin Server · Secure Express BFF

> **最新正式版** 请核对 [API Releases](https://github.com/shumian916210547/admin_server/releases/latest) 与 [Web Releases](https://github.com/shumian916210547/vue_admin/releases/latest)。此版本配套文档为 [API v1.12.0](https://github.com/shumian916210547/admin_server/blob/v1.12.0/README.md) · [Web v0.13.0](https://github.com/shumian916210547/vue_admin/blob/v0.13.0/README.md) · [升级与回退](docs/UPGRADE_2026_12.md)。
>
> **master 可能包含未发布功能。** 即使 package 版本号相同，按标签安装也请核对相应标签文档。使用主干时记录两仓的完整提交号。详见[2027 年 1 月 1 日主干更新与升级指南](docs/MASTER_2027_01_01.md)。

[![API CI](https://github.com/shumian916210547/admin_server/actions/workflows/ci.yml/badge.svg)](https://github.com/shumian916210547/admin_server/actions/workflows/ci.yml)

Shumian Vue Admin 的后端服务。当前运行架构是 **Express BFF + 内网 Parse Server + PostgreSQL**：浏览器只访问 `/api`，服务端负责会话、CSRF、RBAC、Company 租户边界、Schema 操作、协同文档和受控文件上传。

> English: A secure Node.js Express BFF for a schema-driven, multi-tenant low-code admin platform with RBAC, organization scopes, Parse Server, and PostgreSQL.

**搜索关键词：** Express BFF、Node.js Admin API、低代码平台后端、Schema 驱动 CRUD、RBAC、Multi-tenant SaaS、组织树权限、租户隔离、Parse Server、PostgreSQL、CSRF、HttpOnly Cookie。

## 当前能力

- [个人清单模板](docs/SYSTEM_USAGE.md#个人清单模板)可从本人待办提取步骤，预览整批截止日、查看进度和回查已办。
- [来料表格整理](docs/SYSTEM_USAGE.md#来料表格整理)支持在浏览器核对分列、转码、合并格、日期与数字格式，暂缓重复行后再预检。
- [入账到复核](docs/SYSTEM_USAGE.md#入账到复核)支持按回执记录标识送审、核对当前变动和退回后重新送审。
- [业务卡片](docs/SYSTEM_USAGE.md#业务卡片)可随个人视图保存，用于手机查阅、按状态逐组核对与键盘浏览。
- 个人中心支持翻查登录记录、闲置和临期核对、按选择退出和活动变更保护。见 [核对个人登录](docs/SYSTEM_USAGE.md#核对个人登录)。
- 企业规则可检查跨列关系、包装倍数、文本开头、UTC 星期。见 [关联质量规则](docs/SYSTEM_USAGE.md#关联质量规则)。
- 讨论新增本页摘要、个人已读、定向回复和留言查找。见 [讨论跟进](docs/SYSTEM_USAGE.md#讨论跟进)。
- 业务页可按授权查询进行补货、计划差额、量价、加权均值及达成率试算。见 [经营试算](docs/SYSTEM_USAGE.md#经营试算)。
- 业务表导出支持交接标题、遮盖、结构化文件、清点单、分段预览与确认前复验。见 [导出说明](docs/SYSTEM_USAGE.md#业务数据交接)。
- 业务列表支持精确清单、自然日和临时检索助手。参阅 [查询及历史](docs/SYSTEM_USAGE.md#业务检索与临时历史)。
- 动态业务表支持连续录入、从本页参考行补空、改动核对与过期冲突处理。请配套升级两仓，详见 [业务表单](docs/SYSTEM_USAGE.md#业务表单与版本核对)。
- 摄像头独立模块：`/api/camera-workspace` 维护公司/组织/门店、成员组织范围、批量设备归属、个人1–16屏视图与脱敏审计；页面RBAC与视频组织范围同时生效。`CAMERA_MAX_LIVE_STREAMS=32` 为预览/设备回放独立额度，`CAMERA_MAX_STREAMS=8` 为服务器录像额度。升级执行 `npm run migrate:camera` 后重启，详见 [独立模块指南](docs/CAMERA_WORKSPACE_GUIDE.md)。

- 局域网 IPC：`/api/cameras` 提供设备与封面管理、WS-Discovery、ONVIF 媒体探测、RTSP 转 H.264 HLS、服务器分段录像/Range 回放，以及 Profile G/海康/大华设备历史回放。凭据 AES-GCM 加密，媒体逐请求校验 RBAC、Company 和流所属用户。部署需 FFmpeg、`CAMERA_ENCRYPTION_KEY` 与 `npm run migrate:camera`；`CAMERA_STORAGE_DIR`、`CAMERA_ALLOWED_CIDRS`、`CAMERA_MAX_STREAMS`、`CAMERA_MAX_STORAGE_MB`、`CAMERA_RETENTION_DAYS` 见 `.env.example`。`npm run test:camera` 执行隔离回归，完整步骤和品牌限制见 [IPC 指南](docs/IPC_CAMERA_GUIDE.md)。

- 安全登录、会话恢复与退出：HttpOnly、SameSite=Strict Cookie，写操作校验 CSRF。
- 在线成员会话治理：私有 `AdminSession` 记录设备摘要、心跳和滑动过期时间；管理员可强制撤销目标成员全部会话或按分钟冻结账号。
- 个人工作台统计：成功登录后以私有 `LoginActivity` 记录当前用户活动，BFF 仅返回本人登录趋势、活跃天数和会话起点汇总。
- Company 租户隔离：服务端从会话解析用户、公司和角色，不信任客户端传入的 `companyId`。
- RBAC：管理员与普通岗位动作权限由 `Role`、`Route`、`AllotPermission` 共同约束；岗位可以按页面分别配置按钮权限。
- 组织范围治理：系统管理员分开维护企业组织、成员和岗位；成员可关联多个组织、设置一个岗位，并配置多个组织数据范围，范围会自动覆盖下级节点并参与业务数据查询、创建和修改校验。
- 通用数据 API：查询、创建、更新、删除，并限制查询数量和字段访问。
- Schema API：仅管理员可创建、修改、删除业务数据类；平台字段与系统类受保护。
- 低代码组织建模：新建业务表可自动创建 `organization` Pointer 及 Schema 元数据；被成员或业务数据引用的组织不能删除。
- 基础配置自恢复：管理员可幂等补齐模块管理、数据表管理、组织与成员入口，并逐字段补齐历史 Schema 缺失的系统元数据而保留自定义配置。
- 文件上传：鉴权、MIME 白名单、大小限制、随机文件名和安全路径校验。
- 在线协同表格：独立 `collab` PostgreSQL Schema 保存文档、成员 ACL、版本和追加式修改记录；支持独立列表/编辑页所需的文档元数据、`xlsx`/`csv` 导入、受控下载/导出、每文档 KB/MB/GB 容量上限、软删除/恢复、文件所有权转移和 ONLYOFFICE 配置/回调。ONLYOFFICE 编辑器固定为简体中文 Fast 协同模式，其他成员的彩色选区支持悬停查看姓名。
- 协同访问边界：`members` 只允许 owner/active 成员（系统管理员按平台权限处理），`company_public` 只允许同 Company 内已登录且符合组织范围的成员查看；默认禁止下载，匿名分享未启用。
- 当前未提供自研 WebSocket/CRDT/OT；未配置 ONLYOFFICE 时文档中心和权限接口可用，但编辑器明确返回待部署状态。
- 内部 Parse Server：默认仅绑定到 `127.0.0.1:1337`，浏览器不能直接访问。
- 初始化、安全检查和 CLP 加固脚本。

## 快速开始

### 环境要求

- Node.js 24.24.0 或更高的 24.x
- PostgreSQL：新部署建议使用 17 的最新小版本（当前 CI 与容器验收覆盖 17）。PostgreSQL 14 已于 2026-11-12 结束上游支持，不建议新部署；其他大版本请在隔离环境验证兼容性。参见[官方版本支持表](https://www.postgresql.org/support/versioning/#releases)（2027-01-01 PST 核对）。

已有 PostgreSQL 14 的站点请单独规划数据库大版本升级，在备份副本中演练恢复与业务回归。应用源码升级及工作区迁移脚本不会自动升级 PostgreSQL；不可直接把旧大版本数据目录交给新的容器镜像。遵循[上游升级说明](https://www.postgresql.org/docs/current/upgrading.html)，先验证数据与扩展兼容性，再安排实际切换。

```powershell
Copy-Item .env.example .env
# 编辑 .env，替换所有 placeholder
npm ci
npm run migrate:collab
npm start
```

`npm run migrate:collab` 会在 `COLLAB_DATABASE_URI`（未设置时回退到 `DATABASE_URI`）中幂等创建协同 Schema 和表。协同文件默认写入 `resources/collab`，请确保运行账号有写权限，并将该目录置于静态资源之外。

首次运行时，在 `.env` 设置 `INITIAL_ADMIN_USERNAME` 和 `INITIAL_ADMIN_PASSWORD`，再于受控终端执行：

```powershell
npm run seed:initial
```

本地开发环境（`NODE_ENV=development`）允许使用便于测试的短密码，重复执行初始化会同步该配置密码；非本地环境仍要求至少 12 位密码，且不会重置已有账号密码。`.env` 仅供本机使用，禁止提交或部署到生产环境。

公共 BFF 默认监听 `http://localhost:3000`，健康检查为 `GET /healthz`（仅 BFF 进程存活）；`GET /api/readiness` 可判断内部 Parse 是否就绪，适合部署平台 readiness probe。Parse Server 默认监听 `127.0.0.1:1337`，严禁直接发布该端口或把 Dashboard 暴露在业务域名下。

## 环境变量

所有环境变量示例见 [.env.example](.env.example)。生产环境至少需要：

- `DATABASE_URI`
- `PARSE_APP_ID`
- `PARSE_MASTER_KEY`
- `AUTH_JWT_SECRET`
- `PUBLIC_ORIGIN`
- `CORS_ORIGINS`

使用独立、最小权限的数据库账号。不要把 `.env`、TLS 私钥、生产日志或数据库备份提交到 Git。

协同配置：

| 变量 | 默认值/要求 | 说明 |
| --- | --- | --- |
| `COLLAB_DATABASE_URI` | 空，回退到 `DATABASE_URI` | 协同数据库连接；生产建议使用独立账号。 |
| `COLLAB_STORAGE_DIR` | `resources/collab` | 协同源文件和版本对象的服务端存储根目录。 |
| `COLLAB_MAX_FILE_BYTES` | `52428800` | 单个协同文件上限，单位为字节。 |
| `COLLAB_MAX_LIST_PAGE_SIZE` | `100` | 文档列表单页上限。 |
| `COLLAB_ALLOWED_ORIGINS` | 未设置时继承 `CORS_ORIGINS` 或 `PUBLIC_ORIGIN` | 协同来源白名单，必须是明确来源；当前自研 WebSocket 未启用。 |
| `COLLAB_WS_MAX_CONNECTIONS` | `1000` | 未来 WebSocket 方案的保护性上限。 |
| `COLLAB_SNAPSHOT_INTERVAL` | `250` | 未来自研快照方案的操作间隔。 |
| `OFFICE_DOCUMENT_SERVER_URL` | 空 | ONLYOFFICE 的浏览器访问地址。 |
| `OFFICE_INTERNAL_URL` | 空 | BFF 访问 ONLYOFFICE 的内部地址；未设置时回退浏览器地址。 |
| `OFFICE_JWT_SECRET` | Office 未启用时为空 | 仅后端使用的文件/回调 JWT 密钥；文件令牌短时有效，回调令牌覆盖一次工作日编辑窗口，配置任一 Office 地址后必填。 |

ONLYOFFICE 的浏览器地址必须能被前端访问，BFF 地址必须能访问 Office 服务，Office 服务还必须能访问 BFF 的 `/api/collab/office/files/:documentId` 和回调地址。任何数据库 URI、内部地址和 JWT 密钥都不能放入前端配置。

## 安全依赖维护

锁文件固定已修复已知安全公告的 Axios 1.x、fast-xml-parser 5.x 以及 MongoDB 7.x、ws 8.x、websocket-driver、node-forge 与 semver 的传递版本。后端生产架构使用 PostgreSQL；MongoDB 是 Parse Server 的传递依赖，不代表启用了 MongoDB。2027-01-01 PST 的依赖审计提示 node-forge 1.4.5 已不符合最新公告，当前锁定为 1.7.0（同主版本）；保留 Parse Server 9.x，不使用 `npm audit fix --force` 降级；更新锁文件后运行 `npm ci`、`npm run audit:prod`、`npm run test:http` 与 `npm run test:regression`，并在实际部署前运行隔离数据库/业务回归。

## API 概览

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/healthz`、`/api/health` | 公共存活检查，BFF 能响应时返回 200。 |
| `GET` | `/api/readiness` | 公共就绪检查：内部 Parse 健康返回 200 / ready，否则 503 / unavailable；不返回内部地址和详情。 |
| `POST` | `/api/auth/login` | 登录并建立会话，返回 `data.sessionExpiresAt`。 |
| `GET` | `/api/auth/session` | 恢复会话，并返回当前续期后的 `data.sessionExpiresAt`（ISO 8601）。 |
| `POST` | `/api/auth/logout` | 退出登录。 |
| `GET` | `/api/dashboard/overview` | 获取当前账号自身的登录与活跃统计，包含有登录记录的自然日。 |
| `GET` | `/api/online-members` | 系统管理员查看当前企业在线会话的成员、手机号、时间和设备摘要。 |
| `POST` | `/api/online-members/:userId/force-logout` | 系统管理员撤销目标成员全部管理端会话，需要 CSRF。 |
| `POST` | `/api/online-members/:userId/freeze` | 系统管理员按分钟冻结账号并撤销其现有会话，需要 CSRF。 |
| `GET/POST/PUT/DELETE` | `/api/organization/...` | 系统管理员维护组织树、成员账号、多个关联组织与多个组织数据范围；成员查询使用服务端分页、账号检索和直属/后代组织筛选。 |
| `GET/POST/PUT/DELETE` | `/api/positions...` | 系统管理员维护岗位可访问页面和逐页按钮权限。 |
| `POST` | `/api/system/ensure-configuration` | 为当前系统管理员所在企业幂等补齐模块、表格、组织、成员和岗位基础配置。 |
| `POST` | `/api/data/query` | 受授权的业务数据查询。 |
| `POST/PUT/DELETE` | `/api/data/:className[/id]` | 受授权的数据写操作。 |
| `GET/POST/PATCH/DELETE` | `/api/schema...` | 管理员 Schema 操作。 |
| `POST` | `/api/files` | 受控文件上传。 |
| `GET/POST` | `/api/collab/documents` | 查询或创建协同文档。 |
| `GET/PATCH/DELETE` | `/api/collab/documents/:id` | 查看、修改或软删除文档。 |
| `POST` | `/api/collab/documents/:id/restore` | 恢复软删除文档。 |
| `POST` | `/api/collab/documents/:id/transfer-ownership` | 将文件所有权转移给当前 Company/组织范围内的有效成员，需要 CSRF 和乐观锁版本。 |
| `GET` | `/api/collab/documents/:id/editor-config` | 获取文档权限和 ONLYOFFICE 编辑器配置。 |
| `POST/GET` | `/api/collab/documents/:id/import`、`/export` | 导入或受控导出 `xlsx`/`csv`。 |
| `PATCH/GET/PUT/DELETE` | `/api/collab/documents/:id/access`、`/members...` | 管理访问模式和成员 ACL。 |
| `GET/POST` | `/api/collab/documents/:id/versions` | 查询或创建命名版本。 |
| `GET` | `/api/collab/documents/:id/activity` | 分页查询文档修改记录和管理活动。 |
| `POST` | `/api/collab/documents/:id/versions/:versionId/restore` | 从历史版本生成新的当前版本。 |
| `GET/POST` | `/api/collab/office/files/:documentId`、`/callback/:documentId` | ONLYOFFICE 短时签名文件读取和保存回调，不使用浏览器会话。 |

完整的操作说明和 API 约束见 [系统使用文档](docs/SYSTEM_USAGE.md)。

## 后端结构

```text
admin_server/
├─ config/                       # 环境变量解析与安全默认值
├─ middleware/                   # 请求上下文、Origin/CSRF、认证
├─ routes/api/                   # 当前启用的 BFF 路由
├─ services/                     # 会话、Parse 数据、Schema、协同文档与运行时服务
├─ migrations/collab/             # 协同 PostgreSQL Schema 迁移
├─ migrations/camera/             # 摄像头设备、组织、成员、视图与审计迁移
├─ lib/                          # async handler、错误、日志
├─ scripts/                      # 初始化、检查、CLP 加固
├─ docs/                         # 架构与安全说明
├─ app-factory.js                # 公共 Express BFF 工厂
└─ main.js                       # 公共服务与内部 Parse Server 启动入口
```

仓库中保留的 `controller/`、`routes/admin/`、`routes/cmn/`、`routes/miniapp/` 等为历史代码，当前 `app-factory.js` 未挂载它们。新增功能必须实现到 `routes/api/` 并使用 `authenticate`、`csrfGuard`、`async-handler` 和 `services/`。

## 摄像头验证记录

- [最终27组验证记录](docs/CAMERA_WORKSPACE_TEST_REPORT.md)：权限、双来源录像、1–16分屏及资源释放；含硬件验收和现有依赖审计限制。
- [基础接入验证记录](docs/IPC_CAMERA_TEST_REPORT.md)：基础协议、设备模拟和录像回放。


## 质量与安全检查

真实跨仓回归：先在相邻 `../vue_admin` 运行 `npm ci` 与 `npm run build`，然后在后端运行 `npm run test:integration`。需要非 root 本地 PostgreSQL 工具（`initdb`、`pg_ctl`、`createdb`；不在 PATH 时指定 `ADMIN_TEST_PG_BIN`）及 Playwright Chromium（`npx playwright install chromium`，或用 `ADMIN_UI_BROWSER_EXECUTABLE` 指定已安装的 Chromium）。测试只使用临时回环数据库和随机合成数据，验证真实认证、租户隔离、Schema/文件、就绪状态不可用和重试恢复以及浏览器页面加载，结束时清理；不使用生产实例。可设置 `ADMIN_TEST_COLLAB=1` 单独追加协同三轮测试、`ADMIN_TEST_CAMERA=1` 追加摄像头隔离测试；`ADMIN_TEST_FULL_DOMAIN=1` 仍执行两者。摄像头测试需可枚举且绑定的私有 IPv4 网卡。仅设置上述开关会运行摄像头 API 与工作区。设置 `ADMIN_TEST_CAMERA_MEDIA=1` 并提供 `CAMERA_TEST_MEDIAMTX` 才要求 FFmpeg 合成源、HLS/MP4 和 16 路 Chromium 解码，工具缺失将失败。见[隔离验收](docs/CAMERA_WORKSPACE_GUIDE.md)。

```powershell
npm run check
npm run security:check
npm run test:http
npm run test:regression
npm run audit:prod
npm run test:collab
npm run test:collab-browser

# 确认备份和租户字段完整后，才可执行
npm run security:harden
```

详细安全架构见 [docs/architecture.md](docs/architecture.md)，开发规则见 [AGENTS.md](AGENTS.md)。发布开源仓库前，请由权利人确认并补充合适的 `LICENSE` 文件、Topics、Release 说明和安全披露渠道。

协同表格的三轮完整回归需要先启动 BFF、完成协同数据库迁移，并在当前 `.env` 中提供初始化管理员账号；测试会创建随机临时成员和文档，结束时执行清理：

```powershell
npm run test:collab
```

真实 Chromium 浏览器三轮回归还需要启动前端和 ONLYOFFICE，并把 `BROWSER_TEST_BASE_URL` 指向前端入口；Playwright 已作为本项目开发依赖安装，测试结束时同样会清理随机资源：

```powershell
$env:BROWSER_TEST_BASE_URL="http://localhost:4200"
npm run test:collab-browser
```

接口/白盒测试报告、真实浏览器三轮测试报告、修复报告、优化记录和 Bug 记录见工作区 `docs/ONLINE_COLLABORATIVE_SPREADSHEET_TEST_REPORT.md`、`docs/ONLINE_COLLABORATIVE_SPREADSHEET_BROWSER_TEST_REPORT.md`、`docs/ONLINE_COLLABORATIVE_SPREADSHEET_BROWSER_FIX_REPORT.md`、`docs/ONLINE_COLLABORATIVE_SPREADSHEET_OPTIMIZATION_LOG.md` 和 `docs/ONLINE_COLLABORATIVE_SPREADSHEET_BUG_LOG.md`。

## GitHub 项目主页建议

为提升 GitHub 搜索命中和项目定位清晰度，建议在仓库 **About** 中使用：

> Secure Node.js Express BFF for a schema-driven, multi-tenant low-code admin platform with RBAC, organization scopes, Parse Server, and PostgreSQL.

建议设置以下 Topics（按实际能力维护）：

`nodejs`、`express`、`express-bff`、`bff`、`low-code`、`schema-driven`、`rbac`、`multi-tenant`、`tenant-isolation`、`organization-tree`、`parse-server`、`postgresql`、`csrf`、`http-only-cookie`、`admin-api`、`enterprise-admin`。

## 通用数据与隔离界面回归

- `npm run test:regression`：保留真实 Parse SDK，使用内存传输验证普通记录创建、Date 写入、日期上下界、非法筛选拒绝及租户/用户条件交集，不读取 `.env` 或写数据库；同时验证 Parse Server 加载与 GraphQL 查询兼容性。
- `npm run test:admin-ui`：先构建并启动前端静态服务器，脚本拦截全部 API 并使用内存演示数据，验证筛选、乱序请求、保存重试、末页删除、详情、CSV、横纵布局与明暗/窄屏。`ADMIN_UI_TEST_URL` 指定前端入口，Windows 默认使用已安装 Edge，其他平台使用 Playwright Chromium；`ADMIN_UI_BROWSER_CHANNEL` 可覆盖通道。
- `npm run test:integration`：创建独立临时 PostgreSQL 集群、Parse 和 BFF，使用随机账号验证真实持久化、登录/退出及旧 Cookie 重放拒绝、CSRF、跨租户、上传和 11 个页面加载；需先构建相邻 `vue_admin/dist`，并准备 PostgreSQL `initdb`、`pg_ctl`、`createdb` 工具（PATH 或 `ADMIN_TEST_PG_BIN`）。Windows 使用 Edge，其他平台准备 Playwright Chromium。脚本不读取现有 `.env`，不复用已有数据库；结束后停止并回收临时集群。设 `ADMIN_TEST_FULL_DOMAIN=1` 可追加隔离协同三轮及摄像头接口回归。

通用日期载荷沿用 `{__type: "Date", iso: ISO8601字符串}`；日期区间使用 `greaterThanOrEqualTo` / `lessThanOrEqualTo`，服务端仅允许真实 Date 字段，继续与认证会话的租户/用户范围取交集。上述离线回归不能替代真实 PostgreSQL、CSRF、文件及会话联调。

依赖覆盖将 busboy、GraphQL 工具、follow-redirects 和 UUID 固定在已修复的兼容版本范围。GraphQL 工具的 promise helper 保持 1.3.x 以保持本次升级的依赖解析不变；UUID 保持 CommonJS v4 调用兼容。当前生产依赖审计为 0 漏洞；更新覆盖规则后应执行回归。完整记录见 [功能与界面质量报告](docs/ADMIN_QUALITY_REPORT.md)。

主动退出会话会在服务端按已验证的企业、用户和 JWT jti 写入撤销标记，再清除 Cookie；旧 Cookie 重放会被拒绝，同一账号的其他设备保持登录。

认证 Cookie 畸形或重复时返回 401，不影响仅包含无关坏编码 Cookie 的有效会话。写操作缺少认证上下文时拒绝；通用上传和协同导入额外限制 16 个表单字段、单字段 64 KiB，以控制内存占用。

开发监听继续使用 `npm run start:dev`（Node 原生 `--watch`），不再安装未被项目使用的 nodemon 及其 glob 依赖；全量 `npm audit` 可检查开发依赖。

## 个人登录设备管理（1.2.0）

打开“个人中心 → 登录设备”，按设备和登录时间辨认会话。可退出一条或列表中的其他登录，不会退出确认后新建的会话。撤销从下次请求起生效，写入异常时请刷新核对每一项。

登录后调用 `GET /api/account/sessions` 查看本人当前会话和最近 50 次其他有效登录。只返回设备摘要、记录 ID 和活动时间。`POST /api/account/sessions/revoke` 需 CSRF，提交已确认的 `objectIds`（1–50 个互异记录 ID）。当前会话、非本人、已失效或跨企业目标均在写入前整批拒绝。客户端不能指定身份。用户更换企业后，旧企业签发且已登记的登录会被拒绝。

在后端单独执行 `ADMIN_TEST_ACCOUNT=1 npm run test:integration`，检查普通成员权限、换租户、无 CSRF、跨企业、批量撤销、390px 取消和确认。领域回归另开临时集群执行，避免叠加登录尝试触发限流。

## 组织成员复核（1.3.0）

系统管理员在“成员管理”选择组织和是否包含下级，打开“成员复核”。同一成员在一个分类内只算一次，分类可以重叠。未设岗位指没有岗位指针，不代表没有任何权限。

`GET /api/organization/member-review` 只面向当前企业系统管理员。`organizationId` 与 `includeDescendants` 限定组织，`category` 接受 all、disabled、delegates 或 missingRole，`searchBy` 仅支持 username、name，`keyword` 最长 64 字符。分类统计包含同范围的全部匹配记录，明细按创建时间与 ID 倒序分页，最多 100 行。复核不返回联系方式或组织权限明细。普通成员查询只取必要字段，不展开岗位与组织对象。

在后端执行 `ADMIN_TEST_REVIEW=1 npm run test:integration`。覆盖普通成员拒绝、跨企业组织、直属和下级、多组织去重、分页、姓名检索及 390px 展示。

## 动态表格查询与跨页导出（1.4.0）

在动态业务页勾选文本“精确匹配”或数值“区间”，可选择可见字段升降序，点击“查询”。打开“导出”时默认当前页。“本次查询全部页”会重新读取匹配条件的记录，“全部授权记录”忽略页面筛选。切换范围会清除选择，勾选需要的行和列后确认。

已授权的 `POST /api/data/query` 按真实 Schema 解析数字区间。`greaterThanOrEqualTo` 和 `lessThanOrEqualTo` 接受有限数值，拒绝反向、重复或与同字段其他条件冲突的范围。`sort: { field, direction }` 支持 asc 或 desc，限制为真实的单层标量字段，用 objectId 同向打破并列，并回传实际排序。不得混用旧 `descending`；旧协议限最多五个合法排序列。企业和组织范围单独构造，计数、分页和导出重查均需授权。

在后端执行 `ADMIN_TEST_QUERY=1 npm run test:integration`，在隔离企业创建动态路由，检查双租户、错误参数、真实浏览器筛选与翻页，核对下载 CSV 的内容和顺序。

### 岗位变更预览

在“岗位管理 → 编辑权限”修改名称、勾选页面或调整按钮后，点击“预览变更”。按页面核对新增、移除和调整的权限，再翻页查看关联成员与停用人数。“返回编辑”保留草稿，“取消”放弃本次修改。预览只比较可配置页面，实际数据访问还受账号状态、系统管理员身份和组织范围约束。预览不会锁定配置；多人编辑时保存前请重新核对。

系统管理员通过 `POST /api/positions/:positionId/preview` 携带 CSRF、`pagePermissions` 完整草稿、可选 `name` 与 `page`（正整数，默认 1）预览当前企业的普通岗位。复用保存的页面和按钮校验，按配置的页面返回差异、成员数量、停用数量及每页 10 人。仅读取，不修复配置。动态业务授权同时校验企业、岗位和路由；旧数据中的跨企业授权、非数组权限将失效。升级前复核此类历史记录，必要时通过本企业岗位管理重新授权。

在隔离后端独立执行 `ADMIN_TEST_POSITION=1 npm run test:integration`，验证普通成员、CSRF、跨租户、11 位成员分页、取消后数据不变、390px 与历史错配授权。不要把所有领域的登录测试叠加在同一集群，以免触发登录限流。

## 生产容器验证

见 [运行时升级与容器验收](docs/RUNTIME.md)。默认仅以 node 身份启动，持久化目录须由该身份读写。

## 个人业务视图

使用受控账号执行 `npm run migrate:workspace`。受保护的 `GET /api/account/views/:className` 返回当前租户本人视图和 revision。POST 携带 CSRF、revision 和 create、replace、rename、default 或 delete 单项操作。字段和业务表授权在每次请求时重查，版本冲突返回 409。详见 [使用说明](docs/SYSTEM_USAGE.md)。配套真实回归使用 `ADMIN_TEST_VIEWS=1 npm run test:integration`。

`GET /api/account/desk` 返回当前登录用户可见的页面标识、固定入口、待办和最近访问。版本化 POST 必须通过 CSRF 并重查当前企业、页面与岗位。使用与个人视图相同的工作区迁移。真实验证可执行 `ADMIN_TEST_DESK=1 ADMIN_TEST_VIEWS=1 npm run test:integration`。见 [工作台说明](docs/SYSTEM_USAGE.md)。

[物料台账首次使用指南与验收基线](docs/MATERIAL_QUICKSTART.md) 从空白测试企业走到只读账号的私有视图和跨浏览器 CSV。

管理员可使用 `POST /api/schema/preflight` 检查不超过 32 个标量字段的草稿。需会话和 CSRF，仅读取元数据，最终建表仍独立鉴权。`ADMIN_TEST_FIRST_USE=1 ADMIN_TEST_STARTER=1 ADMIN_TEST_DRAFT=1 npm run test:integration` 验证完整向导与真实业务流程。

企业管理员可从首页按需检查建表、菜单、岗位和成员配置，参考[企业配置检查](docs/SYSTEM_USAGE.md#首页的企业配置检查)。

[数据核对](docs/SYSTEM_USAGE.md#从动态表格核对业务数据)支持按已提交条件查看统计、质量问题和记录差异。

[导入与质量](docs/SYSTEM_USAGE.md#导入与质量)支持个人映射、企业规则、批量新增及回执，升级前需运行工作区迁移。

### 生成业务页后开通

企业管理员可以从数据表行「引导开通」依次前往模块、岗位、成员设置。成员行「访问诊断」按当前权限核对普通成员。沿用个人工作区迁移，操作及限制见 [系统使用说明](docs/SYSTEM_USAGE.md)。

### 业务复核

动态业务表可按表开放送审，默认关闭。个人申请、站内回执、企业复核和事件记录均按原业务查询范围访问。先备份并执行 `npm run migrate:workspace`，见 [使用说明](docs/SYSTEM_USAGE.md)。

### 质量规则版本

在动态表「导入与质量 → 版本与移交」对照规则历史、回退或导出到另一个环境。管理员专用，需执行工作区 004 迁移。升级和安全边界见 [系统使用说明](docs/SYSTEM_USAGE.md)。

### 岗位与指标

在动态表发布有期限的岗位视图或建立个人指标。沿用已有业务查询权限，需执行工作区 005 迁移。见 [系统使用说明](docs/SYSTEM_USAGE.md)。

在首页「权限中心」自查授权、申请或交回写权限、人工核验与定期复查。先执行工作区 006 迁移，见 [使用说明](docs/SYSTEM_USAGE.md)。

业务表新增个人记录夹与逐行讨论。先完成 007 工作区迁移，讨论默认停用。见 [按记录追踪与讨论](docs/SYSTEM_USAGE.md#按记录追踪与讨论) 与 [变更及回退](CHANGELOG.md)。

导入支持同一轮反馈已有值冲突和输入错误。管理员可先按当前查询试算质量规则。见[操作说明](docs/SYSTEM_USAGE.md)和[容量与权限](docs/architecture.md#规则试算与导入诊断)。本次沿用现有工作区，无额外迁移。

权限中心可分页检索成员、查看待办概览、追溯申请与复查、比对两次复查并下载当前页结构化台账。[使用与回退](docs/SYSTEM_USAGE.md#权限待办和复查证据)

岗位视图支持分页、到期与历史查找、应用前对照、同岗位替换、成组撤回和目录导出。见[岗位发布管理](docs/SYSTEM_USAGE.md#岗位发布管理)。

业务复核支持按原记录追溯、期限与送审人条件、变更待办和按主题核对时效。见[清单范围和通知](docs/SYSTEM_USAGE.md#复核清单与通知)。

隔离浏览器回归支持 `ADMIN_TEST_ENTRY=1`，结合首次开通场景验证登录路径、无权拒绝、资源恢复和前端初始负载。[运行方法](docs/SYSTEM_USAGE.md#登录入口回归)

记录夹支持成组收取、跟进计划与按原版本重新核对，见[记录跟进](docs/SYSTEM_USAGE.md#记录跟进)。仍需先完成已有工作区迁移。

个人指标支持草稿试算、原位修订、优先检查和授权全量计数。参见[指标检查](docs/SYSTEM_USAGE.md#指标检查)。

新增[专项诊断的真实浏览器验收](docs/SYSTEM_USAGE.md#专项诊断验收)，复用当前授权快照，不增加服务端业务接口。

首页待办支持[个人排期](docs/SYSTEM_USAGE.md#个人排期)。沿用个人工作区，限定本人和已授权页面，单次生成有限日期，无后台续期、外发或新数据库对象。

首页企业配置检查支持[岗位交接试算](docs/SYSTEM_USAGE.md#岗位交接试算)，按页面查看人员覆盖与唯一写入岗，核对临时缺岗的影响，不自动变更权限。

### 组合建表

管理员可从单行表头和已有结构按列合并字段，整理显示与次序，下载字段字典。私人模板支持版本对照与上一版恢复。详见[使用手册](docs/SYSTEM_USAGE.md)。

### 个人运营监测

在「岗位与指标 → 我的指标」中按现有筛选主动核查填报、重复、日期、是值比例和库存波动等读数。见[操作手册](docs/SYSTEM_USAGE.md)。

### 主干增量 · 日期经营试算

业务查询后选择「经营试算」按 UTC 计算账龄、到期计划、等长期间变化、办理周期、履约进度或排程重叠。仍只读当前授权范围，需配套 API 与页面，升级先 API，无新迁移。口径与边界见 [使用说明](docs/SYSTEM_USAGE.md#日期经营试算)。

### 主干增量 · 成员开通交接

管理员在开通引导的成员页按预期动作核对同一批人员。实际授权仍需分别在岗位和成员编辑器保存。提供复验后的站内交接说明。见 [操作与限制](docs/SYSTEM_USAGE.md#成员开通交接)。

### 主干增量 · 可复用交接方案

业务导出支持独立于列表的列序、本人方案、必填及交付文件的组合标识校验。详见 [操作与限制](docs/SYSTEM_USAGE.md#可复用交接方案)。

### 主干增量 · 单条录入自查

在动态表单展开「录入规则与自查」，可查看本企业导入规则、选填允许值和检查本次草稿。仅本人主动检查，不自动保存或阻断原提交流程。使用及升级前检查见 [单条录入自查](docs/SYSTEM_USAGE.md#单条录入自查)。

### 主干增量 · 跨页读取与区间交付

导出时可以暂停或停止后续批次，在全部结果到达后按匹配序号增减选择。后端合并同进程的并发物理 Schema 目录读取，防止变更前的迟到结果覆盖新目录。详见 [操作边界](docs/SYSTEM_USAGE.md#跨页读取与区间交付)。

### 主干新增个人工时安排

在首页工作台记录估时与累计实耗，设置工作周和例外，按余量试排并确认无日期事项。已完成事项可对照估时。复用现有个人偏好，不收集其他成员工时。先升级 API，旧版不提供入口。详见 [使用说明](docs/SYSTEM_USAGE.md)。

### 主干业务质量规则

在企业规则中按业务列配置组合查重、互为备选、值确认、勾选后的补充资料、编码、格式字符与月末核对。试算与提交分别检查，单条表单仍需主动自查。首次启用前请阅读[升级和回退限制](docs/SYSTEM_USAGE.md)。

### 主干私人视图整理

业务页的「个人视图」可分类、固定常用项、另存副本、对照布局和选择保留一版再覆盖。已改为密码组件的列会使旧视图失效。升级及回退见[使用说明](docs/SYSTEM_USAGE.md)。

### 主干成员交接

管理员在组织范围业务页可指定应覆盖的具体组织，核查缺少、额外范围和可承接人数，避免把组织数量相同误当作范围一致。只作诊断，不更改实际权限。见[使用说明](docs/SYSTEM_USAGE.md)。

### 主干表单自查结果

单条表单可按规则核对检查状态和未执行原因。查重只在授权范围内，不保证全库唯一。见[使用说明](docs/SYSTEM_USAGE.md)。


## 复核本页保存

2026-12-27 PST。动态表上方的“本页保存记录”保留最近二十次成功新增或修改的标识、操作和版本，刷新或离开后清空。列表刷新失败时先重查，避免重复保存。用户可核对多个版本，或单独重读当前可复用的前十二列，超长值标为截断。输入的业务值不进入保存清单。

`POST /api/records` 的 `savedRows` 动作沿用当前会话、CSRF、企业、查询权限、组织范围和列白名单。批量只返回按次序排列的版本状态。删除和无权查看均显示不可用。按标识去重读取，无偏好写入。该清单用于本人即时核对，未保存长期审计记录。旧服务暂不能执行复核，普通保存仍可用。


## 从生成页起草开通配置

2026-12-27 PST。以工单从生成路由到首条记录为验收对象。管理员可在开通引导中携目标页起草模块，保存后自动核对挂载结果。可显式选择“起草本页查看岗位”或“起草本页查看和新增岗位”。复核树内所有勾选项后手动保存。新成员页提供单页岗位候选，点击只预填岗位，仍要填写账号、选择关联组织与数据范围并确认。

`POST /api/account/setup` 的 read 仅在管理员请求 seats 时附带已挂载页面的候选。只列当前企业中单模块、单页面、唯一受管授权配置且只允许查看或查看与新增的普通岗位。涉及四十个以上相关岗位或八十条以上候选权限记录，退回人工核对。成员提交前重新读取，页面、岗位、名称、动作或读取结果不一致时保留表单并要求重选。重新读取与成员写入为两次请求，不能保证并发配置不改变，请在交接后检查实际访问。旧服务无此入口，可照常使用原编辑器。


## 登录及会话恢复的最小返回范围

2026-12-27 PST。登录和会话恢复保留个人资料、主题、当前公司名称与标识、岗位名称、菜单指针及会话必要字段。企业管理员列表、嵌套成员资料、展开的路由或公司配置不再提供。页面权限仍按当前用户在服务端重算。使用旧客户端时请以 role.module 的指针和正常菜单查询为准。新版浏览器端也清理前一版本的冗余本地岗位副本。

身份查询不再递归展开关联记录。成员、企业或岗位底层读取故障时返回 503，不签发新凭据，不退回默认角色。不存在的成员、冻结和停用仍按原规则拒绝。当前调整仅限会话接口和页面上下文；与岗位配置、组织人员查询和用户自助编辑接口分别评估。


## 按需读取与数据表访问检测

2026-12-27 PST。管理员查看表清单时，检测只表示当前账号能否查询，空表同样正常。不验证每个字段的实际取值，不回传首行业务内容。前端通过 POST `/api/data/query` 发送 `resultMode`。默认仍返回列表和总数，`rows` 省略总数，`count` 不读取整行，`probe` 固定最多一行、仅取标识并只回传访问结论。所有模式保留原查询授权与组织范围，导出核验独立执行，不与模式混用。旧服务忽略模式，检测请求仍限制为标识列和一行。更新顺序为 API 后 Web，无迁移。

使用一次性集群运行 `ADMIN_TEST_NARROW=1 ADMIN_TEST_QUERY=1 npm run test:integration` 对比同一过滤区间，统计目标类 Parse 查询次数。搭配首次建表与物料模板测试可验证空表的实际页面状态。


## 数据表清单的访问检测

2026-12-27 PST。进入数据表管理即可操作清单，访问检测在后台每轮最多同时等待三个请求。可停止并仅继续未完成的检测，已完成的保留。切换条件或离开页面后取消等待，已送达的服务端请求仍可能完成。结果仅适用于本次返回的表清单，不能据此判断整个企业或真实容量。

“只看异常”暂时收起正常行。“查看原因”给出配置缺失、访问限制、繁忙或服务问题的排查方向。“仅重检异常”不会再次访问正常行。元数据读取故障时清除过期清单，重新读取沿用提交时的表名。按回车可重新查找，先发慢响应不覆盖最后一次提交。不改变岗位和组织授权。无需迁移。

隔离 PostgreSQL 和配对前端下使用 `ADMIN_TEST_DIAGNOSTICS=1 npm run test:integration`。测试创建六张表和一个外部租户清单项，暂扣请求观测待处理个数，再中断一项与一次清单读取，验证停止、交错请求、恢复、两种宽度与键盘操作。


## 个人默认配置的失败恢复

2026-12-27 PST。业务页读取字段失败时停止，不加载记录或编辑器。首次恢复个人配置时网络故障，或已加载的默认筛选查询失败时，页面不再静默改为无业务条件的查询。可重试，或明确选择“本次打开原表”。临时选择不改已保存的默认视图，原表同样检查企业、组织与岗位。旧版无视图接口、字段已变导致默认视图失效时，仍保留原有兼容行为。

手动应用视图失败，重试会恢复同一视图的布局及条件。字段读取只选字段配置和显示名，不展开额外指针。新检索替代旧检索或离开页面时取消浏览器上一次列表等待；不保证中止已提交的数据库执行，不影响写请求。无需迁移。使用 `ADMIN_TEST_VIEWS=1 ADMIN_TEST_RECOVER_VIEWS=1 npm run test:integration`，另以 `npm run test:admin-ui` 核对浏览器取消信号。


## 管理员字段目录与变更影响

2026-12-27 PST。数据表管理 → 字段目录。配置变更前，可按字段编码、显示名、表名和类型检索。通过“配置复核”筛查同表重名、缺名、必填禁用和隐藏查询。线索供人工确认。选择“比较两表”按技术键核对缺列、属性和关联差异。“被引用范围”从目标表反向逐层找出引用字段，循环只遍历一次。下载的是筛选命中的所有可核实字段配置 JSON，下载前重新读取，权限或清单变化则中止。文件仅供字典交接，不能执行迁移。请按企业资料保管。

需企业管理员。POST `/api/schema-catalog` 只接受 `{"action":"inventory"}`，限流、CSRF、不缓存。一次本企业元数据读取和一次服务端物理目录检查。仅返回已配置且类型一致的业务字段，排除平台表、口令控件等敏感项和目录外的关联。不会返回业务行、默认值、组件选项和外部目标。500 份配置或 4000 个已声明字段以上拒绝整份，无法核实的配置标注跳过项。结果不是事务快照，范围不包括业务代码、工作区规则或本目录以外的引用，不能据此删除字段。

先升级 API 再升级 Web，无迁移，回退 Web 不影响业务配置。配对运行 `ADMIN_TEST_VIEWS=1 ADMIN_TEST_CATALOG=1 npm run test:integration`。产品参考为 2026-12-27 查阅的 [Budibase 表关系](https://docs.budibase.com/docs/relationships) 与 [ToolJet 表列](https://docs.tooljet.ai/docs/widgets/table/table-columns/)。本项目侧重企业内已有结构的审查与交接，未实测第三方平台。


## 跨页交接中的选取和数据量

2026-12-27 PST。打开业务表的导出预览，可限定某列整格匹配，也可按有值或缺值筛选。数字零和布尔假都算有值。切换条件后重新选行，误清空或误选可撤销最近一次操作。撤销只限同一预览。勾选遮盖后按遮盖后的文字查找，不再匹配的行会移出选择，不能撤销恢复。遮盖仅属于本次交接显示与文件输出，并非字段访问控制。

跨页预览在全部可选列均为标量且不超过 49 列时，只请求这些列、标识及修改版本。包含复杂列或列数更大时保留原协议，下载仍重新核对授权、版本和列。关闭预览、切换范围或停止读取时取消当前浏览器读取，不保证数据库立即停止。无效复验请求在已认证和 CSRF 检查后、读取字段配置前拒绝，无迁移。使用 `ADMIN_TEST_ANALYSIS=1 ADMIN_TEST_OUTPUT=1 ADMIN_TEST_PAGING=1 ADMIN_TEST_PICK=1 ADMIN_TEST_VIEWS=1 npm run test:integration`，另跑各宽度物料首用的只读交接。


## 大清单页码与查询一致性

2026-12-27 PST。通用数据查询的偏移上限为 100000，包含边界。旧版十进制整数字符串仍可用。负值、小数、布尔、空值及越界明确拒绝，不再返回别的页。每页 10 条时最多翻阅前 100010 条，超出时列表仍说明实际总数，可收窄条件继续。窄屏分页在容器内换行，页码输入仍可键盘操作。相同字段重复的普通条件会相互覆盖，现要求明确选一种，多个候选请用清单；区间可继续提交一上一下两个边界。

当读到的本页长度与总数矛盾、同页行标识重复或缺失时不把它显示成成功页，原筛选可重试。多请求间仍可能有并发写入，不能当作事务快照。无需迁移。配对隔离运行 `ADMIN_TEST_QUERY=1 ADMIN_TEST_VIEWS=1 ADMIN_TEST_BOUNDARY=1 npm run test:integration`。100023 行由一次性测试数据库生成，仅验证边界与隔离，不代表现场吞吐量。


## 业务新增后收不到回执时如何处理

2026-12-27 PST。遇到断网、超时、服务器 5xx 或缺少有效标识及版本的回执，业务新增保留当前弹窗草稿，标为「新增结果未确认」，不自动重试这类故障，不加入本页成功历史。请勿刷新或离开页面，草稿仅在内存中。已获得回执但刷新失败仍使用原来的重读流程。

按「核对列表」会在已应用筛选与当前权限下按提交时的普通可见文本检索值精确查找，保留其他条件。只展示匹配数与前五条更新时间。修改草稿不改变本次核对值。没有适用列、无权限或需要进一步确认时，请在另一个窗口核实。零条也可能源于当前筛选或权限，一条也可能是先前已有的记录。这个功能不提供全库唯一性或幂等保证。确认无需重提后取消草稿，关闭不会撤销已落库的数据。仍需再次提交时请先自行核实，再勾选风险确认并手动提交。

维护者可在隔离首用场景启用 ADMIN_TEST_FIRST_USE=1、ADMIN_TEST_STARTER=1、ADMIN_TEST_SPLIT=1、ADMIN_TEST_ACK=1 及 ADMIN_TEST_WIDTH=390 或 1440。测试拿到真实 201 后中断响应，另外中断首次核对查询，再重查同筛选下的记录 ID、库存零和保存次数。无需迁移或调整授权，配对构建后可直接退回上一版页面。


## 复查一段服务器录像

2026-12-27 PST。进入「设备管理 → 录像回放 → 服务器本地录像 → 播放」，填写从零开始的相对秒数，按回车定位并暂停。可为当前时刻添加名称，按时间顺序回看，最多 12 个标记。填写起点与终点循环复看，间隔至少半秒。浏览器媒体事件和关键帧会影响时间精度，不适合作为逐帧取证。标记只在当前播放器内存中，关闭、报错或换片即清空，不修改、复制或上传录像。读取失败可手动重读原录像，仍按当前权限、归属及保留期校验。

HLS 库仅在打开实时或设备回放流时加载。首次开流依赖静态资源可用，刷新版本时需保留已有页面的分块文件，加载错误请刷新页面。未改存储、网络、鉴权或会话上限。退回原 Web 构建即可。ADMIN_TEST_CAMERA_MEDIA=1 的配对真实媒体验收要求 Chromium、可用私网接口、MediaMTX、FFmpeg 与 libx264，包含本地回放、断连和十六路合成分屏，不代替实体设备或生产能力验收。


## 数据核对的时效与下载

2026-12-27 PST。在已授权业务表打开「数据核对」，使用「核验时效」检查原列、顺序与来源版本是否仍然一致，保留未变化时的对账清单。导出同样单独复验。请留好实测清单原件，权限失效或数据漂移会清除旧快照和输入，需要重新读取。网络故障阻止交付，可重新核验。下载核验中若改动结果筛选、切换方法、关闭或换表，取消待交付文件。

核对快照接口可返回 revision。复验请求按原查询提交 verifyRevision，重新鉴权、限制查询行列和字节并重新取数，只回 current 和 checkedAt，不接受粘贴清单或客户端权限。版本包含用户、租户、列定义、有序标识、修改时间和显示值，不作授权凭证。仍有复验结束到交付间的并发窗口。旧 Web 忽略新增响应字段。新 Web 配旧 API 时重读并比较可见列、显示值与行序，不能区分同值新版本。建议先更新服务端，无需迁移。回退旧 Web 后会失去下载前复验保护。

隔离回归启用 ADMIN_TEST_ANALYSIS=1 和 ADMIN_TEST_REVISION=1。常规交易表验证同值新版本、断网、切换、重读和 500 行边界；首用路径验证 390/1440 只读操作员复验保留外部清单且不上传。


## 跨批盘点和差额核对

2026-12-27 PST。「数据核对 → 清单对账」默认仍要求唯一标识。若同一物料分多箱盘点，先确认计量单位一致且没有重复抄录，再开启「同标识分批合计」。它会在双方各自累计完全相同的文本键，台账一项缺量就不算该组。实测行号从 1 起，可回到粘贴源排错。退出合计或切换标识及数值列后恢复唯一校验。

盘盈、盘亏及净差覆盖所有可比较标识，包括容差内，独立于结果关键词。不可比项另列，不把缺失当零。按差额绝对值排序时，可比项在前。CSV 只含当前匹配项和比较方法，下载前重新验证授权与版本。台账返回的数字按其十进制表示和实测原文统一精度后比较。不会恢复入库前已损失的精度，实测只接收有限十进制文本，每个数量最多 640 字符和 324 位小数。

配对首用回归启用 ADMIN_TEST_ANALYSIS=1、ADMIN_TEST_REVISION=1 和 ADMIN_TEST_COUNTS=1。清单保留在浏览器，无迁移，无写入，退回原 Web 后将失去分批能力和容差修正。


## 从盘点范围检查库存保障

2026-12-27 PST。已有补货测算能按固定警戒值逐行补整包。新入口「数据核对 → 库存保障」用于预留承诺和交期风险评估。只对授权查询中的文本键与库存列计算，限 500 行的核对快照。选择起算日（UTC），粘贴无表头五列，依次为唯一标识、固定日耗、预留量、在途量及提前期自然日。使用同一计量单位。参数非负，提前期为 0 至 365 天。标识重复、库存缺失、未匹配的项不自行补零。

例如螺母库存 3，日耗 1，预留 1，在途 4，提前期 3。以 12 月 31 日为起点，先扣预留可分配 2。在不考虑在途时，1 月 2 日会首次无法满足整日用量，最迟应在 12 月 30 日下单。若已有一批在途，预计 1 月 3 日日初到货，到货前累计短缺 1，补入后净余 3。再延迟两天，新增缺口 2。赊欠按累计短缺计算，是否允许欠交需另行判断。

假设只在本地计算，结果可筛选并在复验后下载，不写台账、不自动采购，不考虑损耗、节假日、分次到货和动态需求。核验依赖本次快照，并不确认假设的真实性。无迁移，回退 Web 即可移除。首用隔离测试启用 ADMIN_TEST_ANALYSIS=1、ADMIN_TEST_REVISION=1、ADMIN_TEST_COUNTS=1、ADMIN_TEST_COVERAGE=1。


## 经营试算的订单、毛利及预测

2026-12-27 PST。适用于有两列可见数值的业务表，沿用原查询、企业与组织范围、500 行普通页及 2000 行汇总上限。使用相同单位、口径和时间范围。金额和数量负数不适用于以下模型，缺值、无效项与参与样本分开计，分母为零时显示无基数。试算不代替财务结算。

- 「订单满足率」将每行实交量限制在该行正需求内，再合计有效交付和需求。两单各需 4，实交 6 和 2，总量达成 100%，满足率为 75%。
- 「毛利与亏损行」按销售减成本，毛利率分母是总销售。同样样本若对应销售和成本，合计毛利为零，仍有一行亏损。
- 「预测误差」按预测减实际，另看绝对误差合计、平均绝对误差和 WAPE。两行预测均为 4，实际为 6 和 2，净差零、平均绝对误差 2、WAPE 为 50%。

分组可使用「复验并仅下载匹配组」交接当前排序下的目标组，无全局合计。原下载仍给出全部分组与总计。下载前重新检查所有组和总计。部分下载期间改动分组查找或排序将取消浏览器读取，服务器可能已开始计算。隔离运行 ADMIN_TEST_ANALYSIS=1、ADMIN_TEST_REPORTS=1、ADMIN_TEST_RUNRATE=1 的真实配对回归。先更新 API 后更新 Web，回退反序，无迁移。


## 关联选项断连和组织变更

2026-12-27 PST。业务表的筛选区和新增、编辑窗口可自行刷新关联选项。数据源出错时显示对应字段，可单独「重试缺失选项」，不清空原筛选和普通输入。选项读取中、必填来源失败时暂缓提交，用户可关闭或按提示重试。下拉列表更新不会代替保存校验，不会自动更改已选值。组织已变更时请核实当前选择。

每个组件按来源去重，最多同时读取三张关联表，关窗时撤销未完成的浏览器请求。每次重新打开业务表单都按当前授权读取，不复用上次候选。标准组织下拉仅选名称和标识，不展开关联，树和自定义映射仍走原字段协议。其他管理页面保持原行为。来源仍使用完整授权分页，大型字典需另测。无需迁移。真实首用回归开启 ADMIN_TEST_OPTIONS=1；可叠加 ADMIN_TEST_EDITING=1 与 ADMIN_TEST_SAVES=1 核对录入和刷新故障。


## 从分组核查到匹配小计

2026-12-27 PST。操作员在「数据核对」的分组、诊断或清单结果点「查看」后，可在本组已读取的可见字段内检索。按单列排序，数值按大小比较，空值始终排最后，首列保留查询原行号。选择小计字段后统计全部匹配行，跳过缺失，区分零与无有效样本。检索与排序只用于这一层，关窗清除，不改主结果、私有视图或下载范围。仍受原权限、筛选及 500 行上限约束，导出核对结果仍重新核验。

数值概览、分组和日期合计按接口返回数值的十进制表示累加，中位数在相邻两值间取精确中点。平均数若按内部十进制尺度无法整除，绝对值不低于万分之一时四舍五入到六位小数，更小的数保留至少十位有效数字。此修正无法恢复入库前丢失的精度，专项诊断与服务端独立经营报表的舍入策略不变。无迁移，回退前端即可恢复旧显示。验收使用 ADMIN_TEST_FIRST_USE=1、ADMIN_TEST_STARTER=1、ADMIN_TEST_SPLIT=1、ADMIN_TEST_ANALYSIS=1 与 ADMIN_TEST_DETAILS=1。


## 单账户流水与期末核对

2026-12-27 PST。适合收支流水或单物料、单仓库的进出记录。先在业务页限定同一账户、单位与区间，再点「数据核对 → 流水核对」，选择日期和正入负出的变动量，输入第一天过账前的期初数。不要将库存快照当作变动额。分析仅覆盖当前有权看到且满足条件的最多 500 行。任何一行缺少日期或变动量都会撤下整个试算并提示来源行号。

- 日结流水按 UTC 日期归并同日多笔记录，分别列出流入、流出绝对值、净变动和日初、日终余额。无日内顺序假设。
- 无流水日列出首末笔之间连续没有记录的区间，可查阅前后过账日的原行。休息日、授权或筛选都有可能造成空档，不能直接判定漏记。
- 低余额区间按日终严格小于警戒线计算，未变动日承接前日，列出持续天数、最低余额、最大缺口和恢复日，仅追踪到末个过账日。
- 期末对账把实结与账面结余比较，标明短少、多出或一致。期初 3，12 月 30 日流出 5.1、流入 0.1，次年 1 月 2 日流入 4、3 日流出 8，结余 −6。实结 −6.1 则短少 0.1。

参数仅在当前窗口计算，复验不发送期初或实结，明确下载的 CSV 包含核对参数及结果，按敏感文件保管。切换计算列、离开流水模式或关闭核对时清空输入。没有入账、通知或自动修正。无需数据库迁移，回退 Web 移除入口。用 ADMIN_TEST_QUERY=1 ADMIN_TEST_ANALYSIS=1 ADMIN_TEST_LEDGER=1 运行隔离集成场景。

产品参考为 2026-12-27 PST 查阅的 [ERPNext Stock Ledger Report](https://docs.frappe.io/erpnext/stock-ledger)，其库存收发及原单回溯可作为操作路径参考。这里仅提供已有业务表的有界核对，不承担库存计价、凭证过账或总账职责。


## 恢复会话时的提交保护

2026-12-27 PST。遇到 401，API 客户端仍使用单次并发会话检查。成功恢复同一会话后只对 GET、HEAD、OPTIONS 自动重试一次，其他方法即使是用于查询的 POST 也需要用户重新发起。新增业务行如遇此情况，保留输入并先核对原列表。其他操作请先查看当前状态，再明确决定是否重做。这里没有提供数据库幂等或全局去重。新登录或退出会使旧恢复失效，避免迟到的恢复结果重新写入身份。原会话令牌与恢复结果不一致时清理旧上下文并重新走认证。

服务端固定 Parse 的 enableLiveQueryClassLevelPermissionRoles 为 false，维持当前版本不因角色类权限批准订阅的既有边界。没有开启订阅服务，不改变正常 REST 或对象 ACL，也不屏蔽其他警告。没有迁移。回滚到旧 Web 将恢复此前对写请求的自动重试行为。隔离验收在 ADMIN_TEST_FIRST_USE=1、ADMIN_TEST_STARTER=1、ADMIN_TEST_SPLIT=1 和 ADMIN_TEST_ACK=1 上加 ADMIN_TEST_AUTH_ACK=1，向浏览器模拟真实新增完成后的上游 401。它是故障注入，服务端实际返回的是 201。


## 核对结果逐项阅读与临时交接

2026-12-27 PST。选择「数据核对 → 逐项阅读」，用键盘或触屏查看带完整字段名的每一项，仍可进入来源明细。在宽表横向滚动后切换方法或翻页，视口回到新结果起始位置。可标为「需跟进」或「已核对」，按标记与关键词的交集交接。返回表格保留标记。清空时将对应项改回「未标记」。只要存在标记，明确下载时会在匹配项后附「本次标记（非审批）」，继续复验当前权限和版本。切换核对方法、改变计算参数、重读或关闭核对都会清空标记。这是个人临时排查记录，不更新业务状态，也不替代审批。

| 现场问题 | 数据核对入口 | 准备与示例 |
| --- | --- | --- |
| 盘点实数与账面不同 | 清单对账 | 录入实测数，与有权查看的账面快照核对。分箱时确认计量单位，再使用同标识分批合计。 |
| 到货延迟是否断货 | 库存保障 | 使用当前库存和本地计划假设。库存 3、预留 1、日耗 1，可分配 2。 |
| 进出流水与实结不符 | 流水核对 | 填期初与正入负出的变动额，不能把库存快照当变动额。账面 −6、实结 −6.1，短少 0.1。 |

三种工具均为辅助核对或试算，不自动改库存、采购或入账。用户明确下载的 CSV 会包含相应输入参数及结果，按敏感文件管理。复验使用授权快照，不能据此认定全库完整。详见两仓 docs/SYSTEM_USAGE.md。无迁移。结合 ADMIN_TEST_QUERY=1 ADMIN_TEST_ANALYSIS=1 ADMIN_TEST_LEDGER=1 ADMIN_TEST_MARKS=1 实测。


## 对照待查询条件与复用历史

2026-12-27 PST。业务表 → 检索助手。把草稿与上次成功查询逐项对照，检查新增、移除、修改和排序。可只恢复其中一项，或从历史取回一列清单，再提交查询。从本页带入或移除一列时，其他草稿输入保留，包括未整理的清单空行。草稿不改变导出范围。

最近查询展示同条件和排序下的总条数及上次差额。权限变化可能影响总数，差额不能解释具体增删。只在当前页面内保留至多八组，不保存结果行。口令等敏感字段不进历史。沿用既有授权查询，不需迁移。联调使用 ADMIN_TEST_SEARCH=1 并分别配合两种宽度的首次使用流程。

设计参考 [Budibase 筛选](https://docs.budibase.com/docs/filter)与 [Directus 组合条件](https://directus.com/docs/guides/connect/filtering-data)，查阅于 2026-12-27。针对操作员交替核对多个条件时丢失其他输入的实际问题，明确分开本地草稿和已查询结果。


## 从表格整理检索清单

2026-12-27 PST。业务表 → 普通文本筛选 → 清单 → 整理清单。单列可直接整理，多列仅接收制表符分隔的矩形，须手动选列。可排除首行标题，检查空行、重复值来源行和首尾空格，勾选后才去掉空格。与原清单可以合并、求交集或扣除匹配项。只更新该列的草稿，提交查询后才改变结果。

每次最多 32768 个字符、500 行、32 列。结果需 1 至 30 个不同值，每项上限 200 字。不要粘贴含单元格内制表符或换行的数据。错列、空集与超限不能应用，不会自动分段查询。切回单值时如会丢失多个不同项须再次确认，默认保留精确匹配。沿用现有查询与权限，未增加上传接口。联调使用 ADMIN_TEST_SEARCH=1。


## 按授权范围核对清单命中

2026-12-27 PST。查询一列精确文本清单后，在「检索助手」对当前可见的普通清单列选择「核对命中」。按原顺序显示各项的最新可见记录数，可定位未命中、只命中一条和对应多行的值。按某一组带入草稿，再检查其他尚未应用的条件。不会自动改动结果或导出。断连后清空旧计数，可手动重读。

POST /api/data/analysis/coverage 使用当前会话、CSRF 和每企业账号每分钟 24 次的限制，沿用核对服务对表、字段、租户、组织与筛选的校验。最多 30 个不同值、500 条可见记录和 1 MiB 核对上限。只返回有序计数与时间，禁止缓存。不返回标识、原始行或清单文本。未命中可能由权限或其他筛选造成，不代表全库没有记录。其他筛选不受核对服务支持时拒绝整次请求。先升级 API 再更新 Web，旧版没有此接口，无新增迁移。通过 ADMIN_TEST_SEARCH=1 与首次使用台账进行联调。


## 直播播放器的编解码范围

2026-12-27 PST。服务端的实时流及设备回放均明确选取首路视频，关闭音轨，由 libx264 输出 H.264、yuv420p 和 MPEG-TS 分片。管理端按需加载同版本 hls.js 的 light 入口。本地 MP4 和原生 HLS 后备路径不变。多音轨、字幕、DRM、HEVC 或 AC-3 透传不在此契约中。若扩展输出格式，先重新评估播放器并复验，不能只改转码参数。

前端工具链检查独立播放器分块与初始页面加载。后端以 ADMIN_TEST_CAMERA_MEDIA=1 实际生成多路合成媒体，核验设备管理、本地回放、HLS 网络响应及分屏解码。分块大小是静态脚本指标，不能预测现场实时性和并发容量。回退使用原前端构建，静态服务器须保留已有页面引用的分块。


## 大清单与经营核对读取

2026-12-27 PST。业务核对、数值指标与经营报表请求完整结果时，默认通过一次有界读取判断是否超量。最多分别探测 501 或 2001 条，超限返回 422，不交付前缀。对外仍是最多 500 条核对和 2000 条汇总。只求总条数的指标照旧只发计数。显式配置 PARSE_SERVER_MAX_LIMIT 时保留独立计数校验。此策略依赖配套的内置 Parse 默认不限返回上限，若另有自定义查询钩子主动截断结果，须先复核该契约。

普通分页、查询权限、组织范围和 CSV 边界不变。complete 为服务内部选项，客户端添加同名属性无效。使用 ADMIN_TEST_ANALYSIS=1 与 ADMIN_TEST_METRICS=1 复核，ADMIN_TEST_REPORTS=1 可复核经营汇总。没有数据迁移。


## 按自然周期筛选业务台账

2026-12-27 PST。日期筛选选「按日」。从一个时刻切换时保留它所在的本地自然日，退出非空区间需要确认。可选上个周一至周日、本季至今或上一自然季度。展开「按月或等长移动」可指定完整月份，或把当前期间前后移动相同天数。29 天的二月后移得到 3 月 1–29 日。如需完整三月请直接选月。

起止日均计入，周末仅按周六日统计，不是节假日或考勤口径。起止填反可交换，半填时停止移动。检查草稿并点击查询后才更新结果。保存视图记录实际边界，不会随日期滚动。与原有 API 兼容，不需迁移。ADMIN_TEST_SEARCH=1 核对按日模式的实际查询、键盘、取消和恢复。


## 在线成员与会话排查

2026-12-27 PST。系统管理员在「在线成员」查看企业内会话。切换账号后应重新读取。服务端会同时检查会话归属与展开后成员的当前企业，过滤已转出、已删除或冻结中的成员。响应禁止缓存，按活动时间返回最多 10000 条，达到上限时仅对已载入项统计。服务端返回的设备类型是请求分类，同一成员多次登录也会有多个会话，不能据此确认物理设备数量。

可按姓名、账号、电话与设备类型交叉检索，按本人账号、多会话、至少一小时未活动或一小时内到期筛选。状态以服务端检查时点计算，心跳可延长到期时间。聚焦单人可复看该成员全部已加载会话，再回到原筛选页。每页最多渲染 15 条。加载失败时撤下旧行，刷新后保留筛选。强制下线和冻结始终针对账号，不受当前页或筛选限制，须谨慎确认。

API 先行。原路径 GET /api/online-members 保留原有字段，新加读取时点、上限、到期日与本人标记，旧端可读。请使用配套 API，旧接口不能提供相同的企业归属检查。无新增迁移。ADMIN_TEST_ROSTER=1 在一次性租户中验证企业转移、越权拒绝、设备分组及掉线恢复。


## 移交时只撤销指定会话

2026-12-27 PST，适用于配套 master。仅系统管理员。遗失单台终端且能可靠辨别登录时，在在线成员中按成员和设备筛选，同一账号跨页最多勾选 20 项。检查全部清单、上线及活动时间和预计保留数。设备描述不是唯一标识，无法区别时请先核实。本人使用个人登录设备。选定撤销复读时若活动变化整组拒绝，单批事务处理，读写之间存在并发窗口。断网只刷新，不重发，也不会退化为整账号操作。旧 API 不提供此入口。

需要全部会话退出时，原强制下线按开始时间读取，按批撤销，已过期记录跳过，兼顾缺少到期时间的旧登记。达到安全上限或中途失败，前批仍可能生效。重新核对剩余会话。下线不能阻止新登录。冻结可以使用原有整分钟或指定恢复时间，按设备时区输入并核对 UTC，服务器限制为未来一分钟至三十天。冻结和撤销不是同一事务，异常时请确认状态再操作。

先 API 再 Web。新增 POST /api/online-members/:userId/revoke-selection，仅收 sessions 中的 objectId 和 lastSeenAt。冻结可传 until 或 durationMinutes。沿用当前企业、管理员和 CSRF 约束，无新迁移。ADMIN_TEST_ROSTER=1 覆盖交接、失联与分批。产品对照参考 [Keycloak 会话管理](https://www.keycloak.org/docs/latest/server_admin/)，仅用于判断会话级与账号级操作的区别，未引入第三方登录。


## 工作台待办核对

2026-12-27 PST。首页「我的待办」展开「按页面、期限与工时筛选」，可按关联菜单、未关联、截止区间、七天或待安排日期与工时条件查找本人的可见事项。七天从设备日历今天起含首尾。起止不完整、反向时不放宽匹配。工时核查区分零实耗和未填写。只用同时有预计和实耗的事项求差，正数代表超出预计。汇总覆盖匹配的所有段，分类按钮仍显示各自总量。

切换分类和编辑后保留检索，清空待办筛选后才能清理当前可见的全部已办。排序不改动原任务、安排或保存次序。筛选留在组件内，刷新页面后还原。沿用既有登录身份、授权页面和个人任务接口，不上传筛选词，不需要迁移。以 ADMIN_TEST_DESK=1 ADMIN_TEST_TASK_REVIEW=1 验证。

参考 [Todoist 官方组合筛选说明](https://www.todoist.com/help/todoist/features/introduction-to-filters-V98wIH) 中日期与优先级的组合思路，本工作台使用显式控件，便于直接解释当前匹配范围。


## 本人待办的批量整理

2026-12-27 PST。在首页筛选后打开「批量整理」。列表跨段展示，最多选择二十项，先看逐项变化再确认。未完成事项可以统一优先级、重新关联有权页面、退回待安排或设置每项预计分钟，不会重写实际耗时。已完成事项可以成组恢复或仅删除选定项，永久删除一并移除对应工时，请谨慎核对。

POST /api/account/desk 的 taskBatch 指令沿用企业、本人、页面范围、CSRF、批次限流与工作区 revision。只接收明确标识、操作和目标值。页面不可见、状态不匹配、数量超限或旧版本整批不写。失败后请重新读取，切勿把网络中断视为未写入。关联操作不授权、不改动业务行。API 先行，旧服务不显示批量入口。无新 SQL，回退保留原数据。ADMIN_TEST_DESK=1 ADMIN_TEST_TASK_BATCH=1 验证。


## 较多菜单时定位工作入口

2026-12-27 PST。打开顶栏搜索，可按模块、固定、最近访问顺序或有未完成待办的入口定位，再用空格分隔的名称或路径关键词缩小范围。最近访问须本人在工作台主动开启，不因使用搜索开启。待办仅显示关联入口的未完成数，搜索不传任务标题。仅以当前已装配且工作台允许的页面为个人结果，菜单本身不提供业务权限。旧版 API 无个人工作台时仍可搜索已装配菜单。

搜索每组八项，输入框可用上下键跨组或 PageUp、PageDown 翻组，中文组字时不拦截方向键。刷新权限后尽量保留正在定位的入口。无新写入或迁移。ADMIN_TEST_FINDER=1 在隔离集群中临时构建 54 个同关键词菜单，测试结束后随集群回收。


## 首页外部服务边界

2026-12-27 PST。登录和刷新概览不会触发天气、设备定位、IP 城市或地图请求。选择位置来源后点「查询天气」，仅本次使用指定方式，失败不自动切换。默认城市只使用配置，设备或 IP 返回的坐标取到小数点后两位才发送给天气服务，仍可能指向较小区域。服务方可见访问 IP。设备权限由浏览器管理，清除结果或取消不能收回已经发出的请求。观测时间按来源当地时间标注。

**示例服务的使用限制**（2026-12-27 PST 查阅）。[Open-Meteo Free API](https://open-meteo.com/en/terms) 仅限非商业用途。[ipapi.co 免费试用](https://ipapi.co/pricing/) 仅供测试与开发，不可用于生产。上线前重新核对服务条款、数据处理、网络出口及配额。无密钥访问不代表获得商业授权。

未选定合规供应商时，请在 Web 的 `config.js` 中显式设置 `weather.enabled`、`weather.allowIp`、`weather.allowDevice` 和 `mapEnabled` 为布尔值 `false`。保留站点自身的同源 API 设置。需要服务时，逐项启用已批准的端点或经批准的受控网关，并在服务端保管供应商密钥。浏览器中公开的 `config.js`、打包代码和 URL 都不得含服务端密钥。网关仍须满足上游使用条款。

这些开关适用于 Web #89 起的主干。Web v0.13.0 及更早版本没有这套保护，可能自动发起请求。升级前和回退时请在网络出口限制外连，旧标签页也应纳入检查。

[关闭外部服务的 Web 示例](https://github.com/shumian916210547/vue_admin/blob/master/docs/config.restricted.example.js) 供比对。将审核后的配置作为站点 `/config.js` 发布，保留自有设置。用新浏览器确认该文件返回 200 且未沿用缓存，检查从登录、刷新概览到打开业务表和导出过程中没有外部天气、定位或地图请求。

企业可在 Web 的 config.js 设 weather.enabled 或 mapEnabled 为 false 关闭相应卡片，或只关闭 weather.allowDevice、weather.allowIp 以限制位置来源。天气端点只支持公开 HTTPS 或同源 HTTP，不携带登录凭据和来源页，不跟随重定向。原来依赖认证或跳转的网关应调整。界面开关不能替代网络出口管控。使用「加载地图」才会按配置访问高德，需自行审查第三方脚本和密钥范围。

兼容原 BFF 和未提供新增开关的配置，无迁移。回退旧 Web 前注意其会自动尝试定位和天气。ADMIN_TEST_WEATHER=1 用真实浏览器、合成坐标和拦截的外部天气样本验证，不以此证明实际供应商可用性。


## 本人登录记录核对

2026-12-27 PST。首页按 UTC 展示本企业本人最近 30 天的成功登录记录。选择日期查看次数和首末时间，跳过空白天定位相邻有记录日，用方向键按天、周移动。七日对照包含尚未结束的今天。活跃天数沿用打开首页当天计入的口径，连续最多 30 天。成功登录事件是尽力记录的，不能用于推算考勤、有效会话数量或安全审计完整性。

GET /api/dashboard/overview 保留旧字段，新增 dailyActivity。不接收身份参数。BFF 继续经 Parse 保存事件。统计使用既有受超时约束的 PostgreSQL 连接池，对项目标准适配器的私有 LoginActivity 类作固定参数化只读聚合，按已认证企业及用户双重过滤，最多回传 31 个分组到服务端，浏览器不接收会话 ID 或原始事件。历史行仍需数据库扫描，需在目标规模复核执行计划。统计不可用时可单独重试。无迁移，先升级 API，新 Web 连接旧 API 时只展示旧日历，旧 API 在高频登录下可能截断。ADMIN_TEST_ACTIVITY=1 在隔离集群验证大样本、UTC 边界、跨租户与锁超时恢复。


## 成员目录交接

2026-12-27 PST。系统管理员可在成员页组合关联组织、姓名或账号精确匹配、状态分类、普通岗位与显式授权组织，直接找到要编辑的人员。显式授权按组织数据范围内直接保存的节点检索，不推断上级节点带来的继承访问。成员复核仍按独立口径。点击「应用筛选」提交条件，刷新、翻页、切换组织不带入未应用输入。「清除筛选」不清除所选组织。查找失败时撤下旧列表，核对条件后重新读取。窄屏以卡片查看岗位、关联组织和直接范围。

GET /api/organization/members 列表与计数使用相同条件，普通岗位及组织先做企业归属校验。新筛选需服务端确认 applied，否则界面不使用返回行。旧版本可继续使用原账号包含检索。URL 查询参数可能含账号或姓名，请按敏感数据处理访问日志。无迁移，先更新 API。ADMIN_TEST_REVIEW=1 在隔离双企业中验证上述目录和原复核流程。


## 编辑成员前后核对

2026-12-27 PST。管理员修改已有成员时，先核对字段差异，修改密码只显示意图，不会在对照区回显。未改字段不随姓名、邮箱等资料发送。确认前可返回。若其他窗口先保存，出现版本冲突后可保留输入核对服务器资料，显式选择放弃输入才会采用读取结果。编辑响应丢失时禁止直接重发，可核对当前可见资料。密码是否已经重置无法从查询得知。关闭窗口不保留草稿。新增账号仍走原流程。

成员列表新增 editVersion。GET /api/organization/members/:userId/snapshot 返回企业内的本人可管理表单，PUT /api/organization/members/:userId/checked 要求系统管理员、CSRF 和 expectedVersion。按成员 updatedAt 在加载和保存前各复核一次，版本不同返回 409。最终读取到实际保存间仍有并发窗口，时间戳粒度有限，关联岗位和组织自身变化不在该标记内。多人维护请协调时段。无迁移，先升级 API。旧 PUT 保留兼容，旧客户端不校验版本。若打开时旧 API 未提供标记，页面提示风险且仅提交变更项，已带版本的修改失败不会降级重试。可用 ADMIN_TEST_REVIEW=1 在独立测试环境验证。


## 组织目录与层级核对

2026-12-27 PST。系统管理员可在目录按名称、编码和类型查找，点击路径上溯，在所选组织内继续核对下级。可排查同名、缺码、本节点停用，以及自身启用但存在停用上级的组织。目录状态不代表成员有效权限。默认每页最多 12 行，详情标题始终标明操作对象，切换「浏览层级」可展开树。创建成功后选中新节点。刷新失败撤下旧对象，重新读取后再操作。

GET /api/organization/overview?layout=directory 只读本企业平铺组织。旧 API 忽略此参数时仍可按原 organizations 使用，未带参数时保留完整树及岗位给成员页。仅减少目录的重复传输与默认渲染量，仍一次读取安全上限内的全量组织。无迁移，可独立回退。ADMIN_TEST_ORG_DIRECTORY=1 在单独的合成企业目录执行对照。


## 空组织删除前核对

2026-12-27 PST。管理员先选定组织，点击「核对组织引用」。范围包括本企业直属下级、按主组织或多选关联去重的成员、显式组织数据范围，含停用成员。两类人数可重叠。若仍有这些引用，业务指针标记为尚未检查，先处理明确阻塞项再复查。均为零时只显示业务指针是否存在，不返回表名、字段名或业务明细。仅覆盖现有组织引用规则，不能识别自由文本或外部系统依赖。

GET /api/organization/nodes/:organizationId/dependencies 仅供本企业系统管理员，按账号与企业每分钟 24 次，不缓存。原 DELETE 仍单独验证管理员、CSRF、当前企业、下级、成员和业务引用，不采信预检回执。检查与实际删除之间没有跨表事务保证，操作前应暂停并发配置并备份。删除结果未知时先刷新，禁止凭旧列表重发。原 API 不提供只读核对，先升级 API，无迁移。ADMIN_TEST_ORG_GUARD=1 仅在隔离集群合成组织中验证。


配套主干验收可在构建相邻 Web 后，运行 `ADMIN_TEST_WEATHER=off ADMIN_TEST_QUERY=1 npm run test:integration`。临时同源站点直接提供 Web 手册的关闭示例，阻断并统计跨源 HTTP 请求与设备定位尝试，验证真实登录、首页恢复、业务表检索和 CSV。与 `ADMIN_TEST_WEATHER=1` 的合成天气交互场景分开运行。

## 个人记工簿（主干）

首页可按工作日登记实耗、从旧累计划入、移记和撤销，按自然周核对可用时间与页面分布，并下载明细。见[使用和回退说明](docs/SYSTEM_USAGE.md#按工作日记工与周报)。先更新 API，再更新 Web，沿用已有工作区迁移。

## 待办执行与跟进（主干）

从首页拆分事项、复用步骤、跟进阻塞和核对按期交付。含旧数据与回退边界的[操作手册](docs/SYSTEM_USAGE.md#任务执行跟进与按期回顾)。升级顺序为 API、Web，无新增迁移。

## 运营报表（主干）

从「经营试算」核对装箱、抽检、规格、销售、核销、进出与分布，筛选异常分组并按需要下载。参见[口径及算例](docs/SYSTEM_USAGE.md#运营数值核对)。先更新 API，再更新 Web，数据库结构不变。

## 个人时段计划（主干）

[安排准确时段、按空档试排与出勤日改期](docs/SYSTEM_USAGE.md#时段计划与工作日排期)。与截止日和实耗分开记录，先升级 API，再升级 Web，无新增迁移。

在个人视图切换为业务卡片，可[临时查找、按组小计、定位原行](docs/SYSTEM_USAGE.md#本页查找与小计)。只操作本页已加载的可见字段，导出范围不变。开发环境的 `.nvmrc` 已与 CI 的 Node.js 24.24.0 对齐。

物料清单可在导入前检查重复和空格，按需拼接编码、还原会计数、补齐前导零或仅处理选定行。参见[整理及预检步骤](docs/SYSTEM_USAGE.md#导入前核对编码和数量)。

[交接核对](docs/SYSTEM_USAGE.md#待办交接核对)可先找出跟进或时段晚于截止的事项，再逐条勾选生成简报。只在本机下载，不转派任务。
