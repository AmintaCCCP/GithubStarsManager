import { ensureDeferredTierLoaded } from '../i18n';
import { useT } from '../i18n/useT';
import React, { useState, useRef, useEffect, useLayoutEffect, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';
import { Info, Link2, ListChecks, RefreshCw, SearchX, Star, X } from 'lucide-react';
import { AIAnalysisInlineProgressBar } from './AIAnalysisInlineProgressBar';
import { RepositoryCard } from './RepositoryCard';
import { SimilarViewBanner } from './SimilarViewBanner';
import type { RestoreConfig } from './BulkRestoreModal';
import { ErrorBoundary } from './ErrorBoundary';
import { useAIConfigStatus } from '../hooks/useAIConfigStatus';
import { cn } from '../lib/utils';

import { ADOPTION_STATUSES, Repository, type AdoptionStatus } from '../types';
import { buildVersionEvolutionMap } from '../utils/repositoryHealth';
import { useAppStore, getOrderedCategories } from '../store/useAppStore';
import { filterRepositoriesByCategory } from '../utils/categoryUtils';
import { isArchivedRepository } from '../utils/repositoryHealth';
import { isActiveStarredRepository } from '../features/repositories/application/starAnalytics';
import { resolveSmartViewCategoryId } from '../features/repositories/application/smartViews';
import {
  buildCommandSessionIdentity,
  consumePendingCommandAction,
  subscribePendingCommandAction,
} from '../features/command-palette/application/pendingCommandQueue';
import {
  createResetSearchFilters,
  hasActiveQueryOrFilters,
  SEARCH_FILTERS_RESET_EVENT,
  sortRepositories,
} from '../utils/repoSearch';
import { useRepositoryAnalysisJob } from '../features/repositories/hooks/useRepositoryAnalysisJob';
import { useAIAnalysisJobs } from '../hooks/aiAnalysisJobController';
import { useBulkRepositoryActions } from '../features/repositories/hooks/useBulkRepositoryActions';
import {
  useSearchActions,
  cancelActiveAiSearch,
} from '../features/repositories/hooks/useSearchActions';
import {
  useSimilarRepositorySearch,
  cancelActiveSimilarSearch,
} from '../features/repositories/hooks/useSimilarRepositorySearch';
import { useLocalWorkspaceAutoInit } from '../features/repositories/hooks/useLocalWorkspacePlugin';
import { LocalWorkspaceConfigModal } from '../features/repositories/components/LocalWorkspaceConfigModal';
import { useDialog } from '../hooks/useDialog';
import { useIsMobile } from '../hooks/useIsMobile';
import { useKeepAliveViewActive } from '../hooks/useKeepAliveViewActive';
import { useSafeWindowVirtualizer } from '../hooks/useSafeWindowVirtualizer';
import { useViewportMetrics } from '../hooks/useViewportMetrics';
import { Button } from './ui/button';
import { InlineErrorState } from './ui/inline-error-state';
import { LazyOverlayFallback } from './ui/lazy-overlay-fallback';
import { LiveStatusRegion, useProgressMilestoneAnnouncement } from './ui/live-status-region';
import { SimilarRepositoriesSkeleton } from './ui/skeleton';

const loadDeferredLocaleForActiveLanguage = () => {
  const activeLanguage =
    typeof useAppStore.getState === 'function' ? useAppStore.getState()?.language : undefined;
  return ensureDeferredTierLoaded(activeLanguage).catch(() => undefined);
};

const LazyRepositoryChatSheet = React.lazy(() =>
  Promise.all([import('./RepositoryChatSheet'), loadDeferredLocaleForActiveLanguage()]).then(
    ([module]) => ({ default: module.default }),
  ),
);

const LazyGlobalChatHistorySheet = React.lazy(() =>
  Promise.all([import('./GlobalChatHistorySheet'), loadDeferredLocaleForActiveLanguage()]).then(
    ([module]) => ({ default: module.GlobalChatHistorySheet }),
  ),
);

const LazyBulkActionToolbar = React.lazy(() =>
  import('./BulkActionToolbar').then((module) => ({ default: module.BulkActionToolbar })),
);

const LazyBulkCategorizeModal = React.lazy(() =>
  import('./BulkCategorizeModal').then((module) => ({ default: module.BulkCategorizeModal })),
);

const LazyBulkRestoreModal = React.lazy(() =>
  import('./BulkRestoreModal').then((module) => ({ default: module.BulkRestoreModal })),
);

const LazyBatchStarImportDialog = React.lazy(() =>
  import('./BatchStarImportDialog').then((module) => ({ default: module.BatchStarImportDialog })),
);

const LazyRepositoryCompareSheet = React.lazy(() =>
  import('./RepositoryCompareSheet').then((module) => ({ default: module.RepositoryCompareSheet })),
);

const LazyRepositoryGraphView = React.lazy(() =>
  import('../features/repositories/components/RepositoryGraphView').then((module) => ({
    default: module.RepositoryGraphView,
  })),
);

const LazyAiBatchReviewSheet = React.lazy(() =>
  import('./AiBatchReviewSheet').then((module) => ({ default: module.AiBatchReviewSheet })),
);

export interface MobileRepositoryAnalysisActions {
  totalCount: number;
  unanalyzedCount: number;
  failedCount: number;
  hasAnalyzedRepos: boolean;
  isLoading: boolean;
  isPaused?: boolean;
  progress: { current: number; total: number };
  aiConfigStatus?: ReturnType<typeof useAIConfigStatus>;
  onAnalyze: (
    onlyUnanalyzed: boolean,
    onlyFailed?: boolean,
    applyMode?: 'direct' | 'review',
  ) => void;
}

const GRID_MIN_CARD_WIDTH_REM = 18;
const GRID_CARD_GAP_REM = 0.75;
const MOBILE_SINGLE_COLUMN_MAX_WIDTH = 639;
const ESTIMATED_GRID_ROW_HEIGHT = 260;
const ESTIMATED_LIST_ROW_HEIGHT = 120;
const GRID_ROW_OVERSCAN = 2;
const LIST_ROW_OVERSCAN = 5;

const computeGridColumns = (
  containerWidth: number,
  viewportWidth: number,
  rootFontSize: number,
): number => {
  if (viewportWidth > 0 && viewportWidth <= MOBILE_SINGLE_COLUMN_MAX_WIDTH) {
    return 1;
  }
  const minTrackPx = GRID_MIN_CARD_WIDTH_REM * rootFontSize;
  const gapPx = GRID_CARD_GAP_REM * rootFontSize;
  const effectiveWidth =
    containerWidth > 0
      ? containerWidth
      : viewportWidth > 0
        ? Math.max(viewportWidth - 280, minTrackPx)
        : 960;
  return Math.max(1, Math.floor((effectiveWidth + gapPx) / (minTrackPx + gapPx)));
};

interface RepositoryListProps {
  repositories: Repository[];
  selectedCategory: string;
  isCategoryFiltered?: boolean;
  isPreSorted?: boolean;
  showAISummary?: boolean;
  onShowAISummaryChange?: (value: boolean) => void;
  onMobileAnalysisActionsChange?: (actions: MobileRepositoryAnalysisActions) => void;
}

export const RepositoryList: React.FC<RepositoryListProps> = ({
  repositories,
  selectedCategory,
  isCategoryFiltered = false,
  isPreSorted = false,
  showAISummary: controlledShowAISummary,
  onShowAISummaryChange,
  onMobileAnalysisActionsChange,
}) => {
  const isViewActive = useKeepAliveViewActive();
  const {
    storeRepositories = [],
    releases = [],
    user,
    language,
    customCategories,
    categoryOrder,
    hiddenDefaultCategoryIds,
    defaultCategoryOverrides,
    categoryMatchMode,
    searchFilters,
    setSearchFilters,
    setSearchResults,
    smartViews,
    activeSmartViewId,
    setActiveSmartViewId,
    updateSmartView,
    resetSearchFiltersAndSmartView,
    similarView,
    resetSimilarView,
    repositoryViewMode,
    setRepositoryViewMode,
    setSelectedCategory,
    isSyncingStars,
    syncMode,
    setSyncMode,
    searchMatchReasons,
    showSearchMatchReasons,
    aiBatchReviewOpen,
  } = useAppStore(
    useShallow((state) => ({
      storeRepositories: state.repositories,
      releases: state.releases,
      user: state.user,
      language: state.language,
      customCategories: state.customCategories,
      categoryOrder: state.categoryOrder,
      hiddenDefaultCategoryIds: state.hiddenDefaultCategoryIds,
      defaultCategoryOverrides: state.defaultCategoryOverrides,
      categoryMatchMode: state.categoryMatchMode,
      searchFilters: state.searchFilters,
      setSearchFilters: state.setSearchFilters,
      setSearchResults: state.setSearchResults,
      smartViews: state.smartViews,
      activeSmartViewId: state.activeSmartViewId,
      setActiveSmartViewId: state.setActiveSmartViewId,
      updateSmartView: state.updateSmartView,
      resetSearchFiltersAndSmartView: state.resetSearchFiltersAndSmartView,
      similarView: state.similarView,
      resetSimilarView: state.resetSimilarView,
      repositoryViewMode: state.repositoryViewMode,
      setRepositoryViewMode: state.setRepositoryViewMode,
      setSelectedCategory: state.setSelectedCategory,
      isSyncingStars: state.isSyncingStars,
      syncMode: state.syncMode,
      setSyncMode: state.setSyncMode,
      searchMatchReasons: state.searchMatchReasons,
      showSearchMatchReasons: state.showSearchMatchReasons,
      aiBatchReviewOpen: state.aiBatchReviewOpen,
    })),
  );
  const fallbackAIConfigStatus = useAIConfigStatus();
  const { syncStars } = useSearchActions();
  const { findSimilarRepository } = useSimilarRepositorySearch();
  useLocalWorkspaceAutoInit();
  const [batchStarOpen, setBatchStarOpen] = useState(false);

  const similarViewStatus = similarView?.active ? (similarView.status ?? 'ready') : null;
  const handleResetSimilarView = useCallback(() => {
    cancelActiveSimilarSearch();
    resetSimilarView();
  }, [resetSimilarView]);
  const handleRetrySimilarView = useCallback(() => {
    if (!similarView?.anchorRepo) return;
    void findSimilarRepository(similarView.anchorRepo);
  }, [findSimilarRepository, similarView?.anchorRepo]);

  // 空状态的"清除搜索和筛选"出口：与 SearchBar 共享同一套筛选判定与重置逻辑，
  // 清除查询词、所有健康标志、筛选条件与智能视图选中态，并通知 SearchBar 同步清空本地输入框。
  const clearAllFilters = useCallback(() => {
    cancelActiveAiSearch();
    if (typeof resetSearchFiltersAndSmartView === 'function') {
      resetSearchFiltersAndSmartView();
    } else {
      setSearchFilters(createResetSearchFilters());
      setActiveSmartViewId?.(null);
      setSearchResults?.(storeRepositories);
    }
    window.dispatchEvent(new CustomEvent(SEARCH_FILTERS_RESET_EVENT));
  }, [
    resetSearchFiltersAndSmartView,
    setActiveSmartViewId,
    setSearchFilters,
    setSearchResults,
    storeRepositories,
  ]);

  const hasActiveFiltersOrQuery = useMemo(
    () => hasActiveQueryOrFilters(searchFilters),
    [searchFilters],
  );

  const { toast } = useDialog();
  const isMobile = useIsMobile();

  const showAISummary = controlledShowAISummary ?? true;
  void onShowAISummaryChange;
  const [disableCardAnimations, setDisableCardAnimations] = useState(false);
  const previousCategoryRef = useRef(selectedCategory);
  const savedScrollYRef = useRef<number | null>(null);
  const restoreScrollFrameRef = useRef<number | null>(null);

  // 批量选择状态
  const [selectedRepoIds, setSelectedRepoIds] = useState<Set<number>>(new Set());
  const [showBulkToolbar, setShowBulkToolbar] = useState(false);
  const [showCategorizeModal, setShowCategorizeModal] = useState(false);
  const [showRestoreModal, setShowRestoreModal] = useState(false);
  const [compareRepositories, setCompareRepositories] = useState<Repository[] | null>(null);
  const [isExitingSelection, setIsExitingSelection] = useState(false);
  const [prunedSelectionCount, setPrunedSelectionCount] = useState(0);
  const [bulkExecutionSnapshot, setBulkExecutionSnapshot] = useState<Repository[] | null>(null);
  const selectionExitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prunedNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isBulkActionRunningRef = useRef(false);
  const [activeChatRepository, setActiveChatRepository] = useState<Repository | null>(null);
  const activeChatTriggerRef = useRef<HTMLElement | null>(null);
  // 全局问答历史（S4 入口）：抽屉 + 从历史进入单仓会话的目标会话。
  const [globalHistoryOpen, setGlobalHistoryOpen] = useState(false);
  const [globalChatSessionId, setGlobalChatSessionId] = useState<string | null>(null);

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
  const analysisJob = useRepositoryAnalysisJob({ allCategories });
  const { repositories: repositoryAnalysisSnapshot } = useAIAnalysisJobs();
  const bulkActions = useBulkRepositoryActions({ allCategories });
  const isLoading = analysisJob.isRunning;
  const { isPaused, progress: analysisProgress } = analysisJob;

  const filteredRepositories = useMemo(() => {
    const activeRepos = repositories.filter(isActiveStarredRepository);
    const categoryRepositories =
      isCategoryFiltered || selectedCategory === 'all'
        ? activeRepos
        : (() => {
            const selectedCategoryObj = allCategories.find((cat) => cat.id === selectedCategory);
            return selectedCategoryObj
              ? filterRepositoriesByCategory(activeRepos, selectedCategoryObj, categoryMatchMode)
              : activeRepos;
          })();
    // Similar results arrive pre-ranked by the vector worker's cosine score.
    // Do not let the normal list preference (stars/updated/name) overwrite that
    // relevance ordering after the card action has entered similar-view mode.
    if (similarView?.active) return categoryRepositories;
    if (searchFilters.query) return categoryRepositories;
    if (isPreSorted) return categoryRepositories;
    return sortRepositories(categoryRepositories, searchFilters.sortBy, searchFilters.sortOrder);
  }, [
    repositories,
    selectedCategory,
    allCategories,
    categoryMatchMode,
    isCategoryFiltered,
    searchFilters.query,
    searchFilters.sortBy,
    searchFilters.sortOrder,
    similarView?.active,
    isPreSorted,
  ]);

  // 根据当前筛选的仓库中是否有AI分析内容来派生有效显示模式（不覆写用户偏好）
  const hasAnalyzedRepos = useMemo(
    () => filteredRepositories.some((repo) => repo.analyzed_at && !repo.analysis_failed),
    [filteredRepositories],
  );
  const effectiveShowAISummary = hasAnalyzedRepos && showAISummary;

  const { rootFontSize, viewportWidth } = useViewportMetrics();
  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [scrollMargin, setScrollMargin] = useState(0);

  const columns =
    repositoryViewMode === 'list'
      ? 1
      : computeGridColumns(containerWidth, viewportWidth, rootFontSize);
  const gridGapPx = Math.round(GRID_CARD_GAP_REM * rootFontSize);
  const rowCount =
    repositoryViewMode === 'list'
      ? filteredRepositories.length
      : Math.ceil(filteredRepositories.length / columns);

  const estimateRowSize = useCallback(
    () => (repositoryViewMode === 'list' ? ESTIMATED_LIST_ROW_HEIGHT : ESTIMATED_GRID_ROW_HEIGHT),
    [repositoryViewMode],
  );

  const getRowKey = useCallback(
    (index: number) => {
      if (repositoryViewMode === 'list') {
        return filteredRepositories[index]?.id ?? index;
      }
      const rowStart = index * columns;
      const rowIds = filteredRepositories
        .slice(rowStart, rowStart + columns)
        .map((repo) => repo.id)
        .join('-');
      return `grid-${columns}-${rowIds}`;
    },
    [repositoryViewMode, filteredRepositories, columns],
  );

  const virtualizer = useSafeWindowVirtualizer({
    count: rowCount,
    estimateSize: estimateRowSize,
    getItemKey: getRowKey,
    overscan: repositoryViewMode === 'list' ? LIST_ROW_OVERSCAN : GRID_ROW_OVERSCAN,
    gap: repositoryViewMode === 'grid' ? gridGapPx : 0,
    scrollMargin,
  });

  const virtualRows = virtualizer.getVirtualItems();

  const visibleRepoIdSet = useMemo(
    () => new Set(filteredRepositories.map((repo) => repo.id)),
    [filteredRepositories],
  );
  const visibleRepoIdSetRef = useRef(visibleRepoIdSet);
  visibleRepoIdSetRef.current = visibleRepoIdSet;

  // 派生选中的仓库数组，统一用于计数与传递
  const selectedRepositories = useMemo(
    () => filteredRepositories.filter((repo) => selectedRepoIds.has(repo.id)),
    [filteredRepositories, selectedRepoIds],
  );
  const isBulkActionRunning = bulkExecutionSnapshot !== null;
  const activeBulkRepositories = bulkExecutionSnapshot ?? selectedRepositories;
  const allSelectedArchived = useMemo(
    () =>
      activeBulkRepositories.length > 0 &&
      activeBulkRepositories.every((repo) => isArchivedRepository(repo) === true),
    [activeBulkRepositories],
  );

  const dismissPrunedNotice = useCallback(() => {
    if (prunedNoticeTimerRef.current !== null) {
      clearTimeout(prunedNoticeTimerRef.current);
      prunedNoticeTimerRef.current = null;
    }
    setPrunedSelectionCount(0);
  }, []);

  // 视图变化时自动裁剪不在当前可见列表中的选中项；若有效选中归零则同步关闭工具栏和弹窗
  useEffect(() => {
    if (isBulkActionRunningRef.current || isBulkActionRunning || bulkActions.isUnstarring) {
      return;
    }

    if (selectedRepoIds.size === 0) {
      if (
        filteredRepositories.length === 0 &&
        (showBulkToolbar || showCategorizeModal || showRestoreModal || isExitingSelection)
      ) {
        if (selectionExitTimerRef.current !== null) {
          clearTimeout(selectionExitTimerRef.current);
          selectionExitTimerRef.current = null;
        }
        setShowBulkToolbar(false);
        setShowCategorizeModal(false);
        setShowRestoreModal(false);
        setIsExitingSelection(false);
        dismissPrunedNotice();
      }
      return;
    }

    let removedCount = 0;
    for (const id of selectedRepoIds) {
      if (!visibleRepoIdSet.has(id)) {
        removedCount += 1;
      }
    }

    if (removedCount === 0) {
      return;
    }

    const nextSelected = new Set<number>();
    for (const id of selectedRepoIds) {
      if (visibleRepoIdSet.has(id)) {
        nextSelected.add(id);
      }
    }

    if (nextSelected.size === 0 || isExitingSelection) {
      if (selectionExitTimerRef.current !== null) {
        clearTimeout(selectionExitTimerRef.current);
        selectionExitTimerRef.current = null;
      }
      setSelectedRepoIds(new Set());
      setShowBulkToolbar(false);
      setShowCategorizeModal(false);
      setShowRestoreModal(false);
      setIsExitingSelection(false);
      dismissPrunedNotice();
    } else {
      setSelectedRepoIds(nextSelected);
      setPrunedSelectionCount(removedCount);
      if (prunedNoticeTimerRef.current !== null) {
        clearTimeout(prunedNoticeTimerRef.current);
      }
      prunedNoticeTimerRef.current = setTimeout(() => {
        prunedNoticeTimerRef.current = null;
        setPrunedSelectionCount(0);
      }, 5000);
    }
  }, [
    visibleRepoIdSet,
    filteredRepositories.length,
    selectedRepoIds,
    showBulkToolbar,
    showCategorizeModal,
    showRestoreModal,
    isExitingSelection,
    isBulkActionRunning,
    bulkActions.isUnstarring,
    dismissPrunedNotice,
  ]);

  // 使用 useMemo 缓存统计计数，避免每次渲染重新计算
  const repositoryStats = useMemo(() => {
    let unanalyzedCount = 0;
    let analyzedCount = 0;
    let failedCount = 0;

    for (const repo of filteredRepositories) {
      if (repo.analysis_failed) {
        failedCount++;
      } else if (repo.analyzed_at) {
        analyzedCount++;
      } else {
        unanalyzedCount++;
      }
    }

    return { unanalyzedCount, analyzedCount, failedCount };
  }, [filteredRepositories]);

  const hasFilteredRepositories = filteredRepositories.length > 0;

  useEffect(() => {
    if (!isViewActive) return;
    const node = listContainerRef.current;
    if (!node) return;
    const updateWidth = () => {
      const nextWidth = node.clientWidth;
      setContainerWidth((prev) => (prev === nextWidth ? prev : nextWidth));
    };
    updateWidth();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(updateWidth);
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasFilteredRepositories, repositoryViewMode, isViewActive]);

  useLayoutEffect(() => {
    if (!isViewActive) return;
    const node = listContainerRef.current;
    if (!node) return;
    const nextMargin = Math.max(0, Math.round(node.getBoundingClientRect().top + window.scrollY));
    setScrollMargin((prev) => (prev === nextMargin ? prev : nextMargin));
  }, [
    viewportWidth,
    repositoryViewMode,
    similarView?.active,
    isLoading,
    isMobile,
    filteredRepositories.length,
    isViewActive,
  ]);

  useEffect(() => {
    if (!isViewActive) return;
    virtualizer.measure();
  }, [virtualizer, repositoryViewMode, columns, effectiveShowAISummary, isViewActive]);

  useEffect(() => {
    if (!isViewActive) return;
    if (previousCategoryRef.current !== selectedCategory) {
      window.scrollTo({ top: 0, behavior: 'auto' });
      previousCategoryRef.current = selectedCategory;
    }
  }, [selectedCategory, isViewActive]);

  useEffect(() => {
    if (!isViewActive) return;
    const handleSyncVisualState = (event: Event) => {
      const customEvent = event as CustomEvent<{ isSyncing?: boolean }>;
      const isSyncing = !!customEvent.detail?.isSyncing;
      setDisableCardAnimations(isSyncing);

      if (isSyncing) {
        savedScrollYRef.current = window.scrollY;
        if (restoreScrollFrameRef.current !== null) {
          cancelAnimationFrame(restoreScrollFrameRef.current);
          restoreScrollFrameRef.current = null;
        }
        return;
      }

      const targetScrollY = savedScrollYRef.current;
      if (targetScrollY === null) return;

      restoreScrollFrameRef.current = window.requestAnimationFrame(() => {
        restoreScrollFrameRef.current = window.requestAnimationFrame(() => {
          window.scrollTo({ top: targetScrollY, behavior: 'auto' });
          restoreScrollFrameRef.current = null;
          savedScrollYRef.current = null;
        });
      });
    };

    window.addEventListener(
      'gsm:repository-sync-visual-state',
      handleSyncVisualState as EventListener,
    );
    return () => {
      if (restoreScrollFrameRef.current !== null) {
        cancelAnimationFrame(restoreScrollFrameRef.current);
        restoreScrollFrameRef.current = null;
      }
      savedScrollYRef.current = null;
      window.removeEventListener(
        'gsm:repository-sync-visual-state',
        handleSyncVisualState as EventListener,
      );
    };
  }, [isViewActive]);

  const t = useT('repositories');

  const [dismissedFallbackSmartViewId, setDismissedFallbackSmartViewId] = useState<string | null>(
    null,
  );
  const activeSmartView = useMemo(
    () =>
      activeSmartViewId ? (smartViews ?? []).find((v) => v.id === activeSmartViewId) : undefined,
    [activeSmartViewId, smartViews],
  );
  const showSmartViewCategoryFallbackBanner = Boolean(
    activeSmartView &&
    dismissedFallbackSmartViewId !== activeSmartView.id &&
    resolveSmartViewCategoryId(activeSmartView.categoryId, allCategories).isFallback,
  );
  const handlePersistSmartViewCategoryFallback = useCallback(() => {
    if (!activeSmartView) return;
    updateSmartView?.(activeSmartView.id, { categoryId: 'all' });
    setSelectedCategory?.('all');
    setDismissedFallbackSmartViewId(activeSmartView.id);
    toast(t('smartViews.fallback-updated-toast', { name: activeSmartView.name }), 'success');
  }, [activeSmartView, setSelectedCategory, t, toast, updateSmartView]);

  const smartViewFallbackBanner =
    showSmartViewCategoryFallbackBanner && activeSmartView ? (
      <div
        role="status"
        data-testid="smart-view-category-fallback-banner"
        className="mb-3 flex items-center justify-between gap-3 rounded-lg border border-sky-200/80 bg-sky-50/80 px-3.5 py-2 text-label-sm text-sky-900 dark:border-sky-500/30 dark:bg-sky-950/40 dark:text-sky-200"
      >
        <div className="flex min-w-0 items-center gap-2">
          <Info className="size-4 shrink-0 text-sky-600 dark:text-sky-400" aria-hidden="true" />
          <span className="truncate">
            {t('smartViews.category-fallback-banner', {
              count: filteredRepositories.length,
            })}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handlePersistSmartViewCategoryFallback}
            data-testid="smart-view-fallback-update-btn"
            className="h-7 border-sky-300/80 bg-raised px-2.5 text-caption font-medium text-foreground hover:bg-fill-hover dark:border-sky-500/40"
          >
            {t('smartViews.update-current-view')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={() => setDismissedFallbackSmartViewId(activeSmartView.id)}
            aria-label={t('bulkActionToolbar.dismiss-notice')}
            data-testid="smart-view-fallback-dismiss-btn"
            className="size-7 text-sky-700 hover:bg-sky-100 hover:text-sky-900 dark:text-sky-300 dark:hover:bg-sky-900/50"
          >
            <X className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </div>
    ) : null;

  const analysisProgressAnnouncement = useProgressMilestoneAnnouncement({
    active: isLoading && analysisProgress.total > 0,
    current: analysisProgress.current,
    total: analysisProgress.total,
    phase: isPaused ? t('repositoryList.analysis-paused') : t('repositoryList.ai-analysis'),
    formatMessage: ({ current, total, percent, phase }) =>
      `${phase || t('repositoryList.ai-analysis')} ${current}/${total} (${percent}%)`,
  });

  const repositoryCountAnnouncement = useMemo(() => {
    const filteredCount = filteredRepositories.length;
    const totalCount = storeRepositories.length;
    if (filteredCount === 0) {
      if (totalCount === 0) return '';
      return `${t('repositoryList.no-repositories-found')} ${t('repositoryList.filtered-from-v1', { v1: totalCount })}`;
    }
    const parts = [
      t('repositoryList.showing-startindex-endindex-of-v3-repositories', {
        startIndex: 1,
        endIndex: filteredCount,
        v3: filteredCount,
      }),
    ];
    if (totalCount > filteredCount) {
      parts.push(t('repositoryList.filtered-from-v1', { v1: totalCount }));
    }
    if (repositoryStats.failedCount > 0) {
      parts.push(`${repositoryStats.failedCount} ${t('repositoryList.analysis-failed')}`);
    }
    return parts.join(' ');
  }, [filteredRepositories.length, storeRepositories.length, repositoryStats.failedCount, t]);

  const liveStatusRegions = (
    <>
      <LiveStatusRegion message={repositoryCountAnnouncement} debounceMs={300} />
      <LiveStatusRegion message={analysisProgressAnnouncement} />
    </>
  );

  const handleAIAnalyze = (
    analyzeUnanalyzedOnly: boolean = false,
    analyzeFailedOnly: boolean = false,
    applyMode: 'direct' | 'review' = 'direct',
  ) => {
    const scope = analyzeFailedOnly ? 'failed' : analyzeUnanalyzedOnly ? 'unanalyzed' : 'all';
    const targetRepositories = analyzeFailedOnly
      ? filteredRepositories.filter((repository) => repository.analysis_failed)
      : analyzeUnanalyzedOnly
        ? filteredRepositories.filter((repository) => !repository.analyzed_at)
        : filteredRepositories;

    return analysisJob.run({
      repositories: targetRepositories,
      scope,
      syncOnComplete: false,
      applyMode,
    });
  };

  const handleAIAnalyzeRef = useRef(handleAIAnalyze);
  handleAIAnalyzeRef.current = handleAIAnalyze;
  const syncStarsRef = useRef(syncStars);
  syncStarsRef.current = syncStars;
  const storeRepositoriesRef = useRef(storeRepositories);
  storeRepositoriesRef.current = storeRepositories;
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const tRef = useRef(t);
  tRef.current = t;

  // 消费来自全局命令面板的跨视图待执行动作（支持首次空画布与冷启动懒挂载场景，并按账号会话隔离）。
  useEffect(() => {
    if (!isViewActive) return;
    const sessionIdentity = buildCommandSessionIdentity(user);
    const runPendingAction = () => {
      const action = consumePendingCommandAction(sessionIdentity, ['sync-stars', 'ai-analyze']);
      if (!action) return;
      if (action === 'sync-stars') {
        void syncStarsRef.current();
        return;
      }
      if (action === 'ai-analyze') {
        const activeCount = storeRepositoriesRef.current.filter(isActiveStarredRepository).length;
        if (activeCount === 0) {
          toastRef.current(tRef.current('aiBatchReview.empty-repos-for-analysis'), 'warning');
          return;
        }
        void handleAIAnalyzeRef.current(true);
      }
    };
    runPendingAction();
    return subscribePendingCommandAction(runPendingAction);
  }, [isViewActive, user]);

  const triggerMobileAIAnalyze = useCallback(
    (
      onlyUnanalyzed: boolean,
      onlyFailed: boolean = false,
      applyMode: 'direct' | 'review' = 'direct',
    ) => {
      void handleAIAnalyzeRef.current(onlyUnanalyzed, onlyFailed, applyMode);
    },
    [],
  );

  const aiConfigStatus = analysisJob.aiConfigStatus ?? fallbackAIConfigStatus;

  useEffect(() => {
    if (!onMobileAnalysisActionsChange) return;
    onMobileAnalysisActionsChange({
      totalCount: filteredRepositories.length,
      unanalyzedCount: repositoryStats.unanalyzedCount,
      failedCount: repositoryStats.failedCount,
      hasAnalyzedRepos,
      isLoading,
      isPaused,
      progress: analysisProgress,
      aiConfigStatus,
      onAnalyze: triggerMobileAIAnalyze,
    });
  }, [
    onMobileAnalysisActionsChange,
    filteredRepositories.length,
    repositoryStats.unanalyzedCount,
    repositoryStats.failedCount,
    hasAnalyzedRepos,
    isLoading,
    isPaused,
    analysisProgress,
    aiConfigStatus,
    triggerMobileAIAnalyze,
  ]);

  const handlePauseResume = () => {
    if (isPaused) {
      analysisJob.resume();
      return;
    }
    analysisJob.pause();
  };

  const handleStop = () => analysisJob.requestStop();

  // 批量操作处理函数
  // 使用 useCallback 优化事件处理函数
  const handleSelectRepo = useCallback(
    (id: number) => {
      dismissPrunedNotice();
      setSelectedRepoIds((prev) => {
        const newSet = new Set(prev);
        if (newSet.has(id)) {
          newSet.delete(id);
        } else {
          newSet.add(id);
        }
        return newSet;
      });
      // 使用 requestAnimationFrame 延迟显示工具栏，避免布局抖动
      requestAnimationFrame(() => {
        setSelectedRepoIds((current) => {
          setShowBulkToolbar(current.size > 0);
          return current;
        });
      });
    },
    [dismissPrunedNotice],
  );

  const handleSelectAll = useCallback(() => {
    dismissPrunedNotice();
    if (filteredRepositories.length === 0) return;
    const allIds = new Set(filteredRepositories.map((repo) => repo.id));
    setSelectedRepoIds(allIds);
    setShowBulkToolbar(true);
  }, [filteredRepositories, dismissPrunedNotice]);

  const handleDeselectAll = useCallback(() => {
    dismissPrunedNotice();
    setIsExitingSelection(true);
    if (selectionExitTimerRef.current !== null) clearTimeout(selectionExitTimerRef.current);
    selectionExitTimerRef.current = setTimeout(() => {
      selectionExitTimerRef.current = null;
      dismissPrunedNotice();
      setSelectedRepoIds(new Set());
      setShowBulkToolbar(false);
      setShowCategorizeModal(false);
      setShowRestoreModal(false);
      requestAnimationFrame(() => {
        setIsExitingSelection(false);
      });
    }, 250);
  }, [dismissPrunedNotice]);

  useEffect(
    () => () => {
      if (selectionExitTimerRef.current !== null) clearTimeout(selectionExitTimerRef.current);
      if (prunedNoticeTimerRef.current !== null) clearTimeout(prunedNoticeTimerRef.current);
    },
    [],
  );

  const isBlankAreaTarget = (e: React.MouseEvent): boolean =>
    e.target === e.currentTarget ||
    (e.target instanceof HTMLElement && e.target.hasAttribute('data-virtual-blank-area'));

  // Single-click blank area exits multi-select mode immediately.
  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      if (showBulkToolbar && isBlankAreaTarget(e)) {
        handleDeselectAll();
      }
    },
    [showBulkToolbar, handleDeselectAll],
  );

  // Escape exits multi-select mode when no modal, popover, or text input is handling it.
  useEffect(() => {
    if (!showBulkToolbar || !isViewActive) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (
        showCategorizeModal ||
        showRestoreModal ||
        compareRepositories ||
        aiBatchReviewOpen ||
        activeChatRepository ||
        globalHistoryOpen ||
        batchStarOpen
      ) {
        return;
      }
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable ||
          target.closest('[role="dialog"], [role="menu"], [data-radix-popper-content-wrapper]'))
      ) {
        return;
      }
      event.preventDefault();
      handleDeselectAll();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    showBulkToolbar,
    isViewActive,
    showCategorizeModal,
    showRestoreModal,
    compareRepositories,
    aiBatchReviewOpen,
    activeChatRepository,
    globalHistoryOpen,
    batchStarOpen,
    handleDeselectAll,
  ]);

  const handleAskRepository = useCallback((repository: Repository) => {
    const trigger = document.activeElement;
    activeChatTriggerRef.current = trigger instanceof HTMLElement ? trigger : null;
    setGlobalChatSessionId(null);
    setActiveChatRepository(repository);
  }, []);

  // S4 全局入口（SearchBar「问答历史」按钮）经窗口事件打开历史抽屉。
  useEffect(() => {
    if (!isViewActive) return;
    const handleOpenGlobalHistory = () => setGlobalHistoryOpen(true);
    window.addEventListener('gsm:open-global-chat-history', handleOpenGlobalHistory);
    return () =>
      window.removeEventListener('gsm:open-global-chat-history', handleOpenGlobalHistory);
  }, [isViewActive]);

  const handleSelectGlobalSession = useCallback((repository: Repository, sessionId: string) => {
    const trigger = document.activeElement;
    activeChatTriggerRef.current = trigger instanceof HTMLElement ? trigger : null;
    setGlobalChatSessionId(sessionId);
    setActiveChatRepository(repository);
    setGlobalHistoryOpen(false);
  }, []);

  const handleCloseChat = useCallback(() => {
    setActiveChatRepository(null);
    setGlobalChatSessionId(null);
  }, []);

  const handleBackToGlobalHistory = useCallback(() => {
    setActiveChatRepository(null);
    setGlobalChatSessionId(null);
    setGlobalHistoryOpen(true);
  }, []);

  const versionEvolutionByRepoId = useMemo(
    () => buildVersionEvolutionMap(filteredRepositories, releases ?? []),
    [filteredRepositories, releases],
  );

  const handleBulkAction = async (action: string, targetRepositories: Repository[]) => {
    if (isBulkActionRunningRef.current) return;
    if (action === 'categorize') {
      if (selectedRepositories.length > 0) {
        setShowCategorizeModal(true);
      }
      return;
    }
    if (action === 'restore') {
      if (selectedRepositories.length > 0) {
        setShowRestoreModal(true);
      }
      return;
    }
    if (action === 'compare') {
      if (selectedRepositories.length >= 2 && selectedRepositories.length <= 5) {
        setCompareRepositories([...selectedRepositories]);
      }
      return;
    }

    const batchSnapshot = [...targetRepositories];
    if (batchSnapshot.length === 0) return;

    isBulkActionRunningRef.current = true;
    setBulkExecutionSnapshot(batchSnapshot);
    try {
      let completed = false;
      switch (action) {
        case 'unstar':
          completed = await bulkActions.unstar(batchSnapshot, { skipConfirm: true });
          break;
        case 'ai-summary':
          completed = await analysisJob.run({
            repositories: batchSnapshot,
            scope: 'selected',
            syncOnComplete: true,
          });
          break;
        case 'subscribe':
          completed = await bulkActions.subscribe(batchSnapshot);
          break;
        case 'unsubscribe':
          completed = await bulkActions.unsubscribe(batchSnapshot);
          break;
        case 'lock-category':
          completed = await bulkActions.lockCategory(batchSnapshot);
          break;
        case 'unlock-category':
          completed = await bulkActions.unlockCategory(batchSnapshot);
          break;
        default:
          if (action.startsWith('adoption:')) {
            const rawStatus = action.slice('adoption:'.length) as AdoptionStatus;
            if ((ADOPTION_STATUSES as readonly string[]).includes(rawStatus)) {
              completed = await bulkActions.setAdoptionStatus(batchSnapshot, rawStatus);
              break;
            }
          }
          toast(t('repositoryList.unknown-action'), 'error');
          completed = true;
      }

      if (completed) {
        handleDeselectAll();
      }
    } catch (error) {
      console.error('Bulk action failed:', error);
      toast(t('repositoryList.bulk-action-failed'), 'error');
    } finally {
      isBulkActionRunningRef.current = false;
      setBulkExecutionSnapshot(null);
    }
  };

  const handleBulkCategorize = async (categoryName: string) => {
    if (isBulkActionRunningRef.current) return;
    const targetRepositories = [...selectedRepositories];
    if (targetRepositories.length === 0) return;
    isBulkActionRunningRef.current = true;
    setBulkExecutionSnapshot(targetRepositories);
    try {
      if (await bulkActions.categorize(targetRepositories, categoryName)) {
        handleDeselectAll();
      }
    } catch (error) {
      console.error('Bulk categorize failed:', error);
      const hasRemainingVisible = targetRepositories.some((repo) =>
        visibleRepoIdSetRef.current.has(repo.id),
      );
      if (!hasRemainingVisible) {
        toast(
          error instanceof Error && error.message
            ? error.message
            : t('repositoryList.bulk-action-failed'),
          'error',
        );
      }
      throw error;
    } finally {
      isBulkActionRunningRef.current = false;
      setBulkExecutionSnapshot(null);
    }
  };

  const handleBulkRestore = async (config: RestoreConfig) => {
    if (isBulkActionRunningRef.current) return;
    const targetRepositories = [...selectedRepositories];
    if (targetRepositories.length === 0) return;
    isBulkActionRunningRef.current = true;
    setBulkExecutionSnapshot(targetRepositories);
    try {
      if (await bulkActions.restore(targetRepositories, config)) {
        handleDeselectAll();
      }
    } catch (error) {
      console.error('Bulk restore failed:', error);
      const hasRemainingVisible = targetRepositories.some((repo) =>
        visibleRepoIdSetRef.current.has(repo.id),
      );
      if (!hasRemainingVisible) {
        toast(
          error instanceof Error && error.message
            ? error.message
            : t('repositoryList.bulk-action-failed'),
          'error',
        );
      }
      throw error;
    } finally {
      isBulkActionRunningRef.current = false;
      setBulkExecutionSnapshot(null);
    }
  };

  const chatPortal =
    activeChatRepository &&
    createPortal(
      <ErrorBoundary>
        <React.Suspense
          fallback={
            <LazyOverlayFallback
              variant="sheet"
              contentVariant="list"
              title={t('repositoryList.opening-repository-chat')}
              onClose={handleCloseChat}
              onCloseAutoFocus={() => activeChatTriggerRef.current?.focus()}
            />
          }
        >
          <LazyRepositoryChatSheet
            isOpen
            repository={activeChatRepository}
            initialSessionId={globalChatSessionId}
            onBack={globalChatSessionId ? handleBackToGlobalHistory : undefined}
            onClose={handleCloseChat}
            onCloseAutoFocus={() => activeChatTriggerRef.current?.focus()}
          />
        </React.Suspense>
      </ErrorBoundary>,
      document.body,
    );

  const globalHistorySheet = globalHistoryOpen ? (
    <ErrorBoundary>
      <React.Suspense
        fallback={
          <LazyOverlayFallback
            variant="sheet"
            contentVariant="list"
            title={t('common:overlayLoading.loading-chat-history')}
            onClose={() => setGlobalHistoryOpen(false)}
          />
        }
      >
        <LazyGlobalChatHistorySheet
          isOpen={globalHistoryOpen}
          onClose={() => setGlobalHistoryOpen(false)}
          onSelectSession={handleSelectGlobalSession}
        />
      </React.Suspense>
    </ErrorBoundary>
  ) : null;

  const batchStarDialog = batchStarOpen ? (
    <ErrorBoundary>
      <React.Suspense
        fallback={
          <LazyOverlayFallback
            variant="dialog"
            title={t('common:overlayLoading.loading-batch-import')}
            onClose={() => setBatchStarOpen(false)}
          />
        }
      >
        <LazyBatchStarImportDialog isOpen onClose={() => setBatchStarOpen(false)} />
      </React.Suspense>
    </ErrorBoundary>
  ) : null;

  const compareSheet = compareRepositories ? (
    <ErrorBoundary>
      <React.Suspense
        fallback={
          <LazyOverlayFallback
            variant="sheet"
            contentVariant="list"
            title={t('repositoryCompare.title')}
            onClose={() => setCompareRepositories(null)}
          />
        }
      >
        <LazyRepositoryCompareSheet
          isOpen
          repositories={compareRepositories}
          onClose={() => setCompareRepositories(null)}
        />
      </React.Suspense>
    </ErrorBoundary>
  ) : null;

  const aiBatchReviewSheet = aiBatchReviewOpen ? (
    <ErrorBoundary>
      <React.Suspense
        fallback={
          <LazyOverlayFallback
            variant="sheet"
            contentVariant="list"
            title={t('aiBatchReview.title')}
            onClose={() => useAppStore.getState().setAiBatchReviewOpen(false)}
          />
        }
      >
        <LazyAiBatchReviewSheet allCategories={allCategories} />
      </React.Suspense>
    </ErrorBoundary>
  ) : null;

  const bulkActionOverlays =
    activeBulkRepositories.length > 0 ? (
      <>
        {/* Bulk Action Toolbar */}
        {showBulkToolbar && (
          <ErrorBoundary>
            <React.Suspense
              fallback={
                <LazyOverlayFallback
                  variant="toolbar"
                  title={t('common:overlayLoading.loading-bulk-actions')}
                  onClose={() => {
                    dismissPrunedNotice();
                    setShowBulkToolbar(false);
                    setSelectedRepoIds(new Set());
                  }}
                />
              }
            >
              <LazyBulkActionToolbar
                selectedCount={activeBulkRepositories.length}
                repositories={activeBulkRepositories}
                allSelectedArchived={allSelectedArchived}
                prunedSelectionCount={prunedSelectionCount}
                onDismissPrunedNotice={dismissPrunedNotice}
                unstarProgress={bulkActions.isUnstarring ? bulkActions.unstarProgress : null}
                onStopUnstar={bulkActions.requestStopUnstar}
                onSelectAll={handleSelectAll}
                onDeselectAll={handleDeselectAll}
                onBulkAction={handleBulkAction}
                onClose={handleDeselectAll}
              />
            </React.Suspense>
          </ErrorBoundary>
        )}

        {/* Bulk Categorize Modal */}
        {showCategorizeModal && (
          <ErrorBoundary>
            <React.Suspense
              fallback={
                <LazyOverlayFallback
                  variant="dialog"
                  title={t('common:overlayLoading.loading-bulk-categorize')}
                  onClose={() => setShowCategorizeModal(false)}
                />
              }
            >
              <LazyBulkCategorizeModal
                isOpen={showCategorizeModal}
                onClose={() => setShowCategorizeModal(false)}
                repositories={activeBulkRepositories}
                onCategorize={handleBulkCategorize}
              />
            </React.Suspense>
          </ErrorBoundary>
        )}

        {showRestoreModal && (
          <ErrorBoundary>
            <React.Suspense
              fallback={
                <LazyOverlayFallback
                  variant="dialog"
                  title={t('common:overlayLoading.loading-bulk-restore')}
                  onClose={() => setShowRestoreModal(false)}
                />
              }
            >
              <LazyBulkRestoreModal
                isOpen={showRestoreModal}
                onClose={() => setShowRestoreModal(false)}
                repositories={activeBulkRepositories}
                onRestore={handleBulkRestore}
              />
            </React.Suspense>
          </ErrorBoundary>
        )}
      </>
    ) : null;

  if (
    similarViewStatus === 'loading' ||
    similarViewStatus === 'error' ||
    filteredRepositories.length === 0
  ) {
    const selectedCategoryObj = allCategories.find((cat) => cat.id === selectedCategory);
    const categoryName = selectedCategoryObj?.name || selectedCategory;
    const isZeroRepoUnfilteredEmptyState =
      storeRepositories.length === 0 &&
      !similarView?.active &&
      !hasActiveFiltersOrQuery &&
      selectedCategory === 'all';
    const showSearchClearAction =
      !similarView?.active &&
      (hasActiveFiltersOrQuery || (storeRepositories.length > 0 && selectedCategory === 'all'));
    const activeSyncMode = syncMode ?? 'stars';

    return (
      <>
        {smartViewFallbackBanner}
        {similarView?.active && (
          <div className="mb-3">
            <SimilarViewBanner
              anchorRepoName={similarView.anchorRepoName}
              status={similarViewStatus ?? 'ready'}
              onReset={handleResetSimilarView}
              onCancel={handleResetSimilarView}
              language={language}
            />
          </div>
        )}
        {similarViewStatus === 'loading' ? (
          <SimilarRepositoriesSkeleton
            label={t('repositoryList.finding-similar-repositories-hint')}
            viewMode={repositoryViewMode === 'list' ? 'list' : 'grid'}
          />
        ) : similarViewStatus === 'error' ? (
          <InlineErrorState
            variant="panel"
            data-testid="similar-view-error-state"
            title={t('repositoryList.similar-search-failed-title')}
            message={
              similarView?.error ||
              t('useRepositoryCardActions.failed-to-find-similar-repositories-please-check')
            }
            onRetry={similarView?.anchorRepo ? handleRetrySimilarView : undefined}
          />
        ) : isZeroRepoUnfilteredEmptyState ? (
          <div className="flex min-w-0 flex-1 flex-col items-center justify-center rounded-xl border border-subtle bg-paper px-6 py-12 text-center text-balance shadow-elev-1 sm:px-8 sm:py-14">
            <div className="mb-4 text-tertiary" aria-hidden="true">
              {isSyncingStars ? (
                <RefreshCw className="size-10 animate-spin stroke-[1.5]" />
              ) : (
                <svg
                  className="size-10"
                  fill="none"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="1.5"
                  viewBox="0 0 24 24"
                >
                  <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                  <path d="M3 3v5h5" />
                  <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
                  <path d="M16 16h5v5" />
                  <polygon points="12 7.5 13.3 10.2 16.3 10.6 14.1 12.7 14.6 15.7 12 14.3 9.4 15.7 9.9 12.7 7.7 10.6 10.7 10.2 12 7.5" />
                </svg>
              )}
            </div>
            <h2 className="mb-1.5 text-label-lg font-semibold text-foreground">
              {isSyncingStars
                ? t('repositoryList.syncing-starred-repositories')
                : t('repositoryList.load-your-starred-repositories')}
            </h2>
            <p className="mb-6 max-w-md text-label text-secondary">
              {t('repositoryList.sync-stars-empty-description')}
            </p>
            <div className="mb-6 w-full max-w-md text-left">
              <span className="mb-2 block text-label-sm font-medium text-secondary">
                {t('repositoryList.sync-scope-heading')}
              </span>
              <div
                role="radiogroup"
                aria-label={t('repositoryList.sync-scope-heading')}
                className="grid grid-cols-1 gap-2 sm:grid-cols-2"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={activeSyncMode === 'stars'}
                  disabled={isSyncingStars}
                  onClick={() => setSyncMode?.('stars')}
                  className={cn(
                    'flex items-start gap-2.5 rounded-lg border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50',
                    activeSyncMode === 'stars'
                      ? 'border-accent-solid/50 bg-fill-selected shadow-elev-0'
                      : 'border-subtle bg-sunken/60 hover:bg-fill-hover',
                  )}
                >
                  <Star className="mt-0.5 size-4 shrink-0 text-accent-text" aria-hidden="true" />
                  <span className="min-w-0">
                    <span className="block text-label-sm font-medium text-foreground">
                      {t('repositoryList.sync-scope-stars-only-full')}
                    </span>
                    <span className="mt-0.5 block text-caption leading-snug text-secondary">
                      {t('repositoryList.sync-scope-stars-only-hint')}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={activeSyncMode === 'stars-and-lists'}
                  disabled={isSyncingStars}
                  onClick={() => setSyncMode?.('stars-and-lists')}
                  className={cn(
                    'flex items-start gap-2.5 rounded-lg border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-50',
                    activeSyncMode === 'stars-and-lists'
                      ? 'border-accent-solid/50 bg-fill-selected shadow-elev-0'
                      : 'border-subtle bg-sunken/60 hover:bg-fill-hover',
                  )}
                >
                  <ListChecks
                    className="mt-0.5 size-4 shrink-0 text-accent-text"
                    aria-hidden="true"
                  />
                  <span className="min-w-0">
                    <span className="block text-label-sm font-medium text-foreground">
                      {t('repositoryList.sync-scope-stars-and-lists-full')}
                    </span>
                    <span className="mt-0.5 block text-caption leading-snug text-secondary">
                      {t('repositoryList.sync-scope-stars-and-lists-hint')}
                    </span>
                  </span>
                </button>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3">
              <Button
                type="button"
                variant="primary"
                size="lg"
                disabled={isSyncingStars}
                onClick={() => {
                  void syncStars(
                    activeSyncMode === 'stars-and-lists' ? 'stars-and-lists' : 'stars-only',
                  );
                }}
                className="gap-2 px-4"
              >
                <RefreshCw
                  className={`size-3.5 ${isSyncingStars ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>
                  {isSyncingStars
                    ? t('repositoryList.syncing-starred-repositories')
                    : t('repositoryList.sync-starred-repositories')}
                </span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="lg"
                onClick={() => setBatchStarOpen(true)}
                className="gap-2 px-4"
              >
                <Link2 className="size-3.5 text-secondary" aria-hidden="true" />
                <span>{t('batchStar.title')}</span>
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-2 rounded-lg bg-paper px-6 py-14 text-center text-balance shadow-elev-0">
            <SearchX className="size-10 stroke-[1.5] text-tertiary" aria-hidden="true" />
            <p className="mt-1 text-label-lg font-medium text-foreground">
              {similarView?.active
                ? t('useRepositoryCardActions.no-similar-repositories-found')
                : searchFilters?.query
                  ? t('repositoryList.no-repositories-found-for-v1', { v1: searchFilters.query })
                  : selectedCategory === 'all'
                    ? t('repositoryList.no-repositories-found')
                    : t('repositoryList.no-repositories-found-in-categoryname', {
                        categoryName: categoryName,
                      })}
            </p>
            {!similarView?.active && (
              <p className="max-w-sm text-label text-secondary">
                {searchFilters?.query ||
                hasActiveFiltersOrQuery ||
                (storeRepositories.length > 0 && selectedCategory === 'all')
                  ? t('repositoryList.no-matching-repositories-hint')
                  : selectedCategory === 'all'
                    ? t('repositoryList.click-sync-to-load-your-starred-repositories')
                    : t('repositoryList.switch-to-another-category-or-sync-to-load-more')}
              </p>
            )}
            {showSearchClearAction && (
              <Button
                type="button"
                variant="outline"
                size="md"
                onClick={clearAllFilters}
                className="mt-3"
              >
                <X className="size-3.5" />
                {hasActiveFiltersOrQuery && !searchFilters?.query
                  ? t('repositoryList.clear-search-and-filters')
                  : t('repositoryList.clear-search')}
              </Button>
            )}
          </div>
        )}
        {liveStatusRegions}
        {batchStarDialog}
        {chatPortal}
        {globalHistorySheet}
        {compareSheet}
        {aiBatchReviewSheet}
        {isBulkActionRunning ? bulkActionOverlays : null}
      </>
    );
  }

  return (
    <div
      className={`${isMobile ? 'space-y-3' : 'mt-3 space-y-3'}${showBulkToolbar ? ' pb-24 sm:pb-20' : ''}${disableCardAnimations ? ' repository-list-syncing' : ''}`}
    >
      {smartViewFallbackBanner}
      {/* Similar repositories view banner */}
      {similarView?.active && (
        <div className="mb-3">
          <SimilarViewBanner
            anchorRepoName={similarView.anchorRepoName}
            status={similarViewStatus ?? 'ready'}
            onReset={handleResetSimilarView}
            onCancel={handleResetSimilarView}
            language={language}
          />
        </div>
      )}

      {/* Active AI analysis progress bar (only while running) */}
      {isLoading && analysisProgress.total > 0 && (
        <AIAnalysisInlineProgressBar
          variant="card"
          current={analysisProgress.current}
          total={analysisProgress.total}
          isPaused={isPaused}
          currentItemLabel={repositoryAnalysisSnapshot.currentItemLabel}
          onTogglePause={handlePauseResume}
          onStop={handleStop}
          ariaLabel={`${t('repositoryList.ai-analysis')} ${analysisProgress.current}/${analysisProgress.total}`}
        />
      )}

      {/* Repository Graph / Grid / List */}
      {repositoryViewMode === 'graph' ? (
        <ErrorBoundary>
          <React.Suspense
            fallback={
              <div className="flex min-h-[420px] items-center justify-center rounded-xl border border-subtle bg-raised text-body-sm text-secondary">
                {t('starGraph.loading')}
              </div>
            }
          >
            <LazyRepositoryGraphView
              repositories={filteredRepositories}
              categories={allCategories}
              onFindSimilar={(repo) => {
                setRepositoryViewMode('grid');
                void findSimilarRepository(repo);
              }}
              onSelectCategory={(categoryId) => {
                setSelectedCategory(categoryId);
              }}
              onSwitchToGrid={() => setRepositoryViewMode('grid')}
            />
          </React.Suspense>
        </ErrorBoundary>
      ) : (
        <div
          ref={listContainerRef}
          className={
            repositoryViewMode === 'list'
              ? 'app-repository-list min-h-[200px]'
              : 'app-repository-grid app-repository-grid--virtual min-h-[200px]'
          }
          onClick={handleClick}
        >
          <div
            className="app-virtual-list-inner"
            data-virtual-blank-area="true"
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              position: 'relative',
              width: '100%',
            }}
          >
            {virtualRows.map((virtualRow) => {
              const rowStyle: React.CSSProperties = {
                position: 'absolute',
                top: 0,
                left: 0,
                width: '100%',
                transform: `translateY(${virtualRow.start - virtualizer.options.scrollMargin}px)`,
              };

              if (repositoryViewMode === 'list') {
                const repo = filteredRepositories[virtualRow.index];
                if (!repo) return null;
                return (
                  <div
                    key={virtualRow.key}
                    data-index={virtualRow.index}
                    data-last-row={virtualRow.index === rowCount - 1 ? 'true' : undefined}
                    ref={virtualizer.measureElement}
                    className="app-virtual-list-row"
                    style={rowStyle}
                  >
                    <RepositoryCard
                      repository={repo}
                      showAISummary={effectiveShowAISummary}
                      searchQuery={searchFilters.query}
                      matchReason={
                        showSearchMatchReasons ? searchMatchReasons?.[repo.id] : undefined
                      }
                      isSelected={selectedRepoIds.has(repo.id)}
                      onSelect={handleSelectRepo}
                      selectionMode={showBulkToolbar}
                      isExitingSelection={isExitingSelection}
                      allCategories={allCategories}
                      viewMode="list"
                      onAskRepository={handleAskRepository}
                      versionEvolution={versionEvolutionByRepoId.get(repo.id) ?? null}
                    />
                  </div>
                );
              }

              const rowStart = virtualRow.index * columns;
              const rowRepos = filteredRepositories.slice(rowStart, rowStart + columns);
              return (
                <div
                  key={virtualRow.key}
                  data-index={virtualRow.index}
                  data-virtual-blank-area="true"
                  ref={virtualizer.measureElement}
                  className="app-repository-grid-row"
                  style={{
                    ...rowStyle,
                    gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                  }}
                >
                  {rowRepos.map((repo) => (
                    <RepositoryCard
                      key={repo.id}
                      repository={repo}
                      showAISummary={effectiveShowAISummary}
                      searchQuery={searchFilters.query}
                      matchReason={
                        showSearchMatchReasons ? searchMatchReasons?.[repo.id] : undefined
                      }
                      isSelected={selectedRepoIds.has(repo.id)}
                      onSelect={handleSelectRepo}
                      selectionMode={showBulkToolbar}
                      isExitingSelection={isExitingSelection}
                      allCategories={allCategories}
                      viewMode="grid"
                      onAskRepository={handleAskRepository}
                      versionEvolution={versionEvolutionByRepoId.get(repo.id) ?? null}
                    />
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {bulkActionOverlays}
      {liveStatusRegions}
      {batchStarDialog}
      {chatPortal}
      {globalHistorySheet}
      {compareSheet}
      {aiBatchReviewSheet}
      <LocalWorkspaceConfigModal />
    </div>
  );
};
