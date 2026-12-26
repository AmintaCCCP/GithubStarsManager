# Electron 桌面端架构、IPC 与 URL Scheme

本文档面向桌面端维护者与插件/集成开发者，梳理 `electron/` 目录下的主进程核心子系统、多网络栈出站代理调度规则、`window.electronAPI` 安全桥接契约，以及 `github-stars-manager://` URL Scheme 协议规范（PR #656、PR #757）。

- 上游总览：[系统总览架构](./architecture.md)
- 相关文档：[后端 REST API 与同步](./backend-api-and-sync.md) · [插件 v1 开发指南](./plugins/v1-development.md) · [CI/CD 与测试矩阵](./ci-and-testing.md)

---

## 1. 主进程核心子系统（`electron/main.js`）

桌面端基于 **Electron 45**，主窗口严格启用安全隔离参数：`nodeIntegration: false`、`contextIsolation: true`、`sandbox: true`、`webSecurity: true`、`allowRunningInsecureContent: false`。在此基础上，`electron/main.js` 进一步落地了导航与 IPC 信任边界门控（PR #829）：

- **可信应用源与外链校验**：定义 `isTrustedAppUrl`（开发态仅放行 `http://localhost:5173`，生产态仅放行当前应用的 `/dist/index.html` 本地 `file:` URL）与 `isSafeExternalHttpUrl`（如实遵循本地应用定位，放行用户配置的 `http:` 与 `https:` 外部地址，包括本机与局域网服务，拒绝非 HTTP(S) 协议）。
- **可信 IPC 发送方门控**：通过 `isTrustedIpcSender` 与 `handleTrustedIpc` 包装所有敏感 `ipcMain.handle` 处理器，逐次校验发送方窗口（`mainWindow.webContents`）、主框架（`mainWindow.webContents.mainFrame`）以及发送方 URL 是否满足 `isTrustedAppUrl`。
- **主窗口导航与子框架拦截**：主窗口注册了 `setWindowOpenHandler`、`will-navigate` 与 `will-frame-navigate` 拦截规则；外部弹窗仅允许通过 `isSafeExternalHttpUrl` 的地址交由系统浏览器打开，主框架禁止跳转到不可信 URL，子框架仅允许在所属插件 `PAGE_SCHEME://` 源内导航。

```mermaid
flowchart LR
  subgraph Renderer["渲染进程（BrowserWindow 隔离上下文）"]
    MainFrame["主框架 UI<br/>dev: localhost:5173 / prod: file://.../dist/index.html"]
    PluginFrame["受限插件子框架<br/>plugin-page://&lt;id&gt;（仅限同源导航）"]
  end

  Preload{"preload.js 信任门控<br/>process.isMainFrame &amp;&amp;<br/>isTrustedPreloadLocation"}

  subgraph MainProcess["Electron 主进程（electron/main.js）"]
    IpcGate{"handleTrustedIpc<br/>isTrustedIpcSender + isTrustedAppUrl"}
    NavGuard["导航与外链拦截<br/>setWindowOpenHandler · will-navigate<br/>will-frame-navigate · isSafeExternalHttpUrl"]
    NetStacks["多网络栈出站调度<br/>undici ProxyAgent · Node fetch · net.fetch"]
    ReleaseMon["Release Monitor 后台引擎<br/>ETag 轮询 · 免打扰 · 本地优先 Webhook"]
    LocalMcp["本地只读 MCP 服务<br/>127.0.0.1:3927 · snapshotIndexCache · mcpSnapshotPatch"]
    Diagnostics["诊断日志与诊断包<br/>diagLogger · diagBundle · netTap"]
    PluginHost["插件宿主与市场<br/>fs.promises · lifecycleQueues · Worker"]
    DeepLink["深链协调器<br/>github-stars-manager:// · deepLink.js"]
  end

  OS["操作系统 / 外部调用方<br/>浏览器 · Raycast · 命令行 · AI Agent"]

  MainFrame -->|"window.electronAPI"| Preload
  Preload -->|"仅主框架可信源暴露"| IpcGate
  PluginFrame -.->|"无 electronAPI · 仅 postMessage 能力桥"| MainFrame
  PluginFrame -.->|"子框架导航校验"| NavGuard
  MainFrame -.->|"弹窗与导航校验"| NavGuard
  IpcGate --> NetStacks
  IpcGate --> ReleaseMon
  IpcGate --> LocalMcp
  IpcGate --> Diagnostics
  IpcGate --> PluginHost
  IpcGate --> DeepLink
  ReleaseMon -->|"releaseMonitor:onNewReleases 推送"| MainFrame
  OS -->|"URL Scheme / open-url / argv"| DeepLink
  OS -->|"HTTP /mcp · /sse"| LocalMcp
```

