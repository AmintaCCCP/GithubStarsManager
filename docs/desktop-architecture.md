# Electron 桌面端架构、IPC 与 URL Scheme

本文档面向桌面端维护者与插件/集成开发者，梳理 `electron/` 目录下的主进程核心子系统、多网络栈出站代理调度规则、`window.electronAPI` 安全桥接契约，以及 `github-stars-manager://` URL Scheme 协议规范（PR #656、PR #757）。

- 上游总览：[系统总览架构](./architecture.md)
- 相关文档：[后端 REST API 与同步](./backend-api-and-sync.md) · [插件 v1 开发指南](./plugins/v1-development.md) · [CI/CD 与测试矩阵](./ci-and-testing.md)

---

## 1. 主进程核心子系统（`electron/main.js`）

桌面端基于 **Electron 45**，主窗口严格启用安全隔离参数：`nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`、`webSecurity: true`、`allowRunningInsecureContent: false`。核心能力按职责拆分为以下模块：

| 子系统 | 关键文件 | 核心机制说明 |
|---|---|---|
| **单实例与窗口/托盘生命周期** | `electron/main.js`、`electron/windowLifecycle.js`、`electron/desktopPrefs.js`、`electron/trayMenuI18n.js` | • 通过 `app.requestSingleInstanceLock()` 保证单实例运行，二次启动自动唤醒已有窗口并转发命令行深链。<br>• 托盘与开机自启偏好持久化于 `<userData>/desktop-prefs.json`（默认 `autoLaunch` 关闭、`tray` 开启；Linux 自启项附带 `--hidden` 静默常驻托盘）。<br>• **Windows 合成器休眠修复（#533/#551）**：启动前在 `win32` 注入 `disable-features=CalculateNativeWinOcclusion`；隐藏到托盘前先清除 iconic 最小化状态（`hideWindowToTray`），恢复时无条件 `show()` + `focus()`（`restoreWindowFromTray`），并在 `win32` 上运行基于双 `requestAnimationFrame` 的绘制探针（`probeWindowPaint`）检测并唤醒停驻的合成器。 |
| **`safeStorage` 加密凭据存储** | `electron/xAuthStorage.js` | • 使用系统级 `safeStorage.encryptString` / `decryptString` 持久化 X 平台认证 Cookie（`authToken`、`ct0`），防止明文写入 IndexedDB（CWE-922）。<br>• 默认账号存放在 `<userData>/x-auth.enc`；隔离 Profile 存放在 `<userData>/profiles/<profileId>/x-auth.enc`（校验 `^p_[a-z0-9_-]{1,32}$`）。<br>• 校验 Cookie 格式与长度上限（`512` 字符）；若系统 `safeStorage.isEncryptionAvailable()` 为 `false` 则拒绝落盘并返回错误。 |
| **滚动诊断日志与旁路抓包脱敏** | `electron/diagLogger.js`、`electron/netTap.js`、`electron/redact.js`、`electron/systemInfo.js` | • 主进程与渲染进程共享同一 JSONL 日志内核，按天滚动写入 `<userData>/logs/diagnostics/diagnostics-YYYY-MM-DD.jsonl`（保留最多 7 个文件）。<br>• 磁盘预算：普通模式单日 `5 MiB` / 总计 `20 MiB`；调试模式单日 `20 MiB` / 总计 `40 MiB`；磁盘异常时静默降级至 1000 条内存环形缓冲。<br>• 泛洪抑制：主进程非 `error` 级别相同 `module+level+message` 在 10s 窗口内折叠为 `repeatCount`；`error` 级别及进程崩溃事件（`uncaughtException`、`unhandledRejection`、`render-process-gone`、`child-process-gone`）立即落盘。<br>• `netTap.wrapFetch` 对出站请求做纯旁路记录（普通模式仅记失败/4xx/5xx，调试模式附带受限于 `4 KiB`/`256 KiB` 及 60 次/分钟预算的预览，跳过二进制与 `text/event-stream`），所有头、URL 与错误均经 `redact.js` 脱敏。 |
| **本地只读 MCP HTTP 服务** | `electron/mcpLocalServer.js`、`electron/mcpDiscovery.js` | • 不依赖 `@modelcontextprotocol/sdk` 的轻量本地 HTTP JSON-RPC MCP 服务，供本机 AI Agent 只读查询星标仓库、统计信息、缓存 Release 与条件向量检索（`gsm_find_similar_repos`、`gsm_vector_search`）。<br>• 渲染进程通过 `mcp:pushSnapshot` 推送只读快照，通过 `mcp:setConfig` / `mcp:start` / `mcp:stop` 控制启停。 |
| **插件宿主与市场** | `electron/plugins/`（`pluginManager.js`、`pluginRuntime.js`、`pluginWorker.js`、`pluginPage.js`、`capabilityRouter.js`、`pluginMarketplace.js`、`pluginRegistryFeed.js`、`webSearch.js`、`releaseDownload.js`） | • 负责本地与市场插件的清单校验（`manifestSchema.js`）、权限授予、Worker 隔离运行、自定义插件页面协议（`PAGE_SCHEME` 注册为特权安全协议并施加 `pageCsp`）、能力路由以及只读社区插件注册表加载。详细开发契约见 [插件 v1 开发指南](./plugins/v1-development.md)。 |

