import type React from 'react';
import { useState, useCallback, useMemo, useEffect } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { TranslateFn } from '../../../i18n/useT';
import { formatDate } from '../../../i18n/format';
import { useOptionalDialog } from '../../../hooks/useDialog';
import { useAppStore } from '../../../store/useAppStore';
import { removePersistedSnapshot } from '../../../store/persistence/storage';
import {
  ACTIVE_PROFILE_ID,
  clearProfileLocalStorage,
  findConflictingWebdavProfile,
  scopedKey,
} from '../../../services/profileStorage';
import { version as APP_VERSION } from '../../../../package.json';
import { normalizePluginCustomIcons } from '../../../store/normalizers/persistedState';
import { createInitialDiscoveryRuntimeState } from '../../../store/helpers/discoveryChannelState';
import { normalizeAICacheSettings } from '../../../store/schema';
import { resolveKnownThemePresetId } from '../../../constants/themePresets';
import { weeklyIssuesStorage } from '../../../services/weeklyIssuesStorage';
import { xTweetStorage } from '../../../services/xTweetStorage';
import { telegramStorage } from '../../../services/telegramStorage';
import { releaseSummaryCacheStorage } from '../../../services/releaseSummaryCacheStorage';
import { localSnippetStorage } from '../../../services/localSnippetStorage';
import { gistFolderStorage } from '../../../services/gistFolderStorage';
import { sanitizeFolders } from '../../../utils/gistFolderUtils';
import { clearHealthEnrichmentCache } from '../../../services/repositoryHealthEnrichmentCache';
import { abortXTweetSync } from '../../../services/xTweetService';
import { abortTelegramSync } from '../../../services/telegramService';
import { clearEncryptedXAuthViaDesktop } from '../../../services/electronProxy';
import { normalizeAssetFilters } from '../../../utils/assetFilters';
import {
  CUSTOM_RELEASE_SOURCE_ID,
  WATCH_CUSTOM_RELEASE_SOURCE_ID,
  mergeReleaseSourceSettings,
  normalizeReleaseSourceSettings,
} from '../../../utils/releaseSources';
import type {
  DeleteConfirmation,
  DeleteOperation,
  ExportData,
  ExportItemOption,
  ImportPreviewState,
  OperationLog,
} from '../../../components/settings/data-management/types';

const MASKED_SECRET = '***';

const isRealSecret = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value !== MASKED_SECRET;

const resolveImportedSecret = (wasIncluded: boolean, incoming: unknown, fallback = ''): string =>
  wasIncluded && isRealSecret(incoming) ? incoming : fallback;

const isJsonFile = (file: File): boolean => {
  const fileName = file.name.toLowerCase();
  const mimeType = file.type.toLowerCase();
  return (
    fileName.endsWith('.json') ||
    mimeType === 'application/json' ||
    mimeType === 'text/json' ||
    mimeType.endsWith('+json')
  );
};

export const hasMaskedSecrets = (data: ExportData['data']): boolean => {
  return !!(
    data.aiConfigs?.some((config) => config.apiKey === MASKED_SECRET) ||
    data.webdavConfigs?.some((config) => config.password === MASKED_SECRET) ||
    data.proxyConfig?.password === MASKED_SECRET ||
    data.rpcDownloadConfig?.secret === MASKED_SECRET ||
    data.backendApiSecret === MASKED_SECRET
  );
};

const UI_SETTINGS_DATA_KEYS = [
  'theme',
  'themeMode',
  'themePreset',
  'themePresetLight',
  'themePresetDark',
  'language',
  'isSidebarCollapsed',
  'releaseViewMode',
  'releaseSelectedFilters',
  'releaseSearchQuery',
  'releaseExpandedRepositories',
  'pluginCustomIcons',
  'aiCacheSettings',
  'proxyConfig',
  'rpcDownloadConfig',
  'backendApiSecret',
] as const;

const IMPORT_DATA_KEYS = [
  'repositories',
  'releases',
  'aiConfigs',
  'webdavConfigs',
  'customCategories',
  'assetFilters',
  'discoveryRepos',
  'discoveryTotalCount',
  'discoveryHasMore',
  'discoveryNextPage',
  'subscriptionRepos',
  'subscriptionLastRefresh',
  'subscriptionChannels',
  'releaseSubscriptions',
  'releaseSourceSettings',
  'readReleases',
  'searchFilters',
  'hiddenDefaultCategoryIds',
  'defaultCategoryOverrides',
  'categoryOrder',
] as const;

const IMPORT_KEY_ALIASES: Record<string, string> = {
  discoveryTotalCount: 'discoveryRepos',
  discoveryHasMore: 'discoveryRepos',
  discoveryNextPage: 'discoveryRepos',
  subscriptionLastRefresh: 'subscriptionRepos',
  subscriptionChannels: 'subscriptionRepos',
  hiddenDefaultCategoryIds: 'customCategories',
  defaultCategoryOverrides: 'customCategories',
  categoryOrder: 'customCategories',
  releaseSourceSettings: 'releaseSubscriptions',
  readReleases: 'releaseSubscriptions',
};

export const resolveImportTypes = (data: ExportData['data']): string[] => {
  const present = Array.from(
    new Set(
      IMPORT_DATA_KEYS.filter((key) => data[key] !== undefined).map(
        (key) => IMPORT_KEY_ALIASES[key] ?? key,
      ),
    ),
  );
  if (UI_SETTINGS_DATA_KEYS.some((key) => data[key] !== undefined)) {
    present.push('uiSettings');
  }
  return present;
};

export interface CleanupSuggestionData {
  key: 'oldReleases' | 'discoveryCache' | 'unanalyzedRepos' | 'readReleases';
  label: string;
  description: string;
  count: number;
}

