# 安全架构与运维说明

## 目标架构

```mermaid
flowchart LR
  Browser["Vue 管理端"] -->|"HTTPS /api\nHttpOnly Cookie + CSRF"| BFF["Express BFF\n认证、RBAC、租户边界、上传校验"]
  BFF -->|"localhost only\nMaster Key"| Parse["Parse Server\n内部数据引擎"]
  Parse --> PostgreSQL["PostgreSQL"]
  BFF -->|"参数化 SQL"| CollabDB[("PostgreSQL collab Schema")]
  BFF -->|"受控随机对象键"| CollabFiles["协同文件存储"]
  BFF -. "可选、短时 JWT" .-> Office["ONLYOFFICE Document Server"]
  Admin["受控运维终端"] -. "SSH / 私网" .-> Parse
```

浏览器不再访问 `/parse`、Parse Dashboard 或数据库；`PARSE_MASTER_KEY`、数据库 URI 和 JWT 密钥只存在于服务端 `.env`。

公共 BFF 的 `/healthz` 与 `/api/health` 仍为轻量存活探针；新增 `/api/readiness` 仅检查内部 Parse health 状态，超时 2 秒，合并并发探测并缓存 1 秒，不访问业务数据、跟随重定向或泄露内部 URL。数据库完整性仍由隔离集成测试等其他监控确认。

登录和会话恢复 DTO 提供当前签发 JWT 的准确到期时间，不暴露内部会话 ID。认证 Cookie 不接受重复值或坏编码；其他 Cookie 不参与会话解析。CSRF 校验对缺失认证上下文的写操作默认拒绝。上传同时限制 multipart 字段数量与单字段大小。

## 已消除的主要风险

| 原问题 | 风险 | 当前控制措施 |
| --- | --- | --- |
| 前端下发 Parse Master Key | 任意人可读取、修改、删库 | 前端改为 BFF 适配层，服务端密钥环境变量化 |
| Parse / Dashboard 暴露在公网 | 数据库管理面和 REST API 被直接攻击 | Parse 仅监听 `127.0.0.1:1337`；默认不随应用安装 Dashboard |
| 公共 ACL、客户端建表 | 越权访问、任意建表 | BFF 使用服务端 RBAC；新建类默认私有 CLP；客户端建类关闭 |
| 伪造 `companyId` / 前端按钮权限 | 跨租户读写 | 用户、公司、角色从签名会话解析；服务端覆盖租户条件 |
| 岗位页面或按钮权限仅由前端隐藏 | 直接调用接口绕过菜单、按钮限制 | 岗位管理将业务 Route 与逐页 `routePermissions` 写入受控 RBAC 记录；服务端按岗位、页面和操作二次校验，系统岗位及成员的岗位/组织字段只能通过专用接口维护 |
| 删除或绕过组织归属字段 | 跨区域越权、历史数据悬空 | 业务表可显式启用 `organization` Pointer；查询、创建、修改按成员范围与下级组织过滤，字段和被引用的组织均受服务端保护 |
| Token 放在 Web Storage | XSS 后可长期窃取会话 | HttpOnly + SameSite=Strict Cookie，变更请求需 CSRF Header |
| 首页登录统计泄露其他成员活动 | 越权观察、用户行为暴露 | 登录活动记录使用私有 CLP；`/api/dashboard/overview` 固定按 `req.auth.user` 与 `req.auth.company` 过滤，只返回当前账号的汇总 |
| 任意上传路径和文件名 | 路径穿越、任意文件写入 | 鉴权、白名单 MIME、大小上限、随机文件名、根目录校验 |
| 老旧依赖与 XLSX 导出 | 已知漏洞和供应链维护成本 | 更新运行时依赖；移除 Parse 浏览器 SDK、富文本/XLSX 依赖；CSV 导出防公式注入 |
| 把协同文档当作普通 Parse 数据类 | ACL、版本和文件边界不一致 | 文档元数据使用独立 `collab` Schema，服务层统一执行 Company、组织、页面权限和文档 ACL |
| 把企业内公开误作匿名链接 | 未登录外部访问文档 | `company_public` 只对同 Company 内已登录且符合组织范围的成员开放；匿名分享首期关闭 |
| 未配置编辑器却伪造实时协同 | 用户误以为内容已保存或已同步 | editor-config 返回明确待部署状态；当前不启用自研 WebSocket/CRDT，在线协同由 ONLYOFFICE 提供 |
| 回调或文件服务绕过浏览器会话 | 伪造保存、SSRF 或旧权限令牌继续使用 | Office 文件和回调使用独立短时 JWT，校验 document/company/accessVersion；回调下载地址限制在受信 Office Origin |

