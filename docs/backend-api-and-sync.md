# 后端 REST API、多账号同步与 SQLite 迁移

本文档详细记录 `server/` 子系统（Express 5 + `better-sqlite3`）的请求处理管线、安全认证、多账号 Profile SQLite 隔离池、ETag 同步修订协议（PR #668）、批量 REST API（PR #760）以及 SQLite 迁移机制（PR #677）。

- 上游总览：[系统总览架构](./architecture.md)
- 相关文档：[Electron 桌面端架构](./desktop-architecture.md) · [CI/CD 与测试矩阵](./ci-and-testing.md)

---

## 1. 中间件管线与路由挂载顺序

`server/src/index.ts` 中的 `createApp()` 严格按照以下顺序装配中间件与路由，修改顺序可能直接影响安全头、流式传输、限流或 Profile 数据库路由：

| 顺序 | 中间件 / 路由                                        | 核心行为与配置                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---- | ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | **`helmet(...)`**                                    | 配置 CSP：`img-src` 允许 `'self' data: https:`；`connect-src` 包含 `'self'`、GitHub/OpenAI/Gemini/TrendingRSS 等默认直连源及 `CSP_CONNECT_SRC`（逗号分隔扩展）；`script-src` 在全栈模式（存在 `STATIC_DIR`）下使用 `parse5` 解析 `index.html` 内联 `<script>` 并自动计算 SHA-256 哈希（兼容 `@vitejs/plugin-legacy` 且避免 `'unsafe-inline'`）；`CSP_UPGRADE_INSECURE_REQUESTS` 设为 `0`/`false`/`no` 时禁用 `upgrade-insecure-requests` 以支持局域网纯 HTTP 部署。           |
| 2    | **`cors(...)`**                                      | 显式暴露响应头：`ETag`、`Last-Modified`、`X-Poll-Interval`、`X-OAuth-Scopes`、`X-Log-Count`、`Mcp-Session-Id`、`mcp-session-id`、`Retry-After`、`retry-after-ms`、`X-RateLimit-Remaining`、`X-RateLimit-Reset`、`x-ratelimit-remaining`、`RateLimit-Limit`、`RateLimit-Remaining`、`RateLimit-Reset`、`RateLimit-Policy`。允许请求头：`Content-Type`、`Authorization`、`If-None-Match`、`X-GSM-Profile`、`X-MCP-Token`、`Mcp-Session-Id`、`mcp-session-id`、`Last-Event-ID`。 |
| 3    | **`morgan('combined')`**                             | 访问日志写入 `morganLoggerStream`。                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 4    | **`compression(...)`**                               | 阈值 `1024` 字节、压缩级别 `6`，通过 `shouldCompressResponse` 跳过三类请求：<br>1. 携带 `x-no-compression` 请求头；<br>2. 路径匹配 `/mcp`、`/sse`、`/messages` 及其子路径；<br>3. 响应 `Content-Type` 包含 `text/event-stream`（避免缓冲 SSE 流）。                                                                                                                                                                                                                           |
| 5    | **`trust proxy`**                                    | 默认 `false`；通过环境变量 `TRUST_PROXY` 配置（支持 `true`/`false`/非负整数跳数/代理子网字符串；`docker-compose.yml` 分离模式下默认设为 `1`）。                                                                                                                                                                                                                                                                                                                               |
| 6    | **全局限流 `express-rate-limit`**                    | 在 body 解析前生效：`15` 分钟窗口内单 IP 上限 `5000` 次请求，启用 `standardHeaders: true`，`NODE_ENV === 'test'` 时跳过。                                                                                                                                                                                                                                                                                                                                                     |
| 7    | **`express.json({ limit: '50mb' })`**                | 支持大批量仓库、Release 与配置的同步请求体。                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 8    | **`/api` 认证 `authMiddleware`**                     | 除 `GET /api/health` 外，强制校验 `Authorization: Bearer <API_SECRET>`（使用 `crypto.timingSafeEqual` 常量时间比对）。                                                                                                                                                                                                                                                                                                                                                        |
| 9    | **`/api` Profile 上下文 `profileContextMiddleware`** | 复用公共 `bindProfileDbToRequest`（`server/src/middleware/profileContext.ts`），解析并校验 `X-GSM-Profile` 请求头，通过 `AsyncLocalStorage` 将当前请求绑定到对应的隔离 SQLite 连接。                                                                                                                                                                                                                                                                                          |
| 10   | **业务路由挂载**                                     | 按序挂载 `healthRouter`、`profilesRouter`、`repositoriesRouter`、`releasesRouter`、`configsRouter`、`syncRouter`、`authRestoreRouter`、`proxyRouter`、`xtweetRouter`、`telegramRouter`、`logsRouter`、`mcpAdminRouter`、`releaseMonitorRouter`、`forkMonitorRouter`（`xtweetRouter` 与 `telegramRouter` 共享 `server/src/services/publicHtmlProxy.ts`）。                                                                                                                     |
| 11   | **MCP 协议路由 `mountMcpRoutes(app)`**               | 挂载 `/mcp`（Streamable HTTP）、`/mcp/sse`、`/mcp/sse/messages` 及旧版别名 `/sse`、`/messages`。不受 `/api` 认证中间件管辖，使用独立的 `mcpProfileContextMiddleware`（同样复用 `bindProfileDbToRequest`）与 `mcpAuthMiddleware`（读取 SQLite 实时 MCP 开关与 Token）。                                                                                                                                                                                                        |
| 12   | **静态前端 `mountStaticFrontend(app)`**              | 仅当环境变量 `STATIC_DIR` 存在时托管前端静态产物与 SPA 回退路由（全栈单容器模式）。                                                                                                                                                                                                                                                                                                                                                                                           |
| 13   | **全局错误处理 `errorHandler`**                      | 统一捕获未处理异常并返回结构化错误 JSON。                                                                                                                                                                                                                                                                                                                                                                                                                                     |

