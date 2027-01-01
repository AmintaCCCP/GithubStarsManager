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
  Check,
  ChevronDown,
  ChevronRight,
  Code2,
  FileCode2,
  Folder,
  FolderOpen,
  FolderPlus,
  HardDrive,
  Key,
  CircleHelp,
  LoaderCircle,
  Pause,
  PenLine,
  Pin,
  Plus,
  RefreshCw,
  Search,
  Square,
  SquareCheckBig,
  Star,
  Tag,
  Trash2,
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
import { useGistActions, type GistSubmitInput } from '../features/gists/hooks/useGistActions';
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
  isLocalGist,
  resolveGistAiSearchResults,
  resolveGistEmptyState,
} from '../utils/gistUtils';
import { navigateToSettingsTab } from '../utils/settingsNavigation';
import {
  buildFolderTree,
  computeFolderSnippetCounts,
  formatFolderPath,
  getFolderPath,
  MAX_GIST_FOLDER_DEPTH,
  UNCATEGORIZED_FOLDER_ID,
  type GistFolderTreeNode,
} from '../utils/gistFolderUtils';
import { WorkspacePageHeader } from './WorkspacePageHeader';
import { ContextSidebarBody } from './ContextSidebarBody';
import { useSafeWindowVirtualizer } from '../hooks/useSafeWindowVirtualizer';
import { useViewportMetrics } from '../hooks/useViewportMetrics';
import { useSearchShortcuts } from '../hooks/useSearchShortcuts';
import { useKeepAliveViewActive } from '../hooks/useKeepAliveViewActive';
import { GIST_FILTERS_RESET_EVENT } from '../features/command-palette/application/gistFilterReset';

const ESTIMATED_GIST_ROW_HEIGHT = 128;
const GIST_LIST_OVERSCAN = 4;

const categoryIcons: Record<GistCategoryId, React.ComponentType<{ className?: string }>> = {
  all: FileCode2,
  local: HardDrive,
  starred: Star,
  mine: User,
};

const sortOptions = ['updated', 'created', 'name', 'files'] as const;
const gistCategories: GistCategoryId[] = ['all', 'local', 'starred', 'mine'];