核心能力按职责拆分为以下模块：

| 子系统                         | 关键文件                                                                                                                                                                                                                                               | 核心机制说明                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **单实例与窗口/托盘生命周期**  | `electron/main.js`、`electron/windowLifecycle.js`、`electron/desktopPrefs.js`、`electron/trayMenuI18n.js`                                                                                                                                              | • 通过 `app.requestSingleInstanceLock()` 保证单实例运行，二次启动自动唤醒已有窗口并转发命令行深链。<br>• 托盘与开机自启偏好持久化于 `<userData>/desktop-prefs.json`（默认 `autoLaunch` 关闭、`tray` 开启；Linux 自启项附带 `--hidden` 静默常驻托盘）。<br>• **Windows 合成器休眠修复（#533/#551）**：启动前在 `win32` 注入 `disable-features=CalculateNativeWinOcclusion`；隐藏到托盘前先清除 iconic 最小化状态（`hideWindowToTray`），恢复时无条件 `show()` + `focus()`（`restoreWindowFromTray`），并在 `win32` 上运行基于双 `requestAnimationFrame` 的绘制探针（`probeWindowPaint`）检测并唤醒停驻的合成器。                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **`safeStorage` 加密凭据存储** | `electron/xAuthStorage.js`                                                                                                                                                                                                                             | • 使用系统级 `safeStorage.encryptString` / `decryptString` 持久化 X 平台认证 Cookie（`authToken`、`ct0`），防止明文写入 IndexedDB（CWE-922）。<br>• 默认账号存放在 `<userData>/x-auth.enc`；隔离 Profile 存放在 `<userData>/profiles/<profileId>/x-auth.enc`（校验 `^p_[a-z0-9_-]{1,32}$`）。<br>• 校验 Cookie 格式与长度上限（`512` 字符）；若系统 `safeStorage.isEncryptionAvailable()` 为 `false` 则拒绝落盘并返回错误。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| **滚动诊断日志与旁路抓包脱敏** | `electron/diagLogger.js`、`electron/diagBundle.js`、`electron/netTap.js`、`electron/redact.js`、`electron/systemInfo.js`                                                                                                                               | • 主进程与渲染进程共享同一 JSONL 日志内核，按天滚动写入 `<userData>/logs/diagnostics/diagnostics-YYYY-MM-DD.jsonl`（保留最多 7 个文件）。<br>• 磁盘预算：普通模式单日 `5 MiB` / 总计 `20 MiB`；调试模式单日 `20 MiB` / 总计 `40 MiB`；磁盘异常时静默降级至 1000 条内存环形缓冲。<br>• 泛洪抑制：主进程非 `error` 级别相同 `module+level+message` 在 10s 窗口内折叠为 `repeatCount`；`error` 级别及进程崩溃事件（`uncaughtException`、`unhandledRejection`、`render-process-gone`、`child-process-gone`）立即落盘。<br>• **诊断包字节预算裁剪与安全清理（PR #898）**：`electron/diagBundle.js` 预先精确计算各条日志在 `JSON.stringify(..., null, 2)` 下的 UTF-8 字节开销，按预算淘汰全局最旧条目并单次序列化落盘；`electron/diagLogger.js` 的 `clear` 方法先执行 `lstat` 跳过子目录，仅安全清理常规日志文件。<br>• `netTap.wrapFetch` 对出站请求做纯旁路记录（普通模式仅记失败/4xx/5xx，调试模式附带受限于 `4 KiB`/`256 KiB` 及 60 次/分钟预算的预览，跳过二进制与 `text/event-stream`），所有头、URL 与错误均经 `redact.js` 脱敏。                  |
| **Release Monitor 后台引擎**   | `electron/main.js`                                                                                                                                                                                                                                     | • 驻留主进程的后台 Release 轮询与通知引擎（`electron/main.js`）：即使主窗口隐藏至托盘也可按配置间隔执行基于 `If-None-Match` / `ETag` 的条件轮询，结合单仓库预发布与正则规则过滤新版本。<br>• 支持原生桌面通知、免打扰时段（跳过或汇总发送）以及企微、钉钉、Telegram、ntfy、Bark 与通用 JSON 等本地优先 HTTP/HTTPS Webhook 投递，并通过 `releaseMonitor:onNewReleases` 主动向渲染进程推送新发现的 Release 事件。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| **本地只读 MCP HTTP 服务**     | `electron/mcpLocalServer.js`、`electron/mcpSnapshotPatch.js`、`electron/mcpDiscovery.js`、`src/services/mcpSnapshot.ts`、`src/services/mcpElectronBridge.ts`                                                                                           | • 不依赖 `@modelcontextprotocol/sdk` 的轻量本地 HTTP JSON-RPC MCP 服务，供本机 AI Agent 只读查询星标仓库、统计信息、缓存 Release 与条件向量检索（`gsm_find_similar_repos`、`gsm_vector_search`）。<br>• **快照检索缓存与凭据脱敏（PR #824/#867）**：`electron/mcpLocalServer.js` 内置基于 `WeakMap` 的 `snapshotIndexCache` 快照索引缓存以加速高频只读检索；调用 Gemini Embedding 时改用 `x-goog-api-key` 请求头传递密钥，并通过 `redactUrl` 与 `redactSecretSnippet` 对错误输出脱敏。<br>• **快照瘦身、增量补丁合并与停用门控（PR #838/#898）**：渲染进程侧 `src/services/mcpSnapshot.ts` 通过 `projectRepository` 与 `projectRelease` 裁剪推送快照字段；主进程 `electron/mcpSnapshotPatch.js` 对 `mcp:patchSnapshot` 增量快照补丁执行结构校验与合并（基线缺失或补丁畸形时返回 `{ ok: false, needsFullSync: true }` 回退全量推送）；`src/services/mcpElectronBridge.ts` 引入 `bridgeEpoch` 停用门控，防止异步快照推送在停用或切换后产生竞态，再经 `mcp:pushSnapshot`、`mcp:patchSnapshot`、`mcp:setConfig`、`mcp:start`、`mcp:stop` 与主进程协同。 |
| **插件宿主与市场**             | `electron/plugins/`（`pluginManager.js`、`pluginRuntime.js`、`pluginWorker.js`、`pluginPage.js`、`capabilityRouter.js`、`pluginMarketplace.js`、`pluginRegistryFeed.js`、`webSearch.js`、`releaseDownload.js`、`atomicJsonFile.js`、`readBodyCap.js`） | • 负责本地与市场插件的清单校验（`manifestSchema.js`）、权限授予、Worker 隔离运行、自定义插件页面协议（`PAGE_SCHEME` 注册为特权安全协议并施加 `pageCsp`）、能力路由以及只读社区插件注册表加载。<br>• **异步 I/O 与串行生命周期（PR #838/#843/#867/#871/#898）**：`pluginManager.js` 已全面切换至 `fs.promises` 异步文件 I/O，并将 `parseAndValidateManifest`、`validateEntryAsync`、`getPage` 与 `getDownloadAsset` 完成异步化改造，避免大目录与并发下载阻塞主进程事件循环；同时通过 `lifecycleQueues` 与 `runLifecycle` 按插件 ID 串行化安装、启停与卸载操作。<br>• **共享底层工具**：通过 `atomicJsonFile.js`（`writeJsonFileAtomic`）统一执行原子 JSON 落盘，通过 `readBodyCap.js`（`readBodyBytesCapped`、`readBodyTextCapped`）统一限制流式响应体读取上限。详细开发契约见 [插件 v1 开发指南](./plugins/v1-development.md)。                                                                                                                                                                                                                     |

