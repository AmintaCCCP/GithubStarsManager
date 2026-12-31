# 系统总览架构

本文档面向 **GitHub Stars Manager**（PC 浏览器与桌面端）的维护者与贡献者，梳理项目整体技术栈、顶层目录职责、前端分层边界、Zustand 持久化契约以及多种部署形态下的数据流差异。

## 相关子系统文档

- [前端五层依赖边界与持久化决策（ADR 0001）](./adr/0001-frontend-layering.md)
- [后端 REST API、多账号同步与 SQLite 迁移](./backend-api-and-sync.md)
- [Electron 桌面端架构、IPC 与 URL Scheme](./desktop-architecture.md)（含崩溃恢复与独立恢复门控、Fork Monitor 三模式巡检与内置本地工作区插件）
- [CI/CD 工作流、质量门禁与测试矩阵](./ci-and-testing.md)
- [发现页订阅源格式规范](./discovery-feed-format.md)
- [插件 v1 开发指南](./plugins/v1-development.md)（含三级权限风险分级、统一启用披露门禁、`MigrationProviderRegistry` 与内置本地工作区插件 `builtin.local-workspace`）
- [WebDAV v2.0 原子备份与第三方无损迁移指南](./migration-and-backup.md)
- [进阶工作流指南（关系图谱、本地自动规则、本地工作区与命令面板）](./power-user-workflows.md)

---

## 1. 整体技术栈

各子系统的核心运行时与框架版本以仓库清单文件（`package.json`、`server/package.json`、`cloudflare-worker/package.json`）为准：

| 子系统               | 核心技术栈                                                                                                                                      | 关键实现入口                                                                                              |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| **Web 前端（SPA）**  | React 19、TypeScript 5、Vite 8（含 `@vitejs/plugin-legacy`，显式配置 `modernPolyfills: false`）、Tailwind CSS 4、Radix UI、Zustand 5、`i18next` | `src/main.tsx`、`src/App.tsx`、`src/store/useAppStore.ts`                                                 |
| **前端状态持久化**   | Zustand `persist` v18 分片持久化（IndexedDB 分片 + 防抖/空闲写入 + 大分片节流）                                                                 | `src/store/persistence/options.ts`、`src/store/persistence/storage.ts`、`src/store/persistence/shards.ts` |
| **可选自托管后端**   | Node.js ESM、Express 5、`better-sqlite3`（WAL 模式）、`helmet`、`cors`、`compression`、`express-rate-limit`、`@modelcontextprotocol/sdk`        | `server/src/index.ts`、`server/src/db/connection.ts`、`server/src/db/migrations.ts`                       |
| **桌面端应用**       | Electron 45、`electron-builder`、npm `undici`、`safeStorage`、本地只读 MCP HTTP 服务、插件宿主                                                  | `electron/main.js`、`electron/preload.js`、`electron/deepLink.js`                                         |
| **语义搜索索引服务** | Cloudflare Worker + Cloudflare Vectorize（`wrangler`）                                                                                          | `cloudflare-worker/src/index.ts`、`cloudflare-worker/wrangler.toml`                                       |

---

## 2. 顶层目录职责分工