---

## 2. 多网络栈出站代理调度规则

Electron 主进程同时存在三套 HTTP 网络栈，混用会导致运行时报错或目标站点 WAF 拦截。`electron/main.js`、`electron/proxyDispatcher.js` 与 `electron/mainFetch.js` 明确规定了各自适用边界：

| 网络栈 | 实现与诊断采集方式 | 适用场景与关键约束 |
|---|---|---|
| **npm `undici` + `ProxyAgent`** | `undiciFetchTapped`（`diagTap.wrapFetch(undiciFetch, { source: 'main:undici' })`），配合 `proxyDispatcher.js` 维护的单一复用 `ProxyAgent` 池（优先读取 `<userData>/proxy-config.json`，其次环境变量 `HTTPS_PROXY`/`https_proxy`/`ALL_PROXY`/`all_proxy`）。 | **所有携带自定义 `dispatcher`（代理）的出站请求必须使用此栈。**<br>原因：npm `undici@8` 的 `ProxyAgent` 与 Node 内置 `fetch` 的底层 handler 协议不兼容，混用会在拨号前直接抛出 `UND_ERR_INVALID_ARG: invalid onRequestStart method`。 |
| **Node 内置 `fetch`** | `builtinFetchTapped`（`diagTap.wrapFetch(fetch.bind(globalThis), { source: 'main:node-fetch' })`）。 | **无代理场景的常规主进程出站请求，以及 X (`x.com`) 直连请求。**<br>原因：`x.com` 边缘 WAF 会按 TLS 指纹放行 Node 内置 `undici`，而对 npm `undici@8` 返回 `403`。 |
| **Chromium `net.fetch`** | Electron 原生 `net.fetch`，由 `session.webRequest` 观察者零侵入覆盖诊断记录（**禁止再用 `netTap.wrapFetch` 二次包装**，避免重复记录）。 | 需要复用 Chromium 系统网络栈/代理配置（`session.defaultSession.setProxy`）或跨栈兜底（`fetchAcrossStacks`）的场景。 |

> **门禁保护**：`electron/outboundFetchGate.test.js` 会静态检查主进程源码，防止裸调用未包装的全局 `fetch` 或破坏 `undici` 解构导入约定。

---

## 3. `window.electronAPI` IPC 命名空间（`electron/preload.js`）

`electron/preload.js` 仅在主框架（`if (process.isMainFrame)`）通过 `contextBridge.exposeInMainWorld('electronAPI', ...)` 暴露白名单 API，防止嵌入子框架越权调用主进程能力：

