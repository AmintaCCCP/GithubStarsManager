import { useT } from '../i18n/useT';
import { Input } from './ui/input';
import { Button } from './ui/button';
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from './ui/popover';
import { TimelineCardSkeletonList } from './ui/skeleton';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  ChevronDown,
  ChevronRight,
  Code2,
  FileCode2,
  CircleHelp,
  LoaderCircle,
  Pause,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Square,
  SquareCheckBig,
  Star,
  Tag,
  User,
  X,
  ListFilter,
  CircleCheck,
  CircleDashed,
} from 'lucide-react';
import { GistCard } from './GistCard';
import { GistDetailModal } from './GistDetailModal';
import { GistEditorModal } from './GistEditorModal';
import { GistBulkActionToolbar } from './GistBulkActionToolbar';
import { AIAnalysisInlineProgressBar } from './AIAnalysisInlineProgressBar';
import { LiveStatusRegion, useProgressMilestoneAnnouncement } from './ui/live-status-region';
import { composeAccessibleName } from '../utils/accessibleName';
import {
  useGistActions,
  type GistCreateInput,
  type GistUpdateInput,
} from '../features/gists/hooks/useGistActions';
import { useAIConfigStatus } from '../hooks/useAIConfigStatus';
import { AISetupIndicatorDot, AISetupPopover } from './AISetupPopover';
import { useAppStore } from '../store/useAppStore';
import type { Gist, GistCategoryId } from '../types';
import {
  aggregateGistLanguages,
  aggregateGistTags,
  filterAndSortGists,
  getGistCategoryItems,
  getGistCombinedTags,
  resolveGistAiSearchResults,
} from '../utils/gistUtils';
import { WorkspacePageHeader } from './WorkspacePageHeader';
import { ContextSidebarBody } from './ContextSidebarBody';
import { useSafeWindowVirtualizer } from '../hooks/useSafeWindowVirtualizer';
import { useViewportMetrics } from '../hooks/useViewportMetrics';
import { useSearchShortcuts } from '../hooks/useSearchShortcuts';
import { useKeepAliveViewActive } from '../hooks/useKeepAliveViewActive';
import { GIST_FILTERS_RESET_EVENT } from '../features/command-palette/application/gistFilterReset';

const ESTIMATED_GIST_ROW_HEIGHT = 128;
const GIST_LIST_OVERSCAN = 4;

const categoryIcons = {
  all: FileCode2,
  starred: Star,
  mine: User,
};

const sortOptions = ['updated', 'created', 'name', 'files'] as const;
const gistCategories: GistCategoryId[] = ['all', 'starred', 'mine'];

