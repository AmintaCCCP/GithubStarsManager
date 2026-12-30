import { useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useT } from '../../../i18n/useT';
import { useAppStore, getOrderedCategories } from '../../../store/useAppStore';
import type { SettingsTabId } from '../../../utils/webHashRoute';
import { navigateToSettingsTab } from '../../../utils/settingsNavigation';
import * as dialogHook from '../../../hooks/useDialog';
import { requestLeaveSettingsIfDirty } from '../../../components/settings/SettingsDirtyContext';
import { SEARCH_FILTERS_RESET_EVENT } from '../../../utils/repoSearch';
import { formatNumber } from '../../../utils/repositoryDisplay';
import { initialSearchFilters } from '../../../store/schema';
import { cancelActiveAiSearch } from '../../repositories/hooks/useSearchActions';
import {
  cloneSearchFilters,
  resolveSmartViewCategoryId,
} from '../../repositories/application/smartViews';
import { isTombstonedRepository } from '../../repositories/application/starAnalytics';
import {
  dispatchGistFiltersReset,
  dispatchOpenStarHygieneDrawer,
} from '../application/gistFilterReset';
import { isLocalGist } from '../../../utils/gistUtils';
import { formatFolderPath } from '../../../utils/gistFolderUtils';
import { localSnippetStorage } from '../../../services/localSnippetStorage';
import { gistFolderStorage } from '../../../services/gistFolderStorage';
import {
  resolveSavedVectorIndexReadiness,
  vectorIndexingJobController,
} from '../../../hooks/vectorIndexingJobController';
import {
  buildCommandSessionIdentity,
  enqueuePendingCommandAction,
} from '../application/pendingCommandQueue';
import {
  filterAndGroupCommands,
  indexCommandPaletteItem,
  type CommandPaletteGroup,
  type CommandPaletteItem,
  type IndexedCommandPaletteItem,
} from '../application/commandRegistry';
import { desktopBridge } from '../../../services/electronProxy';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import { safeWriteText } from '../../../utils/clipboardUtils';

export const OPEN_COMMAND_PALETTE_EVENT = 'gsm:open-command-palette';
export const COMMAND_PALETTE_TRIGGER_SYNC_EVENT = 'gsm:command-palette-trigger-sync';
export const COMMAND_PALETTE_TRIGGER_AI_EVENT = 'gsm:command-palette-trigger-ai';
export const COMMAND_PALETTE_OPEN_ACCOUNT_SWITCHER_EVENT = 'gsm:command-palette-open-account';

const OPEN_DIALOG_SELECTOR =
  '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [aria-modal="true"]';

function hasOtherBlockingDialog(): boolean {
  if (typeof document === 'undefined') return false;
  const dialogs = Array.from(document.querySelectorAll(OPEN_DIALOG_SELECTOR));
  return dialogs.some((el) => el.getAttribute('data-command-palette') !== 'true');
}

const SETTINGS_TAB_ITEMS: ReadonlyArray<{
  id: SettingsTabId;
  labelKey: string;
  keywords: string[];
}> = [
  {
    id: 'general',
    labelKey: 'commandPalette.settings-general',
    keywords: ['general', 'language', 'backup', '通用', '语言', '备份'],
  },
  {
    id: 'appearance',
    labelKey: 'commandPalette.settings-appearance',
    keywords: ['appearance', 'theme', 'dark', 'light', '外观', '主题'],
  },
  {
    id: 'ai',
    labelKey: 'commandPalette.settings-ai',
    keywords: ['ai', 'llm', 'model', 'openai', '模型', '人工智能'],
  },
  {
    id: 'vectorSearch',
    labelKey: 'commandPalette.settings-vector',
    keywords: ['vector', 'embedding', 'semantic', '向量', '语义'],
  },
  {
    id: 'syncData',
    labelKey: 'commandPalette.settings-sync',
    keywords: ['sync', 'webdav', 'github', '同步', '备份'],
  },
  {
    id: 'network',
    labelKey: 'commandPalette.settings-network',
    keywords: ['network', 'proxy', '网络', '代理'],
  },
  {
    id: 'plugins',
    labelKey: 'commandPalette.settings-plugins',
    keywords: ['plugins', 'extensions', '插件', '扩展'],
  },
];

export interface UseGlobalCommandPaletteResult {
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
  query: string;
  setQuery: (query: string) => void;
  groups: CommandPaletteGroup[];
  flatItems: CommandPaletteItem[];
  activeIndex: number;
  setActiveIndex: (index: number) => void;
  executeItem: (item: CommandPaletteItem) => void;
  copyItemPrimaryPayload: (item: CommandPaletteItem) => Promise<void>;
  copyingItemId: string | null;
}

