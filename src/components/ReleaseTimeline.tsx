import { getDateFnsLocale } from '../i18n/format';
import { useT } from '../i18n/useT';
import { Input } from './ui/input';
import { Button } from './ui/button';
import { PaginationBar } from './ui/PaginationBar';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Switch } from './ui/switch';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from './ui/sheet';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { useIsMobile } from '../hooks/useIsMobile';
import { useKeepAliveViewActive } from '../hooks/useKeepAliveViewActive';
import { useSearchShortcuts } from '../hooks/useSearchShortcuts';
import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import {
  Package,
  Search,
  X,
  RefreshCw,
  RotateCcw,
  LayoutGrid,
  ChevronDown,
  ChevronUp,
  CircleCheckBig,
  Check,
  Inbox,
  Mail,
  BadgeCheck,
  Bell,
  Eye,
  Link2,
  Trash2,
  SlidersHorizontal,
  CircleCheck,
  FolderGit2,
  Ellipsis,
  TriangleAlert,
  Radio,
  Funnel,
  Download,
  FolderOpen,
  ShieldAlert,
  Sparkles,
  ArrowUpCircle,
} from 'lucide-react';
import { AssetFilter, Release, ReleaseSourceId } from '../types';
import type { RepoReleaseRule } from '../types/releaseMonitor';
import { useReleaseTimelineActions } from '../features/releases/hooks/useReleaseTimelineActions';
import { useLocalAppUpdater } from '../features/releases/hooks/useLocalAppUpdater';
import { usePeriodicReleaseDigest } from '../features/releases/hooks/usePeriodicReleaseDigest';
import { extractReleaseRiskSignals } from '../features/releases/application/releaseRangeAggregator';
import {
  getStableLocalAppKey,
  matchLocalAppsToRepos,
  toLocalAppTarget,
  type LocalAppMatchCandidate,
} from '../features/releases/application/localAppMatcher';
import { formatLocalAppUpdateError } from '../features/releases/application/localAppUpdaterErrors';
import {
  classifyReleaseVersionRelation,
  compareReleaseVersions,
  hasCustomRepoRule,
  isReleaseNewerThanInstalled,
  shouldIncludeRelease,
} from '../features/releases/application/releaseRuleEngine';
import { useDialog } from '../hooks/useDialog';
import { ReleaseMonitorDrawer } from './ReleaseMonitorDrawer';
import { ReleasePeriodicDigestDrawer } from './ReleasePeriodicDigestDrawer';
import { RepoReleaseRuleModal } from './RepoReleaseRuleModal';
import { useAppStore } from '../store/useAppStore';
import type { ReleaseTimelineRepository } from '../store/selectors';
import { formatDistanceToNow } from 'date-fns';
import { AssetFilterManager } from './AssetFilterManager';
import { PRESET_FILTERS } from '../constants/presetFilters';
import ReleaseCard from './ReleaseCard';
import {
  ReleaseArtifactActionsContext,
  formatDesktopDownloadError,
  getDesktopDownloadDir,
  isDesktopDownloadDirSupported,
  useDesktopReleaseDownloads,
  useReleaseArtifactActions,
  type DesktopDownloadDirInfo,
  type DesktopDownloadTask,
} from '../hooks/useReleaseArtifactActions';
import { DesktopAssetChecksumBadge } from './DesktopAssetDownloadControl';
import { navigateToSettingsTab } from '../utils/settingsNavigation';
import { composeAccessibleName } from '../utils/accessibleName';
import { ReleaseSourceSettingsModal } from './ReleaseSourceSettingsModal';
import { ReleaseSourceUnsubscribeModal } from './ReleaseSourceUnsubscribeModal';
import { WorkspacePageHeader } from './WorkspacePageHeader';
import { ContextSidebarBody } from './ContextSidebarBody';
import {
  formatReleaseSourceLabels,
  releaseBelongsToResolvedSources,
  resolveReleaseSources,
  normalizeRepoKey,
  type ResolvedReleaseSourceRepository,
} from '../utils/releaseSources';
import {
  effectiveReleaseTime,
  effectiveReleaseTimestamp,
  latestEffectiveRelease,
  shouldShowAssetsUpdatedIndicator,
} from '../utils/releaseAssets';
import { evaluateAssetFilter, normalizeMatchedLinkName } from '../utils/assetFilters';
import { sanitizeArchiveTagSegment } from '../utils/releaseDownloadLinks';
import { BUILTIN_CURRENT_SYSTEM_FILTER_ID, isBuiltinFilterId } from '../constants/builtinFilters';
import { useDeviceTarget } from '../hooks/useDeviceTarget';
import {
  evaluateCurrentSystem,
  type AssetLinkInput,
  type CurrentSystemEvaluation,
  type RepositoryHints,
} from '../utils/assetCompatibility';
import { getPlatformDisplayName } from './platformMeta';
import {
  buildCommandSessionIdentity,
  consumePendingCommandAction,
  subscribePendingCommandAction,
} from '../features/command-palette/application/pendingCommandQueue';

interface DownloadLinkItem {
  name: string;
  url: string;
  size: number;
  downloadCount: number;
  isSourceCode?: boolean;
  assetId?: number;
  updatedAt?: string;
  contentType?: string;
}

interface DerivedReleaseData {
  allLinks: DownloadLinkItem[];
  lowerLinkNames: string[];
  lowerRealAssetNames: string[];
  lowerRepoKey: string;
  publishedTimestamp: number;
  effectiveTimestamp: number;
}

const MARKDOWN_LINK_REGEX = /\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g;
const DOWNLOAD_LINK_EXT_REGEX = /\.(exe|dmg|deb|rpm|apk|ipa|zip|tar\.gz|msi|pkg|appimage)$/i;
const EMPTY_RELEASE_REPOSITORIES: ReleaseTimelineRepository[] = [];

const derivedReleaseDataCache = new WeakMap<Release, DerivedReleaseData>();

function isNewerLatestRelease(candidate: Release, existing: Release): boolean {
  const versionCmp = compareReleaseVersions(candidate.tag_name, existing.tag_name);
  if (versionCmp !== null && versionCmp !== 0) {
    return versionCmp > 0;
  }
  return (
    getDerivedReleaseData(candidate).publishedTimestamp >
    getDerivedReleaseData(existing).publishedTimestamp
  );
}

function getDerivedReleaseData(release: Release): DerivedReleaseData {
  const cached = derivedReleaseDataCache.get(release);
  if (cached) return cached;

  const publishedTimestamp = Date.parse(release.published_at);
  const effectiveTimestamp = effectiveReleaseTimestamp(release);
  let cachedEffectiveTimeIso: string | undefined;
  const getEffectiveTimeIso = (): string => {
    if (cachedEffectiveTimeIso === undefined) {
      cachedEffectiveTimeIso = Number.isNaN(effectiveTimestamp)
        ? effectiveReleaseTime(release)
        : new Date(effectiveTimestamp).toISOString();
    }
    return cachedEffectiveTimeIso;
  };

  const allLinks: DownloadLinkItem[] = [];
  const seenUrls = new Set<string>();
  const seenNames = new Set<string>();
  const pushLink = (link: DownloadLinkItem) => {
    allLinks.push(link);
    seenUrls.add(link.url);
    seenNames.add(link.name);
  };

  if (release.assets && release.assets.length > 0) {
    for (const asset of release.assets) {
      pushLink({
        name: asset.name,
        url: asset.browser_download_url,
        size: asset.size,
        downloadCount: asset.download_count,
        assetId: asset.id,
        updatedAt: asset.updated_at,
        contentType: asset.content_type,
      });
    }
  }

  const safeTag = sanitizeArchiveTagSegment(release.tag_name) || 'source';

  if (release.zipball_url) {
    pushLink({
      name: `Source code (${safeTag}.zip)`,
      url: release.zipball_url,
      size: 0,
      downloadCount: 0,
      isSourceCode: true,
      // 源码归档没有独立的 updated_at：用 Release 有效时间做版本戳，
      // 使 RPC 状态 key 随资源替换而变化，避免旧的"已发送 ✓"残留。
      updatedAt: getEffectiveTimeIso(),
    });
  }

  if (release.tarball_url) {
    pushLink({
      name: `Source code (${safeTag}.tar.gz)`,
      url: release.tarball_url,
      size: 0,
      downloadCount: 0,
      isSourceCode: true,
      updatedAt: getEffectiveTimeIso(),
    });
  }

  const bodyText = release.body || '';
  if (bodyText) {
    MARKDOWN_LINK_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = MARKDOWN_LINK_REGEX.exec(bodyText)) !== null) {
      const [, name, url] = match;
      if (
        url.includes('/download/') ||
        url.includes('/releases/') ||
        name.toLowerCase().includes('download') ||
        DOWNLOAD_LINK_EXT_REGEX.test(url)
      ) {
        if (!seenUrls.has(url) && !seenNames.has(name)) {
          pushLink({
            name,
            url,
            size: 0,
            downloadCount: 0,
            updatedAt: getEffectiveTimeIso(),
          });
        }
      }
    }
  }

  const lowerLinkNames = allLinks.map((link) =>
    normalizeMatchedLinkName(link.name.toLowerCase(), link.isSourceCode === true),
  );
  const lowerRealAssetNames = (release.assets ?? []).map((asset) => asset.name.toLowerCase());
  const lowerRepoKey = normalizeRepoKey(release.repository.full_name);

  const derived: DerivedReleaseData = {
    allLinks,
    lowerLinkNames,
    lowerRealAssetNames,
    lowerRepoKey,
    publishedTimestamp,
    effectiveTimestamp,
  };
  derivedReleaseDataCache.set(release, derived);
  return derived;
}

interface HintsCache {
  releases: Release[];
  repositories: ReleaseTimelineRepository[];
  hints: Map<number, RepositoryHints>;
}

interface SystemEvaluationCacheEntry {
  release: Release;
  deviceKey: string;
  hints: RepositoryHints | undefined;
  evaluation: CurrentSystemEvaluation;
}

function sameRepositoryMetadata(
  left: ReleaseTimelineRepository,
  right: ReleaseTimelineRepository,
): boolean {
  return (
    left.id === right.id &&
    left.description === right.description &&
    left.language === right.language &&
    left.topics.join('\u0000') === right.topics.join('\u0000')
  );
}

function hintsSourcesUnchanged(
  cache: HintsCache,
  releases: Release[],
  repositories: ReleaseTimelineRepository[],
): boolean {
  if (
    cache.releases.length !== releases.length ||
    cache.repositories.length !== repositories.length
  ) {
    return false;
  }
  const previousReleases = new Map(cache.releases.map((release) => [release.id, release]));
  for (const release of releases) {
    const previous = previousReleases.get(release.id);
    if (
      !previous ||
      previous.repository.id !== release.repository.id ||
      previous.published_at !== release.published_at ||
      previous.assets !== release.assets
    ) {
      return false;
    }
  }
  const previousRepositories = new Map(
    cache.repositories.map((repository) => [repository.id, repository]),
  );
  return repositories.every((repository) => {
    const previous = previousRepositories.get(repository.id);
    return !!previous && sameRepositoryMetadata(previous, repository);
  });
}

const RELEASE_SOURCE_ICON_MAP: Record<
  ReleaseSourceId,
  React.ComponentType<{ className?: string }>
> = {
  'starred-release-subscription': Bell,
  'watch-custom-release': Eye,
  'custom-release': Link2,
};

// Format file size helper function
const formatFileSize = (bytes: number): string => {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
};

/**
 * 仓库分组折叠时只卸载 ReleaseCard；把资产动作状态放在分组这一层，
 * 使在途 AI 总结、已完成的摘要与 RPC 发送状态不会随卡片卸载丢失。
 */
const ReleaseArtifactActionsScope: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const artifactActions = useReleaseArtifactActions();
  return (
    <ReleaseArtifactActionsContext value={artifactActions}>
      {children}
    </ReleaseArtifactActionsContext>
  );
};

