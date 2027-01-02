import type { ProxyConfig, Category, EmbeddingConfig, McpServiceConfig } from '../types';
import type { ImportSource } from '../types/repositoryImport';
import type { ElectronPluginAPI } from '../plugins/types';
import type { LogEntry } from './logger';
import { ACTIVE_PROFILE_ID } from './profileStorage';

/** Alias of persisted MCP prefs — keep identical to McpServiceConfig to avoid drift. */
export type McpLocalConfig = McpServiceConfig;

/** Renderer → main diagnostics payload; entries are already sanitized. */
export interface DiagnosticsIpcPayload {
  /** Renderer debug flag piggybacked so main-process capture level follows the same switch. */
  debugMode: boolean;
  entries: LogEntry[];
}

/** Network/time window options for reading the main-process journal. */
export interface DiagnosticsReadOptions {
  since?: string;
  limit?: number;
}

export interface DiagnosticsReadResult {
  success: boolean;
  main: LogEntry[];
  plugins: LogEntry[];
  error?: string;
}

export interface DiagnosticsExportPayload {
  /** null = all history; otherwise hours back (1..168). */
  windowHours: number | null;
  frontendLogs: LogEntry[];
  backendLogs: LogEntry[];
  networkEntries: LogEntry[];
  environment?: Record<string, unknown>;
  sanitizationNote?: string;
}

export interface DiagnosticsExportResult {
  success: boolean;
  canceled?: boolean;
  filePath?: string;
  error?: string;
}

export type DesktopDiagnosticsScope = 'main' | 'plugins';

export interface DiagnosticsClearOptions {
  scopes?: DesktopDiagnosticsScope[];
}

export interface DiagnosticsClearResult {
  success: boolean;
  cleared?: DesktopDiagnosticsScope[];
  error?: string;
}

export interface DiagnosticsElectronAPI {
  append: (
    payload: DiagnosticsIpcPayload,
  ) => Promise<{ success: boolean; accepted?: number; error?: string }>;
  /** One-way send (ipcRenderer.send) used on pagehide/beforeunload. */
  flush: (payload: DiagnosticsIpcPayload) => void;
  read: (options?: DiagnosticsReadOptions) => Promise<DiagnosticsReadResult>;
  clear?: (options?: DiagnosticsClearOptions) => Promise<DiagnosticsClearResult>;
  exportBundle: (payload: DiagnosticsExportPayload) => Promise<DiagnosticsExportResult>;
}

/** Secrets stay in main-process memory only (IPC snapshot); not written to disk by MCP server. */
export interface McpVectorRuntimeConfig {
  enabled: boolean;
  workerUrl: string;
  authToken: string;
  searchThreshold?: number;
  searchTopK?: number;
  embedding: Pick<
    EmbeddingConfig,
    'apiType' | 'baseUrl' | 'apiKey' | 'model' | 'dimensions'
  > | null;
}

export interface McpSnapshotRepository {
  id: number;
  name: string;
  full_name: string;
  html_url: string;
  description: string | null;
  language: string | null;
  stargazers_count: number;
  forks_count: number;
  forks: number;
  open_issues_count?: number;
  default_branch?: string;
  topics: string[];
  license?: string | null;
  created_at: string;
  updated_at: string;
  pushed_at: string;
  starred_at?: string;
  archived?: boolean;
  disabled?: boolean;
  fork?: boolean;
  is_template?: boolean;
  has_fetched_releases?: boolean;
  ai_summary?: string;
  ai_tags?: string[];
  ai_platforms?: string[];
  analyzed_at?: string;
  analysis_failed?: boolean;
  subscribed_to_releases?: boolean;
  custom_description?: string;
  custom_tags?: string[];
  custom_category?: string;
  category_locked?: boolean;
}

export interface McpSnapshotRelease {
  id: number;
  repo_id: number;
  tag_name: string;
  name: string | null;
  html_url: string;
  published_at: string;
  prerelease?: boolean;
  draft?: boolean;
}

export interface McpDataSnapshot {
  repositories: McpSnapshotRepository[];
  customCategories: Category[];
  releases: McpSnapshotRelease[];
  vectorSearchConfig: McpVectorRuntimeConfig;
  snapshotAt: string;
}

export interface McpDataSnapshotPatch {
  upsertRepositories?: McpSnapshotRepository[];
  removeRepositoryIds?: number[];
  repositoryOrder?: number[];
  upsertReleases?: McpSnapshotRelease[];
  removeReleaseIds?: number[];
  releaseOrder?: number[];
  customCategories?: Category[];
  vectorSearchConfig?: McpVectorRuntimeConfig;
  snapshotAt: string;
}

export interface McpPatchSnapshotResult {
  success: boolean;
  needsFullSync?: boolean;
  error?: string;
}