| 目录 / 文件                                                 | 职责说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/`                                                      | React 前端源码，严格遵循 [ADR 0001](./adr/0001-frontend-layering.md) 的五层依赖方向（`components/`、`features/` 含 `command-palette/` 等特性目录、`hooks/`、`services/`、`store/`、`locales/`、`types/` 含 `repositoryCardActions.ts`、`utils/`）。                                                                                                                                                                                                                                               |
| `server/`                                                   | 可选的 Express 5 + SQLite 后端服务，提供多账号 Profile 隔离存储、ETag 同步修订检测、批量 REST API、出站代理、MCP 服务端以及全栈模式下的静态前端托管。详见 [后端同步与迁移文档](./backend-api-and-sync.md)。                                                                                                                                                                                                                                                                                       |
| `electron/`                                                 | Electron 45 桌面端主进程与预加载脚本，提供窗口与托盘生命周期管理（含主题感知背景色与下载退出保护）、崩溃恢复协调器与隔离恢复页（`crashRecovery.js` / `recovery.html`）、多网络栈出站代理、`safeStorage` 加密凭据、滚动诊断日志、Release Monitor 与 Fork Monitor 后台巡检引擎、内置 Release 流式下载器（4 态校验与历史持久化）、本地 MCP 服务、插件宿主（含内置本地工作区插件 `builtin.local-workspace`）及 `github-stars-manager://` 深链协议。详见 [桌面端架构文档](./desktop-architecture.md)。 |
| `cloudflare-worker/`                                        | 部署在 Cloudflare Workers 上的语义向量检索服务，通过 `VECTORIZE` 绑定（索引名 `github-stars`）与 `AUTH_TOKEN` Secret 为前端和 MCP 提供向量索引与相似度检索。                                                                                                                                                                                                                                                                                                                                      |
| `scripts/`                                                  | 工程质量门禁、版本同步、CI 变更范围识别（`ci-scope.cjs`）、动态 macOS Runner 选择（`select-macos-runner.cjs`）及打包体积检查脚本。详见 [CI/CD 与测试文档](./ci-and-testing.md)。                                                                                                                                                                                                                                                                                                                  |
| `docs/`                                                     | 架构决策记录（`docs/adr/`）、子系统技术参考、发现源规范与插件开发文档。                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `registry/`                                                 | 社区插件只读注册表清单，由 `scripts/check-plugin-registry.cjs` 校验其 Schema 与语义合法性。                                                                                                                                                                                                                                                                                                                                                                                                       |
| `tests/`                                                    | 独立于 `src/` 的前端契约/集成测试目录，由 `tsconfig.tests.json` 覆盖类型检查。                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `versions/`                                                 | 应用版本更新元数据（如 `versions/version-info.xml`），由 `scripts/check-pr-release-files.cjs` 保护，仅限维护者在发布流程中更新。                                                                                                                                                                                                                                                                                                                                                                  |
| `Dockerfile` / `docker-compose.yml` / `nginx.conf.template` | 前后端分离 Docker 部署方案（Nginx 托管静态资源并反向代理 `/api/`、`/mcp`、`/mcp/`、`/sse`、`/messages` 到 `backend:3000`）。                                                                                                                                                                                                                                                                                                                                                                      |
| `Dockerfile.fullstack` / `docker-compose.fullstack.yml`     | 单容器全栈 Docker 部署方案，由 Express 后端通过 `STATIC_DIR` 直接托管前端静态产物。                                                                                                                                                                                                                                                                                                                                                                                                               |

---

## 3. 前端五层架构与状态持久化契约

### 3.1 五层依赖边界（ADR 0001）

前端模块划分与单向依赖规则在 [ADR 0001 — Frontend layering and dependency direction](./adr/0001-frontend-layering.md) 中正式定义，并由 ESLint（`no-restricted-imports` / `no-restricted-syntax`）与 `scripts/check-boundaries.cjs` 双重门禁强制执行：

```mermaid
flowchart TD
  View["View<br/>src/components/** · src/features/*/components/**<br/>仅负责渲染与事件转发，禁止导入业务 Service"]
  Hook["Hook / VM<br/>src/features/*/hooks/** · src/hooks/**<br/>编排业务流程、调用 Service 与 Store"]
  App["Application<br/>src/features/*/application/**<br/>纯状态转换函数，严禁依赖 React / DOM / Store / Service"]
  Service["Service<br/>src/services/**<br/>GitHub API · AI · Vector · WebDAV · Backend Adapter · releaseWebhookService"]
  Store["Store<br/>src/store/**<br/>单一持久化 Zustand Store、Slice 与 Selector"]

  View --> Hook
  Hook --> App
  Hook --> Service
  Hook --> Store
  View --> Store
  Service --> Store
```

关键约束要点：

- **禁止横向穿透**：一个 Feature 的 `hooks/**` 不得直接导入另一 Feature 的 `hooks/**`，跨 Feature 协作应通过 `src/store/selectors.ts` 或 `src/hooks/**` 共享 Hook 完成（例如全局命令面板模块位于 `src/features/command-palette/`，仓库卡片 10 项内置快捷操作在 `src/types/repositoryCardActions.ts` 中统一声明，含 `copyLink`、`findSimilar` 与 `exploreForks`）。
- **基础设施例外**：无远程调用且不直接变更 Store 的纯工具/本地存储模块（如 `logger`、`electronProxy`、`indexedDbStorage`、`mcpElectronBridge`、`aiRequestLimiter`、`discoveryAnalysisStorage`、`gistTagStorage`、`localSnippetStorage`［独立 IndexedDB `github-stars-local-snippets`，回退键 `gsm:local-snippets:v1`］、`gistFolderStorage`［独立 IndexedDB `github-stars-gist-folders`，回退键 `gsm:gist-folders:v1`］、`releaseMonitorStorage`、`forkMonitorStorage` 及各 `src/services/*Storage.ts`）允许在任意层导入，统一接入 `trackIdbWrite` 写入追踪与多账号 Profile 清理；业务服务（包括 `updateService`、`translateService`、`githubApi`、`backendAdapter`、`releaseWebhookService` 等）则禁止在 View 层直接导入。
- **页面级 ViewModel Selector**：`src/store/selectors.ts` 中的整页聚合 Selector 仅限对应页面的编排 Hook 订阅，局部组件应使用窄 Selector 以避免多余重渲染。

