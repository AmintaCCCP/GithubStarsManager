import type React from 'react';
import type { AppLanguage } from '../../../i18n/languages';
import type { ThemePresetId } from '../../../constants/themePresets';
import type {
  Repository,
  Release,
  AIConfig,
  WebDAVConfig,
  Category,
  AssetFilter,
  DiscoveryRepo,
  SubscriptionRepo,
  SubscriptionChannel,
  SearchFilters,
  ProxyConfig,
  RpcDownloadConfig,
  ReleaseSourceSettings,
  AICacheSettings,
  Gist,
  GistFolder,
} from '../../../types';

export type DataManagementSubSection = 'backup' | 'cache' | 'storage' | 'reset';

export type DeleteOperation =
  | 'repositories'
  | 'releases'
  | 'aiConfigs'
  | 'webdavConfigs'
  | 'categorySettings'
  | 'assetFilters'
  | 'discoveryData'
  | 'subscriptionData'
  | 'releaseSubscriptions'
  | 'releaseSummaryCache'
  | 'searchHistory'
  | 'all';

export interface DeleteConfirmation {
  type: DeleteOperation | null;
  isOpen: boolean;
  githubUsernameInput: string;
}

export interface OperationLog {
  id: string;
  operation: string;
  timestamp: string;
  success: boolean;
  details?: string;
}

export interface ExportData {
  version: string;
  exportDate: string;
  appVersion: string;
  data: {
    repositories?: Repository[];
    releases?: Release[];
    aiConfigs?: AIConfig[];
    webdavConfigs?: WebDAVConfig[];
    customCategories?: Category[];
    assetFilters?: AssetFilter[];
    discoveryRepos?: Record<string, DiscoveryRepo[]>;
    discoveryTotalCount?: Record<string, number>;
    discoveryHasMore?: Record<string, boolean>;
    discoveryNextPage?: Record<string, number>;
    subscriptionRepos?: Record<string, SubscriptionRepo[]>;
    subscriptionLastRefresh?: Record<string, string | null>;
    subscriptionChannels?: SubscriptionChannel[];
    releaseSubscriptions?: number[];
    releaseSourceSettings?: ReleaseSourceSettings;
    readReleases?: number[];
    searchFilters?: SearchFilters;
    hiddenDefaultCategoryIds?: string[];
    defaultCategoryOverrides?: Record<string, Partial<Category>>;
    categoryOrder?: string[];
    theme?: 'light' | 'dark';
    themeMode?: 'light' | 'dark' | 'system';
    themePreset?: ThemePresetId;
    themePresetLight?: ThemePresetId;
    themePresetDark?: ThemePresetId;
    language?: AppLanguage;
    isSidebarCollapsed?: boolean;
    releaseViewMode?: 'timeline' | 'repository';
    releaseSelectedFilters?: string[];
    releaseSearchQuery?: string;
    releaseExpandedRepositories?: number[];
    pluginCustomIcons?: Record<string, string>;
    aiCacheSettings?: AICacheSettings;
    proxyConfig?: ProxyConfig;
    rpcDownloadConfig?: RpcDownloadConfig;
    backendApiSecret?: string | null;
    includeKeysInBackup?: boolean;
    localSnippets?: Gist[];
    gistFolders?: GistFolder[];
    snippetFolderMap?: Record<string, string>;
  };
}

export interface DataCleanupSuggestion {
  key: 'oldReleases' | 'discoveryCache' | 'unanalyzedRepos' | 'readReleases';
  label: string;
  description: string;
  count: number;
  icon: React.ReactNode;
}

export interface DataStatItem {
  key: DeleteOperation;
  label: string;
  description: string;
  count: number;
  icon: React.ReactNode;
  category: 'core' | 'cache' | 'feed' | 'config';
}

export interface ExportItemOption {
  key: string;
  label: string;
}

export interface ImportPreviewState {
  data: ExportData | null;
  isOpen: boolean;
  fileName: string;
}
