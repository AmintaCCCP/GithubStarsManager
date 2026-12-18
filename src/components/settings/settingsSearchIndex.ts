import type { TranslateFn } from '../../i18n/useT';
import type {
  ConsolidatedSettingsSectionId,
  SettingsSubTabId,
} from '../../utils/webHashRoute';
import type { DataManagementSubSection } from './data-management/types';

export interface SettingsSearchEntry {
  id: string;
  section: ConsolidatedSettingsSectionId;
  subTab?: SettingsSubTabId;
  dataSubSection?: DataManagementSubSection;
  title: string;
  sectionLabel: string;
  subTabLabel?: string;
  keywords: string[];
}

interface BuildSearchIndexParams {
  t: TranslateFn;
  showNetwork: boolean;
  showMcp: boolean;
  showPlugins: boolean;
}

export function buildSettingsSearchIndex({
  t,
  showNetwork,
  showMcp,
  showPlugins,
}: BuildSearchIndexParams): SettingsSearchEntry[] {
  const generalLabel = t('settingsPanel.general');
  const appearanceLabel = t('settingsPanel.appearance');
  const starSyncLabel = t('settingsPanel.star-sync');
  const aiSearchLabel = t('settingsPanel.ai-search');
  const syncDataLabel = t('settingsPanel.sync-data');
  const workspaceLabel = t('settingsPanel.workspace');
  const diagnosticsLabel = t('settingsPanel.diagnostics');
  const extensionsLabel = t('settingsPanel.extensions');

  const entries: SettingsSearchEntry[] = [
    // General
    {
      id: 'general-token',
      section: 'general',
      title: t('generalPanel.github-token'),
      sectionLabel: generalLabel,
      keywords: ['token', 'pat', 'github', 'auth', 'access', 'credential', '令牌'],
    },
    {
      id: 'general-updates',
      section: 'general',
      title: t('generalPanel.check-for-updates'),
      sectionLabel: generalLabel,
      keywords: ['update', 'version', 'upgrade', 'auto', '更新', '版本'],
    },
    {
      id: 'general-contact',
      section: 'general',
      title: t('generalPanel.contact-information'),
      sectionLabel: generalLabel,
      keywords: ['contact', 'twitter', 'github', 'support', 'feedback', '联系'],
    },
    // Appearance
    {
      id: 'appearance-theme',
      section: 'appearance',
      title: appearanceLabel,
      sectionLabel: appearanceLabel,
      keywords: ['theme', 'dark', 'light', 'font', 'language', 'locale', 'card', '外观', '主题', '字体', '语言'],
    },
    // Star Sync
    {
      id: 'star-sync',
      section: 'starSync',
      title: starSyncLabel,
      sectionLabel: starSyncLabel,
      keywords: ['star', 'sync', 'auto', 'interval', 'schedule', '星标', '同步'],
    },
    // AI & Search
    {
      id: 'ai-config',
      section: 'aiSearch',
      subTab: 'ai',
      title: t('settingsPanel.ai-config'),
      sectionLabel: aiSearchLabel,
      subTabLabel: t('settingsPanel.ai-config'),
      keywords: ['ai', 'llm', 'openai', 'model', 'api', 'key', 'prompt', 'analysis', '配置', '模型'],
    },
    {
      id: 'vector-search',
      section: 'aiSearch',
      subTab: 'vectorSearch',
      title: t('settingsPanel.vector-search'),
      sectionLabel: aiSearchLabel,
      subTabLabel: t('settingsPanel.vector-search'),
      keywords: ['vector', 'search', 'semantic', 'embedding', 'index', '向量', '搜索', '索引'],
    },
    // Sync & Data
    {
      id: 'sync-webdav',
      section: 'syncData',
      subTab: 'webdav',
      title: t('settingsPanel.webdav'),
      sectionLabel: syncDataLabel,
      subTabLabel: t('settingsPanel.webdav'),
      keywords: ['webdav', 'cloud', 'sync', 'remote', 'server', '云同步'],
    },
    {
      id: 'sync-backup',
      section: 'syncData',
      subTab: 'backup',
      title: t('settingsPanel.backup'),
      sectionLabel: syncDataLabel,
      subTabLabel: t('settingsPanel.backup'),
      keywords: ['backup', 'restore', 'snapshot', '备份', '恢复'],
    },
    {
      id: 'sync-backend',
      section: 'syncData',
      subTab: 'backend',
      title: t('settingsPanel.backend'),
      sectionLabel: syncDataLabel,
      subTabLabel: t('settingsPanel.backend'),
      keywords: ['backend', 'server', 'self-hosted', 'docker', 'api', '后端'],
    },
    {
      id: 'data-export-import',
      section: 'syncData',
      subTab: 'data',
      dataSubSection: 'backup',
      title: t('dataManagementPanel.data-export-import'),
      sectionLabel: syncDataLabel,
      subTabLabel: t('settingsPanel.data-management'),
      keywords: ['export', 'import', 'json', 'backup', 'data', '导出', '导入', '备份'],
    },
    {
      id: 'data-cache-cleanup',
      section: 'syncData',
      subTab: 'data',
      dataSubSection: 'cache',
      title: t('dataManagementPanel.subtab-cache'),
      sectionLabel: syncDataLabel,
      subTabLabel: t('settingsPanel.data-management'),
      keywords: ['cache', 'clean', 'cleanup', 'history', 'summary', '缓存', '清理'],
    },
    {
      id: 'data-feed-storage',
      section: 'syncData',
      subTab: 'data',
      dataSubSection: 'storage',
      title: t('dataManagementPanel.subtab-storage'),
      sectionLabel: syncDataLabel,
      subTabLabel: t('settingsPanel.data-management'),
      keywords: ['storage', 'feed', 'discovery', 'subscription', 'delete', '存储', '删除'],
    },
    {
      id: 'data-destructive-reset',
      section: 'syncData',
      subTab: 'data',
      dataSubSection: 'reset',
      title: t('dataManagementPanel.subtab-reset'),
      sectionLabel: syncDataLabel,
      subTabLabel: t('settingsPanel.data-management'),
      keywords: ['reset', 'danger', 'wipe', 'delete all', 'clear', '重置', '清空', '危险'],
    },
    // Workspace
    {
      id: 'workspace-categories',
      section: 'workspace',
      subTab: 'category',
      title: t('settingsPanel.categories'),
      sectionLabel: workspaceLabel,
      subTabLabel: t('settingsPanel.categories'),
      keywords: ['category', 'categories', 'folder', 'tag', 'group', '分类', '标签'],
    },
    {
      id: 'workspace-menu',
      section: 'workspace',
      subTab: 'menu',
      title: t('settingsPanel.menu'),
      sectionLabel: workspaceLabel,
      subTabLabel: t('settingsPanel.menu'),
      keywords: ['menu', 'navigation', 'nav', 'sidebar', 'tabs', '菜单', '导航'],
    },
    // Diagnostics
    {
      id: 'diagnostics-logs',
      section: 'diagnostics',
      subTab: 'logs',
      title: t('settingsPanel.diagnostic-logs'),
      sectionLabel: diagnosticsLabel,
      subTabLabel: t('settingsPanel.diagnostic-logs'),
      keywords: ['log', 'logs', 'diagnostic', 'debug', 'error', '日志', '诊断'],
    },
  ];

  if (showNetwork) {
    entries.push({
      id: 'diagnostics-network',
      section: 'diagnostics',
      subTab: 'network',
      title: t('settingsPanel.network'),
      sectionLabel: diagnosticsLabel,
      subTabLabel: t('settingsPanel.network'),
      keywords: ['network', 'proxy', 'http', 'socks', 'rpc', 'download', '网络', '代理'],
    });
  }

  if (showMcp) {
    entries.push({
      id: 'extensions-mcp',
      section: 'extensions',
      subTab: 'mcp',
      title: t('settingsPanel.mcp-server'),
      sectionLabel: extensionsLabel,
      subTabLabel: t('settingsPanel.mcp-server'),
      keywords: ['mcp', 'server', 'claude', 'cursor', 'protocol', '服务'],
    });
  }

  if (showPlugins) {
    entries.push({
      id: 'extensions-plugins',
      section: 'extensions',
      subTab: 'plugins',
      title: t('settingsPanel.plugins'),
      sectionLabel: extensionsLabel,
      subTabLabel: t('settingsPanel.plugins'),
      keywords: ['plugin', 'plugins', 'extension', 'marketplace', 'addon', '插件', '扩展'],
    });
  }

  return entries;
}

export function filterSettingsSearchEntries(
  entries: SettingsSearchEntry[],
  rawQuery: string,
): SettingsSearchEntry[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [];
  const tokens = query.split(/\s+/).filter(Boolean);

  return entries.filter((entry) => {
    const haystack = [
      entry.title,
      entry.sectionLabel,
      entry.subTabLabel ?? '',
      ...entry.keywords,
    ]
      .join(' ')
      .toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}