**调度器生命周期钩子（`server/src/index.ts`）**：`startServer()` 在监听端口就绪后依次调用 `releaseMonitorScheduler.start()` 与 `forkMonitorScheduler.start()` 启动后台 Release 定时轮询调度器与 Fork 只读定时对比调度器；收到退出信号进入优雅关闭流程（`shutdown()`）时成对调用 `releaseMonitorScheduler.stop()` 与 `forkMonitorScheduler.stop()` 停止调度器，随后依次关闭 HTTP Server、销毁代理池并关闭 SQLite 连接。

### 认证与加密密钥解析（`server/src/config.ts`）

- **`API_SECRET`**：默认 **fail-closed**。若未设置 `API_SECRET` 且未显式开启 `ALLOW_INSECURE_NO_AUTH=1|true`（仅限本地开发），服务端启动时自动生成 32 字节随机十六进制密钥并原子写入 `data/.api-secret`（权限 `0o600`），且绝不向日志打印密钥明文。缺失或错误的 Bearer Token 返回 `401`（错误码 `AUTH_NOT_CONFIGURED` 或 `UNAUTHORIZED`）。
- **`ENCRYPTION_KEY`**：用于对 SQLite 中敏感字段（GitHub Token、AI/Embedding API Key、WebDAV 密码、Vector Search Auth Token）进行 AES-256 加密。未提供时自动生成并保存于 `data/.encryption-key`；非 64 位十六进制输入会经 SHA-256 派生为 32 字节密钥。

---

### Sync / REST API 与多账号 SQLite 隔离架构

```mermaid
flowchart TB
  Client["Web UI / 桌面端<br/>/api/* + Bearer API_SECRET"]
  McpClient["AI Agent / MCP 客户端<br/>/mcp · /mcp/sse · /sse + Bearer mcp_token"]

  subgraph Pipeline["Express 5 中间件管线（server/src/index.ts）"]
    Common["helmet · cors · morgan · compression<br/>trust proxy · rateLimit · express.json(50mb)"]
    ApiAuth["/api authMiddleware<br/>timingSafeEqual"]
    McpAuth["/mcp mcpAuthMiddleware<br/>读取 SQLite 实时开关与 Token"]
    Bind["共享 bindProfileDbToRequest<br/>server/src/middleware/profileContext.ts<br/>校验 X-GSM-Profile / ?profile"]
  end

  subgraph Isolation["多账号 SQLite 隔离与连接池"]
    ALS["AsyncLocalStorage<br/>请求级 DB 上下文"]
    Pool["16-Profile LRU 连接池<br/>profileRefCounts 引用计数防热淘汰"]
    DefaultDB[("data/data.db<br/>默认主库")]
    ProfileDB[("data/profiles/p_*.db<br/>隔离 Profile 库")]
    Revisions["7 分片 sync_revisions（事务级显式递增）<br/>repos · releases · ai · webdav<br/>embedding · vectorSearch · settings"]
  end

  subgraph ReleaseBg["Release Monitor 后台调度与通知"]
    RmRouter["releaseMonitorRouter<br/>/api/release-monitor/*"]
    RmScheduler["releaseMonitorScheduler<br/>start() / stop() · ETag 定时轮询<br/>定时摘要（daily / weekly）· CVE/破坏性变更提取"]
    Webhook["外部 Webhook 通知<br/>企微 · 钉钉 · Telegram · ntfy · Bark · 通用 JSON"]
  end

  subgraph ForkBg["Fork Monitor 后台只读定时对比"]
    FmRouter["forkMonitorRouter<br/>/api/fork-monitor/*"]
    FmScheduler["forkMonitorScheduler<br/>start() / stop() · 多分支只读定时对比<br/>tracked_branches(上限 5) · upstream_missing"]
  end

  subgraph CacheBranch["读接口与代理缓存契约"]
    NormalRead["普通脱敏读接口<br/>checkSliceNotModified + 弱 ETag<br/>Cache-Control: no-cache -> 304 短路"]
    DecryptRead["?decrypt=true 配置读接口<br/>跳过 checkSliceNotModified · sendNoStoreJson<br/>移除 ETag · Cache-Control: no-store, no-cache, must-revalidate"]
    ProxyConfigCache["proxyConfigCache（WeakMap 按 DB 隔离）<br/>30s TTL · 单 DB 上限 100 项<br/>sync_revisions 失效联动 · 连接淘汰清理"]
    ProxyConditional["POST /api/proxy/github/*<br/>转发 If-None-Match / If-Modified-Since<br/>中继 ETag / Last-Modified / X-Poll-Interval / X-OAuth-Scopes<br/>上游 304 / 204 / 205 空体短路"]
  end

  Client --> Common --> ApiAuth --> Bind
  McpClient --> Common --> McpAuth --> Bind
  Bind --> ALS --> Pool
  Bind --> RmRouter --> RmScheduler
  Bind --> FmRouter --> FmScheduler
  Bind --> ProxyConditional
  ProxyConditional --> ProxyConfigCache
  Revisions -.->|"bumpSyncRevisions 联动失效"| ProxyConfigCache
  Pool --> DefaultDB
  Pool --> ProfileDB
  RmScheduler <--> DefaultDB
  RmScheduler <--> ProfileDB
  FmScheduler <--> DefaultDB
  FmScheduler <--> ProfileDB
  RmScheduler --> Webhook
  DefaultDB --> Revisions
  ProfileDB --> Revisions
  Revisions --> NormalRead
  Pool --> DecryptRead
```