## 首次部署

1. 备份 PostgreSQL，并立即轮换旧的数据库口令、Parse App ID / Master Key、JWT 密钥和任何曾提交的 TLS 私钥。
2. 复制 `.env.example` 为 `.env`，填入随机高强度值。建议使用独立、最小权限的 PostgreSQL 应用账号。
3. 启动 API：`npm ci && npm start`。公网只反向代理到 `3000`；不要发布 `1337`。
4. 在 API 已启动的受控终端运行一次 `npm run seed:initial`。它不再创建固定默认密码，必须提供 `INITIAL_ADMIN_*`。
5. 部署前端产物，并将 `/api` 反向代理至 API 的 `3000` 端口。开发时 `vue.config.js` 已完成该代理。
6. 执行 `npm run migrate:collab` 创建或升级协同 PostgreSQL Schema；该脚本按迁移版本幂等运行，使用 `COLLAB_DATABASE_URI`，未设置时复用 `DATABASE_URI`。
7. 验证现有记录都带有 `company` 指针后，运行 `npm run security:harden` 将已有 Parse 类的 CLP 收紧为私有。此命令需在 Parse 内部端点可达时运行。

## 运行约束

- 摄像头独立模块包含 `CameraOrganization`、`CameraDevice`、`CameraMember`、`CameraVideo` 四个受保护权限目标。组织/成员/设备归属保存在私有 `camera` Schema，平台 Company 是租户边界，普通账号同时受真实页面RBAC与视频成员归属/下级范围限制；没有有效视频成员关系时无设备访问。读取HLS/MP4/封面每次重新校验，移除成员或停用祖先节点后旧媒体URL也会失效。释放自己创建的媒体连接只需所有权，避免撤权后无法清理任务。
- `camera.organizations` 的父节点、设备归属和成员归属使用含 `company_id` 的复合外键，组织移动和成员授权通过企业级事务锁串行，避免并发产生环路。旧设备不自动推断组织，未分配项仅平台管理员可维护；旧设备Route保持objectId并迁入 `camera.workspace` 模块。
- 视频中心支持任意1–16分屏。预览/设备回放用 `CAMERA_MAX_LIVE_STREAMS`（默认32）独立配额，服务器录像用 `CAMERA_MAX_STREAMS`（默认8）；每浏览器同时启动最多4条。个人视图仅保存当前用户的设备UUID/分屏数，每次读取按当前权限裁剪；审计只写明确动作和脱敏摘要，保留每企业最新10000条。详见 [独立模块指南](CAMERA_WORKSPACE_GUIDE.md)。

- IPC 设备由私有 PostgreSQL `camera.devices` 保存（`migrations/camera`），不会映射成可由通用 Parse API 访问的业务表；`CameraDevice` 是受保护的权限目标，保留 `system.camera` Route 的标识并指向 `/camera/devices/index`。服务端复用页面 RBAC，所有记录固定绑定 `req.auth.companyId`；跨租户媒体和封面均拒绝访问。设备凭据使用独立 `CAMERA_ENCRYPTION_KEY` 进行 AES-256-GCM 加密。
- `camera-network.service` 仅接受白名单私网 IPv4，在服务端执行有界 WS-Discovery 与 ONVIF HTTP SOAP（WS-Security / HTTP Digest），不跟随 HTTP 重定向；设备返回的服务和 RTSP 地址必须同 IP。`camera-media.service` 用无 shell 的 FFmpeg 进程输出私有 HLS/MP4；`camera-replay.service` 提供仅环回监听的单连接 Profile G RTSP 桥，重算 Digest 并注入绝对 UTC 回放范围。需使用网络出口限制约束不可信设备的 RTSP 重定向。
- IPC 默认单 BFF 实例、最多8个录像任务与32个独立实时预览/设备回放任务，设备配置每企业最多500条。录像每段最长五分钟/128 MiB，保留期与配额自动清理最旧完整段；未完成段在退出或更换连接配置时丢弃。回放 HLS 缓存有额外磁盘占用，真实设备协议支持需逐型号验收。完整部署和功能边界见 [IPC 指南](IPC_CAMERA_GUIDE.md)。

