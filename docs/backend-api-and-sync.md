# 后端 REST API、多账号同步与 SQLite 迁移

本文档详细记录 `server/` 子系统（Express 5 + `better-sqlite3`）的请求处理管线、安全认证、多账号 Profile SQLite 隔离池、ETag 同步修订协议（PR #668）、批量 REST API（PR #760）以及 SQLite 迁移机制（PR #677）。

- 上游总览：[系统总览架构](./architecture.md)
- 相关文档：[Electron 桌面端架构](./desktop-architecture.md) · [CI/CD 与测试矩阵](./ci-and-testing.md)

---

## 1. 中间件管线与路由挂载顺序

`server/src/index.ts` 中的 `createApp()` 严格按照以下顺序装配中间件与路由，修改顺序可能直接影响安全头、流式传输、限流或 Profile 数据库路由：

| 顺序 | 中间件 / 路由                                        | 核心行为与配置                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | **`helmet(...)`**                                    | 配置 CSP：`img-src` 允许 `'self' data: https:`；`connect-src` 包含 `'self'`、GitHub/OpenAI/Gemini/TrendingRSS 等默认直连源及 `CSP_CONNECT_SRC`（逗号分隔扩展）；`script-src` 在全栈模式（存在 `STATIC_DIR`）下使用 `parse5` 解析 `index.html` 内联 `<script>` 并自动计算 SHA-256 哈希（兼容 `@vitejs/plugin-legacy` 且避免 `'unsafe-inline'`）；`CSP_UPGRADE_INSECURE_REQUESTS` 设为 `0`/`false`/`no` 时禁用 `upgrade-insecure-requests` 以支持局域网纯 HTTP 部署。 |
| 2    | **`cors(...)`**                                      | 显式暴露响应头：`ETag`、`X-Log-Count`、`Mcp-Session-Id`、`mcp-session-id`、`Retry-After`、`retry-after-ms`、`X-RateLimit-Remaining`、`X-RateLimit-Reset`、`x-ratelimit-remaining`、`RateLimit-Limit`、`RateLimit-Remaining`、`RateLimit-Reset`、`RateLimit-Policy`。允许请求头：`Content-Type`、`Authorization`、`If-None-Match`、`X-GSM-Profile`、`X-MCP-Token`、`Mcp-Session-Id`、`mcp-session-id`、`Last-Event-ID`。                                             |
| 3    | **`morgan('combined')`**                             | 访问日志写入 `morganLoggerStream`。                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 4    | **`compression(...)`**                               | 阈值 `1024` 字节、压缩级别 `6`，通过 `shouldCompressResponse` 跳过三类请求：<br>1. 携带 `x-no-compression` 请求头；<br>2. 路径匹配 `/mcp`、`/sse`、`/messages` 及其子路径；<br>3. 响应 `Content-Type` 包含 `text/event-stream`（避免缓冲 SSE 流）。                                                                                                                                                                                                                 |
| 5    | **`trust proxy`**                                    | 默认 `false`；通过环境变量 `TRUST_PROXY` 配置（支持 `true`/`false`/非负整数跳数/代理子网字符串；`docker-compose.yml` 分离模式下默认设为 `1`）。                                                                                                                                                                                                                                                                                                                     |
| 6    | **全局限流 `express-rate-limit`**                    | 在 body 解析前生效：`15` 分钟窗口内单 IP 上限 `5000` 次请求，启用 `standardHeaders: true`，`NODE_ENV === 'test'` 时跳过。                                                                                                                                                                                                                                                                                                                                           |
| 7    | **`express.json({ limit: '50mb' })`**                | 支持全量同步导出/导入与大批量仓库同步请求体。                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 8    | **`/api` 认证 `authMiddleware`**                     | 除 `GET /api/health` 外，强制校验 `Authorization: Bearer <API_SECRET>`（使用 `crypto.timingSafeEqual` 常量时间比对）。                                                                                                                                                                                                                                                                                                                                              |
| 9    | **`/api` Profile 上下文 `profileContextMiddleware`** | 解析并校验 `X-GSM-Profile` 请求头，通过 `AsyncLocalStorage` 将当前请求绑定到对应的隔离 SQLite 连接。                                                                                                                                                                                                                                                                                                                                                                |
| 10   | **业务路由挂载**                                     | 按序挂载 `healthRouter`、`profilesRouter`、`repositoriesRouter`、`releasesRouter`、`categoriesRouter`、`configsRouter`、`syncRouter`、`authRestoreRouter`、`proxyRouter`、`xtweetRouter`、`telegramRouter`、`logsRouter`、`mcpAdminRouter`。                                                                                                                                                                                                                        |
| 11   | **MCP 协议路由 `mountMcpRoutes(app)`**               | 挂载 `/mcp`（Streamable HTTP）、`/mcp/sse`、`/mcp/sse/messages` 及旧版别名 `/sse`、`/messages`。不受 `/api` 认证中间件管辖，使用独立的 `mcpProfileContextMiddleware` 与 `mcpAuthMiddleware`（读取 SQLite 实时 MCP 开关与 Token）。                                                                                                                                                                                                                                  |
| 12   | **静态前端 `mountStaticFrontend(app)`**              | 仅当环境变量 `STATIC_DIR` 存在时托管前端静态产物与 SPA 回退路由（全栈单容器模式）。                                                                                                                                                                                                                                                                                                                                                                                 |
| 13   | **全局错误处理 `errorHandler`**                      | 统一捕获未处理异常并返回结构化错误 JSON。                                                                                                                                                                                                                                                                                                                                                                                                                           |