---

## 2. 多网络栈出站代理调度规则

Electron 主进程同时存在三套 HTTP 网络栈，混用会导致运行时报错或目标站点 WAF 拦截。`electron/main.js`、`electron/proxyDispatcher.js` 与 `electron/mainFetch.js` 明确规定了各自适用边界：

| 网络栈                          | 实现与诊断采集方式                                                                                                                                                                                                                                          | 适用场景与关键约束                                                                                                                                                                                                                    |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **npm `undici` + `ProxyAgent`** | `undiciFetchTapped`（`diagTap.wrapFetch(undiciFetch, { source: 'main:undici' })`），配合 `proxyDispatcher.js` 维护的单一复用 `ProxyAgent` 池（优先读取 `<userData>/proxy-config.json`，其次环境变量 `HTTPS_PROXY`/`https_proxy`/`ALL_PROXY`/`all_proxy`）。 | **所有携带自定义 `dispatcher`（代理）的出站请求必须使用此栈。**<br>原因：npm `undici@8` 的 `ProxyAgent` 与 Node 内置 `fetch` 的底层 handler 协议不兼容，混用会在拨号前直接抛出 `UND_ERR_INVALID_ARG: invalid onRequestStart method`。 |
| **Node 内置 `fetch`**           | `builtinFetchTapped`（`diagTap.wrapFetch(fetch.bind(globalThis), { source: 'main:node-fetch' })`）。                                                                                                                                                        | **无代理场景的常规主进程出站请求，以及 X (`x.com`) 直连请求。**<br>原因：`x.com` 边缘 WAF 会按 TLS 指纹放行 Node 内置 `undici`，而对 npm `undici@8` 返回 `403`。                                                                      |
| **Chromium `net.fetch`**        | Electron 原生 `net.fetch`，由 `session.webRequest` 观察者零侵入覆盖诊断记录（**禁止再用 `netTap.wrapFetch` 二次包装**，避免重复记录）。                                                                                                                     | 需要复用 Chromium 系统网络栈/代理配置（`session.defaultSession.setProxy`）或跨栈兜底（`fetchAcrossStacks`）的场景。                                                                                                                   |