- `npm run audit:prod` 必须保持无 high / critical；CI 会执行此检查。
- Dashboard 若确有运维需要，应作为独立、短时、私网工具运行，不得挂载到业务域名。
- 协同文件默认位于 `resources/collab`，必须位于静态资源根目录之外；生产环境应替换为受控、可备份的对象存储或共享存储。
- `COLLAB_DATABASE_URI` 可以与 Parse 使用同一 PostgreSQL 实例，但生产建议使用独立最小权限账号；迁移只执行 `admin_server/migrations/collab` 中的版本化 SQL。
- 每个协同文档可保存独立的 `storage_limit_bytes`（1 KB 至 1 TB）；服务端在导入、Office 保存和历史版本恢复前校验当前快照大小，未设置时仍执行 `COLLAB_MAX_FILE_BYTES` 的单文件保护。
- 文档活动记录写入追加式 `collab.document_audit_events`，包括 Office 自动保存、导入、恢复、版本、下载和权限/设置变更；历史查询按当前 Company 与文档 ACL 分页返回，不暴露物理对象键。
- `company_public` 不是匿名分享；匿名 token、下载链接和外部协作者首期未启用。
- 当前没有自研 WebSocket、CRDT/OT、Redis 广播或连接失效服务。`COLLAB_WS_MAX_CONNECTIONS`、`COLLAB_SNAPSHOT_INTERVAL` 是未来自研路线的保护性预留配置，不代表当前已提供这些能力。
- 配置 ONLYOFFICE 时，浏览器地址使用 `OFFICE_DOCUMENT_SERVER_URL`，BFF 内部访问使用 `OFFICE_INTERNAL_URL`；`OFFICE_JWT_SECRET` 只存在服务端。编辑器下发 `lang=zh`、`region=zh-CN` 和不可切换的 `coEditing.mode=fast`，由 Document Server 广播远程选区并在悬停时显示服务端可信的 `user.name`。Office 回调和文件读取均不依赖浏览器 Cookie/CSRF，而依赖独立令牌：文件读取令牌短时有效，回调令牌覆盖一次工作日编辑窗口，并始终绑定文档、Company 和 `access_version`。
- 富文本字段现在以纯文本编辑，避免将不可信 HTML 直接存储和回显。若业务必须恢复富文本，请先引入服务端白名单清洗和 CSP 评审。
- CSV 适用于 Excel 打开和数据交换；导出程序会转义公式前缀以防 CSV 注入。
- `LoginActivity` 是 BFF 内部统计类：在首次成功登录时按需创建，带有私有 CLP，不出现在低代码 Schema 管理页面，也不能通过通用数据 API 查询。它只保存 Company、用户指针、内部会话关联 ID 与创建时间；不保存 IP、密码或浏览器指纹。
- 此次未改写 Git 历史。已被提交过的 `ssl/*.key` / `ssl/*.pem` 必须吊销并在确认协作影响后用仓库历史清理流程移除。

### 协同导入的一致性

初次读取文档时校验当前租户、组织、页面和编辑授权。完成受控文件校验后，在同一文档行的 `FOR UPDATE` 锁内核对活动状态与 `access_version`，再分配修订号。分享配置或所有权已变化时回滚事务并清除未引用文件。该版本只反映文档 ACL 变化，平台岗位与组织权限仍在请求时检查。

### 个人登录设备管理（1.2.0）

登录后调用 `GET /api/account/sessions` 查看本人当前会话和最近 50 次其他有效登录。只返回设备摘要、记录 ID 和活动时间。`POST /api/account/sessions/revoke` 需 CSRF，提交已确认的 `objectIds`（1–50 个互异记录 ID）。当前会话、非本人、已失效或跨企业目标均在写入前整批拒绝。客户端不能指定身份。用户更换企业后，旧企业签发且已登记的登录会被拒绝。

### 组织成员复核（1.3.0）

`GET /api/organization/member-review` 只面向当前企业系统管理员。`organizationId` 与 `includeDescendants` 限定组织，`category` 接受 all、disabled、delegates 或 missingRole，`searchBy` 仅支持 username、name，`keyword` 最长 64 字符。分类统计包含同范围的全部匹配记录，明细按创建时间与 ID 倒序分页，最多 100 行。复核不返回联系方式或组织权限明细。普通成员查询只取必要字段，不展开岗位与组织对象。

### 动态表格查询与跨页导出（1.4.0）

