import { useT } from "../i18n/useT";
import React, { useState, useRef, useEffect, useLayoutEffect, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';
import { Bot, ChevronDown, LayoutGrid, Link2, List, ListChecks, Pause, Play, RefreshCw, SearchX, Star, X } from 'lucide-react';
import { RepositoryCard } from './RepositoryCard';
import { SimilarViewBanner } from './SimilarViewBanner';
import type { RestoreConfig } from './BulkRestoreModal';
import { ErrorBoundary } from './ErrorBoundary';
import { AISetupIndicatorDot, AISetupPopover } from './AISetupPopover';
import { useAIConfigStatus } from '../hooks/useAIConfigStatus';
import { cn } from '../lib/utils';

import { Repository } from '../types';
import { useAppStore, getAllCategories } from '../store/useAppStore';
import { matchesCategory } from '../utils/categoryUtils';
import { isArchivedRepository } from '../utils/repositoryHealth';
import { createResetSearchFilters, hasActiveQueryOrFilters, SEARCH_FILTERS_RESET_EVENT, sortRepositories } from '../utils/repoSearch';
import { useRepositoryAnalysisJob } from '../features/repositories/hooks/useRepositoryAnalysisJob';
import { useBulkRepositoryActions } from '../features/repositories/hooks/useBulkRepositoryActions';
import { useSearchActions } from '../features/repositories/hooks/useSearchActions';
import { useDialog } from '../hooks/useDialog';
import { useIsMobile } from '../hooks/useIsMobile';
import { useKeepAliveViewActive } from '../hooks/useKeepAliveViewActive';
import { useSafeWindowVirtualizer } from '../hooks/useSafeWindowVirtualizer';
import { useViewportMetrics } from '../hooks/useViewportMetrics';
import { Button } from './ui/button';
import { LazyOverlayFallback } from './ui/lazy-overlay-fallback';
import { RadioGroup, RadioGroupItem } from './ui/radio-group';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from './ui/dropdown-menu';

const LazyRepositoryChatSheet = React.lazy(() =>
  import('./RepositoryChatSheet').then((module) => ({ default: module.default }))
);

const LazyGlobalChatHistorySheet = React.lazy(() =>
  import('./GlobalChatHistorySheet').then((module) => ({ default: module.GlobalChatHistorySheet }))
);

const LazyBulkActionToolbar = React.lazy(() =>
  import('./BulkActionToolbar').then((module) => ({ default: module.BulkActionToolbar }))
);

const LazyBulkCategorizeModal = React.lazy(() =>
  import('./BulkCategorizeModal').then((module) => ({ default: module.BulkCategorizeModal }))
);

const LazyBulkRestoreModal = React.lazy(() =>
  import('./BulkRestoreModal').then((module) => ({ default: module.BulkRestoreModal }))
);

const LazyBatchStarImportDialog = React.lazy(() =>
  import('./BatchStarImportDialog').then((module) => ({ default: module.BatchStarImportDialog }))
);

export interface MobileRepositoryAnalysisActions {
  totalCount: number;
  unanalyzedCount: number;
  failedCount: number;
  hasAnalyzedRepos: boolean;
  isLoading: boolean;
  progress: { current: number; total: number };
  onAnalyze: (onlyUnanalyzed: boolean, onlyFailed?: boolean) => void;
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
  const effectiveWidth = containerWidth > 0
    ? containerWidth
    : (viewportWidth > 0 ? Math.max(viewportWidth - 280, minTrackPx) : 960);
  return Math.max(1, Math.floor((effectiveWidth + gapPx) / (minTrackPx + gapPx)));
};

interface RepositoryListProps {
  repositories: Repository[];
  selectedCategory: string;
  isPreSorted?: boolean;
  showAISummary?: boolean;
  onShowAISummaryChange?: (value: boolean) => void;
  onMobileAnalysisActionsChange?: (actions: MobileRepositoryAnalysisActions) => void;
}

export const RepositoryList: React.FC<RepositoryListProps> = ({
  repositories,
  selectedCategory,
  isPreSorted = false,
  showAISummary: controlledShowAISummary,
  onShowAISummaryChange,
  onMobileAnalysisActionsChange,
}) => {
  const isViewActive = useKeepAliveViewActive();
  const {
    language,
    customCategories,
    hiddenDefaultCategoryIds,
    defaultCategoryOverrides,
    categoryMatchMode,
    searchFilters,
    setSearchFilters,
    similarView,
    resetSimilarView,
    repositoryViewMode,
    setRepositoryViewMode,
    isSyncingStars,
    syncMode,
    setSyncMode,
    setSyncModeConfigured,
  } = useAppStore(useShallow((state) => ({
    language: state.language,
    customCategories: state.customCategories,
    hiddenDefaultCategoryIds: state.hiddenDefaultCategoryIds,
    defaultCategoryOverrides: state.defaultCategoryOverrides,
    categoryMatchMode: state.categoryMatchMode,
    searchFilters: state.searchFilters,
    setSearchFilters: state.setSearchFilters,
    similarView: state.similarView,
    resetSimilarView: state.resetSimilarView,
    repositoryViewMode: state.repositoryViewMode,
    setRepositoryViewMode: state.setRepositoryViewMode,
    isSyncingStars: state.isSyncingStars,
    syncMode: state.syncMode,
    setSyncMode: state.setSyncMode,
    setSyncModeConfigured: state.setSyncModeConfigured,
  })));
  const fallbackAIConfigStatus = useAIConfigStatus();
  const { syncStars } = useSearchActions();
  const [batchStarOpen, setBatchStarOpen] = useState(false);

  // 空状态的"清除搜索和筛选"出口：与 SearchBar 共享同一套筛选判定与重置逻辑，
  // 清除查询词、所有健康标志及筛选条件，并通知 SearchBar 同步清空本地输入框。
  const clearAllFilters = useCallback(() => {
    setSearchFilters(createResetSearchFilters());
    window.dispatchEvent(new CustomEvent(SEARCH_FILTERS_RESET_EVENT));
  }, [setSearchFilters]);

  const hasActiveFiltersOrQuery = useMemo(
    () => hasActiveQueryOrFilters(searchFilters),
    [searchFilters]
  );


  const { toast } = useDialog();
  const isMobile = useIsMobile();

  const [uncontrolledShowAISummary, setUncontrolledShowAISummary] = useState(true);
  const showAISummary = controlledShowAISummary ?? uncontrolledShowAISummary;
  const setShowAISummary = useCallback((nextValue: boolean) => {
    if (onShowAISummaryChange) {
      onShowAISummaryChange(nextValue);
    } else {
      setUncontrolledShowAISummary(nextValue);
    }
  }, [onShowAISummaryChange]);
  const [disableCardAnimations, setDisableCardAnimations] = useState(false);
  const previousCategoryRef = useRef(selectedCategory);
  const savedScrollYRef = useRef<number | null>(null);
  const restoreScrollFrameRef = useRef<number | null>(null);
  

  // 批量选择状态
  const [selectedRepoIds, setSelectedRepoIds] = useState<Set<number>>(new Set());
  const [showBulkToolbar, setShowBulkToolbar] = useState(false);
  const [showCategorizeModal, setShowCategorizeModal] = useState(false);
  const [showRestoreModal, setShowRestoreModal] = useState(false);
  const [isExitingSelection, setIsExitingSelection] = useState(false);
  const selectionExitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [activeChatRepository, setActiveChatRepository] = useState<Repository | null>(null);
  const activeChatTriggerRef = useRef<HTMLElement | null>(null);
  // 全局问答历史（S4 入口）：抽屉 + 从历史进入单仓会话的目标会话。
  const [globalHistoryOpen, setGlobalHistoryOpen] = useState(false);
  const [globalChatSessionId, setGlobalChatSessionId] = useState<string | null>(null);

  const allCategories = useMemo(
    () => getAllCategories(customCategories, language, hiddenDefaultCategoryIds, defaultCategoryOverrides),
    [customCategories, language, hiddenDefaultCategoryIds, defaultCategoryOverrides]
  );
  const analysisJob = useRepositoryAnalysisJob({ allCategories });
  const bulkActions = useBulkRepositoryActions({ allCategories });
  const isLoading = analysisJob.isRunning;
  const { isPaused, progress: analysisProgress } = analysisJob;

  const filteredRepositories = useMemo(() => {
    const categoryRepositories = selectedCategory === 'all'
      ? repositories
      : (() => {
        const selectedCategoryObj = allCategories.find(cat => cat.id === selectedCategory);
        return selectedCategoryObj
          ? repositories.filter(repo => matchesCategory(repo, selectedCategoryObj, categoryMatchMode))
          : [];
      })();
    // Similar results arrive pre-ranked by the vector worker's cosine score.
    // Do not let the normal list preference (stars/updated/name) overwrite that
    // relevance ordering after the card action has entered similar-view mode.
    if (similarView?.active) return categoryRepositories;
    if (searchFilters.query) return categoryRepositories;
    if (isPreSorted) return categoryRepositories;
    return sortRepositories(categoryRepositories, searchFilters.sortBy, searchFilters.sortOrder);
  }, [repositories, selectedCategory, allCategories, categoryMatchMode, searchFilters.query, searchFilters.sortBy, searchFilters.sortOrder, similarView?.active, isPreSorted]);

  // 根据当前筛选的仓库中是否有AI分析内容来派生有效显示模式（不覆写用户偏好）
  const hasAnalyzedRepos = useMemo(() => 
    filteredRepositories.some(repo => repo.analyzed_at && !repo.analysis_failed),
    [filteredRepositories]
  );
  const effectiveShowAISummary = hasAnalyzedRepos && showAISummary;

  const { rootFontSize, viewportWidth } = useViewportMetrics();
  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [scrollMargin, setScrollMargin] = useState(0);

  const startIndex = filteredRepositories.length === 0 ? 0 : 1;
  const endIndex = filteredRepositories.length;

  const columns = repositoryViewMode === 'list'
    ? 1
    : computeGridColumns(containerWidth, viewportWidth, rootFontSize);
  const gridGapPx = Math.round(GRID_CARD_GAP_REM * rootFontSize);
  const rowCount = repositoryViewMode === 'list'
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

  // 派生选中的仓库数组，统一用于计数与传递
  const selectedRepositories = useMemo(() =>
    filteredRepositories.filter(repo => selectedRepoIds.has(repo.id)),
    [filteredRepositories, selectedRepoIds]
  );
  const allSelectedArchived = useMemo(
    () => selectedRepositories.length > 0
      && selectedRepositories.every((repo) => isArchivedRepository(repo) === true),
    [selectedRepositories],
  );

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
  }, [viewportWidth, repositoryViewMode, similarView?.active, isLoading, isMobile, filteredRepositories.length, isViewActive]);

  useEffect(() => {
    virtualizer.measure();
  }, [virtualizer, repositoryViewMode, columns, effectiveShowAISummary]);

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

    window.addEventListener('gsm:repository-sync-visual-state', handleSyncVisualState as EventListener);
    return () => {
      if (restoreScrollFrameRef.current !== null) {
        cancelAnimationFrame(restoreScrollFrameRef.current);
        restoreScrollFrameRef.current = null;
      }
      savedScrollYRef.current = null;
      window.removeEventListener('gsm:repository-sync-visual-state', handleSyncVisualState as EventListener);
    };
  }, [isViewActive]);

  const t = useT('repositories');

  const handleAIAnalyze = (analyzeUnanalyzedOnly: boolean = false, analyzeFailedOnly: boolean = false) => {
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
    });
  };

  const handleAIAnalyzeRef = useRef(handleAIAnalyze);
  handleAIAnalyzeRef.current = handleAIAnalyze;

  const triggerMobileAIAnalyze = useCallback((onlyUnanalyzed: boolean, onlyFailed: boolean = false) => {
    void handleAIAnalyzeRef.current(onlyUnanalyzed, onlyFailed);
  }, []);

  useEffect(() => {
    if (!onMobileAnalysisActionsChange) return;
    onMobileAnalysisActionsChange({
      totalCount: filteredRepositories.length,
      unanalyzedCount: repositoryStats.unanalyzedCount,
      failedCount: repositoryStats.failedCount,
      hasAnalyzedRepos,
      isLoading,
      progress: analysisProgress,
      onAnalyze: triggerMobileAIAnalyze,
    });
  }, [
    onMobileAnalysisActionsChange,
    filteredRepositories.length,
    repositoryStats.unanalyzedCount,
    repositoryStats.failedCount,
    hasAnalyzedRepos,
    isLoading,
    analysisProgress,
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
  const handleSelectRepo = useCallback((id: number) => {
    setSelectedRepoIds(prev => {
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
      setSelectedRepoIds(current => {
        setShowBulkToolbar(current.size > 0);
        return current;
      });
    });
  }, []);

  const handleSelectAll = useCallback(() => {
    const allIds = new Set(filteredRepositories.map(repo => repo.id));
    setSelectedRepoIds(allIds);
    setShowBulkToolbar(true);
  }, [filteredRepositories]);

  const handleDeselectAll = useCallback(() => {
    setIsExitingSelection(true);
    if (selectionExitTimerRef.current !== null) clearTimeout(selectionExitTimerRef.current);
    selectionExitTimerRef.current = setTimeout(() => {
      selectionExitTimerRef.current = null;
      setSelectedRepoIds(new Set());
      setShowBulkToolbar(false);
      requestAnimationFrame(() => {
        setIsExitingSelection(false);
      });
    }, 250);
  }, []);

  useEffect(() => () => {
    if (selectionExitTimerRef.current !== null) clearTimeout(selectionExitTimerRef.current);
  }, []);

  const isBlankAreaTarget = (e: React.MouseEvent): boolean =>
    e.target === e.currentTarget ||
    (e.target instanceof HTMLElement && e.target.hasAttribute('data-virtual-blank-area'));

  // 处理单击空白处 - 触发回到顶部按钮跳跃动画
  const handleClick = useCallback((e: React.MouseEvent) => {
    // 检查点击的是否是空白区域（不是卡片或其他元素）
    if (showBulkToolbar && isBlankAreaTarget(e)) {
      // 触发自定义事件，让回到顶部按钮跳跃两下
      window.dispatchEvent(new CustomEvent('gsm:back-to-top-bounce'));
    }
  }, [showBulkToolbar]);

  // 处理双击空白处退出多选模式
  const handleDoubleClick = useCallback((e: React.MouseEvent) => {
    // 检查点击的是否是空白区域（不是卡片或其他元素）
    if (showBulkToolbar && isBlankAreaTarget(e)) {
      handleDeselectAll();
    }
  }, [showBulkToolbar, handleDeselectAll]);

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
    return () => window.removeEventListener('gsm:open-global-chat-history', handleOpenGlobalHistory);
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

  const handleBulkAction = async (action: string, selectedRepositories: Repository[]) => {
    try {
      let completed = false;
      switch (action) {
        case 'unstar':
          completed = await bulkActions.unstar(selectedRepositories);
          break;
        case 'categorize':
          setShowCategorizeModal(true);
          return;
        case 'restore':
          setShowRestoreModal(true);
          return;
        case 'ai-summary':
          completed = await analysisJob.run({
            repositories: selectedRepositories,
            scope: 'selected',
            syncOnComplete: true,
          });
          break;
        case 'subscribe':
          completed = await bulkActions.subscribe(selectedRepositories);
          break;
        case 'unsubscribe':
          completed = await bulkActions.unsubscribe(selectedRepositories);
          break;
        case 'lock-category':
          completed = await bulkActions.lockCategory(selectedRepositories);
          break;
        case 'unlock-category':
          completed = await bulkActions.unlockCategory(selectedRepositories);
          break;
        default:
          toast(t('repositoryList.unknown-action'), 'error');
          completed = true;
      }

      if (completed) {
        handleDeselectAll();
      }
    } catch (error) {
      console.error('Bulk action failed:', error);
      toast(t('repositoryList.bulk-action-failed'), 'error');
    }
  };

  const handleBulkCategorize = async (categoryName: string) => {
    const selectedRepositories = filteredRepositories.filter((repository) => selectedRepoIds.has(repository.id));
    if (await bulkActions.categorize(selectedRepositories, categoryName)) {
      handleDeselectAll();
    }
  };

  const handleBulkRestore = async (config: RestoreConfig) => {
    const selectedRepositories = repositories.filter((repository) => selectedRepoIds.has(repository.id));
    if (await bulkActions.restore(selectedRepositories, config)) {
      handleDeselectAll();
    }
  };

  const chatPortal = activeChatRepository && createPortal(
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

  if (filteredRepositories.length === 0) {
    const selectedCategoryObj = allCategories.find(cat => cat.id === selectedCategory);
    const categoryName = selectedCategoryObj?.name || selectedCategory;
    const isZeroRepoUnfilteredEmptyState =
      !similarView?.active &&
      !hasActiveFiltersOrQuery &&
      selectedCategory === 'all';
    const activeSyncMode = syncMode ?? 'stars';

    return (
      <>
        {similarView?.active && (
          <div className="mb-3">
            <SimilarViewBanner
              anchorRepoName={similarView.anchorRepoName}
              onReset={resetSimilarView}
              language={language}
            />
          </div>
        )}
        {isZeroRepoUnfilteredEmptyState ? (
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
                  <ListChecks className="mt-0.5 size-4 shrink-0 text-accent-text" aria-hidden="true" />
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
                  setSyncModeConfigured?.(true);
                  void syncStars(activeSyncMode === 'stars-and-lists' ? 'stars-and-lists' : 'stars-only');
                }}
                className="gap-2 px-4"
              >
                <RefreshCw className={`size-3.5 ${isSyncingStars ? 'animate-spin' : ''}`} aria-hidden="true" />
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
            {similarView?.active ? (
              t('useRepositoryCardActions.no-similar-repositories-found')
            ) : searchFilters?.query ? (
              t('repositoryList.no-repositories-found-for-v1', { v1: searchFilters.query })
            ) : selectedCategory === 'all'
              ? (t('repositoryList.no-repositories-found'))
              : (t('repositoryList.no-repositories-found-in-categoryname', { categoryName: categoryName })
                )
            }
            </p>
          {!similarView?.active && (
            <p className="max-w-sm text-label text-secondary">
              {searchFilters?.query ? (
                t('repositoryList.try-different-keywords-use-ai-search-for-semanti')
              ) : selectedCategory === 'all'
                ? (t('repositoryList.click-sync-to-load-your-starred-repositories'))
                : (t('repositoryList.switch-to-another-category-or-sync-to-load-more')
                  )
              }
            </p>
          )}
          {!similarView?.active && hasActiveFiltersOrQuery && (
            <Button
              type="button"
              variant="outline"
              size="md"
              onClick={clearAllFilters}
              className="mt-3"
            >
              <X className="size-3.5" />
              {t('repositoryList.clear-search-and-filters')}
            </Button>
          )}
          </div>
        )}
        {batchStarDialog}
        {chatPortal}
        {globalHistorySheet}
      </>
    );
  }

  const { unanalyzedCount, analyzedCount, failedCount } = repositoryStats;
  const aiConfigStatus = analysisJob.aiConfigStatus ?? fallbackAIConfigStatus;

  return (
    <div className={`${isMobile ? 'space-y-3' : 'mt-3 space-y-3'}${showBulkToolbar ? ' pb-24 sm:pb-20' : ''}`}>

      {/* Similar repositories view banner */}
      {similarView?.active && (
        <div className="mb-3">
          <SimilarViewBanner
            anchorRepoName={similarView.anchorRepoName}
            onReset={resetSimilarView}
            language={language}
          />
        </div>
      )}

      {/* Mobile active AI analysis progress bar (only while running) */}
      {isMobile && isLoading && analysisProgress.total > 0 && (
        <div className="flex flex-col gap-1.5 rounded-md border border-subtle bg-paper px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <Bot className="size-3.5 shrink-0 text-accent-text" aria-hidden="true" />
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-fill-hover">
                <div
                  className="h-full rounded-full bg-accent-solid transition-[width] duration-300"
                  style={{ width: `${(analysisProgress.current / analysisProgress.total) * 100}%` }}
                />
              </div>
              <span className="shrink-0 text-label-sm text-secondary tabular-nums">
                {analysisProgress.current}/{analysisProgress.total}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                variant="outline"
                size="icon-sm"
                onClick={handlePauseResume}
                className="size-9 rounded-sm text-secondary hover:text-foreground"
                aria-label={isPaused ? t('repositoryList.resume') : t('repositoryList.pause')}
                title={isPaused ? t('repositoryList.resume') : t('repositoryList.pause')}
              >
                {isPaused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
              </Button>
              <Button
                variant="danger"
                size="sm"
                onClick={handleStop}
                className="h-9 rounded-sm px-2.5 text-label-sm"
              >
                {t('repositoryList.stop')}
              </Button>
            </div>
          </div>
          <span className="text-label-sm text-tertiary">
            {t('repositoryList.foreground-keep-tab-open-hint')}
          </span>
        </div>
      )}

      {/* Desktop Controls Bar */}
      {!isMobile && (
      <div className="ui-toolbar app-repository-controls flex flex-col gap-2.5 py-1 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2.5">

          {/* AI Analysis Select — 未配置 AI 时点击打开内联配置提示，避免错误弹窗 */}
          {aiConfigStatus.isConfigured ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="primary"
                  size="md"
                  disabled={isLoading}
                  aria-label={t('repositoryList.ai-analysis-actions')}
                  className="h-control w-auto min-w-28 justify-between gap-1.5 rounded-md px-2.5 text-label font-medium shadow-elev-0"
                >
                  <Bot className="size-3.5 shrink-0" />
                  {isLoading
                    ? t('repositoryList.analyzing-v1-v2', { v1: analysisProgress.current, v2: analysisProgress.total })
                    : t('repositoryList.ai-analysis')}
                  <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-56">
                <DropdownMenuItem onSelect={() => void handleAIAnalyze(false)}>
                  {t('repositoryList.analyze-all-v1', { v1: filteredRepositories.length })}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={unanalyzedCount === 0} onSelect={() => void handleAIAnalyze(true)}>
                  {t('repositoryList.analyze-unanalyzed-unanalyzedcount', { unanalyzedCount: unanalyzedCount })}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={failedCount === 0} onSelect={() => void handleAIAnalyze(false, true)}>
                  {t('repositoryList.re-analyze-failed-failedcount', { failedCount: failedCount })}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <AISetupPopover reason={aiConfigStatus.reason} align="start">
              <Button
                type="button"
                variant="outline"
                size="md"
                aria-label={t('repositoryList.ai-analysis-actions')}
                className="h-control w-auto min-w-28 justify-between gap-1.5 rounded-md px-2.5 text-label font-medium text-secondary hover:text-foreground"
              >
                <Bot className="size-3.5 shrink-0" />
                <span>{t('repositoryList.ai-analysis')}</span>
                <AISetupIndicatorDot />
              </Button>
            </AISetupPopover>
          )}

          {/* Progress Bar and Controls - 移动端优化 */}
          {isLoading && analysisProgress.total > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="h-1.5 w-20 overflow-hidden rounded-full bg-fill-hover sm:w-28">
                <div
                  className="h-full rounded-full bg-accent-solid transition-[width] duration-300"
                  style={{ width: `${(analysisProgress.current / analysisProgress.total) * 100}%` }}
                />
              </div>
              <span className="text-label-sm text-secondary tabular-nums">
                {Math.round((analysisProgress.current / analysisProgress.total) * 100)}%
              </span>
              <Button
                variant="outline"
                size="icon-sm"
                onClick={handlePauseResume}
                className="size-control-sm rounded-sm text-secondary hover:text-foreground"
                aria-label={isPaused ? t('repositoryList.resume') : t('repositoryList.pause')}
                title={isPaused ? t('repositoryList.resume') : t('repositoryList.pause')}
              >
                {isPaused ? <Play className="size-3.5" /> : <Pause className="size-3.5" />}
              </Button>
              <Button
                variant="danger"
                size="sm"
                onClick={handleStop}
                className="h-control-sm rounded-sm px-2 text-label-sm"
              >
                {t('repositoryList.stop')}
              </Button>
              <span className="text-label-sm text-tertiary">
                {t('repositoryList.foreground-keep-tab-open-hint')}
              </span>
            </div>
          )}

          {/* Description Toggle - Radio Style - 移动端优化 */}
          {!isLoading && (
            <div className="app-repository-display-row flex flex-wrap items-center gap-2.5">
              <span id="repository-display-content-label" className="text-label-sm text-tertiary">
                {t('repositoryList.display')}
              </span>
              <RadioGroup aria-labelledby="repository-display-content-label" value={effectiveShowAISummary ? 'ai' : 'original'} onValueChange={(value) => {
                const nextShowAISummary = value === 'ai';
                // 无 AI 内容时的 Original 只是派生的有效值，不是用户改选；不要借此清掉用户偏好。
                if (nextShowAISummary === effectiveShowAISummary) return;
                if (nextShowAISummary && !hasAnalyzedRepos) return;
                setShowAISummary(nextShowAISummary);
              }} className="app-compact-radio-group flex items-center gap-3">
                <label onClick={() => { if (hasAnalyzedRepos && !effectiveShowAISummary) setShowAISummary(true); }} className={`flex items-center gap-1.5 ${hasAnalyzedRepos ? 'cursor-pointer' : 'cursor-not-allowed opacity-50'}`} title={hasAnalyzedRepos ? t('repositoryList.show-ai-generated-analysis-summary') : t('repositoryList.no-ai-analysis-content-available')}>
                  <RadioGroupItem value="ai" id="display-content-ai" aria-labelledby="display-content-ai-label" disabled={!hasAnalyzedRepos} />
                  <span id="display-content-ai-label" className={`text-label font-medium ${effectiveShowAISummary ? 'text-foreground' : 'text-secondary'}`}>{t('repositoryList.ai-analysis-2')}</span>
                </label>
                <label onClick={() => { if (effectiveShowAISummary) setShowAISummary(false); }} className="flex cursor-pointer items-center gap-1.5" title={t('repositoryList.show-repository-original-description')}>
                  <RadioGroupItem value="original" id="display-content-original" aria-labelledby="display-content-original-label" />
                  <span id="display-content-original-label" className={`text-label font-medium ${!effectiveShowAISummary ? 'text-foreground' : 'text-secondary'}`}>{t('repositoryList.original')}</span>
                </label>
              </RadioGroup>
            </div>
          )}

        </div>

        {/* Statistics and view mode: the layout switch remains at the toolbar's far right. */}
        <div className={`ml-auto flex w-full flex-col items-end gap-2 sm:w-auto sm:flex-row sm:items-center sm:gap-3 ${disableCardAnimations ? 'repository-list-syncing' : ''}`}>
          <div className="app-context-row-copy text-label-sm text-tertiary tabular-nums sm:text-right">
            <div className="flex flex-wrap items-center justify-end gap-x-2.5 gap-y-1">
              <span>
                {t('repositoryList.showing-startindex-endindex-of-v3-repositories', { startIndex: startIndex, endIndex: endIndex, v3: filteredRepositories.length })}
                {repositories.length !== filteredRepositories.length && (
                  <span className="ml-1.5 text-accent-text">
                    {t('repositoryList.filtered-from-v1', { v1: repositories.length })}
                  </span>
                )}
              </span>
              {(analyzedCount > 0 || failedCount > 0 || unanalyzedCount > 0) && (
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                  {analyzedCount > 0 && (
                    <span>
                      · {analyzedCount} {t('repositoryList.ai-analyzed')}
                    </span>
                  )}
                  {failedCount > 0 && (
                    <span className="text-destructive">
                      · {failedCount} {t('repositoryList.analysis-failed')}
                    </span>
                  )}
                  {unanalyzedCount > 0 && (
                    <span>
                      · {unanalyzedCount} {t('repositoryList.unanalyzed')}
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>

          {!isLoading && (
            <div className="app-segmented-control shrink-0" role="group" aria-label={t('repositoryList.repository-layout')}>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => setRepositoryViewMode('grid')}
                aria-pressed={repositoryViewMode === 'grid'}
                aria-label={t('repositoryList.grid-view')}
                className="app-segmented-control-item"
                title={t('repositoryList.grid-view')}
              >
                <LayoutGrid className="size-3.5" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => setRepositoryViewMode('list')}
                aria-pressed={repositoryViewMode === 'list'}
                aria-label={t('repositoryList.list-view')}
                className="app-segmented-control-item"
                title={t('repositoryList.list-view')}
              >
                <List className="size-3.5" />
              </Button>
            </div>
          )}
        </div>
      </div>
      )}

      {/* Repository Grid / List (window-virtualized) */}
      <div
        ref={listContainerRef}
        className={repositoryViewMode === 'list'
          ? 'app-repository-list min-h-[200px]'
          : 'app-repository-grid app-repository-grid--virtual min-h-[200px]'}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
      >
        <div
          className="app-virtual-list-inner"
          data-virtual-blank-area="true"
          style={{ height: `${virtualizer.getTotalSize()}px`, position: 'relative', width: '100%' }}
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
                    isSelected={selectedRepoIds.has(repo.id)}
                    onSelect={handleSelectRepo}
                    selectionMode={showBulkToolbar}
                    isExitingSelection={isExitingSelection}
                    allCategories={allCategories}
                    viewMode="list"
                    onAskRepository={handleAskRepository}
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
                    isSelected={selectedRepoIds.has(repo.id)}
                    onSelect={handleSelectRepo}
                    selectionMode={showBulkToolbar}
                    isExitingSelection={isExitingSelection}
                    allCategories={allCategories}
                    viewMode="grid"
                    onAskRepository={handleAskRepository}
                  />
                ))}
              </div>
            );
          })}
        </div>
      </div>

      {/* Bulk Action Toolbar */}
      {showBulkToolbar && (
        <ErrorBoundary>
          <React.Suspense
            fallback={
              <LazyOverlayFallback
                variant="toolbar"
                title={t('common:overlayLoading.loading-bulk-actions')}
                onClose={() => {
                  setShowBulkToolbar(false);
                  setSelectedRepoIds(new Set());
                }}
              />
            }
          >
            <LazyBulkActionToolbar
              selectedCount={selectedRepoIds.size}
              repositories={selectedRepositories}
              allSelectedArchived={allSelectedArchived}
              unstarProgress={bulkActions.isUnstarring ? bulkActions.unstarProgress : null}
              onStopUnstar={bulkActions.requestStopUnstar}
              onSelectAll={handleSelectAll}
              onDeselectAll={handleDeselectAll}
              onBulkAction={handleBulkAction}
              onClose={() => {
                setIsExitingSelection(true);
                setTimeout(() => {
                  setShowBulkToolbar(false);
                  setSelectedRepoIds(new Set());
                  requestAnimationFrame(() => {
                    setIsExitingSelection(false);
                  });
                }, 250);
              }}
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
              repositories={selectedRepositories}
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
              repositories={selectedRepositories}
              onRestore={handleBulkRestore}
            />
          </React.Suspense>
        </ErrorBoundary>
      )}

      {batchStarDialog}
      {chatPortal}
      {globalHistorySheet}
    </div>
  );
};