export const ReleaseTimeline: React.FC = () => {
  const isViewActive = useKeepAliveViewActive();
  const timelineActions = useReleaseTimelineActions({ isActive: isViewActive });
  const {
    releases,
    subscribedRepositories: selectedSubscribedRepositories,
    releaseSubscriptions,
    releaseSourceSettings,
    readReleases,
    language,
    assetFilters,
    markReleaseAsRead,
    markAssetAsRead,
    releaseViewMode,
    releaseSelectedFilters,
    releaseSearchQuery,
    releaseExpandedRepositories,
    releaseIsRefreshing,
    refreshProgress,
    setReleaseViewMode,
    toggleReleaseSelectedFilter,
    clearReleaseSelectedFilters,
    setReleaseSearchQuery,
    toggleReleaseExpandedRepository,
    includePreRelease,
    setIncludePreRelease,
    releaseShowMode,
    setReleaseShowMode,
    releaseLatestMode,
    setReleaseLatestMode,
    lastRefreshTime,
    isMarkingAllRead,
    monitorConfig,
    repoRules,
    repoHealth,
    failedDeliveries,
    saveMonitorConfig,
    saveRepoRule,
    syncRepoRules,
    testWebhookChannel,
    resendFailedWebhook,
    dismissFailedWebhook,
    retryFailedRepos,
    runMonitorNow,
    handleRefresh,
    handleCancelRefresh,
    handleMarkAllRead,
    handleUnsubscribeRelease,
    handleUnsubscribeReleaseSource,
  } = timelineActions;
  const subscribedRepositories =
    selectedSubscribedRepositories ??
    (timelineActions as { repositories?: ReleaseTimelineRepository[] }).repositories ??
    EMPTY_RELEASE_REPOSITORIES;
  const setCurrentView = useAppStore((state) => state.setCurrentView);
  const currentUser = useAppStore((state) => state.user);
  const { confirm, toast } = useDialog();
  const localUpdater = useLocalAppUpdater(currentUser ? String(currentUser.id) : null, {
    onRepoRulesUpdated: (nextRules) => {
      syncRepoRules?.(nextRules);
    },
  });
  const effectiveRepoRules = useMemo(
    () => ({ ...repoRules, ...localUpdater.autoBoundRules }),
    [repoRules, localUpdater.autoBoundRules],
  );
  const effectiveRepoRulesRef = useRef(effectiveRepoRules);
  effectiveRepoRulesRef.current = effectiveRepoRules;
  const handleSaveRepoRule = useCallback(
    (repoFullName: string, rule: RepoReleaseRule) => {
      localUpdater.clearAutoBoundRule(repoFullName);
      saveRepoRule(repoFullName, rule);
    },
    [localUpdater, saveRepoRule],
  );
  const handleRefreshRef = useRef(handleRefresh);
  handleRefreshRef.current = handleRefresh;

  // 消费来自全局命令面板的「刷新 Release」跨视图动作（按账号会话隔离）。
  useEffect(() => {
    if (!isViewActive) return;
    const sessionIdentity = buildCommandSessionIdentity(currentUser);
    const runPendingAction = () => {
      const action = consumePendingCommandAction(sessionIdentity, 'refresh-releases');
      if (action === 'refresh-releases' && !useAppStore.getState().releaseIsRefreshing) {
        void handleRefreshRef.current();
      }
    };
    runPendingAction();
    return subscribePendingCommandAction(runPendingAction);
  }, [isViewActive, currentUser]);
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(20);
  // 独立的展开状态：下载资产和更新日志分开控制（本地状态，不持久化）
  const [expandedAssets, setExpandedAssets] = useState<Set<number>>(new Set());
  const [expandedReleaseNotes, setExpandedReleaseNotes] = useState<Set<number>>(new Set());
  const [fullContentReleases, setFullContentReleases] = useState<Set<number>>(new Set());
  const [isReleaseSourceSettingsOpen, setIsReleaseSourceSettingsOpen] = useState(false);
  const [isMonitorDrawerOpen, setIsMonitorDrawerOpen] = useState(false);
  const [isPeriodicDigestDrawerOpen, setIsPeriodicDigestDrawerOpen] = useState(false);
  const [filterSecurityFix, setFilterSecurityFix] = useState(false);
  const [filterBreakingChange, setFilterBreakingChange] = useState(false);
  const [isDownloadsPopoverOpen, setIsDownloadsPopoverOpen] = useState(false);
  const [downloadDirInfo, setDownloadDirInfo] = useState<DesktopDownloadDirInfo | null>(null);
  const [ruleModalRepo, setRuleModalRepo] = useState<string | null>(null);
  const [showOnlyErrorSources, setShowOnlyErrorSources] = useState(false);
  const [failedSourcesBannerExpanded, setFailedSourcesBannerExpanded] = useState(false);
  const [candidatesExpandedOverride, setCandidatesExpandedOverride] = useState<boolean | null>(
    null,
  );
  const [showAllCandidates, setShowAllCandidates] = useState(false);
  const [unsubscribeTarget, setUnsubscribeTarget] =
    useState<ResolvedReleaseSourceRepository | null>(null);
  const [releaseSourceRepoFilter, setReleaseSourceRepoFilter] = useState<string | null>(null);
  const [releaseSourcesExpanded, setReleaseSourcesExpanded] = useState(true);
  const [isSourceSearchOpen, setIsSourceSearchOpen] = useState(false);
  const [sourceSearchQuery, setSourceSearchQuery] = useState('');
  const sourceSearchInputRef = useRef<HTMLInputElement | null>(null);
  const shouldFocusSourceSearchRef = useRef(false);
  const unsubscribeTriggerRef = useRef<HTMLButtonElement | null>(null);
  const sourceSettingsButtonRef = useRef<HTMLButtonElement | null>(null);
  const device = useDeviceTarget();
  const tApp = useT('app');
  const t = useT('releases');
  const hintsCacheRef = useRef<HintsCache | null>(null);
  const systemEvaluationCacheRef = useRef(new Map<number, SystemEvaluationCacheEntry>());

  // 使用全局状态的别名，保持代码一致性
  const viewMode = releaseViewMode;
  const selectedFilters = releaseSelectedFilters;
  const searchQuery = releaseSearchQuery;
  const expandedRepositories = releaseExpandedRepositories;

  const resolvedReleaseSources = useMemo(
    () =>
      resolveReleaseSources({
        repositories: subscribedRepositories,
        releaseSubscriptions,
        releaseSourceSettings,
      }),
    [subscribedRepositories, releaseSubscriptions, releaseSourceSettings],
  );
  const activeReleaseRepoCount = resolvedReleaseSources.repositories.length;

  const {
    syncLocalAppsInBackground,
    isDesktop: isDesktopLocalUpdater,
    scannedApps,
    hydrateAllBackups,
    ensureBackupsLoaded,
  } = localUpdater;
  useEffect(() => {
    if (
      !isViewActive ||
      !isDesktopLocalUpdater ||
      resolvedReleaseSources.repositories.length === 0
    ) {
      return;
    }
    void syncLocalAppsInBackground(
      resolvedReleaseSources.repositories,
      effectiveRepoRulesRef.current,
    );
  }, [
    isViewActive,
    isDesktopLocalUpdater,
    releaseShowMode,
    resolvedReleaseSources.repositories,
    syncLocalAppsInBackground,
  ]);

  useEffect(() => {
    if (!isViewActive || !isDesktopLocalUpdater) return;
    const boundRepos = resolvedReleaseSources.repositories
      .filter((repo) => Boolean(effectiveRepoRules[normalizeRepoKey(repo.full_name)]?.local_target))
      .map((repo) => repo.full_name);
    void hydrateAllBackups({ fallbackRepos: boundRepos });
  }, [
    isViewActive,
    isDesktopLocalUpdater,
    resolvedReleaseSources.repositories,
    effectiveRepoRules,
    hydrateAllBackups,
  ]);

  const localAppMatchResult = useMemo(
    () =>
      isDesktopLocalUpdater && scannedApps.length > 0
        ? matchLocalAppsToRepos(
            scannedApps,
            resolvedReleaseSources.repositories,
            effectiveRepoRules,
          )
        : { autoBindable: [], candidatesByRepo: {}, reviewCandidates: [] },
    [isDesktopLocalUpdater, scannedApps, resolvedReleaseSources.repositories, effectiveRepoRules],
  );

  const handleManualRescanLocalApps = useCallback(async () => {
    if (!isDesktopLocalUpdater || resolvedReleaseSources.repositories.length === 0) return;
    const result = await syncLocalAppsInBackground(
      resolvedReleaseSources.repositories,
      effectiveRepoRulesRef.current,
      { force: true },
    );
    if (!result) return;
    if (result.scanError) {
      toast(t('localUpdater.rescan-failed-toast', { error: result.scanError }), 'error');
      return;
    }
    const updatedCount = result.appliedRepoKeys.length + result.refreshedRepoKeys.length;
    const candidateCount = result.matchResult.reviewCandidates.length;
    if (updatedCount > 0) {
      toast(
        t('localUpdater.rescan-success-changes-toast', {
          scanned: result.apps.length,
          updated: updatedCount,
          candidates: candidateCount,
        }),
        'success',
      );
      return;
    }
    toast(
      t('localUpdater.rescan-no-changes-toast', {
        scanned: result.apps.length,
        candidates: candidateCount,
      }),
      'info',
    );
  }, [
    isDesktopLocalUpdater,
    resolvedReleaseSources.repositories,
    syncLocalAppsInBackground,
    toast,
    t,
  ]);

  const handleConfirmCandidateMatch = useCallback(
    (candidate: LocalAppMatchCandidate) => {
      const existing = effectiveRepoRules[candidate.repoKey];
      const installedVersion = candidate.app.version?.trim() || existing?.installed_version || '';
      const nextRule: RepoReleaseRule = {
        prerelease_mode: existing?.prerelease_mode ?? 'inherit',
        version_include_regex: existing?.version_include_regex ?? '',
        version_exclude_regex: existing?.version_exclude_regex ?? '',
        installed_version: installedVersion,
        installed_at: installedVersion ? new Date().toISOString() : existing?.installed_at,
        local_target: toLocalAppTarget(candidate.app),
        post_download_hook: existing?.post_download_hook,
      };
      handleSaveRepoRule(candidate.repoFullName, nextRule);
    },
    [effectiveRepoRules, handleSaveRepoRule],
  );

  const failedSourceItems = useMemo(
    () =>
      resolvedReleaseSources.entries
        .map((entry) => {
          const repoKey = normalizeRepoKey(entry.repository.full_name);
          const health = repoHealth[repoKey];
          if (health?.monitor_status !== 'error') return null;
          const rawMessage = (health.last_error_message || '').trim().replace(/\s+/g, ' ');
          return {
            repoKey,
            repoFullName: entry.repository.full_name,
            errorMessage: rawMessage || t('releaseMonitor.status-error'),
          };
        })
        .filter((item): item is { repoKey: string; repoFullName: string; errorMessage: string } =>
          Boolean(item),
        ),
    [resolvedReleaseSources.entries, repoHealth, t],
  );
  const errorSourceCount = failedSourceItems.length;

  const filteredReleaseSourceEntries = useMemo(() => {
    const normalizedQuery = sourceSearchQuery.trim().toLowerCase();
    return resolvedReleaseSources.entries.filter((entry) => {
      const repoKey = normalizeRepoKey(entry.repository.full_name);
      if (showOnlyErrorSources && repoHealth[repoKey]?.monitor_status !== 'error') {
        return false;
      }
      if (normalizedQuery && !entry.repository.full_name.toLowerCase().includes(normalizedQuery)) {
        return false;
      }
      return true;
    });
  }, [resolvedReleaseSources.entries, sourceSearchQuery, showOnlyErrorSources, repoHealth]);

  useEffect(() => {
    if (isSourceSearchOpen && releaseSourcesExpanded && shouldFocusSourceSearchRef.current) {
      shouldFocusSourceSearchRef.current = false;
      sourceSearchInputRef.current?.focus();
    }
  }, [isSourceSearchOpen, releaseSourcesExpanded]);

  useEffect(() => {
    if (!releaseSourceRepoFilter) return;
    const sourceKey = normalizeRepoKey(releaseSourceRepoFilter);
    if (resolvedReleaseSources.entryKeys.has(sourceKey)) return;
    setReleaseSourceRepoFilter(null);
    setCurrentPage(1);
  }, [releaseSourceRepoFilter, resolvedReleaseSources.entryKeys]);

  // 解析激活的过滤器。预设过滤器可被编辑并持久化在 assetFilters 中，优先生效；
  // 常量表仅兜底状态里缺失的预设 id，避免编辑被旧常量绕过。
  const resolveActiveFilter = useCallback(
    (filterId: string): (Pick<AssetFilter, 'id' | 'keywords'> & Partial<AssetFilter>) | undefined =>
      assetFilters.find((filter) => filter.id === filterId) ??
      PRESET_FILTERS.find((preset) => preset.id === filterId),
    [assetFilters],
  );

  const releasesRef = useRef(releases);
  releasesRef.current = releases;
  const expandedAssetsRef = useRef(expandedAssets);
  expandedAssetsRef.current = expandedAssets;

  // Toggle assets expansion for a specific release
  const toggleAssets = useCallback(
    (releaseId: number) => {
      const willExpand = !expandedAssetsRef.current.has(releaseId);
      setExpandedAssets((prev) => {
        const newSet = new Set(prev);
        if (newSet.has(releaseId)) {
          newSet.delete(releaseId);
        } else {
          newSet.add(releaseId);
          // Mark as read when expanding assets
          markReleaseAsRead(releaseId);
        }
        return newSet;
      });
      if (willExpand && isDesktopLocalUpdater) {
        const targetRelease = releasesRef.current.find((item) => item.id === releaseId);
        if (targetRelease?.repository?.full_name) {
          void ensureBackupsLoaded([targetRelease.repository.full_name]);
        }
      }
    },
    [markReleaseAsRead, isDesktopLocalUpdater, ensureBackupsLoaded],
  );

  // Toggle release notes expansion for a specific release
  const toggleReleaseNotes = useCallback(
    (releaseId: number) => {
      setExpandedReleaseNotes((prev) => {
        const newSet = new Set(prev);
        if (newSet.has(releaseId)) {
          newSet.delete(releaseId);
        } else {
          newSet.add(releaseId);
          // Mark as read when expanding release notes
          markReleaseAsRead(releaseId);
        }
        return newSet;
      });
    },
    [markReleaseAsRead],
  );

  // Toggle full content view
  const toggleFullContent = useCallback((releaseId: number, e: React.MouseEvent) => {
    e.stopPropagation();
    setFullContentReleases((prev) => {
      const newSet = new Set(prev);
      if (newSet.has(releaseId)) {
        newSet.delete(releaseId);
      } else {
        newSet.add(releaseId);
      }
      return newSet;
    });
  }, []);

  const subscribedReleases = useMemo(
    () =>
      releases.filter((release) => {
        if (!releaseBelongsToResolvedSources(release, resolvedReleaseSources)) return false;
        const repoKey = normalizeRepoKey(release.repository.full_name);
        return shouldIncludeRelease(release, includePreRelease, effectiveRepoRules[repoKey]);
      }),
    [releases, resolvedReleaseSources, effectiveRepoRules, includePreRelease],
  );

  const ruleModalSampleReleases = useMemo(() => {
    if (!ruleModalRepo) return [];
    const targetKey = normalizeRepoKey(ruleModalRepo);
    return releases.filter((r) => normalizeRepoKey(r.repository.full_name) === targetKey);
  }, [releases, ruleModalRepo]);

  const currentSystemSelected = selectedFilters.includes(BUILTIN_CURRENT_SYSTEM_FILTER_ID);
  const currentSystemActive = currentSystemSelected && device.platform !== null;

  const hintsByReleaseId = useMemo(() => {
    if (!currentSystemActive) return new Map<number, RepositoryHints>();
    if (
      hintsCacheRef.current &&
      hintsSourcesUnchanged(hintsCacheRef.current, releases, subscribedRepositories)
    ) {
      return hintsCacheRef.current.hints;
    }
    const releasesByRepo = new Map<number, Release[]>();
    for (const release of releases) {
      const list = releasesByRepo.get(release.repository.id) ?? [];
      list.push(release);
      releasesByRepo.set(release.repository.id, list);
    }
    // Platform inference only reads the 10 newest releases, so keep 11 per repo
    // (the extra one covers the release being evaluated) instead of copying N-1
    // siblings into every release's hints.
    for (const [repoId, list] of releasesByRepo) {
      releasesByRepo.set(
        repoId,
        [...list]
          .sort(
            (left, right) =>
              getDerivedReleaseData(right).publishedTimestamp -
              getDerivedReleaseData(left).publishedTimestamp,
          )
          .slice(0, 11),
      );
    }
    const repositoriesById = new Map(
      subscribedRepositories.map((repository) => [repository.id, repository]),
    );
    const hints = new Map<number, RepositoryHints>();
    for (const release of releases) {
      const repository = repositoriesById.get(release.repository.id);
      hints.set(release.id, {
        otherReleases: (releasesByRepo.get(release.repository.id) ?? [])
          .filter((candidate) => candidate.id !== release.id)
          .map((candidate) => ({
            assets: candidate.assets,
            published_at: candidate.published_at,
          })),
        repository: repository
          ? {
              topics: repository.topics,
              description: repository.description,
              language: repository.language,
            }
          : undefined,
      });
    }
    hintsCacheRef.current = { releases, repositories: subscribedRepositories, hints };
    return hints;
  }, [currentSystemActive, releases, subscribedRepositories]);

  const systemEvaluations = useMemo(() => {
    const evaluations = new Map<number, CurrentSystemEvaluation>();
    if (!currentSystemActive || !device.platform) return evaluations;
    const cache = systemEvaluationCacheRef.current;
    const deviceKey = `${device.platform}:${device.architecture ?? 'unknown'}`;
    for (const release of subscribedReleases) {
      const hints = hintsByReleaseId.get(release.id);
      const cached = cache.get(release.id);
      if (
        cached &&
        cached.release === release &&
        cached.deviceKey === deviceKey &&
        cached.hints === hints
      ) {
        evaluations.set(release.id, cached.evaluation);
        continue;
      }
      const { allLinks } = getDerivedReleaseData(release);
      const inputs: AssetLinkInput[] = allLinks.map((link, index) => ({
        index,
        name: link.name,
        url: link.url,
        contentType: link.contentType,
        isSourceCode: link.isSourceCode,
        downloadCount: link.downloadCount,
        assetId: link.assetId,
      }));
      const evaluation = evaluateCurrentSystem(inputs, device, hints);
      cache.set(release.id, { release, deviceKey, hints, evaluation });
      evaluations.set(release.id, evaluation);
    }
    for (const releaseId of cache.keys()) {
      if (!evaluations.has(releaseId)) cache.delete(releaseId);
    }
    return evaluations;
  }, [currentSystemActive, subscribedReleases, device, hintsByReleaseId]);
  const effectiveFilterIds = useMemo(
    () =>
      selectedFilters.filter((filterId) =>
        isBuiltinFilterId(filterId)
          ? filterId === BUILTIN_CURRENT_SYSTEM_FILTER_ID && currentSystemActive
          : true,
      ),
    [selectedFilters, currentSystemActive],
  );
  const regularFilterIds = useMemo(
    () => effectiveFilterIds.filter((filterId) => !isBuiltinFilterId(filterId)),
    [effectiveFilterIds],
  );
  const currentSystemMatchCount = useMemo(
    () => [...systemEvaluations.values()].filter((evaluation) => evaluation.matchesRelease).length,
    [systemEvaluations],
  );
  // Only blame the device filter for an empty list when nothing else narrowed it.
  const deviceEmptyState =
    currentSystemActive &&
    currentSystemMatchCount === 0 &&
    regularFilterIds.length === 0 &&
    !searchQuery.trim() &&
    !releaseSourceRepoFilter;
  const currentSystemFilter = useMemo(() => {
    const platformName = device.platform ? getPlatformDisplayName(device.platform) : '';
    const label = !device.platform
      ? tApp('assetFilterManager.builtin-unsupported')
      : !device.architectureSettled
        ? tApp('assetFilterManager.builtin-detecting', { platform: platformName })
        : !device.architecture
          ? tApp('assetFilterManager.builtin-arch-unknown', { platform: platformName })
          : device.platform === 'macos' && device.architecture === 'arm64'
            ? `${platformName} · ${tApp('assetFilterManager.arch-apple-silicon')}`
            : device.platform === 'macos' && device.architecture === 'x64'
              ? `${platformName} · ${tApp('assetFilterManager.arch-intel')}`
              : `${platformName} · ${device.architecture}`;
    return {
      id: BUILTIN_CURRENT_SYSTEM_FILTER_ID as typeof BUILTIN_CURRENT_SYSTEM_FILTER_ID,
      status: !device.platform
        ? ('unsupported' as const)
        : !device.architectureSettled
          ? ('detecting-arch' as const)
          : !device.architecture
            ? ('arch-unknown' as const)
            : ('ready' as const),
      platform: device.platform,
      label,
    };
  }, [device, tApp]);

  const releaseCountByRepoName = useMemo(() => {
    const counts = new Map<string, number>();
    subscribedReleases.forEach((release) => {
      const key = getDerivedReleaseData(release).lowerRepoKey;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    });
    return counts;
  }, [subscribedReleases]);

  // 未读模式下，快照当前未读 release ID，避免标记已读后立即消失
  // 不依赖 readReleases，避免标记已读时重建快照导致列表项立即消失
  const unreadSnapshotRef = useRef<Set<number>>(new Set());
  const [snapshotVersion, setSnapshotVersion] = useState(0);
  // 快照重建信号只看可见 release 的 ID 集合：markReleaseAsRead 会清除
  // “资产已更新”标识并生成新的 releases 数组，但 ID 集合不变——若直接依赖
  // releases，刚展开标记的条目会在“仅显示未读”下立即消失。
  const subscribedReleaseKey = useMemo(
    () => subscribedReleases.map((r) => r.id).join(','),
    [subscribedReleases],
  );
  useEffect(() => {
    const state = useAppStore.getState();
    const ids = new Set<number>();
    subscribedReleases.forEach((r) => {
      if (!state.readReleases.has(r.id)) {
        ids.add(r.id);
      }
    });
    unreadSnapshotRef.current = ids;
    setSnapshotVersion((v) => v + 1);
    // 重建时机由 subscribedReleaseKey/releaseShowMode/releaseLatestMode 决定，
    // 见上方说明；此处刻意不依赖 subscribedReleases 本身。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subscribedReleaseKey, releaseShowMode, releaseLatestMode]);

  // 预计算每个 release 的下载链接、真实上传资产名和过滤器求值结果。
  // 过滤器分两层生效（由 evaluateAssetFilter 一次性返回，两层共用同一份规则实现）：
  // - Release 级：决定 Release 是否出现在列表中；
  // - 资产级：决定卡片默认列出哪些资产——只有命中已启用过滤器关键词的资产才默认展示，
  //   其余资产由卡片内的「显示全部」按钮按需展开；命中「始终包含」的仓库不做资产级
  //   裁剪（该仓库的 Release 展示全部资产）。
  // 两层共用同一套链接名匹配范围：包含关键词非空时匹配全部下载链接名（含源码归档
  // 伪资产与正文提取链接），为空时 Release 级只匹配真实上传资产名。
  // 源码归档伪资产的自动生成后缀由 normalizeMatchedLinkName 剥掉：否则 `zip` /
  // `tar.gz` 会命中每个 Release 上都存在的伪资产，过滤器变相匹配所有 Release。
  const releasesWithLinks = useMemo(() => {
    const activeRegularFilters = regularFilterIds
      .map((filterId) => resolveActiveFilter(filterId))
      .filter((active): active is NonNullable<typeof active> => !!active);
    const hasFilters = effectiveFilterIds.length > 0;

    return subscribedReleases.map((release) => {
      const { allLinks, lowerLinkNames, lowerRealAssetNames, lowerRepoKey, publishedTimestamp } =
        getDerivedReleaseData(release);
      // 每个已启用过滤器只求值一次：Release 级取 OR，资产索引取并集
      // （未命中本 Release 的过滤器不贡献任何资产）
      const evaluations = activeRegularFilters.map((active) =>
        evaluateAssetFilter(active, lowerRepoKey, lowerLinkNames, lowerRealAssetNames),
      );
      const systemEvaluation = systemEvaluations.get(release.id);
      const matchesFilters =
        !hasFilters ||
        evaluations.some(({ matchesRelease }) => matchesRelease) ||
        (currentSystemActive && systemEvaluation?.matchesRelease === true);
      const matchedLinkIndexes = new Set<number>();
      if (currentSystemActive && systemEvaluation) {
        systemEvaluation.orderedIndexes.forEach((index) => matchedLinkIndexes.add(index));
      }
      evaluations.forEach(({ matchedLinkIndexes: indexes }) =>
        indexes.forEach((index) => matchedLinkIndexes.add(index)),
      );
      const orderedMatchedIndexes: number[] = [];
      if (currentSystemActive && systemEvaluation) {
        systemEvaluation.orderedIndexes.forEach((index) => {
          if (!orderedMatchedIndexes.includes(index)) orderedMatchedIndexes.push(index);
        });
      }
      allLinks.forEach((_, index) => {
        if (matchedLinkIndexes.has(index) && !orderedMatchedIndexes.includes(index)) {
          orderedMatchedIndexes.push(index);
        }
      });
      const assetBadges = new Map<string, 'recommended' | 'emulated' | 'unverified'>();
      if (currentSystemActive && systemEvaluation) {
        systemEvaluation.badges.forEach((badge, index) => {
          const link = allLinks[index];
          if (link) assetBadges.set(link.url, badge);
        });
      }
      const riskSignals = extractReleaseRiskSignals(release);
      return {
        release,
        allLinks,
        assetBadges,
        riskSignals,
        lowerRepoKey,
        publishedTimestamp,
        // 无已启用过滤器时不做资产级裁剪，并复用同一数组引用，
        // 避免卡片把「未裁剪」误判成「被过滤后仍显示全部」
        matchedLinks: !hasFilters
          ? allLinks
          : orderedMatchedIndexes.map((index) => allLinks[index]).filter(Boolean),
        matchesFilters,
      };
    });
  }, [
    subscribedReleases,
    effectiveFilterIds,
    regularFilterIds,
    resolveActiveFilter,
    systemEvaluations,
    currentSystemActive,
  ]);

  const riskSignalCounts = useMemo(() => {
    let security = 0;
    let breaking = 0;
    for (const item of releasesWithLinks) {
      if (item.riskSignals.hasSecurityFix) security += 1;
      if (item.riskSignals.hasBreakingChange) breaking += 1;
    }
    return { security, breaking };
  }, [releasesWithLinks]);

  const preUnreadFilteredReleases = useMemo(() => {
    let filtered = releasesWithLinks;
    let isCloned = false;

    if (releaseSourceRepoFilter) {
      const sourceKey = normalizeRepoKey(releaseSourceRepoFilter);
      filtered = filtered.filter(({ lowerRepoKey }) => lowerRepoKey === sourceKey);
      isCloned = true;
    }

    // 搜索过滤
    if (searchQuery.trim()) {
      const query = searchQuery.toLowerCase();
      filtered = filtered.filter(
        ({ release }) =>
          release.repository.name.toLowerCase().includes(query) ||
          release.repository.full_name.toLowerCase().includes(query) ||
          release.tag_name.toLowerCase().includes(query) ||
          (release.name || '').toLowerCase().includes(query) ||
          (release.body || '').toLowerCase().includes(query),
      );
      isCloned = true;
    }

    // 资产类型过滤 - 只显示命中任一已启用过滤器的 release（仓库排除 → 仓库包含
    // → 资产规则，多过滤器取 OR）；命中的 Release 默认只列出命中过滤器的资产，
    // 未命中的资产由卡片《显示全部》按钮按需展开（allLinks 一并透传给卡片）
    if (effectiveFilterIds.length > 0) {
      filtered = filtered.filter(({ matchesFilters }) => matchesFilters);
      isCloned = true;
    }

    if (filterSecurityFix || filterBreakingChange) {
      filtered = filtered.filter(
        ({ riskSignals }) =>
          (filterSecurityFix && riskSignals.hasSecurityFix) ||
          (filterBreakingChange && riskSignals.hasBreakingChange),
      );
      isCloned = true;
    }

    const sorted = isCloned ? filtered : [...filtered];
    return sorted
      .sort((a, b) => b.publishedTimestamp - a.publishedTimestamp)
      .map(({ release, allLinks, matchedLinks, assetBadges, riskSignals }) => ({
        release,
        displayLinks: matchedLinks,
        allLinks,
        assetBadges,
        riskSignals,
      }));
  }, [
    releasesWithLinks,
    releaseSourceRepoFilter,
    searchQuery,
    effectiveFilterIds,
    filterSecurityFix,
    filterBreakingChange,
  ]);

  // 仅最新模式过滤：每个仓库只保留最新的 release（与 updatableRepoKeys 共用比较规则：
  // 优先按版本号比较，无法比较或相等时回退发布时间）
  const latestModeReleases = useMemo(() => {
    if (releaseLatestMode !== 'latest') return preUnreadFilteredReleases;

    const repoMap = new Map<number, (typeof preUnreadFilteredReleases)[0]>();
    for (const item of preUnreadFilteredReleases) {
      const repoId = item.release.repository.id;
      const existing = repoMap.get(repoId);
      if (!existing || isNewerLatestRelease(item.release, existing.release)) {
        repoMap.set(repoId, item);
      }
    }
    return Array.from(repoMap.values());
  }, [preUnreadFilteredReleases, releaseLatestMode]);
  // 「仅显示最新版本」徽标应反映切换后实际会展示的数量：同一筛选范围内
  // 每个仓库只保留一条最新 release，因此计数等于其中的去重仓库数
  const latestOnlyRepoCount = useMemo(
    () => new Set(preUnreadFilteredReleases.map(({ release }) => release.repository.id)).size,
    [preUnreadFilteredReleases],
  );

  // 每个已订阅仓库的最新 Release 是否比本地 installed_version 更新
  const updatableRepoKeys = useMemo(() => {
    const latestByRepo = new Map<string, Release>();
    for (const release of subscribedReleases) {
      const repoKey = getDerivedReleaseData(release).lowerRepoKey;
      const existing = latestByRepo.get(repoKey);
      if (!existing || isNewerLatestRelease(release, existing)) {
        latestByRepo.set(repoKey, release);
      }
    }
    const keys = new Set<string>();
    for (const [repoKey, latest] of latestByRepo) {
      const installed = effectiveRepoRules[repoKey]?.installed_version;
      if (installed && isReleaseNewerThanInstalled(latest.tag_name, installed)) {
        keys.add(repoKey);
      }
    }
    return keys;
  }, [subscribedReleases, effectiveRepoRules]);

  const updatableCount = updatableRepoKeys.size;

  // 未读模式过滤（使用快照，标记已读后不会立即消失，刷新页面后才更新）
  const filteredReleases = useMemo(() => {
    if (releaseShowMode === 'unread') {
      return latestModeReleases.filter(({ release }) => unreadSnapshotRef.current.has(release.id));
    }
    if (releaseShowMode === 'updatable') {
      return latestModeReleases.filter(({ release }) => {
        const repoKey = getDerivedReleaseData(release).lowerRepoKey;
        const installed = effectiveRepoRules[repoKey]?.installed_version;
        return (
          updatableRepoKeys.has(repoKey) && isReleaseNewerThanInstalled(release.tag_name, installed)
        );
      });
    }
    return latestModeReleases;
    // snapshotVersion 触发快照更新后重算；readReleases 不在此处以避免标记已读立即消失
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latestModeReleases, releaseShowMode, snapshotVersion, updatableRepoKeys, effectiveRepoRules]);

  const unreadCount = useMemo(() => {
    return subscribedReleases.filter((r) => !readReleases.has(r.id)).length;
  }, [subscribedReleases, readReleases]);

  const hasMarkReadScopeFilter = Boolean(
    releaseSourceRepoFilter ||
    searchQuery.trim() ||
    effectiveFilterIds.length > 0 ||
    releaseLatestMode === 'latest' ||
    filterSecurityFix ||
    filterBreakingChange,
  );

  const periodicDigestState = usePeriodicReleaseDigest({
    releases: subscribedReleases,
    readReleases,
    monitorConfig,
    onSaveMonitorConfig: saveMonitorConfig,
  });

  const handleJumpToRelease = useCallback(
    (releaseId: number) => {
      setIsPeriodicDigestDrawerOpen(false);
      setReleaseViewMode('timeline');
      const idx = filteredReleases.findIndex((item) => item.release.id === releaseId);
      if (idx >= 0) {
        setCurrentPage(Math.floor(idx / itemsPerPage) + 1);
      } else {
        setReleaseSourceRepoFilter(null);
        setReleaseSearchQuery('');
        setFilterSecurityFix(false);
        setFilterBreakingChange(false);
        setReleaseShowMode('all');
        setReleaseLatestMode('all');
        setCurrentPage(1);
      }
      window.setTimeout(() => {
        const el = document.querySelector<HTMLElement>(`[data-release-card-id="${releaseId}"]`);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, 80);
    },
    [
      filteredReleases,
      itemsPerPage,
      setReleaseLatestMode,
      setReleaseSearchQuery,
      setReleaseShowMode,
      setReleaseViewMode,
    ],
  );

  const filteredUnreadReleaseIds = useMemo(() => {
    return latestModeReleases
      .filter(({ release }) => !readReleases.has(release.id))
      .map(({ release }) => release.id);
  }, [latestModeReleases, readReleases]);

  const filteredUnreadCount = filteredUnreadReleaseIds.length;

  // 按仓库分组的 Release 数据（仅仓库视图需要）
  const repositoryGroups = useMemo(() => {
    if (viewMode === 'timeline') return [];

    const groups = new Map<
      number,
      {
        repository: Release['repository'];
        releases: typeof filteredReleases;
        latestRelease: Release;
        latestPublishedTimestamp: number;
      }
    >();

    filteredReleases.forEach(({ release, displayLinks, allLinks, assetBadges, riskSignals }) => {
      const repoId = release.repository.id;
      const publishedTimestamp = getDerivedReleaseData(release).publishedTimestamp;
      if (!groups.has(repoId)) {
        groups.set(repoId, {
          repository: release.repository,
          releases: [],
          latestRelease: release,
          latestPublishedTimestamp: publishedTimestamp,
        });
      }
      const group = groups.get(repoId)!;
      group.releases.push({ release, displayLinks, allLinks, assetBadges, riskSignals });
      // 更新最新发布
      if (publishedTimestamp > group.latestPublishedTimestamp) {
        group.latestRelease = release;
        group.latestPublishedTimestamp = publishedTimestamp;
      }
    });

    // 仓库容器的更新时间应覆盖所有可见 Release 的发布时间和资产更新时间。
    // latestRelease 仍用于展示“最新版本”标签，避免改变版本标签的语义。
    return Array.from(groups.values())
      .map((group) => {
        const latestUpdatedRelease = latestEffectiveRelease(
          group.releases.map(({ release }) => release),
        );
        const rawEffectiveTimestamp = latestUpdatedRelease
          ? getDerivedReleaseData(latestUpdatedRelease).effectiveTimestamp
          : -Infinity;
        return {
          repository: group.repository,
          releases: group.releases,
          latestRelease: group.latestRelease,
          latestUpdatedRelease,
          latestEffectiveTimestamp: Number.isNaN(rawEffectiveTimestamp)
            ? -Infinity
            : rawEffectiveTimestamp,
        };
      })
      .sort((a, b) => b.latestEffectiveTimestamp - a.latestEffectiveTimestamp);
  }, [filteredReleases, viewMode]);

  // 根据视图模式计算分页
  const totalPages =
    viewMode === 'timeline'
      ? Math.ceil(filteredReleases.length / itemsPerPage)
      : Math.ceil(repositoryGroups.length / itemsPerPage);
  const visibleResultCount =
    viewMode === 'timeline' ? filteredReleases.length : repositoryGroups.length;
  const clampedPage = Math.max(1, Math.min(currentPage, totalPages || 1));
  const startIndex = (clampedPage - 1) * itemsPerPage;
  const paginatedReleases = useMemo(
    () =>
      viewMode === 'timeline' ? filteredReleases.slice(startIndex, startIndex + itemsPerPage) : [],
    [viewMode, filteredReleases, startIndex, itemsPerPage],
  );
  const paginatedRepositoryGroups = useMemo(
    () =>
      viewMode === 'timeline' ? [] : repositoryGroups.slice(startIndex, startIndex + itemsPerPage),
    [viewMode, repositoryGroups, startIndex, itemsPerPage],
  );

  // 同步 currentPage 状态，确保始终在有效范围内
  useEffect(() => {
    const maxPage = Math.max(totalPages, 1);
    if (currentPage < 1 || currentPage > maxPage) {
      setCurrentPage(Math.min(Math.max(currentPage, 1), maxPage));
    }
  }, [totalPages, currentPage]);

  const isMobile = useIsMobile();
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useSearchShortcuts({
    inputRef: searchInputRef,
    onFocusSearch: () => {
      searchInputRef.current?.focus();
    },
    onClearSearch: () => {
      setReleaseSearchQuery('');
      setCurrentPage(1);
    },
  });

  useEffect(() => {
    if (!isMobile && mobileFiltersOpen) {
      setMobileFiltersOpen(false);
    }
  }, [isMobile, mobileFiltersOpen]);

  const hasRiskFilter = filterSecurityFix || filterBreakingChange;
  const hasNonRiskFilter = Boolean(
    searchQuery.trim() || releaseSourceRepoFilter || effectiveFilterIds.length > 0,
  );
  const hasActiveTimelineFilter = hasNonRiskFilter || hasRiskFilter;

  const activeMobileFilterCount =
    (releaseShowMode !== 'all' ? 1 : 0) +
    (releaseLatestMode === 'latest' ? 1 : 0) +
    selectedFilters.length +
    (releaseSourceRepoFilter ? 1 : 0) +
    (filterSecurityFix ? 1 : 0) +
    (filterBreakingChange ? 1 : 0);

  // Filter handlers - 使用全局状态
  const handleFilterToggle = (filterId: string) => {
    toggleReleaseSelectedFilter(filterId);
    setCurrentPage(1); // Reset to first page when filtering
  };

  const handleClearRiskFilters = () => {
    setFilterSecurityFix(false);
    setFilterBreakingChange(false);
    setCurrentPage(1);
  };

  const handleResetAllFilters = () => {
    clearReleaseSelectedFilters();
    if (releaseSourceRepoFilter) {
      setReleaseSourceRepoFilter(null);
    }
    if (searchQuery.trim()) {
      setReleaseSearchQuery('');
    }
    setFilterSecurityFix(false);
    setFilterBreakingChange(false);
    setCurrentPage(1);
  };

  const handleClearFilters = () => {
    clearReleaseSelectedFilters();
    if (filterSecurityFix) {
      setFilterSecurityFix(false);
    }
    if (filterBreakingChange) {
      setFilterBreakingChange(false);
    }
    setCurrentPage(1);
  };

  const handleClearSearchOrRepoFilter = () => {
    if (releaseSourceRepoFilter) {
      setReleaseSourceRepoFilter(null);
    }
    if (searchQuery.trim()) {
      setReleaseSearchQuery('');
    }
    setCurrentPage(1);
  };

  const handleShowModeChange = (mode: 'all' | 'unread' | 'updatable') => {
    setReleaseShowMode(mode);
    setCurrentPage(1);
    if (isMobile) {
      setMobileFiltersOpen(false);
    }
  };

  const handleLatestModeChange = (mode: 'all' | 'latest') => {
    setReleaseLatestMode(mode);
    setCurrentPage(1);
    if (isMobile) {
      setMobileFiltersOpen(false);
    }
  };

  const handleMarkInstalled = useCallback(
    (repoFullName: string, version: string) => {
      const repoKey = normalizeRepoKey(repoFullName);
      const existing = effectiveRepoRules[repoKey];
      const nextRule: RepoReleaseRule = {
        prerelease_mode: existing?.prerelease_mode ?? 'inherit',
        version_include_regex: existing?.version_include_regex ?? '',
        version_exclude_regex: existing?.version_exclude_regex ?? '',
        installed_version: version,
        installed_at: new Date().toISOString(),
        local_target: existing?.local_target,
        post_download_hook: existing?.post_download_hook,
      };
      handleSaveRepoRule(repoFullName, nextRule);
    },
    [effectiveRepoRules, handleSaveRepoRule],
  );

  const {
    probeTargetVersion: probeLocalTargetVersion,
    applyUpdate: applyLocalUpdate,
    runHook: runLocalUpdateHook,
    rollbackUpdate: rollbackLocalUpdate,
  } = localUpdater;

  const handleRefreshInstalledVersion = useCallback(
    (repoFullName: string, rule: RepoReleaseRule) => {
      const target = rule.local_target;
      if (!target) return;
      void (async () => {
        try {
          const res = await probeLocalTargetVersion(target);
          if (res.ok && res.version) {
            handleMarkInstalled(repoFullName, res.version);
          } else if (!res.ok && res.error && res.error !== 'DESKTOP_ONLY') {
            console.error('Failed to refresh installed version:', res.error);
            toast(t('localUpdater.probe-failed'), 'error');
          }
        } catch (error) {
          console.error('Failed to refresh installed version:', error);
          toast(t('localUpdater.probe-failed'), 'error');
        }
      })();
    },
    [probeLocalTargetVersion, handleMarkInstalled, t, toast],
  );

  const handleInstallAsset = useCallback(
    (task: DesktopDownloadTask, rule?: RepoReleaseRule) => {
      void (async () => {
        try {
          const runApply = async (opts?: {
            quitRunningApp?: boolean;
            forceSignatureOverride?: boolean;
          }) =>
            applyLocalUpdate({
              task: {
                id: task.id,
                repoFullName: task.repoFullName,
                tagName: task.tagName,
                assetName: task.fileName,
                finalPath: task.filePath,
                checksumStatus: task.checksumStatus,
              },
              rule,
              ...opts,
            });

          const applyOpts: {
            quitRunningApp?: boolean;
            forceSignatureOverride?: boolean;
          } = {};
          let result = await runApply(applyOpts);
          for (let attempt = 0; attempt < 2 && !result.ok; attempt += 1) {
            if (result.appRunning && !applyOpts.quitRunningApp) {
              const shouldQuit = await confirm(
                t('localUpdater.app-running-title'),
                t('localUpdater.app-running-message', {
                  app: rule?.local_target?.display_name || task.repoFullName,
                }),
                {
                  confirmText: t('localUpdater.quit-and-continue'),
                },
              );
              if (!shouldQuit) return;
              applyOpts.quitRunningApp = true;
              result = await runApply(applyOpts);
              continue;
            }
            if (result.requiresSignatureConfirmation && !applyOpts.forceSignatureOverride) {
              const shouldOverride = await confirm(
                t('localUpdater.signature-mismatch-title'),
                result.error || t('localUpdater.signature-mismatch-message'),
                {
                  confirmText: t('localUpdater.force-continue'),
                  type: 'danger',
                },
              );
              if (!shouldOverride) return;
              applyOpts.forceSignatureOverride = true;
              result = await runApply(applyOpts);
              continue;
            }
            break;
          }
          const isRealReplacement =
            result.mode === 'macos_app_replaced' || result.mode === 'portable_replaced';
          if (result.ok && isRealReplacement && (result.installedVersion || task.tagName)) {
            handleMarkInstalled(task.repoFullName, result.installedVersion || task.tagName || '');
          } else if (!result.ok) {
            console.error('Failed to install local app asset:', result.error || result.errorCode);
            if (!result.appRunning && !result.requiresSignatureConfirmation) {
              const formatted = formatLocalAppUpdateError(
                result.errorCode,
                {
                  expectedBundleId: result.expectedBundleId,
                  actualBundleId: result.actualBundleId,
                  expectedTeamId: result.expectedTeamId,
                  actualTeamId: result.actualTeamId,
                  installedVersion: result.installedVersion,
                  targetVersion: (result as { targetVersion?: string }).targetVersion,
                },
                result.error,
                t,
              );
              toast(formatted.summary, 'error');
            }
          }
        } catch (error) {
          console.error('Failed to install local app asset:', error);
          const formatted = formatLocalAppUpdateError(
            'IPC_ERROR',
            undefined,
            error instanceof Error ? error.message : String(error),
            t,
          );
          toast(formatted.summary, 'error');
        }
      })();
    },
    [applyLocalUpdate, confirm, t, handleMarkInstalled, toast],
  );

  const handleRunHookForAsset = useCallback(
    (task: DesktopDownloadTask, rule: RepoReleaseRule) => {
      if (!rule.post_download_hook?.enabled) return;
      const hook = rule.post_download_hook;
      void (async () => {
        try {
          const ok = await confirm(
            t('localUpdater.run-update-command'),
            `${t('localUpdater.hook-section-title')}\n${hook.command}`,
            {
              confirmText: t('localUpdater.run-update-command'),
              type: 'warning',
            },
          );
          if (!ok) return;
          const result = await runLocalUpdateHook({
            taskId: task.id,
            task: {
              repoFullName: task.repoFullName,
              tagName: task.tagName,
              assetName: task.fileName,
              finalPath: task.filePath,
              checksumStatus: task.checksumStatus,
            },
            hook,
          });
          if (result.ok && task.tagName) {
            handleMarkInstalled(task.repoFullName, task.tagName);
          } else if (!result.ok) {
            console.error(
              'Post-download hook failed:',
              result.stderr || result.errorCode || result.exitCode,
            );
          }
        } catch (error) {
          console.error('Failed to run post-download hook:', error);
          toast(t('errors:userFacing.unknown'), 'error');
        }
      })();
    },
    [runLocalUpdateHook, handleMarkInstalled, confirm, t, toast],
  );

  const handleRollbackUpdate = useCallback(
    (repoFullName: string, taskId?: string) => {
      void (async () => {
        try {
          const repoKey = normalizeRepoKey(repoFullName);
          const latestBackup = localUpdater.backupsByRepo[repoKey]?.[0];
          const latestBackupVersion = latestBackup?.previousVersion?.trim() || '';
          // Bind the request to the backup whose version the user confirms, so
          // the main process can never restore a different snapshot than the
          // one named in the dialog.
          const backupId = latestBackup?.id || undefined;
          const appName = effectiveRepoRules[repoKey]?.local_target?.display_name || repoFullName;
          const ok = await confirm(
            t('localUpdater.rollback-confirm-title'),
            latestBackupVersion
              ? t('localUpdater.rollback-confirm-message-version', {
                  repo: repoFullName,
                  version: latestBackupVersion,
                })
              : t('localUpdater.rollback-confirm-message', { repo: repoFullName }),
            {
              confirmText: t('localUpdater.rollback'),
              type: 'danger',
            },
          );
          if (!ok) return;
          let res = await rollbackLocalUpdate(repoFullName, { taskId, backupId });
          if (!res.ok && res.appRunning) {
            const shouldQuit = await confirm(
              t('localUpdater.app-running-title'),
              latestBackupVersion
                ? t('localUpdater.app-running-rollback-message-version', {
                    app: appName,
                    version: latestBackupVersion,
                  })
                : t('localUpdater.app-running-rollback-message', { app: appName }),
              {
                confirmText: t('localUpdater.quit-and-continue-rollback'),
              },
            );
            if (!shouldQuit) return;
            res = await rollbackLocalUpdate(repoFullName, {
              quitRunningApp: true,
              taskId,
              backupId,
            });
          }
          if (res.ok) {
            if (res.restoredVersion) {
              handleMarkInstalled(repoFullName, res.restoredVersion);
            }
            toast(
              res.restoredVersion
                ? t('localUpdater.rollback-success', { version: res.restoredVersion })
                : t('localUpdater.rollback-success-generic'),
              'success',
            );
          } else {
            console.error('Failed to rollback local app update:', res.error || res.errorCode);
            const formatted = formatLocalAppUpdateError(res.errorCode, undefined, res.error, t);
            toast(formatted.summary, 'error');
          }
        } catch (error) {
          console.error('Failed to rollback local app update:', error);
          const formatted = formatLocalAppUpdateError(
            'IPC_ERROR',
            undefined,
            error instanceof Error ? error.message : String(error),
            t,
          );
          toast(formatted.summary, 'error');
        }
      })();
    },
    [
      localUpdater.backupsByRepo,
      effectiveRepoRules,
      rollbackLocalUpdate,
      confirm,
      t,
      handleMarkInstalled,
      toast,
    ],
  );

  const isReleaseUnread = useCallback(
    (releaseId: number) => {
      return !readReleases.has(releaseId);
    },
    [readReleases],
  );

  const getTruncatedBody = useCallback((body: string, maxLength = 300) => {
    if (body.length <= maxLength) return body;

    const lines = body.split(/\n\n|\r\n\r\n|\n|\r\n/);
    let result = '';
    for (const line of lines) {
      if ((result + line).length > maxLength) break;
      result += (result ? '\n\n' : '') + line;
    }

    if (result.length < maxLength * 0.3) {
      let cutPoint = maxLength;
      const safeBreakpoints = ['\n', ' ', ')', ']', '`', '*', '_', '.', ',', ';', '!', '?'];

      for (let i = maxLength; i >= maxLength * 0.5; i--) {
        if (safeBreakpoints.includes(body[i])) {
          cutPoint = i + 1;
          break;
        }
      }

      const beforeCut = body.substring(0, cutPoint);
      const openBrackets =
        (beforeCut.match(/\[/g) || []).length - (beforeCut.match(/\]/g) || []).length;
      const openParens =
        (beforeCut.match(/\(/g) || []).length - (beforeCut.match(/\)/g) || []).length;
      const openBackticks = (beforeCut.match(/`/g) || []).length;

      if (openBrackets > 0 || openParens > 0) {
        const lastOpenBracket = beforeCut.lastIndexOf('[');
        const lastOpenParen = beforeCut.lastIndexOf('(');
        const validIndices = [lastOpenBracket, lastOpenParen].filter((i) => i >= 0);
        if (validIndices.length > 0) {
          const minIndex = Math.min(...validIndices);
          if (minIndex > maxLength * 0.5) {
            cutPoint = minIndex;
          }
        }
      }

      if (openBackticks % 2 !== 0) {
        const lastBacktick = beforeCut.lastIndexOf('`');
        if (lastBacktick > maxLength * 0.5) {
          cutPoint = lastBacktick;
        }
      }

      result = body.substring(0, cutPoint).trimEnd();
    }

    return result + '…';
  }, []);

  const releasesTruncatedBody = useMemo(() => {
    const map = new Map<number, string>();
    if (viewMode === 'timeline') {
      paginatedReleases.forEach(({ release }) => {
        map.set(release.id, getTruncatedBody(release.body || '', 500));
      });
      return map;
    }
    paginatedRepositoryGroups.forEach(({ repository, releases }) => {
      if (!expandedRepositories.has(repository.id)) return;
      releases.forEach(({ release }) => {
        if (!map.has(release.id)) {
          map.set(release.id, getTruncatedBody(release.body || '', 500));
        }
      });
    });
    return map;
  }, [
    viewMode,
    paginatedReleases,
    paginatedRepositoryGroups,
    expandedRepositories,
    getTruncatedBody,
  ]);

  const desktopDownloads = useDesktopReleaseDownloads();

  const releaseHeaderActions = (
    <div className="app-release-header-actions">
      {lastRefreshTime && activeReleaseRepoCount > 0 && (
        <span className="app-workspace-header-note">
          {t('releaseTimeline.last-refresh-time', {
            time: formatDistanceToNow(new Date(lastRefreshTime), {
              addSuffix: true,
              locale: getDateFnsLocale(language),
            }),
          })}
        </span>
      )}
      {desktopDownloads.supported && (
        <Popover
          open={isDownloadsPopoverOpen}
          onOpenChange={(open) => {
            setIsDownloadsPopoverOpen(open);
            if (open && isDesktopDownloadDirSupported()) {
              void getDesktopDownloadDir()
                .then((info) => {
                  if (info) setDownloadDirInfo(info);
                })
                .catch(() => {});
            }
          }}
        >
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant={desktopDownloads.activeCount > 0 ? 'primary' : 'outline'}
              size="sm"
              className="gap-1.5"
              data-testid="desktop-downloads-trigger"
            >
              <Download className="size-3.5" aria-hidden="true" />
              <span>{t('desktopDownloads.title')}</span>
              {desktopDownloads.activeCount > 0 && (
                <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-paper/20 px-1 text-[10px] font-semibold tabular-nums">
                  {desktopDownloads.activeCount}
                </span>
              )}
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            className="w-[360px] p-0"
            data-testid="desktop-downloads-popover"
          >
            <div className="flex items-center justify-between border-b border-subtle px-3.5 py-2.5">
              <span className="text-label font-semibold text-foreground">
                {t('desktopDownloads.title')}
              </span>
              {desktopDownloads.tasks.some((task) => task.status !== 'downloading') && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-label-sm text-accent-text hover:text-accent-text"
                  onClick={() => void desktopDownloads.clearCompleted()}
                >
                  {t('desktopDownloads.clear-completed')}
                </Button>
              )}
            </div>
            {downloadDirInfo?.downloadDir && (
              <div
                className="flex items-center justify-between gap-2 border-b border-subtle bg-sunken/70 px-3.5 py-1.5 text-caption"
                data-testid="desktop-downloads-dir-bar"
              >
                <div className="flex min-w-0 flex-1 items-center gap-1.5 text-tertiary">
                  <FolderOpen className="size-3 shrink-0" aria-hidden="true" />
                  <span className="truncate font-mono" title={downloadDirInfo.downloadDir}>
                    {downloadDirInfo.downloadDir}
                  </span>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-5 shrink-0 px-1.5 text-caption text-accent-text hover:text-accent-text"
                  data-testid="desktop-downloads-dir-settings-btn"
                  onClick={() => {
                    setIsDownloadsPopoverOpen(false);
                    navigateToSettingsTab('network');
                  }}
                >
                  {t('desktopDownloads.change-save-dir')}
                </Button>
              </div>
            )}
            {desktopDownloads.tasks.length === 0 ? (
              <p className="px-3.5 py-6 text-center text-label-sm text-tertiary">
                {t('desktopDownloads.empty')}
              </p>
            ) : (
              <ul className="max-h-80 divide-y divide-subtle overflow-y-auto">
                {desktopDownloads.tasks.map((task) => {
                  const pct =
                    task.totalBytes > 0
                      ? Math.min(100, Math.round((task.receivedBytes / task.totalBytes) * 100))
                      : null;
                  const localizedError =
                    task.status === 'canceled'
                      ? t('desktopDownloads.canceled')
                      : task.errorCode
                        ? formatDesktopDownloadError(task.errorCode, task.errorMeta, task.error, t)
                        : task.error || t('desktopDownloads.failed');
                  return (
                    <li key={task.id} className="px-3.5 py-2.5">
                      {task.status === 'downloading' ? (
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className="min-w-0 flex-1 truncate text-label font-medium text-foreground"
                              title={task.fileName}
                            >
                              {task.fileName}
                            </span>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              className="size-6 shrink-0"
                              aria-label={t('desktopDownloads.cancel')}
                              onClick={() => void desktopDownloads.cancelDownload(task.id)}
                            >
                              <X className="size-3.5" aria-hidden="true" />
                            </Button>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded-full bg-sunken">
                            <div
                              className="h-full rounded-full bg-accent-solid transition-[width] duration-150"
                              style={{ width: `${pct ?? 15}%` }}
                            />
                          </div>
                          <div className="flex items-center justify-between text-caption text-tertiary tabular-nums">
                            <span>
                              {pct !== null ? `${pct}%` : formatFileSize(task.receivedBytes)}
                            </span>
                            <span>
                              {task.speedBytesPerSec > 0
                                ? `${formatFileSize(task.speedBytesPerSec)}/s`
                                : ''}
                            </span>
                          </div>
                        </div>
                      ) : task.status === 'completed' ? (
                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 flex-1 items-center gap-1.5">
                              <CircleCheck
                                className="size-3.5 shrink-0 text-success"
                                aria-hidden="true"
                              />
                              <span
                                className="truncate text-label-sm text-foreground"
                                title={task.fileName}
                              >
                                {task.fileName}
                              </span>
                            </div>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-6 shrink-0 px-2 text-caption"
                              onClick={() => void desktopDownloads.revealInFolder(task.id)}
                            >
                              <FolderOpen className="size-3" aria-hidden="true" />
                              <span>{t('desktopDownloads.reveal-in-folder')}</span>
                            </Button>
                          </div>
                          <DesktopAssetChecksumBadge
                            task={task}
                            onReverify={(taskId) =>
                              void desktopDownloads.reverifyDownloadChecksum(taskId)
                            }
                            isReverifying={desktopDownloads.reverifyingTaskIds.has(task.id)}
                          />
                        </div>
                      ) : (
                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <p
                                className="truncate text-label-sm text-foreground"
                                title={task.fileName}
                              >
                                {task.fileName}
                              </p>
                              <p
                                className="truncate text-caption text-destructive"
                                title={localizedError}
                              >
                                {localizedError}
                              </p>
                            </div>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-6 shrink-0 px-2 text-caption"
                              onClick={() => void desktopDownloads.retryDownload(task.id)}
                            >
                              <RefreshCw className="size-3" aria-hidden="true" />
                              <span>{t('desktopDownloads.retry')}</span>
                            </Button>
                          </div>
                          {task.checksumStatus === 'mismatch' && (
                            <DesktopAssetChecksumBadge task={task} />
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </PopoverContent>
        </Popover>
      )}
    </div>
  );

  const releaseToolbarControls = (
    <div className="app-release-toolbar-controls">
      <label className="app-release-option">
        <span>{t('releaseTimeline.include-pre-release')}</span>
        <Switch
          checked={includePreRelease}
          disabled={activeReleaseRepoCount === 0}
          onCheckedChange={setIncludePreRelease}
          aria-label={t('releaseTimeline.include-pre-release')}
        />
      </label>
      <Button
        type="button"
        variant="outline"
        onClick={() => setIsPeriodicDigestDrawerOpen(true)}
        className="gap-1.5"
        title={t('periodicDigest.drawer-title')}
      >
        <Sparkles className="size-3.5 text-accent-text" aria-hidden="true" />
        <span>{t('periodicDigest.toolbar-button')}</span>
        {periodicDigestState.latestDigest &&
          periodicDigestState.latestDigest.stats.securityFixCount > 0 && (
            <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-medium text-on-destructive tabular-nums">
              {periodicDigestState.latestDigest.stats.securityFixCount}
            </span>
          )}
      </Button>
      <Button
        type="button"
        variant="outline"
        onClick={() => setIsMonitorDrawerOpen(true)}
        className="gap-1.5"
        title={t('releaseMonitor.drawer-title')}
      >
        <Radio
          className={`size-3.5 ${monitorConfig.enabled ? 'text-success' : 'text-tertiary'}`}
          aria-hidden="true"
        />
        <span>{t('releaseMonitor.drawer-button')}</span>
        {failedDeliveries.length > 0 && (
          <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-medium text-on-destructive tabular-nums">
            {failedDeliveries.length}
          </span>
        )}
      </Button>
      {isDesktopLocalUpdater && releaseShowMode === 'updatable' && activeReleaseRepoCount > 0 && (
        <Button
          type="button"
          variant="outline"
          onClick={() => void handleManualRescanLocalApps()}
          disabled={localUpdater.scanningApps}
          className="gap-1.5"
          title={t('localUpdater.rescan-local-apps')}
          data-testid="rescan-local-apps-btn"
        >
          <RefreshCw
            className={`size-3.5 ${localUpdater.scanningApps ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>{t('localUpdater.rescan-local-apps')}</span>
        </Button>
      )}
      {activeReleaseRepoCount > 0 && (
        <div className="flex items-center gap-1.5">
          <Button
            variant="primary"
            onClick={() => void handleRefresh()}
            disabled={releaseIsRefreshing}
            className="gap-1.5"
          >
            <RefreshCw className={`size-3.5 ${releaseIsRefreshing ? 'animate-spin' : ''}`} />
            <span>
              {releaseIsRefreshing ? t('releaseTimeline.refreshing') : t('releaseTimeline.refresh')}
            </span>
          </Button>
          {releaseIsRefreshing && (
            <Button
              type="button"
              variant="outline"
              onClick={handleCancelRefresh}
              className="gap-1.5"
            >
              <X className="size-3.5" aria-hidden="true" />
              <span>{t('common:githubStatus.cancel')}</span>
            </Button>
          )}
        </div>
      )}
    </div>
  );

  const releaseToolbar = (
    <div className="ui-toolbar app-page-toolbar app-release-toolbar mt-3!">
      <div className="app-release-search-row">
        <div className="relative app-release-search-field">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-tertiary"
            aria-hidden="true"
          />
          <Input
            ref={searchInputRef}
            type="text"
            aria-label={t('releaseTimeline.search-releases')}
            placeholder={t('releaseTimeline.search-releases')}
            value={searchQuery}
            onChange={(e) => {
              setReleaseSearchQuery(e.target.value);
              setCurrentPage(1);
            }}
            className="w-full pl-8 pr-8"
          />
          {searchQuery && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => {
                setReleaseSearchQuery('');
                setCurrentPage(1);
              }}
              aria-label={t('releaseTimeline.clear-search')}
              className="absolute right-1 top-1/2 -translate-y-1/2 text-tertiary hover:text-foreground"
            >
              <X className="size-3.5" />
            </Button>
          )}
        </div>
        {releaseToolbarControls}
      </div>
    </div>
  );

  const mobileReleaseStickyHeader = (
    <div
      className="sticky top-[44px] z-30 border-b border-subtle bg-navigator/95 px-3 pt-1.5 pb-2 backdrop-blur-sm"
      data-testid="mobile-releases-toolbar"
    >
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <h1 className="m-0 flex min-w-0 items-baseline gap-1.5 truncate text-[15px] font-semibold leading-5 tracking-[-0.011em] text-foreground">
          <span className="truncate">{t('releaseTimeline.release-timeline')}</span>
          {subscribedReleases.length > 0 && (
            <>
              <span className="shrink-0 text-label-sm font-normal text-tertiary" aria-hidden="true">
                ·
              </span>
              <span className="shrink-0 text-label-sm font-normal text-tertiary tabular-nums">
                {visibleResultCount}
              </span>
            </>
          )}
        </h1>
        {unreadCount > 0 && (
          <span className="shrink-0 text-label-sm text-accent-text tabular-nums">
            {unreadCount} {t('releaseTimeline.unread')}
          </span>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="md"
            aria-expanded={mobileFiltersOpen}
            aria-label={t('releaseTimeline.filters')}
            onClick={() => setMobileFiltersOpen(true)}
            className={`h-9 min-h-9 shrink-0 gap-1.5 rounded-md px-2.5 text-label font-medium ${
              activeMobileFilterCount > 0
                ? 'bg-accent-tint text-accent-text shadow-[0_0_0_1px_var(--accent-tint-strong)] hover:bg-accent-tint-strong hover:text-accent-text'
                : 'text-secondary hover:text-foreground'
            }`}
          >
            <SlidersHorizontal className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{t('app:searchBar.filters')}</span>
            {activeMobileFilterCount > 0 && (
              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-xs bg-accent-solid px-1 text-caption text-on-accent tabular-nums">
                {activeMobileFilterCount}
              </span>
            )}
          </Button>

          <div className="relative min-w-0 flex-1">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-tertiary"
              aria-hidden="true"
            />
            <Input
              ref={searchInputRef}
              type="text"
              placeholder={t('releaseTimeline.search-releases')}
              value={searchQuery}
              onChange={(e) => {
                setReleaseSearchQuery(e.target.value);
                setCurrentPage(1);
              }}
              className="h-9 min-h-9 w-full pl-8 pr-8 text-label"
            />
            {searchQuery && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => {
                  setReleaseSearchQuery('');
                  setCurrentPage(1);
                }}
                aria-label={t('releaseTimeline.clear-search')}
                className="absolute right-1 top-1/2 -translate-y-1/2 text-tertiary hover:text-foreground"
              >
                <X className="size-3.5" />
              </Button>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2">
          <Select
            value={viewMode}
            onValueChange={(value) => {
              if (value === 'timeline' || value === 'repository') {
                setReleaseViewMode(value);
                setCurrentPage(1);
              }
            }}
          >
            <SelectTrigger
              aria-label={t('releaseTimeline.view-mode')}
              className="h-9! min-h-9 w-auto min-w-[132px] max-w-[172px] px-2.5 text-label"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="timeline">{t('releaseTimeline.timeline-view')}</SelectItem>
              <SelectItem value="repository">{t('releaseTimeline.repository-view')}</SelectItem>
            </SelectContent>
          </Select>

          <div className="flex shrink-0 items-center gap-1.5">
            {activeReleaseRepoCount > 0 && (
              <Button
                variant="primary"
                onClick={() => void handleRefresh()}
                disabled={releaseIsRefreshing}
                className="h-9 min-h-9 gap-1.5 px-3"
              >
                <RefreshCw className={`size-3.5 ${releaseIsRefreshing ? 'animate-spin' : ''}`} />
                <span>
                  {releaseIsRefreshing
                    ? t('releaseTimeline.refreshing')
                    : t('releaseTimeline.refresh')}
                </span>
              </Button>
            )}

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label={t('repositories:repositoryCard.more-actions')}
                  title={t('repositories:repositoryCard.more-actions')}
                  className="size-9 min-h-9 min-w-9 shrink-0 rounded-md text-secondary hover:text-foreground"
                >
                  <Ellipsis className="size-4" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuCheckboxItem
                  checked={includePreRelease}
                  disabled={activeReleaseRepoCount === 0}
                  onCheckedChange={(checked) => setIncludePreRelease(Boolean(checked))}
                >
                  {t('releaseTimeline.include-pre-release')}
                </DropdownMenuCheckboxItem>
                <DropdownMenuItem
                  disabled={isMarkingAllRead || unreadCount === 0}
                  onSelect={() => {
                    void handleMarkAllRead();
                  }}
                >
                  <CircleCheckBig className="size-4" aria-hidden="true" />
                  <span>{t('releaseTimeline.mark-all-read')}</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>{t('releaseTimeline.items-per-page')}</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={String(itemsPerPage)}
                  onValueChange={(value) => {
                    setItemsPerPage(Number(value));
                    setCurrentPage(1);
                  }}
                >
                  <DropdownMenuRadioItem value="20">20</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="50">50</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="100">100</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="200">200</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>
    </div>
  );

  const releaseSidebarBody = (
    <ContextSidebarBody className={isMobile ? 'flex-1' : undefined}>
      <section className="app-side-section" aria-label={t('releaseTimeline.inbox-section')}>
        <p className="app-section-label app-side-group-label">
          {t('releaseTimeline.inbox-section')}
        </p>
        <div className="app-side-list">
          <Button
            variant="ghost"
            onClick={() => handleShowModeChange('all')}
            disabled={activeReleaseRepoCount === 0}
            aria-pressed={releaseShowMode === 'all'}
            className="app-side-item justify-between"
          >
            <span className="app-side-item-label">
              <Inbox className="h-4 w-4" />
              <span>{t('releaseTimeline.all-releases')}</span>
            </span>
            <span className="app-side-count">{subscribedReleases.length}</span>
          </Button>
          <Button
            variant="ghost"
            onClick={() => handleShowModeChange('unread')}
            disabled={activeReleaseRepoCount === 0}
            aria-pressed={releaseShowMode === 'unread'}
            className="app-side-item justify-between"
          >
            <span className="app-side-item-label">
              <Mail className="h-4 w-4" />
              <span>{t('releaseTimeline.unread-filter')}</span>
            </span>
            <span className="app-side-count">{unreadCount}</span>
          </Button>
          <Button
            variant="ghost"
            onClick={() => handleShowModeChange('updatable')}
            disabled={activeReleaseRepoCount === 0}
            aria-pressed={releaseShowMode === 'updatable'}
            className="app-side-item justify-between"
            data-testid="release-filter-updatable"
          >
            <span className="app-side-item-label">
              <ArrowUpCircle className="h-4 w-4 text-accent-text" />
              <span>{t('releaseTimeline.updatable-filter')}</span>
            </span>
            <span className="app-side-count">{updatableCount}</span>
          </Button>
        </div>
      </section>

      <section className="app-side-section" aria-label={t('releaseTimeline.version-range')}>
        <p className="app-section-label app-side-group-label">
          {t('releaseTimeline.version-range')}
        </p>
        <div className="app-side-list">
          <Button
            variant="ghost"
            onClick={() => handleLatestModeChange('all')}
            disabled={activeReleaseRepoCount === 0}
            aria-pressed={releaseLatestMode === 'all'}
            className="app-side-item justify-between"
          >
            <span className="app-side-item-label">
              <Package className="h-4 w-4" />
              <span>{t('releaseTimeline.show-all-versions')}</span>
            </span>
          </Button>
          <Button
            variant="ghost"
            onClick={() => handleLatestModeChange('latest')}
            disabled={activeReleaseRepoCount === 0}
            aria-pressed={releaseLatestMode === 'latest'}
            className="app-side-item justify-between"
          >
            <span className="app-side-item-label">
              <BadgeCheck className="h-4 w-4" />
              <span>{t('releaseTimeline.latest-version-only')}</span>
            </span>
            <span className="app-side-count">{latestOnlyRepoCount}</span>
          </Button>
        </div>
      </section>

      <section className="app-side-section" aria-label={t('releaseRisk.sidebar-section')}>
        <p className="app-section-label app-side-group-label">{t('releaseRisk.sidebar-section')}</p>
        <div className="app-side-list">
          <Button
            variant="ghost"
            onClick={() => {
              setFilterSecurityFix((prev) => !prev);
              setCurrentPage(1);
            }}
            disabled={activeReleaseRepoCount === 0}
            aria-pressed={filterSecurityFix}
            className="app-side-item justify-between"
          >
            <span className="app-side-item-label">
              <ShieldAlert className="h-4 w-4 text-destructive" aria-hidden="true" />
              <span>{t('releaseRisk.security-fix')}</span>
            </span>
            <span className="app-side-count">{riskSignalCounts.security}</span>
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              setFilterBreakingChange((prev) => !prev);
              setCurrentPage(1);
            }}
            disabled={activeReleaseRepoCount === 0}
            aria-pressed={filterBreakingChange}
            className="app-side-item justify-between"
          >
            <span className="app-side-item-label">
              <TriangleAlert className="h-4 w-4 text-warning-text" aria-hidden="true" />
              <span>{t('releaseRisk.breaking-change')}</span>
            </span>
            <span className="app-side-count">{riskSignalCounts.breaking}</span>
          </Button>
        </div>
      </section>

      <section
        className="app-side-section app-release-asset-filters"
        aria-label={t('app:assetFilterManager.filters')}
      >
        {isViewActive && (
          <AssetFilterManager
            selectedFilters={selectedFilters}
            onFilterToggle={handleFilterToggle}
            onClearFilters={handleClearFilters}
            currentSystemFilter={currentSystemFilter}
          />
        )}
      </section>

      <section className="app-side-section" aria-label={t('releaseTimeline.sources')}>
        <div className="app-collection-row">
          <p className="app-section-label">{t('releaseTimeline.sources')}</p>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              onClick={() => {
                if (isSourceSearchOpen) {
                  setIsSourceSearchOpen(false);
                  setSourceSearchQuery('');
                } else {
                  shouldFocusSourceSearchRef.current = true;
                  setIsSourceSearchOpen(true);
                  if (!releaseSourcesExpanded) {
                    setReleaseSourcesExpanded(true);
                  }
                }
              }}
              variant="ghost"
              size="icon"
              className="linear-icon-button"
              aria-pressed={isSourceSearchOpen}
              title={t('releaseTimeline.search-sources')}
              aria-label={t('releaseTimeline.search-sources')}
            >
              <Search className="h-4 w-4" />
            </Button>
            <Button
              ref={sourceSettingsButtonRef}
              onClick={() => {
                if (isMobile) setMobileFiltersOpen(false);
                setIsReleaseSourceSettingsOpen(true);
              }}
              variant="ghost"
              size="icon"
              className="linear-icon-button"
              title={t('releaseTimeline.release-source-settings')}
              aria-label={t('releaseTimeline.release-source-settings')}
            >
              <SlidersHorizontal className="h-4 w-4" />
            </Button>
            <Button
              onClick={() => setReleaseSourcesExpanded((expanded) => !expanded)}
              variant="ghost"
              size="icon"
              className="linear-icon-button"
              title={
                releaseSourcesExpanded
                  ? t('releaseTimeline.collapse-sources')
                  : t('releaseTimeline.expand-sources')
              }
              aria-label={
                releaseSourcesExpanded
                  ? t('releaseTimeline.collapse-sources')
                  : t('releaseTimeline.expand-sources')
              }
              aria-expanded={releaseSourcesExpanded}
              aria-controls="release-source-list"
            >
              <ChevronDown
                className={`h-4 w-4 transition-transform ${releaseSourcesExpanded ? '' : '-rotate-90'}`}
              />
            </Button>
          </div>
        </div>
        {isSourceSearchOpen && releaseSourcesExpanded && (
          <div className="relative mb-1">
            <Search
              className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-tertiary"
              aria-hidden="true"
            />
            <Input
              ref={sourceSearchInputRef}
              type="text"
              value={sourceSearchQuery}
              onChange={(e) => setSourceSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setIsSourceSearchOpen(false);
                  setSourceSearchQuery('');
                }
              }}
              placeholder={t('releaseTimeline.search-source-repositories')}
              aria-label={t('releaseTimeline.search-source-repositories')}
              className="h-control w-full pl-7 pr-7 text-label-sm"
            />
            {sourceSearchQuery && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => {
                  setSourceSearchQuery('');
                  sourceSearchInputRef.current?.focus();
                }}
                aria-label={t('releaseTimeline.clear-search')}
                title={t('releaseTimeline.clear-search')}
                className="absolute right-0.5 top-1/2 -translate-y-1/2 text-tertiary hover:text-foreground"
              >
                <X className="size-3.5" aria-hidden="true" />
              </Button>
            )}
          </div>
        )}
        {releaseSourcesExpanded && errorSourceCount > 0 && (
          <div className="mb-1.5 flex items-center justify-between gap-1.5 rounded-md border border-destructive/30 bg-destructive-tint/40 px-2 py-1 text-caption">
            <button
              type="button"
              onClick={() => setShowOnlyErrorSources((prev) => !prev)}
              className="inline-flex items-center gap-1 rounded-xs text-destructive hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <TriangleAlert className="size-3 shrink-0" />
              <span>
                {showOnlyErrorSources
                  ? t('releaseMonitor.showing-errors-only', { count: errorSourceCount })
                  : t('releaseMonitor.error-sources-count', { count: errorSourceCount })}
              </span>
            </button>
            <button
              type="button"
              disabled={releaseIsRefreshing}
              onClick={() => void retryFailedRepos()}
              className="shrink-0 rounded-xs font-medium text-accent-text hover:underline disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t('releaseMonitor.retry-failed')}
            </button>
          </div>
        )}
        {releaseSourcesExpanded && (
          <div id="release-source-list" className="app-side-list">
            {resolvedReleaseSources.entries.length === 0 ? (
              <p className="app-side-empty">{t('releaseTimeline.sources-2')}</p>
            ) : filteredReleaseSourceEntries.length === 0 ? (
              <p className="app-side-empty">
                {t('releaseTimeline.no-matching-source-repositories')}
              </p>
            ) : (
              filteredReleaseSourceEntries.map((entry) => {
                const repoName = entry.repository.full_name;
                const repoKey = normalizeRepoKey(repoName);
                const count = releaseCountByRepoName.get(repoKey) ?? 0;
                const health = repoHealth[repoKey];
                const hasCustomRule = hasCustomRepoRule(effectiveRepoRules[repoKey]);
                const sourceLabels = formatReleaseSourceLabels(entry.sources, language);
                const healthTooltip =
                  health?.monitor_status === 'error' && health.last_error_message
                    ? `${repoName} · ${health.last_error_message}`
                    : sourceLabels
                      ? `${repoName} · ${sourceLabels}`
                      : repoName;
                const statusBadgeText =
                  health?.monitor_status === 'no_releases'
                    ? t('releaseMonitor.status-no-releases')
                    : health?.monitor_status === 'error'
                      ? t('releaseMonitor.status-error')
                      : null;
                const visibleRepoLabel = statusBadgeText
                  ? `${repoName} ${statusBadgeText}`
                  : repoName;
                const repoContextDetail =
                  health?.monitor_status === 'error' && health.last_error_message
                    ? health.last_error_message
                    : sourceLabels || null;
                const repoAriaLabel = composeAccessibleName(visibleRepoLabel, repoContextDetail);
                const isSelected =
                  !!releaseSourceRepoFilter &&
                  normalizeRepoKey(releaseSourceRepoFilter) === repoKey;
                return (
                  <div
                    key={repoName}
                    className={`app-side-source-row relative flex w-full items-center${hasCustomRule ? ' has-custom-rule' : ''}`}
                  >
                    <Button
                      variant="ghost"
                      onClick={() => {
                        setReleaseSourceRepoFilter((current) =>
                          current && normalizeRepoKey(current) === repoKey ? null : repoName,
                        );
                        setCurrentPage(1);
                        if (isMobile) setMobileFiltersOpen(false);
                      }}
                      aria-pressed={isSelected}
                      className="app-side-item w-full min-w-0 justify-between"
                      title={healthTooltip}
                      aria-label={repoAriaLabel}
                    >
                      <span className="app-side-item-label min-w-0 flex-1">
                        <span
                          className="app-side-source-icons inline-flex shrink-0 items-center gap-0.5"
                          aria-hidden="true"
                        >
                          {entry.sources.map((sourceId) => {
                            const SourceIcon = RELEASE_SOURCE_ICON_MAP[sourceId];
                            return <SourceIcon key={sourceId} className="h-3.5 w-3.5 shrink-0" />;
                          })}
                        </span>
                        <span className="truncate">{repoName}</span>
                        {health?.monitor_status === 'ok' && (
                          <span
                            className="size-1.5 shrink-0 rounded-full bg-success"
                            title={t('releaseMonitor.status-ok')}
                          />
                        )}
                        {health?.monitor_status === 'no_releases' && (
                          <span
                            className="shrink-0 rounded-xs bg-fill-hover px-1 text-[10px] text-tertiary"
                            title={t('releaseMonitor.status-no-releases')}
                          >
                            {t('releaseMonitor.status-no-releases')}
                          </span>
                        )}
                        {health?.monitor_status === 'error' && (
                          <span
                            className="shrink-0 rounded-xs bg-destructive-tint px-1 text-[10px] text-destructive"
                            title={health.last_error_message || t('releaseMonitor.status-error')}
                          >
                            {t('releaseMonitor.status-error')}
                          </span>
                        )}
                      </span>
                      <span className="app-side-count app-side-source-count" aria-hidden="true">
                        {count}
                      </span>
                    </Button>
                    <div className="app-side-source-actions">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={() => setRuleModalRepo(repoName)}
                        className={`linear-icon-button app-side-source-action${hasCustomRule ? ' app-side-source-action-active' : ''}`}
                        title={t('releaseMonitor.configure-repo-rule')}
                        aria-label={t('releaseMonitor.configure-repo-rule')}
                      >
                        <Funnel className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={(event) => {
                          unsubscribeTriggerRef.current = event.currentTarget;
                          if (isMobile) setMobileFiltersOpen(false);
                          setUnsubscribeTarget(entry);
                        }}
                        className="linear-icon-button app-side-source-action app-side-source-action-danger"
                        title={t('releaseTimeline.unsubscribe-source', { repo: repoName })}
                        aria-label={t('releaseTimeline.unsubscribe-source', { repo: repoName })}
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}
      </section>
    </ContextSidebarBody>
  );

  const releaseSidebarFoot = (
    <div className="context-sidebar-foot">
      <div className="app-side-foot-status">
        <span className="app-status-dot" aria-hidden="true" />
        <span>{t('releaseTimeline.release')}</span>
      </div>
      <div className="app-side-foot-meta">
        <span>{t('releaseTimeline.release-count', { count: subscribedReleases.length })}</span>
        {lastRefreshTime && <CircleCheck className="h-3.5 w-3.5" aria-hidden="true" />}
      </div>
    </div>
  );

  const releaseContextSidebar = isMobile ? (
    <Sheet open={mobileFiltersOpen} onOpenChange={setMobileFiltersOpen}>
      <SheetContent
        side="left"
        closeLabel={tApp('syncModeChoiceModal.close')}
        aria-describedby={undefined}
        className="flex w-[min(86vw,320px)] max-w-xs flex-col gap-0 bg-navigator p-0"
        closeClassName="top-2 right-2 size-9"
      >
        <SheetHeader className="min-h-[48px] justify-center border-b border-subtle px-4 py-2.5 pr-12">
          <p className="app-side-eyebrow">{t('releaseTimeline.inbox-label')}</p>
          <SheetTitle className="app-side-title text-label-lg! font-semibold!">
            {t('releaseTimeline.filters')}
          </SheetTitle>
        </SheetHeader>
        {releaseSidebarBody}
        {releaseSidebarFoot}
      </SheetContent>
    </Sheet>
  ) : (
    <aside
      id={isViewActive ? 'workspace-sidebar' : undefined}
      tabIndex={-1}
      data-context-sidebar="releases"
      aria-label={t('releaseTimeline.release')}
      className="context-sidebar w-full shrink-0 focus:outline-none lg:w-(--app-sidebar-width) lg:self-start"
    >
      <div className="context-sidebar-head">
        <div>
          <p className="app-side-eyebrow">{t('releaseTimeline.inbox-label')}</p>
          <h2 className="app-side-title">{t('releaseTimeline.filters')}</h2>
        </div>
      </div>
      {releaseSidebarBody}
      {releaseSidebarFoot}
    </aside>
  );

  const releaseSourceModals = (
    <>
      <ReleaseSourceSettingsModal
        isOpen={isReleaseSourceSettingsOpen}
        onClose={() => setIsReleaseSourceSettingsOpen(false)}
      />
      <ReleaseMonitorDrawer
        isOpen={isMonitorDrawerOpen}
        onClose={() => setIsMonitorDrawerOpen(false)}
        config={monitorConfig}
        failedDeliveries={failedDeliveries}
        onSaveConfig={saveMonitorConfig}
        onTestWebhook={testWebhookChannel}
        onResendFailedWebhook={resendFailedWebhook}
        onDismissFailedWebhook={dismissFailedWebhook}
        onRunNow={runMonitorNow}
        onGenerateDigestNow={async (periodicDigest) => {
          const generated = await periodicDigestState.generateDigest({
            configOverride: periodicDigest,
            deliverNotifications: false,
          });
          if (generated) {
            setIsMonitorDrawerOpen(false);
            setIsPeriodicDigestDrawerOpen(true);
          }
        }}
        isGeneratingDigest={periodicDigestState.isGenerating}
        isRefreshing={releaseIsRefreshing}
      />
      <ReleasePeriodicDigestDrawer
        isOpen={isPeriodicDigestDrawerOpen}
        onClose={() => setIsPeriodicDigestDrawerOpen(false)}
        digest={periodicDigestState.latestDigest}
        isGenerating={periodicDigestState.isGenerating}
        isSendingWebhook={periodicDigestState.isSendingWebhook}
        hasEnabledWebhooks={monitorConfig.webhooks.some((ch) => ch.enabled && ch.url.trim())}
        onRegenerate={async () => {
          await periodicDigestState.generateDigest({ deliverNotifications: false });
        }}
        onSendWebhook={async (digest) => {
          await periodicDigestState.dispatchDigestToWebhooks(digest);
        }}
        onJumpToRelease={handleJumpToRelease}
      />
      <RepoReleaseRuleModal
        isOpen={ruleModalRepo !== null}
        repoFullName={ruleModalRepo}
        currentRule={
          ruleModalRepo ? effectiveRepoRules[normalizeRepoKey(ruleModalRepo)] : undefined
        }
        globalIncludePreRelease={includePreRelease}
        sampleReleases={ruleModalSampleReleases}
        suggestedApps={
          ruleModalRepo
            ? localAppMatchResult.candidatesByRepo[normalizeRepoKey(ruleModalRepo)]
            : undefined
        }
        onClose={() => setRuleModalRepo(null)}
        onSave={handleSaveRepoRule}
      />
      <ReleaseSourceUnsubscribeModal
        isOpen={unsubscribeTarget !== null}
        entry={unsubscribeTarget}
        onClose={() => setUnsubscribeTarget(null)}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const trigger = unsubscribeTriggerRef.current;
          unsubscribeTriggerRef.current = null;
          if (trigger?.isConnected) {
            trigger.focus();
            return;
          }
          const fallbackSourceButton = document.querySelector<HTMLElement>(
            '#release-source-list .app-side-item',
          );
          if (fallbackSourceButton?.isConnected) {
            fallbackSourceButton.focus();
            return;
          }
          if (sourceSettingsButtonRef.current?.isConnected) {
            sourceSettingsButtonRef.current.focus();
          }
        }}
        onConfirm={handleUnsubscribeReleaseSource}
      />
    </>
  );

  const renderPartialFailureEmptyState = (extraClassName = '') => (
    <div
      className={`ui-empty-state app-empty-state border-0 ${extraClassName}`.trim()}
      data-testid="release-partial-failure-empty-state"
    >
      <TriangleAlert className="size-10 stroke-[1.5] text-destructive" aria-hidden="true" />
      <div className="app-empty-copy">
        <h2 className="app-empty-title">
          {t('releaseMonitor.partial-check-failed-title', {
            count: errorSourceCount,
          })}
        </h2>
        <p className="app-empty-description">
          {t('releaseMonitor.partial-check-failed-empty-desc')}
        </p>
      </div>
      <div
        className="mt-3 w-full max-w-xl space-y-1.5 rounded-lg border border-destructive/30 bg-destructive-tint/40 p-3 text-left"
        data-testid="partial-failure-empty-list"
      >
        {failedSourceItems.map((item) => (
          <div key={item.repoKey} className="flex items-center gap-2 text-caption text-destructive">
            <span className="shrink-0 font-mono font-medium">{item.repoFullName}</span>
            <span className="opacity-70" aria-hidden="true">
              —
            </span>
            <span className="truncate">{item.errorMessage}</span>
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
        <Button
          type="button"
          variant="primary"
          disabled={releaseIsRefreshing}
          onClick={() => void retryFailedRepos()}
          className="gap-1.5"
          data-testid="empty-retry-failed-sources-btn"
        >
          <RefreshCw
            className={`size-3.5 ${releaseIsRefreshing ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>{t('releaseMonitor.retry-failed')}</span>
        </Button>
        {releaseShowMode === 'updatable' &&
          isDesktopLocalUpdater &&
          activeReleaseRepoCount > 0 &&
          !hasMarkReadScopeFilter &&
          updatableCount === 0 && (
            <Button
              type="button"
              variant="outline"
              disabled={localUpdater.scanningApps}
              onClick={() => void handleManualRescanLocalApps()}
              className="gap-1.5"
              data-testid="empty-rescan-local-apps-btn"
            >
              <RefreshCw
                className={`size-3.5 ${localUpdater.scanningApps ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>{t('localUpdater.rescan-local-apps')}</span>
            </Button>
          )}
      </div>
    </div>
  );

  const renderRefreshProgress = () => {
    const total = refreshProgress?.total ?? activeReleaseRepoCount;
    const completed = Math.min(refreshProgress?.completed ?? 0, total);
    const percent = total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0;
    const foundCount = refreshProgress?.foundCount ?? 0;
    const stage = refreshProgress?.stage ?? 'preflight';
    const stageLabel =
      stage === 'preflight'
        ? t('releaseTimeline.refresh-stage-preflight')
        : stage === 'finalizing'
          ? t('releaseTimeline.refresh-stage-finalizing')
          : t('releaseTimeline.refresh-stage-hydrating');
    const barWidth = total > 0 ? Math.max(percent, completed > 0 ? 4 : 8) : 20;
    const detailText = refreshProgress?.currentRepo
      ? `${stageLabel} · ${refreshProgress.currentRepo}`
      : stageLabel;

    return (
      <div
        role="status"
        aria-live="polite"
        data-testid="release-refresh-progress-bar"
        className="mb-3 flex flex-col gap-1.5 rounded-md border border-subtle bg-paper px-3 py-2"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <RefreshCw
              className="size-3.5 shrink-0 animate-spin text-accent-text"
              aria-hidden="true"
            />
            <div
              role="progressbar"
              aria-label={stageLabel}
              aria-valuenow={percent}
              aria-valuemin={0}
              aria-valuemax={100}
              className="h-1.5 flex-1 overflow-hidden rounded-full bg-fill-hover"
            >
              <div
                className="h-full rounded-full bg-accent-solid transition-[width] duration-300"
                style={{ width: `${barWidth}%` }}
              />
            </div>
            {total > 0 && (
              <span className="shrink-0 text-label-sm text-secondary tabular-nums">
                {completed}/{total} · {percent}%
              </span>
            )}
            {foundCount > 0 && (
              <span className="shrink-0 rounded-sm bg-accent-tint px-1.5 py-0.5 text-caption font-medium text-accent-text tabular-nums">
                {t('releaseTimeline.refresh-found-updates', { count: foundCount })}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleCancelRefresh}
              className="h-control-sm gap-1 rounded-sm px-2 text-label-sm font-medium text-secondary hover:text-foreground"
              data-testid="release-refresh-progress-cancel"
            >
              <X className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{t('common:githubStatus.cancel')}</span>
            </Button>
          </div>
        </div>
        <span className="truncate text-label-sm text-tertiary">{detailText}</span>
      </div>
    );
  };

  if (subscribedReleases.length === 0) {
    const subscribedRepoCount = activeReleaseRepoCount;

    return (
      <>
        <div className="route-workspace">
          {releaseContextSidebar}
          <div
            id={isViewActive ? 'main-content' : undefined}
            tabIndex={-1}
            className={`workspace-content app-workspace-content focus:outline-none ${isMobile ? 'gap-0! p-0!' : ''}`}
          >
            {isMobile ? (
              mobileReleaseStickyHeader
            ) : (
              <>
                <WorkspacePageHeader
                  eyebrow={t('releaseTimeline.inbox-label')}
                  section={t('app:header.menu-releases')}
                  title={t('releaseTimeline.release-timeline')}
                  description={t(
                    'releaseTimeline.latest-releases-from-your-activereleaserepocount',
                    {
                      activeReleaseRepoCount: subscribedRepoCount,
                    },
                  )}
                  actions={releaseHeaderActions}
                />
                {releaseToolbar}
              </>
            )}
            <div className={isMobile ? 'px-3 pt-2.5 pb-4' : undefined}>
              {releaseIsRefreshing ? (
                renderRefreshProgress()
              ) : subscribedRepoCount > 0 && errorSourceCount > 0 ? (
                renderPartialFailureEmptyState('bg-paper shadow-elev-0')
              ) : (
                <div className="ui-empty-state app-empty-state border-0 bg-paper shadow-elev-0">
                  <Package className="size-10 stroke-[1.5] text-tertiary" aria-hidden="true" />
                  <div className="app-empty-copy">
                    <h2 className="app-empty-title">
                      {subscribedRepoCount === 0
                        ? t('releaseTimeline.no-release-subscriptions')
                        : t('releaseTimeline.no-recent-releases')}
                    </h2>
                    <p className="app-empty-description">
                      {subscribedRepoCount === 0
                        ? t('releaseTimeline.subscribe-to-repository-releases-from-the-reposi')
                        : t('releaseTimeline.you-re-subscribed-to-subscribedrepocount-reposit', {
                            subscribedRepoCount: subscribedRepoCount,
                          })}
                    </p>
                  </div>

                  {subscribedRepoCount === 0 ? (
                    <>
                      <div className="mt-2 flex flex-wrap items-center justify-center gap-2.5">
                        <Button
                          type="button"
                          variant="primary"
                          size="lg"
                          onClick={() => setCurrentView('repositories')}
                          className="gap-1.5"
                        >
                          <FolderGit2 className="size-3.5" aria-hidden="true" />
                          {t('releaseTimeline.go-to-repositories')}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="lg"
                          onClick={() => setIsReleaseSourceSettingsOpen(true)}
                          className="gap-1.5"
                        >
                          <SlidersHorizontal className="size-3.5" aria-hidden="true" />
                          {t('releaseTimeline.configure-release-sources')}
                        </Button>
                      </div>
                      <p className="app-empty-note">
                        {t('releaseTimeline.you-can-also-use-watch-repository-sync-or-a-cust')}
                      </p>
                    </>
                  ) : (
                    <div
                      className="mt-2 flex flex-wrap items-center justify-center gap-2.5"
                      data-testid="subscribed-empty-recovery-actions"
                    >
                      <Button
                        type="button"
                        variant="primary"
                        size="lg"
                        onClick={() => void handleRefresh()}
                        disabled={releaseIsRefreshing}
                        className="gap-1.5"
                      >
                        <RefreshCw
                          className={`size-3.5 ${releaseIsRefreshing ? 'animate-spin' : ''}`}
                          aria-hidden="true"
                        />
                        {t('releaseTimeline.refresh-releases')}
                      </Button>
                      {!includePreRelease && (
                        <Button
                          type="button"
                          variant="outline"
                          size="lg"
                          onClick={() => setIncludePreRelease(true)}
                          className="gap-1.5"
                        >
                          {t('releaseTimeline.include-pre-release')}
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="outline"
                        size="lg"
                        onClick={() => setIsReleaseSourceSettingsOpen(true)}
                        className="gap-1.5"
                      >
                        <SlidersHorizontal className="size-3.5" aria-hidden="true" />
                        {t('releaseTimeline.configure-release-sources')}
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
        {releaseSourceModals}
      </>
    );
  }

  const renderReleaseCard = (
    {
      release,
      displayLinks,
      allLinks,
      assetBadges,
      riskSignals,
    }: (typeof filteredReleases)[number],
    headingLevel: 'h2' | 'h3' = 'h2',
  ) => {
    const isUnread = isReleaseUnread(release.id);
    const isAssetsExpanded = expandedAssets.has(release.id);
    const isReleaseNotesExpanded = expandedReleaseNotes.has(release.id);
    const isFullContent = fullContentReleases.has(release.id);
    const truncatedBody = releasesTruncatedBody.get(release.id) || release.body || '';
    const repoKey = normalizeRepoKey(release.repository.full_name);
    const repoRule = effectiveRepoRules[repoKey];
    const versionRelation = classifyReleaseVersionRelation(
      release.tag_name,
      repoRule?.installed_version,
    );
    const isUpdatable = Boolean(repoRule?.installed_version) && versionRelation === 'upgrade';
    const repoBackups = localUpdater.backupsByRepo[repoKey] ?? [];
    const hasRollbackBackup = repoBackups.length > 0;
    const latestRollbackVersion = repoBackups[0]?.previousVersion?.trim() || undefined;

    return (
      <ReleaseCard
        key={release.id}
        release={release}
        downloadLinks={displayLinks}
        allDownloadLinks={allLinks}
        assetBadges={assetBadges}
        riskSignals={riskSignals}
        currentPlatform={device.platform ?? undefined}
        headingLevel={headingLevel}
        isUnread={isUnread}
        isAssetsExpanded={isAssetsExpanded}
        isReleaseNotesExpanded={isReleaseNotesExpanded}
        isFullContent={isFullContent}
        truncatedBody={truncatedBody}
        onToggleAssets={toggleAssets}
        onToggleReleaseNotes={toggleReleaseNotes}
        onToggleFullContent={toggleFullContent}
        onUnsubscribe={handleUnsubscribeRelease}
        onMarkAsRead={markReleaseAsRead}
        onMarkAssetAsRead={markAssetAsRead}
        language={language}
        formatFileSize={formatFileSize}
        repoRule={repoRule}
        isUpdatable={isUpdatable}
        versionRelation={versionRelation}
        isDesktopApp={localUpdater.isDesktop}
        hasRollbackBackup={hasRollbackBackup}
        latestRollbackVersion={latestRollbackVersion}
        applyingTaskId={localUpdater.applyingTaskId}
        runningHookTaskId={localUpdater.runningHookTaskId}
        isRollingBack={localUpdater.rollingBackRepo === release.repository.full_name}
        updateLogsByTaskId={localUpdater.logsByTaskId}
        onMarkInstalled={handleMarkInstalled}
        onRefreshInstalledVersion={handleRefreshInstalledVersion}
        onInstallAsset={handleInstallAsset}
        onRunHookForAsset={handleRunHookForAsset}
        onRollbackUpdate={handleRollbackUpdate}
      />
    );
  };

  return (
    <>
      <div className="route-workspace">
        {releaseContextSidebar}
        <div
          id={isViewActive ? 'main-content' : undefined}
          tabIndex={-1}
          className={`workspace-content app-workspace-content focus:outline-none ${isMobile ? 'gap-0! p-0!' : ''}`}
        >
          {isMobile && mobileReleaseStickyHeader}
          <div className={isMobile ? 'w-full px-3 pt-2.5 pb-4' : 'w-full'}>
            {/* Header */}
            {!isMobile && (
              <div className="mb-4">
                <WorkspacePageHeader
                  eyebrow={t('releaseTimeline.inbox-label')}
                  section={t('app:header.menu-releases')}
                  title={t('releaseTimeline.release-timeline')}
                  description={t(
                    'releaseTimeline.latest-releases-from-your-activereleaserepocount',
                    { activeReleaseRepoCount: activeReleaseRepoCount },
                  )}
                  actions={releaseHeaderActions}
                />

                {releaseToolbar}

                {/* Results Info and Controls */}
                <div className="flex flex-col gap-2 mb-3 lg:flex-row lg:items-center lg:justify-between">
                  <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                    {visibleResultCount > 0 && (
                      <span className="text-label-sm text-tertiary tabular-nums">
                        {viewMode === 'timeline'
                          ? releaseShowMode === 'unread'
                            ? t('releaseTimeline.showing-v1-v2-of-v3-unread-total-v4', {
                                v1: startIndex + 1,
                                v2: Math.min(startIndex + itemsPerPage, filteredReleases.length),
                                v3: filteredReleases.length,
                                v4: preUnreadFilteredReleases.length,
                              })
                            : t('releaseTimeline.showing-v1-v2-of-v3-releases', {
                                v1: startIndex + 1,
                                v2: Math.min(startIndex + itemsPerPage, filteredReleases.length),
                                v3: filteredReleases.length,
                              })
                          : releaseShowMode === 'unread'
                            ? t('releaseTimeline.showing-v1-v2-of-v3-unread-repos-total-v4', {
                                v1: startIndex + 1,
                                v2: Math.min(startIndex + itemsPerPage, repositoryGroups.length),
                                v3: repositoryGroups.length,
                                v4: preUnreadFilteredReleases.length,
                              })
                            : t('releaseTimeline.showing-v1-v2-of-v3-repositories', {
                                v1: startIndex + 1,
                                v2: Math.min(startIndex + itemsPerPage, repositoryGroups.length),
                                v3: repositoryGroups.length,
                              })}
                      </span>
                    )}
                    {releaseShowMode === 'all' && unreadCount > 0 && (
                      <span className="text-label-sm text-accent-text tabular-nums">
                        ({unreadCount} {t('releaseTimeline.unread')})
                      </span>
                    )}
                    {hasActiveTimelineFilter && (
                      <>
                        <span
                          className="text-label-sm text-accent-text"
                          data-testid="release-results-filtered-badge"
                        >
                          ({t('releaseTimeline.filtered')})
                        </span>
                        <button
                          type="button"
                          onClick={handleResetAllFilters}
                          className="inline-flex cursor-pointer items-center gap-1 rounded-xs px-1.5 py-0.5 text-label-sm font-medium text-accent-text transition-colors hover:bg-fill-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          data-testid="release-results-reset-filters-btn"
                        >
                          <RotateCcw className="size-3 shrink-0" aria-hidden="true" />
                          <span>{t('releaseTimeline.reset-filters')}</span>
                        </button>
                      </>
                    )}
                    {releaseLatestMode === 'latest' && (
                      <span className="text-label-sm text-accent-text">
                        ({t('releaseTimeline.latest-only')})
                      </span>
                    )}
                  </div>

                  <div className="flex w-full flex-wrap items-center justify-start gap-2 lg:w-auto lg:justify-end">
                    {/* Items per page selector */}
                    <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
                      <span className="whitespace-nowrap text-label-sm text-tertiary">
                        {t('releaseTimeline.per-page')}
                      </span>
                      <Select
                        value={String(itemsPerPage)}
                        onValueChange={(value) => {
                          setItemsPerPage(Number(value));
                          setCurrentPage(1);
                        }}
                      >
                        <SelectTrigger
                          aria-label={t('releaseTimeline.items-per-page')}
                          className="h-control w-20 shrink-0 px-2.5 text-label tabular-nums"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="20">20</SelectItem>
                          <SelectItem value="50">50</SelectItem>
                          <SelectItem value="100">100</SelectItem>
                          <SelectItem value="200">200</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    {/* Mark All Read button (filter-aware split button on desktop) */}
                    {hasMarkReadScopeFilter ? (
                      <div className="inline-flex shrink-0 items-center">
                        <Button
                          variant="outline"
                          onClick={() =>
                            void handleMarkAllRead({
                              scope: 'filtered',
                              releaseIds: filteredUnreadReleaseIds,
                            })
                          }
                          disabled={isMarkingAllRead || filteredUnreadCount === 0}
                          className="shrink-0 gap-1.5 rounded-r-none border-r-0 tabular-nums"
                          title={t('releaseTimeline.mark-filtered-read', {
                            count: filteredUnreadCount,
                          })}
                        >
                          {isMarkingAllRead ? (
                            <RefreshCw className="size-3.5 animate-spin" />
                          ) : (
                            <CircleCheckBig className="size-3.5" />
                          )}
                          <span>
                            {t('releaseTimeline.mark-filtered-read', {
                              count: filteredUnreadCount,
                            })}
                          </span>
                        </Button>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="outline"
                              disabled={
                                isMarkingAllRead || (filteredUnreadCount === 0 && unreadCount === 0)
                              }
                              className="shrink-0 rounded-l-none px-2"
                              aria-label={t('releaseTimeline.mark-read-scope-menu')}
                              title={t('releaseTimeline.mark-read-scope-menu')}
                            >
                              <ChevronDown className="size-3.5" aria-hidden="true" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-80">
                            <DropdownMenuItem
                              disabled={isMarkingAllRead || filteredUnreadCount === 0}
                              onSelect={() => {
                                void handleMarkAllRead({
                                  scope: 'filtered',
                                  releaseIds: filteredUnreadReleaseIds,
                                });
                              }}
                              className="flex items-start justify-between gap-2 py-2"
                            >
                              <div className="min-w-0">
                                <div className="text-label font-medium text-foreground tabular-nums">
                                  {t('releaseTimeline.mark-filtered-read', {
                                    count: filteredUnreadCount,
                                  })}
                                </div>
                                <div className="text-label-sm text-tertiary">
                                  {t('releaseTimeline.mark-filtered-read-hint')}
                                </div>
                              </div>
                              <Check
                                className="mt-0.5 size-4 shrink-0 text-accent-text"
                                aria-hidden="true"
                              />
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              disabled={isMarkingAllRead || unreadCount === 0}
                              onSelect={() => {
                                void handleMarkAllRead({ scope: 'all' });
                              }}
                              className="flex items-start justify-between gap-2 py-2"
                            >
                              <div className="min-w-0">
                                <div className="text-label font-medium text-foreground tabular-nums">
                                  {t('releaseTimeline.mark-all-read-menu-item', {
                                    count: unreadCount,
                                  })}
                                </div>
                                <div className="text-label-sm text-tertiary">
                                  {t('releaseTimeline.mark-all-read-hint')}
                                </div>
                              </div>
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    ) : (
                      <Button
                        variant="outline"
                        onClick={() => void handleMarkAllRead({ scope: 'all' })}
                        disabled={isMarkingAllRead || unreadCount === 0}
                        className="shrink-0 gap-1.5 tabular-nums"
                        title={t('releaseTimeline.mark-all-as-read')}
                      >
                        {isMarkingAllRead ? (
                          <RefreshCw className="size-3.5 animate-spin" />
                        ) : (
                          <CircleCheckBig className="size-3.5" />
                        )}
                        <span>
                          {t('releaseTimeline.mark-all-read-count', { count: unreadCount })}
                        </span>
                      </Button>
                    )}
                    <Select
                      value={viewMode}
                      onValueChange={(value) => {
                        if (value === 'timeline' || value === 'repository') {
                          setReleaseViewMode(value);
                          setCurrentPage(1);
                        }
                      }}
                    >
                      <SelectTrigger
                        aria-label={t('releaseTimeline.view-mode')}
                        className="app-release-view-select h-control"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="timeline">
                          {t('releaseTimeline.timeline-view')}
                        </SelectItem>
                        <SelectItem value="repository">
                          {t('releaseTimeline.repository-view')}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              </div>
            )}

            {/* Releases List */}
            {releaseIsRefreshing && renderRefreshProgress()}
            {visibleResultCount > 0 && errorSourceCount > 0 && (
              <section
                className="mb-3 rounded-lg border border-destructive/30 bg-destructive-tint/40 px-4 py-3"
                data-testid="release-failed-sources-banner"
              >
                <div className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <TriangleAlert
                      className="size-4 shrink-0 text-destructive"
                      aria-hidden="true"
                    />
                    <h2 className="truncate text-label-lg font-semibold text-destructive">
                      {t('releaseMonitor.partial-check-failed-title', {
                        count: errorSourceCount,
                      })}
                    </h2>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      disabled={releaseIsRefreshing}
                      onClick={() => void retryFailedRepos()}
                      data-testid="failed-sources-retry-btn"
                    >
                      {t('releaseMonitor.retry-failed')}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setFailedSourcesBannerExpanded((prev) => !prev)}
                      aria-expanded={failedSourcesBannerExpanded}
                      className="text-destructive hover:bg-destructive-tint/60 hover:text-destructive"
                      data-testid="failed-sources-toggle-btn"
                    >
                      {failedSourcesBannerExpanded
                        ? t('releaseMonitor.hide-error-details')
                        : t('releaseMonitor.show-error-details')}
                    </Button>
                  </div>
                </div>
                {failedSourcesBannerExpanded && (
                  <div
                    className="mt-2.5 space-y-1.5 border-t border-destructive/20 pt-2.5"
                    data-testid="failed-sources-banner-details"
                  >
                    {failedSourceItems.map((item) => (
                      <div
                        key={item.repoKey}
                        className="flex items-center gap-2 text-caption text-destructive"
                      >
                        <span className="shrink-0 font-mono font-medium">{item.repoFullName}</span>
                        <span className="opacity-70" aria-hidden="true">
                          —
                        </span>
                        <span className="truncate">{item.errorMessage}</span>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}
            {isDesktopLocalUpdater &&
              releaseShowMode === 'updatable' &&
              Boolean(localUpdater.scanError) && (
                <section
                  className="mb-3 flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive-tint/40 px-4 py-2.5"
                  data-testid="local-app-scan-error-banner"
                >
                  <div className="flex min-w-0 items-center gap-2 text-caption text-destructive">
                    <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
                    <div className="min-w-0">
                      <span className="font-semibold">
                        {t('localUpdater.scan-error-banner-title')}
                      </span>
                      <span className="mx-1.5 opacity-70" aria-hidden="true">
                        —
                      </span>
                      <span className="break-words">{localUpdater.scanError}</span>
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={localUpdater.scanningApps}
                    onClick={() => void handleManualRescanLocalApps()}
                    className="shrink-0 gap-1.5"
                    data-testid="scan-error-retry-btn"
                  >
                    <RefreshCw
                      className={`size-3.5 ${localUpdater.scanningApps ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span>{t('localUpdater.rescan-local-apps')}</span>
                  </Button>
                </section>
              )}
            {isDesktopLocalUpdater &&
              releaseShowMode === 'updatable' &&
              !hasMarkReadScopeFilter &&
              localAppMatchResult.reviewCandidates.length > 0 &&
              (() => {
                const reviewCandidates = localAppMatchResult.reviewCandidates;
                const isCandidatesExpanded = candidatesExpandedOverride ?? updatableCount === 0;
                const visibleCandidates = showAllCandidates
                  ? reviewCandidates
                  : reviewCandidates.slice(0, 5);
                return (
                  <section
                    className="mb-3 rounded-lg border border-subtle bg-paper px-4 py-3"
                    data-testid="updatable-review-candidates-strip"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2">
                        <h2 className="truncate text-label-lg font-semibold text-foreground">
                          {t('localUpdater.confirm-candidates-title')}
                        </h2>
                        <span className="shrink-0 rounded-full bg-accent-tint px-2 py-0.5 text-caption font-medium text-accent-text tabular-nums">
                          {t('localUpdater.candidates-count-badge', {
                            count: reviewCandidates.length,
                          })}
                        </span>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          setCandidatesExpandedOverride((prev) =>
                            prev === null ? !isCandidatesExpanded : !prev,
                          )
                        }
                        aria-expanded={isCandidatesExpanded}
                        className="shrink-0 gap-1 text-secondary hover:text-foreground"
                        data-testid="review-candidates-toggle-btn"
                      >
                        <span>
                          {isCandidatesExpanded
                            ? t('localUpdater.collapse-candidates-strip')
                            : t('localUpdater.expand-candidates-strip')}
                        </span>
                        {isCandidatesExpanded ? (
                          <ChevronUp className="size-3.5" aria-hidden="true" />
                        ) : (
                          <ChevronDown className="size-3.5" aria-hidden="true" />
                        )}
                      </Button>
                    </div>
                    {isCandidatesExpanded && (
                      <div className="mt-2.5 space-y-2 border-t border-subtle pt-2.5">
                        <p className="text-caption text-secondary">
                          {t('localUpdater.confirm-candidates-hint')}
                        </p>
                        <div
                          className="space-y-1.5 text-left"
                          data-testid="updatable-empty-candidates"
                        >
                          {visibleCandidates.map((candidate) => (
                            <div
                              key={`${candidate.repoKey}:${getStableLocalAppKey(candidate.app)}`}
                              className="flex items-center justify-between gap-2 rounded-md border border-subtle bg-raised px-3 py-2 text-caption"
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate font-mono font-medium text-foreground">
                                    {candidate.repoFullName}
                                  </span>
                                  <span className="shrink-0 rounded-xs bg-fill-hover px-1 py-px text-[10px] text-secondary">
                                    {candidate.confidence === 'conflict'
                                      ? t('localUpdater.conflict-badge')
                                      : t('localUpdater.low-confidence-badge')}
                                  </span>
                                </div>
                                <div className="truncate text-tertiary">
                                  {candidate.app.display_name}
                                  {candidate.app.version ? ` (${candidate.app.version})` : ''}
                                </div>
                              </div>
                              <div className="flex shrink-0 items-center gap-1.5">
                                <Button
                                  type="button"
                                  variant="primary"
                                  size="sm"
                                  className="h-7 px-2 text-caption"
                                  onClick={() => handleConfirmCandidateMatch(candidate)}
                                  aria-label={`${t('localUpdater.confirm-bind')}: ${
                                    candidate.repoFullName
                                  } (${candidate.app.display_name})`}
                                  data-testid={`confirm-candidate-bind-${candidate.repoKey}`}
                                >
                                  {t('localUpdater.confirm-bind')}
                                </Button>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className="h-7 px-2 text-caption"
                                  onClick={() => setRuleModalRepo(candidate.repoFullName)}
                                  aria-label={`${t('localUpdater.bind-local-app-action')}: ${
                                    candidate.repoFullName
                                  }`}
                                >
                                  {t('localUpdater.bind-local-app-action')}
                                </Button>
                              </div>
                            </div>
                          ))}
                        </div>
                        {reviewCandidates.length > 5 && (
                          <div className="pt-1">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() => setShowAllCandidates((prev) => !prev)}
                              className="h-7 px-2 text-caption text-accent-text hover:text-accent-text"
                              data-testid="review-candidates-show-all-btn"
                            >
                              {showAllCandidates
                                ? t('localUpdater.collapse-candidates')
                                : t('localUpdater.show-all-candidates', {
                                    count: reviewCandidates.length,
                                  })}
                            </Button>
                          </div>
                        )}
                      </div>
                    )}
                  </section>
                );
              })()}
            <div className="app-flat-list app-release-list">
              {visibleResultCount === 0 && releaseIsRefreshing ? null : visibleResultCount === 0 ? (
                errorSourceCount > 0 &&
                ((releaseShowMode === 'unread' && unreadCount === 0) ||
                  (releaseShowMode === 'updatable' &&
                    !hasMarkReadScopeFilter &&
                    updatableCount === 0) ||
                  (releaseShowMode === 'all' &&
                    !hasMarkReadScopeFilter &&
                    !deviceEmptyState &&
                    !hasRiskFilter &&
                    effectiveFilterIds.length === 0 &&
                    !searchQuery.trim())) ? (
                  renderPartialFailureEmptyState()
                ) : (
                  <div className="ui-empty-state app-empty-state border-0">
                    <Package className="size-10 stroke-[1.5] text-tertiary" aria-hidden="true" />
                    <div className="app-empty-copy">
                      <h2 className="app-empty-title">
                        {releaseShowMode === 'unread' && unreadCount === 0
                          ? t('releaseTimeline.no-unread-releases')
                          : releaseShowMode === 'updatable' &&
                              !hasMarkReadScopeFilter &&
                              updatableCount === 0
                            ? localAppMatchResult.reviewCandidates.length > 0
                              ? t('localUpdater.confirm-candidates-title')
                              : isDesktopLocalUpdater
                                ? t('localUpdater.no-updatable-releases')
                                : t('releaseTimeline.no-matching-results')
                            : t('releaseTimeline.no-matching-results')}
                      </h2>
                      <p className="app-empty-description">
                        {releaseShowMode === 'unread' && unreadCount === 0
                          ? t('releaseTimeline.all-releases-have-been-marked-as-read')
                          : releaseShowMode === 'updatable' &&
                              !hasMarkReadScopeFilter &&
                              updatableCount === 0
                            ? localAppMatchResult.reviewCandidates.length > 0
                              ? t('localUpdater.confirm-candidates-hint')
                              : isDesktopLocalUpdater
                                ? t('localUpdater.no-updatable-releases-hint')
                                : t('localUpdater.no-updatable-releases-web-hint')
                            : deviceEmptyState
                              ? t('releaseTimeline.no-assets-for-device', {
                                  device: currentSystemFilter.label,
                                })
                              : hasRiskFilter
                                ? t('releaseTimeline.no-releases-match-risk-filters')
                                : effectiveFilterIds.length > 0
                                  ? t(
                                      'releaseTimeline.no-assets-match-the-current-filters-try-differen',
                                    )
                                  : t('releaseTimeline.no-matching-releases-found')}
                      </p>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                      {releaseShowMode === 'updatable' &&
                        isDesktopLocalUpdater &&
                        activeReleaseRepoCount > 0 &&
                        !hasMarkReadScopeFilter &&
                        updatableCount === 0 && (
                          <Button
                            type="button"
                            variant="outline"
                            disabled={localUpdater.scanningApps}
                            onClick={() => void handleManualRescanLocalApps()}
                            className="gap-1.5"
                            data-testid="empty-rescan-local-apps-btn"
                          >
                            <RefreshCw
                              className={`size-3.5 ${localUpdater.scanningApps ? 'animate-spin' : ''}`}
                              aria-hidden="true"
                            />
                            <span>{t('localUpdater.rescan-local-apps')}</span>
                          </Button>
                        )}
                      {hasRiskFilter ? (
                        <>
                          {hasNonRiskFilter || deviceEmptyState ? (
                            <>
                              <Button
                                type="button"
                                variant="primary"
                                onClick={handleResetAllFilters}
                                data-testid="empty-clear-all-filters-btn"
                              >
                                {t('releaseTimeline.clear-all-filters')}
                              </Button>
                              <Button
                                type="button"
                                variant="outline"
                                onClick={handleClearRiskFilters}
                                data-testid="empty-clear-risk-filters-btn"
                              >
                                {t('releaseTimeline.clear-risk-filters-only')}
                              </Button>
                            </>
                          ) : (
                            <Button
                              type="button"
                              variant="primary"
                              onClick={handleClearRiskFilters}
                              data-testid="empty-clear-risk-filters-btn"
                            >
                              {t('releaseTimeline.clear-risk-filters')}
                            </Button>
                          )}
                        </>
                      ) : (
                        <>
                          {deviceEmptyState && (
                            <Button
                              type="button"
                              variant={
                                releaseShowMode === 'unread' && unreadCount > 0
                                  ? 'primary'
                                  : 'secondary'
                              }
                              onClick={() => handleFilterToggle(BUILTIN_CURRENT_SYSTEM_FILTER_ID)}
                            >
                              {t('releaseTimeline.disable-current-system-filter')}
                            </Button>
                          )}
                          {effectiveFilterIds.length > 0 && !deviceEmptyState && (
                            <Button
                              type="button"
                              variant={
                                releaseShowMode === 'unread' && unreadCount > 0
                                  ? 'primary'
                                  : 'secondary'
                              }
                              onClick={
                                Boolean(searchQuery.trim()) || Boolean(releaseSourceRepoFilter)
                                  ? handleResetAllFilters
                                  : handleClearFilters
                              }
                            >
                              {t('releaseTimeline.clear-filters')}
                            </Button>
                          )}
                          {effectiveFilterIds.length === 0 &&
                            !deviceEmptyState &&
                            (Boolean(searchQuery.trim()) || Boolean(releaseSourceRepoFilter)) &&
                            (releaseShowMode !== 'unread' || unreadCount > 0) && (
                              <Button
                                type="button"
                                variant="secondary"
                                onClick={handleClearSearchOrRepoFilter}
                              >
                                {releaseSourceRepoFilter
                                  ? t('releaseTimeline.clear-filters')
                                  : t('releaseTimeline.clear-search')}
                              </Button>
                            )}
                        </>
                      )}
                      {(releaseShowMode === 'unread' || releaseShowMode === 'updatable') && (
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={() => handleShowModeChange('all')}
                        >
                          {t('releaseTimeline.show-all-2')}
                        </Button>
                      )}
                    </div>
                  </div>
                )
              ) : viewMode === 'timeline' ? (
                // 按日期排序视图
                paginatedReleases.map((item) => renderReleaseCard(item, 'h2'))
              ) : (
                // 仓库分类视图
                paginatedRepositoryGroups.map(
                  ({ repository, releases, latestRelease, latestUpdatedRelease }) => {
                    const isExpanded = expandedRepositories.has(repository.id);
                    const hasUnread = releases.some(({ release }) => isReleaseUnread(release.id));
                    const latestEffectiveTime = latestUpdatedRelease
                      ? effectiveReleaseTime(latestUpdatedRelease)
                      : null;
                    // 仓库分组头部的“资产已更新”与资产行共用同一事实来源（updated_asset_ids），
                    // 只要组内任一 Release 存在未清除的资产级标识就展示，避免“头部有标识、
                    // 展开后无任何资产行带标识”的不一致。
                    const latestAssetsUpdated = releases.some(({ release }) =>
                      shouldShowAssetsUpdatedIndicator(release),
                    );

                    return (
                      <ReleaseArtifactActionsScope key={repository.id}>
                        <div className="ui-card overflow-hidden">
                          {/* Repository Header */}
                          <h2 className="m-0">
                            <Button
                              variant="ghost"
                              onClick={() => toggleReleaseExpandedRepository(repository.id)}
                              aria-expanded={isExpanded}
                              aria-controls={`release-group-${repository.id}`}
                              className="h-auto! w-full flex items-center justify-between rounded-none px-3.5 py-2.5 font-normal hover:bg-fill-hover"
                            >
                              <span className="flex items-center gap-2.5 min-w-0">
                                <span className="app-unread-marker-slot" aria-hidden="true">
                                  {hasUnread && <span className="app-unread-marker" />}
                                </span>
                                <span className="flex items-center justify-center size-7 bg-fill-hover rounded-sm shrink-0 text-secondary">
                                  <LayoutGrid className="size-3.5" />
                                </span>
                                <span className="text-left min-w-0">
                                  <span className="block font-semibold text-label-lg text-foreground truncate">
                                    {repository.name}
                                  </span>
                                  <span className="block text-label-sm text-tertiary font-mono truncate">
                                    {repository.full_name}
                                  </span>
                                </span>
                              </span>
                              <span className="flex items-center gap-3 min-w-0 ml-2">
                                <span className="text-right min-w-0 tabular-nums">
                                  <span className="hidden sm:block text-label-sm text-tertiary">
                                    {releases.length} {t('releaseTimeline.releases')}
                                  </span>
                                  {latestRelease && (
                                    <>
                                      <span className="block text-label-sm text-secondary truncate">
                                        {t('releaseTimeline.latest')} {latestRelease.tag_name}
                                      </span>
                                      {latestEffectiveTime && (
                                        <span className="flex items-center justify-end gap-1.5 text-label-sm text-tertiary whitespace-nowrap">
                                          {formatDistanceToNow(new Date(latestEffectiveTime), {
                                            addSuffix: true,
                                            locale: getDateFnsLocale(language),
                                          })}
                                          {latestAssetsUpdated && (
                                            <span className="rounded-xs bg-accent-tint px-1.5 py-px text-caption font-medium text-accent-text">
                                              {t('releaseTimeline.assets-updated')}
                                            </span>
                                          )}
                                        </span>
                                      )}
                                    </>
                                  )}
                                </span>
                                <span
                                  className={`transform transition-transform duration-fast shrink-0 ${isExpanded ? 'rotate-180' : ''}`}
                                >
                                  <ChevronDown className="size-4 text-tertiary" />
                                </span>
                              </span>
                            </Button>
                          </h2>

                          {/* Repository Releases (Collapsible) */}
                          <div id={`release-group-${repository.id}`}>
                            {isExpanded && (
                              <div className="border-t border-subtle bg-sunken/60">
                                <div className="p-2 space-y-2">
                                  {releases.map((item) => renderReleaseCard(item, 'h3'))}
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      </ReleaseArtifactActionsScope>
                    );
                  },
                )
              )}
            </div>

            {/* Bottom Pagination */}
            <PaginationBar
              currentPage={clampedPage}
              totalPages={totalPages}
              onPageChange={setCurrentPage}
              labels={{
                first: t('releaseTimeline.first-page'),
                previous: t('releaseTimeline.previous-page'),
                next: t('releaseTimeline.next-page'),
                last: t('releaseTimeline.last-page'),
              }}
            />
          </div>
        </div>
      </div>
      {releaseSourceModals}
    </>
  );
};
