import type { ProxyConfig, Category, EmbeddingConfig, McpServiceConfig } from '../types';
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
}

/** Desktop client prefs: auto-launch + tray behavior (#345). Electron only. */
export interface DesktopPrefs {
  autoLaunch: boolean;
  closeToTray: boolean;
  minimizeToTray: boolean;
  language?: string;
}

export type DesktopPrefsResult = { success: boolean; prefs?: DesktopPrefs; error?: string };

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

export interface DeepLinkErrorEvent {
  id: string;
  ok: false;
  errorCode: DeepLinkErrorCode;
  receivedAt: string;
}

export type DeepLinkEvent = DeepLinkAddRepoEvent | DeepLinkBatchStarEvent | DeepLinkErrorEvent;

export interface DeepLinkElectronAPI {
  consumePending: () => Promise<DeepLinkEvent[]>;
  onOpen: (listener: (event: DeepLinkEvent) => void) => () => void;
  notifyResult: (payload: DeepLinkResultNotification) => Promise<{ success: boolean }>;
}

export interface DesktopElectronAPI {
  getPrefs: () => Promise<DesktopPrefs>;
  setAutoLaunch: (enabled: boolean) => Promise<DesktopPrefsResult>;
  setCloseToTray: (enabled: boolean) => Promise<DesktopPrefsResult>;
  setMinimizeToTray: (enabled: boolean) => Promise<DesktopPrefsResult>;
  setLanguage: (language: string) => Promise<DesktopPrefsResult>;
  readLocaleBundle?: (language: string, tier: LocaleBundleTier) => Promise<LocaleBundleReadResult>;
  show: () => Promise<{ success: boolean }>;
}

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
  mcp?: McpElectronAPI;
  /** Diagnostics bridge (desktop only; absent in web builds). */
  diagnostics?: DiagnosticsElectronAPI;
  plugins?: ElectronPluginAPI & {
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
};

/** Desktop (auto-launch + tray) bridge. No-op when not in the Electron client. */
export const desktopBridge = {
  isSupported(): boolean {
    return isElectron() && !!window.electronAPI?.desktop;
  },

  async getPrefs(): Promise<DesktopPrefs> {
    if (!window.electronAPI?.desktop) return { ...DEFAULT_DESKTOP_PREFS };
    try {
      return await window.electronAPI.desktop.getPrefs();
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