export interface McpElectronAPI {
  setConfig: (config: McpLocalConfig) => Promise<{ success: boolean; error?: string }>;
  pushSnapshot: (snapshot: McpDataSnapshot) => Promise<{ success: boolean }>;
  patchSnapshot?: (patch: McpDataSnapshotPatch) => Promise<McpPatchSnapshotResult>;
  start: () => Promise<{ success: boolean; error?: string; url?: string }>;
  stop: () => Promise<{ success: boolean }>;
  detectClients?: () => Promise<{
    ok: boolean;
    clients: import('../types/electron-desktop-extensions').ElectronMcpClientInfo[];
    bridgePath?: string;
    bridgeRuntime?: import('../types/electron-desktop-extensions').ElectronMcpBridgeRuntimeInfo;
    error?: string;
  }>;
  previewClientConfig?: (
    clientId: string,
  ) => Promise<import('../types/electron-desktop-extensions').ElectronMcpConfigPreview>;
  applyClientConfig?: (clientId: string) => Promise<{
    ok: boolean;
    clientId?: string;
    configPath?: string;
    backupPath?: string | null;
    errorCode?: string;
    error?: string;
  }>;
  testBridgeConnection?: () => Promise<
    import('../types/electron-desktop-extensions').ElectronMcpBridgeTestResult
  >;
  openClientConfigDir?: (
    dirPath: string,
  ) => Promise<{ ok: boolean; errorCode?: string; error?: string }>;
}

export const DEFAULT_GLOBAL_QUICK_SEARCH_SHORTCUT = 'CommandOrControl+Shift+K';

/** Desktop client prefs: auto-launch + tray behavior (#345) + global quick search. Electron only. */
export interface DesktopPrefs {
  autoLaunch: boolean;
  closeToTray: boolean;
  minimizeToTray: boolean;
  language?: string;
  globalQuickSearchEnabled?: boolean;
  globalQuickSearchShortcut?: string;
  clipboardFocusDetectEnabled?: boolean;
}

export interface GlobalQuickSearchStatus {
  enabled: boolean;
  shortcut: string;
  registered: boolean;
  errorCode: string | null;
}

export interface GlobalQuickSearchUpdatePayload {
  enabled?: boolean;
  shortcut?: string;
}

export type DesktopPrefsResult = {
  success: boolean;
  prefs?: DesktopPrefs;
  status?: GlobalQuickSearchStatus;
  code?: string;
  error?: string;
};

export interface OpenCommandPaletteEvent {
  source?: 'shortcut' | 'tray' | string;
  triggeredAt?: number;
}

export type LocaleBundleTier = 'core' | 'deferred';

export type LocaleBundleReadResult = {
  success: boolean;
  bundle?: Record<string, Record<string, unknown>>;
  error?: string;
};

export interface DeepLinkResultNotification {
  title: string;
  body: string;
}

export type DeepLinkErrorCode =
  | 'invalid-url'
  | 'unsupported-action'
  | 'missing-repo'
  | 'invalid-repo'
  | 'invalid-star-param'
  | 'missing-content'
  | 'invalid-content'
  | 'content-too-large';

export interface DeepLinkAddRepoEvent {
  id: string;
  ok: true;
  action: 'add-repo';
  repositoryFullName: string;
  repoUrl: string;
  star: boolean;
  receivedAt: string;
}

export interface DeepLinkBatchStarEvent {
  id: string;
  ok: true;
  action: 'batch-star';
  content: string;
  receivedAt: string;
}

export interface DeepLinkSaveSnippetEvent {
  id: string;
  ok: true;
  action: 'save-snippet';
  gistUrl: string | null;
  gistId: string | null;
  title: string;
  filename: string;
  content: string;
  isPublic: boolean;
  receivedAt: string;
}

export interface DeepLinkWatchReleaseEvent {
  id: string;
  ok: true;
  action: 'watch-release';
  repositoryFullName: string;
  repoUrl: string;
  receivedAt: string;
}

export interface DeepLinkOpenRepoEvent {
  id: string;
  ok: true;
  action: 'open-repo';
  repositoryFullName: string;
  repoUrl: string;
  receivedAt: string;
}

export interface DeepLinkErrorEvent {
  id: string;
  ok: false;
  errorCode: DeepLinkErrorCode;
  receivedAt: string;
}

export type DeepLinkEvent =
  | DeepLinkAddRepoEvent
  | DeepLinkBatchStarEvent
  | DeepLinkSaveSnippetEvent
  | DeepLinkWatchReleaseEvent
  | DeepLinkOpenRepoEvent
  | DeepLinkErrorEvent;