const useNullDialog = () => null;

function useSafeOptionalDialog() {
  const useDialogContext = Object.hasOwn(dialogHook, 'useOptionalDialog')
    ? dialogHook.useOptionalDialog
    : useNullDialog;
  return useDialogContext();
}

export function useGlobalCommandPaletteTrigger(): {
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
  close: () => void;
} {
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const normalizedKey = event.key.toLowerCase();
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey &&
        normalizedKey === 'k'
      ) {
        if (!isOpen && hasOtherBlockingDialog()) return;
        event.preventDefault();
        setIsOpen((prev) => !prev);
      }
    };

    const handleOpenEvent = () => {
      if (hasOtherBlockingDialog()) return;
      setIsOpen(true);
    };

    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener(OPEN_COMMAND_PALETTE_EVENT, handleOpenEvent);
    const unsubscribeDesktop =
      typeof desktopBridge?.onOpenCommandPalette === 'function'
        ? desktopBridge.onOpenCommandPalette(() => {
            if (hasOtherBlockingDialog()) return;
            setIsOpen(true);
          })
        : () => {};
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener(OPEN_COMMAND_PALETTE_EVENT, handleOpenEvent);
      unsubscribeDesktop();
    };
  }, [isOpen]);

  const close = useCallback(() => setIsOpen(false), []);

  return { isOpen, setIsOpen, close };
}