### 认证与加密密钥解析（`server/src/config.ts`）

- **`API_SECRET`**：默认 **fail-closed**。若未设置 `API_SECRET` 且未显式开启 `ALLOW_INSECURE_NO_AUTH=1|true`（仅限本地开发），服务端启动时自动生成 32 字节随机十六进制密钥并原子写入 `data/.api-secret`（权限 `0o600`），且绝不向日志打印密钥明文。缺失或错误的 Bearer Token 返回 `401`（错误码 `AUTH_NOT_CONFIGURED` 或 `UNAUTHORIZED`）。
- **`ENCRYPTION_KEY`**：用于对 SQLite 中敏感字段（GitHub Token、AI/Embedding API Key、WebDAV 密码、Vector Search Auth Token）进行 AES-256 加密。未提供时自动生成并保存于 `data/.encryption-key`；非 64 位十六进制输入会经 SHA-256 派生为 32 字节密钥。

---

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

## 3. 同步修订检测（ETag）与全量导入导出

### 3.1 `GET /api/sync/revisions` 与分片 ETag 契约（PR #668）

为避免客户端在无变更时重复拉取整表数据，SQLite 维护 `sync_revisions (slice TEXT PRIMARY KEY, revision INTEGER NOT NULL DEFAULT 0)` 表，并通过 `AFTER INSERT/UPDATE/DELETE` 触发器（`trg_sync_rev_<table>_<op>`）自动递增 7 个数据分片的修订号：

| 分片名 (`slice`) | 对应 SQLite 数据表      |
| ---------------- | ----------------------- |
| `repos`          | `repositories`          |
| `releases`       | `releases`              |
| `ai`             | `ai_configs`            |
| `webdav`         | `webdav_configs`        |
| `embedding`      | `embedding_configs`     |
| `vectorSearch`   | `vector_search_configs` |
| `settings`       | `settings`              |

协议约定（`server/src/routes/sync.ts`、`server/src/services/syncRevisions.ts`）：

- **聚合修订检测**：`GET /api/sync/revisions` 返回 7 个分片的修订号 JSON 对象，并设置弱 ETag：
  `ETag: W/"revisions:<repos>-<releases>-<ai>-<webdav>-<embedding>-<vectorSearch>-<settings>"`
- **单分片条件请求**：各读接口（如 `GET /api/repositories`、`GET /api/releases`、`GET /api/configs/*`、`GET /api/settings`）调用 `checkSliceNotModified`，生成 `W/"<slice>:<revision>"` 或带查询变体哈希的 `W/"<slice>:<revision>:<sha256-base64url-16>"`（例如区分 `?decrypt=true` 与脱敏视图）。
- **缓存隔离头**：所有 ETag 响应均附带 `Vary: X-GSM-Profile, Authorization` 与 `Cache-Control: no-cache`，防止不同账号或不同认证上下文共享同一缓存条目。
- **304 短路**：客户端携带 `If-None-Match` 匹配当前弱 ETag（或 `*`）时，直接返回 `304 Not Modified`（空响应体），跳过全表查询与 JSON 序列化。

### 3.2 全量导出与导入（脱敏与校验规则）

- **`POST /api/sync/export`**：导出 `version: 1` 全量快照（包含 `repositories`、`releases`、`categories`、`asset_filters`、`ai_configs`、`webdav_configs`、`settings`）。**脱敏规则**：
  - `ai_configs` 移除 `api_key_encrypted`，输出 `api_key_masked`（保留后 4 位如 `***abcd`，长度 ≤4 输出 `****`）。
  - `webdav_configs` 移除 `password_encrypted`，输出 `password_masked`。
  - `settings` 中的 `github_token` 解密后脱敏输出，绝不导出明文密钥。
