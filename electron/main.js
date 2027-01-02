const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  clipboard,
  nativeImage,
  nativeTheme,
  shell,
  globalShortcut,
  ipcMain,
  dialog,
  net,
  protocol,
  safeStorage,
  session,
  screen,
  powerMonitor,
  Notification,
  utilityProcess,
} = require('electron');
const { createLocalVectorStoreManager } = require('./localVectorStore');
const { createOnnxModelManager } = require('./onnxModelManager');
const { createOnnxRuntimeManager } = require('./onnxRuntimeManager');
// Windows can leave a minimized or occluded window's compositor parked (#533).
// A page reload keeps the same window, so it does not resume painting. This
// must be set before ready.
if (process.platform === 'win32') {
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
}
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const isDev = process.env.NODE_ENV === 'development';
const DEV_SERVER_URL = 'http://localhost:5173';
const DEV_SERVER_ORIGIN = new URL(DEV_SERVER_URL).origin;
const DEFAULT_PROD_INDEX_URL = pathToFileURL(path.resolve(__dirname, '../dist/index.html')).href;
const RECOVERY_PAGE_PATH = path.resolve(__dirname, 'recovery.html');
const RECOVERY_PAGE_URL = pathToFileURL(RECOVERY_PAGE_PATH).href;
let activeAppIndexUrl = DEFAULT_PROD_INDEX_URL;

function normalizeFilePathname(pathname, platform = process.platform) {
  if (typeof pathname !== 'string' || !pathname) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const normalized = decoded.replace(/\\/g, '/');
  return platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function isTrustedAppUrl(rawUrl, options = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl) return false;
  const devMode = options.isDev ?? isDev;
  const devOrigin = options.devOrigin ?? DEV_SERVER_ORIGIN;
  const trustedFileUrl = options.trustedFileUrl ?? activeAppIndexUrl;
  const platform = options.platform ?? process.platform;

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (devMode) {
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.origin === devOrigin
    );
  }

  if (parsed.protocol !== 'file:' || parsed.hostname !== '') return false;

  let expected;
  try {
    expected = new URL(trustedFileUrl);
  } catch {
    return false;
  }
  if (expected.protocol !== 'file:' || expected.hostname !== '') return false;

  const actualPath = normalizeFilePathname(parsed.pathname, platform);
  const expectedPath = normalizeFilePathname(expected.pathname, platform);
  return actualPath !== null && expectedPath !== null && actualPath === expectedPath;
}

/** Allow http: and https: external URLs (including localhost and LAN HTTP services); reject non-HTTP(S) schemes. */
function isSafeExternalHttpUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  return Boolean(parsed.hostname);
}

function isTrustedRecoveryUrl(rawUrl, options = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl) return false;
  const platform = options.platform ?? process.platform;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'file:' || parsed.hostname !== '') return false;
  let expected;
  try {
    expected = new URL(RECOVERY_PAGE_URL);
  } catch {
    return false;
  }
  const actualPath = normalizeFilePathname(parsed.pathname, platform);
  const expectedPath = normalizeFilePathname(expected.pathname, platform);
  return actualPath !== null && expectedPath !== null && actualPath === expectedPath;
}

function isTrustedIpcSender(event) {
  if (!event || !mainWindow || mainWindow.isDestroyed()) return false;
  if (event.sender !== mainWindow.webContents) return false;
  if (event.senderFrame !== mainWindow.webContents.mainFrame) return false;
  return isTrustedAppUrl(event.senderFrame?.url);
}

function isTrustedRecoveryIpcSender(event) {
  if (!event || !mainWindow || mainWindow.isDestroyed()) return false;
  if (event.sender !== mainWindow.webContents) return false;
  if (event.senderFrame !== mainWindow.webContents.mainFrame) return false;
  return isTrustedRecoveryUrl(event.senderFrame?.url);
}

function handleTrustedIpc(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isTrustedIpcSender(event)) {
      throw new Error(`Unauthorized IPC sender for ${channel}`);
    }
    return handler(event, ...args);
  });
}

function handleRecoveryIpc(channel, handler) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isTrustedRecoveryIpcSender(event)) {
      throw new Error(`Unauthorized recovery IPC sender for ${channel}`);
    }
    return handler(event, ...args);
  });
}

function isPathWithinHome(candidatePath) {
  if (typeof candidatePath !== 'string' || !candidatePath.trim()) return false;
  const homeDir = path.resolve(os.homedir());
  const resolvedPath = path.resolve(candidatePath);
  const normHome = process.platform === 'win32' ? homeDir.toLowerCase() : homeDir;
  const normPath = process.platform === 'win32' ? resolvedPath.toLowerCase() : resolvedPath;
  const homePrefix = normHome.endsWith(path.sep) ? normHome : `${normHome}${path.sep}`;
  return normPath === normHome || normPath.startsWith(homePrefix);
}
const { createMcpLocalServer } = require('./mcpLocalServer');
const {
  applyClientConfig: applyMcpClientConfig,
  detectClients: detectMcpClients,
  ensureBridgeScriptSynced,
  previewClientConfig: previewMcpClientConfig,
  resolveBridgeRuntime: resolveMcpBridgeRuntime,
  testBridgeConnection: testMcpBridgeConnection,
} = require('./mcpClientManager');
const {
  applyDownloadedUpdate,
  listAllBackups: listAllLocalAppBackups,
  listBackups: listLocalAppBackups,
  probeLocalTargetVersion,
  readMacOsAppInfo,
  rollbackLastUpdate,
  runPostDownloadHook,
  scanInstalledApps,
} = require('./localAppUpdater');
const {
  deleteSkill,
  getAllAllowedSkillRoots,
  getDefaultSkillTargets,
  installOrUpdateSkill,
  isPathSameOrInsideAllowedRoots,
  listSkillBackups,
  readSkillFile,
  readSkillTree,
  rollbackSkill,
  scanStandardSkillDirectories,
  setAgentInjection,
  setSkillEnabled,
} = require('./skillsManager');
const { applyMcpSnapshotPatch } = require('./mcpSnapshotPatch');
const { readLocaleBundle } = require('./localeBundles');
// 主进程出站请求的网络栈选择：npm undici@8 的 ProxyAgent（getFetchDispatcher）
// 与 Node 内置 fetch 的 handler 协议不兼容，混用会在拨号前抛
// UND_ERR_INVALID_ARG: invalid onRequestStart method——携带 dispatcher 的
// 调用必须用同版本的 undiciFetch；无代理场景多数目标用内置 fetch 即可，
// 且 x.com 边缘 WAF 按 TLS 指纹放行内置 undici、403 npm undici@8（详见
// X 各 handler 内注释）。
const { fetch: undiciFetch, ProxyAgent } = require('undici');
const { buildProxyUrl, redactProxyUrl, createProxyDispatcher } = require('./proxyDispatcher');
const {
  summarizeFetchError,
  fetchAcrossStacks,
  timeoutSignalFromBudget,
  followRedirectsManually,
  createChromiumManualRedirectFetch,
  toFailureResult,
} = require('./mainFetch');
// 诊断抓包装饰器：纯旁路记录（参数/响应/异常原样透传，见 netTap.js）。
// Chromium 栈（net.fetch）由 session.webRequest 观察者零调用点覆盖
// （官方文档：net.fetch 默认触发 webRequest handlers），不做双重包装。
// 新标识符均含大写 Fetch，且 `fetch.bind(` 不匹配 outboundFetchGate 的
// 裸调用正则（该门禁同时要求本解构行字节级原样保留）。
const diagTap = require('./netTap');
const { createDiagLogger, readLinesReverse } = require('./diagLogger');
const { fitBundleSize } = require('./diagBundle');
const { buildSystemInfo } = require('./systemInfo');
const redact = require('./redact');
const { setNetworkRecorder } = require('./plugins/webSearch');
let diagDebug = false;
const diagLog = createDiagLogger({
  logsDir: path.join(app.getPath('userData'), 'logs', 'diagnostics'),
  // 调试模式放宽磁盘预算：20MB/日、总量 40MB（普通模式 5MB/日、20MB）
  maxFileBytes: () => (diagDebug ? 20 * 1024 * 1024 : 5 * 1024 * 1024),
  maxTotalBytes: () => (diagDebug ? 40 * 1024 * 1024 : 20 * 1024 * 1024),
  maxFiles: 7,
});
const undiciFetchTapped = diagTap.wrapFetch(undiciFetch, {
  source: 'main:undici',
  record: (entry) => diagLog.record(entry),
  isDebugMode: () => diagDebug,
});
const builtinFetchTapped = diagTap.wrapFetch(fetch.bind(globalThis), {
  source: 'main:node-fetch',
  record: (entry) => diagLog.record(entry),
  isDebugMode: () => diagDebug,
});
const { createPluginManager } = require('./plugins/pluginManager');
const { createPluginMarketplace } = require('./plugins/pluginMarketplace');
const { downloadReleaseAsset } = require('./plugins/releaseDownload');
const {
  validateExporterBundleFiles,
  writeExporterBundleToDirectory,
} = require('./plugins/exporterBundleWriter');
const { createReleaseDownloader } = require('./releaseDownloader');
const { loadPluginRegistry } = require('./plugins/pluginRegistryFeed');
const { PAGE_SCHEME, pageCsp } = require('./plugins/pluginPage');
const { isOpenExternalUrlAllowed } = require('./plugins/pluginPageBridge');
const {
  DEFAULT_GLOBAL_QUICK_SEARCH_SHORTCUT,
  DEFAULT_DESKTOP_PREFS,
  isValidGlobalShortcutAccelerator,
  normalizeDesktopPrefs,
  loadDesktopPrefs,
  saveDesktopPrefs,
  getLinuxAutostartPath,
  buildLinuxDesktopEntry,
} = require('./desktopPrefs');
const { getTrayMenuLabels, normalizeLanguage } = require('./trayMenuI18n');
const {
  resolveWindowBackgroundColor,
  createCrashRecoveryCoordinator,
  createUnresponsiveController,
  createChildProcessTracker,
  getRecoveryLabels,
} = require('./crashRecovery');
const { saveEncryptedXAuth, loadEncryptedXAuth, clearEncryptedXAuth } = require('./xAuthStorage');
const {
  scheduleMinimizeToTray,
  hideWindowToTray,
  restoreWindowFromTray,
  registerDidFinishLoadPaintProbe,
  probeWindowPaint,
  isPaintProbePlatform,
} = require('./windowLifecycle');
const {
  findDeepLinkInArgv,
  registerProtocolClient,
  createDeepLinkCoordinator,
  detectClipboardLink,
} = require('./deepLink');
const {
  MIN_WINDOW_WIDTH,
  MIN_WINDOW_HEIGHT,
  loadWindowState,
  saveWindowState,
  resolveInitialWindowState,
  createWindowStateTracker,
} = require('./windowState');

let mainWindow;
let windowStateTracker = null;
let tray = null;
// True only when the user explicitly quits (tray menu / Cmd+Q / before-quit).
// Distinguishes "hide to tray" from "really exit" for close-to-tray (#345).
let isQuitting = false;
let quitConfirmedWithActiveDownloads = false;
let quitConfirmPromptInFlight = false;
// In-memory desktop prefs (#345). Source of truth on disk:
// `<userData>/desktop-prefs.json`. Defaults: autoLaunch OFF, tray ON.
let desktopPrefs = { ...DEFAULT_DESKTOP_PREFS };

const crashRecoveryCoordinator = createCrashRecoveryCoordinator();
const childProcessTracker = createChildProcessTracker();
let lastRecoveryContext = {
  incidentType: 'render-gone',
  reason: 'unknown',
  exitCode: null,
  timestamp: new Date().toISOString(),
};

function formatRecoveryTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function loadMainAppEntry(targetWindow) {
  if (!targetWindow || targetWindow.isDestroyed()) return Promise.resolve();
  if (isDev) {
    return targetWindow.loadURL(DEV_SERVER_URL);
  }
  const possiblePaths = [
    path.join(__dirname, '../dist/index.html'),
    path.join(process.resourcesPath, 'app.asar/dist/index.html'),
    path.join(process.resourcesPath, 'app/dist/index.html'),
    path.join(process.resourcesPath, 'dist/index.html'),
    path.join(__dirname, '../build/index.html'),
  ];
  for (const testPath of possiblePaths) {
    try {
      if (fs.existsSync(testPath)) {
        activeAppIndexUrl = pathToFileURL(path.resolve(testPath)).href;
        return targetWindow.loadFile(testPath);
      }
    } catch {
      continue;
    }
  }
  return Promise.reject(new Error('ENTRY_FILE_NOT_FOUND'));
}

function loadRecoveryPage(context = {}) {
  lastRecoveryContext = {
    incidentType: context.incidentType || 'render-gone',
    reason: typeof context.reason === 'string' && context.reason ? context.reason : 'unknown',
    exitCode:
      typeof context.exitCode === 'number' && Number.isFinite(context.exitCode)
        ? context.exitCode
        : null,
    timestamp: formatRecoveryTimestamp(),
  };
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.setBackgroundColor(resolveWindowBackgroundColor(nativeTheme.shouldUseDarkColors));
  mainWindow.loadFile(RECOVERY_PAGE_PATH).catch((err) => {
    console.error('Failed to load recovery page:', err);
  });
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }
}

// ── Process-level diagnostics (previously invisible crash evidence) ──
// Recording must never itself throw: every handler is guarded, and a failure
// inside diagLog degrades to its in-memory ring.
process.on('uncaughtException', (error) => {
  try {
    diagLog.record({
      level: 'error',
      module: 'electron.process',
      message: 'uncaughtException',
      data: redact.sanitizeError(error),
    });
  } catch {
    /* swallow — diagnostics must not crash the crash handler */
  }
});
process.on('unhandledRejection', (reason) => {
  try {
    diagLog.record({
      level: 'error',
      module: 'electron.process',
      message: 'unhandledRejection',
      data: redact.sanitizeError(reason),
    });
  } catch {
    /* swallow */
  }
});
app.on('render-process-gone', (_event, webContents, details) => {
  const decision = crashRecoveryCoordinator.recordRenderProcessGone(details);
  try {
    diagLog.record({
      level: 'error',
      module: 'electron.app',
      message: `Render process gone: ${decision.reason}`,
      data: {
        reason: decision.reason,
        exitCode: decision.exitCode,
        recoveryAction: decision.action,
        recentCount: decision.recentCount,
        details: redact.sanitizeForLog(details),
      },
    });
  } catch {
    /* swallow */
  }
  if (!mainWindow || mainWindow.isDestroyed() || webContents !== mainWindow.webContents) {
    return;
  }
  if (isQuitting || decision.action === 'ignore') return;
  if (decision.action === 'auto-reload') {
    loadMainAppEntry(mainWindow).catch(() => {
      loadRecoveryPage({
        incidentType: 'render-gone',
        reason: decision.reason,
        exitCode: decision.exitCode,
      });
    });
    return;
  }
  loadRecoveryPage({
    incidentType: 'render-gone',
    reason: decision.reason,
    exitCode: decision.exitCode,
  });
});

let childCrashPromptVisible = false;
app.on('child-process-gone', (_event, details) => {
  const result = childProcessTracker.recordChildProcessGone(details);
  try {
    diagLog.record({
      level: 'error',
      module: 'electron.app',
      message: `Child process gone: ${result.type} ${result.reason}`,
      data: {
        type: result.type,
        reason: result.reason,
        exitCode: result.exitCode,
        recentCount: result.count,
      },
    });
  } catch {
    /* swallow */
  }
  if (
    !result.shouldPromptRestart ||
    isQuitting ||
    childCrashPromptVisible ||
    !mainWindow ||
    mainWindow.isDestroyed()
  ) {
    return;
  }
  childCrashPromptVisible = true;
  const labels = getRecoveryLabels(desktopPrefs.language);
  void dialog
    .showMessageBox(mainWindow, {
      type: 'warning',
      title: labels.childCrashTitle,
      message: labels.childCrashTitle,
      detail: labels.childCrashMessage.replace('{type}', result.type),
      buttons: [labels.childCrashIgnore, labels.childCrashRestart],
      defaultId: 1,
      cancelId: 0,
    })
    .then(({ response }) => {
      if (response === 1) {
        app.relaunch();
        quitConfirmedWithActiveDownloads = true;
        isQuitting = true;
        app.quit();
      }
    })
    .catch(() => {})
    .finally(() => {
      childCrashPromptVisible = false;
    });
});

// `--hidden` is appended to our own Linux autostart entry so login starts in tray.
const startHidden = process.argv.includes('--hidden');
// Set when a deep link with `star=false` arrives before or during cold launch
// so `--hidden` does not suppress showing the BatchStarImportDialog preview.
let wakeWindowOnInitialLoad = false;

let clipboardDetectSeq = 0;

function inspectClipboardOnWindowFocus() {
  if (!desktopPrefs.clipboardFocusDetectEnabled) return;
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
  let rawText;
  try {
    rawText = clipboard.readText();
  } catch {
    return;
  }
  const detected = detectClipboardLink(rawText);
  if (!detected) return;
  const contentHash = crypto
    .createHash('sha256')
    .update(detected.normalizedUrl)
    .digest('hex')
    .slice(0, 16);
  const payload = {
    id: `cb-${++clipboardDetectSeq}-${Date.now()}`,
    source: 'clipboard',
    contentHash,
    ...detected,
    detectedAt: new Date().toISOString(),
  };
  try {
    mainWindow.webContents.send('desktop:clipboardLinkDetected', payload);
  } catch {
    // Window may have closed between check and send
  }
}

const deepLinkCoordinator = createDeepLinkCoordinator({
  onWakeWindow: () => {
    wakeWindowOnInitialLoad = true;
    if (app.isReady()) {
      restoreMainWindow();
    }
  },
  onEnsureWindow: () => {
    if (!app.isReady()) return;
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow();
    }
  },
  onDispatch: (payload) => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('deep-link:open', payload);
    }
  },
  onLog: (entry) => {
    try {
      diagLog.record(entry);
    } catch {
      /* diagnostics must not break deep-link handling */
    }
  },
});

// ── Single instance (#345): a second launch restores the existing window
// instead of spawning a duplicate tray icon.
const gotSingleInstanceLock = app.requestSingleInstanceLock();

protocol.registerSchemesAsPrivileged([
  { scheme: PAGE_SCHEME, privileges: { standard: true, secure: true } },
]);