已授权的 `POST /api/data/query` 按真实 Schema 解析数字区间。`greaterThanOrEqualTo` 和 `lessThanOrEqualTo` 接受有限数值，拒绝反向、重复或与同字段其他条件冲突的范围。`sort: { field, direction }` 支持 asc 或 desc，限制为真实的单层标量字段，用 objectId 同向打破并列，并回传实际排序。不得混用旧 `descending`；旧协议限最多五个合法排序列。企业和组织范围单独构造，计数、分页和导出重查均需授权。

### 岗位变更预览

在“岗位管理 → 编辑权限”修改名称、勾选页面或调整按钮后，点击“预览变更”。按页面核对新增、移除和调整的权限，再翻页查看关联成员与停用人数。“返回编辑”保留草稿，“取消”放弃本次修改。预览只比较可配置页面，实际数据访问还受账号状态、系统管理员身份和组织范围约束。预览不会锁定配置；多人编辑时保存前请重新核对。

系统管理员通过 `POST /api/positions/:positionId/preview` 携带 CSRF、`pagePermissions` 完整草稿、可选 `name` 与 `page`（正整数，默认 1）预览当前企业的普通岗位。复用保存的页面和按钮校验，按配置的页面返回差异、成员数量、停用数量及每页 10 人。仅读取，不修复配置。动态业务授权同时校验企业、岗位和路由；旧数据中的跨企业授权、非数组权限将失效。升级前复核此类历史记录，必要时通过本企业岗位管理重新授权。

在隔离后端独立执行 `ADMIN_TEST_POSITION=1 npm run test:integration`，验证普通成员、CSRF、跨租户、11 位成员分页、取消后数据不变、390px 与历史错配授权。不要把所有领域的登录测试叠加在同一集群，以免触发登录限流。

## 运行时边界

生产容器默认 node 用户，仅存储和日志路径可写，构建时校验关键依赖和编码器。挂载、权限与回滚见 [容器验收](RUNTIME.md)。

## 个人工作区

浏览器经 authenticate、CSRF 与业务表授权调用 /api/account/views/:className。服务拒绝平台类和无 Company 边界的表，交叉检查企业 Schema 及物理字段，读取时对失效视图隐藏条件。只保存已验证的标量定义，按 company_id、user_id、scope 唯一隔离。原子版本更新避免多窗口覆盖，参数化 SQL 不拼接表名。私有 PostgreSQL Schema 不注册到 Parse，最多增加三个连接。未执行迁移时返回 503，不创建业务数据。所有记录查询和导出仍通过原有 BFF 的 RBAC 与组织范围检查。

工作台仅在 desk 范围内保存页面 ID、个人事项与可选的最近访问。每次读写先查当前企业启用模块与子路由，交叉校验 Route 所属企业和角色的页面 ID。只返回可见关联事项，清理操作不触达隐藏任务。已启用历史的用户每次打开不同菜单最多增加一次请求。所有实际页面操作继续经过原授权服务。文本按普通字符串展示，禁止将标题作为 HTML 或跳转目标。

建表预检只有管理员可用，输入不成为动态代码。只向本人返回问题、警告和计数，不返回其他租户元数据，也不会保留类名。表结构继续使用受控 Schema API，服务端强制加入公司字段及私有 CLP，用户的字段配置不具备权限含义。旧版客户端不需预检令牌。元数据写入故障不执行破坏性表删除。

### 企业配置检查

`GET /api/governance/report` 位于 `authenticate` 之后，`governanceReport` 在任何查询前校验 `isAdmin`，只使用会话所属企业。7 类配置按企业和字段投影读取，物理 Schema 仅与本企业已配置的业务表在进程内比对，不返回其他表定义、账号身份、行数据或凭据。响应 `no-store`。`buildReport` 在内存中关联，限制源记录、关联数、问题与结果数量。此配置报告不参与授权，也不修复配置。桌面及窄屏跨仓检查使用 `ADMIN_TEST_GOVERNANCE=1 npm run test:integration`，含视图回归。

### 授权业务核对

`POST /api/data/analysis/snapshot` 在认证和 CSRF 检查后进入 `analysis.service`。通过 `businessFields` 取企业业务配置与真实 Schema 的交集，仅允许展示标量投影与配置过的标量筛选。通过 `queryRecords` 重新进行岗位操作校验，并再次合并企业及组织条件。调用方不能提交 include、原始查询、偏移或任意路径。上限 500 行、24 列、1 MiB 行值，结果仅含列标识、类型、读取时间与标量矩阵。检查 HTTP 返回禁止缓存，不写入个人工作区。