export const GistView: React.FC = () => {
  const {
    user,
    githubToken,
    gists,
    starredGists,
    localSnippets = [],
    gistFolders = [],
    snippetFolderMap = {},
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
    publishLocalSnippetToGist,
    createGistFolder,
    renameGistFolder,
    deleteGistFolder,
    moveGistsToFolder,
    isAnalyzingGist,
    aiConfigStatus: hookAIConfigStatus,
  } = useGistActions();
  const hasGitHubToken = Boolean(githubToken);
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
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [isFoldersExpanded, setIsFoldersExpanded] = useState(true);
  const [collapsedFolderIds, setCollapsedFolderIds] = useState<Set<string>>(() => new Set());
  const [creatingFolderParentId, setCreatingFolderParentId] = useState<string | null | undefined>(
    undefined,
  );
  const [newFolderName, setNewFolderName] = useState('');
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renamingFolderName, setRenamingFolderName] = useState('');
  const [dragOverFolderId, setDragOverFolderId] = useState<string | null>(null);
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
      all: getGistCategoryItems('all', gists, starredGists, user?.login, localSnippets),
      local: getGistCategoryItems('local', gists, starredGists, user?.login, localSnippets),
      starred: getGistCategoryItems('starred', gists, starredGists, user?.login, localSnippets),
      mine: getGistCategoryItems('mine', gists, starredGists, user?.login, localSnippets),
    }),
    [gists, starredGists, user?.login, localSnippets],
  );

  const currentCategoryItems = categoryItems[selectedGistCategory] ?? categoryItems.all;
  const folderTree = useMemo(() => buildFolderTree(gistFolders), [gistFolders]);
  const folderCounts = useMemo(
    () => computeFolderSnippetCounts(currentCategoryItems, gistFolders, snippetFolderMap),
    [currentCategoryItems, gistFolders, snippetFolderMap],
  );
  const folderPathsByGistId = useMemo(() => {
    const map = new Map<string, { folderId: string; path: string }>();
    for (const item of currentCategoryItems) {
      const assignedId = snippetFolderMap[item.id] ?? item.folderId ?? null;
      if (!assignedId) continue;
      const pathStr = formatFolderPath(assignedId, gistFolders);
      if (pathStr) {
        map.set(item.id, { folderId: assignedId, path: pathStr });
      }
    }
    return map;
  }, [currentCategoryItems, gistFolders, snippetFolderMap]);
  const activeFolderBreadcrumb = useMemo(() => {
    if (!selectedFolderId || selectedFolderId === UNCATEGORIZED_FOLDER_ID) return [];
    return getFolderPath(selectedFolderId, gistFolders);
  }, [selectedFolderId, gistFolders]);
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
  const hasNonFolderGistFilters =
    Boolean(gistSearchFilters.query.trim()) ||
    gistSearchFilters.isAnalyzed !== undefined ||
    selectedTag !== null ||
    selectedLanguage !== null;
  const emptyStateKind = resolveGistEmptyState({
    selectedCategory: selectedGistCategory,
    hasGitHubToken,
    selectedFolderId,
    hasNonFolderFilters: hasNonFolderGistFilters,
    categoryItemCount: currentCategoryItems.length,
  });
  const selectedFolderName =
    activeFolderBreadcrumb.length > 0
      ? activeFolderBreadcrumb[activeFolderBreadcrumb.length - 1].name
      : '';
  const clearGistFilters = () => {
    clearSearchDebounce();
    cancelActiveAiSearch();
    aiSearchSnapshotRef.current = null;
    setIsAiSearchActive(false);
    setQuery('');
    setSelectedFolderId(null);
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
      folderId: selectedFolderId ?? undefined,
      folders: gistFolders,
      snippetFolderMap,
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
    selectedFolderId,
    gistFolders,
    snippetFolderMap,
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
    () =>
      selectedGists.filter((item) => isLocalGist(item) || item.owner?.login === user?.login).length,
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

  const handleFolderClick = useCallback((folderId: string) => {
    setSelectedFolderId(folderId);
  }, []);

  const handleMoveSingleGistToFolder = useCallback(
    (gistId: string, targetFolderId: string | null) =>
      moveGistsToFolder?.([gistId], targetFolderId),
    [moveGistsToFolder],
  );

  const handlePublishLocalSnippet = useCallback(
    async (snippet: Gist, isPublic: boolean) => {
      await publishLocalSnippetToGist(snippet, isPublic);
    },
    [publishLocalSnippetToGist],
  );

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
      setSelectedFolderId(null);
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

  const handleSubmitGist = async (input: GistSubmitInput) => {
    return submitGist(input, editingGist);
  };

  const handleCreateFolderSubmit = async () => {
    if (creatingFolderParentId === undefined || !createGistFolder) return;
    const created = await createGistFolder(newFolderName, creatingFolderParentId);
    if (created) {
      setCreatingFolderParentId(undefined);
      setNewFolderName('');
      if (creatingFolderParentId) {
        setCollapsedFolderIds((prev) => {
          const next = new Set(prev);
          next.delete(creatingFolderParentId);
          return next;
        });
      }
    }
  };

  const handleRenameFolderSubmit = async () => {
    if (!renamingFolderId || !renameGistFolder) return;
    const ok = await renameGistFolder(renamingFolderId, renamingFolderName);
    if (ok) {
      setRenamingFolderId(null);
      setRenamingFolderName('');
    }
  };

  const handleDeleteFolder = async (folderId: string) => {
    if (!deleteGistFolder) return;
    const result = await deleteGistFolder(folderId);
    if (result.deleted && selectedFolderId === folderId) {
      setSelectedFolderId(result.fallbackFolderId);
    }
  };

  const handleFolderDrop = (event: React.DragEvent, targetFolderId: string | null) => {
    event.preventDefault();
    setDragOverFolderId(null);
    const draggedId =
      event.dataTransfer.getData('application/x-gsm-gist-id') ||
      event.dataTransfer.getData('text/plain');
    if (draggedId && moveGistsToFolder) {
      void moveGistsToFolder([draggedId], targetFolderId);
    }
  };

  const handleFolderDragOver = (event: React.DragEvent, targetKey: string) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (dragOverFolderId !== targetKey) {
      setDragOverFolderId(targetKey);
    }
  };

  const renderFolderTreeNodes = (nodes: GistFolderTreeNode[]): React.ReactNode =>
    nodes.map((node) => {
      const { folder, children, depth } = node;
      const isExpanded = !collapsedFolderIds.has(folder.id);
      const isActive = selectedFolderId === folder.id;
      const isDragOver = dragOverFolderId === folder.id;
      const isRenaming = renamingFolderId === folder.id;
      const isCreatingChild = creatingFolderParentId === folder.id;
      const count = folderCounts.byFolderId[folder.id] ?? 0;

      return (
        <div key={folder.id} className="w-full">
          {isRenaming ? (
            <div
              className="flex items-center gap-1 py-1"
              style={{ paddingLeft: `${depth * 14 + 6}px` }}
            >
              <Input
                value={renamingFolderName}
                onChange={(event) => setRenamingFolderName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void handleRenameFolderSubmit();
                  } else if (event.key === 'Escape') {
                    setRenamingFolderId(null);
                    setRenamingFolderName('');
                  }
                }}
                aria-label={t('gistFolders.rename-folder')}
                className="h-7 flex-1 text-caption"
                autoFocus
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => void handleRenameFolderSubmit()}
                aria-label={t('gistEditorModal.save')}
                className="size-6 shrink-0 text-accent-text"
              >
                <Check className="size-3.5" aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => {
                  setRenamingFolderId(null);
                  setRenamingFolderName('');
                }}
                aria-label={t('gistEditorModal.cancel')}
                className="size-6 shrink-0 text-tertiary"
              >
                <X className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          ) : (
            <div
              className={`group/folder relative flex w-full items-center rounded-md transition-colors ${
                isDragOver ? 'bg-accent-tint/50 ring-1 ring-accent-solid/40' : ''
              }`}
              onDragOver={(event) => handleFolderDragOver(event, folder.id)}
              onDragLeave={() => {
                if (dragOverFolderId === folder.id) setDragOverFolderId(null);
              }}
              onDrop={(event) => handleFolderDrop(event, folder.id)}
            >
              <div
                className="flex min-w-0 flex-1 items-center"
                style={{ paddingLeft: `${depth * 14}px` }}
              >
                {children.length > 0 ? (
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    aria-label={
                      isExpanded ? t('gistFolders.collapse-folder') : t('gistFolders.expand-folder')
                    }
                    onClick={() =>
                      setCollapsedFolderIds((prev) => {
                        const next = new Set(prev);
                        if (next.has(folder.id)) next.delete(folder.id);
                        else next.add(folder.id);
                        return next;
                      })
                    }
                    className="flex size-5 shrink-0 items-center justify-center rounded-xs text-tertiary hover:text-foreground"
                  >
                    {isExpanded ? (
                      <ChevronDown className="size-3" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="size-3" aria-hidden="true" />
                    )}
                  </button>
                ) : (
                  <span className="size-5 shrink-0" aria-hidden="true" />
                )}
                <Button
                  type="button"
                  variant="ghost"
                  aria-pressed={isActive}
                  onClick={() => setSelectedFolderId(isActive ? null : folder.id)}
                  className="app-side-item min-w-0 flex-1 justify-between px-1.5! group-hover/folder:pe-16! group-focus-within/folder:pe-16!"
                >
                  <span className="app-side-item-label min-w-0">
                    {isActive || (isExpanded && children.length > 0) ? (
                      <FolderOpen className="size-3.5 shrink-0" aria-hidden="true" />
                    ) : (
                      <Folder className="size-3.5 shrink-0" aria-hidden="true" />
                    )}
                    <span className="truncate">{folder.name}</span>
                  </span>
                  <span className="app-side-count transition-opacity group-hover/folder:opacity-0 group-focus-within/folder:opacity-0">
                    {count}
                  </span>
                </Button>
              </div>
              <div className="pointer-events-none absolute top-1/2 right-1 flex -translate-y-1/2 items-center gap-0.5 opacity-0 transition-opacity group-hover/folder:pointer-events-auto group-hover/folder:opacity-100 group-focus-within/folder:pointer-events-auto group-focus-within/folder:opacity-100">
                {depth + 1 < MAX_GIST_FOLDER_DEPTH && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => {
                      setCreatingFolderParentId(folder.id);
                      setNewFolderName('');
                      setCollapsedFolderIds((prev) => {
                        const next = new Set(prev);
                        next.delete(folder.id);
                        return next;
                      });
                    }}
                    aria-label={t('gistFolders.new-subfolder')}
                    title={t('gistFolders.new-subfolder')}
                    className="size-5 rounded-xs p-0 text-tertiary hover:bg-fill-hover hover:text-foreground"
                  >
                    <FolderPlus className="size-3" aria-hidden="true" />
                  </Button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => {
                    setRenamingFolderId(folder.id);
                    setRenamingFolderName(folder.name);
                  }}
                  aria-label={t('gistFolders.rename-folder')}
                  title={t('gistFolders.rename-folder')}
                  className="size-5 rounded-xs p-0 text-tertiary hover:bg-fill-hover hover:text-foreground"
                >
                  <PenLine className="size-3" aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => void handleDeleteFolder(folder.id)}
                  aria-label={t('gistFolders.delete-folder-title')}
                  title={t('gistFolders.delete-folder-title')}
                  className="size-5 rounded-xs p-0 text-tertiary hover:bg-destructive-tint hover:text-destructive"
                >
                  <Trash2 className="size-3" aria-hidden="true" />
                </Button>
              </div>
            </div>
          )}

          {isCreatingChild && (
            <div
              className="flex items-center gap-1 py-1"
              style={{ paddingLeft: `${(depth + 1) * 14 + 6}px` }}
            >
              <Input
                value={newFolderName}
                onChange={(event) => setNewFolderName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void handleCreateFolderSubmit();
                  } else if (event.key === 'Escape') {
                    setCreatingFolderParentId(undefined);
                    setNewFolderName('');
                  }
                }}
                placeholder={t('gistFolders.folder-name-placeholder')}
                aria-label={t('gistFolders.folder-name-placeholder')}
                className="h-7 flex-1 text-caption"
                autoFocus
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => void handleCreateFolderSubmit()}
                aria-label={t('gistEditorModal.save')}
                className="size-6 shrink-0 text-accent-text"
              >
                <Check className="size-3.5" aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => {
                  setCreatingFolderParentId(undefined);
                  setNewFolderName('');
                }}
                aria-label={t('gistEditorModal.cancel')}
                className="size-6 shrink-0 text-tertiary"
              >
                <X className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          )}

          {isExpanded && children.length > 0 && renderFolderTreeNodes(children)}
        </div>
      );
    });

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
      localSnippets.find((item) => item.id === detailGist.id) ||
      gists.find((item) => item.id === detailGist.id) ||
      starredGists.find((item) => item.id === detailGist.id);
    if (!latestFromStore) return detailGist;
    return {
      ...latestFromStore,
      files:
        Object.keys(detailGist.files || {}).length > 0 ? detailGist.files : latestFromStore.files,
    };
  }, [detailGist, gists, localSnippets, starredGists]);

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

          <section className="app-side-section" aria-label={t('gistFolders.sidebar-title')}>
            <div className="flex items-center justify-between gap-1">
              <button
                type="button"
                aria-expanded={isFoldersExpanded}
                aria-controls="gist-sidebar-folders-list"
                onClick={() => setIsFoldersExpanded((prev) => !prev)}
                className="app-section-label app-side-group-label flex min-w-0 flex-1 items-center justify-between gap-2 rounded-xs text-left hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="min-w-0 truncate">{t('gistFolders.sidebar-title')}</span>
                {isFoldersExpanded ? (
                  <ChevronDown className="size-3.5 shrink-0 text-tertiary" aria-hidden="true" />
                ) : (
                  <ChevronRight className="size-3.5 shrink-0 text-tertiary" aria-hidden="true" />
                )}
              </button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => {
                  setIsFoldersExpanded(true);
                  setCreatingFolderParentId(null);
                  setNewFolderName('');
                }}
                aria-label={t('gistFolders.new-folder')}
                title={t('gistFolders.new-folder')}
                className="size-6 shrink-0 rounded-xs p-0 text-tertiary hover:bg-fill-hover hover:text-foreground"
              >
                <FolderPlus className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
            {isFoldersExpanded && (
              <div id="gist-sidebar-folders-list" className="app-side-list">
                <Button
                  type="button"
                  variant="ghost"
                  aria-pressed={selectedFolderId === null}
                  onClick={() => setSelectedFolderId(null)}
                  className="app-side-item justify-between"
                >
                  <span className="app-side-item-label">
                    <Folder className="size-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">{t('gistFolders.all-folders')}</span>
                  </span>
                  <span className="app-side-count">{currentCategoryItems.length}</span>
                </Button>
                <div
                  className={`rounded-md transition-colors ${
                    dragOverFolderId === UNCATEGORIZED_FOLDER_ID
                      ? 'bg-accent-tint/50 ring-1 ring-accent-solid/40'
                      : ''
                  }`}
                  onDragOver={(event) => handleFolderDragOver(event, UNCATEGORIZED_FOLDER_ID)}
                  onDragLeave={() => {
                    if (dragOverFolderId === UNCATEGORIZED_FOLDER_ID) setDragOverFolderId(null);
                  }}
                  onDrop={(event) => handleFolderDrop(event, null)}
                >
                  <Button
                    type="button"
                    variant="ghost"
                    aria-pressed={selectedFolderId === UNCATEGORIZED_FOLDER_ID}
                    onClick={() =>
                      setSelectedFolderId(
                        selectedFolderId === UNCATEGORIZED_FOLDER_ID
                          ? null
                          : UNCATEGORIZED_FOLDER_ID,
                      )
                    }
                    className="app-side-item w-full justify-between"
                  >
                    <span className="app-side-item-label">
                      <FileCode2 className="size-3.5 shrink-0" aria-hidden="true" />
                      <span className="truncate">{t('gistFolders.uncategorized')}</span>
                    </span>
                    <span className="app-side-count">{folderCounts.uncategorized}</span>
                  </Button>
                </div>

                {creatingFolderParentId === null && (
                  <div className="flex items-center gap-1 px-1.5 py-1">
                    <Input
                      value={newFolderName}
                      onChange={(event) => setNewFolderName(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                          event.preventDefault();
                          void handleCreateFolderSubmit();
                        } else if (event.key === 'Escape') {
                          setCreatingFolderParentId(undefined);
                          setNewFolderName('');
                        }
                      }}
                      placeholder={t('gistFolders.folder-name-placeholder')}
                      aria-label={t('gistFolders.folder-name-placeholder')}
                      className="h-7 flex-1 text-caption"
                      autoFocus
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => void handleCreateFolderSubmit()}
                      aria-label={t('gistEditorModal.save')}
                      className="size-6 shrink-0 text-accent-text"
                    >
                      <Check className="size-3.5" aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => {
                        setCreatingFolderParentId(undefined);
                        setNewFolderName('');
                      }}
                      aria-label={t('gistEditorModal.cancel')}
                      className="size-6 shrink-0 text-tertiary"
                    >
                      <X className="size-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                )}

                {renderFolderTreeNodes(folderTree)}
              </div>
            )}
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
              {selectedFolderId === UNCATEGORIZED_FOLDER_ID && (
                <span className="inline-flex items-center gap-1 rounded-md bg-fill-hover px-2 py-0.5 text-caption font-medium text-secondary">
                  <Folder className="size-3 shrink-0" aria-hidden="true" />
                  <span>{t('gistFolders.uncategorized')}</span>
                  <button
                    type="button"
                    onClick={() => setSelectedFolderId(null)}
                    aria-label={t('gistView.clear-all-filters')}
                    className="ml-0.5 rounded-xs text-tertiary hover:text-foreground"
                  >
                    <X className="size-3" aria-hidden="true" />
                  </button>
                </span>
              )}
              {activeFolderBreadcrumb.length > 0 && (
                <nav
                  aria-label={t('gistFolders.breadcrumb-aria-label')}
                  className="inline-flex items-center gap-1 rounded-md bg-fill-hover px-2 py-0.5 text-caption text-secondary"
                >
                  <FolderOpen className="size-3 shrink-0 text-accent-text" aria-hidden="true" />
                  {activeFolderBreadcrumb.map((segment, index) => (
                    <React.Fragment key={segment.id}>
                      {index > 0 && <span className="text-tertiary">/</span>}
                      <button
                        type="button"
                        onClick={() => setSelectedFolderId(segment.id)}
                        className={`hover:text-accent-text ${
                          index === activeFolderBreadcrumb.length - 1
                            ? 'font-medium text-foreground'
                            : ''
                        }`}
                      >
                        {segment.name}
                      </button>
                    </React.Fragment>
                  ))}
                  <button
                    type="button"
                    onClick={() => setSelectedFolderId(null)}
                    aria-label={t('gistView.clear-all-filters')}
                    className="ml-1 rounded-xs text-tertiary hover:text-foreground"
                  >
                    <X className="size-3" aria-hidden="true" />
                  </button>
                </nav>
              )}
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
                      folderId={folderPathsByGistId.get(gist.id)?.folderId ?? null}
                      folderPath={folderPathsByGistId.get(gist.id)?.path ?? null}
                      folders={gistFolders}
                      onFolderClick={handleFolderClick}
                      onMoveToFolder={handleMoveSingleGistToFolder}
                      onPublishToGist={handlePublishLocalSnippet}
                      hasGitHubToken={hasGitHubToken}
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
            {emptyStateKind === 'empty-folder' ? (
              <>
                <div className="flex size-12 items-center justify-center rounded-xl bg-sunken text-tertiary">
                  <Folder className="size-6 stroke-[1.75]" aria-hidden="true" />
                </div>
                <p className="mt-1 text-title-sm font-semibold text-foreground">
                  {t('gistView.empty-folder-title', { folder: selectedFolderName })}
                </p>
                <p className="app-empty-description">
                  {selectedGistCategory === 'local' || !hasGitHubToken
                    ? t('gistView.empty-folder-local-hint')
                    : t('gistView.empty-folder-cloud-hint')}
                </p>
                <div className="mt-2 flex flex-wrap items-center justify-center gap-2.5">
                  <Button
                    type="button"
                    variant="primary"
                    size="lg"
                    onClick={() => {
                      setEditingGist(null);
                      setIsEditorOpen(true);
                    }}
                    className="gap-1.5"
                  >
                    <Plus className="size-3.5" aria-hidden="true" />
                    {t('gistView.create-in-folder')}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="lg"
                    onClick={() => setSelectedFolderId(null)}
                    className="gap-1.5"
                  >
                    {t('gistView.back-to-all-folders')}
                  </Button>
                </div>
              </>
            ) : emptyStateKind === 'filtered' ? (
              <>
                <FileCode2 className="size-10 stroke-[1.5] text-tertiary" aria-hidden="true" />
                <p className="app-empty-description">
                  {t('gistView.no-gists-match-the-current-filters')}
                </p>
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
              </>
            ) : emptyStateKind === 'local-or-offline' ? (
              <>
                <div className="flex size-12 items-center justify-center rounded-xl bg-sunken text-tertiary">
                  <HardDrive className="size-6 stroke-[1.75]" aria-hidden="true" />
                </div>
                <p className="mt-1 text-title-sm font-semibold text-foreground">
                  {t('gistView.empty-local-title')}
                </p>
                <p className="app-empty-description">
                  {selectedGistCategory === 'local'
                    ? t('gistView.empty-local-description')
                    : t('gistView.empty-offline-description')}
                </p>
                <div className="mt-2 flex flex-wrap items-center justify-center gap-2.5">
                  <Button
                    type="button"
                    variant="primary"
                    size="lg"
                    onClick={() => {
                      setEditingGist(null);
                      setIsEditorOpen(true);
                    }}
                    className="gap-1.5"
                  >
                    <Plus className="size-3.5" aria-hidden="true" />
                    {t('gistView.create-local-snippet')}
                  </Button>
                  {!hasGitHubToken && selectedGistCategory !== 'local' && (
                    <Button
                      type="button"
                      variant="outline"
                      size="lg"
                      onClick={() => navigateToSettingsTab('general')}
                      className="gap-1.5"
                    >
                      <Key className="size-3.5" aria-hidden="true" />
                      {t('gistView.configure-github-token')}
                    </Button>
                  )}
                </div>
              </>
            ) : (
              <>
                <FileCode2 className="size-10 stroke-[1.5] text-tertiary" aria-hidden="true" />
                <p className="app-empty-description">
                  {t('gistView.no-gists-yet-sync-to-fetch-data-or-create-a-new')}
                </p>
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
              </>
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
        folderId={
          resolvedDetailGist
            ? (snippetFolderMap[resolvedDetailGist.id] ?? resolvedDetailGist.folderId ?? null)
            : null
        }
        folderPath={
          resolvedDetailGist
            ? formatFolderPath(
                snippetFolderMap[resolvedDetailGist.id] ?? resolvedDetailGist.folderId ?? null,
                gistFolders,
              ) || null
            : null
        }
        folders={gistFolders}
        onFolderClick={(fId) => setSelectedFolderId(fId)}
        onMoveToFolder={
          moveGistsToFolder
            ? (gistId, targetFolderId) => moveGistsToFolder([gistId], targetFolderId)
            : undefined
        }
        onPublishToGist={
          publishLocalSnippetToGist
            ? async (snippet, isPublic) => {
                const published = await publishLocalSnippetToGist(snippet, isPublic);
                if (published) {
                  setDetailGist(published);
                }
              }
            : undefined
        }
        hasGitHubToken={hasGitHubToken}
      />
      <GistBulkActionToolbar
        isVisible={isSelectionMode}
        selectedCount={selectedGists.length}
        totalVisibleCount={gistSearchResults.length}
        ownedSelectedCount={ownedSelectedCount}
        starredSelectedCount={starredSelectedCount}
        bulkProgress={bulkProgress}
        folders={gistFolders}
        onBulkMoveToFolder={
          moveGistsToFolder
            ? async (targetFolderId) => {
                await moveGistsToFolder(
                  selectedGists.map((g) => g.id),
                  targetFolderId,
                );
              }
            : undefined
        }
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
        folders={gistFolders}
        initialFolderId={
          editingGist
            ? (snippetFolderMap[editingGist.id] ?? editingGist.folderId ?? null)
            : selectedFolderId && selectedFolderId !== UNCATEGORIZED_FOLDER_ID
              ? selectedFolderId
              : null
        }
        defaultStorageScope={
          selectedGistCategory === 'local' || !hasGitHubToken ? 'local' : 'github'
        }
        hasGitHubToken={hasGitHubToken}
      />
    </div>
  );
};