export type ClipboardDetectedLinkEvent =
  | {
      id: string;
      source: Extract<ImportSource, 'clipboard'>;
      kind: 'repo';
      repositoryFullName: string;
      repoUrl: string;
      normalizedUrl: string;
      displayLabel: string;
      isReleaseUrl?: boolean;
      contentHash: string;
      detectedAt: string;
    }
  | {
      id: string;
      source: Extract<ImportSource, 'clipboard'>;
      kind: 'gist';
      gistId: string;
      gistUrl: string;
      normalizedUrl: string;
      displayLabel: string;
      contentHash: string;
      detectedAt: string;
    };

export interface DeepLinkElectronAPI {
  consumePending: () => Promise<DeepLinkEvent[]>;
  onOpen: (listener: (event: DeepLinkEvent) => void) => () => void;
  notifyResult: (payload: DeepLinkResultNotification) => Promise<{ success: boolean }>;
}

export interface WatchInboxNotificationPayload {
  title: string;
  body: string;
  threadId?: string | null;
}

export interface WatchInboxOpenThreadEvent {
  threadId: string | null;
}

export interface WatchInboxElectronAPI {
  notify: (
    payload: WatchInboxNotificationPayload,
  ) => Promise<{ shown: boolean; reason?: string; error?: string }>;
  onOpenThread: (listener: (event: WatchInboxOpenThreadEvent) => void) => () => void;
}

export interface DesktopElectronAPI {
  getPrefs: () => Promise<DesktopPrefs>;
  setAutoLaunch: (enabled: boolean) => Promise<DesktopPrefsResult>;
  setCloseToTray: (enabled: boolean) => Promise<DesktopPrefsResult>;
  setMinimizeToTray: (enabled: boolean) => Promise<DesktopPrefsResult>;
  setLanguage: (language: string) => Promise<DesktopPrefsResult>;
  setGlobalQuickSearch?: (payload: GlobalQuickSearchUpdatePayload) => Promise<DesktopPrefsResult>;
  getGlobalQuickSearchStatus?: () => Promise<GlobalQuickSearchStatus>;
  setClipboardFocusDetect?: (enabled: boolean) => Promise<DesktopPrefsResult>;
  onClipboardLinkDetected?: (listener: (payload: ClipboardDetectedLinkEvent) => void) => () => void;
  onOpenCommandPalette?: (listener: (payload?: OpenCommandPaletteEvent) => void) => () => void;
  readLocaleBundle?: (language: string, tier: LocaleBundleTier) => Promise<LocaleBundleReadResult>;
  show: () => Promise<{ success: boolean }>;
}

export interface PluginExporterBundleFile {
  relativePath: string;
  content: string;
}

export type PluginExporterUnstarredPolicy = 'none' | 'mark-unstarred' | 'move-archived';

export interface PluginExporterBundleSaveOptions {
  exporterKey?: string;
  targetDir?: string;
  promptForDirectory?: boolean;
  unstarredPolicy?: PluginExporterUnstarredPolicy;
}

export type PluginExporterBundleSaveResult =
  | {
      success: true;
      targetDir: string;
      fileCount: number;
      createdCount?: number;
      updatedCount?: number;
      skippedCount?: number;
      archivedCount?: number;
      movedCount?: number;
      totalBytes: number;
    }
  | {
      success: false;
      canceled?: boolean;
      error?: { code: string; message: string };
    };

export type PluginExporterSelectDirectoryResult =
  | { success: true; targetDir: string }
  | { success: false; canceled?: boolean; error?: { code: string; message: string } };

