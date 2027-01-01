import { getIntlLocale } from '../i18n/format';
import { useT } from '../i18n/useT';
import { ErrorBoundary } from './ErrorBoundary';
import { Input } from './ui/input';
import React, { Suspense, useState, useEffect, useRef, useMemo } from 'react';
import {
  Search,
  X,
  SlidersHorizontal,
  CircleCheckBig,
  Bell,
  BellOff,
  Bot,
  Pause,
  PenLine,
  Lock,
  LockOpen,
  CircleAlert,
  TriangleAlert,
  ChevronDown,
  RefreshCw,
  Clock,
  ArrowDown,
  ArrowUp,
  History,
  Archive,
  Link2,
  Ellipsis,
  LayoutGrid,
  List,
  Sparkles,
  BookmarkPlus,
  Undo2,
  ClipboardCheck,
  Eye,
  EyeOff,
  ChevronUp,
  Save,
  ChartColumn,
  Network,
  FolderGit2,
} from 'lucide-react';
import type { MobileRepositoryAnalysisActions } from './RepositoryList';
import { ADOPTION_STATUSES, type AdoptionStatus } from '../types';
import { ADOPTION_STATUS_META } from './adoptionStatusMeta';
import { useIsMobile } from '../hooks/useIsMobile';
import { getPlatformDisplayName, getPlatformIcon } from './platformMeta';
import { useAppStore, getOrderedCategories, type StarSyncProgress } from '../store/useAppStore';
import { scopedKey } from '../services/profileStorage';
import { useShallow } from 'zustand/react/shallow';
import { useSearchShortcuts } from '../hooks/useSearchShortcuts';
import { NAVIGATE_SETTINGS_TAB_EVENT, PENDING_SETTINGS_TAB_KEY } from '../hooks/useWebHashRouting';
import {
  useSearchActions,
  cancelActiveAiSearch,
  cancelActiveStarSync,
} from '../features/repositories/hooks/useSearchActions';
import { useAiBatchReview } from '../features/repositories/hooks/useAiBatchReview';
import {
  createSmartViewRecord,
  isSmartViewModified,
  SMART_VIEW_ICONS,
} from '../features/repositories/application/smartViews';
import {
  COMMAND_PALETTE_TRIGGER_AI_EVENT,
  COMMAND_PALETTE_TRIGGER_SYNC_EVENT,
} from '../features/command-palette/hooks/useGlobalCommandPalette';
import {
  OPEN_STAR_HYGIENE_DRAWER_EVENT,
  type OpenStarHygieneDrawerDetail,
} from '../features/command-palette/application/gistFilterReset';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { SmartViewIcon } from './SmartViewIcon';
import { AISetupIndicatorDot, AISetupPopover } from './AISetupPopover';
import { useAIConfigStatus } from '../hooks/useAIConfigStatus';
import {
  resolveEmbeddingProvider,
  resolveVectorStorageBackend,
} from '../constants/builtinOnnxModels';
import { useDialog } from '../hooks/useDialog';
import { isRepoCustomized } from '../utils/repoUtils';
import {
  applyRepoFilters,
  buildLanguageFacets,
  buildTagFacets,
  countActiveFilters,
  createResetSearchFilters,
  hasActiveSearchFilters,
  performBasicTextSearch as basicTextSearch,
  SEARCH_FILTERS_RESET_EVENT,
  type FacetBucket,
} from '../utils/repoSearch';
import {
  captureRepositoryFilterSnapshot,
  hasActiveRepositoryViewFilters,
  resetRepositoryFilters,
  restoreRepositoryFilterSnapshot,
  type ResetRepositoryFiltersOverrides,
} from '../utils/resetRepositoryFilters';
import { SearchFacetGroup } from './SearchFacetGroup';
import { buildActiveReleaseSourceIndex, isRepositoryTrackedInIndex } from '../utils/releaseSources';
import { NO_LICENSE_SENTINEL, normalizeLicense } from '../utils/licenseFilter';
import { NumberInput } from './ui/NumberInput';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip';
import { IconTooltipButton } from './ui/icon-tooltip';
import { Alert } from './ui/alert';
import { Button } from './ui/button';
import { LazyOverlayFallback } from './ui/lazy-overlay-fallback';
import { LiveStatusRegion } from './ui/live-status-region';
import { composeAccessibleName } from '../utils/accessibleName';
import { StarAnalyticsOverviewSheet, StarHygieneCleanupModal } from './StarHygieneCleanupModal';
import { useSimilarRepositorySearch } from '../features/repositories/hooks/useSimilarRepositorySearch';
import { openAheadForkExplorer } from '../features/repositories/hooks/aheadForkExplorerBus';
import { useStarHygieneCleanup } from '../features/repositories/hooks/useStarHygieneCleanup';
import {
  getStarHygieneCandidates,
  isTombstonedRepository,
} from '../features/repositories/application/starAnalytics';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';

const LazyBatchStarImportDialog = React.lazy(() =>
  import('./BatchStarImportDialog').then((module) => ({ default: module.BatchStarImportDialog })),
);

type SortBy = 'stars' | 'updated' | 'name' | 'starred' | 'created';

// 标签走 i18n key（searchBar.sort-<value>），这里只保留顺序。created 是本仓库新增的排序。
const sortOptions: SortBy[] = ['stars', 'updated', 'name', 'starred', 'created'];

const EMPTY_STATUS_STATS = Object.freeze({
  analyzed: 0, // 已AI分析（成功）
  notAnalyzed: 0, // 未AI分析
  failed: 0, // 分析失败
  subscribed: 0, // 已订阅Release
  notSubscribed: 0, // 未订阅Release
  edited: 0, // 已编辑
  notEdited: 0, // 未编辑
  locked: 0, // 分类已锁定
  notLocked: 0, // 分类未锁定
});

const EMPTY_FACET_ITEMS: readonly FacetBucket[] = Object.freeze([]);
const EMPTY_STRING_ARRAY: readonly string[] = Object.freeze([]);
const EMPTY_CATEGORY_ORDER: string[] = [];
const EMPTY_DEFAULT_CATEGORY_OVERRIDES = {};

function loadSearchHistory(): string[] {
  try {
    const savedHistory = localStorage.getItem(scopedKey('github-stars-search-history'));
    if (!savedHistory) {
      return [];
    }
    const history = JSON.parse(savedHistory);
    return Array.isArray(history) ? history.slice(0, 10) : [];
  } catch (error) {
    console.warn('Failed to load search history:', error);
    return [];
  }
}

interface SortByDropdownProps {
  value: SortBy;
  onChange: (value: SortBy) => void;
  triggerClassName?: string;
}