export function useGlobalCommandPalette(
  controlledOpen?: boolean,
  onClose?: () => void,
): UseGlobalCommandPaletteResult {
  const {
    repositories,
    gists,
    starredGists,
    localSnippets,
    gistFolders,
    snippetFolderMap,
    smartViews,
    currentView,
    themeMode,
    isVectorIndexing,
    releaseIsRefreshing,
    setCurrentView,
    setSettingsReturnView,
    setSelectedCategory,
    setSearchFilters,
    replaceSearchFilters,
    applySmartView,
    setActiveSmartViewId,
    customCategories,
    categoryOrder,
    hiddenDefaultCategoryIds,
    defaultCategoryOverrides,
    language,
    setThemeMode,
    setGistSearchFilters,
    setSelectedGistCategory,
    updateGist,
    githubToken,
    localWorkspace,
    setLocalWorkspaceConfigModalOpen,
  } = useAppStore(
    useShallow((state) => ({
      repositories: state.repositories,
      gists: state.gists,
      starredGists: state.starredGists,
      localSnippets: state.localSnippets,
      gistFolders: state.gistFolders,
      snippetFolderMap: state.snippetFolderMap,
      smartViews: state.smartViews,
      currentView: state.currentView,
      themeMode: state.themeMode,
      isVectorIndexing: Boolean(state.vectorIndexingState?.isIndexing),
      releaseIsRefreshing: Boolean(state.releaseIsRefreshing),
      setCurrentView: state.setCurrentView,
      setSettingsReturnView: state.setSettingsReturnView,
      setSelectedCategory: state.setSelectedCategory,
      setSearchFilters: state.setSearchFilters,
      replaceSearchFilters: state.replaceSearchFilters,
      applySmartView: state.applySmartView,
      setActiveSmartViewId: state.setActiveSmartViewId,
      customCategories: state.customCategories,
      categoryOrder: state.categoryOrder,
      hiddenDefaultCategoryIds: state.hiddenDefaultCategoryIds,
      defaultCategoryOverrides: state.defaultCategoryOverrides,
      language: state.language,
      setThemeMode: state.setThemeMode,
      setGistSearchFilters: state.setGistSearchFilters,
      setSelectedGistCategory: state.setSelectedGistCategory,
      updateGist: state.updateGist,
      githubToken: state.githubToken,
      localWorkspace: state.localWorkspace,
      setLocalWorkspaceConfigModalOpen: state.setLocalWorkspaceConfigModalOpen,
    })),
  );

  const t = useT('app');
  const dialog = useSafeOptionalDialog();
  const [internalOpen, setInternalOpen] = useState(false);
  const isControlled = controlledOpen !== undefined;
  const isOpen = isControlled ? controlledOpen : internalOpen;
  const setIsOpen = useCallback(
    (open: boolean) => {
      if (isControlled) {
        if (!open) onClose?.();
      } else {
        setInternalOpen(open);
      }
    },
    [isControlled, onClose],
  );
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [copyingItemId, setCopyingItemId] = useState<string | null>(null);

  // Global Ctrl/Cmd+K listener + custom open event (only when used standalone/uncontrolled)
  useEffect(() => {
    if (isControlled) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const normalizedKey = event.key.toLowerCase();
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        !event.altKey &&
        normalizedKey === 'k'
      ) {
        if (!isOpen && hasOtherBlockingDialog()) return;
        event.preventDefault();
        setInternalOpen((prev) => !prev);
      }
    };

    const handleOpenEvent = () => {
      if (hasOtherBlockingDialog()) return;
      setInternalOpen(true);
    };

    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener(OPEN_COMMAND_PALETTE_EVENT, handleOpenEvent);
    const unsubscribeDesktop = desktopBridge.onOpenCommandPalette(() => {
      if (hasOtherBlockingDialog()) return;
      setInternalOpen(true);
    });
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener(OPEN_COMMAND_PALETTE_EVENT, handleOpenEvent);
      unsubscribeDesktop();
    };
  }, [isControlled, isOpen]);

  useEffect(() => {
    if (!isOpen) {
      setQuery('');
      setActiveIndex(0);
    }
  }, [isOpen]);

  const actionAndNavItems = useMemo<IndexedCommandPaletteItem[]>(() => {
    if (!isOpen) return [];
    const items: CommandPaletteItem[] = [];

    // 1. Common actions
    items.push(
      {
        id: 'action:sync-stars',
        group: 'actions',
        title: t('commandPalette.action-sync-stars'),
        subtitle: t('commandPalette.action-sync-stars-desc'),
        icon: 'sync',
        keywords: ['sync', 'stars', 'github', 'refresh', '同步', '星标'],
      },
      {
        id: 'action:refresh-releases',
        group: 'actions',
        title: t('commandPalette.action-refresh-releases'),
        subtitle: t('commandPalette.action-refresh-releases-desc'),
        badge: releaseIsRefreshing ? t('commandPalette.refresh-releases-running-badge') : undefined,
        icon: 'sync',
        keywords: [
          'refresh',
          'release',
          'releases',
          'refresh release',
          'refresh releases',
          'sync releases',
          'changelog',
          'version',
          'update',
          '刷新',
          '刷新 release',
          '刷新版本',
          '版本动态',
          '发布',
          '更新',
          'リリース',
          '릴리스',
        ],
      },
      {
        id: 'action:ai-analyze',
        group: 'actions',
        title: t('commandPalette.action-ai-analyze'),
        subtitle: t('commandPalette.action-ai-analyze-desc'),
        icon: 'sparkles',
        keywords: ['ai', 'analyze', 'classify', '分析', '分类'],
      },
      {
        id: 'action:vector-incremental-index',
        group: 'actions',
        title: t('commandPalette.action-vector-incremental-index'),
        subtitle: t('commandPalette.action-vector-incremental-index-desc'),
        badge: isVectorIndexing ? t('commandPalette.vector-index-running-badge') : undefined,
        icon: 'zap',
        keywords: [
          'vector',
          'vectors',
          'embedding',
          'semantic',
          'index',
          'incremental',
          'vector index',
          'incremental index',
          '向量',
          '增量',
          '索引',
          '增量索引',
          '向量索引',
          '增量向量索引',
          '语义',
          '嵌入',
          'ベクトル',
          'インデックス',
          '벡터',
          '인덱싱',
        ],
      },
      {
        id: 'action:theme-light',
        group: 'actions',
        title: t('commandPalette.action-theme-light'),
        badge: themeMode === 'light' ? t('commandPalette.current') : undefined,
        icon: 'sun',
        keywords: ['theme', 'light', 'day', '主题', '浅色'],
      },
      {
        id: 'action:theme-dark',
        group: 'actions',
        title: t('commandPalette.action-theme-dark'),
        badge: themeMode === 'dark' ? t('commandPalette.current') : undefined,
        icon: 'moon',
        keywords: ['theme', 'dark', 'night', '主题', '深色'],
      },
      {
        id: 'action:theme-system',
        group: 'actions',
        title: t('commandPalette.action-theme-system'),
        badge: themeMode === 'system' ? t('commandPalette.current') : undefined,
        icon: 'monitor',
        keywords: ['theme', 'system', 'auto', '主题', '系统'],
      },
      {
        id: 'action:switch-account',
        group: 'actions',
        title: t('commandPalette.action-switch-account'),
        subtitle: t('commandPalette.action-switch-account-desc'),
        icon: 'users',
        keywords: ['account', 'profile', 'switch', '账号', '切换'],
      },
      ...(localWorkspace?.supported
        ? [
            {
              id: 'action:local-workspace-config',
              group: 'actions' as const,
              title: t('repositories:localWorkspace.command-configure'),
              subtitle: t('repositories:localWorkspace.command-configure-desc'),
              icon: 'folder',
              keywords: [
                'workspace',
                'local',
                'clone',
                'ide',
                'vscode',
                'terminal',
                '本地',
                '工作区',
              ],
            },
          ]
        : []),
    );

    // 3. Primary views & settings sub-tabs
    const navViews: ReadonlyArray<{
      id: typeof currentView;
      labelKey: string;
      icon: string;
      keywords: string[];
    }> = [
      {
        id: 'repositories',
        labelKey: 'commandPalette.nav-repositories',
        icon: 'folder',
        keywords: ['repositories', 'stars', 'repos', '仓库', '星标'],
      },
      {
        id: 'gists',
        labelKey: 'commandPalette.nav-gists',
        icon: 'code',
        keywords: ['gists', 'snippets', '代码片段'],
      },
      {
        id: 'releases',
        labelKey: 'commandPalette.nav-releases',
        icon: 'tag',
        keywords: ['releases', 'changelog', '发布', '版本'],
      },
      {
        id: 'forks',
        labelKey: 'commandPalette.nav-forks',
        icon: 'git-fork',
        keywords: ['forks', '复刻'],
      },
      {
        id: 'subscription',
        labelKey: 'commandPalette.nav-discovery',
        icon: 'compass',
        keywords: ['discovery', 'trending', '发现', '趋势'],
      },
      {
        id: 'settings',
        labelKey: 'commandPalette.nav-settings',
        icon: 'settings',
        keywords: ['settings', 'preferences', '设置', '偏好'],
      },
    ];

    for (const nav of navViews) {
      items.push({
        id: `nav:${nav.id}`,
        group: 'navigation',
        title: t(nav.labelKey),
        badge: currentView === nav.id ? t('commandPalette.current') : undefined,
        icon: nav.icon,
        keywords: nav.keywords,
      });
    }

    for (const tab of SETTINGS_TAB_ITEMS) {
      items.push({
        id: `settings-tab:${tab.id}`,
        group: 'navigation',
        title: t(tab.labelKey),
        subtitle: t('commandPalette.nav-settings'),
        icon: 'sliders',
        keywords: tab.keywords,
      });
    }

    return items.map(indexCommandPaletteItem);
  }, [
    currentView,
    isOpen,
    isVectorIndexing,
    localWorkspace?.supported,
    releaseIsRefreshing,
    t,
    themeMode,
  ]);

  const smartViewItems = useMemo<IndexedCommandPaletteItem[]>(() => {
    if (!isOpen) return [];
    return smartViews.map((view) =>
      indexCommandPaletteItem({
        id: `smart-view:${view.id}`,
        group: 'smart-views',
        title: view.name,
        subtitle: view.filters.query || undefined,
        icon: view.icon || 'sparkles',
        keywords: [
          view.name,
          view.filters.query || '',
          ...(view.filters.languages || []),
          ...(view.filters.tags || []),
        ],
      }),
    );
  }, [isOpen, smartViews]);

  const repositoryItems = useMemo<IndexedCommandPaletteItem[]>(() => {
    if (!isOpen) return [];
    return repositories.map((repo) => {
      const isTombstone = isTombstonedRepository(repo);
      const isMissingRemote = repo.star_status === 'missing_remote';
      const tombstoneLabel = isTombstone
        ? isMissingRemote
          ? t('repositories:starAnalytics.status-missing-remote')
          : t('repositories:starAnalytics.status-local-archived')
        : null;
      const localClone = localWorkspace?.repoPathMap?.[repo.full_name.toLowerCase()] ?? undefined;
      return indexCommandPaletteItem({
        id: `repo:${repo.id}`,
        group: 'repositories',
        title: repo.full_name,
        subtitle: repo.ai_summary || repo.description || undefined,
        badge: repo.custom_alias?.trim() || repo.language || undefined,
        statusBadge: tombstoneLabel
          ? {
              label: tombstoneLabel,
              tone: isMissingRemote ? 'warning' : 'neutral',
            }
          : localClone
            ? {
                label: t('repositories:localWorkspace.cloned-branch-badge', {
                  branch: localClone.branch || 'HEAD',
                }),
                tone: 'success',
              }
            : undefined,
        enterHintKey: isTombstone ? 'repositories:starAnalytics.command-view-archive' : undefined,
        priorityPenalty: isTombstone ? 5 : 0,
        meta: repo.stargazers_count > 0 ? formatNumber(repo.stargazers_count) : undefined,
        icon: 'repo',
        repoFullName: repo.full_name,
        repoHtmlUrl: repo.html_url,
        localClone: localClone
          ? {
              repoFullName: localClone.repoFullName,
              path: localClone.path,
              branch: localClone.branch,
            }
          : undefined,
        copyAction: {
          kind: 'repo-url',
          labelKey: 'commandPalette.copy-repo-url',
        },
        keywords: [
          repo.name,
          repo.full_name,
          repo.custom_alias || '',
          repo.language || '',
          ...(tombstoneLabel
            ? [tombstoneLabel, 'tombstone', 'archived', 'missing', '墓碑', '失联', '归档']
            : []),
          ...(repo.topics || []),
          ...(repo.ai_tags || []),
          ...(repo.custom_tags || []),
          (repo.custom_notes || '').slice(0, 160),
        ],
      });
    });
  }, [isOpen, localWorkspace?.repoPathMap, repositories, t]);

  const safeLocalSnippets = useMemo(() => localSnippets ?? [], [localSnippets]);
  const safeGistFolders = useMemo(() => gistFolders ?? [], [gistFolders]);
  const safeSnippetFolderMap = useMemo(() => snippetFolderMap ?? {}, [snippetFolderMap]);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    void Promise.all([localSnippetStorage.loadAll(), gistFolderStorage.loadSnapshot()])
      .then(([snippets, folderSnapshot]) => {
        if (cancelled) return;
        const store = useAppStore.getState();
        if (snippets.length > 0 && (store.localSnippets?.length ?? 0) === 0) {
          store.setLocalSnippets?.(snippets);
        }
        if (folderSnapshot.folders.length > 0 && (store.gistFolders?.length ?? 0) === 0) {
          store.setGistFolders?.(folderSnapshot.folders);
        }
        if (
          Object.keys(folderSnapshot.snippetFolderMap).length > 0 &&
          Object.keys(store.snippetFolderMap ?? {}).length === 0
        ) {
          store.setSnippetFolderMap?.(folderSnapshot.snippetFolderMap);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  const gistItems = useMemo<IndexedCommandPaletteItem[]>(() => {
    if (!isOpen) return [];
    const items: IndexedCommandPaletteItem[] = [];
    const allGists = [...safeLocalSnippets, ...gists, ...starredGists];
    const seenGistIds = new Set<string>();
    for (const gist of allGists) {
      if (seenGistIds.has(gist.id)) continue;
      seenGistIds.add(gist.id);
      const fileEntries = Object.entries(gist.files || {});
      const firstFileName = fileEntries[0]?.[0] || gist.id;
      const firstFile = fileEntries[0]?.[1];
      const local = isLocalGist(gist);
      const assignedFolderId = safeSnippetFolderMap[gist.id] ?? gist.folderId ?? null;
      const folderPath = assignedFolderId
        ? formatFolderPath(assignedFolderId, safeGistFolders)
        : '';
      const subtitleParts: string[] = [];
      if (local) {
        subtitleParts.push(t('gists:gistCard.local-only'));
      }
      if (folderPath) {
        subtitleParts.push(folderPath);
      }
      subtitleParts.push(firstFileName);
      if (firstFile?.language) {
        subtitleParts.push(firstFile.language);
      }
      if (fileEntries.length > 1) {
        subtitleParts.push(t('commandPalette.gist-file-count', { count: fileEntries.length }));
      }
      items.push(
        indexCommandPaletteItem({
          id: `gist:${gist.id}`,
          group: 'gists',
          title: gist.description?.trim() || firstFileName,
          subtitle: subtitleParts.join(' · '),
          icon: 'code',
          copyAction: {
            kind: 'gist-code',
            labelKey: 'commandPalette.copy-gist-code',
          },
          keywords: [
            firstFileName,
            ...fileEntries.map(([name]) => name),
            gist.description || '',
            ...fileEntries.map(([, f]) => f.language || ''),
            ...(folderPath ? [folderPath, ...folderPath.split(' / ')] : []),
            ...(local ? ['local', 'offline', '本地', '离线'] : []),
          ],
        }),
      );
    }
    return items;
  }, [gists, isOpen, safeGistFolders, safeLocalSnippets, safeSnippetFolderMap, starredGists, t]);

  const allItems = useMemo<IndexedCommandPaletteItem[]>(
    () => [...actionAndNavItems, ...smartViewItems, ...repositoryItems, ...gistItems],
    [actionAndNavItems, smartViewItems, repositoryItems, gistItems],
  );

  const deferredQuery = useDeferredValue(query);
  const groups = useMemo(
    () => filterAndGroupCommands(allItems, deferredQuery),
    [allItems, deferredQuery],
  );
  const flatItems = useMemo(() => groups.flatMap((group) => group.items), [groups]);
  const safeActiveIndex =
    flatItems.length === 0 ? 0 : Math.min(Math.max(activeIndex, 0), flatItems.length - 1);

  useEffect(() => {
    setActiveIndex(0);
  }, [deferredQuery]);

  const navigateToView = useCallback(
    async (targetView: typeof currentView): Promise<boolean> => {
      if (currentView === 'settings' && targetView !== 'settings') {
        if (dialog) {
          const allowed = await requestLeaveSettingsIfDirty({
            dialog: { confirm: dialog.confirm },
            t,
          });
          if (!allowed) return false;
        }
        setCurrentView(targetView);
        return true;
      }
      if (targetView === 'settings' && currentView !== 'settings') {
        setSettingsReturnView(currentView);
      }
      setCurrentView(targetView);
      return true;
    },
    [currentView, dialog, setCurrentView, setSettingsReturnView, t],
  );

  const executeItem = useCallback(
    (item: CommandPaletteItem) => {
      setIsOpen(false);

      if (item.id === 'action:sync-stars') {
        const sessionIdentity = buildCommandSessionIdentity(
          typeof useAppStore.getState === 'function' ? useAppStore.getState().user : null,
        );
        void navigateToView('repositories').then((allowed) => {
          if (allowed) {
            enqueuePendingCommandAction('sync-stars', sessionIdentity);
          }
        });
        return;
      }
      if (item.id === 'action:refresh-releases') {
        const sessionIdentity = buildCommandSessionIdentity(
          typeof useAppStore.getState === 'function' ? useAppStore.getState().user : null,
        );
        void navigateToView('releases').then((allowed) => {
          if (!allowed) return;
          const storeState =
            typeof useAppStore.getState === 'function' ? useAppStore.getState() : undefined;
          if (storeState?.releaseIsRefreshing) {
            dialog?.toast(t('commandPalette.refresh-releases-already-running'), 'info');
            return;
          }
          enqueuePendingCommandAction('refresh-releases', sessionIdentity);
        });
        return;
      }
      if (item.id === 'action:ai-analyze') {
        const sessionIdentity = buildCommandSessionIdentity(
          typeof useAppStore.getState === 'function' ? useAppStore.getState().user : null,
        );
        void navigateToView('repositories').then((allowed) => {
          if (allowed) {
            enqueuePendingCommandAction('ai-analyze', sessionIdentity);
          }
        });
        return;
      }
      if (item.id === 'action:vector-incremental-index') {
        const openVectorSettingsAction = {
          label: t('commandPalette.vector-index-open-settings'),
          onClick: () => navigateToSettingsTab('vectorSearch'),
        };
        const storeState =
          typeof useAppStore.getState === 'function' ? useAppStore.getState() : undefined;
        if (!storeState) {
          navigateToSettingsTab('vectorSearch');
          return;
        }

        const readiness = resolveSavedVectorIndexReadiness(storeState);
        if (readiness.status === 'already-running') {
          dialog?.toast(t('commandPalette.vector-index-already-running'), 'info', {
            action: openVectorSettingsAction,
          });
          return;
        }
        if (readiness.status === 'disabled') {
          if (dialog) {
            dialog.toast(t('commandPalette.vector-index-disabled'), 'warning', {
              action: openVectorSettingsAction,
            });
          } else {
            navigateToSettingsTab('vectorSearch');
          }
          return;
        }
        if (readiness.status === 'incomplete') {
          if (dialog) {
            dialog.toast(t('commandPalette.vector-index-not-configured'), 'warning', {
              action: openVectorSettingsAction,
            });
          } else {
            navigateToSettingsTab('vectorSearch');
          }
          return;
        }

        const sessionIdentity = buildCommandSessionIdentity(storeState.user);
        dialog?.toast(t('commandPalette.vector-index-started'), 'info', {
          action: openVectorSettingsAction,
        });

        void vectorIndexingJobController
          .startIndex({
            draft: readiness.draft,
            incremental: true,
            t,
          })
          .then(() => {
            const latestState =
              typeof useAppStore.getState === 'function' ? useAppStore.getState() : undefined;
            if (!latestState) return;
            if (buildCommandSessionIdentity(latestState.user) !== sessionIdentity) return;

            const result = latestState.vectorIndexingState?.result;
            if (!result) return;

            if (result.errors > 0 || result.error) {
              if (result.indexed > 0) {
                dialog?.toast(
                  t('commandPalette.vector-index-partial', {
                    indexed: result.indexed,
                    errors: result.errors,
                  }),
                  'warning',
                  { action: openVectorSettingsAction },
                );
              } else {
                const failureMessage = result.error
                  ? t('commandPalette.vector-index-failed-with-reason', { error: result.error })
                  : t('commandPalette.vector-index-failed');
                dialog?.toast(failureMessage, 'error', { action: openVectorSettingsAction });
              }
              return;
            }

            if (result.indexed === 0) {
              dialog?.toast(t('commandPalette.vector-index-up-to-date'), 'info');
              return;
            }

            dialog?.toast(
              t('commandPalette.vector-index-completed', { count: result.indexed }),
              'success',
            );
          })
          .catch((error: unknown) => {
            const latestState =
              typeof useAppStore.getState === 'function' ? useAppStore.getState() : undefined;
            if (!latestState) return;
            if (buildCommandSessionIdentity(latestState.user) !== sessionIdentity) return;

            const errorMessage =
              error instanceof Error
                ? error.message.trim()
                : typeof error === 'string'
                  ? error.trim()
                  : '';
            const failureMessage = errorMessage
              ? t('commandPalette.vector-index-failed-with-reason', { error: errorMessage })
              : t('commandPalette.vector-index-failed');
            dialog?.toast(failureMessage, 'error', { action: openVectorSettingsAction });
          });
        return;
      }
      if (item.id === 'action:theme-light') {
        setThemeMode('light');
        return;
      }
      if (item.id === 'action:theme-dark') {
        setThemeMode('dark');
        return;
      }
      if (item.id === 'action:theme-system') {
        setThemeMode('system');
        return;
      }
      if (item.id === 'action:switch-account') {
        window.dispatchEvent(new CustomEvent(COMMAND_PALETTE_OPEN_ACCOUNT_SWITCHER_EVENT));
        return;
      }
      if (item.id === 'action:local-workspace-config') {
        setLocalWorkspaceConfigModalOpen?.(true);
        return;
      }

      if (item.id.startsWith('smart-view:')) {
        const viewId = item.id.slice('smart-view:'.length);
        const target = smartViews.find((v) => v.id === viewId);
        if (target) {
          void navigateToView('repositories').then((allowed) => {
            if (!allowed) return;
            cancelActiveAiSearch();
            const allCategories =
              typeof getOrderedCategories === 'function'
                ? getOrderedCategories(
                    customCategories ?? [],
                    categoryOrder ?? [],
                    language ?? 'zh',
                    hiddenDefaultCategoryIds ?? [],
                    defaultCategoryOverrides ?? {},
                  )
                : [];
            const { effectiveCategoryId } =
              allCategories.length > 0
                ? resolveSmartViewCategoryId(target.categoryId, allCategories)
                : { effectiveCategoryId: target.categoryId || 'all' };
            if (typeof applySmartView === 'function') {
              applySmartView(target, effectiveCategoryId);
            } else {
              const normalizedFilters = cloneSearchFilters(target.filters);
              setSelectedCategory(effectiveCategoryId);
              if (typeof replaceSearchFilters === 'function') {
                replaceSearchFilters(normalizedFilters);
              } else {
                setSearchFilters(normalizedFilters);
              }
              setActiveSmartViewId(target.id);
            }
          });
        }
        return;
      }

      if (item.id.startsWith('nav:')) {
        const targetView = item.id.slice('nav:'.length) as typeof currentView;
        void navigateToView(targetView);
        return;
      }

      if (item.id.startsWith('settings-tab:')) {
        const tabId = item.id.slice('settings-tab:'.length) as SettingsTabId;
        navigateToSettingsTab(tabId);
        return;
      }

      if (item.id.startsWith('repo:')) {
        const repoId = Number(item.id.slice('repo:'.length));
        const repo = repositories.find((r) => r.id === repoId);
        if (repo) {
          if (isTombstonedRepository(repo)) {
            void navigateToView('repositories').then((allowed) => {
              if (!allowed) return;
              dispatchOpenStarHygieneDrawer({ tab: 'hygiene', focusRepoId: repo.id });
            });
            return;
          }
          void navigateToView('repositories').then((allowed) => {
            if (!allowed) return;
            cancelActiveAiSearch();
            setSelectedCategory('all');
            setActiveSmartViewId(null);
            window.dispatchEvent(new CustomEvent(SEARCH_FILTERS_RESET_EVENT));
            setSearchFilters({
              ...cloneSearchFilters(initialSearchFilters),
              query: repo.full_name,
              minStars: undefined,
              maxStars: undefined,
              isAnalyzed: undefined,
              isSubscribed: undefined,
              isEdited: undefined,
              isCategoryLocked: undefined,
              analysisFailed: undefined,
              healthArchived: undefined,
              healthRecentActivity: undefined,
              healthHasLicense: undefined,
              adoptionStatuses: [],
            });
          });
        }
        return;
      }

      if (item.id.startsWith('gist:')) {
        const gistId = item.id.slice('gist:'.length);
        const gist = [...safeLocalSnippets, ...gists, ...starredGists].find((g) => g.id === gistId);
        if (gist) {
          const firstFile = Object.keys(gist.files || {})[0] || '';
          const targetQuery = gist.description?.trim() || firstFile;
          void navigateToView('gists').then((allowed) => {
            if (!allowed) return;
            dispatchGistFiltersReset();
            setSelectedGistCategory?.(isLocalGist(gist) ? 'local' : 'all');
            setGistSearchFilters({
              query: targetQuery,
              isAnalyzed: undefined,
            });
          });
        }
      }
    },
    [
      applySmartView,
      categoryOrder,
      customCategories,
      defaultCategoryOverrides,
      dialog,
      gists,
      hiddenDefaultCategoryIds,
      language,
      navigateToView,
      replaceSearchFilters,
      repositories,
      safeLocalSnippets,
      setActiveSmartViewId,
      setGistSearchFilters,
      setIsOpen,
      setLocalWorkspaceConfigModalOpen,
      setSearchFilters,
      setSelectedCategory,
      setSelectedGistCategory,
      setThemeMode,
      smartViews,
      starredGists,
      t,
    ],
  );

  const copyItemPrimaryPayload = useCallback(
    async (item: CommandPaletteItem): Promise<void> => {
      if (!item.copyAction || copyingItemId) return;

      if (item.id.startsWith('repo:')) {
        const repoId = Number(item.id.slice('repo:'.length));
        const repo = repositories.find((r) => r.id === repoId);
        if (!repo?.html_url) return;
        const result = await safeWriteText(repo.html_url);
        if (result.success) {
          dialog?.toast(t('commandPalette.copied-repo-url', { name: repo.full_name }), 'success');
          setIsOpen(false);
        } else {
          dialog?.toast(result.error || t('commandPalette.copy-failed'), 'error');
        }
        return;
      }

      if (item.id.startsWith('gist:')) {
        const gistId = item.id.slice('gist:'.length);
        const gist = [...safeLocalSnippets, ...gists, ...starredGists].find((g) => g.id === gistId);
        if (!gist) return;

        const firstEntry = Object.entries(gist.files || {})[0];
        if (!firstEntry) {
          dialog?.toast(t('commandPalette.gist-no-content'), 'warning');
          return;
        }

        const [firstFileName, firstFile] = firstEntry;
        let codeContent =
          typeof firstFile?.content === 'string' && !firstFile.truncated ? firstFile.content : null;

        setCopyingItemId(item.id);
        try {
          if (codeContent === null && !isLocalGist(gist)) {
            const api = createGitHubApiService(githubToken || '');
            let hydratedGist = gist;
            try {
              hydratedGist = await api.getGist(gist.id, gist);
            } catch {
              // Fall back to raw_url if detail endpoint fails.
            }
            const hydratedFile =
              hydratedGist.files?.[firstFileName] ?? Object.values(hydratedGist.files || {})[0];
            if (typeof hydratedFile?.content === 'string' && !hydratedFile.truncated) {
              codeContent = hydratedFile.content;
            } else if (hydratedFile?.raw_url) {
              const rawContent = await api.getGistFileRaw(hydratedFile.raw_url);
              codeContent = rawContent;
              const targetKey = hydratedGist.files?.[firstFileName]
                ? firstFileName
                : Object.keys(hydratedGist.files || {})[0];
              if (targetKey) {
                hydratedGist = {
                  ...hydratedGist,
                  files: {
                    ...hydratedGist.files,
                    [targetKey]: {
                      ...hydratedGist.files[targetKey],
                      content: rawContent,
                      truncated: false,
                    },
                  },
                };
              }
            }
            if (hydratedGist !== gist && typeof updateGist === 'function') {
              updateGist(hydratedGist);
            }
          }

          if (codeContent === null) {
            dialog?.toast(t('commandPalette.gist-no-content'), 'warning');
            return;
          }

          const writeResult = await safeWriteText(codeContent);
          if (writeResult.success) {
            dialog?.toast(t('commandPalette.copied-gist-code', { file: firstFileName }), 'success');
            setIsOpen(false);
          } else {
            dialog?.toast(writeResult.error || t('commandPalette.copy-failed'), 'error');
          }
        } catch {
          dialog?.toast(t('commandPalette.copy-failed'), 'error');
        } finally {
          setCopyingItemId(null);
        }
      }
    },
    [
      copyingItemId,
      dialog,
      gists,
      githubToken,
      repositories,
      safeLocalSnippets,
      setIsOpen,
      starredGists,
      t,
      updateGist,
    ],
  );

  return {
    isOpen,
    setIsOpen,
    query,
    setQuery,
    groups,
    flatItems,
    activeIndex: safeActiveIndex,
    setActiveIndex,
    executeItem,
    copyItemPrimaryPayload,
    copyingItemId,
  };
}
