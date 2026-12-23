import type { AppState } from '../types';

export type AppView = AppState['currentView'];

export const VALID_SETTINGS_TABS = [
  'general',
  'appearance',
  'starSync',
  'aiSearch',
  'syncData',
  'workspace',
  'diagnostics',
  'extensions',
  'ai',
  'webdav',
  'backup',
  'backend',
  'category',
  'menu',
  'data',
  'logs',
  'network',
  'vectorSearch',
  'mcp',
  'plugins',
] as const;

export type SettingsTabId = (typeof VALID_SETTINGS_TABS)[number];

export const CONSOLIDATED_SETTINGS_SECTIONS = [
  'general',
  'appearance',
  'syncData',
  'aiSearch',
  'workspace',
  'webdav',
  'network',
  'diagnostics',
  'extensions',
] as const;

export type ConsolidatedSettingsSectionId = (typeof CONSOLIDATED_SETTINGS_SECTIONS)[number];

export const ADVANCED_SETTINGS_SECTIONS: ReadonlySet<ConsolidatedSettingsSectionId> = new Set<ConsolidatedSettingsSectionId>([
  'webdav',
  'network',
  'diagnostics',
  'extensions',
]);

export type SettingsSubTabId =
  | 'starSync'
  | 'backup'
  | 'data'
  | 'ai'
  | 'vectorSearch'
  | 'category'
  | 'menu'
  | 'webdav'
  | 'backend'
  | 'mcp'
  | 'plugins';

export interface ResolvedSettingsTabTarget {
  section: ConsolidatedSettingsSectionId;
  subTab?: SettingsSubTabId;
}

const LEGACY_TAB_TARGETS: Record<SettingsTabId, ResolvedSettingsTabTarget> = {
  general: { section: 'general' },
  appearance: { section: 'appearance' },
  syncData: { section: 'syncData', subTab: 'starSync' },
  starSync: { section: 'syncData', subTab: 'starSync' },
  backup: { section: 'syncData', subTab: 'backup' },
  data: { section: 'syncData', subTab: 'data' },
  aiSearch: { section: 'aiSearch', subTab: 'ai' },
  ai: { section: 'aiSearch', subTab: 'ai' },
  vectorSearch: { section: 'aiSearch', subTab: 'vectorSearch' },
  workspace: { section: 'workspace', subTab: 'category' },
  category: { section: 'workspace', subTab: 'category' },
  menu: { section: 'workspace', subTab: 'menu' },
  webdav: { section: 'webdav', subTab: 'webdav' },
  backend: { section: 'webdav', subTab: 'backend' },
  diagnostics: { section: 'diagnostics' },
  logs: { section: 'diagnostics' },
  network: { section: 'network' },
  extensions: { section: 'extensions', subTab: 'mcp' },
  mcp: { section: 'extensions', subTab: 'mcp' },
  plugins: { section: 'extensions', subTab: 'plugins' },
};

/**
 * Maps any consolidated section ID or legacy settings tab ID to its
 * consolidated parent section and optional active sub-section.
 */
export const resolveSettingsTabTarget = (
  tabId: SettingsTabId | null | undefined,
): ResolvedSettingsTabTarget => {
  if (!tabId) return { section: 'general' };
  return LEGACY_TAB_TARGETS[tabId] ?? { section: 'general' };
};

const VALID_SETTINGS_TAB_SET: ReadonlySet<string> = new Set(VALID_SETTINGS_TABS);

export const VIEW_TO_HASH_SLUG: Record<AppView, string> = {
  repositories: 'repos',
  gists: 'gists',
  releases: 'releases',
  forks: 'forks',
  subscription: 'discovery',
  settings: 'settings',
};

const HASH_SLUG_TO_VIEW: ReadonlyMap<string, AppView> = new Map<string, AppView>([
  ['repos', 'repositories'],
  ['repositories', 'repositories'],
  ['gists', 'gists'],
  ['releases', 'releases'],
  ['forks', 'forks'],
  ['discovery', 'subscription'],
  ['subscription', 'subscription'],
  ['settings', 'settings'],
]);

export interface WebHashRoute {
  view: AppView;
  category?: string;
  settingsTab?: SettingsTabId;
}

export const isValidSettingsTab = (value: string | null | undefined): value is SettingsTabId => (
  typeof value === 'string' && VALID_SETTINGS_TAB_SET.has(value)
);

/**
 * 解析形如 `#/releases`、`#/repos?category=ai`、`#/settings?tab=ai` 的 Hash 路由。
 * 无法识别或空 hash 时返回 null，避免污染应用初始状态。
 */
export const parseWebHashRoute = (rawHash: string): WebHashRoute | null => {
  if (!rawHash || !rawHash.startsWith('#')) return null;
  const withoutHash = rawHash.slice(1);
  if (!withoutHash) return null;

  const queryIndex = withoutHash.indexOf('?');
  const rawPath = queryIndex >= 0 ? withoutHash.slice(0, queryIndex) : withoutHash;
  const rawQuery = queryIndex >= 0 ? withoutHash.slice(queryIndex + 1) : '';

  const normalizedPath = rawPath.replace(/^\/+|\/+$/g, '').toLowerCase();
  if (!normalizedPath) return null;

  // 仅取一级路径段，忽略多余尾段
  const [slug] = normalizedPath.split('/');
  const view = HASH_SLUG_TO_VIEW.get(slug);
  if (!view) return null;

  const params = new URLSearchParams(rawQuery);
  const route: WebHashRoute = { view };

  if (view === 'repositories') {
    const category = params.get('category')?.trim();
    if (category && category !== 'all') {
      route.category = category;
    }
  } else if (view === 'settings') {
    const tab = params.get('tab')?.trim();
    if (isValidSettingsTab(tab) && tab !== 'general') {
      route.settingsTab = tab;
    }
  }

  return route;
};

/**
 * 将视图与可选轻量二级状态序列化为标准 Hash 路径（默认参数自动省略以保持 URL 简洁）。
 */
export const formatWebHashRoute = (route: WebHashRoute): string => {
  const slug = VIEW_TO_HASH_SLUG[route.view] ?? 'repos';
  const params = new URLSearchParams();

  if (route.view === 'repositories' && route.category && route.category !== 'all') {
    params.set('category', route.category);
  } else if (route.view === 'settings' && route.settingsTab && route.settingsTab !== 'general') {
    params.set('tab', route.settingsTab);
  }

  const query = params.toString();
  return query ? `#/${slug}?${query}` : `#/${slug}`;
};