interface ElectronAPI {
  setProxy: (config: ProxyConfig) => Promise<{ success: boolean }>;
  testProxy: (config: ProxyConfig) => Promise<{ success: boolean; error?: string }>;
  /** X 推文频道：主进程代抓 x.com 未登录主页 HTML（绕开渲染进程 CORS） */
  xFetchTimeline?: (handle: string) => Promise<{ success: boolean; html?: string; error?: string }>;
  /**
   * X 推文频道鉴权路径：主进程代发 x.com GraphQL / 静态资源 GET 请求
   * （带用户的 auth_token/ct0 Cookie 与 Bearer，绕开渲染进程 CORS）
   */
  xFetchGraphQL?: (
    url: string,
    auth: { authToken: string; ct0: string } | null,
  ) => Promise<{ success: boolean; body?: string; error?: string }>;
  /** Telegram 频道：主进程代抓 t.me/s/<name> 公开预览 HTML（可选 before 游标翻历史页） */
  telegramFetchChannel?: (
    channel: string,
    before?: string,
  ) => Promise<{ success: boolean; html?: string; error?: string }>;
  /**
   * WebDAV：主进程代发 DAV 请求（渲染进程 webSecurity 开启且 file:// 源同样受 CORS 约束，
   * 桌面版又不带后端，只能由主进程代发）。响应体以文本原样返回，供上层还原 Response。
   */
  webdavRequest?: (params: {
    url: string;
    method: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  }) => Promise<{
    success: boolean;
    status?: number;
    statusText?: string;
    body?: string;
    contentType?: string;
    error?: string;
    /** 主进程网络栈失败时的最底层错误码（如 ECONNREFUSED / ENOTFOUND / DEPTH_ZERO_SELF_SIGNED_CERT） */
    causeCode?: string;
    /** 最底层错误的原始描述（如 "connect ECONNREFUSED 10.0.0.5:5006"） */
    causeMessage?: string;
    timedOut?: boolean;
  }>;
  xAuth?: {
    save: (
      auth: { authToken: string; ct0: string },
      profileId?: string,
    ) => Promise<{ success: boolean; error?: string }>;
    get: (profileId?: string) => Promise<{ authToken: string; ct0: string } | null>;
    clear: (profileId?: string) => Promise<{ success: boolean; error?: string }>;
  };
  desktop?: DesktopElectronAPI;
  deepLink?: DeepLinkElectronAPI;
  watchInbox?: WatchInboxElectronAPI;
  mcp?: McpElectronAPI;
  localApps?: import('../types/electron-desktop-extensions').ElectronLocalAppsBridge;
  skills?: import('../types/electron-desktop-extensions').ElectronSkillsBridge;
  vectorStore?: import('../types/electron-desktop-extensions').ElectronVectorStoreBridge;
  onnxModels?: import('../types/electron-desktop-extensions').ElectronOnnxModelsBridge;
  /** Diagnostics bridge (desktop only; absent in web builds). */
  diagnostics?: DiagnosticsElectronAPI;
  plugins?: ElectronPluginAPI & {
    saveExporterBundle?: (
      request: {
        files: PluginExporterBundleFile[];
      } & PluginExporterBundleSaveOptions,
    ) => Promise<PluginExporterBundleSaveResult>;
    getRememberedExportDirectory?: (exporterKey: string) => Promise<{ targetDir: string | null }>;
    selectExportDirectory?: (exporterKey?: string) => Promise<PluginExporterSelectDirectoryResult>;
    openExportDirectory?: (
      targetDir: string,
    ) => Promise<{ success: boolean; error?: { code: string; message: string } }>;
    registry?: { load: () => Promise<import('./pluginRegistryService').PluginRegistryLoadResult> };
    marketplace?: import('./pluginMarketplaceService').MarketplaceElectronAPI;
  };
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI;
  }
}

export const isElectron = (): boolean => {
  return typeof window !== 'undefined' && !!window.electronAPI;
};

export const electronProxy = {
  async setProxy(config: ProxyConfig): Promise<void> {
    if (window.electronAPI) {
      await window.electronAPI.setProxy(config);
    }
  },

  async testProxy(config: ProxyConfig): Promise<{ success: boolean; error?: string }> {
    if (!window.electronAPI) {
      return { success: false, error: 'Not running in Electron' };
    }
    return window.electronAPI.testProxy(config);
  },
};

/** X 推文频道：经主进程抓取 x.com 未登录主页 HTML。非桌面环境返回 null。 */
export const fetchXTimelineViaDesktop = async (handle: string): Promise<string | null> => {
  if (!window.electronAPI?.xFetchTimeline) return null;
  const result = await window.electronAPI.xFetchTimeline(handle);
  if (!result.success || typeof result.html !== 'string') {
    throw new Error(result.error || 'desktop x.com fetch failed');
  }
  return result.html;
};

const X_HOME_URL = 'https://x.com/home';
const X_MAIN_JS_PATTERN =
  /^https:\/\/abs\.twimg\.com\/responsive-web\/client-web\/main\.[a-zA-Z0-9_-]+\.js$/;
const X_GRAPHQL_API_PATTERN =
  /^https:\/\/x\.com\/i\/api\/graphql\/[A-Za-z0-9_-]+\/(UserTweets|UserByScreenName)(\?.*)?$/;

export const isAllowedXGraphQLUrl = (url: string): boolean =>
  url === X_HOME_URL || X_MAIN_JS_PATTERN.test(url) || X_GRAPHQL_API_PATTERN.test(url);

/**
 * X 推文频道鉴权路径：经主进程代发 x.com GraphQL / 静态资源请求。非桌面环境返回 null。
 * 限制仅允许 x.com 与 abs.twimg.com 目标，主进程配置 redirect: 'error'
 * 拒绝跨域重定向，防止 Cookie 被转到允许域名之外。
 * auth 为 null 时走主进程免登录 guest 流程（guest token + Chromium 栈），
 * 用作鉴权请求被 x.com 边缘 WAF 403（TLS 指纹拦截）时的降级路径。
 */
export const fetchXGraphQLViaDesktop = async (
  url: string,
  auth: { authToken: string; ct0: string } | null,
): Promise<string | null> => {
  if (typeof url !== 'string' || !isAllowedXGraphQLUrl(url)) {
    throw new Error('invalid url for x.com fetch');
  }
  if (!window.electronAPI?.xFetchGraphQL) return null;
  const result = await window.electronAPI.xFetchGraphQL(url, auth);
  if (!result.success || typeof result.body !== 'string') {
    throw new Error(result.error || 'desktop x.com GraphQL fetch failed');
  }
  return result.body;
};