function createWindow() {
  if (windowStateTracker) {
    windowStateTracker.dispose();
    windowStateTracker = null;
  }

  const userDataPath = app.getPath('userData');
  const savedWindowState = loadWindowState({
    fs,
    pathModule: path,
    userDataPath,
  });
  let displays = [];
  let primaryDisplay = null;
  try {
    displays = screen.getAllDisplays();
    primaryDisplay = screen.getPrimaryDisplay();
  } catch {
    /* fall back to empty displays when screen API is unavailable */
  }
  const initialWindowState = resolveInitialWindowState(savedWindowState, {
    displays,
    primaryDisplay,
  });

  mainWindow = new BrowserWindow({
    width: initialWindowState.width,
    height: initialWindowState.height,
    ...(typeof initialWindowState.x === 'number' && typeof initialWindowState.y === 'number'
      ? { x: initialWindowState.x, y: initialWindowState.y }
      : {}),
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      // Production: keep same-origin + block mixed content. Local files load via loadFile.
      // Dev may relax for Vite HMR / local services if needed later — keep secure by default.
      webSecurity: true,
      allowRunningInsecureContent: false,
      // 生产环境也放开 DevTools（菜单 toggleDevTools role 可作为入口）
      devTools: true,
      preload: path.join(__dirname, 'preload.js'),
    },
    icon: path.join(__dirname, '../build/icon.png'),
    titleBarStyle: 'default', // 使用默认标题栏，避免重叠问题
    show: false,
    // Windows/Linux 隐藏原生顶部菜单栏（Edit/View/Window），按 Alt 可临时呼出；
    // 应用菜单仍通过 Menu.setApplicationMenu 安装，role 快捷键（Ctrl+C/V、Ctrl+Shift+I 等）照常生效。
    // macOS 顶部菜单为系统级常驻，保持可见。
    autoHideMenuBar: process.platform === 'darwin' ? false : true,
    frame: true, // 保持窗口框架
    backgroundColor: resolveWindowBackgroundColor(nativeTheme.shouldUseDarkColors),
    titleBarOverlay: false, // 禁用标题栏覆盖
    trafficLightPosition: { x: 20, y: 20 }, // macOS 交通灯按钮位置
  });

  windowStateTracker = createWindowStateTracker({
    win: mainWindow,
    initialState: initialWindowState,
    onSave: (state) => {
      saveWindowState({ fs, pathModule: path, userDataPath }, state);
    },
  });

  let pendingMaximizeOnShow = Boolean(initialWindowState.isMaximized);
  const showInitialMainWindow = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (pendingMaximizeOnShow) {
      pendingMaximizeOnShow = false;
      mainWindow.maximize();
    }
    if (!mainWindow.isVisible()) {
      mainWindow.show();
    }
  };

  // 添加错误处理和加载事件（fallback 只尝试一次，失败后切入主题一致的静态兜底页）
  let fallbackAttempted = false;
  mainWindow.webContents.on(
    'did-fail-load',
    (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (isMainFrame === false) return;
      // ERR_ABORTED (-3) occurs during normal navigation cancellations
      if (errorCode === -3) return;
      if (isTrustedRecoveryUrl(validatedURL)) return;
      console.error('Failed to load:', errorCode, errorDescription, validatedURL);
      const fallbackPath = path.join(__dirname, '../dist/index.html');
      const alreadyOnFallback =
        typeof validatedURL === 'string' &&
        (validatedURL.includes('/dist/index.html') || validatedURL.endsWith('dist/index.html'));
      if (!fallbackAttempted && !alreadyOnFallback && fs.existsSync(fallbackPath)) {
        fallbackAttempted = true;
        activeAppIndexUrl = pathToFileURL(path.resolve(fallbackPath)).href;
        console.log('Loading fallback page:', fallbackPath);
        mainWindow.loadFile(fallbackPath).catch(() => {
          loadRecoveryPage({
            incidentType: 'load-failed',
            reason: errorDescription || 'did-fail-load',
            exitCode: errorCode,
          });
        });
        return;
      }
      loadRecoveryPage({
        incidentType: 'load-failed',
        reason: errorDescription || 'did-fail-load',
        exitCode: errorCode,
      });
    },
  );

  mainWindow.webContents.on('dom-ready', () => {
    if (isDev) console.log('DOM ready');
  });

  mainWindow.webContents.on('did-start-navigation', (details) => {
    if (details?.isMainFrame && !details?.isSameDocument) {
      deepLinkCoordinator.markRendererNotReady();
    }
  });

  mainWindow.webContents.on('did-finish-load', () => {
    if (isDev) console.log('Page finished loading');
    // 页面加载完成后显示窗口（--hidden 自启常驻托盘时不闪现）
    if ((!startHidden || wakeWindowOnInitialLoad) && !mainWindow.isVisible()) {
      showInitialMainWindow();
    }
  });
  registerDidFinishLoadPaintProbe({
    webContents: mainWindow.webContents,
    getWindow: () => mainWindow,
    scheduleProbe: scheduleWindowPaintProbe,
  });

  // Renderer console errors that escaped every try/catch: record a capped
  // sample (unique-error storms bypass repeat aggregation, so a token bucket
  // here is the hard bound).
  let rendererConsoleErrorBudget = { windowStart: 0, used: 0 };
  mainWindow.webContents.on('console-message', (details) => {
    try {
      if (details?.level !== 'error') return;
      const nowMs = Date.now();
      if (nowMs - rendererConsoleErrorBudget.windowStart >= 60_000) {
        rendererConsoleErrorBudget.windowStart = nowMs;
        rendererConsoleErrorBudget.used = 0;
      }
      if (rendererConsoleErrorBudget.used >= 30) return;
      rendererConsoleErrorBudget.used += 1;
      // Stacks are NOT available here: Electron 45's console-message details
      // only carry message/level/lineNumber/sourceId/frame. Uncaught renderer
      // errors get their (sanitized) stacks from the renderer-side
      // ui.global entries (globalErrorHandlers, installed before any app
      // code) forwarded over diagnosticsBridge IPC; this handler is only the
      // last-resort backstop for errors that escape that path.
      const data = {};
      if (details.sourceId || details.lineNumber) {
        data.sourceId = details.sourceId;
        data.lineNumber = details.lineNumber;
      }
      diagLog.record({
        level: 'error',
        module: 'electron.renderer-console',
        message: String(details.message ?? '').slice(0, 2000),
        ...(Object.keys(data).length > 0 ? { data } : {}),
      });
    } catch {
      /* never break the window */
    }
  });

  if (isDev) {
    mainWindow.loadURL(DEV_SERVER_URL);
    mainWindow.webContents.openDevTools();
  } else {
    // 生产环境：尝试多个可能的路径
    const possiblePaths = [
      path.join(__dirname, '../dist/index.html'),
      path.join(process.resourcesPath, 'app.asar/dist/index.html'),
      path.join(process.resourcesPath, 'app/dist/index.html'),
      path.join(process.resourcesPath, 'dist/index.html'),
      path.join(__dirname, '../build/index.html'),
    ];

    let indexPath = null;
    for (const testPath of possiblePaths) {
      try {
        if (fs.existsSync(testPath)) {
          indexPath = testPath;
          break;
        }
      } catch {
        // 忽略文件系统错误，继续尝试下一个路径
        continue;
      }
    }

    if (indexPath) {
      activeAppIndexUrl = pathToFileURL(path.resolve(indexPath)).href;
      console.log('Loading application from:', indexPath);
      mainWindow.loadFile(indexPath).catch((error) => {
        console.error('Failed to load file:', error);
        loadRecoveryPage({
          incidentType: 'load-failed',
          reason: error instanceof Error ? error.message : 'load-file-failed',
          exitCode: null,
        });
      });
    } else {
      console.error('Could not find index.html in any expected location');
      console.log('Checked paths:', possiblePaths);
      console.log('Current directory:', __dirname);
      console.log('Process resources path:', process.resourcesPath);
      loadRecoveryPage({
        incidentType: 'entry-missing',
        reason: 'dist/index.html not found',
        exitCode: null,
      });
    }
  }

  mainWindow.once('ready-to-show', () => {
    if (!startHidden || wakeWindowOnInitialLoad) {
      showInitialMainWindow();
    }
  });

  // 提供稳定的菜单与编辑快捷键（生产环境）
  const sharedMenus = [
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { type: 'separator' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [{ role: 'minimize' }, { role: 'close' }],
    },
  ];
  const menuTemplate =
    process.platform === 'darwin'
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          },
          ...sharedMenus,
        ]
      : sharedMenus;
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate));

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalHttpUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedAppUrl(url)) {
      event.preventDefault();
    }
  });

  mainWindow.webContents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) {
      if (!isTrustedAppUrl(event.url)) {
        event.preventDefault();
      }
      return;
    }
    if (!event.url.startsWith(`${PAGE_SCHEME}://`)) {
      event.preventDefault();
      return;
    }
    const current = event.frame?.url;
    if (current?.startsWith(`${PAGE_SCHEME}://`)) {
      const previousPage = new URL(current);
      const nextPage = new URL(event.url);
      if (
        previousPage.hostname !== nextPage.hostname ||
        previousPage.pathname.split('/')[1] !== nextPage.pathname.split('/')[1]
      )
        event.preventDefault();
    }
  });

  mainWindow.on('close', (event) => {
    windowStateTracker?.flush();
    // #345: 关闭默认常驻托盘（设置-通用可改）。真退出只走 isQuitting 路径。
    if (!isQuitting && desktopPrefs.closeToTray) {
      event.preventDefault();
      hideWindowToTray({ win: mainWindow });
    }
  });

  mainWindow.on('minimize', () => {
    // Electron emits this after the native minimized state is committed.
    // Defer tray hide to avoid re-entering Windows window-state handling.
    scheduleMinimizeToTray({
      win: mainWindow,
      shouldHide: () => desktopPrefs.minimizeToTray,
    });
  });

  mainWindow.on('show', () => {
    if (pendingMaximizeOnShow && mainWindow && !mainWindow.isDestroyed()) {
      pendingMaximizeOnShow = false;
      mainWindow.maximize();
    }
    scheduleWindowPaintProbe('show');
  });
  mainWindow.on('restore', () => scheduleWindowPaintProbe('restore'));
  mainWindow.on('focus', () => {
    scheduleWindowPaintProbe('focus');
    inspectClipboardOnWindowFocus();
  });

  const unresponsiveController = createUnresponsiveController({
    onTrigger: async () => {
      if (!mainWindow || mainWindow.isDestroyed() || isQuitting) return;
      try {
        diagLog.record({
          level: 'warn',
          module: 'electron.window',
          message: 'Main window unresponsive',
        });
      } catch {
        /* swallow */
      }
      const labels = getRecoveryLabels(desktopPrefs.language);
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        title: labels.unresponsiveTitle,
        message: labels.unresponsiveTitle,
        detail: labels.unresponsiveMessage,
        buttons: [labels.unresponsiveWait, labels.unresponsiveReload, labels.unresponsiveRestart],
        defaultId: 0,
        cancelId: 0,
      });
      if (!unresponsiveController.isUnresponsive()) return;
      if (response === 1 && mainWindow && !mainWindow.isDestroyed()) {
        loadMainAppEntry(mainWindow).catch(() => {
          loadRecoveryPage({
            incidentType: 'load-failed',
            reason: 'unresponsive-reload-failed',
            exitCode: null,
          });
        });
      } else if (response === 2) {
        app.relaunch();
        quitConfirmedWithActiveDownloads = true;
        isQuitting = true;
        app.quit();
      }
    },
  });

  mainWindow.on('unresponsive', () => {
    unresponsiveController.markUnresponsive();
  });

  mainWindow.on('responsive', () => {
    unresponsiveController.markResponsive();
  });

  mainWindow.on('closed', () => {
    windowStateTracker?.dispose();
    windowStateTracker = null;
    unresponsiveController.dispose();
    deepLinkCoordinator.markRendererNotReady();
    mainWindow = null;
  });
}

const PROXY_CONFIG_PATH = path.join(app.getPath('userData'), 'proxy-config.json');
const proxyDispatcher = createProxyDispatcher({
  configPath: PROXY_CONFIG_PATH,
  fs,
  ProxyAgent,
});

function loadProxyConfig() {
  return proxyDispatcher.loadProxyConfig();
}

function saveProxyConfig(config) {
  proxyDispatcher.saveProxyConfig(config);
}

async function applyProxy(config) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const proxyUrl = buildProxyUrl(config);
  if (proxyUrl) {
    await mainWindow.webContents.session.setProxy({
      proxyRules: proxyUrl,
      proxyBypassRules: '<local>;localhost;127.0.0.1',
    });
    // Never log credentials embedded in proxy URLs
    console.log('[Proxy] Applied:', redactProxyUrl(proxyUrl));
  } else {
    await mainWindow.webContents.session.setProxy({ mode: 'system' });
    console.log('[Proxy] Disabled, using system proxy settings');
  }
}

function getFetchDispatcher() {
  return proxyDispatcher.getFetchDispatcher();
}

// X 推文频道：主进程代抓 x.com 未登录主页
handleTrustedIpc('x-fetch-timeline', async (_event, handle) => {
  if (typeof handle !== 'string' || !/^[A-Za-z0-9_]{1,15}$/.test(handle)) {
    return { success: false, error: 'invalid handle' };
  }
  try {
    const timelineUrl = `https://x.com/${handle}`;
    const timelineHeaders = {
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-US,en;q=0.9',
    };
    const { response } = await fetchAcrossStacks(
      [
        // 首选 Node 栈：无应用代理时用内置 fetch——x.com 边缘 WAF 按 TLS 指纹
        // 放行内置 undici（#356 起长期可用）却 403 npm undici@8（HTML 挑战页，
        // 实测）；配置应用代理时内置 fetch 无法接收 undici@8 的 ProxyAgent
        // （handler 协议不兼容），只能用同版本 undici fetch
        {
          name: 'undici',
          run: async ({ remainingMs }) => {
            const dispatcher = getFetchDispatcher();
            const fetchImpl = dispatcher ? undiciFetchTapped : builtinFetchTapped;
            return fetchImpl(timelineUrl, {
              headers: timelineHeaders,
              signal: timeoutSignalFromBudget(remainingMs, 20_000),
              ...(dispatcher ? { dispatcher } : {}),
            });
          },
          // 边缘按指纹 403/429 时该栈视为未命中，让位给 Chromium 栈
          onResponseRetryable: (response) => response.status === 403 || response.status === 429,
        },
        // 回退 Chromium 栈：跟随 session 代理（含“系统代理”），并使用系统证书库
        {
          name: 'chromium',
          run: ({ remainingMs }) =>
            net.fetch(timelineUrl, {
              headers: timelineHeaders,
              signal: timeoutSignalFromBudget(remainingMs, 20_000),
            }),
        },
      ],
      { totalTimeoutMs: 20_000 },
    );
    if (!response.ok) {
      return { success: false, error: `x.com responded ${response.status}` };
    }
    const html = await response.text();
    return { success: true, html };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
});

// Telegram 频道：主进程代抓 t.me/s/<name> 公开网页预览（渲染进程受 CORS 限制；
// net.fetch 走 Chromium 网络栈，自动跟随应用内已设置的代理）
handleTrustedIpc('telegram-fetch-channel', async (_event, channel, before) => {
  if (typeof channel !== 'string' || !/^[A-Za-z0-9_]{3,64}$/.test(channel)) {
    return { success: false, error: 'invalid channel' };
  }
  if (
    before !== undefined &&
    before !== null &&
    before !== '' &&
    (typeof before !== 'string' || !/^\d{1,20}$/.test(before))
  ) {
    return { success: false, error: 'invalid before cursor' };
  }
  try {
    const suffix = before ? `?before=${before}` : '';
    const telegramUrl = `https://t.me/s/${channel}${suffix}`;
    const telegramHeaders = {
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'en-US,en;q=0.9',
    };
    const { response } = await fetchAcrossStacks(
      [
        // 首选 Chromium 栈：跟随 session 代理（含应用内代理与“系统代理”模式）
        {
          name: 'chromium',
          run: ({ remainingMs }) =>
            net.fetch(telegramUrl, {
              headers: telegramHeaders,
              signal: timeoutSignalFromBudget(remainingMs, 20_000),
            }),
        },
        // 回退 undici：跟随应用内代理/环境变量代理（Chromium 栈整体不可用时兜底）
        {
          name: 'undici',
          run: async ({ remainingMs }) => {
            const dispatcher = getFetchDispatcher();
            return undiciFetchTapped(telegramUrl, {
              headers: telegramHeaders,
              signal: timeoutSignalFromBudget(remainingMs, 20_000),
              ...(dispatcher ? { dispatcher } : {}),
            });
          },
        },
      ],
      { totalTimeoutMs: 20_000 },
    );
    if (!response.ok) {
      return { success: false, error: `t.me responded ${response.status}` };
    }
    const html = await response.text();
    return { success: true, html };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
});

// WebDAV：主进程代发 DAV 请求。
// 渲染进程开启了 webSecurity，且桌面版以 file:// 为源、又不携带后端，
// 浏览器直连会被 WebDAV 服务器的 CORS 策略拦下（PROPFIND/MKCOL/PUT 等）。
// 首选 Node fetch（undici，跟随应用内代理/环境变量代理）；网络层失败时回退
// Chromium 栈（net.fetch），它跟随 session 代理（含“系统代理”）并使用系统
// 证书库——undici 直连失败（系统代理/VPN 仅对 Chromium 生效、企业根证书装在
// 系统钥匙串、自签名证书已被系统信任等）的大量场景可由此成功。
// 主机不设白名单：WebDAV 普遍部署在用户自有的云盘或局域网 NAS 上。
const WEBDAV_ALLOWED_METHODS = new Set([
  'GET',
  'HEAD',
  'PUT',
  'POST',
  'DELETE',
  'OPTIONS',
  'PROPFIND',
  'PROPPATCH',
  'MKCOL',
  'COPY',
  'MOVE',
  'LOCK',
  'UNLOCK',
]);
handleTrustedIpc('webdav-request', async (_event, params) => {
  const { url, method, headers, body, timeoutMs } = params ?? {};
  if (typeof url !== 'string') {
    return { success: false, error: 'invalid url' };
  }
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { success: false, error: 'invalid url' };
  }
  // 仅允许 http(s)：避免 file:/data: 等本地协议被主进程读取
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { success: false, error: 'unsupported protocol' };
  }
  const upperMethod = typeof method === 'string' ? method.toUpperCase() : '';
  if (!WEBDAV_ALLOWED_METHODS.has(upperMethod)) {
    return { success: false, error: 'invalid method' };
  }
  // 头值必须是非 CRLF 字符串，防止请求头注入
  const safeHeaders = {};
  if (headers && typeof headers === 'object') {
    for (const [key, value] of Object.entries(headers)) {
      if (typeof value !== 'string' || /[\r\n]/.test(key) || /[\r\n]/.test(value)) continue;
      safeHeaders[key] = value;
    }
  }
  // 与前端一致的超时上限（WebDAV 上传最长 300s）；多栈尝试共享这一预算
  const timeout = Number.isFinite(timeoutMs)
    ? Math.min(Math.max(Math.trunc(timeoutMs), 1000), 300000)
    : 60000;
  // GET/HEAD 带 body 会被 undici 拒绝（Chromium 栈同样不允许）
  const hasBody = !!body && upperMethod !== 'GET' && upperMethod !== 'HEAD';
  const stacks = [
    {
      name: 'undici',
      run: async ({ remainingMs }) => {
        const dispatcher = getFetchDispatcher();
        return undiciFetchTapped(parsed.toString(), {
          method: upperMethod,
          headers: safeHeaders,
          ...(hasBody ? { body } : {}),
          signal: timeoutSignalFromBudget(remainingMs, timeout),
          ...(dispatcher ? { dispatcher } : {}),
        });
      },
    },
    // net.fetch 的自动重定向在跨域跳转时仍会转发 Authorization（Electron 44 实测），
    // 携带 Basic 凭据的 DAV 请求必须手动跟随跳转，跨源时剥离凭据头
    {
      name: 'chromium',
      run: ({ remainingMs }) =>
        followRedirectsManually(net.fetch, parsed.toString(), {
          method: upperMethod,
          headers: safeHeaders,
          ...(hasBody ? { body } : {}),
          signal: timeoutSignalFromBudget(remainingMs, timeout),
        }),
    },
  ];
  // LOCK/POST 非幂等：网络层失败时跨栈重放可能产生重复锁/重复提交，只用单栈
  const eligibleStacks =
    upperMethod === 'LOCK' || upperMethod === 'POST' ? stacks.slice(0, 1) : stacks;
  try {
    const { response } = await fetchAcrossStacks(eligibleStacks, { totalTimeoutMs: timeout });
    const text = await response.text();
    return {
      success: true,
      status: response.status,
      statusText: response.statusText,
      body: text,
      contentType: response.headers.get('content-type') ?? undefined,
    };
  } catch (error) {
    // 归一超时与结构化 cause，供渲染进程映射为可操作的修复建议
    return toFailureResult(error);
  }
});

// X 推文频道鉴权路径：主进程代发 x.com GraphQL / 静态资源 GET 请求
// （带用户的 auth_token/ct0 Cookie；使用 Node fetch 保持 TLS 指纹并规避 Chromium 对自定义 Header 的限制）
// 只允许受控操作对应的 URL（调用方不可任意指定 x.com 路径）：
// - 登录态首页（queryId 提取入口）
// - abs.twimg.com 主脚本（queryId 提取源，绝不附带 X Cookie）
// - GraphQL UserTweets / UserByScreenName（queryId 动态，操作名固定）
// 免登录 guest 流程（auth 为 null）：auth 缺失或鉴权请求被边缘 403 时由渲染
// 进程降级调用——x.com 主站的边缘 WAF 对 Node 网络栈按 TLS 指纹拦 403 HTML
// 挑战页，guest GraphQL 必须走 Chromium 栈（net.fetch，实测 200）；guest
// token 的激活端点在 api.x.com，不做指纹拦截，undici（跟随应用代理）优先。
// guest 拿不到登录态首页，queryId 提取入口 x.com/home 改用公开落地页。
const X_HOME_URL = 'https://x.com/home';
const X_MAIN_JS_PATTERN =
  /^https:\/\/abs\.twimg\.com\/responsive-web\/client-web\/main\.[a-zA-Z0-9_-]+\.js$/;
const X_GRAPHQL_API_PATTERN =
  /^https:\/\/x\.com\/i\/api\/graphql\/[A-Za-z0-9_-]+\/(UserTweets|UserByScreenName)(\?.*)?$/;
const isAllowedXProxyUrl = (url) =>
  url === X_HOME_URL || X_MAIN_JS_PATTERN.test(url) || X_GRAPHQL_API_PATTERN.test(url);
const X_COOKIE_VALUE_PATTERN = /^[\w%+/=.~-]+$/;
const X_BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
// x.com 公共 Web 客户端 Bearer（public-by-design）：随 x.com 前端 JS 分发给
// 所有访客、浏览器请求 x.com 一律携带的公开常量，非用户凭据、无特权访问，
// GitGuardian 的通用高熵检测对它属误报。
// prettier-ignore
const X_BEARER_TOKEN = 'AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA';
const X_GUEST_ACTIVATE_URL = 'https://api.x.com/1.1/guest/activate.json';
/** guest token 进程内缓存：激活端点有频控，跨请求复用；403/401 时强制刷新 */
let xGuestToken = null;