export const GistView: React.FC = () => {
  const {
    user,
    gists,
    starredGists,
    gistSearchFilters,
    gistSearchResults,
    selectedGistCategory,

    setGistSearchFilters,
    setGistSearchResults,
    setSelectedGistCategory,
    setStarredGists,
    isRefreshing,
    isSearching,
    isAnalyzingAll,
    isAnalysisPaused = false,
    analysisProgress = { current: 0, total: 0 },
    togglePauseAnalysis,
    requestStopAnalysis,
    isMutating,
    bulkProgress,
    customTagsMap,
    pinnedTags,
    refreshGists,
    cancelRefreshGists,
    aiSearch: runAiSearch,
    cancelAiSearch,
    analyzeVisibleGists,
    fetchGistDetail,
    fetchGistForEdit,
    fetchGistFileRaw,
    submitGist,
    analyzeOne,
    unstarGist,
    deleteGist,
    addGistTag,
    removeGistTag,
    togglePinnedGistTag,
    bulkAddGistTags,
    bulkUnstarGists,
    bulkDeleteGists,
    cancelBulkOperation,
    copyGistPrimaryContent,
    exportGists,
    isAnalyzingGist,
    aiConfigStatus: hookAIConfigStatus,
  } = useGistActions();
  const isViewActive = useKeepAliveViewActive();
  const fallbackAIConfigStatus = useAIConfigStatus();
  const aiConfigStatus = hookAIConfigStatus ?? fallbackAIConfigStatus;
  const { viewportWidth } = useViewportMetrics();
  const listContainerRef = useRef<HTMLDivElement | null>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const t = useT('gists');
  const [query, setQuery] = useState(gistSearchFilters.query);
  const previousStoredQueryRef = useRef(gistSearchFilters.query);
  const [isComposing, setIsComposing] = useState(false);
  const [isAiSearchActive, setIsAiSearchActive] = useState(false);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [selectedLanguage, setSelectedLanguage] = useState<string | null>(null);
  const [isTagsExpanded, setIsTagsExpanded] = useState(true);
  const [isLanguagesExpanded, setIsLanguagesExpanded] = useState(true);
  const [isSelectionMode, setIsSelectionMode] = useState(false);
  const [selectedGistIds, setSelectedGistIds] = useState<Set<string>>(() => new Set());
  const lastSelectedIdRef = useRef<string | null>(null);
  const searchDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [detailGist, setDetailGist] = useState<Gist | null>(null);
  const [isDetailOpen, setIsDetailOpen] = useState(false);
  const [editingGist, setEditingGist] = useState<Gist | null>(null);
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const detailRequestSeqRef = useRef(0);
  const aiSearchSeqRef = useRef(0);
  const prevGistCategoryRef = useRef(selectedGistCategory);

  const cancelActiveAiSearch = useCallback(() => {
    aiSearchSeqRef.current += 1;
    cancelAiSearch?.();
  }, [cancelAiSearch]);

  useEffect(() => {
    if (prevGistCategoryRef.current !== selectedGistCategory) {
      prevGistCategoryRef.current = selectedGistCategory;
      cancelActiveAiSearch();
    }
  }, [selectedGistCategory, cancelActiveAiSearch]);

  const clearSearchDebounce = useCallback(() => {
    if (searchDebounceTimerRef.current !== null) {
      clearTimeout(searchDebounceTimerRef.current);
      searchDebounceTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearSearchDebounce, [clearSearchDebounce]);

  useSearchShortcuts({
    inputRef: searchInputRef,
    onFocusSearch: () => {
      searchInputRef.current?.focus();
    },
    onClearSearch: () => {
      clearSearchDebounce();
      cancelActiveAiSearch();
      aiSearchSnapshotRef.current = null;
      setIsAiSearchActive(false);
      setQuery('');
      setGistSearchFilters({ query: '' });
    },
  });

  const categoryItems = useMemo(
    () => ({
      all: getGistCategoryItems('all', gists, starredGists, user?.login),
      starred: getGistCategoryItems('starred', gists, starredGists, user?.login),
      mine: getGistCategoryItems('mine', gists, starredGists, user?.login),
    }),
    [gists, starredGists, user?.login],
  );

  const currentCategoryItems = categoryItems[selectedGistCategory];
  const tagSummaries = useMemo(
    () => aggregateGistTags(currentCategoryItems, customTagsMap, pinnedTags),
    [currentCategoryItems, customTagsMap, pinnedTags],
  );
  const combinedTagsByGistId = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const gist of currentCategoryItems) {
      map.set(gist.id, getGistCombinedTags(gist, customTagsMap).allTags);
    }
    return map;
  }, [currentCategoryItems, customTagsMap]);
  const languageSummaries = useMemo(
    () => aggregateGistLanguages(currentCategoryItems),
    [currentCategoryItems],
  );
  const hasActiveGistFilters =
    Boolean(gistSearchFilters.query.trim()) ||
    gistSearchFilters.isAnalyzed !== undefined ||
    selectedTag !== null ||
    selectedLanguage !== null;
  const clearGistFilters = () => {
    clearSearchDebounce();
    cancelActiveAiSearch();
    aiSearchSnapshotRef.current = null;
    setIsAiSearchActive(false);
    setQuery('');
    setSelectedTag(null);
    setSelectedLanguage(null);
    setGistSearchFilters({ query: '', isAnalyzed: undefined });
  };
  const analyzedGistCount = currentCategoryItems.filter(
    (gist) => !!gist.analyzed_at && !gist.analysis_failed,
  ).length;
  const needsAnalysisGistCount = currentCategoryItems.length - analyzedGistCount;
  const aiSearchSnapshotRef = useRef<{
    query: string;
    category: GistCategoryId;
    sortBy: typeof gistSearchFilters.sortBy;
    sortOrder: typeof gistSearchFilters.sortOrder;
    results: Gist[];
  } | null>(null);

  useEffect(() => {
    const extraFilters = {
      tag: selectedTag ?? undefined,
      language: selectedLanguage ?? undefined,
      customTagsMap,
    };
    const snapshot = aiSearchSnapshotRef.current;
    const matchesAiContext =
      snapshot &&
      snapshot.query === gistSearchFilters.query &&
      snapshot.category === selectedGistCategory;
    if (!matchesAiContext) {
      aiSearchSnapshotRef.current = null;
      setIsAiSearchActive(false);
      setGistSearchResults(
        filterAndSortGists(currentCategoryItems, gistSearchFilters, extraFilters),
      );
      return;
    }
    setIsAiSearchActive(true);
    const preserveAiOrder =
      snapshot.sortBy === gistSearchFilters.sortBy &&
      snapshot.sortOrder === gistSearchFilters.sortOrder;
    setGistSearchResults(
      resolveGistAiSearchResults(
        snapshot.results,
        currentCategoryItems,
        gistSearchFilters,
        preserveAiOrder,
        extraFilters,
      ),
    );
  }, [
    currentCategoryItems,
    gistSearchFilters,
    selectedGistCategory,
    selectedTag,
    selectedLanguage,
    customTagsMap,
    setGistSearchResults,
  ]);

  const selectedGists = useMemo(
    () => gistSearchResults.filter((item) => selectedGistIds.has(item.id)),
    [gistSearchResults, selectedGistIds],
  );
  useEffect(() => {
    if (selectedGistIds.size === 0) return;
    const visibleIds = new Set(gistSearchResults.map((item) => item.id));
    let hasStale = false;
    for (const id of selectedGistIds) {
      if (!visibleIds.has(id)) {
        hasStale = true;
        break;
      }
    }
    if (hasStale) {
      setSelectedGistIds((prev) => {
        const next = new Set<string>();
        for (const id of prev) {
          if (visibleIds.has(id)) next.add(id);
        }
        return next;
      });
    }
  }, [gistSearchResults, selectedGistIds]);
  const ownedSelectedCount = useMemo(
    () => selectedGists.filter((item) => item.owner?.login === user?.login).length,
    [selectedGists, user?.login],
  );
  const starredSelectedCount = useMemo(
    () => selectedGists.filter((item) => item.starred).length,
    [selectedGists],
  );

  const handleToggleSelectGist = useCallback(
    (gistId: string, shiftKey: boolean) => {
      setSelectedGistIds((prev) => {
        const next = new Set(prev);
        if (shiftKey && lastSelectedIdRef.current) {
          const startIdx = gistSearchResults.findIndex((g) => g.id === lastSelectedIdRef.current);
          const endIdx = gistSearchResults.findIndex((g) => g.id === gistId);
          if (startIdx >= 0 && endIdx >= 0) {
            const [from, to] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
            const shouldSelect = !prev.has(gistId);
            for (let i = from; i <= to; i += 1) {
              const id = gistSearchResults[i]?.id;
              if (!id) continue;
              if (shouldSelect) next.add(id);
              else next.delete(id);
            }
            lastSelectedIdRef.current = gistId;
            return next;
          }
        }
        if (next.has(gistId)) {
          next.delete(gistId);
        } else {
          next.add(gistId);
        }
        lastSelectedIdRef.current = gistId;
        return next;
      });
    },
    [gistSearchResults],
  );

  const handleExitSelectionMode = useCallback(() => {
    setIsSelectionMode(false);
    setSelectedGistIds(new Set());
    lastSelectedIdRef.current = null;
  }, []);

  const handleTagClick = useCallback((tag: string) => {
    setSelectedTag((prev) => (prev === tag ? null : tag));
  }, []);

  // Sync external updates to gistSearchFilters.query (e.g., Global Command Palette)
  // without overwriting active local typing or IME composition.
  useEffect(() => {
    if (gistSearchFilters.query === previousStoredQueryRef.current) return;
    previousStoredQueryRef.current = gistSearchFilters.query;
    clearSearchDebounce();
    if (gistSearchFilters.query === '') {
      cancelActiveAiSearch();
    }
    aiSearchSnapshotRef.current = null;
    setIsAiSearchActive(false);
    setQuery(gistSearchFilters.query);
  }, [gistSearchFilters.query, clearSearchDebounce, cancelActiveAiSearch]);

  useEffect(() => {
    const handleExternalReset = () => {
      clearSearchDebounce();
      cancelActiveAiSearch();
      aiSearchSnapshotRef.current = null;
      setIsAiSearchActive(false);
      setSelectedTag(null);
      setSelectedLanguage(null);
    };
    window.addEventListener(GIST_FILTERS_RESET_EVENT, handleExternalReset);
    return () => {
      window.removeEventListener(GIST_FILTERS_RESET_EVENT, handleExternalReset);
    };
  }, [clearSearchDebounce, cancelActiveAiSearch]);

  useEffect(() => {
    clearSearchDebounce();
    if (isComposing) return;
    if (query === gistSearchFilters.query) return;
    if (!query.trim()) {
      cancelActiveAiSearch();
      aiSearchSnapshotRef.current = null;
      setIsAiSearchActive(false);
      setGistSearchFilters({ query: '' });
      return;
    }
    searchDebounceTimerRef.current = setTimeout(() => {
      searchDebounceTimerRef.current = null;
      cancelActiveAiSearch();
      aiSearchSnapshotRef.current = null;
      setIsAiSearchActive(false);
      setGistSearchFilters({ query });
    }, 300);
    return clearSearchDebounce;
  }, [
    query,
    isComposing,
    gistSearchFilters.query,
    setGistSearchFilters,
    clearSearchDebounce,
    cancelActiveAiSearch,
  ]);

  const basicSearch = () => {
    clearSearchDebounce();
    cancelActiveAiSearch();
    aiSearchSnapshotRef.current = null;
    setIsAiSearchActive(false);
    setGistSearchFilters({ query });
  };

  const aiSearch = () => {
    clearSearchDebounce();
    aiSearchSnapshotRef.current = null;
    setIsAiSearchActive(false);
    const requestSeq = ++aiSearchSeqRef.current;
    const requestedQuery = query;
    const requestedCategory = selectedGistCategory;
    const requestedSortBy = gistSearchFilters.sortBy;
    const requestedSortOrder = gistSearchFilters.sortOrder;
    void runAiSearch(requestedQuery, currentCategoryItems, (results) => {
      if (requestSeq !== aiSearchSeqRef.current) return;
      aiSearchSnapshotRef.current = {
        query: requestedQuery,
        category: requestedCategory,
        sortBy: requestedSortBy,
        sortOrder: requestedSortOrder,
        results,
      };
      setIsAiSearchActive(true);
    });
  };

  const openDetail = useCallback(
    async (gist: Gist) => {
      const requestSeq = ++detailRequestSeqRef.current;
      setDetailGist(gist);
      setIsDetailOpen(true);
      const detail = await fetchGistDetail(gist);
      if (requestSeq !== detailRequestSeqRef.current || !detail) return;
      setDetailGist(detail);
    },
    [fetchGistDetail],
  );

  const handleEditGist = useCallback((target: Gist) => {
    setEditingGist(target);
    setIsEditorOpen(true);
  }, []);

  const handleUnstarredGist = useCallback(
    (gistId: string) => {
      const latestStarred = useAppStore.getState().starredGists;
      setStarredGists(latestStarred.filter((item) => item.id !== gistId));
    },
    [setStarredGists],
  );

  const handleSubmitGist = async (input: GistCreateInput | GistUpdateInput) => {
    return submitGist(input, editingGist);
  };

  useLayoutEffect(() => {
    if (!isViewActive) return;
    const node = listContainerRef.current;
    if (!node) return;
    const nextMargin = Math.max(0, Math.round(node.getBoundingClientRect().top + window.scrollY));
    setScrollMargin((prev) => (prev === nextMargin ? prev : nextMargin));
  }, [isViewActive, viewportWidth, gistSearchResults.length]);

  const resolvedDetailGist = useMemo(() => {
    if (!detailGist) return null;
    const latestFromStore =
      gists.find((item) => item.id === detailGist.id) ||
      starredGists.find((item) => item.id === detailGist.id);
    if (!latestFromStore) return detailGist;
    return {
      ...latestFromStore,
      files:
        Object.keys(detailGist.files || {}).length > 0 ? detailGist.files : latestFromStore.files,
    };
  }, [detailGist, gists, starredGists]);

  const estimateGistSize = useCallback(() => ESTIMATED_GIST_ROW_HEIGHT, []);
  const getGistItemKey = useCallback(
    (index: number) => gistSearchResults[index]?.id ?? index,
    [gistSearchResults],
  );

  const gistVirtualizer = useSafeWindowVirtualizer({
    count: gistSearchResults.length,
    estimateSize: estimateGistSize,
    getItemKey: getGistItemKey,
    overscan: GIST_LIST_OVERSCAN,
    scrollMargin,
  });

  const virtualGistItems = gistVirtualizer.getVirtualItems();

  const gistAnalysisAnnouncement = useProgressMilestoneAnnouncement({
    active: isAnalyzingAll && analysisProgress.total > 0,
    current: analysisProgress.current,
    total: analysisProgress.total,
    phase: isAnalysisPaused
      ? t('repositories:repositoryList.analysis-paused')
      : t('gistView.ai-analyze'),
    formatMessage: ({ current, total, percent, phase }) =>
      `${phase || t('gistView.ai-analyze')} ${current}/${total} (${percent}%)`,
  });

  return (
    <div className="route-workspace w-full">
      <aside
        data-context-sidebar="gists"
        aria-label={t('gistView.context-sidebar')}
        className="context-sidebar w-full lg:w-(--app-sidebar-width) lg:shrink-0 lg:self-start lg:overflow-visible! lg:max-h-none!"
      >
        <div className="context-sidebar-head min-h-[44px]! px-4! pt-3! pb-1.5!">
          <div className="flex min-w-0 items-center gap-1.5">
            <h2 className="app-side-title truncate text-label-lg! font-semibold!">
              {t('gistView.sidebar-title')}
            </h2>
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('gistView.gist-access-requires-the-gist-scope')}
                  className="size-5 rounded-full p-0 text-tertiary hover:bg-fill-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <CircleHelp className="size-3.5" aria-hidden="true" />
                </Button>
              </PopoverTrigger>
              <PopoverContent
                side="bottom"
                align="start"
                sideOffset={8}
                className="w-[300px] max-w-[calc(100vw-2rem)] rounded-xl p-3.5 text-left"
              >
                <div className="mb-1.5 flex items-start justify-between gap-2">
                  <h3 className="text-label-sm font-semibold leading-snug text-foreground">
                    {t('gistView.gist-access-requires-the-gist-scope')}
                  </h3>
                  <PopoverClose asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('app:readmeModal.close')}
                      className="-mr-1 -mt-0.5 size-5 shrink-0 rounded-md p-0 text-tertiary hover:bg-fill-hover hover:text-foreground"
                    >
                      <X className="size-3.5" aria-hidden="true" />
                    </Button>
                  </PopoverClose>
                </div>
                <p className="text-label-sm leading-relaxed text-secondary">
                  {t('gistView.if-your-private-gists-are-missing-or-you-cannot')}
                </p>
              </PopoverContent>
            </Popover>
          </div>
        </div>
        <ContextSidebarBody>
          <section className="app-side-section" aria-label={t('gistView.scope')}>
            <p className="app-section-label app-side-group-label">{t('gistView.scope')}</p>
            <div className="app-side-list">
              {gistCategories.map((categoryId) => {
                const Icon = categoryIcons[categoryId];
                const active = selectedGistCategory === categoryId;
                return (
                  <Button
                    key={categoryId}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      if (categoryId !== selectedGistCategory) {
                        cancelActiveAiSearch();
                      }
                      setSelectedGistCategory(categoryId);
                    }}
                    variant="ghost"
                    className="app-side-item justify-between"
                  >
                    <span className="app-side-item-label">
                      <Icon className="h-4 w-4" />
                      <span>{t(`gistView.category-${categoryId}`)}</span>
                    </span>
                    <span className="app-side-count">{categoryItems[categoryId].length}</span>
                  </Button>
                );
              })}
            </div>
          </section>

          <section className="app-side-section" aria-label={t('gistView.analysis-status')}>
            <p className="app-section-label app-side-group-label">
              {t('gistView.analysis-status')}
            </p>
            <div className="app-side-list">
              <Button
                type="button"
                aria-pressed={gistSearchFilters.isAnalyzed === undefined}
                onClick={() => setGistSearchFilters({ isAnalyzed: undefined })}
                variant="ghost"
                className="app-side-item justify-between"
              >
                <span className="app-side-item-label">
                  <ListFilter className="h-4 w-4" />
                  <span>{t('gistView.analysis-all')}</span>
                </span>
                <span className="app-side-count">{currentCategoryItems.length}</span>
              </Button>
              <Button
                type="button"
                aria-pressed={gistSearchFilters.isAnalyzed === true}
                onClick={() => setGistSearchFilters({ isAnalyzed: true })}
                variant="ghost"
                className="app-side-item justify-between"
              >
                <span className="app-side-item-label">
                  <CircleCheck className="h-4 w-4" />
                  <span>{t('gistView.analyzed')}</span>
                </span>
                <span className="app-side-count">{analyzedGistCount}</span>
              </Button>
              <Button
                type="button"
                aria-pressed={gistSearchFilters.isAnalyzed === false}
                onClick={() => setGistSearchFilters({ isAnalyzed: false })}
                variant="ghost"
                className="app-side-item justify-between"
              >
                <span className="app-side-item-label">
                  <CircleDashed className="h-4 w-4" />
                  <span>{t('gistView.needs-analysis')}</span>
                </span>
                <span className="app-side-count">{needsAnalysisGistCount}</span>
              </Button>
            </div>
          </section>

          {tagSummaries.length > 0 && (
            <section className="app-side-section" aria-label={t('gistTags.sidebar-title')}>
              <button
                type="button"
                aria-expanded={isTagsExpanded}
                aria-controls="gist-sidebar-tags-list"
                onClick={() => setIsTagsExpanded((prev) => !prev)}
                className="app-section-label app-side-group-label flex min-w-0 items-center justify-between gap-2 rounded-xs text-left hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="min-w-0 truncate">{t('gistTags.sidebar-title')}</span>
                {isTagsExpanded ? (
                  <ChevronDown className="size-3.5 shrink-0 text-tertiary" aria-hidden="true" />
                ) : (
                  <ChevronRight className="size-3.5 shrink-0 text-tertiary" aria-hidden="true" />
                )}
              </button>
              {isTagsExpanded && (
                <div id="gist-sidebar-tags-list" className="app-side-list">
                  {tagSummaries.map((item) => {
                    const active = selectedTag?.toLowerCase() === item.tag.toLowerCase();
                    return (
                      <div key={item.tag} className="group/tag relative w-full">
                        <Button
                          type="button"
                          aria-pressed={active}
                          onClick={() =>
                            setSelectedTag((prev) =>
                              prev?.toLowerCase() === item.tag.toLowerCase() ? null : item.tag,
                            )
                          }
                          variant="ghost"
                          className="app-side-item w-full min-w-0 justify-between group-hover/tag:pe-9! group-focus-within/tag:pe-9! aria-[pressed=false]:group-hover/tag:bg-fill-hover aria-[pressed=false]:group-focus-within/tag:bg-fill-hover"
                        >
                          <span className="app-side-item-label min-w-0">
                            <Tag className="size-3.5 shrink-0" aria-hidden="true" />
                            <span className="truncate">#{item.tag}</span>
                            {item.pinned && (
                              <Pin
                                className="size-3! shrink-0 text-accent-text!"
                                aria-hidden="true"
                              />
                            )}
                          </span>
                          <span className="app-side-count transition-opacity group-hover/tag:opacity-0 group-focus-within/tag:opacity-0">
                            {item.count}
                          </span>
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => togglePinnedGistTag(item.tag)}
                          aria-label={item.pinned ? t('gistTags.unpin-tag') : t('gistTags.pin-tag')}
                          title={item.pinned ? t('gistTags.unpin-tag') : t('gistTags.pin-tag')}
                          className={`pointer-events-none absolute top-1/2 right-1.5 size-6 -translate-y-1/2 rounded-xs opacity-0 transition-opacity group-hover/tag:pointer-events-auto group-hover/tag:opacity-100 group-focus-within/tag:pointer-events-auto group-focus-within/tag:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                            item.pinned
                              ? 'text-accent-text hover:bg-accent-tint'
                              : 'text-tertiary hover:bg-fill-hover hover:text-foreground'
                          }`}
                        >
                          <Pin className="size-3" aria-hidden="true" />
                        </Button>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {languageSummaries.length > 0 && (
            <section className="app-side-section" aria-label={t('gistTags.languages-title')}>
              <button
                type="button"
                aria-expanded={isLanguagesExpanded}
                aria-controls="gist-sidebar-languages-list"
                onClick={() => setIsLanguagesExpanded((prev) => !prev)}
                className="app-section-label app-side-group-label flex min-w-0 items-center justify-between gap-2 rounded-xs text-left hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="min-w-0 truncate">{t('gistTags.languages-title')}</span>
                {isLanguagesExpanded ? (
                  <ChevronDown className="size-3.5 shrink-0 text-tertiary" aria-hidden="true" />
                ) : (
                  <ChevronRight className="size-3.5 shrink-0 text-tertiary" aria-hidden="true" />
                )}
              </button>
              {isLanguagesExpanded && (
                <div id="gist-sidebar-languages-list" className="app-side-list">
                  {languageSummaries.map((item) => {
                    const active = selectedLanguage?.toLowerCase() === item.language.toLowerCase();
                    return (
                      <Button
                        key={item.language}
                        type="button"
                        aria-pressed={active}
                        onClick={() =>
                          setSelectedLanguage((prev) =>
                            prev?.toLowerCase() === item.language.toLowerCase()
                              ? null
                              : item.language,
                          )
                        }
                        variant="ghost"
                        className="app-side-item justify-between"
                      >
                        <span className="app-side-item-label min-w-0">
                          <Code2 className="size-3.5 shrink-0" aria-hidden="true" />
                          <span className="truncate">{item.language}</span>
                        </span>
                        <span className="app-side-count">{item.count}</span>
                      </Button>
                    );
                  })}
                </div>
              )}
            </section>
          )}
        </ContextSidebarBody>
        <div className="context-sidebar-foot">
          <div className="app-side-foot-status">
            <span className="app-status-dot" aria-hidden="true" />
            <span>{t(`gistView.category-${selectedGistCategory}`)}</span>
          </div>
          <div className="app-side-foot-meta">
            <span>{t('gistView.analyzed-count', { count: analyzedGistCount })}</span>
          </div>
        </div>
      </aside>

      <section className="workspace-content app-workspace-content w-full min-w-0 flex-1 space-y-4 lg:self-start">
        <WorkspacePageHeader
          eyebrow={t('gistView.library-label')}
          title={t('app:header.menu-gists')}
          meta={
            <>
              <span className="app-workspace-meta-pill">
                {t('gistView.gist-count', { count: gistSearchResults.length })}
              </span>
              {gistSearchFilters.query &&
                (isAiSearchActive ? (
                  <span className="inline-flex items-center gap-1 text-accent-text">
                    <Bot className="size-3.5" aria-hidden="true" />
                    <span>{t('gistView.ai-search-active')}</span>
                  </span>
                ) : (
                  <span className="text-accent-text">{t('gistView.search-applied')}</span>
                ))}
            </>
          }
        />
        <div className="ui-toolbar app-page-toolbar app-gist-toolbar">
          <div className="flex flex-col gap-2.5">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-tertiary" />
                <Input
                  ref={searchInputRef}
                  value={query}
                  onChange={(event) => {
                    const nextValue = event.target.value;
                    if (isSearching && nextValue !== query) {
                      cancelActiveAiSearch();
                    }
                    setQuery(nextValue);
                    if (!nextValue.trim()) {
                      clearSearchDebounce();
                      cancelActiveAiSearch();
                      aiSearchSnapshotRef.current = null;
                      setIsAiSearchActive(false);
                      setGistSearchFilters({ query: '' });
                    }
                  }}
                  onCompositionStart={() => {
                    setIsComposing(true);
                    clearSearchDebounce();
                  }}
                  onCompositionEnd={() => {
                    setIsComposing(false);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing && !isComposing) {
                      basicSearch();
                    }
                  }}
                  aria-label={t('gistView.search-gists-filenames-or-summaries')}
                  className="w-full pl-8 pr-8"
                  placeholder={t('gistView.search-gists-filenames-summaries')}
                />
                {query && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => {
                      clearSearchDebounce();
                      cancelActiveAiSearch();
                      aiSearchSnapshotRef.current = null;
                      setIsAiSearchActive(false);
                      setQuery('');
                      setGistSearchFilters({ query: '' });
                    }}
                    aria-label={t('gistView.clear-search')}
                    title={t('gistView.clear-search')}
                    className="absolute right-1 top-1/2 -translate-y-1/2 text-tertiary hover:text-foreground"
                  >
                    <X className="size-3.5" />
                  </Button>
                )}
              </div>
              {aiConfigStatus.isConfigured ? (
                isSearching ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="lg"
                    onClick={cancelActiveAiSearch}
                    className="gap-1.5 border-destructive/40 bg-destructive-tint/40 text-destructive hover:bg-destructive-tint hover:text-destructive"
                  >
                    <Square className="size-3 fill-current" aria-hidden="true" />
                    {t('gistView.cancel-ai-search')}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="secondary"
                    size="lg"
                    onClick={aiSearch}
                    disabled={!query.trim()}
                    className={`gap-1.5 ${
                      isAiSearchActive
                        ? 'bg-accent-tint text-accent-text shadow-[0_0_0_1px_var(--accent-tint-strong)] hover:bg-accent-tint-strong hover:text-accent-text'
                        : ''
                    }`}
                  >
                    <Bot className="size-3.5" aria-hidden="true" />
                    {t('gistView.ai-search')}
                  </Button>
                )
              ) : (
                <AISetupPopover reason={aiConfigStatus.reason} align="end">
                  <Button type="button" variant="secondary" size="lg" className="gap-1.5">
                    <Bot className="size-3.5" aria-hidden="true" />
                    <span>{t('gistView.ai-search')}</span>
                    <AISetupIndicatorDot />
                  </Button>
                </AISetupPopover>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {aiConfigStatus.isConfigured ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={analyzeVisibleGists}
                    disabled={isAnalyzingAll || gistSearchResults.length === 0}
                    className="gap-1.5"
                  >
                    {isAnalyzingAll ? (
                      isAnalysisPaused ? (
                        <Pause className="size-3.5" aria-hidden="true" />
                      ) : (
                        <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                      )
                    ) : (
                      <Bot className="size-3.5" aria-hidden="true" />
                    )}
                    {t('gistView.ai-analyze')}
                  </Button>
                ) : (
                  <AISetupPopover reason={aiConfigStatus.reason} align="start">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={gistSearchResults.length === 0}
                      className="gap-1.5 text-secondary hover:text-foreground"
                    >
                      <Bot className="size-3.5" />
                      <span>{t('gistView.ai-analyze')}</span>
                      <AISetupIndicatorDot />
                    </Button>
                  </AISetupPopover>
                )}
                <LiveStatusRegion message={gistAnalysisAnnouncement} />
                {isAnalyzingAll && analysisProgress.total > 0 && (
                  <AIAnalysisInlineProgressBar
                    current={analysisProgress.current}
                    total={analysisProgress.total}
                    isPaused={isAnalysisPaused}
                    onTogglePause={() => togglePauseAnalysis?.()}
                    onStop={() => requestStopAnalysis?.()}
                    ariaLabel={`${t('gistView.ai-analyze')} ${analysisProgress.current}/${analysisProgress.total}`}
                  />
                )}
                <Button
                  type="button"
                  variant={isSelectionMode ? 'secondary' : 'outline'}
                  onClick={() => {
                    if (isSelectionMode) {
                      handleExitSelectionMode();
                    } else {
                      setIsSelectionMode(true);
                    }
                  }}
                  className={`gap-1.5 ${isSelectionMode ? 'bg-accent-tint text-accent-text' : ''}`}
                >
                  <SquareCheckBig className="size-3.5" aria-hidden="true" />
                  {t('gistBulk.toggle-selection')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={refreshGists}
                  disabled={isRefreshing}
                  className="gap-1.5"
                >
                  <RefreshCw className={`size-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                  {t('gistView.sync')}
                </Button>
                {isRefreshing && cancelRefreshGists && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={cancelRefreshGists}
                    className="gap-1.5"
                  >
                    <X className="size-3.5" aria-hidden="true" />
                    {t('common:githubStatus.cancel')}
                  </Button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="md"
                      aria-label={composeAccessibleName(
                        t(`gistView.sort-${gistSearchFilters.sortBy}`),
                        t('gistView.gist-sort-order'),
                      )}
                      className="h-control w-40 justify-between! gap-1.5 rounded-md border border-default bg-sunken px-2.5 text-left! font-medium hover:border-alpha-strong"
                    >
                      <span className="truncate text-left">
                        {t(`gistView.sort-${gistSearchFilters.sortBy}`)}
                      </span>
                      <ChevronDown className="size-3.5 shrink-0 text-tertiary" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="w-48">
                    <DropdownMenuRadioGroup
                      value={gistSearchFilters.sortBy}
                      onValueChange={(value) => {
                        if (sortOptions.some((option) => option === value)) {
                          setGistSearchFilters({ sortBy: value as (typeof sortOptions)[number] });
                        }
                      }}
                    >
                      {sortOptions.map((option) => (
                        <DropdownMenuRadioItem
                          key={option}
                          value={option}
                          className={
                            gistSearchFilters.sortBy === option
                              ? 'bg-fill-selected text-foreground font-medium'
                              : undefined
                          }
                        >
                          {t(`gistView.sort-${option}`)}
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() =>
                    setGistSearchFilters({
                      sortOrder: gistSearchFilters.sortOrder === 'desc' ? 'asc' : 'desc',
                    })
                  }
                >
                  {gistSearchFilters.sortOrder === 'desc' ? t('gistView.desc') : t('gistView.asc')}
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  onClick={() => {
                    setEditingGist(null);
                    setIsEditorOpen(true);
                  }}
                  className="gap-1.5"
                >
                  <Plus className="size-3.5" />
                  {t('gistView.new')}
                </Button>
              </div>
            </div>
          </div>
        </div>

        {gistSearchResults.length > 0 ? (
          <div ref={listContainerRef} className="app-flat-list app-gist-list">
            <div
              className="app-virtual-list-inner"
              style={{
                height: `${gistVirtualizer.getTotalSize()}px`,
                position: 'relative',
                width: '100%',
              }}
            >
              {virtualGistItems.map((virtualRow) => {
                const gist = gistSearchResults[virtualRow.index];
                if (!gist) return null;
                return (
                  <div
                    key={virtualRow.key}
                    data-index={virtualRow.index}
                    data-last-row={
                      virtualRow.index === gistSearchResults.length - 1 ? 'true' : undefined
                    }
                    ref={gistVirtualizer.measureElement}
                    className="app-virtual-list-row"
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${virtualRow.start - gistVirtualizer.options.scrollMargin}px)`,
                    }}
                  >
                    <GistCard
                      gist={gist}
                      isMine={gist.owner?.login === user?.login}
                      isAnalyzing={isAnalyzingGist(gist.id)}
                      isMutating={isMutating}
                      selectionMode={isSelectionMode}
                      isSelected={selectedGistIds.has(gist.id)}
                      onToggleSelect={handleToggleSelectGist}
                      tags={combinedTagsByGistId.get(gist.id)}
                      onTagClick={handleTagClick}
                      onOpen={openDetail}
                      onEdit={handleEditGist}
                      onUnstarred={handleUnstarredGist}
                      onAnalyze={analyzeOne}
                      aiConfigStatus={aiConfigStatus}
                      onCopyContent={copyGistPrimaryContent}
                      onUnstar={unstarGist}
                      onDelete={deleteGist}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        ) : isRefreshing || isSearching ? (
          <TimelineCardSkeletonList
            label={isSearching ? t('app:codeSearchView.searching') : t('app:backendPanel.syncing')}
          />
        ) : (
          <div className="ui-empty-state app-empty-state border-0">
            <FileCode2 className="size-10 stroke-[1.5] text-tertiary" aria-hidden="true" />
            <p className="app-empty-description">
              {currentCategoryItems.length > 0 || hasActiveGistFilters
                ? t('gistView.no-gists-match-the-current-filters')
                : t('gistView.no-gists-yet-sync-to-fetch-data-or-create-a-new')}
            </p>
            {currentCategoryItems.length > 0 || hasActiveGistFilters ? (
              <Button
                type="button"
                variant="outline"
                size="md"
                onClick={clearGistFilters}
                className="mt-2 gap-1.5"
              >
                <X className="size-3.5" aria-hidden="true" />
                {t('gistView.clear-all-filters')}
              </Button>
            ) : (
              <div className="mt-2 flex flex-wrap items-center justify-center gap-2.5">
                <Button
                  type="button"
                  variant="primary"
                  size="lg"
                  onClick={refreshGists}
                  disabled={isRefreshing}
                  className="gap-1.5"
                >
                  <RefreshCw
                    className={`size-3.5 ${isRefreshing ? 'animate-spin' : ''}`}
                    aria-hidden="true"
                  />
                  {t('gistView.sync-gists')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  onClick={() => {
                    setEditingGist(null);
                    setIsEditorOpen(true);
                  }}
                  className="gap-1.5"
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  {t('gistView.create-new-gist')}
                </Button>
              </div>
            )}
          </div>
        )}
      </section>

      <GistDetailModal
        gist={resolvedDetailGist}
        isOpen={isDetailOpen}
        onClose={() => setIsDetailOpen(false)}
        isMine={Boolean(resolvedDetailGist && resolvedDetailGist.owner?.login === user?.login)}
        isAnalyzing={resolvedDetailGist ? isAnalyzingGist(resolvedDetailGist.id) : false}
        isMutating={isMutating}
        aiConfigStatus={aiConfigStatus}
        customTags={resolvedDetailGist ? (customTagsMap[resolvedDetailGist.id] ?? []) : []}
        onAddTag={addGistTag}
        onRemoveTag={removeGistTag}
        onTagClick={handleTagClick}
        onAnalyze={analyzeOne}
        onEdit={(target) => {
          setIsDetailOpen(false);
          handleEditGist(target);
        }}
        onUnstar={(target) => unstarGist(target, handleUnstarredGist)}
        onDelete={(target) =>
          deleteGist(target, () => {
            setIsDetailOpen(false);
            setDetailGist(null);
          })
        }
      />
      <GistBulkActionToolbar
        isVisible={isSelectionMode}
        selectedCount={selectedGists.length}
        totalVisibleCount={gistSearchResults.length}
        ownedSelectedCount={ownedSelectedCount}
        starredSelectedCount={starredSelectedCount}
        bulkProgress={bulkProgress}
        onSelectAll={() => setSelectedGistIds(new Set(gistSearchResults.map((g) => g.id)))}
        onClearSelection={() => {
          setSelectedGistIds(new Set());
          lastSelectedIdRef.current = null;
        }}
        onBulkAddTag={(tag) =>
          bulkAddGistTags(
            selectedGists.map((g) => g.id),
            tag,
          )
        }
        onBulkExport={(format) => void exportGists(selectedGists, format)}
        onBulkUnstar={async () => {
          const result = await bulkUnstarGists(selectedGists);
          if (result.succeeded > 0) {
            setSelectedGistIds(new Set());
            lastSelectedIdRef.current = null;
          }
        }}
        onBulkDelete={async () => {
          const result = await bulkDeleteGists(selectedGists);
          if (result.succeeded > 0) {
            setSelectedGistIds(new Set());
            lastSelectedIdRef.current = null;
          }
        }}
        onCancelBulk={cancelBulkOperation}
        onClose={handleExitSelectionMode}
      />
      <GistEditorModal
        gist={editingGist}
        isOpen={isEditorOpen}
        onClose={() => setIsEditorOpen(false)}
        onSubmit={handleSubmitGist}
        loadGistDetail={fetchGistForEdit}
        fetchGistFileRaw={fetchGistFileRaw}
      />
    </div>
  );
};