## 2. 多账号 Profile 隔离与 LRU 连接池

多账号后端隔离由 `server/src/middleware/profileContext.ts` 与 `server/src/db/connection.ts` 协同实现：

### 2.1 `X-GSM-Profile` 校验与 `AsyncLocalStorage` 绑定

1. **默认主库（零开销）**：未携带 `X-GSM-Profile`、为空字符串或值为 `default` 时，直接放行，后续 `getDb()` 返回默认数据库 `data/data.db`（由 `DB_PATH` 决定）。
2. **格式强校验**：非默认值必须严格匹配正则 `^p_[a-z0-9_-]{1,32}$`（`PROFILE_ID_REGEX`），否则立即返回 `400 Bad Request`（`code: 'INVALID_PROFILE_HEADER'`），同时通过 `path.resolve` 路径前缀校验彻底杜绝路径穿越。
3. **免建幽灵库路由**：`GET /api/health` 以及 `/api/profiles`、`/api/profiles/*` 不绑定调用方的 Profile DB，避免管理接口意外惰性创建空数据库文件。
4. **请求级上下文绑定**：合法 Profile 请求先调用 `acquireProfileDb(profileId)` 递增引用计数，在 `runWithDbInstance(profileDb, () => next())` 中绑定 `AsyncLocalStorage`，并在 `res.once('finish')` 与 `res.once('close')` 时幂等释放引用计数（`releaseProfileDb`）。

### 2.2 16-Profile LRU 连接池与安全淘汰

- **物理文件布局**：隔离数据库位于 `<dbDir>/profiles/<profileId>.db`，打开时统一配置 `journal_mode = WAL`、`foreign_keys = ON`、`busy_timeout = 5000`，并自动执行 `initializeSchema` 与 `runMigrations`。
- **容量上限与 LRU 刷新**：连接池 `profileDbPool`（`Map<string, Database>`）最大常驻 `MAX_PROFILE_DBS = 16` 个 Profile 连接。每次命中缓存时删除并重新插入以刷新 LRU 活跃度。
- **引用计数保护（防热淘汰）**：当池满需要打开新 Profile 时，`evictIdleProfileDbs` 仅淘汰 `profileRefCounts` 为 `0` 的最久未使用句柄并安全 `close()`，绝不关闭存在在途请求的连接；若在途请求释放后池大小超过上限，会在 `releaseProfileDb` 中触发延迟淘汰。
- **Profile 管理接口**（`server/src/routes/profiles.ts`）：
  - `GET /api/profiles`：扫描 `profiles/*.db` 并以只读方式提取每个 Profile 的 `login` / `avatarUrl` / `name` 元数据。
  - `DELETE /api/profiles/:id`：校验 ID 合法性；若当前引用计数 `> 0` 抛出 `ProfileInUseError` 并返回 `409 Conflict`（`code: 'PROFILE_IN_USE'`）；否则关闭连接并清理 `.db`、`-wal`、`-shm` 文件。