async function fetchXGuestToken() {
  const activateHeaders = {
    'User-Agent': X_BROWSER_UA,
    Authorization: `Bearer ${X_BEARER_TOKEN}`,
  };
  const { response } = await fetchAcrossStacks(
    [
      {
        name: 'undici',
        run: async ({ remainingMs }) => {
          const dispatcher = getFetchDispatcher();
          const fetchImpl = dispatcher ? undiciFetchTapped : builtinFetchTapped;
          return fetchImpl(X_GUEST_ACTIVATE_URL, {
            method: 'POST',
            headers: activateHeaders,
            signal: timeoutSignalFromBudget(remainingMs, 15_000),
            ...(dispatcher ? { dispatcher } : {}),
          });
        },
      },
      {
        name: 'chromium',
        run: ({ remainingMs }) =>
          net.fetch(X_GUEST_ACTIVATE_URL, {
            method: 'POST',
            headers: activateHeaders,
            signal: timeoutSignalFromBudget(remainingMs, 15_000),
          }),
      },
    ],
    { totalTimeoutMs: 15_000 },
  );
  if (!response.ok) {
    throw new Error(`x.com guest token activate failed (${response.status})`);
  }
  const payload = await response.json();
  if (typeof payload?.guest_token !== 'string' || !/^\d{6,}$/.test(payload.guest_token)) {
    throw new Error('x.com guest token activate returned invalid payload');
  }
  return payload.guest_token;
}

async function getXGuestToken(forceRefresh = false) {
  if (xGuestToken && !forceRefresh) return xGuestToken;
  xGuestToken = await fetchXGuestToken();
  return xGuestToken;
}

handleTrustedIpc('x-fetch-graphql', async (_event, url, auth) => {
  if (typeof url !== 'string' || !isAllowedXProxyUrl(url)) {
    return { success: false, error: 'invalid url' };
  }
  const authToken =
    typeof auth?.authToken === 'string'
      ? auth.authToken
          .trim()
          .replace(/^["']|["']$/g, '')
          .trim()
      : '';
  const ct0 =
    typeof auth?.ct0 === 'string'
      ? auth.ct0
          .trim()
          .replace(/^["']|["']$/g, '')
          .trim()
      : '';
  const hasCookieAuth = !!(
    authToken &&
    ct0 &&
    X_COOKIE_VALUE_PATTERN.test(authToken) &&
    X_COOKIE_VALUE_PATTERN.test(ct0)
  );
  // 显式携带 Cookie 但格式非法：调用方指定了鉴权路径，直接拒绝而非静默降级 guest
  if (auth && !hasCookieAuth) {
    return { success: false, error: 'invalid auth cookies' };
  }
  try {
    if (hasCookieAuth) {
      // GraphQL API 请求带 Bearer/CSRF 等专有头；HTML 页面与静态资源带这些头
      // 反而被 x.com 拒 401（实测），只发 UA + Cookie
      const isApiCall = url.startsWith('https://x.com/i/api/');
      const headers = isApiCall
        ? {
            'User-Agent': X_BROWSER_UA,
            Accept: '*/*',
            Authorization: `Bearer ${X_BEARER_TOKEN}`,
            'X-CSRF-Token': ct0,
            'X-Twitter-Auth-Type': 'OAuth2Session',
            'X-Twitter-Active-User': 'yes',
            Cookie: `auth_token=${authToken}; ct0=${ct0}`,
          }
        : {
            'User-Agent': X_BROWSER_UA,
            Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
            ...(url.startsWith('https://x.com/')
              ? { Cookie: `auth_token=${authToken}; ct0=${ct0}` }
              : {}),
          };
      // redirect: 'error' — 拒绝跨域（及一切）重定向，避免 Cookie 被转到允许域名之外
      const dispatcher = getFetchDispatcher();
      // 内置 fetch 的 TLS 指纹被 x.com 边缘放行（#356 起长期可用）；npm undici@8
      // 的指纹会被 403。仅当需要应用代理 dispatcher 时才用同版本 undici fetch
      //（此时若仍被边缘 403，渲染进程会自动降级 guest 流程）
      const fetchImpl = dispatcher ? undiciFetchTapped : builtinFetchTapped;
      const response = await fetchImpl(url, {
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
        ...(dispatcher ? { dispatcher } : {}),
      });
      if (typeof response.url === 'string' && response.url && !isAllowedXProxyUrl(response.url)) {
        return { success: false, error: 'redirect blocked' };
      }
      if (!response.ok) {
        return { success: false, error: `x.com responded ${response.status}` };
      }
      const body = await response.text();
      return { success: true, body };
    }

    // 免登录 guest 流程：Chromium 栈（net.fetch；Cookie 属受禁请求头，
    // 无法经 net.fetch 显式携带，但 guest 流程本就不需要）
    const targetUrl = url === X_HOME_URL ? 'https://x.com/' : url;
    const isApiCall = targetUrl.startsWith('https://x.com/i/api/');
    for (let attempt = 0; attempt < 2; attempt++) {
      const headers = isApiCall
        ? {
            'User-Agent': X_BROWSER_UA,
            Accept: '*/*',
            Authorization: `Bearer ${X_BEARER_TOKEN}`,
            'x-guest-token': await getXGuestToken(attempt > 0),
            'X-Twitter-Active-User': 'yes',
          }
        : {
            'User-Agent': X_BROWSER_UA,
            Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
          };
      const response = await net.fetch(targetUrl, {
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
      });
      if (response.ok) {
        const body = await response.text();
        return { success: true, body };
      }
      // guest token 可能过期/被吊销：API 请求 403/401 时强制刷新一次再试
      if (isApiCall && (response.status === 403 || response.status === 401) && attempt === 0) {
        continue;
      }
      return { success: false, error: `x.com responded ${response.status}` };
    }
    return { success: false, error: 'x.com responded 403' };
  } catch (error) {
    // undici 的网络层失败统一是 "fetch failed"，真实原因在 cause 链上
    return { success: false, error: summarizeFetchError(error).message };
  }
});

handleTrustedIpc('x-auth:save', async (_event, auth, profileId) => {
  if (auth === null || auth === undefined) {
    console.log('[x-auth:save] clearing (null payload)');
    return saveEncryptedXAuth(
      { fs, pathModule: path, userDataPath: app.getPath('userData'), safeStorage },
      null,
      profileId,
    );
  }
  if (typeof auth !== 'object' || Array.isArray(auth)) {
    console.warn('[x-auth:save] rejected: invalid auth payload type');
    return { success: false, error: 'invalid auth payload' };
  }
  const authToken =
    typeof auth.authToken === 'string'
      ? auth.authToken
          .trim()
          .replace(/^["']|["']$/g, '')
          .trim()
      : '';
  const ct0 =
    typeof auth.ct0 === 'string'
      ? auth.ct0
          .trim()
          .replace(/^["']|["']$/g, '')
          .trim()
      : '';
  if (!authToken && !ct0) {
    console.log('[x-auth:save] clearing (empty tokens)');
    return saveEncryptedXAuth(
      { fs, pathModule: path, userDataPath: app.getPath('userData'), safeStorage },
      null,
      profileId,
    );
  }
  if (
    !authToken ||
    !ct0 ||
    authToken.length > 512 ||
    ct0.length > 512 ||
    !X_COOKIE_VALUE_PATTERN.test(authToken) ||
    !X_COOKIE_VALUE_PATTERN.test(ct0)
  ) {
    console.warn('[x-auth:save] rejected: invalid auth cookies', {
      authTokenLen: authToken.length,
      ct0Len: ct0.length,
    });
    return { success: false, error: 'invalid auth cookies' };
  }
  const result = saveEncryptedXAuth(
    { fs, pathModule: path, userDataPath: app.getPath('userData'), safeStorage },
    { authToken, ct0 },
    profileId,
  );
  console.log('[x-auth:save] result:', result.success ? 'OK' : `FAIL: ${result.error}`);
  return result;
});

handleTrustedIpc('x-auth:get', async (_event, profileId) => {
  const result = loadEncryptedXAuth(
    { fs, pathModule: path, userDataPath: app.getPath('userData'), safeStorage },
    profileId,
  );
  console.log('[x-auth:get] result:', result ? 'found credentials' : 'no credentials on disk');
  return result;
});

handleTrustedIpc('x-auth:clear', async (_event, profileId) => {
  const result = clearEncryptedXAuth(
    { fs, pathModule: path, userDataPath: app.getPath('userData') },
    profileId,
  );
  console.log('[x-auth:clear] result:', result.success ? 'OK' : `FAIL: ${result.error}`);
  return result;
});

handleTrustedIpc('set-proxy', async (event, config) => {
  saveProxyConfig(config);
  await applyProxy(config);
  return { success: true };
});

handleTrustedIpc('test-proxy', async (event, config) => {
  const net = require('node:net');
  const connectToProxy = () =>
    new Promise((resolve, reject) => {
      const socket = new net.Socket();
      socket.setTimeout(5000);
      socket.on('connect', () => resolve(socket));
      socket.on('timeout', () => {
        socket.destroy();
        reject(new Error('Connection timeout'));
      });
      socket.on('error', (err) => reject(err));
      socket.connect(config.port, config.host);
    });
  try {
    if (config.type === 'socks5') {
      const socket = await connectToProxy();
      return await new Promise((resolve) => {
        const greeting = config.username
          ? Buffer.from([0x05, 0x02, 0x00, 0x02])
          : Buffer.from([0x05, 0x01, 0x00]);
        socket.setTimeout(5000);
        socket.write(greeting);
        let step = 0;
        let buffered = Buffer.alloc(0);
        socket.on('data', (chunk) => {
          buffered = Buffer.concat([buffered, chunk]);
          if (step === 0) {
            if (buffered.length < 2) return;
            const data = buffered;
            if (data[0] !== 0x05) {
              socket.destroy();
              resolve({ success: false, error: 'Invalid SOCKS5 version' });
              return;
            }
            if (data[1] === 0xff) {
              socket.destroy();
              resolve({ success: false, error: 'No acceptable auth method' });
              return;
            }
            if (data[1] === 0x02 && config.username && config.password) {
              step = 1;
              buffered = Buffer.alloc(0);
              const userBuf = Buffer.from(config.username, 'utf8');
              const passBuf = Buffer.from(config.password, 'utf8');
              const authReq = Buffer.alloc(3 + userBuf.length + passBuf.length);
              authReq[0] = 0x01;
              authReq[1] = userBuf.length;
              userBuf.copy(authReq, 2);
              authReq[2 + userBuf.length] = passBuf.length;
              passBuf.copy(authReq, 3 + userBuf.length);
              socket.write(authReq);
            } else {
              socket.destroy();
              resolve({ success: true });
            }
          } else if (step === 1) {
            if (buffered.length < 2) return;
            const data = buffered;
            socket.destroy();
            resolve(
              data[0] === 0x01 && data[1] === 0x00
                ? { success: true }
                : { success: false, error: 'SOCKS5 authentication failed' },
            );
          }
        });
        socket.on('timeout', () => {
          socket.destroy();
          resolve({ success: false, error: 'SOCKS5 handshake timeout' });
        });
        socket.on('error', (err) => resolve({ success: false, error: err.message }));
      });
    } else {
      const socket = await connectToProxy();
      return await new Promise((resolve) => {
        socket.setTimeout(5000);
        const authHeader =
          config.username && config.password
            ? 'Proxy-Authorization: Basic ' +
              Buffer.from(config.username + ':' + config.password).toString('base64') +
              '\r\n'
            : '';
        socket.write(
          'CONNECT httpbin.org:443 HTTP/1.1\r\nHost: httpbin.org:443\r\n' + authHeader + '\r\n',
        );
        let responseData = '';
        socket.on('data', (data) => {
          responseData += data.toString();
          if (responseData.includes('\r\n\r\n')) {
            socket.destroy();
            if (responseData.includes('200')) resolve({ success: true });
            else if (responseData.includes('407'))
              resolve({ success: false, error: 'Proxy authentication required' });
            else
              resolve({
                success: false,
                error: 'Proxy rejected: ' + (responseData.split('\r\n')[0] || 'Unknown'),
              });
          }
        });
        socket.on('timeout', () => {
          socket.destroy();
          resolve({ success: false, error: 'HTTP proxy handshake timeout' });
        });
        socket.on('error', (err) => resolve({ success: false, error: err.message }));
      });
    }
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// ── Desktop prefs: auto-launch + tray behavior (#345) ──
// Defaults: autoLaunch OFF, closeToTray/minimizeToTray ON (see desktopPrefs.js).

function getDesktopUserDataPath() {
  return app.getPath('userData');
}

function reloadDesktopPrefs() {
  let fallbackLanguage = DEFAULT_DESKTOP_PREFS.language;
  try {
    const systemLocale = app.getLocale();
    if (systemLocale) {
      fallbackLanguage = normalizeLanguage(systemLocale);
    }
  } catch {
    // Ignore app.getLocale errors before ready
  }
  desktopPrefs = loadDesktopPrefs({
    fs,
    pathModule: path,
    userDataPath: getDesktopUserDataPath(),
    fallbackLanguage,
  });
  return desktopPrefs;
}

function persistDesktopPrefs(next) {
  desktopPrefs = saveDesktopPrefs(
    { fs, pathModule: path, userDataPath: getDesktopUserDataPath() },
    normalizeDesktopPrefs({ ...desktopPrefs, ...next }),
  );
  return desktopPrefs;
}

/**
 * Apply the auto-launch OS setting. Best-effort: never throws, reports errors.
 * - Windows/macOS: Electron built-in login-item settings.
 * - Linux: freedesktop `~/.config/autostart/*.desktop` entry.
 */
async function applyAutoLaunch(enabled) {
  try {
    if (process.platform === 'win32' || process.platform === 'darwin') {
      app.setLoginItemSettings({
        openAtLogin: !!enabled,
        openAsHidden: true,
        // Windows: start resident in tray like the Linux --hidden entry.
        ...(process.platform === 'win32' ? { args: ['--hidden'] } : {}),
      });
    } else if (process.platform === 'linux') {
      const autostartPath = getLinuxAutostartPath({ homeDir: os.homedir(), pathModule: path });
      if (enabled) {
        fs.mkdirSync(path.dirname(autostartPath), { recursive: true });
        fs.writeFileSync(autostartPath, buildLinuxDesktopEntry({ execPath: process.execPath }));
      } else if (fs.existsSync(autostartPath)) {
        fs.unlinkSync(autostartPath);
      }
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Resolve the tray icon path for the current platform and theme.
 * macOS prefers the monochrome template image (system recolors it for
 * light/dark menu bars); other platforms pick the black/white monochrome
 * variant from the system theme, falling back to the legacy color icons.
 */
function resolveTrayIcon() {
  // macOS 菜单栏要求单色 template 图（纯黑+alpha），系统自动适配深浅外观；
  // 其他平台没有 template 机制，按系统主题在黑/白两份之间切换。
  const candidates = [];
  if (process.platform === 'darwin') {
    candidates.push(path.join(__dirname, 'assets', 'trayTemplate.png'));
  } else {
    candidates.push(
      path.join(
        __dirname,
        'assets',
        nativeTheme.shouldUseDarkColors ? 'tray-white.png' : 'tray-black.png',
      ),
    );
  }
  candidates.push(
    path.join(__dirname, 'assets', 'tray-32.png'),
    path.join(__dirname, 'assets', 'tray-16.png'),
    path.join(__dirname, '..', 'public', 'icon.png'),
    path.join(__dirname, '..', 'dist', 'icon.png'),
  );
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      continue;
    }
  }
  return null;
}

function restoreMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  restoreWindowFromTray({ win: mainWindow });
  scheduleWindowPaintProbe('restore-main-window');
}

let activeGlobalQuickSearchShortcut = null;
let globalQuickSearchRegistered = false;
let globalQuickSearchErrorCode = null;

function dispatchOpenCommandPalette(source = 'shortcut') {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const payload = { source, triggeredAt: Date.now() };
  if (mainWindow.webContents.isLoadingMainFrame()) {
    mainWindow.webContents.once('did-finish-load', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('desktop:openCommandPalette', payload);
      }
    });
    return;
  }
  mainWindow.webContents.send('desktop:openCommandPalette', payload);
}

function triggerGlobalQuickSearch(source = 'shortcut') {
  restoreMainWindow();
  dispatchOpenCommandPalette(source);
}

function unregisterActiveGlobalQuickSearchShortcut() {
  if (!activeGlobalQuickSearchShortcut) return;
  try {
    globalShortcut.unregister(activeGlobalQuickSearchShortcut);
  } catch {
    /* ignore unregister failures */
  }
  activeGlobalQuickSearchShortcut = null;
  globalQuickSearchRegistered = false;
}

function applyGlobalQuickSearchShortcut(enabled, shortcut) {
  const normalizedShortcut =
    typeof shortcut === 'string' && shortcut.trim()
      ? shortcut.trim()
      : DEFAULT_GLOBAL_QUICK_SEARCH_SHORTCUT;

  if (!enabled) {
    unregisterActiveGlobalQuickSearchShortcut();
    globalQuickSearchErrorCode = null;
    return {
      success: true,
      registered: false,
      enabled: false,
      shortcut: normalizedShortcut,
    };
  }

  if (!isValidGlobalShortcutAccelerator(normalizedShortcut)) {
    globalQuickSearchErrorCode = globalQuickSearchRegistered ? null : 'invalid_accelerator';
    return {
      success: false,
      code: 'invalid_accelerator',
      error: 'Invalid global shortcut accelerator',
    };
  }

  const previousShortcut = activeGlobalQuickSearchShortcut;
  if (previousShortcut === normalizedShortcut && globalQuickSearchRegistered) {
    globalQuickSearchErrorCode = null;
    return {
      success: true,
      registered: true,
      enabled: true,
      shortcut: normalizedShortcut,
    };
  }

  unregisterActiveGlobalQuickSearchShortcut();

  let registered;
  try {
    registered = globalShortcut.register(normalizedShortcut, () => {
      triggerGlobalQuickSearch('shortcut');
    });
  } catch {
    registered = false;
  }

  if (!registered) {
    // Roll back to previous active shortcut if there was one.
    let restoredPrevious = false;
    if (previousShortcut) {
      try {
        const restored = globalShortcut.register(previousShortcut, () => {
          triggerGlobalQuickSearch('shortcut');
        });
        if (restored) {
          activeGlobalQuickSearchShortcut = previousShortcut;
          globalQuickSearchRegistered = true;
          restoredPrevious = true;
        }
      } catch {
        /* ignore rollback failure */
      }
    }
    globalQuickSearchErrorCode = restoredPrevious ? null : 'shortcut_conflict';
    return {
      success: false,
      code: 'shortcut_conflict',
      error: `Shortcut ${normalizedShortcut} is already in use by another application`,
    };
  }

  activeGlobalQuickSearchShortcut = normalizedShortcut;
  globalQuickSearchRegistered = true;
  globalQuickSearchErrorCode = null;
  return {
    success: true,
    registered: true,
    enabled: true,
    shortcut: normalizedShortcut,
  };
}

function getGlobalQuickSearchStatus() {
  return {
    enabled: Boolean(desktopPrefs.globalQuickSearchEnabled),
    shortcut: desktopPrefs.globalQuickSearchShortcut || DEFAULT_GLOBAL_QUICK_SEARCH_SHORTCUT,
    registered: globalQuickSearchRegistered,
    errorCode: globalQuickSearchErrorCode,
  };
}

function setGlobalQuickSearchWithRollback(payload) {
  const input = payload && typeof payload === 'object' ? payload : {};
  const previous = { ...desktopPrefs };
  const nextEnabled =
    typeof input.enabled === 'boolean' ? input.enabled : previous.globalQuickSearchEnabled;
  const nextShortcut =
    typeof input.shortcut === 'string' ? input.shortcut.trim() : previous.globalQuickSearchShortcut;

  const applied = applyGlobalQuickSearchShortcut(nextEnabled, nextShortcut);
  if (!applied.success) {
    return {
      success: false,
      code: applied.code,
      error: applied.error,
      prefs: { ...desktopPrefs },
      status: getGlobalQuickSearchStatus(),
    };
  }

  try {
    persistDesktopPrefs({
      globalQuickSearchEnabled: nextEnabled,
      globalQuickSearchShortcut: nextShortcut || DEFAULT_GLOBAL_QUICK_SEARCH_SHORTCUT,
    });
  } catch (err) {
    // Roll back OS shortcut registration on disk persistence error.
    applyGlobalQuickSearchShortcut(
      previous.globalQuickSearchEnabled,
      previous.globalQuickSearchShortcut,
    );
    desktopPrefs = previous;
    return {
      success: false,
      code: 'persist_failed',
      error: err instanceof Error ? err.message : String(err),
      prefs: { ...desktopPrefs },
      status: getGlobalQuickSearchStatus(),
    };
  }

  refreshTrayMenu();
  return {
    success: true,
    prefs: { ...desktopPrefs },
    status: getGlobalQuickSearchStatus(),
  };
}

let paintProbeTimer = null;

function getMainWindowRendererCpuPercent(contents) {
  try {
    const pid = contents.getOSProcessId();
    const metric = app.getAppMetrics().find((entry) => entry.pid === pid);
    return metric?.cpu?.percentCPUUsage ?? null;
  } catch {
    return null;
  }
}

function scheduleWindowPaintProbe(reason) {
  if (!isPaintProbePlatform()) return;
  if (paintProbeTimer) clearTimeout(paintProbeTimer);
  paintProbeTimer = setTimeout(() => {
    paintProbeTimer = null;
    if (!mainWindow || mainWindow.isDestroyed()) return;
    probeWindowPaint({
      win: mainWindow,
      reason,
      getRendererCpuPercent: getMainWindowRendererCpuPercent,
      record: (entry) => {
        try {
          diagLog.record(entry);
        } catch {
          /* diagnostics must not break recovery */
        }
      },
    });
  }, 200);
}

function refreshTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  const labels = getTrayMenuLabels(desktopPrefs.language);
  const template = [
    {
      label: labels.quickSearch,
      ...(desktopPrefs.globalQuickSearchEnabled && desktopPrefs.globalQuickSearchShortcut
        ? { accelerator: desktopPrefs.globalQuickSearchShortcut }
        : {}),
      click: () => triggerGlobalQuickSearch('tray'),
    },
    {
      label: labels.showMainWindow,
      click: () => restoreMainWindow(),
    },
    { type: 'separator' },
    {
      label: labels.autoLaunch,
      type: 'checkbox',
      checked: desktopPrefs.autoLaunch,
      click: async (item) => {
        await setAutoLaunchWithRollback(!!item.checked);
        refreshTrayMenu();
      },
    },
    {
      label: labels.closeToTray,
      type: 'checkbox',
      checked: desktopPrefs.closeToTray,
      click: (item) => {
        persistDesktopPrefs({ closeToTray: !!item.checked });
        refreshTrayMenu();
      },
    },
    { type: 'separator' },
    {
      label: labels.restartApp,
      click: () => {
        // relaunch 后再正常 quit：让渲染进程的 pagehide flush 跑完再退出，
        // 不能用 app.exit 硬退，避免丢未持久化的分片数据。
        app.relaunch();
        isQuitting = true;
        app.quit();
      },
    },
    {
      label: labels.quit,
      click: () => {
        app.quit();
      },
    },
  ];
  tray.setContextMenu(Menu.buildFromTemplate(template));
  tray.setToolTip('GitHub Stars Manager');
}

/** Set auto-launch with disk persistence; rolls back the pref on OS failure. */
async function setAutoLaunchWithRollback(enabled) {
  const previous = { ...desktopPrefs };
  persistDesktopPrefs({ autoLaunch: !!enabled });
  const applied = await applyAutoLaunch(!!enabled);
  if (!applied.success) {
    try {
      persistDesktopPrefs(previous);
    } catch {
      desktopPrefs = previous;
    }
    return { success: false, prefs: { ...desktopPrefs }, error: applied.error };
  }
  refreshTrayMenu();
  return { success: true, prefs: { ...desktopPrefs } };
}

/** Create the tray with the resolved icon (marked as template on macOS) and menu wiring. */
function createTray() {
  if (tray && !tray.isDestroyed()) {
    refreshTrayMenu();
    return;
  }
  try {
    const iconPath = resolveTrayIcon();
    const icon = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty();
    if (process.platform === 'darwin') icon.setTemplateImage(true);
    tray = new Tray(icon);
    tray.on('click', () => {
      if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
        mainWindow.hide();
      } else {
        restoreMainWindow();
      }
    });
    refreshTrayMenu();
  } catch (err) {
    console.error('Failed to create tray:', err);
    tray = null;
  }
}

function destroyTray() {
  try {
    if (tray && !tray.isDestroyed()) tray.destroy();
  } catch {
    // Best-effort cleanup during shutdown.
  }
  tray = null;
}

// 系统深浅主题切换时同步窗口底色与非 macOS 托盘图标（macOS 用 template 图自动适配）。
nativeTheme.on('updated', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setBackgroundColor(resolveWindowBackgroundColor(nativeTheme.shouldUseDarkColors));
  }
  if (process.platform === 'darwin') return;
  if (!tray || tray.isDestroyed()) return;
  const iconPath = resolveTrayIcon();
  if (iconPath) tray.setImage(nativeImage.createFromPath(iconPath));
});

handleRecoveryIpc('recovery:getContext', () => {
  const labels = getRecoveryLabels(desktopPrefs.language);
  const typeLabelMap = {
    'render-gone': labels.typeRenderGone,
    'load-failed': labels.typeLoadFailed,
    'entry-missing': labels.typeEntryMissing,
  };
  return {
    theme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
    language: normalizeLanguage(desktopPrefs.language),
    labels,
    incidentType: lastRecoveryContext.incidentType,
    incidentTypeLabel: typeLabelMap[lastRecoveryContext.incidentType] || labels.typeRenderGone,
    reason: lastRecoveryContext.reason,
    exitCode: lastRecoveryContext.exitCode,
    timestamp: lastRecoveryContext.timestamp,
  };
});

handleRecoveryIpc('recovery:reloadApp', async () => {
  if (!mainWindow || mainWindow.isDestroyed()) return { success: false };
  crashRecoveryCoordinator.reset();
  try {
    await loadMainAppEntry(mainWindow);
    return { success: true };
  } catch (error) {
    loadRecoveryPage({
      incidentType: 'load-failed',
      reason: error instanceof Error ? error.message : 'reload-failed',
      exitCode: null,
    });
    return { success: false };
  }
});

handleRecoveryIpc('recovery:restartApp', () => {
  app.relaunch();
  quitConfirmedWithActiveDownloads = true;
  isQuitting = true;
  app.quit();
  return { success: true };
});

handleRecoveryIpc('recovery:exportDiagnostics', async () =>
  exportDiagnosticsBundle({ source: 'crash-recovery' }),
);

handleTrustedIpc('desktop:getPrefs', () => ({ ...desktopPrefs }));

handleTrustedIpc('desktop:setAutoLaunch', async (_e, enabled) =>
  setAutoLaunchWithRollback(!!enabled),
);

handleTrustedIpc('desktop:setCloseToTray', (_e, enabled) => {
  const prefs = persistDesktopPrefs({ closeToTray: !!enabled });
  refreshTrayMenu();
  return { success: true, prefs: { ...prefs } };
});

handleTrustedIpc('desktop:setMinimizeToTray', (_e, enabled) => {
  const prefs = persistDesktopPrefs({ minimizeToTray: !!enabled });
  refreshTrayMenu();
  return { success: true, prefs: { ...prefs } };
});

handleTrustedIpc('desktop:setLanguage', (_e, language) => {
  const prefs = persistDesktopPrefs({ language: normalizeLanguage(language) });
  refreshTrayMenu();
  return { success: true, prefs: { ...prefs } };
});

handleTrustedIpc('desktop:setGlobalQuickSearch', (_e, payload) =>
  setGlobalQuickSearchWithRollback(payload),
);

handleTrustedIpc('desktop:getGlobalQuickSearchStatus', () => getGlobalQuickSearchStatus());

handleTrustedIpc('desktop:setClipboardFocusDetect', (_e, enabled) => {
  const prefs = persistDesktopPrefs({ clipboardFocusDetectEnabled: !!enabled });
  return { success: true, prefs: { ...prefs } };
});

handleTrustedIpc('desktop:readLocaleBundle', (_e, language, tier) => {
  if (isDev) {
    return { success: false, error: 'Disabled in development mode' };
  }
  return readLocaleBundle({
    language,
    tier,
    baseDir: __dirname,
    resourcesPath: process.resourcesPath,
    fs,
    pathModule: path,
  });
});

handleTrustedIpc('desktop:show', () => {
  restoreMainWindow();
  return { success: true };
});

handleTrustedIpc('deep-link:consumePending', () => deepLinkCoordinator.consumePending());

handleTrustedIpc('deep-link:notifyResult', (_event, payload) => {
  try {
    const windowVisibleAndFocused = Boolean(
      mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused(),
    );
    if (
      windowVisibleAndFocused ||
      typeof Notification?.isSupported !== 'function' ||
      !Notification.isSupported()
    ) {
      return { success: true };
    }
    const rawTitle = typeof payload?.title === 'string' ? payload.title : '';
    const rawBody = typeof payload?.body === 'string' ? payload.body : '';
    if (!rawTitle.trim() && !rawBody.trim()) {
      return { success: true };
    }
    const title =
      rawTitle
        // eslint-disable-next-line no-control-regex -- intentionally strip ASCII control characters from notification text
        .replace(/[\x00-\x1f\x7f]/g, ' ')
        .trim()
        .slice(0, 120) || 'GitHub Stars Manager';
    const body = rawBody
      // eslint-disable-next-line no-control-regex -- intentionally strip ASCII control characters from notification text
      .replace(/[\x00-\x1f\x7f]/g, ' ')
      .trim()
      .slice(0, 300);
    const notification = new Notification({ title, body });
    notification.on('click', () => {
      restoreMainWindow();
    });
    notification.show();
    return { success: true };
  } catch (error) {
    try {
      diagLog.record({
        level: 'warn',
        module: 'electron.deepLink',
        message: 'Failed to display deep-link notification',
        data: { error: error instanceof Error ? error.message : String(error) },
      });
    } catch {
      /* ignore */
    }
    return { success: true };
  }
});

// ── Release Monitor background scheduler & native desktop notifications ──
let releaseMonitorTimer = null;
let releaseMonitorRunning = false;
let releaseMonitorState = {
  enabled: false,
  intervalMinutes: 30,
  desktopNotificationEnabled: true,
  aggregateSummary: true,
  quietHours: { enabled: false, start: '23:00', end: '08:00', webhookPolicy: 'skip' },
  webhooks: [],
  repos: [],
  repoRules: {},
  repoEtags: {},
  knownReleaseIds: new Set(),
  includePreRelease: true,
  githubToken: '',
};

function isElectronQuietHours(quietHours, now = new Date()) {
  if (!quietHours || !quietHours.enabled) return false;
  const parse = (hhmm) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h < 0 || h > 23 || min < 0 || min > 59) return null;
    return h * 60 + min;
  };
  const start = parse(quietHours.start);
  const end = parse(quietHours.end);
  if (start === null || end === null || start === end) return false;
  const cur = now.getHours() * 60 + now.getMinutes();
  return start < end ? cur >= start && cur < end : cur >= start || cur < end;
}

const RELEASE_MONITOR_TIMEOUT_MS = 15_000;
const RELEASE_MONITOR_MAX_REGEX_LENGTH = 200;
const RELEASE_MONITOR_REPO_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const RELEASE_MONITOR_FORBIDDEN_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'proxy-authorization',
]);
const RELEASE_MONITOR_BLOCKED_HOSTS = new Set([
  '169.254.169.254',
  'fd00:ec2::254',
  '0.0.0.0',
  '::',
]);

function isValidElectronRepoSegment(segment) {
  return (
    typeof segment === 'string' &&
    segment.length > 0 &&
    segment !== '.' &&
    segment !== '..' &&
    RELEASE_MONITOR_REPO_SEGMENT_RE.test(segment)
  );
}

function hasElectronReDoSRisk(pattern) {
  const stack = [{ hasQuantifier: false, hasAlternation: false }];
  let inCharClass = false;
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (inCharClass) {
      if (ch === ']') inCharClass = false;
      continue;
    }
    if (ch === '[') {
      inCharClass = true;
      continue;
    }
    if (ch === '(') {
      stack.push({ hasQuantifier: false, hasAlternation: false });
      continue;
    }
    if (ch === '|') {
      stack[stack.length - 1].hasAlternation = true;
      continue;
    }
    if (ch === ')') {
      if (stack.length > 1) {
        const closed = stack.pop();
        let isQuantified = false;
        let isRepeated = false;
        const next = pattern[i + 1];
        if (next === '+' || next === '*') {
          isQuantified = true;
          isRepeated = true;
        } else if (next === '{') {
          const m = /^\{\d+,(\d*)\}/.exec(pattern.slice(i + 1));
          if (m) {
            isQuantified = true;
            isRepeated = m[1] === '' || Number(m[1]) > 1;
          }
        } else if (next === '?') {
          isQuantified = true;
        }
        if (isRepeated && (closed.hasQuantifier || closed.hasAlternation)) return true;
        if (isQuantified || closed.hasQuantifier) stack[stack.length - 1].hasQuantifier = true;
      }
      continue;
    }
    if (ch === '+' || ch === '*') {
      stack[stack.length - 1].hasQuantifier = true;
      continue;
    }
    if (ch === '{') {
      const m = /^\{\d+,(\d*)\}/.exec(pattern.slice(i));
      if (m) {
        if (m[1] === '' || Number(m[1]) > 1) stack[stack.length - 1].hasQuantifier = true;
        i += m[0].length - 1;
      }
    }
  }
  return false;
}