const SortByDropdown: React.FC<SortByDropdownProps> = ({ value, onChange, triggerClassName }) => {
  const t = useT('app');

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="md"
          className={`h-control rounded-md gap-1.5 border border-default bg-sunken px-2.5 hover:border-alpha-strong ${triggerClassName ?? ''}`}
        >
          <span className="truncate">{t(`searchBar.sort-${value}`)}</span>
          <ChevronDown className="size-3.5 shrink-0 text-tertiary" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-48">
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(nextValue) => onChange(nextValue as SortBy)}
        >
          {sortOptions.map((option) => (
            <DropdownMenuRadioItem
              key={option}
              value={option}
              className={
                value === option ? 'bg-fill-selected text-foreground font-medium' : undefined
              }
            >
              {t(`searchBar.sort-${option}`)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

interface SyncSplitButtonProps {
  isSyncingStars: boolean;
  starSyncProgress?: StarSyncProgress | null;
  onSync: () => void;
  onSyncStarsOnly: () => void;
  onSyncStarsAndLists: () => void;
  onCancelSync?: () => void;
  heightClassName: string;
}

const SyncSplitButton: React.FC<SyncSplitButtonProps> = ({
  isSyncingStars,
  starSyncProgress,
  onSync,
  onSyncStarsOnly,
  onSyncStarsAndLists,
  onCancelSync,
  heightClassName,
}) => {
  const t = useT('app');

  const syncLabel = !isSyncingStars
    ? t('searchBar.sync')
    : starSyncProgress?.phase === 'lists'
      ? t('repositories:searchBar.syncing-lists')
      : starSyncProgress && starSyncProgress.page > 0
        ? t('repositories:searchBar.syncing-page-progress', {
            page: starSyncProgress.page,
            fetched: starSyncProgress.fetchedCount,
          })
        : t('repositories:searchBar.syncing');

  return (
    <DropdownMenu>
      <div
        className={`inline-flex ${heightClassName} items-stretch overflow-hidden rounded-md bg-accent-solid text-on-accent shadow-elev-0`}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="inline-flex shrink-0">
              <Button
                type="button"
                variant="ghost"
                onClick={onSync}
                disabled={isSyncingStars}
                className={`${heightClassName} state-overlay rounded-none border-0 bg-transparent px-2.5 text-label font-medium text-on-accent shadow-none hover:bg-primary-foreground/10 hover:text-on-accent disabled:opacity-90`}
              >
                <RefreshCw
                  className={`size-3.5 shrink-0 ${isSyncingStars ? 'animate-spin' : ''}`}
                />
                <span
                  className={
                    isSyncingStars
                      ? 'max-w-[14rem] truncate whitespace-nowrap tabular-nums'
                      : 'whitespace-nowrap'
                  }
                >
                  {syncLabel}
                </span>
              </Button>
            </span>
          </TooltipTrigger>
          <TooltipContent side="bottom">{t('searchBar.sync-starred-repositories')}</TooltipContent>
        </Tooltip>
        <span className="my-1.5 w-px bg-primary-foreground/20" aria-hidden="true" />
        {isSyncingStars ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex shrink-0">
                <Button
                  type="button"
                  variant="ghost"
                  onClick={onCancelSync}
                  aria-label={t('common:githubStatus.cancel-sync')}
                  className={`${heightClassName} state-overlay rounded-none border-0 bg-transparent px-1.5 text-on-accent shadow-none hover:bg-primary-foreground/10 hover:text-on-accent`}
                >
                  <X className="size-3.5" aria-hidden="true" />
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent side="bottom">{t('common:githubStatus.cancel-sync')}</TooltipContent>
          </Tooltip>
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex shrink-0">
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label={t('searchBar.more-sync-options')}
                    className={`group ${heightClassName} state-overlay rounded-none border-0 bg-transparent px-1.5 text-on-accent shadow-none hover:bg-primary-foreground/10 hover:text-on-accent disabled:opacity-50`}
                  >
                    <ChevronDown className="size-3.5 transition-transform group-data-[state=open]:rotate-180" />
                  </Button>
                </DropdownMenuTrigger>
              </span>
            </TooltipTrigger>
            <TooltipContent side="bottom">{t('searchBar.more-sync-options')}</TooltipContent>
          </Tooltip>
        )}
      </div>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuItem
          disabled={isSyncingStars}
          onSelect={onSyncStarsOnly}
          className="justify-start"
        >
          <span className="whitespace-nowrap">{t('searchBar.sync-starred-repos-only')}</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={isSyncingStars}
          onSelect={onSyncStarsAndLists}
          className="justify-start"
        >
          <span className="whitespace-nowrap">{t('searchBar.sync-starred-repos-lists')}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export interface RepositoriesHeaderActionsProps {
  analysisActions?: MobileRepositoryAnalysisActions;
}

export const RepositoriesHeaderActions: React.FC<RepositoriesHeaderActionsProps> = ({
  analysisActions,
}) => {
  const t = useT('app');
  const [batchStarOpen, setBatchStarOpen] = useState(false);
  const [analyticsOpen, setAnalyticsOpen] = useState(false);
  const [analyticsInitialTab, setAnalyticsInitialTab] = useState<'profile' | 'hygiene'>('profile');
  const [analyticsFocusRepoId, setAnalyticsFocusRepoId] = useState<number | null>(null);
  const [cleanupModalOpen, setCleanupModalOpen] = useState(false);
  const [cleanupInitialIds, setCleanupInitialIds] = useState<number[] | undefined>(undefined);
  const {
    language,
    lastSync,
    isSyncingStars,
    starSyncProgress,
    repositories,
    githubToken,
    searchFilters,
    selectedCategory,
    activeSmartViewId,
    similarView,
    customCategories,
    hiddenDefaultCategoryIds,
    defaultCategoryOverrides,
    categoryOrder,
    localWorkspaceSupported,
    localWorkspaceRepoCount,
    localWorkspaceRepoMap,
    setLocalWorkspaceConfigModalOpen,
    setSearchFilters,
    setSelectedCategory,
    setActiveSmartViewId,
    exitSimilarView,
    restoreSimilarView,
  } = useAppStore(
    useShallow((state) => ({
      language: state.language,
      lastSync: state.lastSync,
      isSyncingStars: state.isSyncingStars,
      starSyncProgress: state.starSyncProgress ?? null,
      repositories:
        state.repositories ?? (EMPTY_STRING_ARRAY as unknown as typeof state.repositories),
      githubToken: state.githubToken ?? null,
      searchFilters: state.searchFilters,
      selectedCategory: state.selectedCategory,
      activeSmartViewId: state.activeSmartViewId ?? null,
      similarView: state.similarView ?? null,
      customCategories:
        state.customCategories ?? (EMPTY_STRING_ARRAY as unknown as typeof state.customCategories),
      hiddenDefaultCategoryIds: state.hiddenDefaultCategoryIds ?? EMPTY_CATEGORY_ORDER,
      defaultCategoryOverrides: state.defaultCategoryOverrides ?? EMPTY_DEFAULT_CATEGORY_OVERRIDES,
      categoryOrder: state.categoryOrder ?? EMPTY_CATEGORY_ORDER,
      localWorkspaceSupported: state.localWorkspace?.supported ?? false,
      localWorkspaceRepoCount: Object.keys(state.localWorkspace?.repoPathMap ?? {}).length,
      localWorkspaceRepoMap: state.localWorkspace?.repoPathMap ?? null,
      setLocalWorkspaceConfigModalOpen: state.setLocalWorkspaceConfigModalOpen,
      setSearchFilters: state.setSearchFilters,
      setSelectedCategory: state.setSelectedCategory,
      setActiveSmartViewId: state.setActiveSmartViewId,
      exitSimilarView: state.exitSimilarView,
      restoreSimilarView: state.restoreSimilarView,
    })),
  );

  useEffect(() => {
    const handleOpenHygieneDrawer = (event: Event) => {
      const detail = (event as CustomEvent<OpenStarHygieneDrawerDetail>).detail;
      setAnalyticsInitialTab(detail?.tab ?? 'hygiene');
      setAnalyticsFocusRepoId(detail?.focusRepoId ?? null);
      setAnalyticsOpen(true);
    };
    window.addEventListener(OPEN_STAR_HYGIENE_DRAWER_EVENT, handleOpenHygieneDrawer);
    return () => {
      window.removeEventListener(OPEN_STAR_HYGIENE_DRAWER_EVENT, handleOpenHygieneDrawer);
    };
  }, []);
  const { confirm, toast, toastUndo } = useDialog();
  const { syncStars } = useSearchActions();
  const {
    runState: hygieneRunState,
    startCleanup: startHygieneCleanup,
    cancelCleanup: cancelHygieneCleanup,
    resetRunState: resetHygieneRunState,
    removeTombstonesPermanently,
    exportTombstonesMarkdown,
  } = useStarHygieneCleanup();

  const orderedCategories = useMemo(
    () =>
      getOrderedCategories(
        customCategories,
        categoryOrder,
        language,
        hiddenDefaultCategoryIds,
        defaultCategoryOverrides,
      ),
    [customCategories, categoryOrder, language, hiddenDefaultCategoryIds, defaultCategoryOverrides],
  );
  const hygieneCandidates = useMemo(() => getStarHygieneCandidates(repositories), [repositories]);
  const tombstoneCount = useMemo(
    () => repositories.filter(isTombstonedRepository).length,
    [repositories],
  );
  const hygieneBadgeCount = tombstoneCount + hygieneCandidates.length;
  const {
    drafts: aiBatchDrafts,
    hasUndoAvailable: canUndoAiBatch,
    setOpen: setAiBatchReviewOpen,
    undoLatestBatch: undoLastAiBatchCommit,
  } = useAiBatchReview();
  const openAiBatchReview = () => setAiBatchReviewOpen(true);
  const { findSimilarRepository, vectorSearchAvailable } = useSimilarRepositorySearch();
  const fallbackAIConfigStatus = useAIConfigStatus();
  const aiConfigStatus = analysisActions?.aiConfigStatus ?? fallbackAIConfigStatus;

  const applyAnalyticsDrilldown = (label: string, overrides: ResetRepositoryFiltersOverrides) => {
    const snapshot = captureRepositoryFilterSnapshot({
      searchFilters,
      selectedCategory,
      activeSmartViewId,
      similarView,
    });
    const hadActiveFilters = hasActiveRepositoryViewFilters(snapshot);
    const resetActions = {
      cancelActiveAiSearch,
      exitSimilarView,
      restoreSimilarView,
      setSelectedCategory,
      setActiveSmartViewId,
      setSearchFilters,
    };

    resetRepositoryFilters(resetActions, overrides);

    if (hadActiveFilters) {
      const message = t('repositories:starAnalytics.drilldown-reset-toast', { label });
      const undoLabel = t('repositories:starAnalytics.drilldown-undo');
      const handleUndo = () => {
        restoreRepositoryFilterSnapshot(snapshot, resetActions);
      };
      if (toastUndo) {
        toastUndo(message, handleUndo, {
          type: 'info',
          undoLabel,
        });
      } else {
        toast(message, 'info', {
          action: {
            label: undoLabel,
            onClick: handleUndo,
          },
        });
      }
    }
  };

  const openGlobalChatHistory = () => {
    window.dispatchEvent(new CustomEvent('gsm:open-global-chat-history'));
  };

  const handleStarAndListSync = async () => {
    const confirmed = await confirm(
      t('searchBar.sync-starred-repos-lists'),
      t('searchBar.sync-lists-confirm-body'),
      { type: 'warning' },
    );
    if (!confirmed) return;
    await syncStars('stars-and-lists');
  };

  const formatLastSync = (timestamp: string | null) => {
    if (!timestamp) return t('searchBar.never');
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) return t('searchBar.never');
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
    if (diffHours < 1) return t('searchBar.just-now');
    if (diffHours < 24) return t('searchBar.diffhours-h-ago', { diffHours: diffHours });
    return date.toLocaleDateString(getIntlLocale(language));
  };

  const localRepos = localWorkspaceRepoMap ? Object.values(localWorkspaceRepoMap) : [];
  const localBehindCount = localRepos.filter((r) => (r.gitStatus?.behind ?? 0) > 0).length;
  const localDirtyCount = localRepos.filter((r) => Boolean(r.gitStatus?.dirty)).length;
  const localAttentionCount = localBehindCount + localDirtyCount;
  const localWorkspaceTooltipText =
    localAttentionCount > 0
      ? t('repositories:localWorkspace.toolbar-tooltip-status', {
          total: localWorkspaceRepoCount,
          behind: localBehindCount,
          dirty: localDirtyCount,
        })
      : t('repositories:localWorkspace.toolbar-tooltip');
  const hasMoreMenuAttention =
    hygieneBadgeCount > 0 || (localWorkspaceSupported && localAttentionCount > 0);

  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="repositories-header-actions">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="md"
            aria-label={t('repositories:bulkActionToolbar.more')}
            data-testid="repositories-more-actions-trigger"
            className="group h-control shrink-0 rounded-md px-2.5 gap-1.5 text-secondary hover:text-foreground"
          >
            <Ellipsis className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{t('repositories:bulkActionToolbar.more')}</span>
            {hasMoreMenuAttention && (
              <span
                data-testid="repositories-more-actions-indicator"
                aria-hidden="true"
                className={`size-1.5 shrink-0 rounded-full ${
                  hygieneBadgeCount > 0 || localDirtyCount > 0 ? 'bg-warning' : 'bg-accent-solid'
                }`}
              />
            )}
            <ChevronDown
              className="size-3.5 shrink-0 text-tertiary transition-transform group-data-[state=open]:rotate-180"
              aria-hidden="true"
            />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuItem
            data-testid="batch-star-trigger"
            onSelect={() => setBatchStarOpen(true)}
          >
            <Link2 className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{t('repositories:batchStar.title')}</span>
          </DropdownMenuItem>

          <DropdownMenuItem
            data-testid="chat-history-trigger"
            title={t('searchBar.view-chat-history-across-repositories')}
            onSelect={openGlobalChatHistory}
          >
            <History className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{t('searchBar.chat-history')}</span>
          </DropdownMenuItem>

          {localWorkspaceSupported && (
            <DropdownMenuItem
              data-testid="local-workspace-trigger"
              title={localWorkspaceTooltipText}
              onSelect={() => setLocalWorkspaceConfigModalOpen?.(true)}
            >
              <FolderGit2 className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{t('repositories:localWorkspace.toolbar-button')}</span>
              {localBehindCount > 0 ? (
                <span
                  data-testid="local-workspace-behind-badge"
                  className="ms-auto rounded-full bg-accent-tint px-1.5 text-caption font-medium text-accent-text tabular-nums"
                >
                  ↓{localBehindCount}
                </span>
              ) : localDirtyCount > 0 ? (
                <span
                  data-testid="local-workspace-dirty-badge"
                  className="ms-auto rounded-full bg-warning-tint px-1.5 text-caption font-medium text-warning tabular-nums"
                >
                  ●{localDirtyCount}
                </span>
              ) : localWorkspaceRepoCount > 0 ? (
                <span
                  data-testid="local-workspace-count-badge"
                  className="ms-auto rounded-full bg-success-tint px-1.5 text-caption font-medium text-success tabular-nums"
                >
                  {localWorkspaceRepoCount}
                </span>
              ) : null}
            </DropdownMenuItem>
          )}

          <DropdownMenuItem
            data-testid="star-analytics-trigger"
            onSelect={() => {
              setAnalyticsInitialTab('profile');
              setAnalyticsFocusRepoId(null);
              setAnalyticsOpen(true);
            }}
          >
            <ChartColumn className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{t('repositories:starAnalytics.header-button')}</span>
            {hygieneBadgeCount > 0 && (
              <span
                data-testid="star-analytics-hygiene-badge"
                className="ms-auto rounded-full bg-warning-tint px-1.5 text-caption font-medium text-warning tabular-nums"
              >
                {hygieneBadgeCount}
              </span>
            )}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {analysisActions &&
        (aiConfigStatus.isConfigured ? (
          (() => {
            const aiAnalysisLabel = analysisActions.isLoading
              ? analysisActions.isPaused
                ? t('repositories:repositoryList.paused-v1-v2', {
                    v1: analysisActions.progress.current,
                    v2: analysisActions.progress.total,
                  })
                : t('repositories:repositoryList.analyzing-v1-v2', {
                    v1: analysisActions.progress.current,
                    v2: analysisActions.progress.total,
                  })
              : t('repositories:repositoryList.ai-analysis');
            return (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="primary"
                    size="md"
                    disabled={analysisActions.isLoading}
                    aria-label={composeAccessibleName(
                      aiAnalysisLabel,
                      t('repositories:repositoryList.ai-analysis-actions'),
                    )}
                    className="h-control w-auto min-w-28 justify-between gap-1.5 rounded-md px-2.5 text-label font-medium shadow-elev-0"
                  >
                    {analysisActions.isLoading && analysisActions.isPaused ? (
                      <Pause className="size-3.5 shrink-0" aria-hidden="true" />
                    ) : (
                      <Bot className="size-3.5 shrink-0" aria-hidden="true" />
                    )}
                    <span>{aiAnalysisLabel}</span>
                    {!analysisActions.isLoading && aiBatchDrafts.length > 0 && (
                      <span
                        data-testid="ai-batch-pending-badge"
                        className="rounded-full bg-on-accent/15 px-1.5 py-0.5 text-caption font-semibold leading-none ring-1 ring-on-accent/20 tabular-nums"
                      >
                        {aiBatchDrafts.length}
                      </span>
                    )}
                    <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60">
                  {aiBatchDrafts.length > 0 && (
                    <>
                      <DropdownMenuItem onSelect={openAiBatchReview}>
                        <Sparkles className="mr-2 size-3.5 text-accent-text" aria-hidden="true" />
                        <span className="font-medium text-accent-text">
                          {t('repositories:aiBatchReview.open-pending-review', {
                            count: aiBatchDrafts.length,
                          })}
                        </span>
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                    </>
                  )}
                  <DropdownMenuItem
                    disabled={analysisActions.isLoading || analysisActions.totalCount === 0}
                    onSelect={() => analysisActions.onAnalyze(false)}
                  >
                    {t('repositories:repositoryList.analyze-all-v1', {
                      v1: analysisActions.totalCount,
                    })}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={analysisActions.isLoading || analysisActions.unanalyzedCount === 0}
                    onSelect={() => analysisActions.onAnalyze(true)}
                  >
                    {t('repositories:repositoryList.analyze-unanalyzed-unanalyzedcount', {
                      unanalyzedCount: analysisActions.unanalyzedCount,
                    })}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={analysisActions.isLoading || analysisActions.failedCount === 0}
                    onSelect={() => analysisActions.onAnalyze(false, true)}
                  >
                    {t('repositories:repositoryList.re-analyze-failed-failedcount', {
                      failedCount: analysisActions.failedCount,
                    })}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    disabled={analysisActions.isLoading || analysisActions.unanalyzedCount === 0}
                    onSelect={() => analysisActions.onAnalyze(true, false, 'review')}
                  >
                    <ClipboardCheck className="mr-2 size-3.5" aria-hidden="true" />
                    <span>
                      {t('repositories:aiBatchReview.analyze-unanalyzed-review', {
                        count: analysisActions.unanalyzedCount,
                      })}
                    </span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={analysisActions.isLoading || analysisActions.totalCount === 0}
                    onSelect={() => analysisActions.onAnalyze(false, false, 'review')}
                  >
                    <ClipboardCheck className="mr-2 size-3.5" aria-hidden="true" />
                    <span>
                      {t('repositories:aiBatchReview.analyze-all-review', {
                        count: analysisActions.totalCount,
                      })}
                    </span>
                  </DropdownMenuItem>
                  {canUndoAiBatch && (
                    <DropdownMenuItem onSelect={() => void undoLastAiBatchCommit()}>
                      <Undo2 className="mr-2 size-3.5" aria-hidden="true" />
                      <span>{t('repositories:aiBatchReview.undo-last-commit')}</span>
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            );
          })()
        ) : (
          <AISetupPopover reason={aiConfigStatus.reason} align="end">
            <Button
              type="button"
              variant="primary"
              size="md"
              aria-label={composeAccessibleName(
                t('repositories:repositoryList.ai-analysis'),
                t('repositories:repositoryList.ai-analysis-actions'),
              )}
              className="h-control w-auto min-w-28 justify-between gap-1.5 rounded-md px-2.5 text-label font-medium shadow-elev-0"
            >
              <Bot className="size-3.5 shrink-0" aria-hidden="true" />
              <span>{t('repositories:repositoryList.ai-analysis')}</span>
              <AISetupIndicatorDot />
            </Button>
          </AISetupPopover>
        ))}

      <div className="flex items-center gap-1">
        <SyncSplitButton
          isSyncingStars={isSyncingStars}
          starSyncProgress={starSyncProgress}
          onSync={() => {
            void syncStars();
          }}
          onSyncStarsOnly={() => {
            void syncStars('stars-only');
          }}
          onSyncStarsAndLists={() => {
            void handleStarAndListSync();
          }}
          onCancelSync={cancelActiveStarSync}
          heightClassName="h-control"
        />
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t('searchBar.last-synced')}
              className="size-control shrink-0 rounded-md text-tertiary hover:text-foreground"
            >
              <Clock className="size-3.5" aria-hidden="true" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" align="end" className="whitespace-nowrap">
            <p className="font-medium text-foreground">{t('searchBar.last-synced')}</p>
            <p className="mt-0.5 text-secondary tabular-nums">{formatLastSync(lastSync)}</p>
          </TooltipContent>
        </Tooltip>
      </div>

      {batchStarOpen && (
        <ErrorBoundary>
          <Suspense
            fallback={
              <LazyOverlayFallback
                variant="dialog"
                title={t('common:overlayLoading.loading-batch-import')}
                onClose={() => setBatchStarOpen(false)}
              />
            }
          >
            <LazyBatchStarImportDialog isOpen onClose={() => setBatchStarOpen(false)} />
          </Suspense>
        </ErrorBoundary>
      )}

      {analyticsOpen && (
        <StarAnalyticsOverviewSheet
          isOpen={analyticsOpen}
          onOpenChange={(open) => {
            setAnalyticsOpen(open);
            if (!open) {
              setAnalyticsFocusRepoId(null);
            }
          }}
          initialTab={analyticsInitialTab}
          focusRepoId={analyticsFocusRepoId}
          repositories={repositories}
          allCategories={orderedCategories}
          onFilterByLanguage={(lang) => {
            applyAnalyticsDrilldown(lang, { searchFilters: { languages: [lang] } });
          }}
          onFilterByLicense={(lic) => {
            applyAnalyticsDrilldown(lic, { searchFilters: { licenses: [lic] } });
          }}
          onFilterByCategory={(categoryId) => {
            const categoryLabel =
              orderedCategories.find((category) => category.id === categoryId)?.name ?? categoryId;
            applyAnalyticsDrilldown(categoryLabel, { selectedCategory: categoryId });
          }}
          onFilterByAdoptionStatus={(status) => {
            applyAnalyticsDrilldown(t(`repositories:adoption.status-${status}`), {
              searchFilters: { adoptionStatuses: [status] },
            });
          }}
          onFilterUnanalyzed={() => {
            applyAnalyticsDrilldown(t('repositories:starAnalytics.unanalyzed-filter-label'), {
              searchFilters: { isAnalyzed: false },
            });
          }}
          onOpenCleanupModal={(selectedIds) => {
            resetHygieneRunState();
            setCleanupInitialIds(selectedIds);
            setCleanupModalOpen(true);
          }}
          onExportTombstones={(tombstones) => {
            exportTombstonesMarkdown(tombstones);
          }}
          onDeleteTombstone={(repoId) => {
            void removeTombstonesPermanently([repoId]);
          }}
          onExploreForks={(repo) => {
            setAnalyticsOpen(false);
            setAnalyticsFocusRepoId(null);
            openAheadForkExplorer(repo);
          }}
          onFindSimilar={(repo) => {
            if (vectorSearchAvailable) {
              setAnalyticsOpen(false);
              setAnalyticsFocusRepoId(null);
            }
            void findSimilarRepository(repo);
          }}
        />
      )}

      {cleanupModalOpen && (
        <StarHygieneCleanupModal
          isOpen={cleanupModalOpen}
          onClose={() => {
            setCleanupModalOpen(false);
            resetHygieneRunState();
          }}
          candidates={hygieneCandidates}
          initialSelectedIds={cleanupInitialIds}
          hasGithubToken={Boolean(githubToken)}
          runState={hygieneRunState}
          onStartCleanup={(repoIds, preserveLocalNotes) => {
            void startHygieneCleanup(repoIds, preserveLocalNotes);
          }}
          onCancelCleanup={cancelHygieneCleanup}
        />
      )}
    </div>
  );
};

export interface SearchBarProps {
  onOpenMobileDrawer?: () => void;
  isMobileDrawerOpen?: boolean;
  activeCategoryLabel?: string;
  hasActiveCategoryFilter?: boolean;
  showAISummary?: boolean;
  onShowAISummaryChange?: (value: boolean) => void;
  mobileAnalysisActions?: MobileRepositoryAnalysisActions;
}

export const SearchBar: React.FC<SearchBarProps> = ({
  onOpenMobileDrawer,
  isMobileDrawerOpen = false,
  activeCategoryLabel,
  hasActiveCategoryFilter = false,
  showAISummary = true,
  onShowAISummaryChange,
  mobileAnalysisActions,
}) => {
  const isMobile = useIsMobile();
  const [batchStarOpen, setBatchStarOpen] = useState(false);
  const repositoryT = useT('repositories');
  const {
    searchFilters,
    repositories,
    releaseSubscriptions,
    releaseSourceSettings,
    activeAIConfig,
    language,
    currentView,
    setCurrentView,
    setSettingsReturnView,
    setSearchFilters,
    setSearchResults,
    customCategories,
    hiddenDefaultCategoryIds,
    defaultCategoryOverrides,
    categoryOrder,
    isSyncingStars,
    starSyncProgress,
    vectorSearchConfig,
    embeddingConfigs,
    repositoryViewMode,
    setRepositoryViewMode,
    selectedCategory,
    smartViews,
    activeSmartViewId,
    addSmartView,
    updateSmartView,
    setActiveSmartViewId,
    showSearchMatchReasons,
    setShowSearchMatchReasons,
  } = useAppStore(
    useShallow((state) => ({
      searchFilters: state.searchFilters,
      repositories: state.repositories,
      releaseSubscriptions: state.releaseSubscriptions,
      releaseSourceSettings: state.releaseSourceSettings,
      activeAIConfig: state.activeAIConfig,
      language: state.language,
      currentView: state.currentView,
      setCurrentView: state.setCurrentView,
      setSettingsReturnView: state.setSettingsReturnView,
      setSearchFilters: state.setSearchFilters,
      setSearchResults: state.setSearchResults,
      customCategories: state.customCategories,
      hiddenDefaultCategoryIds: state.hiddenDefaultCategoryIds,
      defaultCategoryOverrides: state.defaultCategoryOverrides,
      categoryOrder: state.categoryOrder ?? EMPTY_CATEGORY_ORDER,
      isSyncingStars: state.isSyncingStars,
      starSyncProgress: state.starSyncProgress ?? null,
      vectorSearchConfig: state.vectorSearchConfig,
      embeddingConfigs: state.embeddingConfigs,
      repositoryViewMode: state.repositoryViewMode ?? 'grid',
      setRepositoryViewMode: state.setRepositoryViewMode,
      selectedCategory: state.selectedCategory,
      smartViews: state.smartViews ?? [],
      activeSmartViewId: state.activeSmartViewId ?? null,
      addSmartView: state.addSmartView,
      updateSmartView: state.updateSmartView,
      setActiveSmartViewId: state.setActiveSmartViewId,
      showSearchMatchReasons: state.showSearchMatchReasons ?? true,
      setShowSearchMatchReasons: state.setShowSearchMatchReasons,
    })),
  );

  const aiConfigStatus = useAIConfigStatus();
  const vectorStorageBackend = resolveVectorStorageBackend(vectorSearchConfig);
  const vectorEmbeddingProvider = resolveEmbeddingProvider(vectorSearchConfig);
  const hasValidVectorSearch = Boolean(
    vectorSearchConfig?.enabled &&
    (vectorStorageBackend === 'local' || vectorSearchConfig?.workerUrl?.trim()) &&
    (vectorEmbeddingProvider === 'builtin-onnx' ||
      (embeddingConfigs ?? []).some(
        (config) => config.id === vectorSearchConfig.embeddingConfigId,
      )),
  );
  const canUseAiSearch = aiConfigStatus.isConfigured || hasValidVectorSearch;

  const { confirm, toast } = useDialog();
  const [overviewExpanded, setOverviewExpanded] = useState(false);
  const [saveViewOpen, setSaveViewOpen] = useState(false);
  const [smartViewName, setSmartViewName] = useState('');
  const [smartViewIcon, setSmartViewIcon] = useState<string>(SMART_VIEW_ICONS[0]);
  // 搜索动作（向量/关键词/AI 搜索、星标同步）由 hook 承担；
  // 两 ref 实体挂 hook、以 RefObject 暴露，View 的过滤 effect 原样读写。
  const {
    isSearching,
    searchPhase,
    searchOutcome,
    searchExplanation,
    clearSearchOutcome,
    vectorScoreMapRef,
    skipNextTextSearchRef,
    aiSearch,
    syncStars,
  } = useSearchActions();

  // Command palette action listeners live in SearchBar so both desktop and mobile work.
  const syncStarsCommandRef = useRef(syncStars);
  syncStarsCommandRef.current = syncStars;
  const mobileAnalysisCommandRef = useRef(mobileAnalysisActions);
  mobileAnalysisCommandRef.current = mobileAnalysisActions;

  useEffect(() => {
    const handleTriggerSync = () => {
      void syncStarsCommandRef.current();
    };
    const handleTriggerAi = () => {
      mobileAnalysisCommandRef.current?.onAnalyze(true);
    };
    window.addEventListener(COMMAND_PALETTE_TRIGGER_SYNC_EVENT, handleTriggerSync);
    window.addEventListener(COMMAND_PALETTE_TRIGGER_AI_EVENT, handleTriggerAi);
    return () => {
      window.removeEventListener(COMMAND_PALETTE_TRIGGER_SYNC_EVENT, handleTriggerSync);
      window.removeEventListener(COMMAND_PALETTE_TRIGGER_AI_EVENT, handleTriggerAi);
    };
  }, []);

  const [showFilters, setShowFilters] = useState(false);
  const [searchQuery, setSearchQuery] = useState(searchFilters.query);
  const previousStoredQueryRef = useRef(searchFilters.query);
  const [isRealTimeSearch, setIsRealTimeSearch] = useState(false);
  const [isAiSearchActive, setIsAiSearchActive] = useState(false);
  const [isComposing, setIsComposing] = useState(false);
  const isComposingRef = useRef(false);

  // External actions such as Quick Access or RepositoryList's empty-state reset
  // clear the committed query without touching the local input. Always clear
  // the visible input when searchFilters.query resets to empty, while keeping
  // active typing protected from stale non-empty async query updates.
  useEffect(() => {
    if (searchFilters.query === previousStoredQueryRef.current) return;
    const previousStoredQuery = previousStoredQueryRef.current;
    previousStoredQueryRef.current = searchFilters.query;
    if (searchFilters.query === '') {
      setSearchQuery('');
      setIsRealTimeSearch(false);
      setIsAiSearchActive(false);
      clearSearchOutcome();
      return;
    }
    // 输入框已有未提交修改时不回写：异步到达的旧查询不得覆盖正在输入的内容
    if (searchQuery !== previousStoredQuery) return;
    setSearchQuery(searchFilters.query);
    if (!searchFilters.query.trim()) {
      setIsAiSearchActive(false);
      clearSearchOutcome();
    }
  }, [searchFilters.query, searchQuery, clearSearchOutcome]);

  // Also clear local uncommitted real-time input when an external reset event fires
  // (e.g., RepositoryList empty-state reset while searchFilters.query was already '').
  useEffect(() => {
    const handleExternalReset = () => {
      cancelActiveAiSearch();
      clearRealTimeDebounce();
      vectorScoreMapRef.current = null;
      skipNextTextSearchRef.current = false;
      previousStoredQueryRef.current = '';
      setSearchQuery('');
      setIsRealTimeSearch(false);
      setIsAiSearchActive(false);
      setActiveSmartViewId?.(null);
      clearSearchOutcome();
    };
    window.addEventListener(SEARCH_FILTERS_RESET_EVENT, handleExternalReset);
    return () => {
      window.removeEventListener(SEARCH_FILTERS_RESET_EVENT, handleExternalReset);
    };
  }, [clearSearchOutcome, vectorScoreMapRef, skipNextTextSearchRef, setActiveSmartViewId]);

  const openGlobalChatHistory = () => {
    window.dispatchEvent(new CustomEvent('gsm:open-global-chat-history'));
  };

  const allCategories = useMemo(
    () =>
      getOrderedCategories(
        customCategories,
        categoryOrder,
        language,
        hiddenDefaultCategoryIds,
        defaultCategoryOverrides,
      ),
    [customCategories, categoryOrder, language, hiddenDefaultCategoryIds, defaultCategoryOverrides],
  );

  const statusStats = useMemo(() => {
    if (!showFilters || repositories.length === 0) {
      return EMPTY_STATUS_STATS;
    }

    const releaseSourceIndex = buildActiveReleaseSourceIndex({
      releaseSubscriptions,
      releaseSourceSettings,
    });
    const stats = { ...EMPTY_STATUS_STATS };

    repositories.forEach((repo) => {
      // AI分析状态统计
      if (repo.analyzed_at && repo.analysis_failed) {
        stats.failed++;
      } else if (repo.analyzed_at && !repo.analysis_failed) {
        stats.analyzed++;
      } else {
        stats.notAnalyzed++;
      }

      // 订阅状态统计
      if (isRepositoryTrackedInIndex(repo, releaseSourceIndex)) {
        stats.subscribed++;
      } else {
        stats.notSubscribed++;
      }

      // 自定义状态统计
      if (isRepoCustomized(repo, allCategories)) {
        stats.edited++;
      } else {
        stats.notEdited++;
      }

      // 锁定状态统计
      const isCategoryLocked = !!repo.category_locked;
      if (isCategoryLocked) {
        stats.locked++;
      } else {
        stats.notLocked++;
      }
    });

    return stats;
  }, [showFilters, repositories, releaseSubscriptions, releaseSourceSettings, allCategories]);
  const [searchHistory, setSearchHistory] = useState<string[]>(loadSearchHistory);
  const [showSearchHistory, setShowSearchHistory] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [activeOptionIndex, setActiveOptionIndex] = useState(-1);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchDropdownRef = useRef<HTMLDivElement>(null);
  const filterChipBaseClass =
    'h-control-sm rounded-sm px-2 text-label-sm font-medium gap-1.5 transition-[background-color,color] duration-micro ease-out-subtle hover:duration-instant';
  const filterChipActiveClass =
    'bg-accent-tint text-accent-text hover:bg-accent-tint-strong hover:text-accent-text';
  const filterChipInactiveClass =
    'bg-fill-hover text-secondary hover:bg-fill-pressed hover:text-foreground';
  const filterTagBaseClass = filterChipBaseClass;

  const shouldComputeFacets = (showFilters || showSuggestions) && repositories.length > 0;
  const availableLanguages = useMemo(
    () => (shouldComputeFacets ? buildLanguageFacets(repositories) : EMPTY_FACET_ITEMS),
    [shouldComputeFacets, repositories],
  );
  const availableTags = useMemo(
    () => (shouldComputeFacets ? buildTagFacets(repositories) : EMPTY_FACET_ITEMS),
    [shouldComputeFacets, repositories],
  );
  const availablePlatforms = useMemo(
    () =>
      shouldComputeFacets
        ? ([...new Set(repositories.flatMap((r) => r.ai_platforms || []))] as string[])
        : EMPTY_STRING_ARRAY,
    [shouldComputeFacets, repositories],
  );
  // 开源许可：归一化为 SPDX id 或 NO_LICENSE_SENTINEL，排序并把「无」项放最后
  const availableLicenses = useMemo(
    () =>
      showFilters && repositories.length > 0
        ? [...new Set(repositories.map((r) => normalizeLicense(r.license)))].sort((a, b) => {
            if (a === NO_LICENSE_SENTINEL) return 1;
            if (b === NO_LICENSE_SENTINEL) return -1;
            return a.localeCompare(b);
          })
        : EMPTY_STRING_ARRAY,
    [showFilters, repositories],
  );

  // Generate search suggestions from top frequency-sorted facets
  const searchSuggestions = useMemo(() => {
    if (!showSuggestions) {
      return EMPTY_STRING_ARRAY;
    }
    const suggestions = [
      ...availableLanguages.slice(0, 5).map((item) => item.value),
      ...availableTags.slice(0, 10).map((item) => item.value),
      ...availablePlatforms.slice(0, 5),
    ].filter(Boolean);
    return [...new Set(suggestions)];
  }, [showSuggestions, availableLanguages, availableTags, availablePlatforms]);

  const filteredSuggestions = useMemo(() => {
    if (!showSuggestions || searchQuery.length < 2) {
      return EMPTY_STRING_ARRAY;
    }
    const lowerQuery = searchQuery.toLowerCase();
    return searchSuggestions
      .filter((suggestion) => {
        const lowerSuggestion = suggestion.toLowerCase();
        return lowerSuggestion.includes(lowerQuery) && lowerSuggestion !== lowerQuery;
      })
      .slice(0, 5);
  }, [showSuggestions, searchQuery, searchSuggestions]);

  const isHistoryVisible = showSearchHistory && searchHistory.length > 0;
  const isSuggestionsVisible = showSuggestions && filteredSuggestions.length > 0;
  const isPopupOpen = isHistoryVisible || isSuggestionsVisible;
  const activeListboxId = isHistoryVisible
    ? 'search-history-listbox'
    : isSuggestionsVisible
      ? 'search-suggestions-listbox'
      : undefined;
  const activeOptions = isHistoryVisible
    ? searchHistory
    : isSuggestionsVisible
      ? filteredSuggestions
      : EMPTY_STRING_ARRAY;
  const activeOptionPrefix = isHistoryVisible
    ? 'search-history-option'
    : 'search-suggestion-option';
  const activeDescendantId =
    isPopupOpen && activeOptionIndex >= 0 && activeOptionIndex < activeOptions.length
      ? `${activeOptionPrefix}-${activeOptionIndex}`
      : undefined;

  useEffect(() => {
    setActiveOptionIndex(-1);
  }, [isPopupOpen, activeListboxId, searchQuery]);

  useEffect(() => {
    if (!activeDescendantId) return;
    document.getElementById(activeDescendantId)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeDescendantId]);

  const realTimeDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hasRealTimeResultsRef = useRef(false);
  const hasFilteredResultsRef = useRef(false);
  const pendingCommittedQueryRef = useRef<string | null>(null);
  const forceOverrideAiRef = useRef(false);
  const [searchCommitNonce, setSearchCommitNonce] = useState(0);

  const clearRealTimeDebounce = () => {
    if (realTimeDebounceTimerRef.current !== null) {
      clearTimeout(realTimeDebounceTimerRef.current);
      realTimeDebounceTimerRef.current = null;
    }
  };

  const resetOrPerformBasicFilter = (forceEmptyQuery = false) => {
    const latestState =
      typeof useAppStore.getState === 'function' ? useAppStore.getState() : undefined;
    const baseFilters = latestState?.searchFilters ?? searchFilters;
    const currentSearchFilters = forceEmptyQuery ? { ...baseFilters, query: '' } : baseFilters;
    if (hasActiveSearchFilters(currentSearchFilters)) {
      hasRealTimeResultsRef.current = false;
      hasFilteredResultsRef.current = true;
      const filtered = applyRepoFilters(repositories, currentSearchFilters, {
        releaseSubscriptions: latestState?.releaseSubscriptions ?? releaseSubscriptions,
        releaseSourceSettings: latestState?.releaseSourceSettings ?? releaseSourceSettings,
        allCategories,
      });
      setSearchResults(filtered);
      return;
    }
    const needsStoreReset =
      forceEmptyQuery ||
      hasRealTimeResultsRef.current ||
      hasFilteredResultsRef.current ||
      (Array.isArray(latestState?.searchResults) && latestState.searchResults !== repositories);
    if (needsStoreReset) {
      hasRealTimeResultsRef.current = false;
      hasFilteredResultsRef.current = false;
      setSearchResults(repositories);
    }
  };

  useEffect(() => {
    clearRealTimeDebounce();

    const pendingQuery = pendingCommittedQueryRef.current;
    const forceOverrideAi = forceOverrideAiRef.current;
    pendingCommittedQueryRef.current = null;
    forceOverrideAiRef.current = false;

    // Never overwrite displayed results while an AI search request is in flight,
    // except when the user explicitly cancelled it (clear or new text search commit).
    if (isSearching && pendingQuery !== '' && !forceOverrideAi) {
      return;
    }

    // Skip if vector search just set results
    if (skipNextTextSearchRef.current) {
      skipNextTextSearchRef.current = false;
      hasRealTimeResultsRef.current = false;
      hasFilteredResultsRef.current = true;
      return;
    }

    // Check if vector search is still enabled
    const vsEnabled = useAppStore.getState().vectorSearchConfig.enabled;
    if (!vsEnabled) {
      vectorScoreMapRef.current = null;
    }

    const effectiveQuery =
      pendingQuery !== null
        ? pendingQuery
        : isRealTimeSearch && searchQuery.trim() && !isComposing
          ? searchQuery.trim()
          : searchFilters.query;

    if (!effectiveQuery) {
      vectorScoreMapRef.current = null;
      resetOrPerformBasicFilter(pendingQuery === '');
      return;
    }

    if (
      vectorScoreMapRef.current &&
      vectorScoreMapRef.current.query === effectiveQuery &&
      vsEnabled
    ) {
      // Vector results exist for this exact query and vector search is enabled — re-apply filters and re-sort by score
      const { scores } = vectorScoreMapRef.current;
      const reFiltered = applyFilters(repositories.filter((r) => scores.has(String(r.id))));
      const reSorted = reFiltered.sort(
        (a, b) => (scores.get(String(b.id)) ?? 0) - (scores.get(String(a.id)) ?? 0),
      );
      hasRealTimeResultsRef.current = false;
      hasFilteredResultsRef.current = true;
      setSearchResults(reSorted);
      return;
    }

    // Single source of truth for text search, filtering, and sorting
    vectorScoreMapRef.current = null;
    const textResults = performBasicTextSearch(repositories, effectiveQuery);
    const finalFiltered = applyFilters(textResults, effectiveQuery);
    hasRealTimeResultsRef.current = isRealTimeSearch;
    hasFilteredResultsRef.current = true;
    setSearchResults(finalFiltered);
    // Search helpers are intentionally kept as local closures; the explicit deps below
    // cover the state they read without causing a search loop on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    searchFilters.languages,
    searchFilters.tags,
    searchFilters.platforms,
    searchFilters.licenses,
    searchFilters.isAnalyzed,
    searchFilters.isSubscribed,
    searchFilters.isEdited,
    searchFilters.isCategoryLocked,
    searchFilters.analysisFailed,
    searchFilters.minStars,
    searchFilters.maxStars,
    searchFilters.sortBy,
    searchFilters.sortOrder,
    searchFilters.query,
    searchFilters.healthArchived,
    searchFilters.healthRecentActivity,
    searchFilters.healthHasLicense,
    searchFilters.adoptionStatuses,
    searchCommitNonce,
    repositories,
    releaseSubscriptions,
    releaseSourceSettings,
    allCategories,
  ]);

  const updateRealTimeSearchState = (value: string) => {
    setIsRealTimeSearch(Boolean(value.trim()));
  };

  // Handle composition events for IME input (Chinese/Japanese/Korean).
  // Track composition separately so the debounce pauses for preedit text without
  // relying on composition events to re-arm real-time search after typing.
  const handleCompositionStart = () => {
    isComposingRef.current = true;
    setIsComposing(true);
  };

  const handleCompositionEnd = (e: React.CompositionEvent<HTMLInputElement>) => {
    isComposingRef.current = false;
    setIsComposing(false);
    updateRealTimeSearchState(e.currentTarget.value);
  };

  const performRealTimeSearch = (query: string) => {
    const trimmed = query.trim();

    if (!trimmed) {
      const latestQuery =
        (typeof useAppStore.getState === 'function'
          ? useAppStore.getState()?.searchFilters.query
          : undefined) ?? searchFilters.query;
      pendingCommittedQueryRef.current = '';
      if (latestQuery) {
        setSearchFilters({ query: '' });
      }
      setSearchCommitNonce((prev) => prev + 1);
      return;
    }

    skipNextTextSearchRef.current = false;
    vectorScoreMapRef.current = null;
    setIsAiSearchActive(false);
    hasRealTimeResultsRef.current = true;
    pendingCommittedQueryRef.current = trimmed;

    // Commit query to searchFilters so the single search effect runs once and
    // App's isActive, RepositoryList empty states, and RepositoryCard highlighting stay in sync.
    setSearchFilters({ query: trimmed });
    setSearchCommitNonce((prev) => prev + 1);
  };

  const latestRealTimeSearchRef = useRef(performRealTimeSearch);
  latestRealTimeSearchRef.current = performRealTimeSearch;

  useEffect(() => {
    clearRealTimeDebounce();

    if (searchQuery.trim() && isRealTimeSearch && !isComposing) {
      realTimeDebounceTimerRef.current = setTimeout(() => {
        realTimeDebounceTimerRef.current = null;
        latestRealTimeSearchRef.current(searchQuery);
      }, 300); // 300ms debounce to avoid too frequent searches

      return () => {
        clearRealTimeDebounce();
      };
    } else if (!searchQuery.trim() && hasRealTimeResultsRef.current) {
      // Reset to show all/filtered repositories when real-time search becomes empty or whitespace-only
      resetOrPerformBasicFilter();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchQuery, isRealTimeSearch, isComposing]);

  const performBasicTextSearch = (repos: typeof repositories, query: string) =>
    basicTextSearch(repos, query);

  const applyFilters = (repos: typeof repositories, queryOverride?: string) => {
    const latestState =
      typeof useAppStore.getState === 'function' ? useAppStore.getState() : undefined;
    const baseSearchFilters = latestState?.searchFilters ?? searchFilters;
    const currentSearchFilters =
      queryOverride !== undefined
        ? { ...baseSearchFilters, query: queryOverride }
        : baseSearchFilters;
    const currentReleaseSubscriptions = latestState?.releaseSubscriptions ?? releaseSubscriptions;
    const currentReleaseSourceSettings =
      latestState?.releaseSourceSettings ?? releaseSourceSettings;

    const filtered = applyRepoFilters(repos, currentSearchFilters, {
      releaseSubscriptions: currentReleaseSubscriptions,
      releaseSourceSettings: currentReleaseSourceSettings,
      allCategories,
    });

    // 如果分类锁定筛选导致结果为0，自动清除该筛选条件（UI 侧副作用保留在此）
    if (currentSearchFilters.isCategoryLocked !== undefined && filtered.length === 0) {
      const withoutLock = applyRepoFilters(
        repos,
        { ...currentSearchFilters, isCategoryLocked: undefined },
        {
          releaseSubscriptions: currentReleaseSubscriptions,
          releaseSourceSettings: currentReleaseSourceSettings,
          allCategories,
        },
      );
      if (withoutLock.length > 0) {
        console.log('分类锁定筛选导致结果为空，自动清除该筛选条件');
        setSearchFilters({ isCategoryLocked: undefined });
        return withoutLock;
      }
    }

    return filtered;
  };

  const runUnifiedTextSearch = (
    rawQuery: string,
    options?: { addToHistory?: boolean; closeDropdowns?: boolean },
  ) => {
    const trimmed = rawQuery.trim();
    if (!trimmed) {
      if (options?.closeDropdowns) {
        setShowSearchHistory(false);
        setShowSuggestions(false);
        setActiveOptionIndex(-1);
      }
      handleClearSearch();
      return;
    }

    cancelActiveAiSearch();
    clearRealTimeDebounce();
    vectorScoreMapRef.current = null;
    skipNextTextSearchRef.current = false;
    setIsRealTimeSearch(false);
    setIsAiSearchActive(false);
    clearSearchOutcome();

    if (options?.closeDropdowns) {
      setShowSearchHistory(false);
      setShowSuggestions(false);
      setActiveOptionIndex(-1);
    }

    if (options?.addToHistory) {
      const newHistory = [trimmed, ...searchHistory.filter((item) => item !== trimmed)].slice(
        0,
        10,
      );
      setSearchHistory(newHistory);
      try {
        localStorage.setItem(scopedKey('github-stars-search-history'), JSON.stringify(newHistory));
      } catch {
        // Ignore storage write failures so search execution is never blocked.
      }
    }

    hasRealTimeResultsRef.current = false;
    pendingCommittedQueryRef.current = trimmed;
    forceOverrideAiRef.current = true;
    setSearchFilters({ query: trimmed });
    setSearchCommitNonce((prev) => prev + 1);
  };

  // View-UI 部分（实时搜索开关/历史/建议下拉与搜索历史 localStorage）留在 View，
  // 搜索编排（向量 → 关键词，含 HyDE/rerank 与降级路径）在 useSearchActions.aiSearch。
  const handleAISearch = async (rawQuery?: unknown) => {
    const effectiveInput = typeof rawQuery === 'string' ? rawQuery : searchQuery;
    const trimmedQuery = effectiveInput.trim();
    if (!trimmedQuery) return;
    if (!canUseAiSearch) return;

    // Switch to AI search mode and trigger advanced search
    clearRealTimeDebounce();
    setIsRealTimeSearch(false);
    setIsAiSearchActive(true);
    setShowSearchHistory(false);
    setShowSuggestions(false);
    setActiveOptionIndex(-1);

    // Add to search history if not empty and move to top
    const newHistory = [
      trimmedQuery,
      ...searchHistory.filter((item) => item !== trimmedQuery),
    ].slice(0, 10);
    setSearchHistory(newHistory);
    try {
      localStorage.setItem(scopedKey('github-stars-search-history'), JSON.stringify(newHistory));
    } catch {
      // Ignore storage write failures so AI search is never blocked.
    }

    const ranAi = await aiSearch(effectiveInput, applyFilters);
    if (!ranAi) {
      setIsAiSearchActive(false);
    }
  };

  const handleRetryAISearch = async () => {
    const activeQuery = searchQuery.trim() || searchFilters.query.trim();
    if (!activeQuery || !canUseAiSearch) return;

    clearRealTimeDebounce();
    setIsRealTimeSearch(false);
    setIsAiSearchActive(true);
    setShowSearchHistory(false);
    setShowSuggestions(false);
    const ranAi = await aiSearch(activeQuery, applyFilters);
    if (!ranAi) {
      setIsAiSearchActive(false);
    }
  };

  const handleNavigateToAISettings = () => {
    const targetTab = searchOutcome?.status === 'fallback' ? 'vectorSearch' : 'ai';
    try {
      sessionStorage.setItem(PENDING_SETTINGS_TAB_KEY, targetTab);
    } catch {
      // Ignore storage restrictions and still attempt view + event navigation.
    }
    const originView = currentView && currentView !== 'settings' ? currentView : 'repositories';
    setSettingsReturnView?.(originView);
    setCurrentView?.('settings');
    window.dispatchEvent(
      new CustomEvent(NAVIGATE_SETTINGS_TAB_EVENT, { detail: { tab: targetTab } }),
    );
  };

  const handleClearSearch = () => {
    cancelActiveAiSearch();
    clearRealTimeDebounce();
    vectorScoreMapRef.current = null;
    skipNextTextSearchRef.current = false;
    previousStoredQueryRef.current = '';
    pendingCommittedQueryRef.current = '';
    forceOverrideAiRef.current = true;
    setSearchQuery('');
    setIsRealTimeSearch(false);
    setIsAiSearchActive(false);
    clearSearchOutcome();
    setSearchFilters({ query: '' });
    setSearchCommitNonce((prev) => prev + 1);
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    setSearchQuery(value);
    setIsAiSearchActive(false);

    if (searchOutcome) {
      clearSearchOutcome();
    }

    if (!value.trim()) {
      cancelActiveAiSearch();
      clearRealTimeDebounce();
      vectorScoreMapRef.current = null;
      skipNextTextSearchRef.current = false;
      pendingCommittedQueryRef.current = '';
      forceOverrideAiRef.current = true;
      if (searchFilters.query) {
        previousStoredQueryRef.current = '';
        setSearchFilters({ query: '' });
      }
      setSearchCommitNonce((prev) => prev + 1);
    }

    // Keep real-time search armed whenever the input has searchable text.
    // A separate composing flag pauses debounce while IME preedit text is active.
    updateRealTimeSearchState(value);

    // Show search history when input is focused and empty
    if (!value && searchHistory.length > 0) {
      setShowSearchHistory(true);
      setShowSuggestions(false);
    } else if (value && value.length >= 2) {
      // Show suggestions when user types 2+ characters
      setShowSuggestions(true);
      setShowSearchHistory(false);
    } else {
      setShowSearchHistory(false);
      setShowSuggestions(false);
    }
  };

  const handleInputFocus = () => {
    if (!searchQuery && searchHistory.length > 0) {
      setShowSearchHistory(true);
    }
  };

  const handleInputBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    // Reset IME composition state on blur so an interrupted composition never blocks future Enter presses.
    isComposingRef.current = false;
    setIsComposing(false);

    // Keyboard focus moving into the dropdown (relatedTarget) keeps it open;
    // only a genuine blur to elsewhere schedules the delayed hide that lets
    // pointer clicks on items land.
    if (e.relatedTarget instanceof Node && searchDropdownRef.current?.contains(e.relatedTarget)) {
      return;
    }
    // Delay hiding to allow clicking on history/suggestion items
    setTimeout(() => {
      setShowSearchHistory(false);
      setShowSuggestions(false);
    }, 200);
  };

  const handleHistoryItemClick = (historyQuery: string) => {
    setActiveOptionIndex(-1);
    setSearchQuery(historyQuery);
    runUnifiedTextSearch(historyQuery, { closeDropdowns: true });
  };

  const handleSuggestionClick = (suggestion: string) => {
    setActiveOptionIndex(-1);
    setSearchQuery(suggestion);
    runUnifiedTextSearch(suggestion, { addToHistory: true, closeDropdowns: true });
  };

  const clearSearchHistory = () => {
    setActiveOptionIndex(-1);
    setSearchHistory([]);
    localStorage.removeItem(scopedKey('github-stars-search-history'));
    setShowSearchHistory(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing || isComposingRef.current || e.nativeEvent.keyCode === 229) {
      return;
    }

    // Escape first dismisses the open listbox without firing the global
    // "clear search" shortcut; a second Escape (listbox closed) clears the query.
    if (e.key === 'Escape' && isPopupOpen) {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopImmediatePropagation?.();
      setShowSearchHistory(false);
      setShowSuggestions(false);
      setActiveOptionIndex(-1);
      return;
    }

    // Manage active option via aria-activedescendant while keeping DOM focus on the combobox input.
    if (isPopupOpen && activeOptions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveOptionIndex((prev) => (prev < 0 ? 0 : (prev + 1) % activeOptions.length));
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveOptionIndex((prev) =>
          prev < 0
            ? activeOptions.length - 1
            : (prev - 1 + activeOptions.length) % activeOptions.length,
        );
        return;
      }
      if (activeOptionIndex >= 0 && e.key === 'Home') {
        e.preventDefault();
        setActiveOptionIndex(0);
        return;
      }
      if (activeOptionIndex >= 0 && e.key === 'End') {
        e.preventDefault();
        setActiveOptionIndex(activeOptions.length - 1);
        return;
      }
      if (e.key === 'Enter' && activeOptionIndex >= 0 && activeOptionIndex < activeOptions.length) {
        e.preventDefault();
        const selectedOption = activeOptions[activeOptionIndex];
        if (isHistoryVisible) {
          handleHistoryItemClick(selectedOption);
        } else {
          handleSuggestionClick(selectedOption);
        }
        return;
      }
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      const currentValue =
        e.currentTarget instanceof HTMLInputElement ? e.currentTarget.value : searchQuery;
      if (currentValue !== searchQuery) {
        setSearchQuery(currentValue);
      }
      if (e.shiftKey) {
        void handleAISearch(currentValue);
      } else {
        runUnifiedTextSearch(currentValue, { addToHistory: true, closeDropdowns: true });
      }
    }
  };

  const handleLanguageToggle = (language: string) => {
    const newLanguages = searchFilters.languages.includes(language)
      ? searchFilters.languages.filter((l) => l !== language)
      : [...searchFilters.languages, language];
    setSearchFilters({ languages: newLanguages });
  };

  const handleTagToggle = (tag: string) => {
    const newTags = searchFilters.tags.includes(tag)
      ? searchFilters.tags.filter((t) => t !== tag)
      : [...searchFilters.tags, tag];
    setSearchFilters({ tags: newTags });
  };

  const handlePlatformToggle = (platform: string) => {
    const newPlatforms = searchFilters.platforms.includes(platform)
      ? searchFilters.platforms.filter((p) => p !== platform)
      : [...searchFilters.platforms, platform];
    setSearchFilters({ platforms: newPlatforms });
  };

  const handleLicenseToggle = (license: string) => {
    const current = searchFilters.licenses ?? [];
    const newLicenses = current.includes(license)
      ? current.filter((l) => l !== license)
      : [...current, license];
    setSearchFilters({ licenses: newLicenses });
  };

  const handleAdoptionStatusToggle = (status: AdoptionStatus) => {
    const current = searchFilters.adoptionStatuses ?? [];
    const next = current.includes(status)
      ? current.filter((item) => item !== status)
      : [...current, status];
    setSearchFilters({ adoptionStatuses: next });
  };

  const clearFilters = () => {
    cancelActiveAiSearch();
    clearRealTimeDebounce();
    vectorScoreMapRef.current = null;
    skipNextTextSearchRef.current = false;
    previousStoredQueryRef.current = '';
    setSearchQuery('');
    setIsRealTimeSearch(false);
    setIsAiSearchActive(false);
    clearSearchOutcome();
    setSearchFilters(createResetSearchFilters());
    setActiveSmartViewId?.(null);
    hasRealTimeResultsRef.current = false;
    hasFilteredResultsRef.current = false;
    setSearchResults(repositories);
  };

  const activeFiltersCount = countActiveFilters(searchFilters);

  const showAnalyzedChip =
    (statusStats.analyzed > 0 || searchFilters.isAnalyzed === true) &&
    searchFilters.analysisFailed !== true;
  const showNotAnalyzedChip = statusStats.notAnalyzed > 0;
  const showFailedChip =
    (statusStats.failed > 0 || searchFilters.analysisFailed === true) &&
    searchFilters.isAnalyzed !== true;
  const showSubscribedChip = statusStats.subscribed > 0 || searchFilters.isSubscribed === true;
  const showNotSubscribedChip = statusStats.notSubscribed > 0;
  const showEditedChip = statusStats.edited > 0 || searchFilters.isEdited === true;
  const showLockedChip = statusStats.locked > 0 || searchFilters.isCategoryLocked === true;
  const showNotLockedChip = statusStats.notLocked > 0 || searchFilters.isCategoryLocked === false;
  const hasVisibleStatusFilters =
    showAnalyzedChip ||
    showNotAnalyzedChip ||
    showFailedChip ||
    showSubscribedChip ||
    showNotSubscribedChip ||
    showEditedChip ||
    showLockedChip ||
    showNotLockedChip;

  // 平台图标与显示名统一由 platformMeta 模块提供

  const t = useT('app');

  // 同步星标仓库及 list：先确认（警告会覆盖未锁定仓库的分类并加锁），再执行。
  // 'auto'/'stars-only' 入口原无确认，勿加（B8）。
  const handleStarAndListSync = async () => {
    const confirmed = await confirm(
      t('searchBar.sync-starred-repos-lists'),
      t('searchBar.sync-lists-confirm-body'),
      { type: 'warning' },
    );
    if (!confirmed) return;
    await syncStars('stars-and-lists');
  };

  // 全局快捷键支持（Ctrl/Cmd+K、Ctrl/Cmd+Shift+F、/、Escape）
  useSearchShortcuts({
    inputRef: searchInputRef,
    onFocusSearch: () => {
      searchInputRef.current?.focus();
      if (!searchQuery && searchHistory.length > 0) {
        setShowSearchHistory(true);
      }
    },
    onClearSearch: () => {
      handleClearSearch();
      searchInputRef.current?.focus();
    },
    onToggleFilters: () => {
      setShowFilters((prev) => !prev);
    },
  });

  const activeSmartView = useMemo(
    () => smartViews.find((v) => v.id === activeSmartViewId) ?? null,
    [smartViews, activeSmartViewId],
  );
  const canSaveSmartView = Boolean(
    activeFiltersCount > 0 || searchFilters.query.trim() || selectedCategory !== 'all',
  );
  const activeSmartViewModified = Boolean(
    activeSmartView && isSmartViewModified(activeSmartView, searchFilters, selectedCategory),
  );

  const handleCreateSmartView = () => {
    const trimmed = smartViewName.trim();
    if (!trimmed) return;
    const created = createSmartViewRecord({
      name: trimmed,
      icon: smartViewIcon,
      filters: searchFilters,
      categoryId: selectedCategory,
    });
    addSmartView(created);
    setActiveSmartViewId(created.id);
    setSmartViewName('');
    setSaveViewOpen(false);
    toast(t('smartViews.saved-toast', { name: created.name }), 'success');
  };

  const handleUpdateActiveSmartView = () => {
    if (!activeSmartView) return;
    updateSmartView(activeSmartView.id, {
      filters: {
        ...searchFilters,
        tags: [...searchFilters.tags],
        languages: [...searchFilters.languages],
        platforms: [...searchFilters.platforms],
        licenses: [...(searchFilters.licenses ?? [])],
        adoptionStatuses: [...(searchFilters.adoptionStatuses ?? [])],
      },
      categoryId: selectedCategory,
    });
    setSaveViewOpen(false);
    toast(t('smartViews.updated-toast', { name: activeSmartView.name }), 'success');
  };

  const showSearchOutcomeBanner = Boolean(
    searchOutcome &&
    (searchOutcome.status === 'fallback' || searchOutcome.status === 'error') &&
    searchOutcome.reason,
  );
  const isSearchOutcomeError = searchOutcome?.status === 'error';
  const showSearchStatusIndicator = Boolean(
    searchQuery && (isRealTimeSearch || (searchFilters.query && !showSearchOutcomeBanner)),
  );

  const searchHistoryDropdown = isHistoryVisible && (
    <div
      id="search-history-dropdown"
      ref={searchDropdownRef}
      className="popover-styled motion-popover absolute left-0 right-0 top-full z-dropdown mt-1 max-h-60 overflow-y-auto p-1"
    >
      <div className="flex items-center justify-between border-b border-subtle px-2 py-1.5">
        <span id="search-history-listbox-label" className="text-label-sm font-medium text-tertiary">
          {t('searchBar.search-history')}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={clearSearchHistory}
          className="h-control-sm px-1.5 text-label-sm text-tertiary hover:text-foreground"
        >
          {t('searchBar.clear')}
        </Button>
      </div>
      <div
        id="search-history-listbox"
        role="listbox"
        aria-labelledby="search-history-listbox-label"
        onMouseLeave={() => setActiveOptionIndex(-1)}
        className="pt-1"
      >
        {searchHistory.map((historyQuery, index) => {
          const isActive = activeOptionIndex === index;
          return (
            <div
              key={`${historyQuery}-${index}`}
              id={`search-history-option-${index}`}
              role="option"
              aria-selected={isActive}
              data-search-option
              onMouseEnter={() => setActiveOptionIndex(index)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handleHistoryItemClick(historyQuery)}
              className={`flex min-h-row-menu w-full cursor-pointer items-center justify-start gap-2 rounded-md px-2 py-1 text-left text-label font-normal text-foreground hover:bg-fill-hover ${
                isActive ? 'bg-fill-selected' : ''
              }`}
            >
              <Search className="size-3.5 shrink-0 text-tertiary" aria-hidden="true" />
              <span className="truncate">{historyQuery}</span>
            </div>
          );
        })}
      </div>
    </div>
  );

  const searchSuggestionsDropdown = isSuggestionsVisible && (
    <div
      id="search-suggestions-dropdown"
      ref={searchDropdownRef}
      className="popover-styled motion-popover absolute left-0 right-0 top-full z-dropdown mt-1 max-h-60 overflow-y-auto p-1"
    >
      <div className="border-b border-subtle px-2 py-1.5">
        <span
          id="search-suggestions-listbox-label"
          className="text-label-sm font-medium text-tertiary"
        >
          {t('searchBar.search-suggestions')}
        </span>
      </div>
      <div
        id="search-suggestions-listbox"
        role="listbox"
        aria-labelledby="search-suggestions-listbox-label"
        onMouseLeave={() => setActiveOptionIndex(-1)}
        className="pt-1"
      >
        {filteredSuggestions.map((suggestion, index) => {
          const isActive = activeOptionIndex === index;
          return (
            <div
              key={`${suggestion}-${index}`}
              id={`search-suggestion-option-${index}`}
              role="option"
              aria-selected={isActive}
              data-search-option
              onMouseEnter={() => setActiveOptionIndex(index)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => handleSuggestionClick(suggestion)}
              className={`flex min-h-row-menu w-full cursor-pointer items-center justify-start gap-2 rounded-md px-2 py-1 text-left text-label font-normal text-foreground hover:bg-fill-hover ${
                isActive ? 'bg-fill-selected' : ''
              }`}
            >
              <span className="flex size-3.5 items-center justify-center" aria-hidden="true">
                <span className="size-1.5 rounded-full bg-border-strong" />
              </span>
              <span className="truncate">{suggestion}</span>
            </div>
          );
        })}
      </div>
    </div>
  );

  const mobileToolbar = isMobile && (
    <div className="flex flex-col gap-1.5" data-testid="mobile-repositories-toolbar">
      {/* Row 1: Category/Filters Drawer Trigger + Full-Width Search Input */}
      <div className="relative z-toolbar flex items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="md"
          aria-expanded={isMobileDrawerOpen}
          aria-label={
            activeCategoryLabel && hasActiveCategoryFilter
              ? `${t('categorySidebar.categories')}: ${activeCategoryLabel}`
              : t('searchBar.filters')
          }
          onClick={() => {
            if (onOpenMobileDrawer) {
              onOpenMobileDrawer();
            } else {
              setShowFilters((prev) => !prev);
            }
          }}
          className={`h-9 min-h-9 shrink-0 gap-1.5 rounded-md px-2.5 text-label font-medium ${
            hasActiveCategoryFilter || activeFiltersCount > 0
              ? 'bg-accent-tint text-accent-text shadow-[0_0_0_1px_var(--accent-tint-strong)] hover:bg-accent-tint-strong hover:text-accent-text'
              : 'text-secondary hover:text-foreground'
          }`}
        >
          <SlidersHorizontal className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="max-w-[104px] truncate">
            {hasActiveCategoryFilter && activeCategoryLabel
              ? activeCategoryLabel
              : t('searchBar.filters')}
          </span>
          {activeFiltersCount > 0 && (
            <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-xs bg-accent-solid px-1 text-caption text-on-accent tabular-nums">
              {activeFiltersCount}
            </span>
          )}
        </Button>

        <div className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-tertiary"
            aria-hidden="true"
          />
          <Input
            ref={searchInputRef}
            type="text"
            role="combobox"
            aria-autocomplete="list"
            aria-haspopup="listbox"
            aria-label={t('searchBar.search-repositories')}
            aria-expanded={isPopupOpen}
            aria-controls={activeListboxId}
            aria-activedescendant={activeDescendantId}
            placeholder={t('searchBar.search-repositories')}
            value={searchQuery}
            onChange={handleInputChange}
            onKeyDown={handleKeyDown}
            onFocus={handleInputFocus}
            onBlur={handleInputBlur}
            onCompositionStart={handleCompositionStart}
            onCompositionEnd={handleCompositionEnd}
            className="h-9 min-h-9 w-full rounded-md pl-8 pr-8 text-label"
          />
          {searchQuery && (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={handleClearSearch}
                  aria-label={t('searchBar.clear-search')}
                  className="motion-press absolute right-1 top-1/2 -translate-y-1/2 inline-grid size-7 place-items-center rounded-sm text-tertiary hover:bg-fill-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{t('searchBar.clear-search')}</TooltipContent>
            </Tooltip>
          )}
          {searchHistoryDropdown}
          {searchSuggestionsDropdown}
        </div>
      </div>

      {/* Row 2: Sort + Sync + More Overflow Dropdown */}
      <div className="relative z-30 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <SortByDropdown
            value={searchFilters.sortBy}
            onChange={(value) => setSearchFilters({ sortBy: value })}
            triggerClassName="h-9! min-h-9! max-w-[144px]"
          />
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                onClick={() =>
                  setSearchFilters({
                    sortOrder: searchFilters.sortOrder === 'desc' ? 'asc' : 'desc',
                  })
                }
                variant="ghost"
                size="icon"
                aria-label={
                  searchFilters.sortOrder === 'desc'
                    ? t('searchBar.sort-descending')
                    : t('searchBar.sort-ascending')
                }
                className="size-9 min-h-9 min-w-9 shrink-0 rounded-md border border-default bg-sunken text-secondary hover:border-alpha-strong hover:text-foreground"
              >
                {searchFilters.sortOrder === 'desc' ? (
                  <ArrowDown className="size-3.5" aria-hidden="true" />
                ) : (
                  <ArrowUp className="size-3.5" aria-hidden="true" />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {searchFilters.sortOrder === 'desc'
                ? t('searchBar.sort-descending')
                : t('searchBar.sort-ascending')}
            </TooltipContent>
          </Tooltip>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <SyncSplitButton
            isSyncingStars={isSyncingStars}
            starSyncProgress={starSyncProgress}
            onSync={() => {
              void syncStars();
            }}
            onSyncStarsOnly={() => {
              void syncStars('stars-only');
            }}
            onSyncStarsAndLists={() => {
              void handleStarAndListSync();
            }}
            onCancelSync={cancelActiveStarSync}
            heightClassName="h-9 min-h-9"
          />

          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="inline-flex shrink-0">
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      aria-label={repositoryT('repositoryCard.more-actions')}
                      className="size-9 min-h-9 min-w-9 shrink-0 rounded-md text-secondary hover:text-foreground"
                    >
                      <Ellipsis className="size-4" aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                </span>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {repositoryT('repositoryCard.more-actions')}
              </TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end" className="max-h-[70dvh] w-60 overflow-y-auto">
              {canUseAiSearch ? (
                <DropdownMenuItem
                  disabled={isSearching || !searchQuery.trim()}
                  onSelect={() => {
                    void handleAISearch();
                  }}
                >
                  <Bot className="size-4" aria-hidden="true" />
                  <span>
                    {isSearching ? t('searchBar.ai-searching') : t('searchBar.ai-search')}
                  </span>
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem onSelect={handleNavigateToAISettings}>
                  <Bot className="size-4" aria-hidden="true" />
                  <span>{t('searchBar.ai-search')}</span>
                  <AISetupIndicatorDot className="ms-auto" />
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => setShowFilters((prev) => !prev)}>
                <SlidersHorizontal className="size-4" aria-hidden="true" />
                <span className="flex-1">{t('searchBar.filters')}</span>
                {activeFiltersCount > 0 && (
                  <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-xs bg-accent-solid px-1 text-caption text-on-accent tabular-nums">
                    {activeFiltersCount}
                  </span>
                )}
              </DropdownMenuItem>
              {activeFiltersCount > 0 && (
                <DropdownMenuItem onSelect={clearFilters}>
                  <X className="size-4" aria-hidden="true" />
                  <span>{t('searchBar.clear-all')}</span>
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => setBatchStarOpen(true)}>
                <Link2 className="size-4" aria-hidden="true" />
                <span>{repositoryT('batchStar.title')}</span>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={openGlobalChatHistory}>
                <History className="size-4" aria-hidden="true" />
                <span>{t('searchBar.chat-history')}</span>
              </DropdownMenuItem>

              {mobileAnalysisActions && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel>
                    {mobileAnalysisActions.isLoading
                      ? mobileAnalysisActions.isPaused
                        ? repositoryT('repositoryList.paused-v1-v2', {
                            v1: mobileAnalysisActions.progress.current,
                            v2: mobileAnalysisActions.progress.total,
                          })
                        : repositoryT('repositoryList.analyzing-v1-v2', {
                            v1: mobileAnalysisActions.progress.current,
                            v2: mobileAnalysisActions.progress.total,
                          })
                      : repositoryT('repositoryList.ai-analysis')}
                  </DropdownMenuLabel>
                  <DropdownMenuItem
                    disabled={
                      mobileAnalysisActions.isLoading || mobileAnalysisActions.totalCount === 0
                    }
                    onSelect={() => mobileAnalysisActions.onAnalyze(false)}
                  >
                    <Bot className="size-4" aria-hidden="true" />
                    <span>
                      {repositoryT('repositoryList.analyze-all-v1', {
                        v1: mobileAnalysisActions.totalCount,
                      })}
                    </span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={
                      mobileAnalysisActions.isLoading || mobileAnalysisActions.unanalyzedCount === 0
                    }
                    onSelect={() => mobileAnalysisActions.onAnalyze(true)}
                  >
                    <Bot className="size-4" aria-hidden="true" />
                    <span>
                      {repositoryT('repositoryList.analyze-unanalyzed-unanalyzedcount', {
                        unanalyzedCount: mobileAnalysisActions.unanalyzedCount,
                      })}
                    </span>
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={
                      mobileAnalysisActions.isLoading || mobileAnalysisActions.failedCount === 0
                    }
                    onSelect={() => mobileAnalysisActions.onAnalyze(false, true)}
                  >
                    <Bot className="size-4" aria-hidden="true" />
                    <span>
                      {repositoryT('repositoryList.re-analyze-failed-failedcount', {
                        failedCount: mobileAnalysisActions.failedCount,
                      })}
                    </span>
                  </DropdownMenuItem>
                </>
              )}

              {onShowAISummaryChange &&
                (() => {
                  const hasAnalyzedRepos = mobileAnalysisActions?.hasAnalyzedRepos ?? false;
                  const effectiveShowAISummary = hasAnalyzedRepos && showAISummary;
                  return (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuLabel>{repositoryT('repositoryList.display')}</DropdownMenuLabel>
                      <DropdownMenuRadioGroup
                        value={effectiveShowAISummary ? 'ai' : 'original'}
                        onValueChange={(value) => {
                          const nextShowAISummary = value === 'ai';
                          // 无 AI 内容时的 Original 只是派生的有效值，不是用户改选；不要借此清掉用户偏好。
                          if (nextShowAISummary === effectiveShowAISummary) return;
                          if (nextShowAISummary && !hasAnalyzedRepos) return;
                          onShowAISummaryChange(nextShowAISummary);
                        }}
                      >
                        <DropdownMenuRadioItem value="ai" disabled={!hasAnalyzedRepos}>
                          {repositoryT('repositoryList.ai-analysis-2')}
                        </DropdownMenuRadioItem>
                        <DropdownMenuRadioItem value="original">
                          {repositoryT('repositoryList.original')}
                        </DropdownMenuRadioItem>
                      </DropdownMenuRadioGroup>
                    </>
                  );
                })()}

              <DropdownMenuSeparator />
              <DropdownMenuLabel>
                {repositoryT('repositoryList.repository-layout')}
              </DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={repositoryViewMode}
                onValueChange={(value) => {
                  if (value === 'grid' || value === 'list' || value === 'graph') {
                    setRepositoryViewMode?.(value);
                  }
                }}
              >
                <DropdownMenuRadioItem value="grid">
                  <span className="inline-flex items-center gap-2">
                    <LayoutGrid className="size-3.5 text-secondary" aria-hidden="true" />
                    <span>{repositoryT('repositoryList.grid-view')}</span>
                  </span>
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="list">
                  <span className="inline-flex items-center gap-2">
                    <List className="size-3.5 text-secondary" aria-hidden="true" />
                    <span>{repositoryT('repositoryList.list-view')}</span>
                  </span>
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="graph">
                  <span className="inline-flex items-center gap-2">
                    <Network className="size-3.5 text-secondary" aria-hidden="true" />
                    <span>{repositoryT('repositoryList.graph-view')}</span>
                  </span>
                </DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    </div>
  );

  const hasAnalyzedRepos = useMemo(
    () =>
      mobileAnalysisActions?.hasAnalyzedRepos ??
      repositories.some((repo) => repo.analyzed_at && !repo.analysis_failed),
    [mobileAnalysisActions?.hasAnalyzedRepos, repositories],
  );
  const effectiveShowAISummary = hasAnalyzedRepos && showAISummary;

  return (
    <div className={isMobile ? 'flex flex-col gap-1.5' : 'ui-toolbar app-command-panel mb-3!'}>
      {isMobile ? (
        mobileToolbar
      ) : (
        <div
          className="app-command-row relative z-toolbar flex flex-wrap items-center gap-2"
          data-testid="desktop-command-bar"
        >
          {/* Search Input + AI Search */}
          <div className="flex min-w-[260px] flex-1 items-center gap-1.5">
            <div className="relative min-w-0 flex-1">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-tertiary"
                aria-hidden="true"
              />
              <Input
                ref={searchInputRef}
                type="text"
                role="combobox"
                aria-autocomplete="list"
                aria-haspopup="listbox"
                aria-label={t('searchBar.search-repositories')}
                aria-expanded={isPopupOpen}
                aria-controls={activeListboxId}
                aria-activedescendant={activeDescendantId}
                placeholder={repositoryT('searchBar.search-placeholder')}
                value={searchQuery}
                onChange={handleInputChange}
                onKeyDown={handleKeyDown}
                onFocus={handleInputFocus}
                onBlur={handleInputBlur}
                onCompositionStart={handleCompositionStart}
                onCompositionEnd={handleCompositionEnd}
                className="h-control-lg w-full rounded-md pl-8 pr-8 text-label"
              />
              {searchQuery && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={handleClearSearch}
                      aria-label={t('searchBar.clear-search')}
                      className="motion-press absolute right-1 top-1/2 -translate-y-1/2 inline-grid size-6 place-items-center rounded-sm text-tertiary hover:bg-fill-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <X className="size-3.5" aria-hidden="true" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">{t('searchBar.clear-search')}</TooltipContent>
                </Tooltip>
              )}

              {/* Search History Dropdown */}
              {searchHistoryDropdown}

              {/* Search Suggestions Dropdown */}
              {searchSuggestionsDropdown}
            </div>
            <div className="relative flex shrink-0 items-center gap-1">
              {canUseAiSearch ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="inline-flex shrink-0">
                      <Button
                        type="button"
                        onClick={handleAISearch}
                        variant="secondary"
                        size="md"
                        aria-label={
                          isSearching ? t('searchBar.ai-searching') : t('searchBar.ai-search')
                        }
                        disabled={isSearching || !searchQuery.trim()}
                        className={`h-control shrink-0 rounded-md px-2.5 gap-1.5 ${
                          isAiSearchActive || isSearching
                            ? 'bg-accent-tint text-accent-text shadow-[0_0_0_1px_var(--accent-tint-strong)] hover:bg-accent-tint-strong hover:text-accent-text'
                            : ''
                        }`}
                      >
                        <Bot className="size-3.5" aria-hidden="true" />
                        <span>
                          {isSearching ? t('searchBar.ai-searching') : t('searchBar.ai-search')}
                        </span>
                      </Button>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" className="max-w-xs whitespace-normal">
                    {repositoryT('searchBar.ai-search-tooltip')}
                  </TooltipContent>
                </Tooltip>
              ) : (
                <AISetupPopover reason={aiConfigStatus.reason} align="end">
                  <Button
                    type="button"
                    variant="secondary"
                    size="md"
                    aria-label={t('searchBar.ai-search')}
                    className="h-control shrink-0 rounded-md px-2.5 gap-1.5"
                  >
                    <Bot className="size-3.5" aria-hidden="true" />
                    <span>{t('searchBar.ai-search')}</span>
                    <AISetupIndicatorDot />
                  </Button>
                </AISetupPopover>
              )}
              {isSearching && searchPhase && (
                <span className="max-w-[12rem] truncate text-label-sm text-tertiary animate-pulse whitespace-nowrap">
                  {searchPhase}
                </span>
              )}
              <LiveStatusRegion message={isSearching && searchPhase ? searchPhase : ''} />
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t('searchBar.about-ai-search')}
                    className="size-control shrink-0 rounded-md text-tertiary hover:text-foreground"
                  >
                    <CircleAlert className="size-4" aria-hidden="true" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent
                  side="bottom"
                  align="end"
                  className="w-80 max-w-xs whitespace-normal wrap-break-word text-left"
                >
                  <p className="mb-1 font-medium text-foreground">
                    {t('searchBar.about-ai-search-2')}
                  </p>
                  <p className="leading-relaxed text-secondary">
                    {canUseAiSearch || activeAIConfig
                      ? repositoryT('searchBar.ai-search-tooltip')
                      : t('searchBar.fallback-mode-basic-text-search-with-default-sor')}
                  </p>
                </TooltipContent>
              </Tooltip>
            </div>
          </div>

          {/* Filters + Sort + Display + Layout Controls */}
          <div className="app-command-controls relative z-30 flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="md"
              aria-expanded={showFilters}
              aria-controls="advanced-filters-panel"
              onClick={() => setShowFilters(!showFilters)}
              className={`h-control rounded-md px-2.5 gap-1.5 ${
                showFilters || activeFiltersCount > 0
                  ? 'bg-accent-tint text-accent-text shadow-[0_0_0_1px_var(--accent-tint-strong)] hover:bg-accent-tint-strong hover:text-accent-text'
                  : 'text-secondary hover:text-foreground'
              }`}
            >
              <SlidersHorizontal className="size-3.5" aria-hidden="true" />
              <span>{t('searchBar.filters')}</span>
              {activeFiltersCount > 0 && (
                <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-xs bg-accent-solid px-1 text-caption text-on-accent tabular-nums">
                  {activeFiltersCount}
                </span>
              )}
            </Button>

            {activeFiltersCount > 0 && (
              <Button
                type="button"
                variant="ghost"
                size="md"
                onClick={clearFilters}
                className="h-control rounded-md px-2 gap-1 text-tertiary hover:text-foreground"
              >
                <X className="size-3.5" aria-hidden="true" />
                <span>{t('searchBar.clear-all')}</span>
              </Button>
            )}

            {canSaveSmartView && (
              <Popover open={saveViewOpen} onOpenChange={setSaveViewOpen}>
                <PopoverTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="md"
                    className={`h-control rounded-md px-2.5 gap-1.5 ${
                      activeSmartViewModified
                        ? 'border-accent-solid/50 bg-accent-tint/60 text-accent-text hover:bg-accent-tint'
                        : 'text-secondary hover:text-foreground'
                    }`}
                  >
                    <BookmarkPlus className="size-3.5" aria-hidden="true" />
                    <span>
                      {activeSmartViewModified
                        ? t('smartViews.update-or-save-view')
                        : t('smartViews.save-as-view')}
                    </span>
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-80 space-y-3 p-3.5">
                  <div className="space-y-1">
                    <p className="text-label font-semibold text-foreground">
                      {t('smartViews.save-dialog-title')}
                    </p>
                    <p className="text-caption text-secondary">
                      {t('smartViews.save-dialog-hint')}
                    </p>
                  </div>

                  {activeSmartView && activeSmartViewModified && (
                    <div className="flex items-center justify-between gap-2 rounded-md border border-subtle bg-sunken/70 px-2.5 py-2">
                      <span className="truncate text-caption text-secondary">
                        {t('smartViews.active-view-modified', { name: activeSmartView.name })}
                      </span>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={handleUpdateActiveSmartView}
                        className="h-6 shrink-0 gap-1 px-2 text-caption"
                      >
                        <Save className="size-3" aria-hidden="true" />
                        <span>{t('smartViews.update-current')}</span>
                      </Button>
                    </div>
                  )}

                  <div className="space-y-2">
                    <Input
                      type="text"
                      value={smartViewName}
                      onChange={(e) => setSmartViewName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          handleCreateSmartView();
                        }
                      }}
                      placeholder={t('smartViews.name-placeholder')}
                      aria-label={t('smartViews.name-placeholder')}
                      maxLength={48}
                      className="h-control text-label"
                    />
                    <div className="flex flex-wrap gap-1">
                      {SMART_VIEW_ICONS.map((icon) => {
                        const iconLabel = repositoryT(`smartViews.icon-${icon}`);
                        return (
                          <button
                            key={icon}
                            type="button"
                            aria-label={iconLabel}
                            title={iconLabel}
                            aria-pressed={smartViewIcon === icon}
                            onClick={() => setSmartViewIcon(icon)}
                            className={`inline-flex size-7 items-center justify-center rounded-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 ${
                              smartViewIcon === icon
                                ? 'bg-accent-tint text-accent-text ring-1 ring-accent-solid'
                                : 'bg-sunken text-secondary hover:bg-fill-hover hover:text-foreground'
                            }`}
                          >
                            <SmartViewIcon icon={icon} className="size-3.5" />
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setSaveViewOpen(false)}
                    >
                      {t('smartViews.cancel')}
                    </Button>
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      disabled={!smartViewName.trim()}
                      onClick={handleCreateSmartView}
                    >
                      {t('smartViews.save-new')}
                    </Button>
                  </div>
                </PopoverContent>
              </Popover>
            )}

            <SortByDropdown
              value={searchFilters.sortBy}
              onChange={(value) => setSearchFilters({ sortBy: value })}
            />
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  onClick={() =>
                    setSearchFilters({
                      sortOrder: searchFilters.sortOrder === 'desc' ? 'asc' : 'desc',
                    })
                  }
                  variant="ghost"
                  size="icon"
                  aria-label={
                    searchFilters.sortOrder === 'desc'
                      ? t('searchBar.sort-descending')
                      : t('searchBar.sort-ascending')
                  }
                  className="size-control rounded-md border border-default bg-sunken text-secondary hover:border-alpha-strong hover:text-foreground"
                >
                  {searchFilters.sortOrder === 'desc' ? (
                    <ArrowDown className="size-3.5" aria-hidden="true" />
                  ) : (
                    <ArrowUp className="size-3.5" aria-hidden="true" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                {searchFilters.sortOrder === 'desc'
                  ? t('searchBar.sort-descending')
                  : t('searchBar.sort-ascending')}
              </TooltipContent>
            </Tooltip>

            {onShowAISummaryChange && (
              <div
                className="app-segmented-control shrink-0"
                role="group"
                aria-label={repositoryT('repositoryList.display')}
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={!hasAnalyzedRepos}
                  onClick={() => {
                    if (hasAnalyzedRepos && !effectiveShowAISummary) {
                      onShowAISummaryChange(true);
                    }
                  }}
                  aria-pressed={effectiveShowAISummary}
                  title={
                    hasAnalyzedRepos
                      ? repositoryT('repositoryList.show-ai-generated-analysis-summary')
                      : repositoryT('repositoryList.no-ai-analysis-content-available')
                  }
                  className="app-segmented-control-item w-auto! px-2.5! whitespace-nowrap text-label-sm"
                >
                  {repositoryT('searchBar.ai-display-short')}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    if (effectiveShowAISummary) {
                      onShowAISummaryChange(false);
                    }
                  }}
                  aria-pressed={!effectiveShowAISummary}
                  title={repositoryT('repositoryList.show-repository-original-description')}
                  className="app-segmented-control-item w-auto! px-2.5! whitespace-nowrap text-label-sm"
                >
                  {repositoryT('searchBar.original-display-short')}
                </Button>
              </div>
            )}

            <div
              className="app-segmented-control shrink-0"
              role="group"
              aria-label={repositoryT('repositoryList.repository-layout')}
            >
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => setRepositoryViewMode?.('grid')}
                aria-pressed={repositoryViewMode === 'grid'}
                aria-label={repositoryT('repositoryList.grid-view')}
                className="app-segmented-control-item"
                title={repositoryT('repositoryList.grid-view')}
              >
                <LayoutGrid className="size-3.5" aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => setRepositoryViewMode?.('list')}
                aria-pressed={repositoryViewMode === 'list'}
                aria-label={repositoryT('repositoryList.list-view')}
                className="app-segmented-control-item"
                title={repositoryT('repositoryList.list-view')}
              >
                <List className="size-3.5" aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => setRepositoryViewMode?.('graph')}
                aria-pressed={repositoryViewMode === 'graph'}
                aria-label={repositoryT('repositoryList.graph-view')}
                className="app-segmented-control-item"
                title={repositoryT('repositoryList.graph-view')}
                data-testid="repository-view-mode-graph"
              >
                <Network className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Structured AI Search Overview Explanation Bar */}
      {searchExplanation?.overview && (
        <div
          data-testid="search-explanation-bar"
          className="flex flex-col gap-1.5 rounded-md border border-accent-solid/25 bg-accent-tint/40 px-3 py-2 text-label-sm"
        >
          <div
            className={`flex justify-between gap-2 ${
              overviewExpanded ? 'items-start' : 'items-center'
            }`}
          >
            <div
              className={`flex min-w-0 gap-2 ${overviewExpanded ? 'items-start' : 'items-center'}`}
            >
              <Sparkles
                className={`size-3.5 shrink-0 text-accent-text ${overviewExpanded ? 'mt-0.5' : ''}`}
                aria-hidden="true"
              />
              <span className="inline-flex h-5 shrink-0 items-center rounded-xs bg-accent-tint px-1.5 text-caption font-medium text-accent-text">
                {searchExplanation.mode === 'vector'
                  ? t('search:explanation.mode-vector')
                  : searchExplanation.mode === 'ai'
                    ? t('search:explanation.mode-ai')
                    : t('search:explanation.mode-lexical')}
              </span>
              <span
                title={overviewExpanded ? undefined : searchExplanation.overview}
                className={
                  overviewExpanded
                    ? 'whitespace-normal wrap-break-word text-foreground'
                    : 'truncate text-foreground'
                }
              >
                {searchExplanation.overview}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setShowSearchMatchReasons(!showSearchMatchReasons)}
                className="h-6 gap-1 rounded-sm px-2 text-caption text-secondary hover:text-foreground"
              >
                {showSearchMatchReasons ? (
                  <EyeOff className="size-3" aria-hidden="true" />
                ) : (
                  <Eye className="size-3" aria-hidden="true" />
                )}
                <span>
                  {showSearchMatchReasons
                    ? t('search:explanation.hide-reasons')
                    : t('search:explanation.show-reasons')}
                </span>
              </Button>
              <IconTooltipButton
                label={
                  overviewExpanded
                    ? t('search:explanation.collapse')
                    : t('search:explanation.expand')
                }
                aria-expanded={overviewExpanded}
                onClick={() => setOverviewExpanded((prev) => !prev)}
                className="size-6 rounded-sm text-tertiary hover:text-foreground"
              >
                {overviewExpanded ? (
                  <ChevronUp className="size-3.5" aria-hidden="true" />
                ) : (
                  <ChevronDown className="size-3.5" aria-hidden="true" />
                )}
              </IconTooltipButton>
            </div>
          </div>
        </div>
      )}

      {/* Search Fallback / Error Banner */}
      {showSearchOutcomeBanner && searchOutcome?.reason && (
        <Alert
          variant={isSearchOutcomeError ? 'destructive' : 'warning'}
          role={isSearchOutcomeError ? 'alert' : 'status'}
          className="flex flex-wrap items-center justify-between gap-2.5 rounded-md px-3 py-2 text-label-sm sm:flex-nowrap"
        >
          <div className="flex min-w-0 items-center gap-2">
            {isSearchOutcomeError ? (
              <CircleAlert className="size-4 shrink-0 text-destructive" aria-hidden="true" />
            ) : (
              <TriangleAlert className="size-4 shrink-0 text-status-amber" aria-hidden="true" />
            )}
            <span className="truncate sm:whitespace-normal">{searchOutcome.reason}</span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleRetryAISearch}
              disabled={isSearching || !(searchQuery.trim() || searchFilters.query.trim())}
              className={
                isSearchOutcomeError
                  ? 'h-7 gap-1.5 rounded border-destructive/35 bg-destructive/10 px-2.5 text-label-sm text-foreground hover:bg-destructive/20'
                  : 'h-7 gap-1.5 rounded border-warning/35 bg-warning/10 px-2.5 text-label-sm text-foreground hover:bg-warning/20'
              }
            >
              <RefreshCw className="size-3" aria-hidden="true" />
              <span>{t('searchBar.retry-search')}</span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleNavigateToAISettings}
              className={
                isSearchOutcomeError
                  ? 'h-7 px-2 text-label-sm font-medium text-destructive hover:bg-transparent hover:text-destructive hover:underline'
                  : 'h-7 px-2 text-label-sm font-medium text-status-amber hover:bg-transparent hover:text-status-amber hover:underline'
              }
            >
              {t('searchBar.ai-settings')}
            </Button>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={clearSearchOutcome}
                  aria-label={t('searchBar.dismiss-search-notice')}
                  className="size-6 rounded text-secondary hover:bg-fill-hover hover:text-foreground"
                >
                  <X className="size-3.5" aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{t('searchBar.dismiss-search-notice')}</TooltipContent>
            </Tooltip>
          </div>
        </Alert>
      )}

      {/* Search Status Indicator */}
      {showSearchStatusIndicator && (
        <div className="app-command-status flex flex-wrap items-center justify-between gap-2 text-label-sm">
          <div className="flex items-center gap-1.5">
            {isAiSearchActive ? (
              <div className="flex items-center gap-1.5 text-secondary">
                <Bot className="size-3.5 text-tertiary" aria-hidden="true" />
                <span>{repositoryT('searchBar.ai-search-active')}</span>
              </div>
            ) : (
              <div className="flex items-center gap-1.5 text-accent-text">
                <div className="size-1.5 bg-accent-solid rounded-full animate-pulse"></div>
                <span>{repositoryT('searchBar.text-search-active')}</span>
              </div>
            )}
          </div>
          {!isAiSearchActive && (
            <div className="text-tertiary">{repositoryT('searchBar.ai-search-hint')}</div>
          )}
        </div>
      )}

      {batchStarOpen && (
        <ErrorBoundary>
          <Suspense
            fallback={
              <LazyOverlayFallback
                variant="dialog"
                title={t('common:overlayLoading.loading-batch-import')}
                onClose={() => setBatchStarOpen(false)}
              />
            }
          >
            <LazyBatchStarImportDialog isOpen onClose={() => setBatchStarOpen(false)} />
          </Suspense>
        </ErrorBoundary>
      )}

      {/* Advanced Filters */}
      {showFilters && (
        <div
          id="advanced-filters-panel"
          className={`mt-1 grid grid-cols-1 gap-x-5 gap-y-3.5 rounded-lg bg-paper p-3.5 shadow-elev-1 md:grid-cols-2 ${
            isMobile ? 'max-h-[55dvh] overflow-y-auto' : ''
          }`}
        >
          {/* Status Filters */}
          {hasVisibleStatusFilters && (
            <div>
              <h2 className="mb-2 text-label-sm font-medium text-tertiary">
                {t('searchBar.status-filters')}
              </h2>
              <div className="flex flex-wrap gap-1.5">
                {/* 已AI分析 - 仅在存在已分析仓库或当前已选择时显示，且与"分析失败"互斥 */}
                {showAnalyzedChip && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        onClick={() =>
                          setSearchFilters({
                            isAnalyzed: searchFilters.isAnalyzed === true ? undefined : true,
                          })
                        }
                        aria-pressed={searchFilters.isAnalyzed === true}
                        variant="ghost"
                        className={`${filterChipBaseClass} ${
                          searchFilters.isAnalyzed === true
                            ? filterChipActiveClass
                            : filterChipInactiveClass
                        }`}
                      >
                        <CircleCheckBig className="size-3.5" />
                        <span>{t('searchBar.ai-analyzed')}</span>
                        <span className="text-caption text-tertiary tabular-nums">
                          ({statusStats.analyzed})
                        </span>
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top" className="max-w-xs whitespace-normal">
                      {t('searchBar.show-repositories-with-ai-analysis-completed')}
                    </TooltipContent>
                  </Tooltip>
                )}
                {/* 未AI分析 - 仅在存在未分析仓库时显示 */}
                {showNotAnalyzedChip && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        onClick={() =>
                          setSearchFilters({
                            isAnalyzed: searchFilters.isAnalyzed === false ? undefined : false,
                          })
                        }
                        aria-pressed={searchFilters.isAnalyzed === false}
                        variant="ghost"
                        className={`${filterChipBaseClass} ${
                          searchFilters.isAnalyzed === false
                            ? filterChipActiveClass
                            : filterChipInactiveClass
                        }`}
                      >
                        <X className="size-3.5" />
                        <span>{t('searchBar.not-analyzed')}</span>
                        <span className="text-caption text-tertiary tabular-nums">
                          ({statusStats.notAnalyzed})
                        </span>
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top" className="max-w-xs whitespace-normal">
                      {t('searchBar.show-repositories-without-ai-analysis')}
                    </TooltipContent>
                  </Tooltip>
                )}
                {/* 分析失败 - 仅在存在失败仓库或当前已选择时显示，且与"已AI分析"互斥 */}
                {showFailedChip && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        onClick={() =>
                          setSearchFilters({
                            analysisFailed:
                              searchFilters.analysisFailed === true ? undefined : true,
                          })
                        }
                        aria-pressed={searchFilters.analysisFailed === true}
                        variant="ghost"
                        className={`${filterChipBaseClass} ${
                          searchFilters.analysisFailed === true
                            ? filterChipActiveClass
                            : filterChipInactiveClass
                        }`}
                      >
                        <CircleAlert className="size-3.5" />
                        <span>{t('searchBar.analysis-failed')}</span>
                        <span className="text-caption text-tertiary tabular-nums">
                          ({statusStats.failed})
                        </span>
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top" className="max-w-xs whitespace-normal">
                      {t('searchBar.show-repositories-with-failed-ai-analysis')}
                    </TooltipContent>
                  </Tooltip>
                )}
                {/* 已订阅Release - 仅在存在已订阅仓库或当前已选择时显示 */}
                {showSubscribedChip && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        onClick={() =>
                          setSearchFilters({
                            isSubscribed: searchFilters.isSubscribed === true ? undefined : true,
                          })
                        }
                        aria-pressed={searchFilters.isSubscribed === true}
                        variant="ghost"
                        className={`${filterChipBaseClass} ${
                          searchFilters.isSubscribed === true
                            ? filterChipActiveClass
                            : filterChipInactiveClass
                        }`}
                      >
                        <Bell className="size-3.5" />
                        <span>{t('searchBar.subscribed-to-releases')}</span>
                        <span className="text-caption text-tertiary tabular-nums">
                          ({statusStats.subscribed})
                        </span>
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top" className="max-w-xs whitespace-normal">
                      {t('searchBar.show-repositories-subscribed-to-release-notifica')}
                    </TooltipContent>
                  </Tooltip>
                )}
                {/* 未订阅Release - 仅在存在未订阅仓库时显示 */}
                {showNotSubscribedChip && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        onClick={() =>
                          setSearchFilters({
                            isSubscribed: searchFilters.isSubscribed === false ? undefined : false,
                          })
                        }
                        aria-pressed={searchFilters.isSubscribed === false}
                        variant="ghost"
                        className={`${filterChipBaseClass} ${
                          searchFilters.isSubscribed === false
                            ? filterChipActiveClass
                            : filterChipInactiveClass
                        }`}
                      >
                        <BellOff className="size-3.5" />
                        <span>{t('searchBar.not-subscribed-to-releases')}</span>
                        <span className="text-caption text-tertiary tabular-nums">
                          ({statusStats.notSubscribed})
                        </span>
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top" className="max-w-xs whitespace-normal">
                      {t('searchBar.show-repositories-not-subscribed-to-releases')}
                    </TooltipContent>
                  </Tooltip>
                )}
                {/* 已自定义 - 仅在存在已自定义仓库或当前已选择时显示 */}
                {showEditedChip && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        onClick={() =>
                          setSearchFilters({
                            isEdited: searchFilters.isEdited === true ? undefined : true,
                          })
                        }
                        aria-pressed={searchFilters.isEdited === true}
                        variant="ghost"
                        className={`${filterChipBaseClass} ${
                          searchFilters.isEdited === true
                            ? filterChipActiveClass
                            : filterChipInactiveClass
                        }`}
                      >
                        <PenLine className="size-3.5" />
                        <span>{t('searchBar.customized')}</span>
                        <span className="text-caption text-tertiary tabular-nums">
                          ({statusStats.edited})
                        </span>
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top" className="max-w-xs whitespace-normal">
                      {t('searchBar.show-customized-repositories-including-custom-de')}
                    </TooltipContent>
                  </Tooltip>
                )}
                {/* 分类已锁定 - 仅在存在已锁定仓库或当前已选择时显示 */}
                {showLockedChip && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        onClick={() =>
                          setSearchFilters({
                            isCategoryLocked:
                              searchFilters.isCategoryLocked === true ? undefined : true,
                          })
                        }
                        aria-pressed={searchFilters.isCategoryLocked === true}
                        variant="ghost"
                        className={`${filterChipBaseClass} ${
                          searchFilters.isCategoryLocked === true
                            ? filterChipActiveClass
                            : filterChipInactiveClass
                        }`}
                      >
                        <Lock className="size-3.5" />
                        <span>{t('searchBar.category-locked')}</span>
                        <span className="text-caption text-tertiary tabular-nums">
                          ({statusStats.locked})
                        </span>
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top" className="max-w-xs whitespace-normal">
                      {t('searchBar.show-repositories-with-locked-category-won-t-aut')}
                    </TooltipContent>
                  </Tooltip>
                )}
                {/* 分类未锁定 - 仅在存在未锁定仓库或当前已选择时显示 */}
                {showNotLockedChip && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        onClick={() =>
                          setSearchFilters({
                            isCategoryLocked:
                              searchFilters.isCategoryLocked === false ? undefined : false,
                          })
                        }
                        aria-pressed={searchFilters.isCategoryLocked === false}
                        variant="ghost"
                        className={`${filterChipBaseClass} ${
                          searchFilters.isCategoryLocked === false
                            ? filterChipActiveClass
                            : filterChipInactiveClass
                        }`}
                      >
                        <LockOpen className="size-3.5" />
                        <span>{t('searchBar.category-unlocked')}</span>
                        <span className="text-caption text-tertiary tabular-nums">
                          ({statusStats.notLocked})
                        </span>
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top" className="max-w-xs whitespace-normal">
                      {t('searchBar.show-repositories-with-unlocked-category-may-be')}
                    </TooltipContent>
                  </Tooltip>
                )}
              </div>
            </div>
          )}

          {/* Languages */}
          <SearchFacetGroup
            title={t('searchBar.programming-languages')}
            items={availableLanguages}
            selected={searchFilters.languages}
            onToggle={handleLanguageToggle}
            maxShown={12}
            filterPlaceholder={t('searchBar.filter-languages-placeholder')}
            filterAriaLabel={t('searchBar.filter-languages-placeholder')}
            clearFilterAriaLabel={t('searchBar.clear')}
            showAllLabel={(count) => t('searchBar.show-all-count', { count })}
            showLessLabel={t('searchBar.show-less')}
            noMatchesLabel={t('searchBar.no-matching-facets')}
            chipBaseClass={filterTagBaseClass}
            chipActiveClass={filterChipActiveClass}
            chipInactiveClass={filterChipInactiveClass}
          />

          {/* Platforms */}
          {availablePlatforms.length > 0 && (
            <div>
              <h2 className="mb-2 text-label-sm font-medium text-tertiary">
                {t('searchBar.supported-platforms')}
              </h2>
              <div className="flex flex-wrap gap-1.5">
                {availablePlatforms.map((platform) => (
                  <Button
                    key={platform}
                    onClick={() => handlePlatformToggle(platform)}
                    aria-pressed={searchFilters.platforms.includes(platform)}
                    variant="ghost"
                    className={`${filterChipBaseClass} ${
                      searchFilters.platforms.includes(platform)
                        ? filterChipActiveClass
                        : filterChipInactiveClass
                    }`}
                  >
                    {React.createElement(getPlatformIcon(platform), { className: 'size-3.5' })}
                    <span>{getPlatformDisplayName(platform)}</span>
                  </Button>
                ))}
              </div>
            </div>
          )}

          {/* Licenses */}
          {availableLicenses.length > 0 && (
            <div>
              <h2 className="mb-2 text-label-sm font-medium text-tertiary">
                {t('searchBar.license')}
              </h2>
              <div className="flex flex-wrap gap-1.5">
                {availableLicenses.map((license) => (
                  <Button
                    key={license}
                    onClick={() => handleLicenseToggle(license)}
                    aria-pressed={(searchFilters.licenses ?? []).includes(license)}
                    variant="ghost"
                    className={`${filterTagBaseClass} ${
                      (searchFilters.licenses ?? []).includes(license)
                        ? filterChipActiveClass
                        : filterChipInactiveClass
                    }`}
                  >
                    {license === NO_LICENSE_SENTINEL ? t('searchBar.no-license') : license}
                  </Button>
                ))}
              </div>
            </div>
          )}

          {/* Tags */}
          <SearchFacetGroup
            title={t('searchBar.tags')}
            items={availableTags}
            selected={searchFilters.tags}
            onToggle={handleTagToggle}
            maxShown={15}
            filterPlaceholder={t('searchBar.filter-tags-placeholder')}
            filterAriaLabel={t('searchBar.filter-tags-placeholder')}
            clearFilterAriaLabel={t('searchBar.clear')}
            showAllLabel={(count) => t('searchBar.show-all-count', { count })}
            showLessLabel={t('searchBar.show-less')}
            noMatchesLabel={t('searchBar.no-matching-facets')}
            chipBaseClass={filterTagBaseClass}
            chipActiveClass={filterChipActiveClass}
            chipInactiveClass={filterChipInactiveClass}
          />

          {/* Star Range */}
          <div>
            <h2 className="mb-2 text-label-sm font-medium text-tertiary">
              {t('searchBar.star-count-range')}
            </h2>
            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:gap-3">
              <div className="flex items-center gap-2">
                <label htmlFor="minimum-stars" className="text-label text-secondary">
                  {t('searchBar.min')}
                </label>
                <NumberInput
                  id="minimum-stars"
                  value={searchFilters.minStars}
                  onChange={(v) => setSearchFilters({ minStars: v })}
                  min={0}
                  step={1}
                  placeholder="0"
                  allowUndefined
                  className="app-star-range-input h-control w-24 text-label tabular-nums"
                />
              </div>
              <div className="flex items-center gap-2">
                <label htmlFor="maximum-stars" className="text-label text-secondary">
                  {t('searchBar.max')}
                </label>
                <NumberInput
                  id="maximum-stars"
                  value={searchFilters.maxStars}
                  onChange={(v) => setSearchFilters({ maxStars: v })}
                  min={0}
                  step={1}
                  placeholder="∞"
                  allowUndefined
                  className="app-star-range-input h-control w-24 text-label tabular-nums"
                />
              </div>
            </div>
            {searchFilters.minStars !== undefined &&
              searchFilters.maxStars !== undefined &&
              searchFilters.minStars > searchFilters.maxStars && (
                <p className="mt-1.5 flex items-center gap-1 text-caption text-destructive-text">
                  <CircleAlert className="size-3" />
                  {t('searchBar.min-cannot-be-greater-than-max')}
                </p>
              )}
            <div className="mt-2 flex flex-wrap gap-1.5">
              {[
                { label: '1K', value: 1000 },
                { label: '5K', value: 5000 },
                { label: '10K', value: 10000 },
                { label: '50K', value: 50000 },
                { label: '100K', value: 100000 },
              ].map((preset) => (
                <Button
                  key={preset.label}
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setSearchFilters({ minStars: preset.value })}
                  className="h-control-sm rounded-sm bg-fill-hover px-2 text-caption text-secondary tabular-nums transition-colors hover:bg-fill-selected hover:text-foreground"
                >
                  ≥{preset.label}
                </Button>
              ))}
            </div>
          </div>

          {/* Adoption Status Multi-Select Filter */}
          <div>
            <h2 className="mb-2 text-label-sm font-medium text-tertiary">
              {t('repositories:adoption.filter-heading')}
            </h2>
            <div className="flex flex-wrap gap-1.5" data-testid="filter-adoption-statuses">
              {ADOPTION_STATUSES.map((statusOption) => {
                const isSelected = (searchFilters.adoptionStatuses ?? []).includes(statusOption);
                const meta = ADOPTION_STATUS_META[statusOption];
                return (
                  <Button
                    key={statusOption}
                    type="button"
                    onClick={() => handleAdoptionStatusToggle(statusOption)}
                    aria-pressed={isSelected}
                    variant="ghost"
                    data-testid={`filter-adoption-${statusOption}`}
                    className={`${filterChipBaseClass} ${
                      isSelected ? filterChipActiveClass : filterChipInactiveClass
                    }`}
                  >
                    <span
                      className={`size-2 shrink-0 rounded-full ${meta.dotClassName}`}
                      aria-hidden="true"
                    />
                    <span>{t(`repositories:adoption.status-${statusOption}`)}</span>
                  </Button>
                );
              })}
            </div>
          </div>

          {/* Repository Health 客观事实过滤（见 src/utils/repositoryHealth.ts）。
              这里刻意不放「健康 / 不健康」之类主观筛选，只按可验证事实过滤。 */}
          <div>
            <h2 className="mb-2 text-label-sm font-medium text-tertiary">
              {t('searchBar.repository-health-facts')}
            </h2>
            <div className="flex flex-wrap gap-1.5">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    onClick={() =>
                      setSearchFilters({
                        healthArchived: searchFilters.healthArchived === true ? undefined : true,
                      })
                    }
                    aria-pressed={searchFilters.healthArchived === true}
                    variant="ghost"
                    className={`${filterChipBaseClass} ${
                      searchFilters.healthArchived === true
                        ? filterChipActiveClass
                        : filterChipInactiveClass
                    }`}
                  >
                    <Archive className="size-3.5" />
                    <span>{t('searchBar.archived')}</span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" className="max-w-xs whitespace-normal">
                  {t('searchBar.show-only-archived-repositories')}
                </TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    onClick={() =>
                      setSearchFilters({
                        healthRecentActivity:
                          searchFilters.healthRecentActivity === true ? undefined : true,
                      })
                    }
                    aria-pressed={searchFilters.healthRecentActivity === true}
                    variant="ghost"
                    className={`${filterChipBaseClass} ${
                      searchFilters.healthRecentActivity === true
                        ? filterChipActiveClass
                        : filterChipInactiveClass
                    }`}
                  >
                    <Clock className="size-3.5" />
                    <span>{t('searchBar.pushed-in-12-months')}</span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" className="max-w-xs whitespace-normal">
                  {t('searchBar.show-only-repositories-pushed-within-the-last-12')}
                </TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    onClick={() =>
                      setSearchFilters({
                        healthHasLicense:
                          searchFilters.healthHasLicense === false ? undefined : false,
                      })
                    }
                    aria-pressed={searchFilters.healthHasLicense === false}
                    variant="ghost"
                    className={`${filterChipBaseClass} ${
                      searchFilters.healthHasLicense === false
                        ? filterChipActiveClass
                        : filterChipInactiveClass
                    }`}
                  >
                    <CircleAlert className="size-3.5" />
                    <span>{t('searchBar.no-declared-license')}</span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="top" className="max-w-xs whitespace-normal">
                  {t('searchBar.show-only-repositories-without-a-declared-licens')}
                </TooltipContent>
              </Tooltip>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