/** X 鉴权 Cookie 本地安全读取（Electron safeStorage 加密保存在本机，按 profile 隔离）。非桌面环境返回 null。 */
export const loadEncryptedXAuthViaDesktop = async (
  profileId: string = ACTIVE_PROFILE_ID,
): Promise<{ authToken: string; ct0: string } | null> => {
  if (!window.electronAPI?.xAuth?.get) return null;
  try {
    return await window.electronAPI.xAuth.get(profileId);
  } catch {
    return null;
  }
};

/** X 鉴权 Cookie 本地安全写入（Electron safeStorage 加密保存在本机，按 profile 隔离）。 */
export const saveEncryptedXAuthViaDesktop = async (
  auth: { authToken: string; ct0: string },
  profileId: string = ACTIVE_PROFILE_ID,
): Promise<void> => {
  if (!window.electronAPI?.xAuth?.save) return;
  const result = await window.electronAPI.xAuth.save(auth, profileId);
  if (result && !result.success) {
    throw new Error(result.error || 'failed to save X authentication');
  }
};

/** X 鉴权 Cookie 本地安全清理（按 profile 隔离）。 */
export const clearEncryptedXAuthViaDesktop = async (
  profileId: string = ACTIVE_PROFILE_ID,
): Promise<void> => {
  if (!window.electronAPI?.xAuth?.clear) return;
  const result = await window.electronAPI.xAuth.clear(profileId);
  if (result && !result.success) {
    throw new Error(result.error || 'failed to clear X authentication');
  }
};

/** Telegram 频道：经主进程抓取 t.me/s 公开预览 HTML。非桌面环境返回 null。 */
export const fetchTelegramChannelViaDesktop = async (
  channel: string,
  before?: string,
): Promise<string | null> => {
  if (!window.electronAPI?.telegramFetchChannel) return null;
  const result = await window.electronAPI.telegramFetchChannel(channel, before);
  if (!result.success || typeof result.html !== 'string') {
    throw new Error(result.error || 'desktop t.me fetch failed');
  }
  return result.html;
};

/** Default prefs mirror the main-process defaults; used before IPC resolves. */
export const DEFAULT_DESKTOP_PREFS: DesktopPrefs = {
  autoLaunch: false,
  closeToTray: true,
  minimizeToTray: true,
  language: 'zh',
  globalQuickSearchEnabled: true,
  globalQuickSearchShortcut: DEFAULT_GLOBAL_QUICK_SEARCH_SHORTCUT,
  clipboardFocusDetectEnabled: false,
};