function isSafeElectronVersionRegex(pattern) {
  const trimmed = String(pattern || '').trim();
  if (!trimmed) return true;
  if (trimmed.length > RELEASE_MONITOR_MAX_REGEX_LENGTH) return false;
  if (hasElectronReDoSRisk(trimmed)) return false;
  try {
    new RegExp(trimmed);
    return true;
  } catch {
    return false;
  }
}

async function readElectronErrorSnippet(res, maxBytes = 1024) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const txt = await res.text().catch(() => '');
    return txt.slice(0, 160);
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { value, done } = await reader.read();
      if (done || !value) break;
      const slice = value.subarray(0, maxBytes - total);
      chunks.push(slice);
      total += slice.byteLength;
    }
  } catch {
    // ignore read errors
  } finally {
    void reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks).toString('utf8').slice(0, 160);
}

function normalizeElectronHostname(hostname) {
  const h = String(hostname || '')
    .replace(/\.$/, '')
    .replace(/^\[(.+)\]$/, '$1')
    .toLowerCase();
  if (h.startsWith('::ffff:') && h.includes('.')) return h.slice(7);
  const mapped = h.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mapped) {
    const octets = [mapped[1], mapped[2]].flatMap((hex) => {
      const v = parseInt(hex, 16);
      return [(v >>> 8) & 0xff, v & 0xff];
    });
    return octets.join('.');
  }
  return h;
}

function validateElectronWebhookUrl(rawUrl) {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed) throw new Error('Webhook URL is empty');
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported webhook protocol: ${parsed.protocol}`);
  }
  if (parsed.username || parsed.password) {
    throw new Error('Webhook URL must not contain embedded credentials');
  }
  const host = normalizeElectronHostname(parsed.hostname);
  if (RELEASE_MONITOR_BLOCKED_HOSTS.has(host) || /^169\.254\./.test(host)) {
    throw new Error(`Blocked webhook address: ${host}`);
  }
  return parsed.toString();
}

function clampElectronIntervalMinutes(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 30;
  return Math.min(1440, Math.max(15, Math.round(num)));
}

const RELEASE_MONITOR_CONCURRENCY = 5;
const RELEASE_MONITOR_WEBHOOK_CONCURRENCY = 4;

function compileElectronReleaseRule(globalIncludePreRelease, rule) {
  const mode = rule?.prerelease_mode || 'inherit';
  const allowPre = mode === 'include' ? true : mode === 'exclude' ? false : globalIncludePreRelease;
  let includeRegex = null;
  if (rule?.version_include_regex && String(rule.version_include_regex).trim()) {
    const pattern = String(rule.version_include_regex).trim();
    if (isSafeElectronVersionRegex(pattern)) {
      try {
        includeRegex = new RegExp(pattern);
      } catch {
        /* ignore invalid regex */
      }
    }
  }
  let excludeRegex = null;
  if (rule?.version_exclude_regex && String(rule.version_exclude_regex).trim()) {
    const pattern = String(rule.version_exclude_regex).trim();
    if (isSafeElectronVersionRegex(pattern)) {
      try {
        excludeRegex = new RegExp(pattern);
      } catch {
        /* ignore invalid regex */
      }
    }
  }
  return { allowPre, includeRegex, excludeRegex };
}

function matchesCompiledElectronReleaseRule(release, compiled) {
  if (release.prerelease && !compiled.allowPre) return false;
  const target = release.tag_name || release.name || '';
  if (compiled.includeRegex && !compiled.includeRegex.test(target)) return false;
  if (compiled.excludeRegex && compiled.excludeRegex.test(target)) return false;
  return true;
}

function isElectronGitHubRateLimited(res) {
  return (
    res.status === 429 ||
    (res.status === 403 &&
      (res.headers.get('x-ratelimit-remaining') === '0' || Boolean(res.headers.get('retry-after'))))
  );
}

function renderElectronWebhookPlaceholders(template, payload) {
  return String(template || '').replace(
    /\{\{\s*(repo|tag|name|url|published_at|summary)\s*\}\}/g,
    (_match, key) => String(payload[key] ?? ''),
  );
}

/** Local-first desktop webhook sender with scheme, credential, metadata IP, header, and timeout guards. */
async function sendElectronWebhook(channel, payload) {
  let url;
  try {
    url = validateElectronWebhookUrl(channel?.url);
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Invalid webhook URL' };
  }
  const sanitizeVal = (val) =>
    String(val ?? '')
      .replace(/[\r\n]+/g, ' ')
      .trim();
  const headers = {};
  if (channel.headers && typeof channel.headers === 'object') {
    for (const [k, v] of Object.entries(channel.headers)) {
      const key = String(k || '')
        .replace(/[\r\n]+/g, '')
        .trim();
      if (!key || RELEASE_MONITOR_FORBIDDEN_HEADERS.has(key.toLowerCase())) continue;
      if (typeof v !== 'string') continue;
      headers[key] = sanitizeVal(renderElectronWebhookPlaceholders(v, payload));
    }
  }
  const title = `${payload.repo} ${payload.tag}`;
  let method = channel.method === 'PUT' ? 'PUT' : 'POST';
  let body;
  if (channel.bodyTemplate && String(channel.bodyTemplate).trim()) {
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    body = renderElectronWebhookPlaceholders(channel.bodyTemplate, payload);
  } else if (channel.template === 'bark') {
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    body = JSON.stringify({
      title,
      body: payload.summary || payload.name,
      url: payload.url,
      group: 'GitHubStarsManager',
      ...(channel.token ? { device_key: channel.token } : {}),
    });
  } else if (channel.template === 'ntfy') {
    headers.Title = headers.Title || sanitizeVal(title);
    headers.Click = headers.Click || sanitizeVal(payload.url);
    if (channel.token && !headers.Authorization) {
      headers.Authorization = `Bearer ${sanitizeVal(channel.token)}`;
    }
    body = payload.summary || payload.name;
  } else if (channel.template === 'telegram') {
    method = 'POST';
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    body = JSON.stringify({
      chat_id: channel.chatId || '',
      text: `${title}\n${payload.name}\n${payload.url}`,
    });
  } else if (channel.template === 'wecom') {
    method = 'POST';
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    body = JSON.stringify({
      msgtype: 'markdown',
      markdown: {
        content: `### [${title}](${payload.url})\n> ${payload.name}\n\n${payload.summary || ''}`,
      },
    });
  } else if (channel.template === 'dingtalk') {
    method = 'POST';
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    body = JSON.stringify({
      msgtype: 'markdown',
      markdown: {
        title,
        text: `### [${title}](${payload.url})\n\n${payload.name}\n\n${payload.summary || ''}`,
      },
    });
  } else {
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    body = JSON.stringify({ event: 'release.published', ...payload });
  }
  try {
    const res = await undiciFetchTapped(url, {
      method,
      headers,
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(RELEASE_MONITOR_TIMEOUT_MS),
    });
    if (res.ok) {
      return {
        ok: true,
        statusCode: res.status,
        message: `${res.status} ${res.statusText}`.trim(),
      };
    }
    const text = await readElectronErrorSnippet(res);
    return {
      ok: false,
      statusCode: res.status,
      message: text ? `HTTP ${res.status}: ${text}` : `HTTP ${res.status}`,
    };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

let releaseMonitorStopped = false;

function stopReleaseMonitorScheduler() {
  releaseMonitorStopped = true;
  if (releaseMonitorTimer) {
    clearInterval(releaseMonitorTimer);
    releaseMonitorTimer = null;
  }
}

async function runReleaseMonitorPoll() {
  if (releaseMonitorRunning || !releaseMonitorState.githubToken) {
    return { ok: true, newReleases: [], healthUpdates: {} };
  }
  releaseMonitorRunning = true;
  releaseMonitorStopped = false;
  const newReleases = [];
  const healthUpdates = {};
  const checkedAt = new Date().toISOString();

  try {
    const repos = releaseMonitorState.repos || [];
    let rateLimited = false;

    const checkOneRepo = async (repo) => {
      if (releaseMonitorStopped || rateLimited) return;
      const parts = String(repo.full_name || '').split('/');
      if (parts.length !== 2) return;
      const [owner, name] = parts;
      if (!isValidElectronRepoSegment(owner) || !isValidElectronRepoSegment(name)) return;
      const repoKey = repo.full_name.toLowerCase();
      const prevEtag = releaseMonitorState.repoEtags[repoKey];
      const headers = {
        Authorization: `Bearer ${releaseMonitorState.githubToken}`,
        Accept: 'application/vnd.github.v3+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'GitHubStarsManager-Desktop',
      };
      if (prevEtag) headers['If-None-Match'] = prevEtag;

      try {
        const res = await undiciFetchTapped(
          `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/releases?page=1&per_page=10`,
          { headers, signal: AbortSignal.timeout(RELEASE_MONITOR_TIMEOUT_MS) },
        );
        const nextEtag = res.headers.get('etag') || prevEtag;
        if (res.status === 304) {
          releaseMonitorState.repoEtags[repoKey] = nextEtag;
          healthUpdates[repoKey] = {
            monitor_status: 'ok',
            last_etag: nextEtag,
            last_checked_at: checkedAt,
          };
          return;
        }
        if (!res.ok) {
          if (isElectronGitHubRateLimited(res)) {
            rateLimited = true;
          }
          healthUpdates[repoKey] = {
            monitor_status: 'error',
            last_etag: prevEtag,
            last_checked_at: checkedAt,
            last_error_message: `HTTP ${res.status} ${res.statusText}`,
          };
          return;
        }
        const rawList = await res.json();
        const valid = (Array.isArray(rawList) ? rawList : []).filter(
          (item) => item.draft !== true && typeof item.published_at === 'string',
        );
        const compiledRule = compileElectronReleaseRule(
          releaseMonitorState.includePreRelease,
          releaseMonitorState.repoRules[repoKey],
        );
        const matched = valid.filter((item) =>
          matchesCompiledElectronReleaseRule(item, compiledRule),
        );
        if (nextEtag) releaseMonitorState.repoEtags[repoKey] = nextEtag;
        healthUpdates[repoKey] = {
          monitor_status: valid.length > 0 ? 'ok' : 'no_releases',
          last_etag: nextEtag,
          last_checked_at: checkedAt,
        };
        for (const item of matched) {
          if (!releaseMonitorState.knownReleaseIds.has(item.id)) {
            releaseMonitorState.knownReleaseIds.add(item.id);
            newReleases.push({
              id: item.id,
              tag_name: item.tag_name,
              name: item.name || item.tag_name,
              body: item.body || '',
              published_at: item.published_at,
              html_url: item.html_url,
              assets: item.assets || [],
              zipball_url: item.zipball_url,
              tarball_url: item.tarball_url,
              prerelease: Boolean(item.prerelease),
              repository: { id: repo.id || 0, full_name: repo.full_name, name },
            });
          }
        }
      } catch (err) {
        healthUpdates[repoKey] = {
          monitor_status: 'error',
          last_etag: prevEtag,
          last_checked_at: checkedAt,
          last_error_message: err instanceof Error ? err.message : String(err),
        };
      }
    };

    let repoCursor = 0;
    const pollWorkers = Array.from(
      { length: Math.min(RELEASE_MONITOR_CONCURRENCY, repos.length) },
      async () => {
        while (repoCursor < repos.length && !releaseMonitorStopped && !rateLimited) {
          const repo = repos[repoCursor];
          repoCursor += 1;
          await checkOneRepo(repo);
        }
      },
    );
    await Promise.all(pollWorkers);

    const inQuietHours = isElectronQuietHours(releaseMonitorState.quietHours);
    if (
      newReleases.length > 0 &&
      !inQuietHours &&
      releaseMonitorState.desktopNotificationEnabled &&
      typeof Notification?.isSupported === 'function' &&
      Notification.isSupported()
    ) {
      try {
        const first = newReleases[0];
        const title =
          newReleases.length === 1
            ? `${first.repository.full_name} ${first.tag_name}`
            : `${newReleases.length} 个新 Release 更新`;
        const body =
          newReleases.length === 1
            ? (first.name || first.tag_name).slice(0, 200)
            : newReleases
                .slice(0, 4)
                .map((r) => `${r.repository.full_name} ${r.tag_name}`)
                .join(' · ')
                .slice(0, 240);
        const notif = new Notification({ title, body });
        notif.on('click', () => {
          restoreMainWindow();
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('releaseMonitor:onNewReleases', {
              releases: newReleases,
              healthUpdates,
              focusReleases: true,
            });
          }
        });
        notif.show();
      } catch {
        /* ignore notification errors */
      }
    }

    if (newReleases.length > 0 && !inQuietHours) {
      const enabledWebhooks = (releaseMonitorState.webhooks || []).filter(
        (ch) => ch && ch.enabled && typeof ch.url === 'string' && ch.url.trim(),
      );
      if (enabledWebhooks.length > 0) {
        const payloads =
          releaseMonitorState.aggregateSummary && newReleases.length > 1
            ? [
                {
                  repo: `${newReleases[0].repository.full_name} (+${newReleases.length - 1})`,
                  tag: `${newReleases.length} releases`,
                  name: `${newReleases.length} new GitHub releases`,
                  url: newReleases[0].html_url,
                  published_at: newReleases[0].published_at,
                  summary: newReleases
                    .slice(0, 10)
                    .map((r) => `- ${r.repository.full_name} ${r.tag_name}`)
                    .join('\n'),
                },
              ]
            : newReleases.map((r) => ({
                repo: r.repository.full_name,
                tag: r.tag_name,
                name: r.name || r.tag_name,
                url: r.html_url,
                published_at: r.published_at,
                summary: String(r.body || '').slice(0, 260),
              }));
        let channelCursor = 0;
        const webhookWorkers = Array.from(
          { length: Math.min(RELEASE_MONITOR_WEBHOOK_CONCURRENCY, enabledWebhooks.length) },
          async () => {
            while (channelCursor < enabledWebhooks.length && !releaseMonitorStopped) {
              const channel = enabledWebhooks[channelCursor];
              channelCursor += 1;
              for (const payload of payloads) {
                if (releaseMonitorStopped) break;
                await sendElectronWebhook(channel, payload);
              }
            }
          },
        );
        await Promise.all(webhookWorkers);
      }
    }

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('releaseMonitor:onNewReleases', {
        releases: newReleases,
        healthUpdates,
        focusReleases: false,
      });
    }
  } finally {
    releaseMonitorRunning = false;
  }
  return { ok: true, newReleases, healthUpdates };
}