`ADMIN_TEST_ANALYSIS=1 npm run test:integration` 验证接口，另配 `ADMIN_TEST_FIRST_USE=1 ADMIN_TEST_STARTER=1 ADMIN_TEST_ANALYSIS=1` 通过真实管理界面从零建表并完成业务核对。分别指定 `ADMIN_TEST_WIDTH=1440` 和 `390`。带分析的运行加入额外操作，不参与首次使用基线计时。

### 受控导入与质量规则

`POST /api/intake` 经会话、CSRF 和按企业及用户的限流器。`businessFields` 取授权企业配置与真实 Schema 交集，检查列只支持可见、可编辑的标量。已有行检查复用分析服务。导入预检与执行均校验新增权限、组织范围和当前规则，复用既有字段清理及指针处理。规则由管理员按版本更新，映射通过本人偏好存储。工作区升级 `002_intake.sql` 不修改 Parse 表。摘要和凭据绑定本人、企业、类别、规范化行、规则版本、组织和列。预检不写业务行；过期预检在下次同范围生成时清理。

确认时原子领取凭据，使用 `Parse.Object.saveAll` 的事务选项写入。回执和 Parse 写入没有跨服务事务，未知结果不开放自动重放。长期回执只记录批次、状态、企业与用户标识、表名、行数、时间和摘要，未持久化原始行副本。数据库管理员需按组织保留策略管理。复验可分别运行 `ADMIN_TEST_INTAKE=1 npm run test:integration` 和追加 `ADMIN_TEST_FIRST_USE=1 ADMIN_TEST_STARTER=1 ADMIN_TEST_WIDTH=390` 的浏览器场景。

### 业务页开通与诊断

`POST /api/account/setup` 经过 authenticate、csrfGuard、账户限流和企业管理员检查。read/start/finish 使用本人 page-setup 版本及业务类名，变更要求当前 revision。diagnose 只接受当前版本及本企业成员 ID，复核实时身份、岗位关联、组织范围和四项 authorizeAction。无成员登录、密码或业务数据返回，无越权代办。`ADMIN_TEST_SETUP=1 ADMIN_TEST_VIEWS=1` 测边界，另在 `ADMIN_TEST_FIRST_USE=1 ADMIN_TEST_STARTER=1 ADMIN_TEST_SETUP=1` 下从原始初始化进入浏览器。

### 业务复核

`POST /api/review` 在认证后执行 CSRF、限流、企业业务表校验。申请、消息和事件都在私有工作区 003，申请与结论通过条件更新和 PostgreSQL 事务绑定事件及收件箱。仅管理员配置、审批、查看企业队列和事件，禁止自审。普通成员只能处理本人申请和通知。请求先按企业、表、本人或管理身份限定，再按当前 queryRecords 过滤原业务记录。事件不存放完整业务行，审计说明及人员标识属于企业内部数据。业务表与复核的时间戳检查没有跨服务锁。事件无修改接口，不提供数据库管理员级防篡改保证。

`ADMIN_TEST_FLOW=1 npm run test:integration` 验证状态冲突、跨企、撤权和消息。另加 `ADMIN_TEST_FIRST_USE=1 ADMIN_TEST_STARTER=1` 执行双账号送审、真实 CSV 与站内消息路径。宽度 390 和 1440 分开运行。

### 质量规则配置历史

`POST /api/intake` 的 historyList、exportPolicy、comparePolicy、applyPolicy 仅企业管理员可用，复用表权限、限流和 CSRF。004 按企业、表、版本建立私有历史。手工保存、移交和恢复通过同一 PostgreSQL 语句写当前版本与历史。移交预览摘要用于检测输入变化，不作为授权凭据，提交需重新鉴权和复算。没有连接其他环境或执行上传内容的路径。`ADMIN_TEST_INTAKE=1 ADMIN_TEST_POLICY=1` 覆盖跨租户及竞争，另加 `ADMIN_TEST_FIRST_USE=1 ADMIN_TEST_STARTER=1` 复测实际文件和两种宽度。

### 岗位视图和个人指标

`POST /api/boards` 使用 authenticate、csrfGuard、账户限流。岗位视图在私有工作区 005，企业管理员显式发布前核对岗位页面与查询权限；读取时再次使用真实公司与当前角色。停用或撤回不更改授权。个人指标用按公司、用户、表隔离的 preferences；每次按需调用受限分析，客户端不能提交聚合表达式。移除未授权配置不会删除业务记录。