---

## 3. 同步修订检测（ETag）与缓存契约

### 3.1 `GET /api/sync/revisions` 与分片 ETag 契约（PR #668、PR #822）

为避免客户端在无变更时重复拉取整表数据，SQLite 维护 `sync_revisions (slice TEXT PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 0)` 表，并通过**事务级显式递增**维护 7 个数据分片的修订号：各写接口借助 `runInTransaction(db, fn)` 在同一 SQLite 事务内执行写操作，并仅在至少有一行实际变更时调用 `bumpSyncRevisions(db, slices)`（`server/src/services/syncRevisions.ts`）对涉及的去重分片各递增一次（早期版本的逐行 SQLite 触发器 `trg_sync_rev_<table>_<op>` 已在迁移 v6 中移除，避免批量写入触发 N 次额外写放大，同时确保无变更写操作不会误失效客户端 ETag）：

| 分片名 (`slice`) | 对应 SQLite 数据表      |
| ---------------- | ----------------------- |
| `repos`          | `repositories`          |
| `releases`       | `releases`              |
| `ai`             | `ai_configs`            |
| `webdav`         | `webdav_configs`        |
| `embedding`      | `embedding_configs`     |
| `vectorSearch`   | `vector_search_configs` |
| `settings`       | `settings`              |

协议约定（`server/src/routes/sync.ts`、`server/src/services/syncRevisions.ts`、`server/src/routes/configs.ts`）：

- **聚合修订检测**：`GET /api/sync/revisions` 返回 7 个分片的修订号 JSON 对象，并设置弱 ETag：
  `ETag: W/"revisions:<repos>-<releases>-<ai>-<webdav>-<embedding>-<vectorSearch>-<settings>"`
- **普通脱敏读接口（条件 ETag + 304 短路）**：各普通脱敏读接口（如 `GET /api/repositories`、`GET /api/releases`、未携带 `?decrypt=true` 的 `GET /api/configs/*`、`GET /api/settings`）调用 `checkSliceNotModified`，生成 `W/"<slice>:<revision>"` 或带查询变体哈希的 `W/"<slice>:<revision>:<sha256-base64url-16>"`，附带 `Vary: X-GSM-Profile, Authorization` 与 `Cache-Control: no-cache`。客户端携带 `If-None-Match` 匹配当前弱 ETag（或 `*`）时，直接返回 `304 Not Modified`（空响应体），跳过全表查询与 JSON 序列化。
- **解密配置读接口（`?decrypt=true` 强制 `no-store`，PR #822）**：`GET /api/configs/ai`、`GET /api/configs/webdav`、`GET /api/configs/embedding` 与 `GET /api/configs/vector-search` 在传入 `?decrypt=true` 时**跳过 `checkSliceNotModified`**，统一经 `sendNoStoreJson`（`server/src/routes/configs.ts`）输出响应——显式移除 `ETag` 响应头，强制设置 `Cache-Control: no-store, no-cache, must-revalidate` 与 `Vary: X-GSM-Profile, Authorization`，防止含明文密钥的响应被浏览器或中间代理缓存或走 `304` 复用。

### 3.2 代理安全、配置缓存、公共模块与 MCP 查询演进（PR #819/#820/#824/#837/#866/#873/#944/#953）

- **代理配置与解密缓存（`proxyConfigCache`，PR #944）**：
  - `server/src/services/proxyConfigCache.ts` 使用 `WeakMap<Database, ProfileProxyCache>` 按 SQLite 连接实例隔离缓存解密后的 GitHub Token、出站代理配置、AI 配置与 WebDAV 配置，默认 TTL 为 **`30s`**（`DEFAULT_PROXY_CONFIG_CACHE_TTL_MS = 30_000`），单个数据库实例内 AI / WebDAV 缓存映射各有上限 **`100` 项**（`MAX_CONFIG_ENTRIES_PER_DB = 100`，超限时淘汰最旧条目），且不缓存解密失败状态。
  - **失效与清理联动**：`server/src/services/syncRevisions.ts` 在 `bumpSyncRevisions` 递增 `settings`/`ai`/`webdav` 分片修订号时同步调用 `invalidateProxyConfigCache` 精准失效对应缓存；`server/src/db/connection.ts` 在 LRU 连接池淘汰或关闭 Profile 数据库时调用 `clearProxyConfigCache` 释放关联缓存。