/** Desktop (auto-launch + tray + global quick search) bridge. No-op when not in the Electron client. */
export const desktopBridge = {
  isSupported(): boolean {
    return isElectron() && !!window.electronAPI?.desktop;
  },

  async getPrefs(): Promise<DesktopPrefs> {
    if (!window.electronAPI?.desktop) return { ...DEFAULT_DESKTOP_PREFS };
    try {
      const loaded = await window.electronAPI.desktop.getPrefs();
      return { ...DEFAULT_DESKTOP_PREFS, ...loaded };
    } catch {
      return { ...DEFAULT_DESKTOP_PREFS };
    }
  },

  async setAutoLaunch(enabled: boolean): Promise<DesktopPrefsResult> {
    if (!window.electronAPI?.desktop) {
      return { success: false, error: 'Not running in Electron' };
    }
    return window.electronAPI.desktop.setAutoLaunch(enabled);
  },

  async setCloseToTray(enabled: boolean): Promise<DesktopPrefsResult> {
    if (!window.electronAPI?.desktop) {
      return { success: false, error: 'Not running in Electron' };
    }
    return window.electronAPI.desktop.setCloseToTray(enabled);
  },

  async setMinimizeToTray(enabled: boolean): Promise<DesktopPrefsResult> {
    if (!window.electronAPI?.desktop) {
      return { success: false, error: 'Not running in Electron' };
    }
    return window.electronAPI.desktop.setMinimizeToTray(enabled);
  },

  async setLanguage(language: string): Promise<DesktopPrefsResult> {
    if (!window.electronAPI?.desktop?.setLanguage) {
      return { success: false, error: 'Not running in Electron' };
    }
    try {
      return await window.electronAPI.desktop.setLanguage(language);
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  },

  async setGlobalQuickSearch(payload: GlobalQuickSearchUpdatePayload): Promise<DesktopPrefsResult> {
    if (!window.electronAPI?.desktop?.setGlobalQuickSearch) {
      return { success: false, error: 'Not running in Electron' };
    }
    try {
      return await window.electronAPI.desktop.setGlobalQuickSearch(payload);
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  },

  async getGlobalQuickSearchStatus(): Promise<GlobalQuickSearchStatus> {
    if (!window.electronAPI?.desktop?.getGlobalQuickSearchStatus) {
      return {
        enabled: false,
        shortcut: DEFAULT_GLOBAL_QUICK_SEARCH_SHORTCUT,
        registered: false,
        errorCode: null,
      };
    }
    try {
      return await window.electronAPI.desktop.getGlobalQuickSearchStatus();
    } catch {
      return {
        enabled: false,
        shortcut: DEFAULT_GLOBAL_QUICK_SEARCH_SHORTCUT,
        registered: false,
        errorCode: null,
      };
    }
  },

  onOpenCommandPalette(listener: (payload?: OpenCommandPaletteEvent) => void): () => void {
    if (!window.electronAPI?.desktop?.onOpenCommandPalette) {
      return () => {};
    }
    return window.electronAPI.desktop.onOpenCommandPalette(listener);
  },

  async setClipboardFocusDetect(enabled: boolean): Promise<DesktopPrefsResult> {
    if (!window.electronAPI?.desktop?.setClipboardFocusDetect) {
      return { success: false, error: 'Not running in Electron' };
    }
    try {
      return await window.electronAPI.desktop.setClipboardFocusDetect(enabled);
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  },

  onClipboardLinkDetected(listener: (payload: ClipboardDetectedLinkEvent) => void): () => void {
    if (!window.electronAPI?.desktop?.onClipboardLinkDetected) {
      return () => {};
    }
    return window.electronAPI.desktop.onClipboardLinkDetected(listener);
  },

  async readLocaleBundle(
    language: string,
    tier: LocaleBundleTier,
  ): Promise<LocaleBundleReadResult> {
    if (!window.electronAPI?.desktop?.readLocaleBundle) {
      return { success: false, error: 'Not running in Electron' };
    }
    try {
      return await window.electronAPI.desktop.readLocaleBundle(language, tier);
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  },

  async show(): Promise<{ success: boolean }> {
    if (!window.electronAPI?.desktop) {
      return { success: false };
    }
    return window.electronAPI.desktop.show();
  },
};

/** Desktop URL scheme (github-stars-manager://) bridge. No-op outside Electron. */
export const deepLinkBridge = {
  isSupported(): boolean {
    return isElectron() && !!window.electronAPI?.deepLink;
  },

  async consumePending(): Promise<DeepLinkEvent[]> {
    if (!window.electronAPI?.deepLink?.consumePending) {
      return [];
    }
    try {
      const pending = await window.electronAPI.deepLink.consumePending();
      return Array.isArray(pending) ? pending : [];
    } catch {
      return [];
    }
  },

  onOpen(listener: (event: DeepLinkEvent) => void): () => void {
    if (!window.electronAPI?.deepLink?.onOpen) {
      return () => {};
    }
    return window.electronAPI.deepLink.onOpen(listener);
  },

  async notifyResult(payload: DeepLinkResultNotification): Promise<{ success: boolean }> {
    if (!window.electronAPI?.deepLink?.notifyResult) {
      return { success: false };
    }
    try {
      return await window.electronAPI.deepLink.notifyResult(payload);
    } catch {
      return { success: false };
    }
  },
};

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let j = 0; j < 8; j += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Pure zero-dependency PKZIP (STORE, UTF-8 flag 0x0800) archive builder for multi-file exporter bundles.
 */
export function createZipBlob(files: readonly PluginExporterBundleFile[]): Blob {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const [index, file] of files.entries()) {
    const safeSegments = file.relativePath
      .replace(/\\/g, '/')
      .split('/')
      .filter((segment) => segment && segment !== '.' && segment !== '..');
    const normalizedPath = safeSegments.length > 0 ? safeSegments.join('/') : `file-${index + 1}`;
    const nameBytes = encoder.encode(normalizedPath);
    const dataBytes = encoder.encode(file.content);
    const crc = computeCrc32(dataBytes);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const localView = new DataView(localHeader.buffer);
    localView.setUint32(0, 0x04034b50, true); // Local file header signature
    localView.setUint16(4, 20, true); // Version needed to extract (2.0)
    localView.setUint16(6, 0x0800, true); // UTF-8 filename flag
    localView.setUint16(8, 0, true); // Compression method: STORE
    localView.setUint16(10, 0, true); // Mod time
    localView.setUint16(12, 0, true); // Mod date
    localView.setUint32(14, crc, true);
    localView.setUint32(18, dataBytes.length, true);
    localView.setUint32(22, dataBytes.length, true);
    localView.setUint16(26, nameBytes.length, true);
    localView.setUint16(28, 0, true); // Extra field length
    localHeader.set(nameBytes, 30);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const centralView = new DataView(centralHeader.buffer);
    centralView.setUint32(0, 0x02014b50, true); // Central directory file header
    centralView.setUint16(4, 20, true); // Version made by
    centralView.setUint16(6, 20, true); // Version needed
    centralView.setUint16(8, 0x0800, true); // UTF-8 flag
    centralView.setUint16(10, 0, true); // STORE
    centralView.setUint16(12, 0, true);
    centralView.setUint16(14, 0, true);
    centralView.setUint32(16, crc, true);
    centralView.setUint32(20, dataBytes.length, true);
    centralView.setUint32(24, dataBytes.length, true);
    centralView.setUint16(28, nameBytes.length, true);
    centralView.setUint16(30, 0, true);
    centralView.setUint16(32, 0, true);
    centralView.setUint16(34, 0, true);
    centralView.setUint16(36, 0, true);
    centralView.setUint32(38, 0, true);
    centralView.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    localParts.push(localHeader, dataBytes);
    centralParts.push(centralHeader);
    offset += localHeader.length + dataBytes.length;
  }

  let centralSize = 0;
  for (const part of centralParts) {
    centralSize += part.length;
  }

  const eocd = new Uint8Array(22);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, 0x06054b50, true);
  eocdView.setUint16(4, 0, true);
  eocdView.setUint16(6, 0, true);
  eocdView.setUint16(8, files.length, true);
  eocdView.setUint16(10, files.length, true);
  eocdView.setUint32(12, centralSize, true);
  eocdView.setUint32(16, offset, true);
  eocdView.setUint16(20, 0, true);

  const blobParts: BlobPart[] = [
    ...localParts.map((part) => new Uint8Array(part)),
    ...centralParts.map((part) => new Uint8Array(part)),
    new Uint8Array(eocd),
  ];
  return new Blob(blobParts, { type: 'application/zip' });
}

export type PluginExportDeliveryMode = 'directory' | 'zip';

export type PluginExportDeliveryOutcome =
  | {
      status: 'saved-directory';
      targetDir: string;
      fileCount: number;
      createdCount: number;
      updatedCount: number;
      skippedCount: number;
      archivedCount: number;
      movedCount: number;
      totalBytes: number;
    }
  | {
      status: 'downloaded-zip';
      fileName: string;
      fileCount: number;
    }
  | {
      status: 'downloaded-file';
      fileName: string;
    }
  | {
      status: 'canceled';
    }
  | {
      status: 'error';
      errorCode?: string;
      errorMessage?: string;
    };

export const pluginExporterBridge = {
  canWriteDirectory(): boolean {
    return isElectron() && typeof window.electronAPI?.plugins?.saveExporterBundle === 'function';
  },

  async getRememberedExportDirectory(exporterKey: string): Promise<string | null> {
    if (!window.electronAPI?.plugins?.getRememberedExportDirectory) return null;
    try {
      const result = await window.electronAPI.plugins.getRememberedExportDirectory(exporterKey);
      return typeof result?.targetDir === 'string' && result.targetDir.trim()
        ? result.targetDir
        : null;
    } catch {
      return null;
    }
  },

  async selectExportDirectory(exporterKey?: string): Promise<PluginExporterSelectDirectoryResult> {
    if (!window.electronAPI?.plugins?.selectExportDirectory) {
      return {
        success: false,
        error: { code: 'PLUGIN_DESKTOP_ONLY', message: 'Directory export requires desktop client' },
      };
    }
    try {
      return await window.electronAPI.plugins.selectExportDirectory(exporterKey);
    } catch (error) {
      return {
        success: false,
        error: {
          code: 'PLUGIN_EXPORT_WRITE_FAILED',
          message: error instanceof Error ? error.message : String(error),
        },
      };
    }
  },

  async saveExporterBundle(
    files: PluginExporterBundleFile[],
    options?: PluginExporterBundleSaveOptions,
  ): Promise<PluginExporterBundleSaveResult> {
    if (!window.electronAPI?.plugins?.saveExporterBundle) {
      return {
        success: false,
        error: { code: 'PLUGIN_DESKTOP_ONLY', message: 'Directory export requires desktop client' },
      };
    }
    try {
      return await window.electronAPI.plugins.saveExporterBundle({ files, ...options });
    } catch (error) {
      return {
        success: false,
        error: {
          code: 'PLUGIN_EXPORT_WRITE_FAILED',
          message: error instanceof Error ? error.message : String(error),
        },
      };
    }
  },

  async openExportDirectory(targetDir: string): Promise<boolean> {
    if (!window.electronAPI?.plugins?.openExportDirectory) return false;
    try {
      const result = await window.electronAPI.plugins.openExportDirectory(targetDir);
      return Boolean(result?.success);
    } catch {
      return false;
    }
  },
};

function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

function toZipFileName(fileName: string): string {
  const trimmed = fileName.trim();
  if (!trimmed) return 'export-bundle.zip';
  if (trimmed.toLowerCase().endsWith('.zip')) return trimmed;
  const stripped = trimmed.replace(/\.[a-z0-9]{1,10}$/i, '');
  return `${stripped || trimmed}.zip`;
}

/**
 * Unified delivery engine for plugin exporter results:
 * - Multi-file (`result.files` non-empty): supports desktop Vault directory write or ZIP archive download.
 * - Single-file (legacy plugins): falls back to standard single-file download.
 */
export async function deliverPluginExporterResult(
  result: {
    content: string;
    fileName: string;
    mimeType: string;
    files?: PluginExporterBundleFile[];
  },
  mode: PluginExportDeliveryMode = 'zip',
  saveOptions?: PluginExporterBundleSaveOptions,
): Promise<PluginExportDeliveryOutcome> {
  const hasMultiFiles = Array.isArray(result.files) && result.files.length > 0;

  if (hasMultiFiles && result.files) {
    if (mode === 'directory' && pluginExporterBridge.canWriteDirectory()) {
      const saved = await pluginExporterBridge.saveExporterBundle(result.files, saveOptions);
      if (saved.success) {
        return {
          status: 'saved-directory',
          targetDir: saved.targetDir,
          fileCount: saved.fileCount,
          createdCount: saved.createdCount ?? 0,
          updatedCount: saved.updatedCount ?? 0,
          skippedCount: saved.skippedCount ?? 0,
          archivedCount: saved.archivedCount ?? 0,
          movedCount: saved.movedCount ?? 0,
          totalBytes: saved.totalBytes,
        };
      }
      if (saved.canceled) {
        return { status: 'canceled' };
      }
      return {
        status: 'error',
        errorCode: saved.error?.code,
        errorMessage: saved.error?.message,
      };
    }

    const zipName = toZipFileName(result.fileName);
    const zipBlob = createZipBlob(result.files);
    triggerBlobDownload(zipBlob, zipName);
    return {
      status: 'downloaded-zip',
      fileName: zipName,
      fileCount: result.files.length,
    };
  }

  const blob = new Blob([result.content], { type: result.mimeType });
  triggerBlobDownload(blob, result.fileName);
  return {
    status: 'downloaded-file',
    fileName: result.fileName,
  };
}

/** Map structured plugin exporter error codes to localized i18n keys in `plugins` namespace. */
export function resolvePluginExportErrorKey(code?: string): string {
  switch (code) {
    case 'PLUGIN_EXPORT_TOO_MANY_REPOSITORIES':
      return 'plugins:knowledgeBaseExport.error-too-many-repositories';
    case 'PLUGIN_RESULT_TOO_LARGE':
      return 'plugins:knowledgeBaseExport.error-bundle-too-large';
    case 'PLUGIN_NOT_ACTIVE':
      return 'plugins:knowledgeBaseExport.error-plugin-not-active';
    case 'PLUGIN_EXPORTER_NOT_FOUND':
      return 'plugins:knowledgeBaseExport.error-exporter-not-found';
    case 'PLUGIN_EXPORT_UNSAFE_PATH':
      return 'plugins:knowledgeBaseExport.error-unsafe-path';
    case 'PLUGIN_EXPORT_INVALID_DIR':
      return 'plugins:knowledgeBaseExport.error-invalid-directory';
    case 'PLUGIN_EXPORT_WRITE_FAILED':
      return 'plugins:knowledgeBaseExport.error-write-failed';
    case 'PLUGIN_EXPORT_OVERWRITE_BLOCKED':
      return 'plugins:knowledgeBaseExport.error-overwrite-blocked';
    case 'PLUGIN_EXPORT_OPEN_FAILED':
      return 'plugins:knowledgeBaseExport.error-open-directory';
    case 'PLUGIN_EXPORT_BUNDLE_EMPTY':
    case 'PLUGIN_RESULT_INVALID':
    case 'PLUGIN_REQUEST_INVALID':
      return 'plugins:knowledgeBaseExport.error-invalid-payload';
    default:
      return 'plugins:knowledgeBaseExport.export-failed';
  }
}

export async function notifyWatchInboxDesktop(
  payload: WatchInboxNotificationPayload,
): Promise<{ shown: boolean; reason?: string; error?: string }> {
  if (typeof window === 'undefined' || !window.electronAPI?.watchInbox?.notify) {
    return { shown: false, reason: 'unavailable' };
  }
  try {
    return await window.electronAPI.watchInbox.notify(payload);
  } catch (err) {
    return {
      shown: false,
      reason: 'error',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function subscribeWatchInboxOpenThread(
  listener: (event: WatchInboxOpenThreadEvent) => void,
): () => void {
  if (typeof window === 'undefined' || !window.electronAPI?.watchInbox?.onOpenThread) {
    return () => {};
  }
  return window.electronAPI.watchInbox.onOpenThread(listener);
}