> **门禁保护**：`electron/outboundFetchGate.test.js` 会静态检查主进程源码，防止裸调用未包装的全局 `fetch` 或破坏 `undici` 解构导入约定。

---

## 3. `window.electronAPI` IPC 命名空间（`electron/preload.js`）

`electron/preload.js` 已将 `window.electronAPI` 的暴露条件收紧为 `process.isMainFrame && isTrustedPreloadLocation(window.location)`（PR #829）：开发态仅放行 `http://localhost:5173`，生产态仅放行指向 `/dist/index.html` 的本地 `file:` 路径，防止嵌入子框架或非应用页面越权获取桥接对象。主进程侧所有敏感通道同时经 `handleTrustedIpc` / `isTrustedIpcSender` 二次校验发送方窗口、主框架与可信源 URL：

| 命名空间 / 方法           | 对应 IPC 通道                                                                                                                                                                                                                                                                                                                                                                                           | 调用方式与职责                                                                                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **顶层网络代理与代发**    | `set-proxy`、`test-proxy`、`x-fetch-timeline`、`x-fetch-graphql`、`telegram-fetch-channel`、`webdav-request`                                                                                                                                                                                                                                                                                            | `invoke`（异步请求/响应）：设置并测试桌面端代理、主进程代发 X/Telegram/WebDAV 请求以绕过渲染进程 CORS 限制。                                                |
| **`xAuth`**               | `x-auth:save`、`x-auth:get`、`x-auth:clear`                                                                                                                                                                                                                                                                                                                                                             | `invoke`：按 `profileId` 读写/清除 `safeStorage` 加密的 X 认证凭据。                                                                                        |
| **`desktop`**             | `desktop:getPrefs`、`desktop:setAutoLaunch`、`desktop:setCloseToTray`、`desktop:setMinimizeToTray`、`desktop:setLanguage`、`desktop:readLocaleBundle`、`desktop:show`                                                                                                                                                                                                                                   | `invoke`：桌面端系统偏好、托盘语言同步、按需读取本地化资源包及唤醒主窗口。                                                                                  |
| **`deepLink`**            | `deep-link:consumePending`、`deep-link:open`（主→渲染推送）、`deep-link:notifyResult`                                                                                                                                                                                                                                                                                                                   | `consumePending` / `notifyResult` 为 `invoke`；`onOpen(listener)` 订阅 `ipcRenderer.on('deep-link:open')` 并返回取消订阅函数。                              |
| **`releaseMonitor`**      | `releaseMonitor:updateConfig`、`releaseMonitor:runNow`、`releaseMonitor:testWebhook`、`releaseMonitor:onNewReleases`（主→渲染推送）                                                                                                                                                                                                                                                                     | `updateConfig` / `runNow` / `testWebhook` 为 `invoke`；`onNewReleases(listener)` 订阅 `ipcRenderer.on('releaseMonitor:onNewReleases')` 并返回取消订阅函数。 |
| **`diagnostics`**         | `diagnostics:append`、`diagnostics:flush`、`diagnostics:read`、`diagnostics:clear`、`diagnostics:exportBundle`                                                                                                                                                                                                                                                                                          | `append` / `read` / `clear` / `exportBundle` 为 `invoke`；`flush` 为 `ipcRenderer.send`（**单向不 `await`**，用于窗口卸载前紧急冲刷日志缓冲）。             |
| **`mcp`**                 | `mcp:setConfig`、`mcp:pushSnapshot`、`mcp:patchSnapshot`、`mcp:start`、`mcp:stop`                                                                                                                                                                                                                                                                                                                       | `invoke`：管理本地只读 MCP 服务配置、全量/增量数据快照同步与启停。                                                                                          |
| **`plugins`**             | `plugins:list`、`plugins:installFromDirectory`、`plugins:enable`、`plugins:disable`、`plugins:uninstall`、`plugins:runAction`、`plugins:runProcessor`、`plugins:pushSnapshot`、`plugins:runReleaseProcessor`、`plugins:downloadReleaseAsset`、`plugins:runExporter`、`plugins:getPage`、`plugins:requestPageCapability`、`plugins:getSearchEndpoint`、`plugins:configureWebSearch`、`plugins:searchWeb` | `invoke`：插件生命周期、动作/处理器/导出器执行、插件页面能力请求与联网搜索配置。                                                                            |
| **`plugins.registry`**    | `plugins:loadRegistry`                                                                                                                                                                                                                                                                                                                                                                                  | `invoke`：只读加载并校验社区插件注册表（不含安装动作）。                                                                                                    |
| **`plugins.marketplace`** | `plugins:marketplace:getState`、`addSource`、`updateSource`、`removeSource`、`refresh`、`install`                                                                                                                                                                                                                                                                                                       | `invoke`：自助插件市场源管理、目录刷新与插件安装/更新。                                                                                                     |