隔离环境运行 `ADMIN_TEST_BOARDS=1 npm run test:integration`，再增加 `ADMIN_TEST_FIRST_USE=1 ADMIN_TEST_STARTER=1` 检查管理员发布和操作员应用、设置指标、导出并回看业务行。

### 权限中心

`POST /api/access` 在会话认证之后，按企业与账号限流，要求 CSRF。本人快照只在现有工作区按用户和页面保存，更新时再查岗位、唯一动态路由、实际权限和组织范围，比较快照与 revision。管理员不能读成员的私有基准。

006 新建变更与复查记录，撤销 PUBLIC 权限。唯一索引限制同企同人同页面同权项同时一件在办。状态转换使用含企业和原状态的条件更新，成员只能撤回本人待处理项。批准和结案分别要求仍待调整、实际已生效。仅管理员可登记他人结论。复查按人员与页面取最新登记，旧结论保留。查询 Parse 与写 PostgreSQL 没有跨服务锁，记录不能作为后续放行依据。成员、岗位、组织、业务页或数据授权均由原入口执行。

隔离实例运行 `ADMIN_TEST_ACCESS=1 npm run test:integration`，覆盖跨企、撤岗、冲突、实际改权和恢复、过期复查。另加 `ADMIN_TEST_FIRST_USE=1 ADMIN_TEST_STARTER=1` 和 `ADMIN_TEST_WIDTH=390` 或 `1440`，通过管理员与只读成员的实际首页入口验收。

### 个人记录夹和逐行讨论

`POST /api/records` 复用已登录用户、企业、CSRF 和独立限流。先检查唯一业务表元数据、真实查询权，再用现有 `queryRecords` 按行号在当前企业和组织范围取数。记录夹只保存本人分组、标识、组织和更新时间。列表批量查最多 60 项，业务值仅作有限投影。组织指针缺失的受控表记录不参与讨论。成员和页面名称只对管理员在当前企业按页批量读取。

007 新建讨论策略和逐行讨论表，撤销 PUBLIC。默认关闭，写入校验策略版本、行更新时间与讨论版本。短事务在工作区中锁策略和单行讨论。首次并发由主键阻止双写。业务行和权限在事务前复查，不提供跨服务锁。原行组织变化后按新组织隔离。按内部信息管理讨论内容、备份和删除保留期，不应重用表与行标识。

隔离执行 `ADMIN_TEST_RECORDS=1 npm run test:integration`，再加 `ADMIN_TEST_FIRST_USE=1 ADMIN_TEST_STARTER=1 ADMIN_TEST_WIDTH=390` 或 `1440` 验证实际用户路径。配套 0.10.0 默认生产构建可另加 `ADMIN_TEST_SPLIT=1`，在浏览器资源时间线检查受保护布局的加载时机。相邻旧 Web 不开此项。

### 规则试算与导入诊断

`POST /api/intake` 增加 `trial`。服务核对当前管理员、企业、表、查询权限、版本和草稿格式。只读取一次当前规则与草稿字段并集的授权查询结果，最多 24 列、500 行、1 MiB。按数据行序号、字段、规则种类比较，两边都有的问题计为持续。仅返回计数、变动的字段与原因。试算不生成预检凭据或历史，不替代写入时的冲突验证。

导入期间按每个唯一性规则对非空且合法的值查重，单次只取匹配的 32 条。结果可能被同一个值占满，后续仅再查未命中的值。每次必须至少消除一个候选值或整次查询结束，每列最多 20 次查询，仍应用既有企业和组织边界。多个查询之间不承诺事务快照。高度倾斜数据可能增加往返次数。业务行未增加唯一约束。

### 权限中心的检索与回溯

沿用 `POST /api/access` 会话、来源、CSRF、限流和禁止缓存。目录 `directory` 只接受姓名字面片段或 #成员标识，按本企业、在用状态、系统岗位与管理员名单过滤后按姓名和标识排序，取 21 条判断是否还有下一组。旧 `people` 为旧版保留。新目录按页读取，跨页存在并发变更时应按标识定位。

`backlog` 用同一条 SQL 统计申请和每人每页最近结论。`timeline` 只合并本企业相同成员和页面的办理时间、决定与说明。`previous` 按相同排序查询前一份复查，返回变化类别，不返回旧组织名单。三个入口均只对管理员开放。成员即使传入其他人标识也不能读取其申请。复查与申请表结构不变，仍按原权限边界进行在线核验。