| 命名空间 / 方法 | 对应 IPC 通道 | 调用方式与职责 |
|---|---|---|
| **顶层网络代理与代发** | `set-proxy`、`test-proxy`、`x-fetch-timeline`、`x-fetch-graphql`、`telegram-fetch-channel`、`webdav-request` | `invoke`（异步请求/响应）：设置并测试桌面端代理、主进程代发 X/Telegram/WebDAV 请求以绕过渲染进程 CORS 限制。 |
| **`xAuth`** | `x-auth:save`、`x-auth:get`、`x-auth:clear` | `invoke`：按 `profileId` 读写/清除 `safeStorage` 加密的 X 认证凭据。 |
| **`desktop`** | `desktop:getPrefs`、`desktop:setAutoLaunch`、`desktop:setCloseToTray`、`desktop:setMinimizeToTray`、`desktop:setLanguage`、`desktop:readLocaleBundle`、`desktop:show` | `invoke`：桌面端系统偏好、托盘语言同步、按需读取本地化资源包及唤醒主窗口。 |
| **`deepLink`** | `deep-link:consumePending`、`deep-link:open`（主→渲染推送）、`deep-link:notifyResult` | `consumePending` / `notifyResult` 为 `invoke`；`onOpen(listener)` 订阅 `ipcRenderer.on('deep-link:open')` 并返回取消订阅函数。 |
| **`diagnostics`** | `diagnostics:append`、`diagnostics:flush`、`diagnostics:read`、`diagnostics:exportBundle` | `append` / `read` / `exportBundle` 为 `invoke`；`flush` 为 `ipcRenderer.send`（**单向不 `await`**，用于窗口卸载前紧急冲刷日志缓冲）。 |
| **`mcp`** | `mcp:setConfig`、`mcp:pushSnapshot`、`mcp:start`、`mcp:stop` | `invoke`：管理本地只读 MCP 服务配置、数据快照同步与启停。 |
| **`plugins`** | `plugins:list`、`plugins:installFromDirectory`、`plugins:enable`、`plugins:disable`、`plugins:uninstall`、`plugins:runAction`、`plugins:runProcessor`、`plugins:pushSnapshot`、`plugins:runReleaseProcessor`、`plugins:downloadReleaseAsset`、`plugins:runExporter`、`plugins:getPage`、`plugins:requestPageCapability`、`plugins:getSearchEndpoint`、`plugins:configureWebSearch`、`plugins:searchWeb` | `invoke`：插件生命周期、动作/处理器/导出器执行、插件页面能力请求与联网搜索配置。 |
| **`plugins.registry`** | `plugins:loadRegistry` | `invoke`：只读加载并校验社区插件注册表（不含安装动作）。 |
| **`plugins.marketplace`** | `plugins:marketplace:getState`、`addSource`、`updateSource`、`removeSource`、`refresh`、`install` | `invoke`：自助插件市场源管理、目录刷新与插件安装/更新。 |

---

## 4. `github-stars-manager://` URL Scheme 协议（PR #656、PR #757）

`electron/deepLink.js` 定义了桌面端自定义协议 `github-stars-manager://` 的解析、校验与主渲染协调机制，由 `registerProtocolClient` 向操作系统注册为默认协议处理器（开发态 `process.defaultApp` 下传入 `execPath` 与脚本路径）。

### 4.1 支持的动作与别名

动作名优先取 URL `hostname`（如 `github-stars-manager://add-repo?...`），若为空则取首个非空路径段（如 `github-stars-manager:///add-repo?...`），大小写不敏感：

| 规范动作 (`action`) | 允许的别名白名单 | 用途 |
|---|---|---|
| **`add-repo`** | `add-repo`、`add`、`add-repository`、`repo`、`star` | 添加或直接 Star 单个 GitHub 仓库。 |
| **`batch-star`** | `batch-star`、`import-text`、`import-article`、`article`、`batch`、`import` | 导入文章/文本内容并在批量导入弹窗中提取并 Star 仓库。 |

### 4.2 参数键名、编码与长度上限