### 3.2 单一持久化 Store 与 v18 分片机制

`src/store/useAppStore.ts` 通过单一 `create<AppStoreState>()(persist(...))` 壳层聚合 9 个领域 Slice：`authSlice`、`repositorySlice`、`gistSlice`、`configurationSlice`、`timelineSlice`、`categorySlice`、`preferenceSlice`、`localWorkspaceSlice`、`discoverySlice`。所有持久化配置集中于 `src/store/persistence/options.ts`（当前 `version: 18`，存储键由 `scopedKey('github-stars-manager')` 按当前多账号 Profile 作用域隔离）。

`src/store/persistence/storage.ts` 实现的 `debouncedPersistStorage` 采用**分片持久化**策略：

- **判脏与局部写入**：通过 `buildShardViews` 与 `findDirtyShards`（`src/store/persistence/shards.ts`）按分片与字段类型判脏——`core` 分片（含 `gistSyncConfig` 等轻量配置）以及 `accountWorkspaces` 内的 `WORKSPACE_VALUE_FIELDS`（含 `smartViews` 等轻量值字段）采用 `smallValueEqual` 按内容相等判脏，避免每次 `partialize` 重建小对象导致误判脏；仅重数据分片与 `WORKSPACE_REFERENCE_FIELDS` 采用 `Object.is` 引用判脏，从而只序列化真正发生变化的分片并写入对应的分片键与元信息键。
- **防抖与空闲调度**：默认写入防抖 `1000ms`、空闲回调超时 `3000ms`（`requestIdleCallback`），并在 `pagehide` / `visibilitychange` 时绕过节流立即冲刷（flush）。
- **大分片节流与 Release 持久化瘦身**：单个分片体积超过 `5 MiB`（`SHARD_SIZE_WARN_BYTES`）时，空闲期写入受 `60s` 最小间隔限制，防止大仓库集合反复 `JSON.stringify` 阻塞主线程；此外，`src/utils/releaseCompaction.ts` 在落盘前将单条 Release 正文裁剪至 `MAX_PERSISTED_RELEASE_BODY_LENGTH = 64 * 1024`（64 KiB）并剔除冗余资产元数据，控制 `releases` 分片与备份体积。
- **健康度富化缓存与 HTTP 202 短 TTL 保护**：`src/services/repositoryHealthEnrichmentCache.ts` 为仓库健康度信号（`commit_activity`、开源协议、社区健康文件等）提供本地缓存；当 GitHub 返回 HTTP `202`（统计计算中）时采用 `2` 分钟短 TTL（`COMMIT_ACTIVITY_COMPUTING_TTL_MS`）避免长时间缓存空状态，并在局部字段更新时保护已有时间戳与其余字段不被覆盖。
- **水合安全保护**：若启动水合阶段发生 IndexedDB 读取异常（`hydratedIncomplete`），存储层拒绝后续落盘，避免默认值覆盖磁盘上完好的真实分片。

### 3.3 不可破坏的三项持久化契约（ADR 0001）

1. **`discoveryRepos` 永不持久化**：发现页拉取的仓库集合体积庞大，被显式排除在 `partialize` 之外（会话级运行时数据），避免 IndexedDB 序列化性能劣化与内存尖峰。同样，`xTweetAuth` 也不进入 IndexedDB，在桌面端由 `safeStorage` 加密存储，在 Web 端仅驻留内存。
2. **`backendApiSecret` 三处冗余存储**：分别保存于 `sessionStorage`（`github-stars-manager-backend-secret`，首选读取）、`localStorage` 认证镜像（`github-stars-manager-auth`，跨标签恢复）及 IndexedDB 快照（兜底），不可随意合并删减。
3. **代理与 RPC 下载的非对称路径**：桌面端出站代理由 `window.electronAPI` IPC 交由 Electron 主进程管理；RPC 下载（如 Aria2 等）则通过 HTTP `fetch` 直连或经后端 `${backendBase}/settings/rpc-download/test` / `/api/download/rpc` 代理，两者职责独立。

---

## 4. 部署形态与数据流对比

项目支持四种主要运行与部署形态，核心差异体现在数据持久化位置、外部 API 出站通道以及 MCP 服务形态：