export function useDataManagementActions(t: TranslateFn) {
  const {
    user,
    language,
    repositories,
    releases,
    aiConfigs,
    webdavConfigs,
    customCategories,
    defaultCategoryOverrides,
    hiddenDefaultCategoryIds,
    assetFilters,
    discoveryRepos,
    subscriptionRepos,
    releaseSubscriptions,
    releaseSourceSettings,
    readReleases,
    setRepositories,
    setReleases,
    setBackendApiSecret,
  } = useAppStore(
    useShallow((state) => ({
      user: state.user,
      language: state.language,
      repositories: state.repositories,
      releases: state.releases,
      aiConfigs: state.aiConfigs,
      webdavConfigs: state.webdavConfigs,
      customCategories: state.customCategories,
      defaultCategoryOverrides: state.defaultCategoryOverrides,
      hiddenDefaultCategoryIds: state.hiddenDefaultCategoryIds,
      assetFilters: state.assetFilters,
      discoveryRepos: state.discoveryRepos,
      subscriptionRepos: state.subscriptionRepos,
      releaseSubscriptions: state.releaseSubscriptions,
      releaseSourceSettings: state.releaseSourceSettings,
      readReleases: state.readReleases,
      setRepositories: state.setRepositories,
      setReleases: state.setReleases,
      setBackendApiSecret: state.setBackendApiSecret,
    })),
  );

  const dialog = useOptionalDialog();
  const [confirmation, setConfirmation] = useState<DeleteConfirmation>({
    type: null,
    isOpen: false,
    githubUsernameInput: '',
  });
  const [isDeleting, setIsDeleting] = useState(false);
  const [operationLogs, setOperationLogs] = useState<OperationLog[]>([]);
  const [, setSearchHistoryVersion] = useState(0);
  const [releaseSummaryCacheCount, setReleaseSummaryCacheCount] = useState(0);
  const [isExporting, setIsExporting] = useState(false);
  const [importingMode, setImportingMode] = useState<'merge' | 'replace' | null>(null);
  const isImporting = importingMode !== null;
  const [importPreview, setImportPreview] = useState<ImportPreviewState>({
    data: null,
    isOpen: false,
    fileName: '',
  });

  const exportItems = useMemo<ExportItemOption[]>(
    () => [
      { key: 'repositories', label: t('dataManagementPanel.repositories') },
      { key: 'releases', label: t('dataManagementPanel.releases') },
      { key: 'aiConfigs', label: t('dataManagementPanel.ai-configs') },
      { key: 'webdavConfigs', label: t('dataManagementPanel.webdav-configs') },
      { key: 'customCategories', label: t('dataManagementPanel.categories') },
      { key: 'assetFilters', label: t('dataManagementPanel.asset-filters') },
      { key: 'discoveryRepos', label: t('dataManagementPanel.discovery-data') },
      { key: 'subscriptionRepos', label: t('dataManagementPanel.subscription-data') },
      { key: 'releaseSubscriptions', label: t('dataManagementPanel.release-subscriptions') },
      { key: 'searchFilters', label: t('dataManagementPanel.search-filters') },
      { key: 'uiSettings', label: t('dataManagementPanel.ui-settings') },
    ],
    [t],
  );

  const [selectedExportTypes, setSelectedExportTypes] = useState<string[]>(() =>
    exportItems.map((item) => item.key),
  );

  const addLog = useCallback(
    (operation: string, success: boolean, details?: string) => {
      const newLog: OperationLog = {
        id: Date.now().toString(),
        operation,
        timestamp: formatDate(new Date(), language, { dateStyle: 'medium', timeStyle: 'medium' }),
        success,
        details,
      };
      setOperationLogs((prev) => [newLog, ...prev].slice(0, 50));
    },
    [language],
  );

  const showSuccess = useCallback(
    (message: string) => {
      dialog?.toast(message, 'success');
    },
    [dialog],
  );

  const showError = useCallback(
    (message: string) => {
      dialog?.toast(message, 'error');
    },
    [dialog],
  );

  useEffect(() => {
    let cancelled = false;
    const refreshCount = () => {
      void releaseSummaryCacheStorage
        .count()
        .then((count) => {
          if (!cancelled) setReleaseSummaryCacheCount(count);
        })
        .catch(() => {});
    };
    refreshCount();
    const unsubscribe = releaseSummaryCacheStorage.subscribe(refreshCount);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  const clearAllStorage = async () => {
    // Only clear the active profile's scoped localStorage/sessionStorage keys.
    // Never wipe gsm:profiles, gsm:active-profile, gsm:pending-seed,
    // github-stars-manager-backend-url, or other profiles' data.
    clearProfileLocalStorage(ACTIVE_PROFILE_ID);
    clearHealthEnrichmentCache(ACTIVE_PROFILE_ID);

    // Clear IndexedDB - only remove the active profile's persisted snapshot.
    // 走持久化层的串行删除：除磁盘清扫外，还会在串行写链上取消待写、完成删除并
    // 重置分片判脏簿记——直接调底层 removeItem 会让随后的 store 重置写入以过期
    // 基准判脏，只补写部分分片，而 meta 仍声明全部分片。
    // 必须 await 删除真正落盘（zustand v4 的 clearStorage 不回传 Promise）：
    // 若链上还有排队的大写入，2 秒后的 reload 可能早于删除提交，数据复活。
    try {
      await removePersistedSnapshot(
        useAppStore.persist.getOptions().name ?? scopedKey('github-stars-manager'),
      );
    } catch (error) {
      console.error('Failed to clear IndexedDB', error);
      throw new Error('IndexedDB clear failed');
    }
  };

  const deleteRepositories = async () => {
    try {
      setRepositories([], { allowEmpty: true });
      addLog(t('dataManagementPanel.delete-stars-repositories'), true);
      showSuccess(t('dataManagementPanel.stars-repositories-deleted'));
    } catch (error) {
      addLog(t('dataManagementPanel.delete-stars-repositories'), false, String(error));
      showError(t('dataManagementPanel.delete-failed-please-try-again'));
      throw error;
    }
  };

  const deleteReleases = async () => {
    try {
      setReleases([], { allowEmpty: true });
      const store = typeof useAppStore.getState === 'function' ? useAppStore.getState() : null;
      if (store) {
        const repoUpdates = store.repositories
          .filter((repo) => repo.has_fetched_releases || repo.last_release_fetch_time !== undefined)
          .map((repo) => ({
            id: repo.id,
            patch: { has_fetched_releases: false, last_release_fetch_time: undefined },
          }));
        if (repoUpdates.length > 0 && typeof store.updateRepositoriesMetadata === 'function') {
          store.updateRepositoriesMetadata(repoUpdates);
        }

        const sourceUpdates = [
          ...(store.releaseSourceSettings?.watchCustomReleaseRepos || [])
            .filter(
              (repo) => repo.has_fetched_releases || repo.last_release_fetch_time !== undefined,
            )
            .map((repo) => ({
              sourceId: WATCH_CUSTOM_RELEASE_SOURCE_ID,
              fullName: repo.full_name,
              updates: { has_fetched_releases: false, last_release_fetch_time: undefined },
            })),
          ...(store.releaseSourceSettings?.customReleaseRepos || [])
            .filter(
              (repo) => repo.has_fetched_releases || repo.last_release_fetch_time !== undefined,
            )
            .map((repo) => ({
              sourceId: CUSTOM_RELEASE_SOURCE_ID,
              fullName: repo.full_name,
              updates: { has_fetched_releases: false, last_release_fetch_time: undefined },
            })),
        ];
        if (
          sourceUpdates.length > 0 &&
          typeof store.updateReleaseSourceRepositories === 'function'
        ) {
          store.updateReleaseSourceRepositories(sourceUpdates);
        }
      }
      addLog(t('dataManagementPanel.delete-release-records'), true);
      showSuccess(t('dataManagementPanel.release-records-deleted'));
    } catch (error) {
      addLog(t('dataManagementPanel.delete-release-records'), false, String(error));
      showError(t('dataManagementPanel.delete-failed-please-try-again'));
      throw error;
    }
  };

  const deleteAIConfigs = async () => {
    try {
      const store = useAppStore.getState();
      store.setAIConfigs([]);
      store.setActiveAIConfig(null);
      addLog(t('dataManagementPanel.delete-ai-service-configs'), true);
      showSuccess(t('dataManagementPanel.ai-service-configs-deleted'));
    } catch (error) {
      addLog(t('dataManagementPanel.delete-ai-service-configs'), false, String(error));
      showError(t('dataManagementPanel.delete-failed-please-try-again'));
      throw error;
    }
  };

  const deleteWebDAVConfigs = async () => {
    try {
      const store = useAppStore.getState();
      store.setWebDAVConfigs([]);
      store.setActiveWebDAVConfig(null);
      addLog(t('dataManagementPanel.delete-webdav-sync-configs'), true);
      showSuccess(t('dataManagementPanel.webdav-sync-configs-deleted'));
    } catch (error) {
      addLog(t('dataManagementPanel.delete-webdav-sync-configs'), false, String(error));
      showError(t('dataManagementPanel.delete-failed-please-try-again'));
      throw error;
    }
  };

  const deleteCategorySettings = async () => {
    try {
      const store = useAppStore.getState();
      // 先复制分类数组，避免在迭代过程中修改原数组
      const categoriesToDelete = [...store.customCategories];
      // Reset category-related state
      for (const cat of categoriesToDelete) {
        store.deleteCustomCategory(cat.id);
      }
      // Clear hidden default categories and reset category-related settings
      useAppStore.setState({
        hiddenDefaultCategoryIds: [],
        defaultCategoryOverrides: {},
        categoryOrder: [],
        collapsedSidebarCategoryCount: 20,
        isSidebarCollapsed: false,
      });
      addLog(t('dataManagementPanel.delete-category-display-settings'), true);
      showSuccess(t('dataManagementPanel.category-display-settings-deleted'));
    } catch (error) {
      addLog(t('dataManagementPanel.delete-category-display-settings'), false, String(error));
      showError(t('dataManagementPanel.delete-failed-please-try-again'));
      throw error;
    }
  };

  const deleteAssetFilters = async () => {
    try {
      useAppStore.setState({ assetFilters: [] });
      addLog(t('dataManagementPanel.delete-asset-filter-presets'), true);
      showSuccess(t('dataManagementPanel.asset-filter-presets-deleted'));
    } catch (error) {
      addLog(t('dataManagementPanel.delete-asset-filter-presets'), false, String(error));
      showError(t('dataManagementPanel.delete-failed-please-try-again'));
      throw error;
    }
  };

  const deleteDiscoveryData = useCallback(async () => {
    try {
      // 在清理前先中止并等待进行中的推文与 Telegram 同步，防止并发写入导致清理后脏数据写回
      await abortXTweetSync();
      await abortTelegramSync();
      // 周刊/推文/Telegram 频道数据在独立 IndexedDB，一并清空
      await weeklyIssuesStorage.clearAll();
      await xTweetStorage.clearAll();
      await telegramStorage.clearAll();
      useAppStore.setState(createInitialDiscoveryRuntimeState({ includeLoading: false }));
      addLog(t('dataManagementPanel.delete-discovery-cache-data'), true);
      showSuccess(t('dataManagementPanel.discovery-cache-data-deleted'));
    } catch (error) {
      addLog(t('dataManagementPanel.delete-discovery-cache-data'), false, String(error));
      showError(t('dataManagementPanel.delete-failed-please-try-again'));
      throw error;
    }
  }, [addLog, showSuccess, showError, t]);

  const deleteSubscriptionData = async () => {
    try {
      useAppStore.setState({
        subscriptionRepos: {
          'most-stars': [],
          'most-forks': [],
          'most-dev': [],
          trending: [],
        },
      });
      addLog(t('dataManagementPanel.delete-subscription-feed-cache'), true);
      showSuccess(t('dataManagementPanel.subscription-feed-cache-deleted'));
    } catch (error) {
      addLog(t('dataManagementPanel.delete-subscription-feed-cache'), false, String(error));
      showError(t('dataManagementPanel.delete-failed-please-try-again'));
      throw error;
    }
  };

  const deleteReleaseSubscriptions = async () => {
    try {
      useAppStore.setState({
        releaseSubscriptions: new Set<number>(),
        releaseSourceSettings: normalizeReleaseSourceSettings(null),
        readReleases: new Set<number>(),
      });
      const store = typeof useAppStore.getState === 'function' ? useAppStore.getState() : null;
      if (store && typeof store.updateRepositoriesMetadata === 'function') {
        const repoUpdates = store.repositories
          .filter(
            (repo) =>
              repo.subscribed_to_releases ||
              repo.has_fetched_releases ||
              repo.last_release_fetch_time !== undefined,
          )
          .map((repo) => ({
            id: repo.id,
            patch: {
              subscribed_to_releases: false,
              has_fetched_releases: false,
              last_release_fetch_time: undefined,
            },
          }));
        if (repoUpdates.length > 0) {
          store.updateRepositoriesMetadata(repoUpdates);
        }
      }
      addLog(t('dataManagementPanel.delete-release-subscriptions-read'), true);
      showSuccess(t('dataManagementPanel.release-subscriptions-read-deleted'));
    } catch (error) {
      addLog(t('dataManagementPanel.delete-release-subscriptions-read'), false, String(error));
      showError(t('dataManagementPanel.delete-failed-please-try-again'));
      throw error;
    }
  };

  const deleteReleaseSummaryCache = async () => {
    try {
      await releaseSummaryCacheStorage.clearAll();
      setReleaseSummaryCacheCount(0);
      addLog(t('dataManagementPanel.delete-release-summary-cache'), true);
      showSuccess(t('dataManagementPanel.release-summary-cache-deleted'));
    } catch (error) {
      addLog(t('dataManagementPanel.delete-release-summary-cache'), false, String(error));
      showError(t('dataManagementPanel.delete-failed-please-try-again'));
      throw error;
    }
  };

  const deleteSearchHistory = async () => {
    try {
      useAppStore.setState({
        searchFilters: {
          query: '',
          tags: [],
          languages: [],
          platforms: [],
          licenses: [],
          sortBy: 'stars',
          sortOrder: 'desc',
          isAnalyzed: undefined,
          isSubscribed: undefined,
        },
      });
      localStorage.removeItem(scopedKey('github-stars-search-history'));
      localStorage.removeItem(scopedKey('lastSearchTime'));
      setSearchHistoryVersion((v) => v + 1);
      addLog(t('dataManagementPanel.delete-search-history'), true);
      showSuccess(t('dataManagementPanel.search-history-deleted'));
    } catch (error) {
      addLog(t('dataManagementPanel.delete-search-history'), false, String(error));
      showError(t('dataManagementPanel.delete-failed-please-try-again'));
      throw error;
    }
  };

  const exportData = useCallback(
    async (selectedTypes: string[]) => {
      setIsExporting(true);
      try {
        const store = useAppStore.getState();
        const includeKeys = store.includeKeysInBackup;

        const exportDataObj: ExportData = {
          version: '1.0',
          exportDate: new Date().toISOString(),
          appVersion: APP_VERSION,
          data: { includeKeysInBackup: includeKeys },
        };

        if (selectedTypes.includes('repositories')) {
          exportDataObj.data.repositories = store.repositories;
        }
        if (selectedTypes.includes('releases')) {
          exportDataObj.data.releases = store.releases;
        }
        if (selectedTypes.includes('aiConfigs')) {
          exportDataObj.data.aiConfigs = includeKeys
            ? store.aiConfigs
            : store.aiConfigs.map((cfg) => ({ ...cfg, apiKey: cfg.apiKey ? MASKED_SECRET : '' }));
        }
        if (selectedTypes.includes('webdavConfigs')) {
          exportDataObj.data.webdavConfigs = includeKeys
            ? store.webdavConfigs
            : store.webdavConfigs.map((cfg) => ({
                ...cfg,
                password: cfg.password ? MASKED_SECRET : '',
              }));
        }
        if (selectedTypes.includes('customCategories')) {
          exportDataObj.data.customCategories = store.customCategories;
          exportDataObj.data.hiddenDefaultCategoryIds = store.hiddenDefaultCategoryIds;
          exportDataObj.data.defaultCategoryOverrides = store.defaultCategoryOverrides;
          exportDataObj.data.categoryOrder = store.categoryOrder;
        }
        if (selectedTypes.includes('customCategories') || selectedTypes.includes('repositories')) {
          const [persistedSnippets, persistedFolders] = await Promise.all([
            localSnippetStorage.loadAll(),
            gistFolderStorage.loadSnapshot(),
          ]);
          const snippetsToExport =
            (store.localSnippets?.length ?? 0) > 0 ? store.localSnippets : persistedSnippets;
          const foldersToExport =
            (store.gistFolders?.length ?? 0) > 0 ? store.gistFolders : persistedFolders.folders;
          const folderMapToExport =
            Object.keys(store.snippetFolderMap ?? {}).length > 0
              ? store.snippetFolderMap
              : persistedFolders.snippetFolderMap;
          if (snippetsToExport.length > 0) {
            exportDataObj.data.localSnippets = snippetsToExport;
          }
          if (foldersToExport.length > 0) {
            exportDataObj.data.gistFolders = foldersToExport;
          }
          if (Object.keys(folderMapToExport).length > 0) {
            exportDataObj.data.snippetFolderMap = folderMapToExport;
          }
        }
        if (selectedTypes.includes('assetFilters')) {
          exportDataObj.data.assetFilters = store.assetFilters;
        }
        if (selectedTypes.includes('discoveryRepos')) {
          exportDataObj.data.discoveryRepos = store.discoveryRepos;
          exportDataObj.data.discoveryTotalCount = store.discoveryTotalCount;
          exportDataObj.data.discoveryHasMore = store.discoveryHasMore;
          exportDataObj.data.discoveryNextPage = store.discoveryNextPage;
        }
        if (selectedTypes.includes('subscriptionRepos')) {
          exportDataObj.data.subscriptionRepos = store.subscriptionRepos;
          exportDataObj.data.subscriptionLastRefresh = store.subscriptionLastRefresh;
          exportDataObj.data.subscriptionChannels = store.subscriptionChannels;
        }
        if (selectedTypes.includes('releaseSubscriptions')) {
          exportDataObj.data.releaseSubscriptions = Array.from(store.releaseSubscriptions);
          exportDataObj.data.releaseSourceSettings = store.releaseSourceSettings;
          exportDataObj.data.readReleases = Array.from(store.readReleases);
        }
        if (selectedTypes.includes('searchFilters')) {
          exportDataObj.data.searchFilters = store.searchFilters;
        }
        if (selectedTypes.includes('uiSettings')) {
          exportDataObj.data.themeMode = store.themeMode;
          exportDataObj.data.themePresetLight = store.themePresetLight;
          exportDataObj.data.themePresetDark = store.themePresetDark;
          exportDataObj.data.language = store.language;
          exportDataObj.data.isSidebarCollapsed = store.isSidebarCollapsed;
          exportDataObj.data.releaseViewMode = store.releaseViewMode;
          exportDataObj.data.releaseSelectedFilters = store.releaseSelectedFilters;
          exportDataObj.data.releaseSearchQuery = store.releaseSearchQuery;
          exportDataObj.data.releaseExpandedRepositories = Array.from(
            store.releaseExpandedRepositories,
          );
          exportDataObj.data.pluginCustomIcons = store.pluginCustomIcons;
          exportDataObj.data.aiCacheSettings = store.aiCacheSettings;
        }

        // Export special configs (proxy, RPC, backend secret) only when uiSettings is selected
        if (selectedTypes.includes('uiSettings')) {
          exportDataObj.data.proxyConfig = includeKeys
            ? store.proxyConfig
            : { ...store.proxyConfig, password: store.proxyConfig.password ? MASKED_SECRET : '' };

          exportDataObj.data.rpcDownloadConfig = includeKeys
            ? store.rpcDownloadConfig
            : {
                ...store.rpcDownloadConfig,
                secret: store.rpcDownloadConfig.secret ? MASKED_SECRET : '',
              };

          exportDataObj.data.backendApiSecret = includeKeys
            ? store.backendApiSecret
            : store.backendApiSecret
              ? MASKED_SECRET
              : null;
        }

        const blob = new Blob([JSON.stringify(exportDataObj, null, 2)], {
          type: 'application/json',
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `github-stars-manager-backup-${new Date().toISOString().split('T')[0]}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);

        addLog(t('dataManagementPanel.export-data'), true);
        showSuccess(t('dataManagementPanel.data-exported-successfully'));
      } catch (error) {
        addLog(t('dataManagementPanel.export-data'), false, String(error));
        showError(t('dataManagementPanel.export-failed-please-try-again'));
      } finally {
        setIsExporting(false);
      }
    },
    [addLog, showSuccess, showError, t],
  );

  const processImportFile = useCallback(
    (file: File) => {
      if (!isJsonFile(file)) {
        showError(t('dataManagementPanel.failed-to-parse-file-ensure-it-is-a-valid-json-f'));
        return;
      }

      const reader = new FileReader();
      reader.onload = (e) => {
        try {
          const content = e.target?.result as string;
          const data = JSON.parse(content) as ExportData;

          if (!data.version || !data.data) {
            showError(t('dataManagementPanel.invalid-backup-file-format'));
            return;
          }

          setImportPreview({ data, isOpen: true, fileName: file.name });
        } catch {
          showError(t('dataManagementPanel.failed-to-parse-file-ensure-it-is-a-valid-json-f'));
        }
      };
      reader.onerror = () => {
        showError(t('dataManagementPanel.failed-to-parse-file-ensure-it-is-a-valid-json-f'));
      };
      reader.readAsText(file);
    },
    [showError, t],
  );

  const handleImportFile = useCallback(
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (file) {
        processImportFile(file);
      }
      event.target.value = '';
    },
    [processImportFile],
  );

  const importData = useCallback(
    async (selectedTypes: string[], mode: 'merge' | 'replace') => {
      if (!importPreview.data) return;

      setImportingMode(mode);
      try {
        const store = useAppStore.getState();
        const importedData = importPreview.data.data;
        // Legacy compatibility: treat missing flag as true (older exports contained keys)
        const wasIncluded = importedData.includeKeysInBackup ?? true;
        let skippedWebdavConflicts = 0;
        let firstConflictAccount = '';

        if (mode === 'replace') {
          if (selectedTypes.includes('repositories') && importedData.repositories) {
            store.setRepositories(importedData.repositories, { allowEmpty: true });
          }
          if (selectedTypes.includes('releases') && importedData.releases) {
            store.setReleases(importedData.releases, { allowEmpty: true });
          }
          if (selectedTypes.includes('aiConfigs') && importedData.aiConfigs) {
            const restoredConfigs = importedData.aiConfigs.map((cfg) => ({
              ...cfg,
              apiKey: resolveImportedSecret(
                wasIncluded,
                cfg.apiKey,
                store.aiConfigs.find((c) => c.id === cfg.id)?.apiKey || '',
              ),
            }));
            store.setAIConfigs(restoredConfigs);
          }
          if (selectedTypes.includes('webdavConfigs') && importedData.webdavConfigs) {
            const restoredConfigs = importedData.webdavConfigs.map((cfg) => ({
              ...cfg,
              password: resolveImportedSecret(
                wasIncluded,
                cfg.password,
                store.webdavConfigs.find((c) => c.id === cfg.id)?.password || '',
              ),
            }));
            const nonConflictingConfigs = restoredConfigs.filter((cfg) => {
              const conflict = findConflictingWebdavProfile(cfg.url, cfg.path);
              if (conflict) {
                skippedWebdavConflicts += 1;
                if (!firstConflictAccount) firstConflictAccount = conflict.login || conflict.id;
                return false;
              }
              return true;
            });
            store.setWebDAVConfigs(nonConflictingConfigs);
          }
          if (selectedTypes.includes('customCategories')) {
            if (importedData.customCategories) {
              useAppStore.setState({ customCategories: importedData.customCategories });
            }
            if (importedData.hiddenDefaultCategoryIds) {
              useAppStore.setState({
                hiddenDefaultCategoryIds: importedData.hiddenDefaultCategoryIds,
              });
            }
            if (importedData.defaultCategoryOverrides) {
              useAppStore.setState({
                defaultCategoryOverrides: importedData.defaultCategoryOverrides,
              });
            }
            if (importedData.categoryOrder) {
              useAppStore.setState({ categoryOrder: importedData.categoryOrder });
            }
          }
          if (selectedTypes.includes('assetFilters') && Array.isArray(importedData.assetFilters)) {
            useAppStore.setState({
              assetFilters: normalizeAssetFilters(importedData.assetFilters),
            });
          }
          if (selectedTypes.includes('discoveryRepos')) {
            if (importedData.discoveryRepos) {
              useAppStore.setState({ discoveryRepos: importedData.discoveryRepos });
            }
            if (importedData.discoveryTotalCount) {
              useAppStore.setState({ discoveryTotalCount: importedData.discoveryTotalCount });
            }
            if (importedData.discoveryHasMore) {
              useAppStore.setState({ discoveryHasMore: importedData.discoveryHasMore });
            }
            if (importedData.discoveryNextPage) {
              useAppStore.setState({ discoveryNextPage: importedData.discoveryNextPage });
            }
          }
          if (selectedTypes.includes('subscriptionRepos')) {
            if (importedData.subscriptionRepos) {
              useAppStore.setState({ subscriptionRepos: importedData.subscriptionRepos });
            }
            if (importedData.subscriptionLastRefresh) {
              useAppStore.setState({
                subscriptionLastRefresh: importedData.subscriptionLastRefresh,
              });
            }
            if (importedData.subscriptionChannels) {
              useAppStore.setState({ subscriptionChannels: importedData.subscriptionChannels });
            }
          }
          if (selectedTypes.includes('releaseSubscriptions')) {
            if (importedData.releaseSubscriptions !== undefined) {
              useAppStore.setState({
                releaseSubscriptions: new Set(importedData.releaseSubscriptions || []),
              });
            }
            if (importedData.releaseSourceSettings !== undefined) {
              store.setReleaseSourceSettings(
                normalizeReleaseSourceSettings(importedData.releaseSourceSettings || null),
              );
            }
            if (importedData.readReleases !== undefined) {
              useAppStore.setState({ readReleases: new Set(importedData.readReleases || []) });
            }
          }
          if (selectedTypes.includes('searchFilters') && importedData.searchFilters) {
            // 旧备份可能缺少新增的 licenses 字段，导入时默认 [] 保持 SearchFilters 契约
            const importedFilters = importedData.searchFilters;
            useAppStore.setState({
              searchFilters: {
                ...importedFilters,
                licenses: importedFilters.licenses ?? [],
              },
            });
          }
          if (selectedTypes.includes('uiSettings')) {
            const importedMode =
              importedData.themeMode === 'light' ||
              importedData.themeMode === 'dark' ||
              importedData.themeMode === 'system'
                ? importedData.themeMode
                : importedData.theme === 'light' || importedData.theme === 'dark'
                  ? importedData.theme
                  : null;
            if (importedMode) {
              useAppStore.getState().setThemeMode(importedMode);
            }
            const importedPresetLight =
              resolveKnownThemePresetId(importedData.themePresetLight) ??
              resolveKnownThemePresetId(importedData.themePreset);
            const importedPresetDark =
              resolveKnownThemePresetId(importedData.themePresetDark) ??
              resolveKnownThemePresetId(importedData.themePreset);
            if (importedPresetLight) {
              useAppStore.getState().setThemePresetLight(importedPresetLight);
            }
            if (importedPresetDark) {
              useAppStore.getState().setThemePresetDark(importedPresetDark);
            }
            if (importedData.language) {
              useAppStore.setState({ language: importedData.language });
            }
            if (typeof importedData.isSidebarCollapsed === 'boolean') {
              useAppStore.setState({ isSidebarCollapsed: importedData.isSidebarCollapsed });
            }
            if (
              importedData.releaseViewMode === 'timeline' ||
              importedData.releaseViewMode === 'repository'
            ) {
              useAppStore.setState({ releaseViewMode: importedData.releaseViewMode });
            }
            if (importedData.releaseSelectedFilters) {
              useAppStore.setState({ releaseSelectedFilters: importedData.releaseSelectedFilters });
            }
            if (importedData.releaseSearchQuery !== undefined) {
              useAppStore.setState({ releaseSearchQuery: importedData.releaseSearchQuery });
            }
            if (importedData.releaseExpandedRepositories) {
              useAppStore.setState({
                releaseExpandedRepositories: new Set(importedData.releaseExpandedRepositories),
              });
            }
            if (importedData.pluginCustomIcons !== undefined) {
              useAppStore.setState({
                pluginCustomIcons: normalizePluginCustomIcons(importedData.pluginCustomIcons),
              });
            }
            if (importedData.aiCacheSettings !== undefined) {
              useAppStore.setState({
                aiCacheSettings: normalizeAICacheSettings(importedData.aiCacheSettings),
              });
            }
          }

          // Import special configs (proxy, RPC, backend secret) only if they exist in backup
          if (importedData.proxyConfig) {
            const restoredProxy = {
              ...importedData.proxyConfig,
              password: resolveImportedSecret(
                wasIncluded,
                importedData.proxyConfig.password,
                store.proxyConfig.password,
              ),
            };
            useAppStore.setState({ proxyConfig: restoredProxy });
          }

          if (importedData.rpcDownloadConfig) {
            const restoredRpc = {
              ...importedData.rpcDownloadConfig,
              secret: resolveImportedSecret(
                wasIncluded,
                importedData.rpcDownloadConfig.secret,
                store.rpcDownloadConfig.secret,
              ),
            };
            useAppStore.setState({ rpcDownloadConfig: restoredRpc });
          }

          if (
            wasIncluded &&
            importedData.backendApiSecret !== undefined &&
            isRealSecret(importedData.backendApiSecret)
          ) {
            setBackendApiSecret(importedData.backendApiSecret);
          }

          if (Array.isArray(importedData.localSnippets)) {
            const normalizedLocal = importedData.localSnippets.map((item) => ({
              ...item,
              storageScope: 'local' as const,
            }));
            await localSnippetStorage.replaceAll(normalizedLocal);
            store.setLocalSnippets?.(normalizedLocal);
          }
          if (Array.isArray(importedData.gistFolders) || importedData.snippetFolderMap) {
            const sanitizedFolders = sanitizeFolders(importedData.gistFolders ?? []);
            const validIds = new Set(sanitizedFolders.map((f) => f.id));
            const nextMap: Record<string, string> = {};
            for (const [gistId, folderId] of Object.entries(importedData.snippetFolderMap ?? {})) {
              if (validIds.has(folderId)) {
                nextMap[gistId] = folderId;
              }
            }
            await gistFolderStorage.saveSnapshot({
              folders: sanitizedFolders,
              snippetFolderMap: nextMap,
            });
            store.setGistFolders?.(sanitizedFolders);
            store.setSnippetFolderMap?.(nextMap);
          }
        } else {
          if (selectedTypes.includes('repositories') && importedData.repositories) {
            const existingIds = new Set(store.repositories.map((r) => r.id));
            const newRepos = importedData.repositories.filter((r) => !existingIds.has(r.id));
            store.setRepositories([...store.repositories, ...newRepos]);
          }
          if (selectedTypes.includes('releases') && importedData.releases) {
            const existingIds = new Set(store.releases.map((r) => r.id));
            const newReleases = importedData.releases.filter((r) => !existingIds.has(r.id));
            store.setReleases([...store.releases, ...newReleases]);
          }
          if (selectedTypes.includes('aiConfigs') && importedData.aiConfigs) {
            const existingIds = new Set(store.aiConfigs.map((c) => c.id));
            const newConfigs = importedData.aiConfigs
              .filter((c) => !existingIds.has(c.id))
              .map((cfg) => ({
                ...cfg,
                apiKey: resolveImportedSecret(wasIncluded, cfg.apiKey),
              }));
            store.setAIConfigs([...store.aiConfigs, ...newConfigs]);
          }
          if (selectedTypes.includes('webdavConfigs') && importedData.webdavConfigs) {
            const existingIds = new Set(store.webdavConfigs.map((c) => c.id));
            const newConfigs = importedData.webdavConfigs
              .filter((c) => !existingIds.has(c.id))
              .filter((cfg) => {
                const conflict = findConflictingWebdavProfile(cfg.url, cfg.path);
                if (conflict) {
                  skippedWebdavConflicts += 1;
                  if (!firstConflictAccount) firstConflictAccount = conflict.login || conflict.id;
                  return false;
                }
                return true;
              })
              .map((cfg) => ({
                ...cfg,
                password: resolveImportedSecret(wasIncluded, cfg.password),
              }));
            store.setWebDAVConfigs([...store.webdavConfigs, ...newConfigs]);
          }
          if (selectedTypes.includes('customCategories')) {
            if (importedData.customCategories) {
              const existingIds = new Set(store.customCategories.map((c) => c.id));
              const newCategories = importedData.customCategories.filter(
                (c) => !existingIds.has(c.id),
              );
              useAppStore.setState({
                customCategories: [...store.customCategories, ...newCategories],
              });
            }
            if (importedData.hiddenDefaultCategoryIds) {
              const current = useAppStore.getState().hiddenDefaultCategoryIds;
              useAppStore.setState({
                hiddenDefaultCategoryIds: Array.from(
                  new Set([...current, ...importedData.hiddenDefaultCategoryIds]),
                ),
              });
            }
            if (importedData.defaultCategoryOverrides) {
              useAppStore.setState({
                defaultCategoryOverrides: {
                  ...useAppStore.getState().defaultCategoryOverrides,
                  ...importedData.defaultCategoryOverrides,
                },
              });
            }
            if (importedData.categoryOrder) {
              const current = useAppStore.getState().categoryOrder;
              useAppStore.setState({
                categoryOrder: Array.from(new Set([...current, ...importedData.categoryOrder])),
              });
            }
          }
          if (selectedTypes.includes('assetFilters') && Array.isArray(importedData.assetFilters)) {
            const existingIds = new Set(store.assetFilters.map((f) => f.id));
            const newFilters = normalizeAssetFilters(importedData.assetFilters).filter(
              (f) => !existingIds.has(f.id),
            );
            useAppStore.setState({ assetFilters: [...store.assetFilters, ...newFilters] });
          }
          if (selectedTypes.includes('discoveryRepos')) {
            const currentStore = useAppStore.getState();
            if (importedData.discoveryRepos) {
              const mergedDiscoveryRepos = { ...currentStore.discoveryRepos };
              Object.entries(importedData.discoveryRepos).forEach(([channel, repos]) => {
                const typedChannel = channel as keyof typeof currentStore.discoveryRepos;
                const existingIds = new Set(
                  (currentStore.discoveryRepos[typedChannel] || []).map((repo) => repo.id),
                );
                mergedDiscoveryRepos[typedChannel] = [
                  ...(currentStore.discoveryRepos[typedChannel] || []),
                  ...repos.filter((repo) => !existingIds.has(repo.id)),
                ];
              });
              useAppStore.setState({ discoveryRepos: mergedDiscoveryRepos });
            }
            if (importedData.discoveryTotalCount) {
              useAppStore.setState({
                discoveryTotalCount: {
                  ...useAppStore.getState().discoveryTotalCount,
                  ...importedData.discoveryTotalCount,
                },
              });
            }
            if (importedData.discoveryHasMore) {
              useAppStore.setState({
                discoveryHasMore: {
                  ...useAppStore.getState().discoveryHasMore,
                  ...importedData.discoveryHasMore,
                },
              });
            }
            if (importedData.discoveryNextPage) {
              useAppStore.setState({
                discoveryNextPage: {
                  ...useAppStore.getState().discoveryNextPage,
                  ...importedData.discoveryNextPage,
                },
              });
            }
          }
          if (selectedTypes.includes('subscriptionRepos')) {
            const currentStore = useAppStore.getState();
            if (importedData.subscriptionRepos) {
              const mergedSubscriptionRepos = { ...currentStore.subscriptionRepos };
              Object.entries(importedData.subscriptionRepos).forEach(([channel, repos]) => {
                const existingIds = new Set(
                  (currentStore.subscriptionRepos[channel] || []).map((repo) => repo.id),
                );
                mergedSubscriptionRepos[channel] = [
                  ...(currentStore.subscriptionRepos[channel] || []),
                  ...repos.filter((repo) => !existingIds.has(repo.id)),
                ];
              });
              useAppStore.setState({ subscriptionRepos: mergedSubscriptionRepos });
            }
            if (importedData.subscriptionLastRefresh) {
              useAppStore.setState({
                subscriptionLastRefresh: {
                  ...useAppStore.getState().subscriptionLastRefresh,
                  ...importedData.subscriptionLastRefresh,
                },
              });
            }
            if (importedData.subscriptionChannels) {
              const existingChannels = useAppStore.getState().subscriptionChannels;
              const existingIds = new Set(existingChannels.map((channel) => channel.id));
              const newChannels = importedData.subscriptionChannels.filter(
                (channel) => !existingIds.has(channel.id),
              );
              useAppStore.setState({ subscriptionChannels: [...existingChannels, ...newChannels] });
            }
          }
          if (selectedTypes.includes('releaseSubscriptions')) {
            if (importedData.releaseSubscriptions) {
              const existingSubs = store.releaseSubscriptions;
              const newSubs = new Set([
                ...Array.from(existingSubs),
                ...importedData.releaseSubscriptions,
              ]);
              useAppStore.setState({ releaseSubscriptions: newSubs });
            }
            if (importedData.releaseSourceSettings) {
              store.setReleaseSourceSettings(
                mergeReleaseSourceSettings(
                  store.releaseSourceSettings,
                  normalizeReleaseSourceSettings(importedData.releaseSourceSettings),
                ),
              );
            }
            if (importedData.readReleases) {
              const currentReadReleases = useAppStore.getState().readReleases;
              useAppStore.setState({
                readReleases: new Set([...currentReadReleases, ...importedData.readReleases]),
              });
            }
          }
          if (selectedTypes.includes('searchFilters') && importedData.searchFilters) {
            const currentFilters = useAppStore.getState().searchFilters;
            useAppStore.setState({
              searchFilters: {
                ...currentFilters,
                ...importedData.searchFilters,
                licenses: importedData.searchFilters.licenses ?? currentFilters.licenses ?? [],
              },
            });
          }
          if (selectedTypes.includes('uiSettings')) {
            const importedUiSettings = importedData;
            const currentStore = useAppStore.getState();
            const importedMode =
              importedUiSettings.themeMode === 'light' ||
              importedUiSettings.themeMode === 'dark' ||
              importedUiSettings.themeMode === 'system'
                ? importedUiSettings.themeMode
                : importedUiSettings.theme === 'light' || importedUiSettings.theme === 'dark'
                  ? importedUiSettings.theme
                  : null;
            const importedPresetLight =
              resolveKnownThemePresetId(importedUiSettings.themePresetLight) ??
              resolveKnownThemePresetId(importedUiSettings.themePreset);
            const importedPresetDark =
              resolveKnownThemePresetId(importedUiSettings.themePresetDark) ??
              resolveKnownThemePresetId(importedUiSettings.themePreset);
            useAppStore.setState({
              ...(importedMode ? { themeMode: importedMode } : {}),
              ...(importedPresetLight ? { themePresetLight: importedPresetLight } : {}),
              ...(importedPresetDark ? { themePresetDark: importedPresetDark } : {}),
              ...(importedUiSettings.language ? { language: importedUiSettings.language } : {}),
              ...(typeof importedUiSettings.isSidebarCollapsed === 'boolean'
                ? { isSidebarCollapsed: importedUiSettings.isSidebarCollapsed }
                : {}),
              ...(importedUiSettings.releaseViewMode === 'timeline' ||
              importedUiSettings.releaseViewMode === 'repository'
                ? { releaseViewMode: importedUiSettings.releaseViewMode }
                : {}),
              ...(importedUiSettings.releaseSelectedFilters
                ? { releaseSelectedFilters: importedUiSettings.releaseSelectedFilters }
                : {}),
              ...(importedUiSettings.releaseSearchQuery !== undefined
                ? { releaseSearchQuery: importedUiSettings.releaseSearchQuery }
                : {}),
              ...(importedUiSettings.releaseExpandedRepositories
                ? {
                    releaseExpandedRepositories: new Set(
                      importedUiSettings.releaseExpandedRepositories,
                    ),
                  }
                : {}),
              ...(importedUiSettings.pluginCustomIcons !== undefined
                ? {
                    pluginCustomIcons: {
                      ...currentStore.pluginCustomIcons,
                      ...normalizePluginCustomIcons(importedUiSettings.pluginCustomIcons),
                    },
                  }
                : {}),
              ...(importedUiSettings.aiCacheSettings !== undefined
                ? {
                    aiCacheSettings: normalizeAICacheSettings(importedUiSettings.aiCacheSettings),
                  }
                : {}),
            });
            if (importedUiSettings.proxyConfig) {
              const restoredProxy = {
                ...importedUiSettings.proxyConfig,
                password: resolveImportedSecret(
                  wasIncluded,
                  importedUiSettings.proxyConfig.password,
                  currentStore.proxyConfig.password,
                ),
              };
              useAppStore.setState({ proxyConfig: restoredProxy });
            }
            if (importedUiSettings.rpcDownloadConfig) {
              const restoredRpc = {
                ...importedUiSettings.rpcDownloadConfig,
                secret: resolveImportedSecret(
                  wasIncluded,
                  importedUiSettings.rpcDownloadConfig.secret,
                  currentStore.rpcDownloadConfig.secret,
                ),
              };
              useAppStore.setState({ rpcDownloadConfig: restoredRpc });
            }
            if (
              wasIncluded &&
              importedUiSettings.backendApiSecret !== undefined &&
              isRealSecret(importedUiSettings.backendApiSecret)
            ) {
              setBackendApiSecret(importedUiSettings.backendApiSecret);
            }
          }

          if (Array.isArray(importedData.localSnippets)) {
            const existing = await localSnippetStorage.loadAll();
            const existingIds = new Set(existing.map((item) => item.id));
            const incoming = importedData.localSnippets
              .filter((item) => !existingIds.has(item.id))
              .map((item) => ({ ...item, storageScope: 'local' as const }));
            const merged = [...existing, ...incoming];
            await localSnippetStorage.replaceAll(merged);
            store.setLocalSnippets?.(merged);
          }
          if (Array.isArray(importedData.gistFolders) || importedData.snippetFolderMap) {
            const existingSnapshot = await gistFolderStorage.loadSnapshot();
            const existingFolderIds = new Set(existingSnapshot.folders.map((f) => f.id));
            const mergedFolders = sanitizeFolders([
              ...existingSnapshot.folders,
              ...(importedData.gistFolders ?? []).filter((f) => !existingFolderIds.has(f.id)),
            ]);
            const validIds = new Set(mergedFolders.map((f) => f.id));
            const mergedMap: Record<string, string> = { ...existingSnapshot.snippetFolderMap };
            for (const [gistId, folderId] of Object.entries(importedData.snippetFolderMap ?? {})) {
              if (!mergedMap[gistId] && validIds.has(folderId)) {
                mergedMap[gistId] = folderId;
              }
            }
            await gistFolderStorage.saveSnapshot({
              folders: mergedFolders,
              snippetFolderMap: mergedMap,
            });
            store.setGistFolders?.(mergedFolders);
            store.setSnippetFolderMap?.(mergedMap);
          }
        }

        if (skippedWebdavConflicts > 0) {
          showError(
            t('dataManagementPanel.webdav-import-conflict-skipped', {
              count: skippedWebdavConflicts,
              account: firstConflictAccount,
            }),
          );
        }

        // 如果导入的数据包含屏蔽的密钥，提示用户
        if (hasMaskedSecrets(importedData)) {
          showSuccess(t('dataManagementPanel.data-imported-successfully-some-secrets-were-mas'));
        } else {
          showSuccess(t('dataManagementPanel.data-imported-successfully'));
        }

        addLog(t('dataManagementPanel.import-data'), true);
        setImportPreview({ data: null, isOpen: false, fileName: '' });
      } catch (error) {
        addLog(t('dataManagementPanel.import-data'), false, String(error));
        showError(t('dataManagementPanel.import-failed-please-try-again'));
      } finally {
        setImportingMode(null);
      }
    },
    [importPreview, addLog, showSuccess, showError, t, setBackendApiSecret],
  );

  const cleanupSuggestions = useMemo<CleanupSuggestionData[]>(() => {
    const suggestions: CleanupSuggestionData[] = [];
    const now = Date.now();
    const ninetyDaysAgo = now - 90 * 24 * 60 * 60 * 1000;

    const oldReleases = releases.filter((r) => new Date(r.published_at).getTime() < ninetyDaysAgo);
    if (oldReleases.length > 0) {
      suggestions.push({
        key: 'oldReleases',
        label: t('dataManagementPanel.cleanup-old-releases-label'),
        description: t('dataManagementPanel.cleanup-old-releases-desc'),
        count: oldReleases.length,
      });
    }

    const totalDiscoveryRepos = Object.values(discoveryRepos || {}).flat().length;
    if (totalDiscoveryRepos > 100) {
      suggestions.push({
        key: 'discoveryCache',
        label: t('dataManagementPanel.cleanup-discovery-cache-label'),
        description: t('dataManagementPanel.cleanup-discovery-cache-desc'),
        count: totalDiscoveryRepos,
      });
    }

    const unanalyzedRepos = repositories.filter((r) => !r.analyzed_at).length;
    if (unanalyzedRepos > 10) {
      suggestions.push({
        key: 'unanalyzedRepos',
        label: t('dataManagementPanel.cleanup-unanalyzed-repos-label'),
        description: t('dataManagementPanel.cleanup-unanalyzed-repos-desc'),
        count: unanalyzedRepos,
      });
    }

    const releaseIds = new Set(releases.map((r) => r.id));
    let staleReadReleases = 0;
    for (const id of readReleases) {
      if (!releaseIds.has(id)) {
        staleReadReleases++;
      }
    }
    if (staleReadReleases > 0) {
      suggestions.push({
        key: 'readReleases',
        label: t('dataManagementPanel.cleanup-read-releases-label'),
        description: t('dataManagementPanel.cleanup-read-releases-desc'),
        count: staleReadReleases,
      });
    }

    return suggestions;
  }, [releases, discoveryRepos, repositories, readReleases, t]);

  const handleCleanup = useCallback(
    async (key: CleanupSuggestionData['key']) => {
      try {
        switch (key) {
          case 'oldReleases': {
            const now = Date.now();
            const ninetyDaysAgo = now - 90 * 24 * 60 * 60 * 1000;
            const filteredReleases = releases.filter(
              (r) => new Date(r.published_at).getTime() >= ninetyDaysAgo,
            );
            const remainingIds = new Set(filteredReleases.map((r) => r.id));
            const cleanedReadReleases = new Set<number>();
            for (const id of readReleases) {
              if (remainingIds.has(id)) {
                cleanedReadReleases.add(id);
              }
            }
            useAppStore.setState({ releases: filteredReleases, readReleases: cleanedReadReleases });
            break;
          }
          case 'discoveryCache':
            await deleteDiscoveryData();
            return;
          case 'readReleases': {
            const validReleaseIds = new Set(releases.map((r) => r.id));
            const cleanedReadReleases = new Set<number>();
            for (const id of readReleases) {
              if (validReleaseIds.has(id)) {
                cleanedReadReleases.add(id);
              }
            }
            useAppStore.setState({ readReleases: cleanedReadReleases });
            break;
          }
          case 'unanalyzedRepos':
            showSuccess(t('dataManagementPanel.unanalyzed-repos-cannot-be-cleaned-directly-use'));
            return;
        }
        addLog(t('dataManagementPanel.cleanup-data'), true);
        showSuccess(t('dataManagementPanel.data-cleanup-successful'));
      } catch (error) {
        addLog(t('dataManagementPanel.cleanup-data'), false, String(error));
        showError(t('dataManagementPanel.cleanup-failed-please-try-again'));
      }
    },
    [releases, readReleases, deleteDiscoveryData, addLog, showSuccess, showError, t],
  );

  const deleteAllData = async () => {
    // 分步跟踪未完成的存储：失败时记录哪一步未完成并保留失败状态（不重置内存、
    // 不提示成功），用户重试时清理幂等重跑即可续清残留
    const pendingStorages: string[] = [];
    try {
      // 先清除存储，确保存储清除成功后再重置状态
      // 这样可以避免状态已重置但存储清除失败导致的数据不一致
      try {
        await clearAllStorage();
      } catch (e) {
        pendingStorages.push(t('dataManagementPanel.app-storage'));
        throw e;
      }
      // 周刊/推文频道数据在独立 IndexedDB，一并清空
      try {
        await weeklyIssuesStorage.clearAll();
      } catch (e) {
        pendingStorages.push(t('dataManagementPanel.weekly-data'));
        throw e;
      }
      try {
        await abortXTweetSync();
        await xTweetStorage.clearAll();
      } catch (e) {
        pendingStorages.push(t('dataManagementPanel.x-tweet-data'));
        throw e;
      }
      try {
        await abortTelegramSync();
        await telegramStorage.clearAll();
      } catch (e) {
        pendingStorages.push(t('dataManagementPanel.telegram-channel-data'));
        throw e;
      }
      try {
        await releaseSummaryCacheStorage.clearAll();
      } catch (e) {
        pendingStorages.push(t('dataManagementPanel.release-summary-cache-storage'));
        throw e;
      }
      try {
        await localSnippetStorage.clearAll();
        await gistFolderStorage.clearAll();
      } catch {
        // 忽略本地片段/目录缓存清理失败，不阻断整体重置
      }

      // 清除 Electron 桌面端独立保存的加密凭据文件（x-auth.enc）
      try {
        await clearEncryptedXAuthViaDesktop();
      } catch {
        // 忽略桌面端清理失败
      }

      // 存储清除成功后，重置所有状态到初始值
      useAppStore.setState({
        // 用户和认证
        user: null,
        githubToken: null,
        isAuthenticated: false,
        accountWorkspaces: {},
        xTweetAuth: null,
        xTweetAuthRevision: 0,

        // 仓库数据
        repositories: [],
        searchResults: [],
        lastSync: null,

        // Release 数据
        releases: [],
        releaseSubscriptions: new Set<number>(),
        readReleases: new Set<number>(),

        // AI 配置
        aiConfigs: [],
        activeAIConfig: null,

        // WebDAV 配置
        webdavConfigs: [],
        activeWebDAVConfig: null,
        lastBackup: null,

        // 分类设置
        customCategories: [],
        hiddenDefaultCategoryIds: [],
        categoryOrder: [],
        collapsedSidebarCategoryCount: 20,
        defaultCategoryOverrides: {},

        // 资源过滤器
        assetFilters: [],

        // 本地代码片段与文件夹
        localSnippets: [],
        gistFolders: [],
        snippetFolderMap: {},

        // UI 设置
        selectedCategory: 'all',
        isSidebarCollapsed: false,
        searchFilters: {
          query: '',
          tags: [],
          languages: [],
          platforms: [],
          licenses: [],
          sortBy: 'stars',
          sortOrder: 'desc',
          isAnalyzed: undefined,
          isSubscribed: undefined,
        },
      });

      addLog(t('dataManagementPanel.delete-all-data'), true);
      showSuccess(t('dataManagementPanel.all-data-deleted-app-will-reload'));

      // Reload page after a short delay
      setTimeout(() => {
        window.location.reload();
      }, 2000);
    } catch (error) {
      addLog(
        pendingStorages.length > 0
          ? `${t('dataManagementPanel.delete-all-data')} (${t('dataManagementPanel.pending')}: ${pendingStorages.join(', ')})`
          : t('dataManagementPanel.delete-all-data'),
        false,
        String(error),
      );
      showError(t('dataManagementPanel.delete-failed-please-try-again'));
      throw error;
    }
  };

  const handleDelete = async () => {
    if (!confirmation.type) return;

    // Verify GitHub username for "delete all" operation
    if (confirmation.type === 'all') {
      if (!user || confirmation.githubUsernameInput !== user.login) {
        showError(t('dataManagementPanel.github-username-verification-failed'));
        return;
      }
    }

    setIsDeleting(true);
    try {
      switch (confirmation.type) {
        case 'repositories':
          await deleteRepositories();
          break;
        case 'releases':
          await deleteReleases();
          break;
        case 'aiConfigs':
          await deleteAIConfigs();
          break;
        case 'webdavConfigs':
          await deleteWebDAVConfigs();
          break;
        case 'categorySettings':
          await deleteCategorySettings();
          break;
        case 'assetFilters':
          await deleteAssetFilters();
          break;
        case 'discoveryData':
          await deleteDiscoveryData();
          break;
        case 'subscriptionData':
          await deleteSubscriptionData();
          break;
        case 'releaseSubscriptions':
          await deleteReleaseSubscriptions();
          break;
        case 'releaseSummaryCache':
          await deleteReleaseSummaryCache();
          break;
        case 'searchHistory':
          await deleteSearchHistory();
          break;
        case 'all':
          await deleteAllData();
          break;
      }
      setConfirmation({ type: null, isOpen: false, githubUsernameInput: '' });
    } catch {
      // Error already handled in individual delete functions
    } finally {
      setIsDeleting(false);
    }
  };

  const openConfirmation = useCallback((type: DeleteOperation) => {
    setConfirmation({
      type,
      isOpen: true,
      githubUsernameInput: '',
    });
  }, []);

  const closeConfirmation = useCallback(() => {
    setConfirmation({ type: null, isOpen: false, githubUsernameInput: '' });
  }, []);

  const toggleExportType = useCallback((key: string, checked: boolean) => {
    setSelectedExportTypes((prev) =>
      checked
        ? prev.includes(key)
          ? prev
          : [...prev, key]
        : prev.filter((itemKey) => itemKey !== key),
    );
  }, []);

  const handleExportSelected = useCallback(() => {
    if (selectedExportTypes.length === 0) {
      showError(t('dataManagementPanel.please-select-at-least-one-data-type'));
      return;
    }
    void exportData(selectedExportTypes);
  }, [selectedExportTypes, showError, t, exportData]);

  const closeImportPreview = useCallback(() => {
    setImportPreview({ data: null, isOpen: false, fileName: '' });
  }, []);

  const handleImportMerge = useCallback(() => {
    if (!importPreview.data) return;
    void importData(resolveImportTypes(importPreview.data.data), 'merge');
  }, [importPreview.data, importData]);

  const handleImportReplace = useCallback(() => {
    if (!importPreview.data) return;
    void importData(resolveImportTypes(importPreview.data.data), 'replace');
  }, [importPreview.data, importData]);

  const totalDiscoveryReposCount = useMemo(() => {
    return Object.values(discoveryRepos || {}).flat().length;
  }, [discoveryRepos]);

  const totalSubscriptionReposCount = useMemo(() => {
    return Object.values(subscriptionRepos || {}).flat().length;
  }, [subscriptionRepos]);

  const searchHistoryCount = (() => {
    try {
      const saved = localStorage.getItem(scopedKey('github-stars-search-history'));
      if (saved) {
        const parsed = JSON.parse(saved);
        return Array.isArray(parsed) ? parsed.length : 0;
      }
    } catch {
      /* ignore */
    }
    return 0;
  })();

  const counts = {
    repositories: repositories.length,
    releases: releases.length,
    aiConfigs: aiConfigs.length,
    webdavConfigs: webdavConfigs.length,
    categorySettings:
      customCategories.length +
      Object.keys(defaultCategoryOverrides).length +
      hiddenDefaultCategoryIds.length,
    assetFilters: assetFilters.length,
    discoveryData: totalDiscoveryReposCount,
    subscriptionData: totalSubscriptionReposCount,
    releaseSubscriptions:
      releaseSubscriptions.size +
      releaseSourceSettings.watchCustomReleaseRepos.length +
      releaseSourceSettings.customReleaseRepos.length,
    releaseSummaryCache: releaseSummaryCacheCount,
    searchHistory: searchHistoryCount,
  };

  return {
    user,
    counts,
    confirmation,
    setConfirmation,
    isDeleting,
    operationLogs,
    isExporting,
    isImporting,
    importingMode,
    importPreview,
    exportItems,
    selectedExportTypes,
    cleanupSuggestions,
    toggleExportType,
    handleExportSelected,
    processImportFile,
    handleImportFile,
    closeImportPreview,
    handleImportMerge,
    handleImportReplace,
    handleCleanup,
    handleDelete,
    openConfirmation,
    closeConfirmation,
  };
}