### 岗位视图目录

`/api/boards` 继续支持旧 `shared`。新 `catalog` 绑定当前企业和业务表，每次多取一条判断下一页。普通成员仅能查询本岗位生效项，配置过时则从结果中排除，因此可出现空页。`resolve` 按标识重读单项，验证权限、岗位、字段类型及期限。历史仅返回管理员元数据，管理员导出不含原条件。发布名与标识仍需保护。

`replace` 核对新字段、接收岗位分配和查询权，以同一条 SQL 撤回原发布并新增同岗位新标识。以发布标识作为并发条件，不改写旧定义。`retire` 最多锁定 20 个本表有效标识，按标识排序加锁且全部匹配才执行。失败不重放。原发布人信息不会变为撤回操作人的身份，历史目录不具备完整操作审计能力。

### 复核清单分段与通知批改

`/api/review` 清单未提供 `part` 时沿用 500 项上限。提供 1 至 20 的段号时最多读取 2000 条符合 SQL 条件的工作区候选。原记录标识先去重，按最多 500 个一组复用当前企业、组织与查询权。先剔除不可见的记录，再计算可见数量并切成每段 100 项。超过候选上限仍返回 422，不得将部分结果当成全量。每次翻段都重查，跨段没有一致性快照。

`markMany` 只接受本人当页至多 6 对通知编号和版本。逐单核对申请人、原记录可见性，再在工作区按指定版本和收件人锁定全部通知。无变化项不递增版本，若全部无变化或存在冲突则拒绝。不会修改审批，也没有批量同意入口。Parse 权限核验与工作区更新分属两次读取，不承诺跨服务事务。

### 登录入口与资源验证

仅新增可选隔离 Chromium 验收和入口资源计量。登录后继续站内路径由 Web 控制，BFF 的认证、租户与原始业务权限不变。端到端测试额外核实无权用户直接访问真实个人视图接口仍获 403。不需要数据库迁移。

### 引用与跟进版本

私有备注、日期和结清所依据的业务版本存入本人按表隔离的 preferences JSON，不写共享讨论、不复制行内容。工作区写入使用单次版本条件更新。按行查阅、改组、跟进或清理都通过现行租户、岗位、组织和原始组织比对。不可见引用只返回随机引用标识及失效标志。Parse 回查与偏好写入跨存储，不能保证行在二者之间静止。下次加载重新检查范围、隐藏失效数据并将已变化的已完成项恢复为待跟进。清理只处理个人引用，应在权限稳定时确认。

按标识回查的复核与记录夹不消费总数，通过内部参数省去 Parse count。公开查询仍按正常条件计数，客户端不能通过请求体关闭。导入查重、分析等依赖总量的入口维持既有逻辑。

### 指标计数与草稿

`queryRecords` 的只计数与免计数均由服务内部参数控制，不能从 HTTP 输入指定。只计数仍走相同的表、列、角色、组织和查询条件检查，使用 Parse count，不拉取业务行。数值卡按原限额取回一列授权值。同一请求按读取方式、字段和筛选复用同一读取结果或错误，跨请求不缓存。不同条件不保证同一数据库时间点。每次主动操作重新验权，定义修改与次序使用工作区条件写。

指标求和及平均按输入数值的最短十进制表示转换为整数后对齐，最终返回有限 JS 数值。避免中间溢出及典型阈值误报。原数据已受双精度限制，不适用于要求精确财务结算的场景。缺失值仍不参加数值统计。

### 专项诊断与投影

本批仅扩展隔离测试。核对仍由服务端 `/api/data/analysis/snapshot` 执行现行表、组织和过滤条件校验。浏览器在已获授权的有限列上计算结果，选取新列后重新请求快照。测试区分个人隐藏列和服务端授权边界。没有新增业务写入、迁移和持久化结果。

### 个人排期及并发边界

复用 `/api/account/desk` 已登录、CSRF、防缓存和 `preferences` 的企业、本人、作用域复合键。当前可见菜单从 Parse 读取，每个批次复核目标，工作区变更只在内存副本完成，按 revision 进行一次 PostgreSQL 条件写入。两个并发版本最多成功一个。菜单授权与工作区不共享事务，不能保证请求期间并发撤岗即时同步。下一次读取和写入重新过滤，用户下载的文件无法追回。

批次最多对 60 个现有项做重复判断，保留隐藏记录，限制 12 个创建日期或 20 项改期与完成。前端仅计算有限日期集合，服务端验证每个日期及整批状态，不保存时区或周期规则，不提供定时任务、外部日历回调或额外权限。

