import type { TranslateFn } from '../../i18n/useT';
import type { ConsolidatedSettingsSectionId, SettingsSubTabId } from '../../utils/webHashRoute';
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
  const syncBackupLabel = t('settingsPanel.sync-backup');
  const aiSearchLabel = t('settingsPanel.ai-search');
  const workspaceLabel = t('settingsPanel.workspace');
  const webdavBackendLabel = t('settingsPanel.webdav-backend');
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
      keywords: [
        'theme',
        'dark',
        'light',
        'preset',
        'font',
        'language',
        'locale',
        'card',
        '外观',
        '主题',
        '预设',
        '字体',
        '语言',
        '卡片',
      ],
    },
    {
      id: 'appearance-fine-tune',
      section: 'appearance',
      title: t('themeSettingsCard.fine-tune-appearance'),
      sectionLabel: appearanceLabel,
      keywords: [
        'fine-tune',
        'preset',
        'color',
        'accent',
        'background',
        'surface',
        'border',
        'radius',
        'density',
        'shadow',
        'motion',
        'animation',
        '微调',
        '预设',
        '颜色',
        '配色',
        '密度',
        '圆角',
        '阴影',
        '动效',
      ],
    },
    {
      id: 'appearance-card-fields',
      section: 'appearance',
      title: t('themeSettingsCard.card-fields'),
      sectionLabel: appearanceLabel,
      keywords: [
        'card',
        'fields',
        'display',
        'description',
        'tags',
        'language',
        'stars',
        'license',
        '卡片',
        '字段',
        '显示',
      ],
    },
    {
      id: 'appearance-card-actions',
      section: 'appearance',
      title: t('themeSettingsCard.card-actions'),
      sectionLabel: appearanceLabel,
      keywords: [
        'card',
        'quick',
        'action',
        'actions',
        'shortcut',
        'button',
        'order',
        '卡片',
        '快捷',
        '操作',
        '按钮',
      ],
    },
    // Sync & Backup
    {
      id: 'star-sync',
      section: 'syncData',
      subTab: 'starSync',
      title: t('settingsPanel.github-sync'),
      sectionLabel: syncBackupLabel,
      subTabLabel: t('settingsPanel.github-sync'),
      keywords: ['star', 'sync', 'github', 'lists', 'auto', 'interval', 'schedule', '星标', '同步'],
    },
    {
      id: 'sync-backup',
      section: 'syncData',
      subTab: 'backup',
      title: t('settingsPanel.backup-export'),
      sectionLabel: syncBackupLabel,
      subTabLabel: t('settingsPanel.backup-export'),
      keywords: [
        'backup',
        'restore',
        'snapshot',
        'export',
        'import',
        'json',
        'data',
        '备份',
        '恢复',
        '导出',
        '导入',
      ],
    },
    {
      id: 'data-cache-cleanup',
      section: 'syncData',
      subTab: 'data',
      dataSubSection: 'cache',
      title: t('dataManagementPanel.subtab-cache'),
      sectionLabel: syncBackupLabel,
      subTabLabel: t('settingsPanel.storage-cleanup'),
      keywords: ['cache', 'clean', 'cleanup', 'history', 'summary', '缓存', '清理'],
    },
    {
      id: 'data-feed-storage',
      section: 'syncData',
      subTab: 'data',
      dataSubSection: 'storage',
      title: t('dataManagementPanel.subtab-storage'),
      sectionLabel: syncBackupLabel,
      subTabLabel: t('settingsPanel.storage-cleanup'),
      keywords: ['storage', 'feed', 'discovery', 'subscription', 'delete', '存储', '删除'],
    },
    {
      id: 'data-destructive-reset',
      section: 'syncData',
      subTab: 'data',
      dataSubSection: 'reset',
      title: t('dataManagementPanel.subtab-reset'),
      sectionLabel: syncBackupLabel,
      subTabLabel: t('settingsPanel.storage-cleanup'),
      keywords: ['reset', 'danger', 'wipe', 'delete all', 'clear', '重置', '清空', '危险'],
    },
    // AI & Search
    {
      id: 'ai-config',
      section: 'aiSearch',
      subTab: 'ai',
      title: t('settingsPanel.ai-config'),
      sectionLabel: aiSearchLabel,
      subTabLabel: t('settingsPanel.ai-config'),
      keywords: [
        'ai',
        'llm',
        'openai',
        'model',
        'api',
        'key',
        'prompt',
        'analysis',
        '配置',
        '模型',
      ],
    },
    {
      id: 'ai-repository-chat',
      section: 'aiSearch',
      subTab: 'ai',
      title: t('aIConfigPanel.repository-chat'),
      sectionLabel: aiSearchLabel,
      subTabLabel: t('settingsPanel.ai-config'),
      keywords: [
        'ai',
        'chat',
        'conversation',
        'retention',
        'qa',
        'ask',
        'repository',
        'model',
        '问答',
        '对话',
        '保留',
        '仓库问答',
      ],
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
    // Advanced: WebDAV & Backend
    {
      id: 'sync-webdav',
      section: 'webdav',
      subTab: 'webdav',
      title: t('settingsPanel.webdav'),
      sectionLabel: webdavBackendLabel,
      subTabLabel: t('settingsPanel.webdav'),
      keywords: ['webdav', 'cloud', 'sync', 'remote', 'server', '云同步'],
    },
    {
      id: 'sync-backend',
      section: 'webdav',
      subTab: 'backend',
      title: t('settingsPanel.backend'),
      sectionLabel: webdavBackendLabel,
      subTabLabel: t('settingsPanel.backend'),
      keywords: ['backend', 'server', 'self-hosted', 'docker', 'api', '后端'],
    },
    // Advanced: Diagnostics
    {
      id: 'diagnostics-logs',
      section: 'diagnostics',
      title: t('settingsPanel.diagnostic-logs'),
      sectionLabel: diagnosticsLabel,
      keywords: ['log', 'logs', 'diagnostic', 'debug', 'error', '日志', '诊断'],
    },
  ];

  if (showNetwork) {
    const networkLabel = t('settingsPanel.network');
    entries.push({
      id: 'diagnostics-network',
      section: 'network',
      title: t('networkPanel.network-proxy'),
      sectionLabel: networkLabel,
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
    const haystack = [entry.title, entry.sectionLabel, entry.subTabLabel ?? '', ...entry.keywords]
      .join(' ')
      .toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}