function restartReleaseMonitorScheduler() {
  stopReleaseMonitorScheduler();
  releaseMonitorStopped = false;
  if (!releaseMonitorState.enabled || !releaseMonitorState.githubToken) return;
  const intervalMs = clampElectronIntervalMinutes(releaseMonitorState.intervalMinutes) * 60 * 1000;
  releaseMonitorTimer = setInterval(() => {
    void runReleaseMonitorPoll();
  }, intervalMs);
  releaseMonitorTimer.unref?.();
}

handleTrustedIpc('releaseMonitor:updateConfig', (_event, payload) => {
  if (!payload || typeof payload !== 'object') return { ok: false };
  releaseMonitorState = {
    ...releaseMonitorState,
    enabled: Boolean(payload.enabled),
    intervalMinutes: clampElectronIntervalMinutes(payload.intervalMinutes),
    desktopNotificationEnabled:
      typeof payload.desktopNotificationEnabled === 'boolean'
        ? payload.desktopNotificationEnabled
        : true,
    aggregateSummary:
      typeof payload.aggregateSummary === 'boolean' ? payload.aggregateSummary : true,
    quietHours: payload.quietHours || releaseMonitorState.quietHours,
    webhooks: Array.isArray(payload.webhooks) ? payload.webhooks : [],
    repos: Array.isArray(payload.repos) ? payload.repos : releaseMonitorState.repos,
    repoRules:
      payload.repoRules && typeof payload.repoRules === 'object'
        ? payload.repoRules
        : releaseMonitorState.repoRules,
    repoEtags:
      payload.repoEtags && typeof payload.repoEtags === 'object'
        ? { ...releaseMonitorState.repoEtags, ...payload.repoEtags }
        : releaseMonitorState.repoEtags,
    knownReleaseIds: Array.isArray(payload.knownReleaseIds)
      ? new Set(payload.knownReleaseIds)
      : releaseMonitorState.knownReleaseIds,
    includePreRelease:
      typeof payload.includePreRelease === 'boolean'
        ? payload.includePreRelease
        : releaseMonitorState.includePreRelease,
    githubToken:
      typeof payload.githubToken === 'string'
        ? payload.githubToken
        : releaseMonitorState.githubToken,
  };
  restartReleaseMonitorScheduler();
  return { ok: true };
});

handleTrustedIpc('releaseMonitor:runNow', async () => runReleaseMonitorPoll());

handleTrustedIpc('releaseMonitor:testWebhook', async (_event, channel) =>
  sendElectronWebhook(channel, {
    repo: 'owner/example-repo',
    tag: 'v1.0.0-test',
    name: 'GitHub Stars Manager Webhook Test',
    url: 'https://github.com/owner/example-repo/releases/tag/v1.0.0-test',
    published_at: new Date().toISOString(),
    summary: 'This is a test notification from GitHub Stars Manager.',
  }),
);

handleTrustedIpc('releaseMonitor:resendWebhook', async (_event, request) => {
  if (!request || typeof request !== 'object') {
    return { ok: false, message: 'Invalid webhook resend payload' };
  }
  const channel = request.channel;
  const payload = request.payload;
  if (!channel || typeof channel !== 'object' || !payload || typeof payload !== 'object') {
    return { ok: false, message: 'Invalid webhook resend payload' };
  }
  return sendElectronWebhook(channel, {
    repo: String(payload.repo ?? ''),
    tag: String(payload.tag ?? ''),
    name: String(payload.name ?? ''),
    url: String(payload.url ?? ''),
    published_at: String(payload.published_at ?? ''),
    summary: String(payload.summary ?? ''),
  });
});

// ── Watch Inbox native desktop notifications ──
handleTrustedIpc('watchInbox:notify', (_event, payload) => {
  if (!payload || typeof payload !== 'object') {
    return { shown: false, reason: 'invalid-payload' };
  }
  const title = typeof payload.title === 'string' ? payload.title.trim().slice(0, 180) : '';
  const body = typeof payload.body === 'string' ? payload.body.trim().slice(0, 240) : '';
  const threadId = typeof payload.threadId === 'string' ? payload.threadId.trim() : '';
  if (!title) {
    return { shown: false, reason: 'missing-title' };
  }
  if (isElectronQuietHours(releaseMonitorState.quietHours)) {
    return { shown: false, reason: 'quiet-hours' };
  }
  if (typeof Notification?.isSupported !== 'function' || !Notification.isSupported()) {
    return { shown: false, reason: 'unsupported' };
  }
  try {
    const notif = new Notification({ title, body });
    notif.on('click', () => {
      restoreMainWindow();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('watchInbox:openThread', {
          threadId: threadId || null,
        });
      }
    });
    notif.show();
    return { shown: true };
  } catch (err) {
    return {
      shown: false,
      reason: 'error',
      error: err instanceof Error ? err.message : String(err),
    };
  }
});

// ── Electron Main-Process Fork Scheduled Monitor (read-only Compare) ──
const FORK_MONITOR_CONCURRENCY = 3;
const FORK_MONITOR_TIMEOUT_MS = 15_000;
let forkMonitorTimer = null;
let forkMonitorRunning = false;
let forkMonitorStopped = false;
let forkMonitorNextRunAt = null;
let forkMonitorState = {
  accountKey: '',
  enabled: false,
  intervalMinutes: 60,
  desktopNotificationEnabled: true,
  aggregateSummary: true,
  quietHours: { enabled: false, start: '23:00', end: '08:00' },
  forks: [],
  previousStatuses: {},
  githubToken: '',
  language: '',
  lastSummary: null,
};

function getForkMonitorStatus() {
  return {
    running: forkMonitorRunning,
    enabled: forkMonitorState.enabled && Boolean(forkMonitorState.githubToken),
    accountKey: forkMonitorState.accountKey || null,
    intervalMinutes: forkMonitorState.intervalMinutes,
    nextRunAt: forkMonitorNextRunAt,
    lastSummary: forkMonitorState.lastSummary,
  };
}

function stopForkMonitorScheduler() {
  forkMonitorStopped = true;
  forkMonitorNextRunAt = null;
  if (forkMonitorTimer) {
    clearInterval(forkMonitorTimer);
    forkMonitorTimer = null;
  }
}

function clearForkMonitorAuth() {
  stopForkMonitorScheduler();
  forkMonitorState = {
    ...forkMonitorState,
    accountKey: '',
    enabled: false,
    forks: [],
    previousStatuses: {},
    githubToken: '',
    lastSummary: null,
  };
  return { success: true };
}

function classifyElectronForkCompare(apiStatus, behindBy, aheadBy) {
  if (behindBy > 0 && aheadBy > 0) return 'diverged';
  if (apiStatus === 'diverged') return 'diverged';
  if (behindBy > 0) return 'behind';
  if (aheadBy > 0) return 'ahead';
  if (apiStatus === 'behind') return 'behind';
  if (apiStatus === 'ahead') return 'ahead';
  return 'identical';
}

function isElectronRateLimitResponse(res, bodyText = '') {
  if (res.status === 429) return true;
  if (res.status !== 403) return false;
  if (res.headers.get('x-ratelimit-remaining') === '0') return true;
  if (res.headers.get('retry-after')) return true;
  return /rate[\s_-]*limit|abuse detection|too many requests/i.test(bodyText);
}

const MAX_ELECTRON_TRACKED_BRANCHES = 5;

function sanitizeElectronTrackedBranches(rawBranches, defaultBranch) {
  if (!Array.isArray(rawBranches)) return [];
  const seen = new Set([defaultBranch]);
  const result = [];
  for (const item of rawBranches) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
    if (result.length >= MAX_ELECTRON_TRACKED_BRANCHES) break;
  }
  return result;
}