- **`POST /api/sync/import`**：在单事务内执行 `INSERT OR REPLACE` 全量恢复：
  - 导入前前置校验 `releases` 数组每项必须具备正整数 `id`、`repo_id` 及非空 `repo_full_name` / `repo_name`，否则返回 `400` 避免事务中途因 `NOT NULL` 约束 500 失败。
  - `repositories.license` 与 `vector_indexed_license` 统一规范化为 SPDX 字符串或 `null`（空白、`NOASSERTION`、`Other`、`none`、`no-license` 均落 `null`）。
  - `custom_user_agent` 过滤非 Latin-1 / 控制字符（防止被 `undici` 拒绝）。

---

## 4. 批量 REST API 与核心路由清单

### 4.1 批量操作端点（PR #760）

为减少多条变更时的串行往返并保证原子性，后端提供以下事务级批量端点：

| 方法与路径                            | 请求体结构                                               | 事务语义与返回结果                                                                                                                                                                 |
| ------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/repositories/batch-delete` | `{ "ids": number[] }`（去重，每项必须为正安全整数）      | 单事务级联删除 `releases`（按 `repo_id`）与 `repositories`，返回 `{ deleted, releasesDeleted }`。                                                                                  |
| `POST /api/releases/batch-read`       | `{ "updates": Array<{ id: number, is_read: boolean }> }` | 单事务条件更新 `is_read`（跳过状态未变行），返回 `{ updated, missingIds }`。                                                                                                       |
| `POST /api/releases/mark-all-read`    | 无                                                       | 一键将所有 Release 标记为已读，返回 `{ updated }`。                                                                                                                                |
| `PUT /api/configs/ai/bulk`            | `{ "configs": Array<AIConfig> }`                         | 单事务全量替换 `ai_configs`；若 `apiKey` 为空或以 `***` 开头则复用已有密文，显式空串 `""` 清空密钥；任一配置因缺密钥被跳过时**整笔回滚**并返回 `422`。                             |
| `PUT /api/configs/embedding/bulk`     | `{ "configs": Array<EmbeddingConfig> }`                  | 复用统一批量工厂（`requiresSecret: false`，允许 Ollama 等无密钥本地模型），返回 `{ synced, skipped, errors }`。                                                                    |
| `PUT /api/configs/webdav/bulk`        | `{ "configs": Array<WebDAVConfig> }`                     | 注册于 `PUT /api/configs/webdav/:id` 之前；复用既有加密密码，若全部配置均被跳过（`inserted === 0 && configs.length > 0`）则回滚并返回 `422`（`SYNC_WEBDAV_CONFIGS_ALL_SKIPPED`）。 |

### 4.2 核心路由总览

| 路由模块                                                | 端点列表                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **健康与 Profile** (`health.ts`, `profiles.ts`)         | `GET /api/health`、`GET /api/profiles`、`DELETE /api/profiles/:id`                                                                                                                                                                                                                                                                                                                    |
| **仓库** (`repositories.ts`)                            | `GET /api/repositories`、`PUT /api/repositories`、`PATCH /api/repositories/:id`、`POST /api/repositories/batch-delete`、`DELETE /api/repositories/:id`                                                                                                                                                                                                                                |
| **Release** (`releases.ts`)                             | `GET /api/releases`、`PUT /api/releases`、`PATCH /api/releases/:id`、`POST /api/releases/batch-read`、`POST /api/releases/mark-all-read`、`DELETE /api/releases/:id`                                                                                                                                                                                                                  |
| **分类与资源过滤** (`categories.ts`)                    | `GET/POST /api/categories`、`PUT/DELETE /api/categories/:id`；`GET/POST /api/asset-filters`、`PUT/DELETE /api/asset-filters/:id`                                                                                                                                                                                                                                                      |
| **配置与设置** (`configs.ts`)                           | `GET/POST /api/configs/ai`、`PUT /api/configs/ai/bulk`、`PUT/DELETE /api/configs/ai/:id`；`GET/POST /api/configs/webdav`、`PUT /api/configs/webdav/bulk`、`PUT/DELETE /api/configs/webdav/:id`；`GET/POST /api/configs/embedding`、`PUT /api/configs/embedding/bulk`、`PUT/DELETE /api/configs/embedding/:id`；`GET/PUT /api/configs/vector-search`；`GET/PUT /api/settings`          |
| **同步与认证恢复** (`sync.ts`, `authRestore.ts`)        | `GET /api/sync/revisions`、`POST /api/sync/export`、`POST /api/sync/import`、`POST /api/sync/auth`                                                                                                                                                                                                                                                                                    |
| **代理与下载** (`proxy.ts`, `xtweet.ts`, `telegram.ts`) | `POST /api/proxy/github/*`、`POST /api/proxy/github-raw`、`POST /api/proxy/ai`、`POST /api/proxy/webdav`、`GET/PUT /api/settings/proxy`、`POST /api/settings/proxy/test`、`GET/PUT /api/settings/rpc-download`、`POST /api/settings/rpc-download/test`、`POST /api/download/rpc`、`GET /api/xtweet/profile/:handle`、`POST /api/xtweet/graphql`、`GET /api/telegram/channel/:channel` |
| **日志与 MCP** (`logs.ts`, `mcp.ts`, `mcp/http.ts`)     | `GET/DELETE /api/logs`、`GET/POST /api/logs/debug`、`GET /api/mcp/status`、`PUT /api/mcp/config`；非 `/api` 路径：`POST/GET/DELETE /mcp`、`GET /mcp/sse`、`POST /mcp/sse/messages`、`GET /sse`、`POST /messages`                                                                                                                                                                      |

---

## 5. SQLite 迁移机制与 v1–v5 演进（PR #677）

`server/src/db/migrations.ts` 在服务启动（`startServer`）及每次惰性打开隔离 Profile 数据库（`getProfileDb`）时执行 `runMigrations(db)`：

1. 首先确保 `schema_version (version INTEGER PRIMARY KEY, applied_at TEXT)` 表存在。
2. 查询 `SELECT MAX(version) FROM schema_version` 获取 `currentVersion`（空库为 `0`），并与 `migrations` 映射中的最大版本号 `targetVersion` 比较；若 `currentVersion >= targetVersion` 则直接返回。
3. 将 `currentVersion + 1` 至 `targetVersion` 的所有待执行迁移包裹在**同一个 `db.transaction(...)`** 中顺序执行，每完成一步写入 `INSERT OR REPLACE INTO schema_version (version) VALUES (?)`；任一步骤抛错均整体回滚，避免数据库处于半升级状态。

### 已发布迁移清单（v1–v5）

| 版本   | 变更内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 实现位置                             |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------ |
| **v1** | 调用 `initializeSchema(db)` 创建全部基础业务表（`repositories`、`releases`、`categories`、`ai_configs`、`webdav_configs`、`asset_filters`、`settings`、`embedding_configs`、`vector_search_configs`）、补齐历史演进列、初始化 `sync_revisions` 与二级索引。                                                                                                                                                                                                                                                        | `server/src/db/schema.ts`            |
| **v2** | 为 `webdav_configs` 表补充 `custom_user_agent TEXT` 列（通过 `addColumnIfMissing`）。                                                                                                                                                                                                                                                                                                                                                                                                                              | `server/src/db/migrations.ts`        |
| **v3** | 为 `repositories` 表补充 `description_display TEXT` 与 `tags_display TEXT` 列。                                                                                                                                                                                                                                                                                                                                                                                                                                    | `server/src/db/migrations.ts`        |
| **v4** | 调用 `ensureSyncRevisionsSchema(db)` 创建 `sync_revisions` 表、播种 7 个分片初始行，并为对应 7 张表建立 `AFTER INSERT/UPDATE/DELETE` 修订递增触发器。                                                                                                                                                                                                                                                                                                                                                              | `server/src/db/schema.ts`            |
| **v5** | 调用 `ensureSecondaryIndexes(db)` 建立 5 个高频查询二级索引并执行 `ANALYZE` 更新统计信息：<br>• `idx_repositories_stargazers_count` ON `repositories(stargazers_count DESC)`<br>• `idx_repositories_full_name_nocase` ON `repositories(full_name COLLATE NOCASE)`<br>• `idx_releases_published_at` ON `releases(published_at DESC)`<br>• `idx_releases_repo_id_published_at` ON `releases(repo_id, published_at DESC, id DESC)`<br>• `idx_releases_is_read_published_at` ON `releases(is_read, published_at DESC)` | `server/src/db/schema.ts`（PR #677） |

### 新增迁移版本的开发约束

- **版本号严格递增**：仅在 `migrations` 对象末尾追加 `targetVersion + 1`，严禁修改或重排已发布版本（v1–v5）的语义。
- **幂等性要求**：新建库在 v1 阶段会执行完整 `initializeSchema(db)`，因此后续迁移必须保持幂等——加列使用 `addColumnIfMissing`，建表/索引/触发器统一使用 `IF NOT EXISTS`。
- **事务兼容性**：所有迁移步骤运行在单个同步 `better-sqlite3` 事务中，不得在迁移函数内嵌套 `BEGIN`/`COMMIT` 或执行只能在事务外生效的 `PRAGMA`（如 `PRAGMA journal_mode`）。
- **同步触发器与导出对齐**：若新增需要参与增量同步的表，应同步评估 `SYNC_REVISION_TABLE_MAPPINGS`、`syncRevisions.ts` 及 `/api/sync/export` & `/api/sync/import` 的覆盖范围，并在 `server/tests/` 补充升级测试。