| 动作 | 参数类别 | 支持的查询参数键名（按优先级取首个非空值） | 约束与规则 |
|---|---|---|---|
| **`add-repo`** | 仓库标识 | `repo`、`url`、`repository` | • 单参数最大长度 `MAX_ADD_REPO_PARAM_LENGTH = 2048` 字符。<br>• 支持 `owner/repo`、`github.com/owner/repo`、`https://github.com/owner/repo(.git)`；拒绝非 `github.com`/`www.github.com` 域名、含端口/认证信息的 URL 以及 GitHub 保留根路径（`RESERVED_GITHUB_ROOTS`，如 `settings`、`explore`、`trending` 等）。<br>• Owner 匹配 `^(?=.{1,39}$)[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$`，Repo 匹配 `^[A-Za-z0-9._-]{1,100}$` 且不能全为 `.`。 |
| **`add-repo`** | 自动 Star 标志 | `star`、`starred`、`addStar`、`autoStar` | • 缺省或空值默认为 `false`。<br>• 真值：`true`、`1`、`yes`、`y`、`on`；假值：`false`、`0`、`no`、`n`、`off`；其余值返回 `invalid-star-param`。 |
| **`batch-star`** | 文本载荷 | `content`、`text`、`body`、`markdown`、`article` | • 解码后正文最大长度 `MAX_BATCH_STAR_CONTENT_LENGTH = 10 MiB`（`10 * 1024 * 1024` 字符）。<br>• 原始 URL 长度上限 `MAX_RAW_URL_LENGTH = MAX_BATCH_STAR_CONTENT_LENGTH * 9 + 4096`（预留 UTF-8 中文百分号编码膨胀空间）。 |
| **`batch-star`** | 内容编码 | `encoding` | • 明文模式（默认）：空字符串或 `plain`/`text`/`txt`/`utf8`/`utf-8`/`markdown`/`md`/`html`/`raw`/`url`/`uri`/`urlencode`/`urlencoded`/`percent`。<br>• Base64 模式：`base64` 或 `base64url`。解析时使用 `getRawQueryParamPreservingPlus` 保留查询串中的原始 `+` 号不被转为空格，随后严格校验字符集与补齐 `=` 后按 UTF-8 解码。 |

**常见拒绝错误码 (`errorCode`)**：`invalid-url`、`unsupported-action`、`missing-repo`、`invalid-repo`、`invalid-star-param`、`missing-content`、`invalid-content`、`content-too-large`。所有被拒绝的深链写入诊断日志时均通过 `sanitizeDeepLinkPreview` 脱敏查询串与片段（`?<redacted>` / `#<redacted>`），避免敏感内容泄露。

### 4.3 主进程到渲染进程协调流程（`createDeepLinkCoordinator`）

1. **冷启动 / 热启动捕获**：
   - Windows / Linux 冷启动通过 `findDeepLinkInArgv(process.argv)` 提取深链；热启动通过 `second-instance` 事件的 `argv` 提取。
   - macOS 通过 `app.on('open-url')` 事件捕获。
2. **窗口唤醒策略**：
   - 当解析成功且为 `batch-star`，或为 `add-repo` 且 `star === false`（需要展示预览/确认弹窗）时，触发 `onWakeWindow`（设置 `wakeWindowOnInitialLoad = true` 覆盖 `--hidden` 静默启动并恢复主窗口）。
   - 当 `add-repo` 且 `star === true`（后台静默 Star）或解析失败时，仅触发 `onEnsureWindow` 确保渲染窗口存在而不强制抢占前台焦点。
3. **就绪握手与缓冲队列**：
   - 渲染进程尚未挂载监听器（或主框架发生非同文档导航 `did-start-navigation` 重置 `markRendererNotReady()`）期间，事件暂存于容量为 `maxPending = 20` 的 FIFO 队列（超限时丢弃最旧条目）。
   - 渲染进程初始化完成后先注册 `window.electronAPI.deepLink.onOpen`，再调用 `window.electronAPI.deepLink.consumePending()` 原子拉取全部积压事件并将状态置为 `rendererReady = true`；此后新到达的深链直接通过 `mainWindow.webContents.send('deep-link:open', payload)` 实时推送。
   - 渲染进程处理完毕后可通过 `window.electronAPI.deepLink.notifyResult(payload)` 通知主进程弹出系统通知反馈结果。