---

## 4. `github-stars-manager://` URL Scheme 协议（PR #656、PR #757）

`electron/deepLink.js` 定义了桌面端自定义协议 `github-stars-manager://` 的解析、校验与主渲染协调机制，由 `registerProtocolClient` 向操作系统注册为默认协议处理器（开发态 `process.defaultApp` 下传入 `execPath` 与脚本路径）。

### 4.1 支持的动作与别名

动作名优先取 URL `hostname`（如 `github-stars-manager://add-repo?...`），若为空则取首个非空路径段（如 `github-stars-manager:///add-repo?...`），大小写不敏感：

| 规范动作 (`action`) | 允许的别名白名单                                                            | 用途                                                  |
| ------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------- |
| **`add-repo`**      | `add-repo`、`add`、`add-repository`、`repo`、`star`                         | 添加或直接 Star 单个 GitHub 仓库。                    |
| **`batch-star`**    | `batch-star`、`import-text`、`import-article`、`article`、`batch`、`import` | 导入文章/文本内容并在批量导入弹窗中提取并 Star 仓库。 |

### 4.2 参数键名、编码与长度上限

| 动作             | 参数类别       | 支持的查询参数键名（按优先级取首个非空值）       | 约束与规则                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------- | -------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`add-repo`**   | 仓库标识       | `repo`、`url`、`repository`                      | • 单参数最大长度 `MAX_ADD_REPO_PARAM_LENGTH = 2048` 字符。<br>• 支持 `owner/repo`、`github.com/owner/repo`、`https://github.com/owner/repo(.git)`；拒绝非 `github.com`/`www.github.com` 域名、含端口/认证信息的 URL 以及 GitHub 保留根路径（`RESERVED_GITHUB_ROOTS`，如 `settings`、`explore`、`trending` 等）。<br>• Owner 匹配 `^(?=.{1,39}$)[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$`，Repo 匹配 `^[A-Za-z0-9._-]{1,100}$` 且不能全为 `.`。 |
| **`add-repo`**   | 自动 Star 标志 | `star`、`starred`、`addStar`、`autoStar`         | • 缺省或空值默认为 `false`。<br>• 真值：`true`、`1`、`yes`、`y`、`on`；假值：`false`、`0`、`no`、`n`、`off`；其余值返回 `invalid-star-param`。                                                                                                                                                                                                                                                                                        |
| **`batch-star`** | 文本载荷       | `content`、`text`、`body`、`markdown`、`article` | • 解码后正文最大长度 `MAX_BATCH_STAR_CONTENT_LENGTH = 10 MiB`（`10 * 1024 * 1024` 字符）。<br>• 原始 URL 长度上限 `MAX_RAW_URL_LENGTH = MAX_BATCH_STAR_CONTENT_LENGTH * 9 + 4096`（预留 UTF-8 中文百分号编码膨胀空间）。                                                                                                                                                                                                              |
| **`batch-star`** | 内容编码       | `encoding`                                       | • 明文模式（默认）：空字符串或 `plain`/`text`/`txt`/`utf8`/`utf-8`/`markdown`/`md`/`html`/`raw`/`url`/`uri`/`urlencode`/`urlencoded`/`percent`。<br>• Base64 模式：`base64` 或 `base64url`。解析时使用 `getRawQueryParamPreservingPlus` 保留查询串中的原始 `+` 号不被转为空格，随后严格校验字符集与补齐 `=` 后按 UTF-8 解码。                                                                                                         |