- **代理与 aria2 凭据边界（PR #819、PR #820）**：
  - `POST /api/proxy/github-raw` 仅允许 `https:` 协议；aria2 RPC 密钥复用通过 `isSameRpcTarget`（`server/src/routes/proxy.ts`）严格绑定到同一规范化 `host:port`，更换主机或端口后必须重新提供 RPC Secret。
  - `server/src/services/proxyService.ts` 在跟踪跨源重定向或由 `https:` 降级至 `http:` 的重定向时，自动剥离 `x-api-key`、`api-key` 与 `x-goog-api-key` 等敏感凭据请求头（同时保留用户自由配置本地或局域网 HTTP 服务的纯本地/自托管定位）。
- **GitHub 代理条件请求与通知响应头透传（PR #901、PR #953）**：
  - `POST /api/proxy/github/*`（`server/src/routes/proxy.ts`）支持读取请求体 `headers` 中的 `If-None-Match` 与 `If-Modified-Since`（自动剔除换行符以防头注入）并转发至 GitHub API，同时中继响应 `ETag`、`Last-Modified`、`X-Poll-Interval`、`X-OAuth-Scopes` 及速率限制头，支撑顶栏通知收件箱条件轮询与权限降级检测；当上游返回 `304`、`204` 或 `205` 状态码时直接短路返回空响应体，降低 Release 与通知轮询配额消耗。
- **公共模块复用（PR #873）**：
  - `xtweet` 与 `telegram` 路由共享 `server/src/services/publicHtmlProxy.ts` 处理公共 HTML 抓取与代理转发。
  - `/api` 与 `/mcp` 统一复用 `bindProfileDbToRequest`（`server/src/middleware/profileContext.ts`、`server/src/mcp/http.ts`）绑定多账号 Profile 数据库上下文。
- **MCP 服务端查询与脱敏优化（PR #824、PR #837、PR #866）**：
  - `server/src/mcp/provider.ts` 调用 Gemini Embedding 时改用 `x-goog-api-key` 请求头传递密钥，并对错误日志中的 URL 执行脱敏，避免查询串泄露凭据。
  - 仓库标签（`tags`）与平台（`platforms`）过滤条件已下推至 SQLite `json_each` 查询，且 `getStats` 引入基于 `WeakMap` 与 `sync_revisions` 修订号的缓存，避免重复全表聚合。
- **aria2 RPC 共享错误处理助手与结构化诊断契约（PR #944）**：
  - `POST /api/settings/rpc-download/test` 与 `POST /api/download/rpc`（`server/src/routes/proxy.ts`）统一复用抽离的共享助手 **`parseAria2RpcResponse`** 与 **`handleAria2RpcCatch`** 处理 JSON-RPC 响应解析与异常捕获，并返回一致的结构化诊断字段 `errorCode`、`errorDetail`、`target` 与 `httpStatus`。
  - `POST /api/download/rpc` 在转发下载前调用 `sanitizeRpcFilename` 校验 `filename` 参数：拒绝非字符串参数及含 `..` 的路径穿越文件名并清理非法控制字符，校验失败时直接返回 HTTP `400` 与 `errorCode: 'invalid_filename'`。
  - `errorCode` 枚举覆盖 `not_configured`、`invalid_target`、`invalid_url`、`invalid_filename`、`auth_failed`、`aria2_http_error`、`aria2_rpc_error`、`timeout`、`service_unreachable`、`unknown`；其中 `classifyAria2RpcError` 将 HTTP `401`/`403` 或 aria2 返回的 `Unauthorized` / 认证失败归类为 `auth_failed`，其余非 2xx HTTP 响应归类为 `aria2_http_error`，JSON-RPC `error` 载荷归类为 `aria2_rpc_error`，`AbortError`/超时归类为 `timeout`，连接拒绝与网络不可达错误归类为 `service_unreachable`，便于前端向用户呈现明确的排错建议。
- **三层共享脱敏向量测试契约**：
  - 后端 `server/src/services/logSanitizer.ts` 与桌面端主进程 `electron/redact.js`、Web 渲染进程 `src/utils/logSanitizer.ts` 共享同一份跨层脱敏基线 `tests/fixtures/sanitization-vectors.json`（测试向量通过 `parts` 数组拼接构造以避免明文凭据字面量），并由 `server/tests/services/logSanitizer.vectors.test.ts`、`electron/redact.test.js` 与 `src/utils/logSanitizer.vectors.test.ts` 三个自动化测试入口共同守护。

---

## 4. 批量 REST API 与核心路由清单

### 4.1 批量操作端点（PR #760）

为减少多条变更时的串行往返并保证原子性，后端提供以下事务级批量端点：