async function runForkMonitorPoll() {
  if (forkMonitorRunning) {
    return {
      success: true,
      skipped: true,
      summary: forkMonitorState.lastSummary,
      snapshots: {},
      branchSnapshots: {},
      nextRunAt: forkMonitorNextRunAt,
    };
  }
  if (!forkMonitorState.githubToken) {
    return {
      success: false,
      skipped: true,
      error: 'GitHub token is not configured',
      summary: forkMonitorState.lastSummary,
      snapshots: {},
      branchSnapshots: {},
      nextRunAt: forkMonitorNextRunAt,
    };
  }
  const targets = Array.isArray(forkMonitorState.forks) ? forkMonitorState.forks : [];
  const checkedAt = new Date().toISOString();
  if (targets.length === 0) {
    const emptySummary = {
      checkedAt,
      checkedCount: 0,
      behindCount: 0,
      divergedCount: 0,
      failedCount: 0,
      newlyDetectedRepos: [],
    };
    forkMonitorState.lastSummary = emptySummary;
    return {
      success: true,
      summary: emptySummary,
      snapshots: {},
      branchSnapshots: {},
      nextRunAt: forkMonitorNextRunAt,
    };
  }

  forkMonitorRunning = true;
  forkMonitorStopped = false;
  const runAccountKey = forkMonitorState.accountKey;
  const token = forkMonitorState.githubToken;
  const snapshots = {};
  const branchSnapshots = {};
  const newlyDetectedRepos = [];
  let checkedCount = 0;
  let behindCount = 0;
  let divergedCount = 0;
  let failedCount = 0;
  let rateLimited = false;

  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github.v3+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'GitHubStarsManager-Desktop',
  };

  try {
    let cursor = 0;
    const checkOne = async (target) => {
      if (forkMonitorStopped || rateLimited) return;
      const parts = String(target.full_name || '').split('/');
      if (parts.length !== 2) return;
      const [owner, repo] = parts;
      if (!isValidElectronRepoSegment(owner) || !isValidElectronRepoSegment(repo)) return;
      const branch =
        typeof target.default_branch === 'string' && target.default_branch.trim()
          ? target.default_branch.trim()
          : 'main';
      const nowIso = new Date().toISOString();
      const dispatcher = getFetchDispatcher();

      try {
        const rawParentFullName =
          target.parent?.full_name || target.source?.full_name || target.parent_full_name;
        let parentOwner =
          typeof rawParentFullName === 'string' && rawParentFullName.includes('/')
            ? rawParentFullName.split('/')[0]
            : undefined;
        const parentRepo =
          typeof rawParentFullName === 'string' && rawParentFullName.includes('/')
            ? rawParentFullName.split('/')[1]
            : undefined;
        const configuredParentBranch =
          typeof target.parent_default_branch === 'string' && target.parent_default_branch.trim()
            ? target.parent_default_branch.trim()
            : undefined;
        let parentBranch = configuredParentBranch || branch;
        if (!parentOwner) {
          const repoRes = await undiciFetchTapped(
            `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
            {
              headers,
              ...(dispatcher ? { dispatcher } : {}),
              signal: AbortSignal.timeout(FORK_MONITOR_TIMEOUT_MS),
            },
          );
          if (isElectronRateLimitResponse(repoRes)) {
            rateLimited = true;
            failedCount += 1;
            return;
          }
          if (!repoRes.ok) {
            failedCount += 1;
            snapshots[target.id] = {
              status: 'check_failed',
              behindBy: 0,
              aheadBy: 0,
              checkedAt: nowIso,
              checkedBranch: branch,
              errorReason: `HTTP ${repoRes.status}`,
            };
            return;
          }
          const repoData = await repoRes.json();
          const parentFullName = repoData?.parent?.full_name || repoData?.source?.full_name;
          if (!parentFullName) {
            checkedCount += 1;
            snapshots[target.id] = {
              status: 'detached',
              behindBy: 0,
              aheadBy: 0,
              checkedAt: nowIso,
              checkedBranch: branch,
            };
            return;
          }
          parentOwner = parentFullName.split('/')[0];
          parentBranch =
            repoData?.parent?.default_branch || repoData?.source?.default_branch || branch;
        } else if (!configuredParentBranch && parentRepo) {
          // Legacy configs predate parent_default_branch; resolve it once per poll.
          const parentRes = await undiciFetchTapped(
            `https://api.github.com/repos/${encodeURIComponent(parentOwner)}/${encodeURIComponent(parentRepo)}`,
            {
              headers,
              ...(dispatcher ? { dispatcher } : {}),
              signal: AbortSignal.timeout(FORK_MONITOR_TIMEOUT_MS),
            },
          );
          if (isElectronRateLimitResponse(parentRes)) {
            rateLimited = true;
            failedCount += 1;
            return;
          }
          if (parentRes.ok) {
            const parentData = await parentRes.json();
            if (
              typeof parentData?.default_branch === 'string' &&
              parentData.default_branch.trim()
            ) {
              parentBranch = parentData.default_branch.trim();
            }
          }
        }

        const trackedBranches = sanitizeElectronTrackedBranches(target.tracked_branches, branch);
        const branchesToCompare = [
          { branchName: branch, compareParentBranch: parentBranch, isDefault: true },
          ...trackedBranches.map((trackedBranch) => ({
            branchName: trackedBranch,
            compareParentBranch: trackedBranch,
            isDefault: false,
          })),
        ];

        for (const item of branchesToCompare) {
          if (forkMonitorStopped || rateLimited) return;
          const encodedParentBranch = item.compareParentBranch
            .split('/')
            .map((segment) => encodeURIComponent(segment))
            .join('/');
          const encodedBranch = item.branchName
            .split('/')
            .map((segment) => encodeURIComponent(segment))
            .join('/');
          const compareUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/compare/${encodeURIComponent(parentOwner)}:${encodedParentBranch}...${encodeURIComponent(owner)}:${encodedBranch}`;
          const cmpRes = await undiciFetchTapped(compareUrl, {
            headers,
            ...(dispatcher ? { dispatcher } : {}),
            signal: AbortSignal.timeout(FORK_MONITOR_TIMEOUT_MS),
          });
          if (isElectronRateLimitResponse(cmpRes)) {
            rateLimited = true;
            failedCount += 1;
            return;
          }
          if (!cmpRes.ok) {
            const isMissingUpstream = !item.isDefault && cmpRes.status === 404;
            if (isMissingUpstream) {
              checkedCount += 1;
            } else {
              failedCount += 1;
            }
            const failedSnap = isMissingUpstream
              ? {
                  status: 'upstream_missing',
                  behindBy: 0,
                  aheadBy: 0,
                  checkedAt: nowIso,
                  checkedBranch: item.branchName,
                }
              : {
                  status: 'check_failed',
                  behindBy: 0,
                  aheadBy: 0,
                  checkedAt: nowIso,
                  checkedBranch: item.branchName,
                  errorReason: `HTTP ${cmpRes.status}`,
                };
            if (item.isDefault) {
              snapshots[target.id] = failedSnap;
            } else {
              if (!branchSnapshots[target.id]) branchSnapshots[target.id] = {};
              branchSnapshots[target.id][item.branchName] = failedSnap;
            }
            continue;
          }
          const cmpData = await cmpRes.json();
          const behindBy = Number(cmpData?.behind_by) || 0;
          const aheadBy = Number(cmpData?.ahead_by) || 0;
          const status = classifyElectronForkCompare(cmpData?.status, behindBy, aheadBy);
          checkedCount += 1;
          if (status === 'behind') behindCount += 1;
          else if (status === 'diverged') divergedCount += 1;

          const snap = {
            status,
            behindBy,
            aheadBy,
            compareUrl: typeof cmpData?.html_url === 'string' ? cmpData.html_url : undefined,
            checkedAt: nowIso,
            checkedBranch: item.branchName,
          };
          if (item.isDefault) {
            snapshots[target.id] = snap;
            const prev = forkMonitorState.previousStatuses[target.id];
            const isNewlyBehindOrDiverged =
              (status === 'behind' || status === 'diverged') &&
              (!prev ||
                (prev.status !== 'behind' && prev.status !== 'diverged') ||
                behindBy > (prev.behindBy || 0));
            if (isNewlyBehindOrDiverged) {
              newlyDetectedRepos.push(target.full_name);
            }
            forkMonitorState.previousStatuses[target.id] = { status, behindBy };
          } else {
            if (!branchSnapshots[target.id]) branchSnapshots[target.id] = {};
            branchSnapshots[target.id][item.branchName] = snap;
          }
        }
      } catch (err) {
        failedCount += 1;
        snapshots[target.id] = {
          status: 'check_failed',
          behindBy: 0,
          aheadBy: 0,
          checkedAt: nowIso,
          checkedBranch: branch,
          errorReason: err instanceof Error ? err.message : String(err),
        };
      }
    };

    const workers = Array.from(
      { length: Math.min(FORK_MONITOR_CONCURRENCY, targets.length) },
      async () => {
        while (cursor < targets.length && !forkMonitorStopped && !rateLimited) {
          const idx = cursor;
          cursor += 1;
          await checkOne(targets[idx]);
        }
      },
    );
    await Promise.all(workers);

    const summary = {
      checkedAt: new Date().toISOString(),
      checkedCount,
      behindCount,
      divergedCount,
      failedCount,
      newlyDetectedRepos,
      ...(rateLimited ? { rateLimited: true } : {}),
    };
    forkMonitorState.lastSummary = summary;

    const inQuietHours = isElectronQuietHours(forkMonitorState.quietHours);
    if (
      newlyDetectedRepos.length > 0 &&
      !inQuietHours &&
      forkMonitorState.desktopNotificationEnabled &&
      typeof Notification?.isSupported === 'function' &&
      Notification.isSupported()
    ) {
      try {
        const isZh = normalizeLanguage(
          forkMonitorState.language || desktopPrefs.language,
        ).startsWith('zh');
        const title = isZh ? 'Fork 上游状态更新' : 'Fork upstream updates';
        const bodies = forkMonitorState.aggregateSummary
          ? [
              isZh
                ? `发现 ${newlyDetectedRepos.length} 个仓库有上游更新或分叉：${newlyDetectedRepos.slice(0, 3).join(', ')}`
                : `${newlyDetectedRepos.length} fork(s) have upstream updates: ${newlyDetectedRepos.slice(0, 3).join(', ')}`,
            ]
          : newlyDetectedRepos
              .slice(0, 4)
              .map((repoName) =>
                isZh
                  ? `仓库 ${repoName} 检测到新的上游更新或分叉`
                  : `Upstream update detected for ${repoName}`,
              );
        for (const body of bodies) {
          const notif = new Notification({ title, body });
          notif.on('click', () => {
            restoreMainWindow();
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('fork-monitor:focus-forks');
            }
          });
          notif.show();
        }
      } catch {
        /* ignore notification errors */
      }
    }

    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('forkMonitor:onResult', {
        accountKey: runAccountKey,
        summary,
        snapshots,
        branchSnapshots,
      });
    }

    return {
      success: true,
      summary,
      snapshots,
      branchSnapshots,
      nextRunAt: forkMonitorNextRunAt,
    };
  } finally {
    forkMonitorRunning = false;
  }
}

function restartForkMonitorScheduler() {
  stopForkMonitorScheduler();
  forkMonitorStopped = false;
  if (!forkMonitorState.enabled || !forkMonitorState.githubToken) return;
  const intervalMs =
    Math.max(30, Math.min(1440, Number(forkMonitorState.intervalMinutes) || 60)) * 60 * 1000;
  forkMonitorNextRunAt = new Date(Date.now() + intervalMs).toISOString();
  forkMonitorTimer = setInterval(() => {
    forkMonitorNextRunAt = new Date(Date.now() + intervalMs).toISOString();
    void runForkMonitorPoll();
  }, intervalMs);
  forkMonitorTimer.unref?.();
}

function handleForkMonitorSyncConfig(_event, payload) {
  if (!payload || typeof payload !== 'object') {
    return { success: false, error: 'Invalid fork monitor config payload' };
  }
  const nextAccountKey =
    typeof payload.accountKey === 'string' ? payload.accountKey : forkMonitorState.accountKey;
  const accountChanged = nextAccountKey !== forkMonitorState.accountKey;
  const incomingPrevMap = payload.previousSyncMap ?? payload.previousStatuses;
  const hasIncomingToken =
    Object.prototype.hasOwnProperty.call(payload, 'authToken') ||
    Object.prototype.hasOwnProperty.call(payload, 'githubToken');
  const incomingToken = payload.authToken ?? payload.githubToken;

  let nextToken = forkMonitorState.githubToken;
  if (typeof incomingToken === 'string') {
    nextToken = incomingToken;
  } else if (hasIncomingToken && incomingToken === null) {
    nextToken = '';
  } else if (accountChanged) {
    nextToken = '';
  }

  forkMonitorState = {
    ...forkMonitorState,
    accountKey: nextAccountKey,
    enabled: Boolean(payload.enabled),
    intervalMinutes: Math.max(30, Math.min(1440, Number(payload.intervalMinutes) || 60)),
    desktopNotificationEnabled:
      typeof payload.desktopNotificationEnabled === 'boolean'
        ? payload.desktopNotificationEnabled
        : true,
    aggregateSummary:
      typeof payload.aggregateSummary === 'boolean' ? payload.aggregateSummary : true,
    quietHours:
      payload.quietHours && typeof payload.quietHours === 'object'
        ? payload.quietHours
        : forkMonitorState.quietHours,
    forks: Array.isArray(payload.forks) ? payload.forks : forkMonitorState.forks,
    previousStatuses: accountChanged
      ? incomingPrevMap && typeof incomingPrevMap === 'object'
        ? { ...incomingPrevMap }
        : {}
      : incomingPrevMap && typeof incomingPrevMap === 'object'
        ? { ...forkMonitorState.previousStatuses, ...incomingPrevMap }
        : forkMonitorState.previousStatuses,
    githubToken: nextToken,
    language:
      typeof payload.language === 'string' && payload.language.trim()
        ? payload.language.trim()
        : forkMonitorState.language,
    lastSummary: accountChanged ? null : forkMonitorState.lastSummary,
  };
  restartForkMonitorScheduler();
  return {
    success: true,
    status: getForkMonitorStatus(),
  };
}

handleTrustedIpc('forkMonitor:syncConfig', handleForkMonitorSyncConfig);
handleTrustedIpc('forkMonitor:getStatus', () => getForkMonitorStatus());
handleTrustedIpc('forkMonitor:runNow', async () => runForkMonitorPoll());
handleTrustedIpc('forkMonitor:clearAuth', () => clearForkMonitorAuth());

// ── MCP local server (read-only tools for agents) ──
let mcpConfig = {
  enabled: false,
  host: '127.0.0.1',
  port: 3927,
  token: '',
  redactSensitive: true,
};
let mcpSnapshot = null;
const mcpServer = createMcpLocalServer(() => ({
  config: mcpConfig,
  snapshot: mcpSnapshot,
}));

/** Desktop MCP must only bind loopback. */
function normalizeMcpHost() {
  return '127.0.0.1';
}

handleTrustedIpc('mcp:setConfig', async (_e, config) => {
  const previousHost = mcpConfig.host;
  const previousPort = mcpConfig.port;
  mcpConfig = {
    enabled: !!config?.enabled,
    host: normalizeMcpHost(config?.host),
    port:
      typeof config?.port === 'number' && config.port >= 1 && config.port <= 65535
        ? config.port
        : 3927,
    token: typeof config?.token === 'string' ? config.token : '',
    redactSensitive: config?.redactSensitive !== false,
  };
  const addressChanged = mcpConfig.host !== previousHost || mcpConfig.port !== previousPort;
  if (!mcpConfig.enabled || addressChanged) {
    await mcpServer.stop();
  }
  return { success: true };
});

handleTrustedIpc('mcp:pushSnapshot', async (_e, snapshot) => {
  mcpSnapshot = snapshot || null;
  return { success: true };
});

handleTrustedIpc('mcp:patchSnapshot', async (_e, patch) => {
  const result = applyMcpSnapshotPatch(mcpSnapshot, patch);
  if (!result.ok) {
    return { success: false, needsFullSync: true };
  }
  mcpSnapshot = result.snapshot;
  return { success: true };
});

handleTrustedIpc('mcp:start', async () => {
  try {
    return await mcpServer.start();
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
});

handleTrustedIpc('mcp:stop', async () => mcpServer.stop());

handleTrustedIpc('mcp:detectClients', async () => {
  try {
    const bridgePath = ensureBridgeScriptSynced(app.getPath('userData'));
    const bridgeRuntime = resolveMcpBridgeRuntime();
    const clients = detectMcpClients({ mcpConfig, bridgePath, options: { bridgeRuntime } });
    return {
      ok: true,
      clients,
      bridgePath,
      bridgeRuntime: {
        available: bridgeRuntime.available,
        command: bridgeRuntime.command,
        source: bridgeRuntime.source,
        error: bridgeRuntime.error || null,
      },
    };
  } catch (err) {
    return { ok: false, clients: [], error: err instanceof Error ? err.message : String(err) };
  }
});

handleTrustedIpc('mcp:previewClientConfig', async (_e, clientId) => {
  try {
    const bridgePath = ensureBridgeScriptSynced(app.getPath('userData'));
    const bridgeRuntime = resolveMcpBridgeRuntime();
    return previewMcpClientConfig({
      clientId: String(clientId || ''),
      mcpConfig,
      bridgePath,
      options: { bridgeRuntime },
    });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});

handleTrustedIpc('mcp:applyClientConfig', async (_e, clientId) => {
  try {
    const bridgePath = ensureBridgeScriptSynced(app.getPath('userData'));
    const bridgeRuntime = resolveMcpBridgeRuntime();
    return applyMcpClientConfig({
      clientId: String(clientId || ''),
      mcpConfig,
      bridgePath,
      options: { bridgeRuntime },
    });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});

handleTrustedIpc('mcp:testBridgeConnection', async () => {
  try {
    const bridgePath = ensureBridgeScriptSynced(app.getPath('userData'));
    const bridgeRuntime = resolveMcpBridgeRuntime();
    return await testMcpBridgeConnection({ mcpConfig, bridgePath, bridgeRuntime });
  } catch (err) {
    return {
      ok: false,
      latencyMs: 0,
      toolCount: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
});

handleTrustedIpc('mcp:openClientConfigDir', async (_e, dirPath) => {
  try {
    if (!isPathWithinHome(dirPath)) {
      return { ok: false, error: 'Directory path must be within the home directory' };
    }
    const resolvedDir = path.resolve(dirPath);
    if (!fs.existsSync(resolvedDir)) {
      return {
        ok: false,
        errorCode: 'DIR_NOT_FOUND',
        error: 'Configuration directory does not exist yet',
      };
    }
    const errMsg = await shell.openPath(resolvedDir);
    return errMsg ? { ok: false, error: errMsg } : { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});

// ── Local app version probing, verified direct update, rollback & command hooks ──
function getLocalAppBackupRoot() {
  return path.join(app.getPath('userData'), 'app-updater-backups');
}

handleTrustedIpc('localApps:scan', async () => {
  try {
    const apps = await scanInstalledApps();
    return { ok: true, apps };
  } catch (err) {
    return { ok: false, apps: [], error: err instanceof Error ? err.message : String(err) };
  }
});

handleTrustedIpc('localApps:probeVersion', async (_e, target) => {
  try {
    return await probeLocalTargetVersion(target);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});

handleTrustedIpc('localApps:selectPath', async (_e, mode) => {
  const properties = mode === 'directory' ? ['openDirectory'] : ['openFile'];
  const filters =
    process.platform === 'darwin' && mode === 'app'
      ? [{ name: 'macOS Applications', extensions: ['app'] }]
      : undefined;
  const result = await dialog.showOpenDialog(mainWindow || undefined, {
    properties,
    filters,
  });
  if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
    return { ok: true, canceled: true };
  }
  const filePath = result.filePaths[0];
  if (mode === 'directory') {
    authorizedSkillWorkspaceRoots.add(path.resolve(filePath));
  }
  if (mode !== 'directory' && process.platform === 'darwin' && filePath.endsWith('.app')) {
    const appInfo = await readMacOsAppInfo(filePath);
    return { ok: true, canceled: false, filePath, appInfo: appInfo || undefined };
  }
  return { ok: true, canceled: false, filePath };
});

handleTrustedIpc('localApps:applyUpdate', async (_e, request) => {
  try {
    return await applyDownloadedUpdate({
      task: request?.task,
      rule: request?.rule,
      backupRoot: getLocalAppBackupRoot(),
      forceSignatureOverride: Boolean(request?.forceSignatureOverride),
      quitRunningApp: Boolean(request?.quitRunningApp),
      openPathFn: (p) => shell.openPath(p),
    });
  } catch (err) {
    // Archive extraction / backup / swap failures surface as structured errors
    // instead of the generic unknown-error fallback.
    return {
      ok: false,
      errorCode: 'APPLY_FAILED',
      error: err instanceof Error ? err.message : String(err),
    };
  }
});

handleTrustedIpc('localApps:rollback', async (_e, request) => {
  try {
    return await rollbackLastUpdate({
      backupRoot: getLocalAppBackupRoot(),
      repoFullName: request?.repoFullName,
      backupId: request?.backupId,
      quitRunningApp: Boolean(request?.quitRunningApp),
    });
  } catch (err) {
    return {
      ok: false,
      errorCode: 'ROLLBACK_FAILED',
      error: err instanceof Error ? err.message : String(err),
    };
  }
});

handleTrustedIpc('localApps:listBackups', async (_e, repoFullName) => {
  try {
    const backups = await listLocalAppBackups({
      backupRoot: getLocalAppBackupRoot(),
      repoFullName,
    });
    return { ok: true, backups };
  } catch {
    return { ok: false, backups: [] };
  }
});

handleTrustedIpc('localApps:listAllBackups', async () => {
  try {
    const backupsByRepo = await listAllLocalAppBackups({
      backupRoot: getLocalAppBackupRoot(),
    });
    return { ok: true, backupsByRepo };
  } catch {
    return { ok: false, backupsByRepo: {} };
  }
});

handleTrustedIpc('localApps:runHook', async (_e, request) => {
  try {
    return await runPostDownloadHook({
      task: request?.task,
      hook: request?.hook,
    });
  } catch (err) {
    return {
      ok: false,
      exitCode: -1,
      stdout: '',
      stderr: err instanceof Error ? err.message : String(err),
    };
  }
});

// ── AI Skills standard local discovery, safe managed install & rollback ──
const authorizedSkillWorkspaceRoots = new Set();

function getSkillBackupRoot() {
  return path.join(app.getPath('userData'), 'skill-backups');
}

function getSkillDisabledRoot() {
  return path.join(app.getPath('userData'), 'skills-disabled');
}

function getReadableSkillRoots() {
  return Array.from(
    new Set([
      ...getAllAllowedSkillRoots(),
      path.resolve(getSkillDisabledRoot()),
      ...Array.from(authorizedSkillWorkspaceRoots),
    ]),
  );
}

function isSkillPathReadable(targetPath, readableRoots = getReadableSkillRoots()) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) return false;
  return isPathSameOrInsideAllowedRoots(targetPath, readableRoots);
}

handleTrustedIpc('skills:scanLocal', async (_e, options) => {
  try {
    const requestedWorkspaceRoots = Array.isArray(options?.workspaceRoots)
      ? options.workspaceRoots
          .filter((r) => typeof r === 'string' && r.trim())
          .map((r) => path.resolve(r))
          .filter((r) => authorizedSkillWorkspaceRoots.has(r))
      : [];
    const skills = await scanStandardSkillDirectories({
      workspaceRoots: requestedWorkspaceRoots,
      disabledRoot: getSkillDisabledRoot(),
    });
    return { ok: true, skills };
  } catch (err) {
    return { ok: false, skills: [], error: err instanceof Error ? err.message : String(err) };
  }
});

handleTrustedIpc('skills:readTree', async (_e, skillDir) => {
  try {
    const readableRoots = getReadableSkillRoots();
    if (!isSkillPathReadable(skillDir, readableRoots)) {
      return {
        ok: false,
        errorCode: 'UNSAFE_PATH',
        error: 'Skill directory must be within allowed skill roots',
        nodes: [],
      };
    }
    return await readSkillTree(skillDir, { allowedRoots: readableRoots });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err), nodes: [] };
  }
});

handleTrustedIpc('skills:readFile', async (_e, skillDir, relativePath) => {
  try {
    const readableRoots = getReadableSkillRoots();
    if (!isSkillPathReadable(skillDir, readableRoots)) {
      return {
        ok: false,
        errorCode: 'UNSAFE_PATH',
        error: 'Skill directory must be within allowed skill roots',
      };
    }
    return await readSkillFile(skillDir, relativePath, { allowedRoots: readableRoots });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});

handleTrustedIpc('skills:setEnabled', async (_e, targets, enabled) => {
  try {
    return await setSkillEnabled({
      targets,
      enabled: Boolean(enabled),
      disabledRoot: getSkillDisabledRoot(),
    });
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      results: [],
      succeeded: 0,
      failed: 0,
    };
  }
});

handleTrustedIpc('skills:delete', async (_e, targets) => {
  try {
    return await deleteSkill({
      targets,
      backupRoot: getSkillBackupRoot(),
      disabledRoot: getSkillDisabledRoot(),
    });
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      results: [],
      snapshotIds: [],
    };
  }
});

handleTrustedIpc('skills:setAgentInjection', async (_e, request) => {
  try {
    return await setAgentInjection({
      skillSlug: request?.skillSlug,
      sourceDirPath: request?.sourceDirPath,
      sourceFilePath: request?.sourceFilePath,
      agentId: request?.agentId,
      enabled: Boolean(request?.enabled),
      name: request?.name,
      disabledId: request?.disabledId,
      disabledRoot: getSkillDisabledRoot(),
    });
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
});

handleTrustedIpc('skills:getTargets', async () => {
  return { ok: true, targets: getDefaultSkillTargets() };
});

handleTrustedIpc('skills:installOrUpdate', async (_e, request) => {
  try {
    if (typeof request?.targetDir !== 'string' || !request.targetDir.trim()) {
      return { ok: false, errorCode: 'INVALID_TARGET_DIR', error: 'Target directory is required' };
    }
    const targetDir = path.resolve(request.targetDir);
    const allowedTargets = getDefaultSkillTargets().map((target) => path.resolve(target.dirPath));
    if (!allowedTargets.includes(targetDir)) {
      return {
        ok: false,
        errorCode: 'UNSAFE_PATH',
        error: 'Target directory is not an allowed skills directory',
      };
    }
    return await installOrUpdateSkill({
      targetDir,
      relativePath: request?.relativePath,
      content: request?.content,
      sourceRepo: request?.sourceRepo,
      sourcePath: request?.sourcePath,
      remoteSha: request?.remoteSha,
      forceOverwrite: Boolean(request?.forceOverwrite),
      backupRoot: getSkillBackupRoot(),
    });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});

handleTrustedIpc('skills:rollback', async (_e, snapshotId) => {
  try {
    return await rollbackSkill({
      snapshotId: String(snapshotId || ''),
      backupRoot: getSkillBackupRoot(),
    });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});

handleTrustedIpc('skills:listBackups', async () => {
  try {
    const backups = await listSkillBackups({ backupRoot: getSkillBackupRoot() });
    return { ok: true, backups };
  } catch {
    return { ok: false, backups: [] };
  }
});

handleTrustedIpc('skills:openDir', async (_e, dirPath) => {
  try {
    if (!isPathWithinHome(dirPath)) {
      return { ok: false, error: 'Directory path must be within the home directory' };
    }
    const errMsg = await shell.openPath(path.resolve(dirPath));
    return errMsg ? { ok: false, error: errMsg } : { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
});

// ── Trusted local plugin host (discovery, lifecycle, and restricted IPC) ──
let pluginManager = null;
let pluginMarketplace = null;

// 页面 Bridge 的系统输出操作（V1.4）：写入剪贴板与“宿主下载”。实现只在
// 主进程可用，经 capabilityRouter 的权限检查后调用；保存位置始终由用户在
// 原生对话框中确认，与 Release Asset 下载一致。
const pluginHostOperations = {
  clipboardWrite({ text }) {
    clipboard.writeText(text);
    return null;
  },
  // 页面 Bridge 的外链操作（V1.6）：把 http/https URL 交给系统浏览器。page
  // bridge 与 capabilityRouter 已各复核过一次，这里再做最后一道防御性校验。
  async openExternal({ url }) {
    if (!isOpenExternalUrlAllowed(url)) {
      throw Object.assign(new Error('Open-external URL is invalid'), {
        code: 'PLUGIN_PAGE_REQUEST_INVALID',
      });
    }
    await shell.openExternal(url);
    return null;
  },
  clipboardWriteImage({ buffer }) {
    const image = nativeImage.createFromBuffer(buffer);
    if (image.isEmpty()) {
      throw Object.assign(new Error('Clipboard image payload is invalid'), {
        code: 'PLUGIN_CLIPBOARD_IMAGE_INVALID',
      });
    }
    clipboard.writeImage(image);
    return null;
  },
  async saveFile({ fileName, buffer }) {
    // 插件只提供建议名：去掉路径分隔与控制字符，扩展名缺失时补 .png。
    // 最终落盘位置仍由用户在原生对话框中确认，与 Release Asset 下载一致。
    const suggested = path
      .basename(typeof fileName === 'string' ? fileName : '')
      // eslint-disable-next-line no-control-regex -- intentionally strip ASCII control characters from filenames
      .replace(/[\x00-\x1f<>:"/\\|?*]/g, '_');
    const safeName = suggested && suggested !== '.' ? suggested : 'plugin-export';
    const defaultPath = path.extname(safeName) ? safeName : `${safeName}.png`;
    const result = await dialog.showSaveDialog(mainWindow, {
      defaultPath,
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    });
    if (result.canceled || !result.filePath) return { canceled: true };
    await fs.promises.writeFile(result.filePath, buffer);
    // 不写剪贴板：本操作只校验 downloads:create，写剪贴板会绕过 clipboard:write。
    return { fileName: path.basename(result.filePath) };
  },
};

function getPluginManager() {
  if (!pluginManager) {
    pluginManager = createPluginManager({
      pluginsRoot: path.join(app.getPath('userData'), 'plugins'),
      hostOperations: pluginHostOperations,
      // 插件 capability log 镜像：写入插件自身日志文件的同时进诊断日志
      logMirror: (entry) => diagLog.record(entry),
    });
  }
  return pluginManager;
}

// 插件市场（自助插件源）：源列表与目录缓存在主进程维护，安装复用 pluginManager。
function getPluginMarketplace() {
  if (!pluginMarketplace) {
    pluginMarketplace = createPluginMarketplace({
      statePath: path.join(app.getPath('userData'), 'plugins-marketplace.json'),
      stagingRoot: path.join(app.getPath('userData'), 'plugin-staging'),
      fetchImpl: (url, options) => net.fetch(url, options),
      pluginManager: getPluginManager(),
    });
  }
  return pluginMarketplace;
}

handleTrustedIpc('plugins:list', async () => getPluginManager().list());
handleTrustedIpc('plugins:installFromDirectory', async () => {
  const selection = await dialog.showOpenDialog(mainWindow, {
    title: 'Select plugin directory',
    properties: ['openDirectory'],
  });
  if (selection.canceled || selection.filePaths.length !== 1)
    return { success: false, canceled: true };
  return getPluginManager().installFromDirectory(selection.filePaths[0]);
});
handleTrustedIpc('plugins:enable', async (_event, pluginId, grantedPermissions) =>
  getPluginManager().enable(pluginId, grantedPermissions),
);
handleTrustedIpc('plugins:disable', async (_event, pluginId) =>
  getPluginManager().disable(pluginId),
);
handleTrustedIpc('plugins:uninstall', async (_event, pluginId, removePluginData) =>
  getPluginManager().uninstall(pluginId, removePluginData),
);
handleTrustedIpc('plugins:runAction', async (_event, request) => {
  const operation = await getPluginManager().runAction(request);
  if (operation.success && operation.result.type === 'open-external') {
    if (!isSafeExternalHttpUrl(operation.result.url)) {
      return {
        success: false,
        error: { code: 'PLUGIN_EXTERNAL_URL_BLOCKED', message: 'Blocked unsafe external URL' },
      };
    }
    try {
      await shell.openExternal(operation.result.url);
    } catch {
      return {
        success: false,
        error: { code: 'PLUGIN_EXTERNAL_OPEN_FAILED', message: 'Failed to open the external URL' },
      };
    }
  }
  return operation;
});
handleTrustedIpc('plugins:runProcessor', async (_event, request) =>
  getPluginManager().runProcessor(request),
);
handleTrustedIpc('plugins:pushSnapshot', async (_event, snapshot) =>
  getPluginManager().updateSnapshot(snapshot),
);
handleTrustedIpc('plugins:patchSnapshot', async (_event, delta) =>
  getPluginManager().patchSnapshot(delta),
);
handleTrustedIpc('plugins:runReleaseProcessor', async (_event, request) =>
  getPluginManager().runReleaseProcessor(request),
);
handleTrustedIpc('plugins:downloadReleaseAsset', async (_event, request) => {
  const resolved = await getPluginManager().getDownloadAsset(
    request?.pluginId,
    request?.releaseId,
    request?.assetId,
  );
  if (!resolved.success) return resolved;
  return downloadReleaseAsset({
    fetchImpl: (url, options) => net.fetch(url, options),
    showSaveDialog: (...args) => dialog.showSaveDialog(...args),
    ownerWindow: mainWindow,
    ...resolved.value,
  });
});
// 社区插件注册表（开发守则 §17）：主进程取回并逐条校验，渲染进程只拿到校验过的结构。
// 这里不下载任何插件包，也不做任何安装动作。
handleTrustedIpc('plugins:loadRegistry', async () =>
  loadPluginRegistry({
    fetchImpl: (url, options) => net.fetch(url, options),
  }),
);
// 插件市场（自助插件源）：源的增删改查与遍历、从源安装/更新插件。
// 安装动作下载的是整个插件目录，复用 pluginManager 的校验与落位，不在渲染进程沾手文件。
handleTrustedIpc('plugins:marketplace:getState', async () => getPluginMarketplace().getState());
handleTrustedIpc('plugins:marketplace:addSource', async (_event, input) =>
  getPluginMarketplace().addSource(input),
);
handleTrustedIpc('plugins:marketplace:updateSource', async (_event, input) =>
  getPluginMarketplace().updateSource(input),
);
handleTrustedIpc('plugins:marketplace:removeSource', async (_event, input) =>
  getPluginMarketplace().removeSource(input),
);
handleTrustedIpc('plugins:marketplace:refresh', async (_event, options) =>
  getPluginMarketplace().refresh(options),
);
handleTrustedIpc('plugins:marketplace:install', async (_event, request) =>
  getPluginMarketplace().install(request),
);
handleTrustedIpc('plugins:runExporter', async (_event, request) =>
  getPluginManager().runExporter(request),
);

const approvedExportDirectories = new Set();

function getRememberedExportDirsFilePath() {
  return path.join(app.getPath('userData'), 'exporter-vault-dirs.json');
}

function sanitizeExporterKey(key) {
  if (typeof key !== 'string') return '';
  const trimmed = key.trim();
  if (!trimmed || trimmed.length > 200) return '';
  return trimmed;
}

function readRememberedExportDirectories() {
  try {
    const filePath = getRememberedExportDirsFilePath();
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const normalized = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof k === 'string' && typeof v === 'string' && v.trim()) {
        normalized[k] = v;
      }
    }
    return normalized;
  } catch {
    return {};
  }
}

function writeRememberedExportDirectories(map) {
  try {
    const filePath = getRememberedExportDirsFilePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(map, null, 2), 'utf8');
  } catch (error) {
    console.warn('[plugins] Failed to persist remembered export directories:', error);
  }
}

function rememberExportDirectory(exporterKey, targetDir) {
  const safeKey = sanitizeExporterKey(exporterKey);
  if (!safeKey || typeof targetDir !== 'string' || !targetDir.trim()) return;
  const current = readRememberedExportDirectories();
  current[safeKey] = targetDir;
  writeRememberedExportDirectories(current);
}

function isApprovedExportDirectory(targetDir) {
  if (typeof targetDir !== 'string' || !targetDir.trim()) return false;
  if (approvedExportDirectories.has(targetDir)) return true;
  const remembered = readRememberedExportDirectories();
  if (Object.values(remembered).includes(targetDir)) {
    approvedExportDirectories.add(targetDir);
    return true;
  }
  return false;
}

async function promptForExportDirectory() {
  const dialogOptions = {
    properties: ['openDirectory', 'createDirectory'],
  };
  const selection =
    mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showOpenDialog(mainWindow, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
  if (selection.canceled || !selection.filePaths || selection.filePaths.length === 0) {
    return null;
  }
  return selection.filePaths[0];
}

handleTrustedIpc('plugins:getRememberedExportDirectory', async (_event, exporterKey) => {
  const safeKey = sanitizeExporterKey(exporterKey);
  if (!safeKey) return { targetDir: null };
  const remembered = readRememberedExportDirectories();
  const targetDir = remembered[safeKey] || null;
  if (targetDir) {
    approvedExportDirectories.add(targetDir);
  }
  return { targetDir };
});

handleTrustedIpc('plugins:selectExportDirectory', async (_event, exporterKey) => {
  try {
    const selectedDir = await promptForExportDirectory();
    if (!selectedDir) {
      return { success: false, canceled: true };
    }
    const resolvedDir = path.resolve(selectedDir);
    approvedExportDirectories.add(resolvedDir);
    if (exporterKey) {
      rememberExportDirectory(exporterKey, resolvedDir);
    }
    return { success: true, targetDir: resolvedDir };
  } catch (error) {
    return {
      success: false,
      error: {
        code: 'PLUGIN_EXPORT_WRITE_FAILED',
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
});

handleTrustedIpc('plugins:saveExporterBundle', async (_event, request) => {
  let validatedFiles;
  try {
    validatedFiles = validateExporterBundleFiles(request?.files);
  } catch (error) {
    return {
      success: false,
      error: {
        code: typeof error?.code === 'string' ? error.code : 'PLUGIN_EXPORT_WRITE_FAILED',
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }

  const exporterKey = sanitizeExporterKey(request?.exporterKey);
  let targetDir = null;

  if (!request?.promptForDirectory) {
    if (typeof request?.targetDir === 'string' && isApprovedExportDirectory(request.targetDir)) {
      targetDir = request.targetDir;
    } else if (exporterKey) {
      const remembered = readRememberedExportDirectories();
      if (remembered[exporterKey]) {
        targetDir = remembered[exporterKey];
      }
    }
  }

  if (!targetDir) {
    try {
      targetDir = await promptForExportDirectory();
    } catch (error) {
      return {
        success: false,
        error: {
          code: 'PLUGIN_EXPORT_WRITE_FAILED',
          message: error instanceof Error ? error.message : String(error),
        },
      };
    }
    if (!targetDir) {
      return { success: false, canceled: true };
    }
  }

  const unstarredPolicy =
    request?.unstarredPolicy === 'mark-unstarred' || request?.unstarredPolicy === 'move-archived'
      ? request.unstarredPolicy
      : 'none';

  try {
    const written = await writeExporterBundleToDirectory({
      targetDir,
      files: validatedFiles,
      unstarredPolicy,
    });
    approvedExportDirectories.add(written.targetDir);
    if (exporterKey) {
      rememberExportDirectory(exporterKey, written.targetDir);
    }
    return {
      success: true,
      targetDir: written.targetDir,
      fileCount: written.fileCount,
      createdCount: written.createdCount,
      updatedCount: written.updatedCount,
      skippedCount: written.skippedCount,
      archivedCount: written.archivedCount,
      movedCount: written.movedCount,
      totalBytes: written.totalBytes,
    };
  } catch (error) {
    return {
      success: false,
      error: {
        code: typeof error?.code === 'string' ? error.code : 'PLUGIN_EXPORT_WRITE_FAILED',
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
});

handleTrustedIpc('plugins:openExportDirectory', async (_event, targetDir) => {
  if (!isApprovedExportDirectory(targetDir)) {
    return {
      success: false,
      error: { code: 'PLUGIN_EXPORT_INVALID_DIR', message: 'Export directory is not approved' },
    };
  }
  const openError = await shell.openPath(targetDir);
  if (openError) {
    return {
      success: false,
      error: { code: 'PLUGIN_EXPORT_OPEN_FAILED', message: openError },
    };
  }
  return { success: true };
});

let releaseDownloader = null;
function getReleaseDownloader() {
  if (!releaseDownloader) {
    const chromiumManualFetch = createChromiumManualRedirectFetch((opts) => net.request(opts));
    const releaseDownloadFetch = async (url, options = {}) => {
      const dispatcher = getFetchDispatcher();
      try {
        return await undiciFetchTapped(url, {
          ...options,
          ...(dispatcher ? { dispatcher } : {}),
        });
      } catch (error) {
        if (options?.signal?.aborted) {
          throw error;
        }
        return chromiumManualFetch(url, options);
      }
    };
    releaseDownloader = createReleaseDownloader({
      fetchImpl: releaseDownloadFetch,
      getDefaultDownloadDir: () => app.getPath('downloads'),
      configPath: path.join(app.getPath('userData'), 'release-downloader-config.json'),
      historyPath: path.join(app.getPath('userData'), 'release-downloads-history.json'),
      showSaveDialog: (ownerWindow, options) =>
        ownerWindow && !ownerWindow.isDestroyed()
          ? dialog.showSaveDialog(ownerWindow, options)
          : dialog.showSaveDialog(options),
      revealItemInFolder: (filePath) => shell.showItemInFolder(filePath),
      onUpdate: (tasks) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('downloads:updated', tasks);
        }
      },
    });
  }
  return releaseDownloader;
}

handleTrustedIpc('downloads:start', async (_event, request) =>
  getReleaseDownloader().start(request, mainWindow),
);
handleTrustedIpc('downloads:cancel', async (_event, taskId) =>
  getReleaseDownloader().cancel(taskId),
);
handleTrustedIpc('downloads:retry', async (_event, taskId, options) =>
  getReleaseDownloader().retry(taskId, options),
);
handleTrustedIpc('downloads:updateChecksum', async (_event, taskId, payload) =>
  getReleaseDownloader().updateChecksum(taskId, payload),
);
handleTrustedIpc('downloads:list', async () => getReleaseDownloader().list());
handleTrustedIpc('downloads:clearCompleted', async () => getReleaseDownloader().clearCompleted());
handleTrustedIpc('downloads:revealInFolder', async (_event, taskId) =>
  getReleaseDownloader().revealInFolder(taskId),
);
handleTrustedIpc('downloads:fetchChecksumManifest', async (_event, request) =>
  getReleaseDownloader().fetchChecksumManifest(request),
);
handleTrustedIpc('downloads:getDownloadDir', async () => getReleaseDownloader().getDownloadDir());
handleTrustedIpc('downloads:selectDownloadDir', async () => {
  const downloader = getReleaseDownloader();
  const current = downloader.getDownloadDir();
  const dialogOptions = {
    defaultPath: current.downloadDir,
    properties: ['openDirectory', 'createDirectory'],
  };
  const selection =
    mainWindow && !mainWindow.isDestroyed()
      ? await dialog.showOpenDialog(mainWindow, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
  if (selection.canceled || !selection.filePaths || selection.filePaths.length === 0) {
    return { success: true, canceled: true, ...current };
  }
  return downloader.setDownloadDir(selection.filePaths[0]);
});
handleTrustedIpc('downloads:resetDownloadDir', async () =>
  getReleaseDownloader().resetDownloadDir(),
);
function isMainPluginFrame(event) {
  return isTrustedIpcSender(event);
}
ipcMain.handle('plugins:getPage', async (event, pluginId, pageId) => {
  if (!isMainPluginFrame(event))
    return {
      success: false,
      error: { code: 'PLUGIN_IPC_DENIED', message: 'Plugin IPC requires the main frame' },
    };
  return getPluginManager().getPage(pluginId, pageId);
});
ipcMain.handle('plugins:requestPageCapability', async (event, request) => {
  if (!isMainPluginFrame(event))
    return {
      success: false,
      error: { code: 'PLUGIN_IPC_DENIED', message: 'Plugin IPC requires the main frame' },
    };
  return getPluginManager().requestPageCapability(request);
});
ipcMain.handle('plugins:getSearchEndpoint', async (event) => {
  if (!isMainPluginFrame(event)) return { endpoint: null };
  return getPluginManager().getSearchEndpoint();
});
ipcMain.handle('plugins:configureWebSearch', async (event, endpoint) => {
  if (!isMainPluginFrame(event))
    return {
      success: false,
      error: { code: 'PLUGIN_IPC_DENIED', message: 'Plugin IPC requires the main frame' },
    };
  return getPluginManager().configureWebSearch(endpoint);
});
ipcMain.handle('plugins:searchWeb', async (event, request) => {
  if (!isMainPluginFrame(event))
    return {
      success: false,
      error: { code: 'PLUGIN_IPC_DENIED', message: 'Plugin IPC requires the main frame' },
    };
  return getPluginManager().searchWeb(request);
});

// ── Diagnostics IPC (append/flush/read/exportBundle) ──
// The renderer bridge batches entries (2s / 32 items) and piggybacks its
// current debug-mode flag so main-process capture level follows the same
// switch with zero extra IPC round-trips.

function applyDiagnosticsPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  if (typeof payload.debugMode === 'boolean') diagDebug = payload.debugMode;
  return payload.entries;
}

handleTrustedIpc('diagnostics:append', (_event, payload) => {
  try {
    const entries = applyDiagnosticsPayload(payload);
    if (entries === null) return { success: false, error: 'invalid payload' };
    return diagLog.ingestRenderer(entries);
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
});

// One-way shutdown path: pagehide/beforeunload flush before the page dies.
ipcMain.on('diagnostics:flush', (event, payload) => {
  if (!isTrustedIpcSender(event)) return;
  try {
    const entries = applyDiagnosticsPayload(payload);
    if (entries !== null) diagLog.ingestRenderer(entries);
  } catch {
    /* shutdown must never throw */
  }
});

handleTrustedIpc('diagnostics:read', async (_event, options) => {
  try {
    const since = typeof options?.since === 'string' ? options.since : undefined;
    const limit = Number.isFinite(options?.limit)
      ? Math.min(Math.max(Math.trunc(options.limit), 1), 5000)
      : 2000;
    const [main, plugins] = await Promise.all([
      diagLog.readTail({ since, sources: ['main'], limit }),
      readPluginLogTails({ limit }),
    ]);
    return { success: true, main, plugins };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : String(error),
      main: [],
      plugins: [],
    };
  }
});

handleTrustedIpc('diagnostics:clear', async (_event, options) => {
  const requested = Array.isArray(options?.scopes)
    ? options.scopes.filter((s) => s === 'main' || s === 'plugins')
    : ['main', 'plugins'];
  const uniqueScopes = Array.from(new Set(requested));
  const cleared = [];
  const errors = [];
  if (uniqueScopes.includes('main')) {
    try {
      await diagLog.clear();
      cleared.push('main');
    } catch (error) {
      errors.push(`main: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (uniqueScopes.includes('plugins')) {
    try {
      await clearPluginLogs();
      cleared.push('plugins');
    } catch (error) {
      errors.push(`plugins: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return {
    success: errors.length === 0,
    cleared,
    ...(errors.length > 0 ? { error: errors.join('; ') } : {}),
  };
});

handleTrustedIpc('diagnostics:exportBundle', async (_event, payload) =>
  exportDiagnosticsBundle(payload),
);

/** Remove all plugin JSONL log files under <userData>/plugin-logs. */
async function clearPluginLogs() {
  const logsRoot = path.join(app.getPath('userData'), 'plugin-logs');
  let entries;
  try {
    entries = await fs.promises.readdir(logsRoot, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries) {
    if (!entry.name.endsWith('.log')) continue;
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    await fs.promises.rm(path.join(logsRoot, entry.name), { force: true });
  }
}

/** Read the tail of every plugin's own JSONL log (<userData>/plugin-logs). */
async function readPluginLogTails({ limit = 1000 } = {}) {
  const logsRoot = path.join(app.getPath('userData'), 'plugin-logs');
  const result = [];
  try {
    const names = (await fs.promises.readdir(logsRoot))
      .filter((name) => name.endsWith('.log'))
      .sort()
      .slice(0, 100);
    for (const name of names) {
      const pluginId = name.slice(0, -4);
      const rawLines = [];
      await readLinesReverse(
        path.join(logsRoot, name),
        (line) => {
          rawLines.push(line);
          return rawLines.length < 200;
        },
        { fsImpl: fs },
      );
      rawLines.reverse();
      for (const line of rawLines) {
        try {
          const parsed = JSON.parse(line);
          result.push({
            id: `${name}-${result.length}`,
            timestamp: typeof parsed.at === 'string' ? parsed.at : new Date(0).toISOString(),
            level:
              parsed.level === 'warning'
                ? 'warn'
                : ['debug', 'info', 'warn', 'error'].includes(parsed.level)
                  ? parsed.level
                  : 'info',
            module: pluginId,
            message: typeof parsed.message === 'string' ? parsed.message : '',
            ...(parsed.metadata === undefined ? {} : { data: parsed.metadata }),
            source: 'plugins',
          });
        } catch {
          /* torn line after rotation — skip */
        }
      }
    }
  } catch {
    /* no plugin logs yet */
  }
  return result.slice(-limit);
}

/**
 * Export-side trust boundary: the renderer may submit networkEntries or
 * frontendLogs directly, so string values that look like embedded JSON
 * (e.g. a captured request body containing X auth cookies) are parsed and
 * re-sanitized as objects before they can land in the exported file.
 */
function deepRedactEmbeddedJson(value, depth = 0) {
  if (depth > 6) return value;
  if (typeof value === 'string') {
    const trimmed = value.length <= 256 * 1024 ? value.trim() : '';
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object') {
          const sanitized = redact.sanitizeForLog(parsed);
          return JSON.stringify(sanitized);
        }
      } catch {
        // Not JSON — leave the string as-is (already sanitized upstream).
      }
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((v) => deepRedactEmbeddedJson(v, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = deepRedactEmbeddedJson(v, depth + 1);
    return out;
  }
  return value;
}

function redactExportedEntries(entries) {
  return entries.map((entry) => {
    if (!entry || typeof entry !== 'object') return entry;
    if (entry.data === undefined) return entry;
    return { ...entry, data: deepRedactEmbeddedJson(entry.data) };
  });
}

async function exportDiagnosticsBundle(payload = {}) {
  try {
    if (!mainWindow || mainWindow.isDestroyed())
      return { success: false, error: 'main window unavailable' };
    const windowHours =
      payload.windowHours === null || payload.windowHours === undefined
        ? null
        : Math.min(Math.max(Math.trunc(Number(payload.windowHours) || 24), 1), 168);
    const since = windowHours
      ? new Date(Date.now() - windowHours * 3_600_000).toISOString()
      : undefined;
    const capEntries = (value, max) =>
      (Array.isArray(value)
        ? value.filter(
            (e) =>
              e &&
              typeof e === 'object' &&
              (!since || (typeof e.timestamp === 'string' && e.timestamp >= since)),
          )
        : []
      ).slice(-max);
    const [mainLogs, pluginLogs] = await Promise.all([
      diagLog.readTail({ since, limit: 2000 }),
      readPluginLogTails({ limit: 1500 }),
    ]);
    const fitted = fitBundleSize(
      {
        format: 'github-stars-manager-logs-v2',
        exportDate: new Date().toISOString(),
        appVersion: app.getVersion(),
        sessionId: diagLog.sessionId,
        environment: buildSystemInfo({
          os,
          versions: process.versions,
          appVersion: app.getVersion(),
          sessionId: diagLog.sessionId,
          proxyConfig: loadProxyConfig(),
          plugins: await listPluginsForSnapshot(),
          renderer:
            payload.environment && typeof payload.environment === 'object'
              ? payload.environment
              : {},
        }),
        sanitizationNote:
          typeof payload.sanitizationNote === 'string'
            ? payload.sanitizationNote
            : 'Tokens, API keys, passwords and emails are masked before writing.',
        frontendLogs: redactExportedEntries(capEntries(payload.frontendLogs, 2000)),
        backendLogs: redactExportedEntries(capEntries(payload.backendLogs, 2000)),
        sources: {
          main: mainLogs,
          network: redactExportedEntries(capEntries(payload.networkEntries, 1000)),
          plugins: capEntries(pluginLogs, 1500),
        },
      },
      5 * 1024 * 1024,
    );
    if (!fitted) {
      return {
        success: false,
        error: 'diagnostics bundle exceeds size budget even after truncation',
      };
    }
    const result = await dialog.showSaveDialog(mainWindow, {
      defaultPath: `github-stars-manager-diagnostics-${new Date().toISOString().slice(0, 10)}.json`,
      properties: ['showOverwriteConfirmation', 'createDirectory'],
    });
    if (result.canceled || !result.filePath) return { success: false, canceled: true };
    await fs.promises.writeFile(result.filePath, fitted.serialized, 'utf8');
    diagLog.record({
      level: 'info',
      module: 'electron.diagnostics',
      message: 'Diagnostics bundle exported',
      data: { windowHours },
    });
    return { success: true, filePath: result.filePath };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Best-effort plugin manifest summary for snapshots; never throws. */
async function listPluginsForSnapshot() {
  try {
    const result = await getPluginManager().list({ refresh: false });
    return (result?.plugins ?? []).map((plugin) => ({
      id: plugin?.manifest?.id,
      version: plugin?.manifest?.version,
      enabled: !!plugin?.enabled,
    }));
  } catch {
    return [];
  }
}

// ── Chromium-stack request observer (zero call-site coverage for net.fetch,
// and every renderer/Chromium request through the default session) ──
const DIAGNOSTICS_WEBREQUEST_FILTER = { urls: ['http://*/*', 'https://*/*'] };

function isLoopbackHost(hostname) {
  const host = String(hostname)
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

function shouldSkipDiagnosticsUrl(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return true;
    if (!isLoopbackHost(url.hostname)) return false;
    // MCP 本地服务是入站只读接口，不属于对外请求
    if (mcpConfig.enabled && url.port === String(mcpConfig.port)) return true;
    // Dev 模式跳过 Vite 开发服务器自身流量
    if (isDev && url.port === '5173') return true;
    return false;
  } catch {
    return true;
  }
}

function flattenHeaderRecord(headers) {
  const flat = {};
  for (const [key, value] of Object.entries(headers || {})) {
    flat[key] = Array.isArray(value) ? value.join(', ') : String(value);
  }
  return flat;
}

function attachDiagnosticsWebRequestObserver(targetSession) {
  const inflight = new Map();
  const rememberRequest = (details) => {
    if (shouldSkipDiagnosticsUrl(details.url)) return;
    if (inflight.size >= 1000) {
      const oldest = inflight.keys().next().value;
      inflight.delete(oldest);
    }
    inflight.set(details.id, {
      url: details.url,
      method: details.method,
      startedAt: Date.now(),
      redirects: 0,
      via: details.webContentsId ? 'renderer' : 'main',
      resourceType: details.resourceType,
    });
  };
  // ⚠️ onBeforeRequest is a BLOCKING listener: on Electron 44 a listener that
  // never calls its callback hangs EVERY matching request until the caller's
  // own timeout aborts it (net::ERR_ABORTED) — empirically verified. The
  // callback form with an immediate callback({}) is required, even though the
  // bookkeeping itself is synchronous.
  targetSession.webRequest.onBeforeRequest(DIAGNOSTICS_WEBREQUEST_FILTER, (details, callback) => {
    try {
      rememberRequest(details);
    } finally {
      callback({});
    }
  });
  targetSession.webRequest.onBeforeRedirect(DIAGNOSTICS_WEBREQUEST_FILTER, (details) => {
    const pending = inflight.get(details.id);
    if (pending) pending.redirects += 1;
  });
  targetSession.webRequest.onCompleted(DIAGNOSTICS_WEBREQUEST_FILTER, (details) => {
    const pending = inflight.get(details.id) ?? {
      url: details.url,
      method: details.method,
      startedAt: Date.now(),
      redirects: 0,
      via: details.webContentsId ? 'renderer' : 'main',
      resourceType: details.resourceType,
    };
    inflight.delete(details.id);
    if (shouldSkipDiagnosticsUrl(details.url)) return;
    const isExpectedCompare404 =
      details.statusCode === 404 &&
      /^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+\/compare\//i.test(details.url);
    const failed = details.statusCode >= 400 && !isExpectedCompare404;
    if (!diagDebug && !failed) return;
    try {
      diagLog.record({
        level: failed ? 'warn' : 'debug',
        module: 'electron.webRequest',
        message: `${pending.method} ${redact.redactUrl(pending.url)} → ${details.statusCode}`,
        data: {
          url: redact.redactUrl(pending.url),
          method: pending.method,
          status: details.statusCode,
          durationMs: Date.now() - pending.startedAt,
          redirects: pending.redirects,
          via: pending.via,
          resourceType: pending.resourceType,
          fromCache: !!details.fromCache,
          ...(diagDebug && details.responseHeaders
            ? {
                responseHeaders: redact.sanitizeForLog({
                  headers: flattenHeaderRecord(details.responseHeaders),
                }).headers,
              }
            : {}),
        },
      });
    } catch {
      /* observer must never break the request path */
    }
  });
  targetSession.webRequest.onErrorOccurred(DIAGNOSTICS_WEBREQUEST_FILTER, (details) => {
    const pending = inflight.get(details.id);
    inflight.delete(details.id);
    if (shouldSkipDiagnosticsUrl(details.url)) return;
    try {
      // Same level policy as netTap: user aborts (net::ERR_ABORTED) are
      // normal control flow → info; transient network conditions → warn.
      const netLevel = diagTap.classifyNetErrorCode(details.error);
      diagLog.record({
        level: netLevel,
        module: 'electron.webRequest',
        message: `${details.method} ${redact.redactUrl(details.url)} ${netLevel === 'info' ? 'aborted' : 'failed'}`,
        data: {
          url: redact.redactUrl(details.url),
          method: details.method,
          error: details.error,
          // details.timestamp is the event clock, not an epoch offset — only
          // the remembered start time yields a meaningful duration.
          ...(pending ? { durationMs: Date.now() - pending.startedAt } : {}),
          via: details.webContentsId ? 'renderer' : 'main',
          resourceType: details.resourceType,
        },
      });
    } catch {
      /* observer must never break the request path */
    }
  });
}

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  // Register before app.whenReady() so macOS cold-launch URL events are captured.
  app.on('open-url', (event, rawUrl) => {
    event.preventDefault();
    deepLinkCoordinator.handleRawUrl(rawUrl);
  });

  app.on('second-instance', (_event, commandLine) => {
    const deepLinkUrl = findDeepLinkInArgv(commandLine);
    if (deepLinkUrl) {
      deepLinkCoordinator.handleRawUrl(deepLinkUrl);
    } else {
      restoreMainWindow();
    }
  });
}

app.whenReady().then(() => {
  registerProtocolClient({ app, processObj: process, pathModule: path });
  // Chromium 栈观察者：覆盖全部 net.fetch（插件市场/注册表/资源下载/X/Telegram/
  // WebDAV 回退栈）与渲染进程经 session 发出的请求；webSearch.js 的 node:https
  // 既不经 undici 也不经 Chromium，由该文件内手动补记（setNetworkRecorder）。
  attachDiagnosticsWebRequestObserver(session.defaultSession);
  setNetworkRecorder((entry) => diagLog.record(entry));
  protocol.handle(PAGE_SCHEME, async (request) => {
    const resource = await getPluginManager().readPageResource(request.url);
    if (!resource) return new Response('Not Found', { status: 404 });
    return new Response(resource.body, {
      headers: {
        'Content-Type': resource.mimeType,
        'Content-Security-Policy': pageCsp(new URL(request.url).hostname),
        'Access-Control-Allow-Origin': 'null',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      },
    });
  });
  reloadDesktopPrefs();
  powerMonitor.on('resume', () => scheduleWindowPaintProbe('power-resume'));
  screen.on('display-added', () => scheduleWindowPaintProbe('display-added'));
  screen.on('display-removed', () => scheduleWindowPaintProbe('display-removed'));
  screen.on('display-metrics-changed', () => scheduleWindowPaintProbe('display-metrics-changed'));
  void getPluginManager()
    .initialize()
    .catch((error) => {
      console.error(
        'Failed to initialize plugins:',
        error instanceof Error ? error.message : 'Unknown error',
      );
    });
  // Self-heal the OS login item on every start (e.g. path changed after update).
  if (desktopPrefs.autoLaunch) {
    void applyAutoLaunch(true).then((result) => {
      if (!result.success) console.error('Failed to apply auto-launch:', result.error);
    });
  }
  createTray();
  createWindow();
  const initialDeepLink = findDeepLinkInArgv(process.argv);
  if (initialDeepLink) {
    deepLinkCoordinator.handleRawUrl(initialDeepLink);
  }
  // `--hidden` (Linux autostart) starts resident in tray without flashing.
  if (startHidden && !wakeWindowOnInitialLoad && mainWindow && !mainWindow.isDestroyed())
    mainWindow.hide();
  const savedProxy = loadProxyConfig();
  if (savedProxy.enabled && savedProxy.host && savedProxy.port) {
    applyProxy(savedProxy);
  }
  // Register global quick search shortcut based on persisted desktop prefs.
  if (desktopPrefs.globalQuickSearchEnabled) {
    const quickSearchInit = applyGlobalQuickSearchShortcut(
      true,
      desktopPrefs.globalQuickSearchShortcut,
    );
    if (!quickSearchInit.success) {
      console.warn('Failed to register global quick search shortcut:', quickSearchInit.error);
    }
  }
  // DevTools shortcut only in development
  if (isDev) {
    globalShortcut.register('CommandOrControl+Shift+I', () => {
      const focused = BrowserWindow.getFocusedWindow();
      if (focused && !focused.isDestroyed()) {
        focused.webContents.toggleDevTools();
      }
    });
  }
  // Startup environment snapshot (previously absent from the journal).
  // The snapshot's own sessionId field is dropped: the journal entry carries
  // sessionId at the top level, and a UUID value inside `data` would trip the
  // sanitizer's generic-secret pattern.
  void listPluginsForSnapshot().then((plugins) => {
    const snapshot = buildSystemInfo({
      os,
      versions: process.versions,
      appVersion: app.getVersion(),
      sessionId: diagLog.sessionId,
      proxyConfig: savedProxy,
      plugins,
      routeMode: null,
    });
    delete snapshot.sessionId;
    diagLog.record({
      level: 'info',
      module: 'electron.system',
      message: 'Session started',
      data: snapshot,
    });
  });
});

let localVectorStoreManager = null;
let onnxModelManager = null;
let onnxRuntimeManager = null;

function getLocalVectorStoreManager() {
  if (!localVectorStoreManager) {
    localVectorStoreManager = createLocalVectorStoreManager({
      baseDir: path.join(app.getPath('userData'), 'vector-store'),
    });
  }
  return localVectorStoreManager;
}

function getOnnxModelManager() {
  if (!onnxModelManager) {
    onnxModelManager = createOnnxModelManager({
      modelsRoot: path.join(app.getPath('userData'), 'models'),
      fetchImpl: (url, init = {}) => {
        const dispatcher = getFetchDispatcher();
        return undiciFetch(url, {
          ...init,
          ...(dispatcher ? { dispatcher } : {}),
        });
      },
      onProgress: (progress) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('onnxModels:downloadProgress', progress);
        }
      },
    });
  }
  return onnxModelManager;
}

function getOnnxRuntimeManager() {
  if (!onnxRuntimeManager) {
    onnxRuntimeManager = createOnnxRuntimeManager({
      modelsRoot: path.join(app.getPath('userData'), 'models'),
      utilityProcess,
      preferWasm: true,
      isModelDownloaded: (modelId) => getOnnxModelManager().isModelDownloaded(modelId),
    });
  }
  return onnxRuntimeManager;
}

handleTrustedIpc('vectorStore:upsert', (_event, payload = {}) =>
  getLocalVectorStoreManager().upsert(payload.profileId, payload.vectors, payload.modelId),
);
handleTrustedIpc('vectorStore:query', (_event, payload = {}) =>
  getLocalVectorStoreManager().query(payload.profileId, payload.vector, {
    topK: payload.topK,
    threshold: payload.threshold,
    modelId: payload.modelId,
  }),
);
handleTrustedIpc('vectorStore:delete', (_event, payload = {}) =>
  getLocalVectorStoreManager().delete(payload.profileId, payload.ids, payload.modelId),
);
handleTrustedIpc('vectorStore:cleanup', (_event, payload = {}) =>
  getLocalVectorStoreManager().cleanup(payload.profileId, payload.keepIds, payload.modelId),
);
handleTrustedIpc('vectorStore:getStatus', (_event, payload = {}) =>
  getLocalVectorStoreManager().getStatus(payload.profileId, payload.modelId),
);
handleTrustedIpc('vectorStore:clear', (_event, payload = {}) =>
  getLocalVectorStoreManager().clear(payload.profileId, payload.modelId),
);
handleTrustedIpc('vectorStore:dropProfile', (_event, payload = {}) =>
  getLocalVectorStoreManager().dropProfile(payload.profileId),
);

handleTrustedIpc('onnxModels:list', () => getOnnxModelManager().listModels());
handleTrustedIpc('onnxModels:download', (_event, payload = {}) =>
  getOnnxModelManager().downloadModel(payload.modelId, payload.mirrorBaseUrl),
);
handleTrustedIpc('onnxModels:cancelDownload', (_event, payload = {}) =>
  getOnnxModelManager().cancelDownload(payload.modelId),
);
handleTrustedIpc('onnxModels:delete', (_event, payload = {}) => {
  onnxRuntimeManager?.unloadModel(payload.modelId);
  return getOnnxModelManager().deleteModel(payload.modelId);
});
handleTrustedIpc('onnxModels:embed', (_event, payload = {}) =>
  getOnnxRuntimeManager().embed(payload),
);
handleTrustedIpc('onnxModels:rerank', (_event, payload = {}) =>
  getOnnxRuntimeManager().rerank(payload),
);
handleTrustedIpc('onnxModels:cancelInference', (_event, payload = {}) =>
  getOnnxRuntimeManager().cancelInference(payload.requestId),
);

app.on('window-all-closed', () => {
  void mcpServer.stop();
  // #345: close-to-tray prevents this from firing while resident; when the
  // user disabled it, keep the historical behavior (quit on Win/Linux).
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', (event) => {
  const activeDownloads = releaseDownloader ? releaseDownloader.getActiveDownloadCount() : 0;
  if (activeDownloads > 0 && !quitConfirmedWithActiveDownloads) {
    event.preventDefault();
    if (quitConfirmPromptInFlight) return;
    quitConfirmPromptInFlight = true;
    const labels = getRecoveryLabels(desktopPrefs.language);
    const parentWin = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    const dialogOpts = {
      type: 'warning',
      title: labels.activeDownloadsQuitTitle,
      message: labels.activeDownloadsQuitTitle,
      detail: labels.activeDownloadsQuitMessage.replace('{count}', String(activeDownloads)),
      buttons: [labels.activeDownloadsKeepRunning, labels.activeDownloadsAbortAndQuit],
      defaultId: 0,
      cancelId: 0,
    };
    const promptPromise = parentWin
      ? dialog.showMessageBox(parentWin, dialogOpts)
      : dialog.showMessageBox(dialogOpts);
    void promptPromise
      .then(({ response }) => {
        if (response === 1) {
          quitConfirmedWithActiveDownloads = true;
          app.quit();
        }
      })
      .catch(() => {})
      .finally(() => {
        quitConfirmPromptInFlight = false;
      });
    return;
  }

  // Allow the real quit path to bypass the close-to-tray interceptor.
  isQuitting = true;
  windowStateTracker?.flush();
  stopReleaseMonitorScheduler();
  stopForkMonitorScheduler();
  forkMonitorState.githubToken = '';
  if (releaseDownloader) {
    releaseDownloader.dispose();
  }
});

let pluginShutdownStarted = false;
app.on('will-quit', (event) => {
  if (pluginManager && !pluginShutdownStarted) {
    // plugin storage writes are asynchronous now: prevent the default quit until
    // the manager has flushed pending snapshots, then run the quit path again.
    pluginShutdownStarted = true;
    event.preventDefault();
    void Promise.resolve()
      .then(() => pluginManager.shutdown())
      .catch(() => {})
      .finally(() => app.quit());
    return;
  }
  globalShortcut.unregisterAll();
  destroyTray();
  void mcpServer.stop();
  try {
    localVectorStoreManager?.closeAll();
  } catch {
    /* quit must never be blocked by local vector store cleanup */
  }
  try {
    onnxRuntimeManager?.dispose();
  } catch {
    /* quit must never be blocked by ONNX worker cleanup */
  }
  try {
    proxyDispatcher.close();
  } catch {
    /* quit must never be blocked by proxy cleanup */
  }
  // Synchronous final drain: flushes pending aggregation windows and any
  // queued async writes via appendFileSync so the quit path never loses tail
  // logs or hangs on async I/O.
  try {
    diagLog.flushSync();
  } catch {
    /* quit must never be blocked by diagnostics */
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});