```mermaid
flowchart LR
  subgraph M1["1. 纯前端 SPA"]
    B1["PC 浏览器"] -->|"直连 HTTPS"| Ext1["GitHub API · AI API · Cloudflare Worker"]
    B1 --> IDB1[("IndexedDB v18 分片<br/>localStorage · sessionStorage")]
  end

  subgraph M2["2. Docker 前后端分离（docker-compose.yml）"]
    B2["PC 浏览器"] --> Nginx2["Nginx (:8080 -> :80)"]
    Nginx2 -->|"静态 SPA"| Static2["/usr/share/nginx/html"]
    Nginx2 -->|"/api/ · /mcp · /mcp/ · /sse · /messages"| BE2["Express 后端 (backend:3000)"]
    BE2 --> DB2[("SQLite<br/>data/data.db · profiles/*.db")]
    BE2 --> Proxy2["可选后端代理出站 (HTTP/SOCKS5)"]
  end

  subgraph M3["3. Docker 单容器全栈（docker-compose.fullstack.yml）"]
    B3["PC 浏览器"] --> BE3["Express 后端 (:8080 -> :3000, STATIC_DIR)"]
    BE3 --> Static3["前端静态产物（自动计算 CSP script-src SHA-256）"]
    BE3 --> Routes3["/api/* 与 /mcp* 路由"]
    BE3 --> DB3[("SQLite (/app/data)")]
  end

  subgraph M4["4. Electron 桌面端（electron/main.js）"]
    Ren4["渲染进程 (SPA)"] <-->|"contextBridge: window.electronAPI"| Main4["Electron 主进程"]
    Ren4 --> IDB4[("IndexedDB v18 分片")]
    Ren4 -.->|"可选同步"| RemoteBE4["远端 / 自托管后端"]
    Main4 --> Net4["多栈出站代理 (undici / Node fetch / net.fetch / net.request 手动重定向)"]
    Main4 --> Sec4["safeStorage (x-auth.enc) · 滚动诊断日志 · 崩溃恢复与隔离恢复页 (recovery.html)"]
    Main4 --> Cap4["本地只读 MCP · 插件宿主与内置本地工作区 (builtin.local-workspace) · Release / Fork Monitor · 内置 Release 流式下载器 · 全局快捷搜索 · 深链协议"]
  end
```

### 形态特性对照

| 维度               | 纯前端 SPA                                                    | Docker 分离模式                                   | Docker 全栈模式                                     | Electron 桌面端                                                           |
| ------------------ | ------------------------------------------------------------- | ------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------- |
| **默认主存储**     | 浏览器 IndexedDB                                              | 后端 SQLite（前端 IndexedDB 为本地缓存）          | 后端 SQLite（前端 IndexedDB 为本地缓存）            | 本地 IndexedDB（可选同步至后端 SQLite）                                   |
| **多账号隔离**     | 前端 `profileStorage` 作用域键                                | `X-GSM-Profile` → `profiles/<id>.db`              | `X-GSM-Profile` → `profiles/<id>.db`                | 前端 Profile 作用域 + 按 Profile 隔离的 `x-auth.enc`                      |
| **敏感凭据保护**   | 仅浏览器本地/内存（`xTweetAuth` 仅内存）                      | 服务端 AES-256 加密落盘（`ENCRYPTION_KEY`）       | 服务端 AES-256 加密落盘（`ENCRYPTION_KEY`）         | 系统级 `safeStorage` 加密（`x-auth.enc`）                                 |
| **代理与防 CORS**  | 依赖浏览器直连                                                | Express 代理路由（`/api/proxy/*`）                | Express 代理路由（`/api/proxy/*`）                  | 主进程 IPC 代发（`set-proxy`、`webdav-request` 等）                       |
| **MCP 服务**       | 不适用                                                        | 后端 Streamable HTTP `/mcp` + SSE `/mcp/sse`      | 后端 Streamable HTTP `/mcp` + SSE `/mcp/sse`        | 主进程内置轻量只读本地 MCP HTTP 服务                                      |
| **云端跨设备同步** | 可选 **GitHub Secret Gist 零服务端多模块同步** 或 WebDAV 备份 | 后端 SQLite 同步 + 可选 Secret Gist / WebDAV 备份 | 后端 SQLite 同步 + 可选 Secret Gist / WebDAV 备份   | 可选后端 SQLite、**GitHub Secret Gist 零服务端多模块同步** 或 WebDAV 备份 |
| **静态资源与 CSP** | 由静态托管服务提供                                            | Nginx 托管静态资源并代理后端                      | Express 通过 `STATIC_DIR` 托管并动态注入 Helmet CSP | 本地 `dist/index.html`（`loadFile`）                                      |
| **语义搜索**       | 直连 Cloudflare Worker                                        | 前端或服务端对接 Cloudflare Worker                | 前端或服务端对接 Cloudflare Worker                  | 渲染进程或本地 MCP 对接 Cloudflare Worker                                 |