### 岗位交接与覆盖计算

沿用 `GET /api/governance/report` 和请求时管理员校验。非删除成员按公司和 objectId 游标每段读取 500 条，额外取 1 条判尾，最多接受 5000 人。只取岗位、组织关联、范围、冻结截止和内部主键。冻结中的普通成员不计在岗。普通岗位、动态页只返回按本次顺序的序号、展示名和配置汇总，不返回成员标识或明细。快照不跨表加锁，交接前重新确认。有效配置只作为核对参考。

矩阵按各岗位实际勾选与有授权记录的页面并集展开，保留岗位管理记录优先规则。检查关联字段时还会比较 Pointer 和 Relation 目标。无数据库写入或新环境要求。隔离验证 `ADMIN_TEST_GOVERNANCE=1 ADMIN_TEST_CONTINUITY=1 npm run test:integration` 在一次性数据库建立合成成员与岗位，核对边界、桌面及窄屏和真实下载。

## 业务表单与版本核对

通用业务行 PUT 和 DELETE 在认证、CSRF、操作许可之后，以企业、类、行标识作为参数化的 PostgreSQL 事务咨询锁键，按当前组织范围重新读取，才比较可选的 `ifUpdatedAt`。格式为列表的完整 UTC 毫秒时间。格式错误 400，越界 404，版本变化 `ROW_CHANGED` 或同键占用 `ROW_BUSY` 返回 409。锁连接不可用 503。冲突响应不携带原行。只复用工作区连接池，不依赖新增表。平台类不使用此锁。

此锁协调接入同一协议的通用接口。Parse 仍独立提交。旧请求不带版本时没有过期保护，锁连接中断、毫秒版本相同、其他写入途径和旧服务实例混跑不具备数据库级比较交换保证。先更新全部 API 再换 Web，回退先切 Web，无新增迁移。断线时需查清写入结果后再决定是否重试。

## 业务检索与临时历史

核对与视图对普通 ElInput 可筛选文本列新增逐行精确集合，仅允许 1 至 30 个不同的非空单行标量，每项至多 200 字。视图仍有 6000 字节总上限。服务端按列类型区分文本集合与数字或日期区间，个人指标仍先验证视图才生成 containedIn。复用原有列表认证、CSRF、租户及组织过滤，不增加原始查询表达式入口或数据库表。

## 业务数据交接

原有 POST /api/data/query 收到 exportColumns 时走导出前复验。先核对企业业务表、查询权限、物理字段和展示元数据，禁止口令及保留字段，然后在当前组织与租户条件下仅查询传入的 1–500 个标识及修改时间。对外响应不含业务单元格，禁用缓存。分段期间数据仍可能变化，这不是数据库一致性快照。不会主动追踪关联对象内容变化，也不阻止已有读取权限的人另存页面可见信息。未引入新角色和持久化对象。

## 经营试算

POST /api/data/analysis/report 走认证、CSRF、企业和用户联合限流（每进程每分钟 24 次），按业务表的查询及组织权限读取至多三个授权展示列。只返回分组、总计和口径计数，禁止缓存。聚合专用内部选项使这里可查至 2000 行，原列表和明细核对仍限制 500 行。UTF-8 二维投影超过 1 MiB 时逐行提前拒绝，不能限制上游 Parse 已加载的原始结果大小。数量变化、组数超过 100 或结果超出范围时抛出 422。文本分组最长 120 个 UTF-16 码元，可能包含业务信息。当前查询不提供跨并发修改的快照隔离。十进制按收到的有限数值转换为整数单位计算，输出仍有 JavaScript 数值精度限制。

## 讨论跟进

现有 POST /api/records 在同一认证、CSRF 与限流下提供 digest、readThread 和 unreadThread。摘要一次读取至多 100 个行号，按实际可见行和组织键成对关联，检查同版开启策略，只对外提供状态、行号、时间和计数，不返回正文、作者或个人标记原表。定向回复只持久化同一讨论内仍可读的原留言标识。撤回后不从引用中恢复正文。个人已读在工作区 preferences 按企业、用户、表与行组织保存最近 200 个已读版本。持有讨论行锁和策略共享锁期间用同一连接按偏好版本更新，冲突 409。Parse 原行与工作区无跨系统事务，读后变动需刷新。讨论和个人标记均不写业务值，无新迁移。