| 方法与路径                            | 请求体结构                                               | 事务语义与返回结果                                                                                                                                     |
| ------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `POST /api/repositories/batch-delete` | `{ "ids": number[] }`（去重，每项必须为正安全整数）      | 单事务级联删除 `releases`（按 `repo_id`）与 `repositories`，返回 `{ deleted, releasesDeleted }`。                                                      |
| `POST /api/releases/batch-read`       | `{ "updates": Array<{ id: number, is_read: boolean }> }` | 单事务条件更新 `is_read`（跳过状态未变行），返回 `{ updated, missingIds }`。                                                                           |
| `POST /api/releases/mark-all-read`    | 无                                                       | 仅更新当前未读行（`WHERE is_read = 0 OR is_read IS NULL`），避免无变更时误递增 `sync_revisions`，返回 `{ updated }`。                                  |
| `PUT /api/configs/ai/bulk`            | `{ "configs": Array<AIConfig> }`                         | 单事务全量替换 `ai_configs`；若 `apiKey` 为空或以 `***` 开头则复用已有密文，显式空串 `""` 清空密钥；任一配置因缺密钥被跳过时**整笔回滚**并返回 `422`。 |
| `PUT /api/configs/embedding/bulk`     | `{ "configs": Array<EmbeddingConfig> }`                  | 复用统一批量工厂（`requiresSecret: false`，允许 Ollama 等无密钥本地模型），返回 `{ synced, skipped, errors }`。                                        |
| `PUT /api/configs/webdav/bulk`        | `{ "configs": Array<WebDAVConfig> }`                     | 复用既有加密密码，若全部配置均被跳过（`inserted === 0 && configs.length > 0`）则回滚并返回 `422`（`SYNC_WEBDAV_CONFIGS_ALL_SKIPPED`）。                |

### 4.2 核心路由总览