**常见拒绝错误码 (`errorCode`)**：`invalid-url`、`unsupported-action`、`missing-repo`、`invalid-repo`、`invalid-star-param`、`missing-content`、`invalid-content`、`content-too-large`。所有被拒绝的深链写入诊断日志时均通过 `sanitizeDeepLinkPreview` 脱敏查询串与片段（`?<redacted>` / `#<redacted>`），避免敏感内容泄露。

### 4.3 主进程到渲染进程协调流程（`createDeepLinkCoordinator`）

```mermaid
flowchart TB
  Start["外部唤起 github-stars-manager://"] --> Capture["多平台捕获<br/>Win/Linux 冷启动 argv · 热启动 second-instance<br/>macOS app.on open-url"]
  Capture --> Parse{"deepLink.js 解析与校验<br/>动作白名单 · 参数与长度上限"}
  Parse -->|"拒绝"| Reject["sanitizeDeepLinkPreview 脱敏落盘<br/>仅 ensureWindow 不抢占焦点"]
  Parse -->|"add-repo 且 star=true"| Ensure["onEnsureWindow<br/>静默确保窗口存在"]
  Parse -->|"batch-star 或 add-repo star=false"| Wake["onWakeWindow<br/>覆盖 --hidden 并唤醒前台窗口"]
  Ensure --> ReadyCheck{"rendererReady ?"}
  Wake --> ReadyCheck
  ReadyCheck -->|"否（启动中或非同文档导航重置）"| Queue["暂存 FIFO 缓冲队列<br/>maxPending = 20"]
  Queue --> Handshake["渲染进程就绪握手<br/>先注册 onOpen 再调用 consumePending"]
  Handshake --> RenderHandle["渲染进程执行预览或收藏"]
  ReadyCheck -->|"是"| Push["webContents.send deep-link:open"]
  Push --> RenderHandle
  RenderHandle --> Notify["deepLink.notifyResult<br/>主进程弹出系统通知"]
```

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