| 路由模块                                                | 端点列表                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **健康与 Profile** (`health.ts`, `profiles.ts`)         | `GET /api/health`、`GET /api/profiles`、`DELETE /api/profiles/:id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **仓库** (`repositories.ts`)                            | `GET /api/repositories`、`PUT /api/repositories`、`PATCH /api/repositories/:id`、`POST /api/repositories/batch-delete`、`DELETE /api/repositories/:id`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| **Release** (`releases.ts`)                             | `GET /api/releases`、`PUT /api/releases`、`PATCH /api/releases/:id`、`POST /api/releases/batch-read`、`POST /api/releases/mark-all-read`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **配置与设置** (`configs.ts`)                           | `GET /api/configs/ai`、`PUT /api/configs/ai/bulk`；`GET /api/configs/webdav`、`PUT /api/configs/webdav/bulk`；`GET /api/configs/embedding`、`PUT /api/configs/embedding/bulk`；`GET/PUT /api/configs/vector-search`；`GET/PUT /api/settings`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| **同步与认证恢复** (`sync.ts`, `authRestore.ts`)        | `GET /api/sync/revisions`、`POST /api/sync/auth`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **代理与下载** (`proxy.ts`, `xtweet.ts`, `telegram.ts`) | `POST /api/proxy/github/*`、`POST /api/proxy/github-raw`、`POST /api/proxy/ai`、`POST /api/proxy/webdav`、`GET/PUT /api/settings/proxy`、`POST /api/settings/proxy/test`、`GET/PUT /api/settings/rpc-download`、`POST /api/settings/rpc-download/test`、`POST /api/download/rpc`、`GET /api/xtweet/profile/:handle`、`POST /api/xtweet/graphql`、`GET /api/telegram/channel/:channel`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| **日志与 MCP** (`logs.ts`, `mcp.ts`, `mcp/http.ts`)     | `GET/DELETE /api/logs`、`GET/POST /api/logs/debug`、`GET /api/mcp/status`、`PUT /api/mcp/config`；非 `/api` 路径：`POST/GET/DELETE /mcp`、`GET /mcp/sse`、`POST /mcp/sse/messages`、`GET /sse`、`POST /messages`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| **Release 监控** (`releaseMonitor.ts`)                  | `GET /api/release-monitor/config`（读取脱敏监控配置）、`PUT /api/release-monitor/config`（校验并保存配置后调用 `releaseMonitorScheduler.restart()`）、`GET /api/release-monitor/status`（查询调度器运行状态）、`POST /api/release-monitor/run-now`（手动触发单次轮询检查）、`POST /api/release-monitor/test-webhook`（发送测试 Webhook 通知，支持本地/局域网或自托管 HTTP/HTTPS 端点）。<br>调度器 `server/src/services/releaseMonitorScheduler.ts` 同时负责**服务端定时摘要（Periodic Digest）**与**聚合汇总推送**：<br>• `ServerPeriodicDigestConfig` 支持 `cadence`（`daily` / `weekly`）、`time`（默认 `09:00`）、`weekday`（默认 `1`，周一）、`includeUnreadOnly`、`deliverToWebhooks`、`deliverDesktopNotification` 与 `lastGeneratedAt`。<br>• 每次调度周期通过 `isServerPeriodicDigestDue` 与 `isServerInQuietHours` 判定是否到达触发窗口且不在免打扰时段；命中后从当前 Profile 的 SQLite 查询最近 1 天（日报）或 7 天（周报）内 `draft = 0`（可选 `is_read = 0`）的 Release（`LIMIT 60`）。<br>• `buildServerPeriodicDigestPayload` 剥离正文代码块并自动提取 `CVE-*` / `GHSA-*` 安全信号与破坏性变更信号（各分区上限 10 条），在至少一个启用 Webhook 投递成功后持久化更新 `lastGeneratedAt`。<br>• 免打扰结束或批量聚合通知由 `buildServerAggregateSummaryPayload` 生成，最多列出前 10 条更新并附带省略计数。 |
| **Fork 监控** (`forkMonitor.ts`)                        | `GET /api/fork-monitor/config`（读取脱敏 Fork 巡检配置）、`PUT /api/fork-monitor/config`（校验并保存配置后调用 `forkMonitorScheduler.restart()`）、`GET /api/fork-monitor/status`（查询调度器运行状态、最近巡检摘要及多分支 `branchStatuses`）、`POST /api/fork-monitor/run-now`（手动触发单次只读上游对比）。调度器在 `server/src/services/forkMonitorScheduler.ts` 中支持**多分支钉选巡检**（每仓库最多追踪 **5 个**非默认分支 `tracked_branches`，自动解析 `parent_default_branch` 对比基准，非默认分支上游 404 归类为 `upstream_missing`，结果按 Profile 隔离持久化于 SQLite `settings` 表的 `fork_monitor_config` / `fork_monitor_status` / `fork_monitor_branch_statuses`，Token 加密存储），约束巡检间隔 `30`–`1440` 分钟、最大并发 `3`、支持免打扰时段，并在遭遇 HTTP `403`/`429` 限流时立即中止本轮。**职责边界**：内联上游贡献 PR 追踪逻辑位于前端，后端 `forkMonitorScheduler` 严格保持只读上游对比、不写远端分支。                                                                                                                                                                                                                                                                                                                                                                                         |

---

## 5. SQLite 迁移机制与 v1–v8 演进（PR #677、PR #944、PR #954）

`server/src/db/migrations.ts` 在服务启动（`startServer`）及每次惰性打开隔离 Profile 数据库（`getProfileDb`）时执行 `runMigrations(db)`，通过 **`PRAGMA user_version` 零 DDL 快路径** 降低重复打开 Profile 数据库的启动开销：

1. **零 DDL 快路径（PR #944）**：优先读取 SQLite 文件头中的 `PRAGMA user_version`；若 `user_version >= TARGET_SCHEMA_VERSION`（当前为 `8`），直接返回，全程零 DDL、零表查询。
2. **存量库回填**：若 `user_version` 尚未达到目标版本，则确保 `schema_version (version INTEGER PRIMARY KEY, applied_at TEXT)` 表存在并查询 `SELECT MAX(version) FROM schema_version`；若 `currentVersion >= TARGET_SCHEMA_VERSION`，直接回填 `PRAGMA user_version = TARGET_SCHEMA_VERSION` 后返回，使后续打开命中零 DDL 快路径。
3. **事务内增量迁移**：若仍需升级，将 `currentVersion + 1` 至 `TARGET_SCHEMA_VERSION` 的所有待执行迁移包裹在**同一个 `db.transaction(...)`** 中顺序执行（存量库 `currentVersion >= 1` 先幂等执行 `initializeSchema(db)`），每完成一步写入 `INSERT OR REPLACE INTO schema_version (version) VALUES (?)`，事务末尾更新 `PRAGMA user_version = TARGET_SCHEMA_VERSION`；任一步骤抛错均整体回滚，避免数据库处于半升级状态。

```mermaid
flowchart LR
  Start["runMigrations(db)"] --> FastCheck{"PRAGMA user_version<br/>&gt;= TARGET_SCHEMA_VERSION (8) ?"}
  FastCheck -->|"是（零 DDL 快路径）"| DoneFast["直接返回<br/>零 DDL · 零表查询"]
  FastCheck -->|"否"| EnsureTable["确保 schema_version 表存在<br/>查询 MAX(version) → currentVersion"]
  EnsureTable --> LegacyCheck{"currentVersion &gt;= 8 ?"}
  LegacyCheck -->|"是（存量库回填）"| Backfill["执行 PRAGMA user_version = 8<br/>后续打开命中快路径"]
  LegacyCheck -->|"否（需要升级）"| Tx["db.transaction 原子升级<br/>顺序执行 v(current+1)..v8<br/>写入 schema_version 并设置 user_version = 8"]
```

### 已发布迁移清单（v1–v8）

| 版本   | 变更内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 实现位置                                                                      |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| **v1** | 调用 `initializeSchema(db)` 创建全部基础业务表（`repositories`、`releases`、`categories`、`ai_configs`、`webdav_configs`、`asset_filters`、`settings`、`embedding_configs`、`vector_search_configs`）、补齐历史演进列、初始化 `sync_revisions` 与二级索引。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `server/src/db/schema.ts`                                                     |
| **v2** | 为 `webdav_configs` 表补充 `custom_user_agent TEXT` 列（通过 `addColumnIfMissing`）。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `server/src/db/migrations.ts`                                                 |
| **v3** | 为 `repositories` 表补充 `description_display TEXT` 与 `tags_display TEXT` 列。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `server/src/db/migrations.ts`                                                 |
| **v4** | 调用 `ensureSyncRevisionsSchema(db)` 创建 `sync_revisions` 表并播种 7 个分片初始行（历史 v4 曾建立逐行触发器，现行实现改为幂等清理遗留触发器，由写接口在事务内显式调用 `bumpSyncRevisions` 递增）。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `server/src/db/schema.ts`                                                     |
| **v5** | 调用 `ensureSecondaryIndexes(db)` 建立高频查询二级索引并执行 `ANALYZE` 更新统计信息（历史 v5 首批引入 5 个二级索引，现行函数已演进为下方 v6 所示的 7 个复合/二级索引集合）。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | `server/src/db/schema.ts`（PR #677）                                          |
| **v6** | 对存量库执行 `ensureSyncRevisionsSchema(db)`、`ensureSecondaryIndexes(db)` 与 `ANALYZE`：移除全部旧逐行 `trg_sync_rev_<table>_<op>` 触发器（切换为事务级显式 `bumpSyncRevisions`），删除旧单列索引 `idx_repositories_stargazers_count`，并建立 7 个复合/二级索引：<br>• `idx_repositories_stars_full_name_nocase` ON `repositories(stargazers_count DESC, full_name COLLATE NOCASE ASC)`<br>• `idx_repositories_category_stars_full_name_nocase` ON `repositories(custom_category, stargazers_count DESC, full_name COLLATE NOCASE ASC)`<br>• `idx_repositories_language_stars_full_name_nocase` ON `repositories(language, stargazers_count DESC, full_name COLLATE NOCASE ASC)`<br>• `idx_repositories_full_name_nocase` ON `repositories(full_name COLLATE NOCASE)`<br>• `idx_releases_published_at` ON `releases(published_at DESC)`<br>• `idx_releases_repo_id_published_at` ON `releases(repo_id, published_at DESC, id DESC)`<br>• `idx_releases_is_read_published_at` ON `releases(is_read, published_at DESC)` | `server/src/db/migrations.ts`、`server/src/db/schema.ts`                      |
| **v7** | 为 `repositories` 表补充 `custom_alias TEXT` 与 `custom_notes TEXT` 两列（通过 `addColumnIfMissing`），用于跨设备与多账号同步持久化仓库自定义别名与个人 Markdown 笔记。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `server/src/db/migrations.ts`                                                 |
| **v8** | 为 `repositories` 表补充 `adoption_status TEXT`、`adoption_updated_at TEXT`、`starred_version TEXT` 与 `adoption_note_version TEXT` 四列（通过 `addColumnIfMissing`），用于持久化仓库 5 态采用状态与收藏后版本演进元数据；`server/src/routes/repositories.ts` 的批量 UPSERT 通过 `@adoptionStatusProvided` 等字段提供标志位精确区分「请求省略字段（保留原值）」与「显式传入 `null`（清空字段）」。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `server/src/db/migrations.ts`、`server/src/routes/repositories.ts`（PR #954） |

### 新增迁移版本的开发约束

- **版本号严格递增**：仅在 `migrations` 对象末尾追加 `targetVersion + 1`，严禁修改或重排已发布版本（v1–v8）的语义。
- **幂等性要求**：新建库在 v1 阶段会执行完整 `initializeSchema(db)`，因此后续迁移必须保持幂等——加列使用 `addColumnIfMissing`，建表/索引统一使用 `IF NOT EXISTS`，清理旧对象统一使用 `DROP ... IF EXISTS`。
- **事务兼容性**：所有迁移步骤运行在单个同步 `better-sqlite3` 事务中，不得在迁移函数内嵌套 `BEGIN`/`COMMIT` 或执行只能在事务外生效的 `PRAGMA`（如 `PRAGMA journal_mode`）。
- **同步修订号对齐**：若新增需要参与增量同步的表，应同步评估 `SYNC_REVISION_TABLE_MAPPINGS` 与 `syncRevisions.ts` 的覆盖范围，在对应写接口事务内显式调用 `bumpSyncRevisions`，并在 `server/tests/` 补充升级与修订递增测试。
