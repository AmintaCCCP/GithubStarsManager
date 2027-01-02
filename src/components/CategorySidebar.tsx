import { getIntlLocale } from '../i18n/format';
import { useT } from '../i18n/useT';
import { Button } from './ui/button';
import React, { Suspense, useMemo, useState, useEffect, useCallback, useRef } from 'react';
import {
  Plus,
  PencilLine,
  Trash2,
  EyeOff,
  Undo2,
  BellRing,
  Sparkles,
  CircleCheck,
  Clock,
  Layers3,
  Ellipsis,
  RefreshCw,
  Wand2,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import { Category, Repository, type AdoptionStatus, type SmartView } from '../types';
import { ADOPTION_STATUS_META } from './adoptionStatusMeta';
import { useAppStore, getOrderedCategories } from '../store/useAppStore';
import { useRepositoryDragStore } from '../store/useRepositoryDragStore';
import { useShallow } from 'zustand/react/shallow';
import { useCategoryMutationActions } from '../features/categories/hooks/useCategoryMutationActions';
import { cancelActiveAiSearch } from '../features/repositories/hooks/useSearchActions';
import {
  cloneSearchFilters,
  countAllSmartViewMatches,
  resolveSmartViewCategoryId,
} from '../features/repositories/application/smartViews';
import { isActiveStarredRepository } from '../features/repositories/application/starAnalytics';
import {
  getAICategory,
  getDefaultCategory,
  computeCustomCategory,
  countRepositoriesByCategory,
} from '../utils/categoryUtils';
import {
  getCachedActiveReleaseSourceIndex,
  isRepositoryTrackedInIndex,
} from '../utils/releaseSources';
import { useDialog } from '../hooks/useDialog';
import { CategoryGlyph } from './CategoryGlyph';
import { SmartViewIcon } from './SmartViewIcon';
import { ContextSidebarBody } from './ContextSidebarBody';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from './ui/sheet';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';
import { Input } from './ui/input';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './ui/tooltip';
import { useIsMobile } from '../hooks/useIsMobile';
import { useKeepAliveViewActive } from '../hooks/useKeepAliveViewActive';

const LazyCategoryEditModal = React.lazy(() =>
  import('./CategoryEditModal').then((module) => ({ default: module.CategoryEditModal })),
);

const ADOPTION_SECTION_STORAGE_KEY = 'github-stars-sidebar-adoption-expanded';

function readPersistedAdoptionExpanded(): boolean {
  try {
    const stored = window.localStorage.getItem(ADOPTION_SECTION_STORAGE_KEY);
    if (stored === 'false') return false;
    if (stored === 'true') return true;
  } catch {
    // Ignore storage access errors (e.g., restricted environments)
  }
  return true;
}

interface CategorySidebarProps {
  repositories: Repository[];
  selectedCategory: string;
  onCategorySelect: (category: string) => void;
  isAiSkillsActive?: boolean;
  onAiSkillsModeChange?: (active: boolean) => void;
  mobileOpen?: boolean;
  onMobileOpenChange?: (open: boolean) => void;
}

export const CategorySidebar: React.FC<CategorySidebarProps> = ({
  repositories,
  selectedCategory,
  onCategorySelect,
  isAiSkillsActive = false,
  onAiSkillsModeChange,
  mobileOpen,
  onMobileOpenChange,
}) => {
  const isViewActive = useKeepAliveViewActive();
  const {
    customCategories,
    hiddenDefaultCategoryIds,
    defaultCategoryOverrides,
    categoryOrder,
    categoryMatchMode,
    language,
    updateRepository,
    releaseSubscriptions,
    releaseSourceSettings,
    searchFilters,
    setSearchFilters,
    replaceSearchFilters,
    applySmartView,
    lastSync,
    isSyncingStars,
    smartViews,
    activeSmartViewId,
    setActiveSmartViewId,
    updateSmartView,
    deleteSmartView,
  } = useAppStore(
    useShallow((state) => ({
      customCategories: state.customCategories,
      hiddenDefaultCategoryIds: state.hiddenDefaultCategoryIds,
      defaultCategoryOverrides: state.defaultCategoryOverrides,
      categoryOrder: state.categoryOrder,
      categoryMatchMode: state.categoryMatchMode,
      language: state.language,
      updateRepository: state.updateRepository,
      releaseSubscriptions: state.releaseSubscriptions,
      releaseSourceSettings: state.releaseSourceSettings,
      searchFilters: state.searchFilters,
      setSearchFilters: state.setSearchFilters,
      replaceSearchFilters: state.replaceSearchFilters,
      applySmartView: state.applySmartView,
      lastSync: state.lastSync,
      isSyncingStars: state.isSyncingStars,
      smartViews: state.smartViews ?? [],
      activeSmartViewId: state.activeSmartViewId ?? null,
      setActiveSmartViewId: state.setActiveSmartViewId,
      updateSmartView: state.updateSmartView,
      deleteSmartView: state.deleteSmartView,
    })),
  );

  const { toast, confirm } = useDialog();
  const {
    isSyncingCategories,
    hasCategorySyncFailure,
    syncCategories,
    deleteCustomCategoryWithConfirm,
    hideDefaultCategoryWithConfirm,
  } = useCategoryMutationActions();
  const t = useT('app');
  const [nowTick, setNowTick] = useState(() => Date.now());
  const hasValidLastSync = useMemo(() => {
    if (!lastSync) return false;
    return !Number.isNaN(new Date(lastSync).getTime());
  }, [lastSync]);

  useEffect(() => {
    if (!isViewActive || !hasValidLastSync) {
      return;
    }
    setNowTick(Date.now());
    const intervalId = setInterval(() => {
      setNowTick(Date.now());
    }, 60_000);
    return () => {
      clearInterval(intervalId);
    };
  }, [isViewActive, hasValidLastSync]);

  const formatLastSync = useCallback(
    (timestamp: string | null) => {
      if (!timestamp) return t('searchBar.never');
      const date = new Date(timestamp);
      if (Number.isNaN(date.getTime())) return t('searchBar.never');
      const diffMs = nowTick - date.getTime();
      const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
      if (diffHours < 1) return t('searchBar.just-now');
      if (diffHours < 24) return t('searchBar.diffhours-h-ago', { diffHours });
      return date.toLocaleDateString(getIntlLocale(language));
    },
    [language, nowTick, t],
  );
  const formattedLastSync = formatLastSync(lastSync);
  const formattedLastSyncFull = useMemo(() => {
    if (!lastSync) return null;
    const date = new Date(lastSync);
    if (Number.isNaN(date.getTime())) return null;
    return date.toLocaleString(getIntlLocale(language));
  }, [language, lastSync]);
  const isStarsSynced = Boolean(
    lastSync && !isSyncingStars && !isSyncingCategories && !hasCategorySyncFailure,
  );
  // 仓库卡片拖拽中：驱动「全部分类」变为「取消分类」热区提示
  const isRepoDragging = useRepositoryDragStore((state) => state.isDragging);

  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editingCategory, setEditingCategory] = useState<Category | null>(null);
  const [isCreatingCategory, setIsCreatingCategory] = useState(false);
  const [dragOverCategoryId, setDragOverCategoryId] = useState<string | null>(null);
  // 用于防止拖拽后触发点击的标志
  const justDroppedRef = useRef(false);
  const dropTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMobile = useIsMobile();
  const [uncontrolledMobileOpen, setUncontrolledMobileOpen] = useState(false);
  const isMobileDrawerOpen = mobileOpen ?? uncontrolledMobileOpen;
  const setMobileDrawerOpen = useCallback(
    (nextOpen: boolean) => {
      if (onMobileOpenChange) {
        onMobileOpenChange(nextOpen);
      } else {
        setUncontrolledMobileOpen(nextOpen);
      }
    },
    [onMobileOpenChange],
  );

  // 分类列表滚动容器的 ref
  const categoryListRef = useRef<HTMLDivElement>(null);
  // 滚动条显示定时器 ref
  const scrollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [isScrolling, setIsScrolling] = useState(false);
  const [isAdoptionExpanded, setIsAdoptionExpanded] = useState<boolean>(
    readPersistedAdoptionExpanded,
  );

  const handleToggleAdoptionExpanded = useCallback(() => {
    const next = !isAdoptionExpanded;
    setIsAdoptionExpanded(next);
    try {
      window.localStorage.setItem(ADOPTION_SECTION_STORAGE_KEY, String(next));
    } catch {
      // Ignore storage write errors
    }
  }, [isAdoptionExpanded]);

  // 视口切换回桌面端时自动关闭移动端抽屉
  useEffect(() => {
    if (!isMobile && isMobileDrawerOpen) {
      setMobileDrawerOpen(false);
    }
  }, [isMobile, isMobileDrawerOpen, setMobileDrawerOpen]);

  // 处理分类列表滚动事件
  const handleCategoryScroll = useCallback(() => {
    setIsScrolling(true);
    if (scrollTimeoutRef.current) {
      clearTimeout(scrollTimeoutRef.current);
    }
    // 滚动停止 1 秒后隐藏滚动条
    scrollTimeoutRef.current = setTimeout(() => {
      setIsScrolling(false);
    }, 1000);
  }, []);

  // 组件卸载时清理定时器
  useEffect(() => {
    return () => {
      if (dropTimeoutRef.current) {
        clearTimeout(dropTimeoutRef.current);
      }
      if (scrollTimeoutRef.current) {
        clearTimeout(scrollTimeoutRef.current);
      }
    };
  }, []);

  const activeRepositories = useMemo(
    () => repositories.filter(isActiveStarredRepository),
    [repositories],
  );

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

  const repositoryMap = useMemo(
    () => new Map(activeRepositories.map((repo) => [String(repo.id), repo])),
    [activeRepositories],
  );

  const categoryCounts = useMemo(
    () => countRepositoriesByCategory(activeRepositories, allCategories, categoryMatchMode),
    [activeRepositories, allCategories, categoryMatchMode],
  );

  const activeReleaseSourceIndex = useMemo(() => {
    if (!releaseSubscriptions || !releaseSourceSettings) {
      return undefined;
    }
    return getCachedActiveReleaseSourceIndex({
      releaseSubscriptions,
      releaseSourceSettings,
    });
  }, [releaseSubscriptions, releaseSourceSettings]);

  const subscribedRepoCount = useMemo(() => {
    if (!activeReleaseSourceIndex) return 0;
    return activeRepositories.filter((repo) =>
      isRepositoryTrackedInIndex(repo, activeReleaseSourceIndex),
    ).length;
  }, [activeRepositories, activeReleaseSourceIndex]);

  const needsReviewCount = useMemo(
    () => activeRepositories.filter((repo) => !repo.analyzed_at).length,
    [activeRepositories],
  );

  const smartViewCounts = useMemo(
    () =>
      countAllSmartViewMatches(smartViews, {
        repositories: activeRepositories,
        allCategories,
        categoryMatchMode,
        releaseSubscriptions,
        releaseSourceSettings,
      }),
    [
      smartViews,
      activeRepositories,
      allCategories,
      categoryMatchMode,
      releaseSubscriptions,
      releaseSourceSettings,
    ],
  );

  const handleSelectSmartView = (view: SmartView) => {
    cancelActiveAiSearch();
    const { effectiveCategoryId } = resolveSmartViewCategoryId(view.categoryId, allCategories);
    if (typeof applySmartView === 'function') {
      applySmartView(view, effectiveCategoryId);
    } else {
      const normalizedFilters = cloneSearchFilters(view.filters);
      setActiveSmartViewId?.(view.id);
      if (typeof replaceSearchFilters === 'function') {
        replaceSearchFilters(normalizedFilters);
      } else {
        setSearchFilters?.(normalizedFilters);
      }
    }
    onCategorySelect(effectiveCategoryId);
    onAiSkillsModeChange?.(false);
    if (isMobile) {
      setMobileDrawerOpen(false);
    }
  };

  const [renamingSmartView, setRenamingSmartView] = useState<SmartView | null>(null);
  const [renameSmartViewDraft, setRenameSmartViewDraft] = useState('');

  const handleRenameSmartView = (view: SmartView) => {
    setRenamingSmartView(view);
    setRenameSmartViewDraft(view.name);
  };

  const handleConfirmRenameSmartView = () => {
    if (!renamingSmartView) return;
    const trimmed = renameSmartViewDraft.trim();
    if (!trimmed || trimmed === renamingSmartView.name) {
      setRenamingSmartView(null);
      return;
    }
    updateSmartView(renamingSmartView.id, { name: trimmed });
    toast(t('smartViews.renamed-toast', { name: trimmed }), 'success');
    setRenamingSmartView(null);
  };

  const handleUpdateSmartViewFilters = (view: SmartView) => {
    updateSmartView(view.id, {
      filters: cloneSearchFilters(searchFilters),
      categoryId: selectedCategory,
    });
    toast(t('smartViews.updated-toast', { name: view.name }), 'success');
  };

  const handleDeleteSmartView = async (view: SmartView) => {
    const confirmed = await confirm(
      t('smartViews.delete-title'),
      t('smartViews.delete-confirm', { name: view.name }),
      { type: 'danger' },
    );
    if (!confirmed) return;
    deleteSmartView(view.id);
    toast(t('smartViews.deleted-toast', { name: view.name }), 'info');
  };

  const navigableCategories = useMemo(
    () => allCategories.filter((category) => category.id !== 'all'),
    [allCategories],
  );

  const hasNonAdoptionFacetFilters = Boolean(
    (searchFilters?.languages?.length ?? 0) > 0 ||
    (searchFilters?.tags?.length ?? 0) > 0 ||
    (searchFilters?.platforms?.length ?? 0) > 0 ||
    (searchFilters?.licenses?.length ?? 0) > 0 ||
    searchFilters?.minStars !== undefined ||
    searchFilters?.maxStars !== undefined ||
    searchFilters?.isEdited !== undefined ||
    searchFilters?.isCategoryLocked !== undefined ||
    searchFilters?.healthArchived !== undefined ||
    searchFilters?.healthRecentActivity !== undefined ||
    searchFilters?.healthHasLicense !== undefined,
  );

  const hasFacetFilters =
    hasNonAdoptionFacetFilters || (searchFilters?.adoptionStatuses?.length ?? 0) > 0;

  const adoptionQuickCounts = useMemo(() => {
    let inUse = 0;
    let evaluating = 0;
    let inbox = 0;
    for (const repo of activeRepositories) {
      const status = repo.adoption_status ?? 'inbox';
      if (status === 'in_use') inUse++;
      else if (status === 'evaluating') evaluating++;
      else if (status === 'inbox') inbox++;
    }
    return { in_use: inUse, evaluating, inbox };
  }, [activeRepositories]);

  const activeAdoptionQuickView: AdoptionStatus | null = useMemo(() => {
    if (isAiSkillsActive || activeSmartViewId) return null;
    if (selectedCategory !== 'all') return null;
    if (
      searchFilters?.query ||
      searchFilters?.isSubscribed ||
      searchFilters?.isAnalyzed !== undefined ||
      searchFilters?.analysisFailed !== undefined ||
      hasNonAdoptionFacetFilters
    ) {
      return null;
    }
    const statuses = searchFilters?.adoptionStatuses ?? [];
    if (statuses.length !== 1) return null;
    const only = statuses[0];
    if (only !== 'in_use' && only !== 'evaluating' && only !== 'inbox') return null;
    return only;
  }, [
    isAiSkillsActive,
    activeSmartViewId,
    selectedCategory,
    searchFilters?.query,
    searchFilters?.isSubscribed,
    searchFilters?.isAnalyzed,
    searchFilters?.analysisFailed,
    searchFilters?.adoptionStatuses,
    hasNonAdoptionFacetFilters,
  ]);

  const activeQuickAccess = isAiSkillsActive
    ? null
    : activeSmartViewId
      ? null
      : hasFacetFilters
        ? null
        : searchFilters?.isSubscribed === true
          ? 'subscribed'
          : searchFilters?.isAnalyzed === false
            ? 'needs-review'
            : selectedCategory === 'all' &&
                !searchFilters?.query &&
                !searchFilters?.isSubscribed &&
                searchFilters?.isAnalyzed === undefined &&
                searchFilters?.analysisFailed === undefined
              ? 'all'
              : null;

  const getCategoryCount = useCallback(
    (category: Category) => {
      return categoryCounts.get(category.id) ?? 0;
    },
    [categoryCounts],
  );

  const handleAddCategory = () => {
    if (isMobile) {
      setMobileDrawerOpen(false);
    }
    setIsCreatingCategory(true);
    setEditingCategory(null);
    setEditModalOpen(true);
  };

  const handleEditCategory = (category: Category) => {
    setIsCreatingCategory(false);
    setEditingCategory(category);
    setEditModalOpen(true);
  };

  const handleDeleteCategory = async (category: Category) => {
    await deleteCustomCategoryWithConfirm(category);
  };

  const handleHideDefaultCategory = async (category: Category) => {
    await hideDefaultCategoryWithConfirm(category);
  };

  const handleCloseModal = () => {
    setEditModalOpen(false);
    setEditingCategory(null);
    setIsCreatingCategory(false);
  };

  const handleSyncError = (originalRepo: Repository) => {
    updateRepository(originalRepo);
    setDragOverCategoryId(null);
    toast(t('categorySidebar.sync-failed-reverted'), 'error');
  };

  const handleDropOnCategory = async (event: React.DragEvent<HTMLElement>, category: Category) => {
    event.preventDefault();
    setDragOverCategoryId(null);

    // 设置标志防止拖拽后触发点击
    justDroppedRef.current = true;
    if (dropTimeoutRef.current) {
      clearTimeout(dropTimeoutRef.current);
    }
    dropTimeoutRef.current = setTimeout(() => {
      justDroppedRef.current = false;
    }, 300);

    // drop 先于 dragend 派发；若当前正处于某分类视图，源卡片即将因分类变更
    // 从列表卸载，其 React dragend 将丢失，这里显式复位拖拽状态（issue #353）
    useRepositoryDragStore.getState().endDrag();

    const repoId = event.dataTransfer.getData('application/x-gsm-repository-id');
    const repository = repositoryMap.get(repoId);
    if (!repository) return;

    const allCategoriesList = getOrderedCategories(
      customCategories,
      categoryOrder,
      language,
      hiddenDefaultCategoryIds,
      defaultCategoryOverrides,
    );

    // 拖到「全部分类」= 取消分类：显式清空（''），与编辑弹窗清空分类的结果一致；
    // resolveCategoryAssignment 会保留显式清空，后续 AI 重新分析不会重新归类
    if (category.id === 'all') {
      // 已显式清空过的仓库无需再写
      if (repository.custom_category === '') return;
      // 无锁定分类且 AI/默认分类均未命中时，仓库本就无归属：
      // 写入 '' 会被 resolveCategoryAssignment 永久保留，阻止后续 AI 重新归类，故 no-op
      const hasAssignedCategory =
        !!repository.custom_category ||
        !!(
          getAICategory(repository, allCategoriesList) ||
          getDefaultCategory(repository, allCategoriesList)
        );
      if (!hasAssignedCategory) return;

      const originalRepo = { ...repository };
      const nextRepo = {
        ...repository,
        custom_category: '',
        category_locked: false,
        last_edited: new Date().toISOString(),
      };
      updateRepository(nextRepo);

      try {
        await syncCategories();
      } catch {
        handleSyncError(originalRepo);
      }
      return;
    }

    const originalRepo = { ...repository };

    const aiCat = getAICategory(repository, allCategoriesList);
    const defaultCat = getDefaultCategory(repository, allCategoriesList);

    // 使用通用函数计算应该保存的自定义分类值
    // 如果拖拽的分类与AI/默认一致，则清除自定义标记
    const customCategoryValue = computeCustomCategory(category.name, aiCat, defaultCat);

    const nextRepo = {
      ...repository,
      custom_category: customCategoryValue,
      category_locked: customCategoryValue !== undefined && customCategoryValue !== '',
      last_edited: new Date().toISOString(),
    };

    updateRepository(nextRepo);

    try {
      await syncCategories();
    } catch {
      handleSyncError(originalRepo);
    }
  };

  // 处理分类点击，防止拖拽后立即触发
  const handleCategoryClick = (categoryId: string) => {
    if (justDroppedRef.current) {
      return;
    }
    setActiveSmartViewId?.(null);
    setSearchFilters?.({
      isSubscribed: undefined,
      isAnalyzed: undefined,
      analysisFailed: undefined,
      adoptionStatuses: [],
    });
    onAiSkillsModeChange?.(false);
    onCategorySelect(categoryId);
    if (isMobile) {
      setMobileDrawerOpen(false);
    }
  };

  const handleQuickAccess = (mode: 'all' | 'subscribed' | 'needs-review') => {
    // 快速访问会清空搜索条件：先中止在途 AI 搜索，
    // 防止旧搜索完成后写回过期结果并恢复旧查询词
    cancelActiveAiSearch();
    setActiveSmartViewId?.(null);
    onAiSkillsModeChange?.(false);
    const resetFilters = {
      query: '',
      tags: [],
      languages: [],
      platforms: [],
      licenses: [],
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
    };
    if (mode === 'all') {
      setSearchFilters?.(resetFilters);
      onCategorySelect('all');
      if (isMobile) {
        setMobileDrawerOpen(false);
      }
      return;
    }
    setSearchFilters?.({
      ...resetFilters,
      ...(mode === 'subscribed' ? { isSubscribed: true } : { isAnalyzed: false }),
    });
    onCategorySelect('all');
    if (isMobile) {
      setMobileDrawerOpen(false);
    }
  };

  const handleQuickAdoptionView = (status: AdoptionStatus) => {
    cancelActiveAiSearch();
    setActiveSmartViewId?.(null);
    onAiSkillsModeChange?.(false);
    setSearchFilters?.({
      query: '',
      tags: [],
      languages: [],
      platforms: [],
      licenses: [],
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
      adoptionStatuses: [status],
    });
    onCategorySelect('all');
    if (isMobile) {
      setMobileDrawerOpen(false);
    }
  };

  if (isMobile) {
    return (
      <>
        <Sheet open={isMobileDrawerOpen} onOpenChange={setMobileDrawerOpen}>
          <SheetContent
            side="left"
            closeLabel={t('syncModeChoiceModal.close')}
            aria-describedby={undefined}
            className="flex w-[min(86vw,320px)] max-w-xs flex-col gap-0 bg-navigator p-0"
            closeClassName="top-2 right-2 size-9"
          >
            <SheetHeader className="min-h-[48px] justify-center border-b border-subtle px-4 py-2.5 pr-12">
              <SheetTitle className="app-side-title text-label-lg! font-semibold!">
                {t('categorySidebar.categories')}
              </SheetTitle>
            </SheetHeader>
            <ContextSidebarBody className="flex-1">
              <section
                aria-label={t('categorySidebar.categories')}
                className="context-sidebar-section p-0!"
              >
                <div className="app-side-section">
                  <p className="app-section-label app-side-group-label text-label-sm font-medium text-tertiary">
                    {t('categorySidebar.quick-access')}
                  </p>
                  <div className="app-side-list">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleQuickAccess('all')}
                      aria-pressed={activeQuickAccess === 'all'}
                      className={`app-side-item min-h-9! rounded-sm! font-normal! justify-between text-left ${
                        activeQuickAccess === 'all'
                          ? 'bg-fill-selected! text-foreground!'
                          : 'text-secondary hover:bg-fill-hover hover:text-foreground'
                      }`}
                    >
                      <span className="app-side-item-label">
                        <Layers3 className="size-4" />
                        <span>{t('categorySidebar.all-repositories')}</span>
                      </span>
                      {activeRepositories.length > 0 && (
                        <span className="app-side-count tabular-nums">
                          {activeRepositories.length}
                        </span>
                      )}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleQuickAccess('subscribed')}
                      aria-pressed={activeQuickAccess === 'subscribed'}
                      className={`app-side-item min-h-9! rounded-sm! font-normal! justify-between text-left ${
                        activeQuickAccess === 'subscribed'
                          ? 'bg-fill-selected! text-foreground!'
                          : 'text-secondary hover:bg-fill-hover hover:text-foreground'
                      }`}
                    >
                      <span className="app-side-item-label">
                        <BellRing className="size-4" />
                        <span>{t('searchBar.subscribed-to-releases')}</span>
                      </span>
                      {subscribedRepoCount > 0 && (
                        <span className="app-side-count tabular-nums">{subscribedRepoCount}</span>
                      )}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => handleQuickAccess('needs-review')}
                      aria-pressed={activeQuickAccess === 'needs-review'}
                      className={`app-side-item min-h-9! rounded-sm! font-normal! justify-between text-left ${
                        activeQuickAccess === 'needs-review'
                          ? 'bg-fill-selected! text-foreground!'
                          : 'text-secondary hover:bg-fill-hover hover:text-foreground'
                      }`}
                    >
                      <span className="app-side-item-label">
                        <Sparkles className="size-4" />
                        <span>{t('categorySidebar.needs-review')}</span>
                      </span>
                      {needsReviewCount > 0 && (
                        <span className="app-side-count tabular-nums">{needsReviewCount}</span>
                      )}
                    </Button>
                    {onAiSkillsModeChange && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          onAiSkillsModeChange(true);
                          setMobileDrawerOpen(false);
                        }}
                        aria-pressed={isAiSkillsActive}
                        className={`app-side-item min-h-9! rounded-sm! font-normal! justify-between text-left ${
                          isAiSkillsActive
                            ? 'bg-fill-selected! text-foreground!'
                            : 'text-secondary hover:bg-fill-hover hover:text-foreground'
                        }`}
                      >
                        <span className="app-side-item-label">
                          <Wand2 className="size-4 text-accent-text" />
                          <span>{t('aiSkills.nav-label')}</span>
                        </span>
                      </Button>
                    )}
                  </div>
                </div>

                <div className="mx-2 my-1.5 h-px shrink-0 bg-separator" />

                <div className="app-side-section">
                  <div className="app-collection-row">
                    <div className="flex items-center gap-2">
                      <h2 className="app-section-label text-label-sm font-medium text-tertiary">
                        {t('categorySidebar.categories')}
                      </h2>
                      {navigableCategories.length > 0 && (
                        <span className="app-side-count shrink-0 tabular-nums">
                          {navigableCategories.length}
                        </span>
                      )}
                    </div>
                    <Button
                      variant="ghost"
                      onClick={handleAddCategory}
                      size="icon"
                      className="linear-icon-button size-9 rounded-sm text-tertiary hover:bg-fill-hover hover:text-foreground"
                      title={t('categorySidebar.add-category')}
                      aria-label={t('categorySidebar.add-category')}
                    >
                      <Plus className="size-3.5" />
                    </Button>
                  </div>

                  <div className="app-side-list">
                    {navigableCategories.map((category) => {
                      const count = getCategoryCount(category);
                      const isSelected =
                        !isAiSkillsActive &&
                        !activeSmartViewId &&
                        !activeAdoptionQuickView &&
                        !activeQuickAccess &&
                        selectedCategory === category.id;

                      return (
                        <Button
                          key={category.id}
                          variant="ghost"
                          onClick={() => handleCategoryClick(category.id)}
                          size="sm"
                          className={`app-side-item relative min-h-9! w-full rounded-sm! font-normal! justify-between text-left ${
                            isSelected
                              ? 'bg-fill-selected! text-foreground!'
                              : 'text-secondary hover:bg-fill-hover hover:text-foreground'
                          }`}
                          aria-pressed={isSelected}
                          aria-current={isSelected ? 'page' : undefined}
                        >
                          <span className="app-side-item-label min-w-0 flex-1">
                            <CategoryGlyph
                              icon={category.icon}
                              name={category.name}
                              categoryId={category.id}
                            />
                            <span className="truncate">{category.name}</span>
                          </span>
                          {count > 0 && (
                            <span className="app-side-count shrink-0 tabular-nums">{count}</span>
                          )}
                        </Button>
                      );
                    })}
                  </div>
                </div>
              </section>
            </ContextSidebarBody>
            <div className="context-sidebar-foot border-t border-subtle px-gutter py-2.5">
              {lastSync && !isSyncingStars && !isSyncingCategories && !hasCategorySyncFailure && (
                <div className="app-side-foot-status">
                  <span className="app-status-dot" aria-hidden="true" />
                  <span>{t('categorySidebar.synced')}</span>
                </div>
              )}
              <div className="app-side-foot-meta">
                <span>
                  {t('categorySidebar.repository-count', { count: activeRepositories.length })}
                </span>
                {lastSync && !isSyncingStars && !isSyncingCategories && !hasCategorySyncFailure && (
                  <CircleCheck className="size-3.5" aria-hidden="true" />
                )}
              </div>
            </div>
          </SheetContent>
        </Sheet>

        {editModalOpen && (
          <Suspense fallback={null}>
            <LazyCategoryEditModal
              isOpen={editModalOpen}
              onClose={handleCloseModal}
              category={editingCategory}
              isCreating={isCreatingCategory}
            />
          </Suspense>
        )}
      </>
    );
  }

  return (
    <aside
      id={isViewActive ? 'workspace-sidebar' : undefined}
      tabIndex={-1}
      data-context-sidebar="repositories"
      aria-label={t('categorySidebar.categories')}
      className="w-full focus:outline-none lg:w-auto lg:self-stretch"
    >
      <div className="app-category-sidebar-shell relative flex shrink-0">
        <div className="linear-sidebar relative w-(--app-sidebar-width) overflow-visible">
          <div className="context-sidebar-head min-h-[44px]! px-gutter! pt-3! pb-1.5!">
            <h2 className="app-side-title text-label-lg! font-semibold!">
              {t('categorySidebar.categories')}
            </h2>
          </div>

          <ContextSidebarBody>
            <section
              className="app-side-section pt-1!"
              aria-label={t('categorySidebar.quick-access')}
            >
              <p className="app-section-label app-side-group-label text-label-sm font-medium text-tertiary">
                {t('categorySidebar.quick-access')}
              </p>
              <div className="app-side-list">
                <Button
                  variant="ghost"
                  onClick={() => handleQuickAccess('all')}
                  aria-pressed={activeQuickAccess === 'all'}
                  onDragOver={(event) => {
                    event.preventDefault();
                    setDragOverCategoryId('all');
                  }}
                  onDragLeave={() => {
                    if (dragOverCategoryId === 'all') setDragOverCategoryId(null);
                  }}
                  onDrop={(event) => {
                    const allCategory = allCategories.find((category) => category.id === 'all');
                    if (allCategory) void handleDropOnCategory(event, allCategory);
                  }}
                  className={`app-side-item h-row-sidebar! rounded-sm! font-normal! justify-between ${
                    isRepoDragging
                      ? 'bg-warning-tint! text-warning!'
                      : activeQuickAccess === 'all'
                        ? 'bg-fill-selected! text-foreground!'
                        : 'text-secondary hover:bg-fill-hover hover:text-foreground'
                  }`}
                  title={
                    isRepoDragging
                      ? t('categorySidebar.drop-here-to-remove-category')
                      : t('categorySidebar.all-repositories')
                  }
                >
                  <span className="app-side-item-label">
                    {isRepoDragging ? <Undo2 className="size-4" /> : <Layers3 className="size-4" />}
                    <span className="truncate">
                      {isRepoDragging
                        ? t('categorySidebar.uncategorize')
                        : t('categorySidebar.all-repositories')}
                    </span>
                  </span>
                  {activeRepositories.length > 0 && (
                    <span className="app-side-count tabular-nums">{activeRepositories.length}</span>
                  )}
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => handleQuickAccess('subscribed')}
                  aria-pressed={activeQuickAccess === 'subscribed'}
                  className={`app-side-item h-row-sidebar! rounded-sm! font-normal! justify-between ${
                    activeQuickAccess === 'subscribed'
                      ? 'bg-fill-selected! text-foreground!'
                      : 'text-secondary hover:bg-fill-hover hover:text-foreground'
                  }`}
                  title={t('searchBar.subscribed-to-releases')}
                >
                  <span className="app-side-item-label">
                    <BellRing className="size-4" />
                    <span className="truncate">{t('searchBar.subscribed-to-releases')}</span>
                  </span>
                  {subscribedRepoCount > 0 && (
                    <span className="app-side-count tabular-nums">{subscribedRepoCount}</span>
                  )}
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => handleQuickAccess('needs-review')}
                  aria-pressed={activeQuickAccess === 'needs-review'}
                  className={`app-side-item h-row-sidebar! rounded-sm! font-normal! justify-between ${
                    activeQuickAccess === 'needs-review'
                      ? 'bg-fill-selected! text-foreground!'
                      : 'text-secondary hover:bg-fill-hover hover:text-foreground'
                  }`}
                  title={t('categorySidebar.needs-review')}
                >
                  <span className="app-side-item-label">
                    <Sparkles className="size-4" />
                    <span className="truncate">{t('categorySidebar.needs-review')}</span>
                  </span>
                  {needsReviewCount > 0 && (
                    <span className="app-side-count tabular-nums">{needsReviewCount}</span>
                  )}
                </Button>
              </div>
            </section>

            <div className="mx-2 my-1 h-px shrink-0 bg-separator" />

            <section
              className="app-side-section mt-1!"
              aria-label={t('repositories:sidebar.adoption-status-heading')}
              data-testid="sidebar-section-adoption-status"
            >
              <div className="flex items-center justify-between gap-1">
                <button
                  type="button"
                  aria-expanded={isAdoptionExpanded}
                  aria-controls={isAdoptionExpanded ? 'sidebar-adoption-status-list' : undefined}
                  onClick={handleToggleAdoptionExpanded}
                  className="app-section-label app-side-group-label flex min-w-0 flex-1 items-center justify-between gap-2 rounded-xs text-left text-label-sm font-medium text-tertiary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="min-w-0 truncate">
                      {t('repositories:sidebar.adoption-status-heading')}
                    </span>
                    {!isAdoptionExpanded && activeAdoptionQuickView && (
                      <span
                        data-testid="sidebar-adoption-collapsed-indicator"
                        className="inline-flex min-w-0 shrink items-center gap-1 rounded-full bg-fill-selected px-1.5 py-0.5 text-caption font-medium text-foreground"
                      >
                        <span
                          className={`size-1.5 shrink-0 rounded-full ${ADOPTION_STATUS_META[activeAdoptionQuickView].dotClassName}`}
                          aria-hidden="true"
                        />
                        <span className="truncate">
                          {t(`repositories:adoption.status-${activeAdoptionQuickView}`)}
                        </span>
                      </span>
                    )}
                  </span>
                  {isAdoptionExpanded ? (
                    <ChevronDown className="size-3.5 shrink-0 text-tertiary" aria-hidden="true" />
                  ) : (
                    <ChevronRight className="size-3.5 shrink-0 text-tertiary" aria-hidden="true" />
                  )}
                </button>
              </div>
              {isAdoptionExpanded && (
                <div id="sidebar-adoption-status-list" className="app-side-list">
                  {(['in_use', 'evaluating', 'inbox'] as const).map((statusOption) => {
                    const meta = ADOPTION_STATUS_META[statusOption];
                    const count = adoptionQuickCounts[statusOption];
                    const isActive = activeAdoptionQuickView === statusOption;
                    return (
                      <Button
                        key={statusOption}
                        variant="ghost"
                        onClick={() => handleQuickAdoptionView(statusOption)}
                        aria-pressed={isActive}
                        data-testid={`sidebar-adoption-${statusOption}`}
                        className={`app-side-item h-row-sidebar! rounded-sm! font-normal! justify-between ${
                          isActive
                            ? 'bg-fill-selected! text-foreground!'
                            : 'text-secondary hover:bg-fill-hover hover:text-foreground'
                        }`}
                        title={t(`repositories:adoption.status-${statusOption}`)}
                      >
                        <span className="app-side-item-label">
                          <span
                            className={`mx-1 size-2 shrink-0 rounded-full ${meta.dotClassName}`}
                            aria-hidden="true"
                          />
                          <span className="truncate">
                            {t(`repositories:adoption.status-${statusOption}`)}
                          </span>
                        </span>
                        {count > 0 && <span className="app-side-count tabular-nums">{count}</span>}
                      </Button>
                    );
                  })}
                </div>
              )}
            </section>

            {onAiSkillsModeChange && (
              <>
                <div className="mx-2 my-1 h-px shrink-0 bg-separator" />
                <section
                  className="app-side-section mt-1!"
                  aria-label={t('repositories:sidebar.dedicated-workbench-heading')}
                  data-testid="sidebar-section-dedicated-workbench"
                >
                  <p className="app-section-label app-side-group-label text-label-sm font-medium text-tertiary">
                    {t('repositories:sidebar.dedicated-workbench-heading')}
                  </p>
                  <div className="app-side-list">
                    <Button
                      variant="ghost"
                      onClick={() => onAiSkillsModeChange(true)}
                      aria-pressed={isAiSkillsActive}
                      data-testid="sidebar-workbench-ai-skills"
                      className={`app-side-item h-row-sidebar! rounded-sm! font-normal! justify-between ${
                        isAiSkillsActive
                          ? 'bg-fill-selected! text-foreground!'
                          : 'text-secondary hover:bg-fill-hover hover:text-foreground'
                      }`}
                      title={t('aiSkills.nav-label')}
                    >
                      <span className="app-side-item-label">
                        <Wand2 className="size-4 text-accent-text" aria-hidden="true" />
                        <span className="truncate">{t('aiSkills.nav-label')}</span>
                      </span>
                      <ChevronRight
                        className="size-3.5 shrink-0 text-tertiary"
                        aria-hidden="true"
                        data-testid="sidebar-workbench-ai-skills-chevron"
                      />
                    </Button>
                  </div>
                </section>
              </>
            )}

            <div className="mx-2 my-1 h-px shrink-0 bg-separator" />

            {/* Saved Smart Views Section */}
            {smartViews.length > 0 && (
              <>
                <section
                  className="app-side-section mt-1!"
                  aria-label={t('smartViews.sidebar-heading')}
                >
                  <div className="app-collection-row">
                    <div className="flex items-center gap-1.5">
                      <span className="app-section-label text-label-sm font-medium text-tertiary">
                        {t('smartViews.sidebar-heading')}
                      </span>
                      <span className="app-side-count shrink-0 tabular-nums">
                        {smartViews.length}
                      </span>
                    </div>
                  </div>
                  <div className="app-side-list">
                    {smartViews.map((view) => {
                      const count = smartViewCounts.get(view.id) ?? 0;
                      const isActiveView = !isAiSkillsActive && activeSmartViewId === view.id;
                      return (
                        <div
                          key={view.id}
                          className={`group flex h-row-sidebar items-center rounded-sm transition-colors duration-micro ease-out-subtle hover:duration-instant ${
                            isActiveView
                              ? 'bg-fill-selected text-foreground'
                              : 'text-secondary hover:bg-fill-hover hover:text-foreground'
                          }`}
                        >
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleSelectSmartView(view)}
                            aria-pressed={isActiveView}
                            className={`app-side-item flex min-w-0 flex-1 h-row-sidebar! rounded-sm! bg-transparent! hover:bg-transparent! font-normal! items-center justify-between pr-1 text-left ${
                              isActiveView ? 'text-foreground!' : 'text-inherit'
                            }`}
                            title={view.name}
                          >
                            <span className="app-side-item-label min-w-0 flex-1">
                              <SmartViewIcon icon={view.icon} className="size-3.5 shrink-0" />
                              <span className="truncate">{view.name}</span>
                            </span>
                            <span className="app-side-count ml-auto flex shrink-0 justify-center tabular-nums">
                              {count}
                            </span>
                          </Button>
                          <DropdownMenu>
                            <TooltipProvider delayDuration={300}>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <DropdownMenuTrigger asChild>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon"
                                      onClick={(e) => e.stopPropagation()}
                                      className="linear-icon-button app-side-action-button mr-0.5 shrink-0 text-tertiary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
                                      aria-label={t('smartViews.view-actions', { name: view.name })}
                                    >
                                      <Ellipsis className="size-3.5" />
                                    </Button>
                                  </DropdownMenuTrigger>
                                </TooltipTrigger>
                                <TooltipContent side="right">
                                  {t('smartViews.view-actions', { name: view.name })}
                                </TooltipContent>
                              </Tooltip>
                            </TooltipProvider>
                            <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
                              <DropdownMenuItem onSelect={() => handleRenameSmartView(view)}>
                                <PencilLine className="mr-2 size-3.5" aria-hidden="true" />
                                <span>{t('smartViews.rename')}</span>
                              </DropdownMenuItem>
                              <DropdownMenuItem onSelect={() => handleUpdateSmartViewFilters(view)}>
                                <RefreshCw className="mr-2 size-3.5" aria-hidden="true" />
                                <span>{t('smartViews.update-with-current')}</span>
                              </DropdownMenuItem>
                              <DropdownMenuItem
                                onSelect={() => void handleDeleteSmartView(view)}
                                className="text-destructive focus:bg-destructive-tint focus:text-destructive"
                              >
                                <Trash2 className="mr-2 size-3.5" aria-hidden="true" />
                                <span>{t('smartViews.delete')}</span>
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      );
                    })}
                  </div>
                </section>
                <div className="mx-2 my-1 h-px shrink-0 bg-separator" />
              </>
            )}

            <section
              className="app-side-section mt-1!"
              aria-label={t('categorySidebar.category-group')}
            >
              <div className="app-collection-row">
                <div className="flex items-center gap-1.5">
                  <span className="app-section-label text-label-sm font-medium text-tertiary">
                    {t('categorySidebar.category-group')}
                  </span>
                  {navigableCategories.length > 0 && (
                    <span className="app-side-count shrink-0 tabular-nums">
                      {navigableCategories.length}
                    </span>
                  )}
                </div>
                <Button
                  variant="ghost"
                  onClick={handleAddCategory}
                  size="icon"
                  className="linear-icon-button size-control-sm rounded-sm text-tertiary hover:bg-fill-hover hover:text-foreground"
                  title={t('categorySidebar.add-category')}
                  aria-label={t('categorySidebar.add-category')}
                >
                  <Plus className="size-3.5" />
                </Button>
              </div>

              <div
                ref={categoryListRef}
                onScroll={handleCategoryScroll}
                className={`min-w-0 overflow-visible category-scrollbar ${isScrolling ? 'is-scrolling' : ''}`}
              >
                <div className="app-side-list">
                  {navigableCategories.map((category) => {
                    const count = getCategoryCount(category);
                    const isSelected =
                      !isAiSkillsActive &&
                      !activeSmartViewId &&
                      !activeAdoptionQuickView &&
                      !activeQuickAccess &&
                      selectedCategory === category.id;
                    const isDragTarget = dragOverCategoryId === category.id;

                    return (
                      <div
                        key={category.id}
                        className={`group flex h-row-sidebar items-center rounded-sm transition-colors duration-micro ease-out-subtle hover:duration-instant ${
                          isDragTarget
                            ? 'bg-success-tint text-status-green ring-1 ring-status-green/30'
                            : isSelected
                              ? 'bg-fill-selected text-foreground'
                              : 'text-secondary hover:bg-fill-hover hover:text-foreground'
                        }`}
                        onDragOver={(event) => {
                          event.preventDefault();
                          setDragOverCategoryId(category.id);
                        }}
                        onDragLeave={() => {
                          if (dragOverCategoryId === category.id) {
                            setDragOverCategoryId(null);
                          }
                        }}
                        onDrop={(event) => handleDropOnCategory(event, category)}
                      >
                        <Button
                          variant="ghost"
                          onClick={() => handleCategoryClick(category.id)}
                          aria-pressed={isSelected}
                          size="sm"
                          className={`app-side-item flex min-w-0 flex-1 h-row-sidebar! rounded-sm! bg-transparent! hover:bg-transparent! font-normal! items-center justify-between pr-1 text-left ${
                            isDragTarget
                              ? 'text-status-green!'
                              : isSelected
                                ? 'text-foreground!'
                                : 'text-inherit'
                          }`}
                          title={t('categorySidebar.drag-hint', { name: category.name })}
                        >
                          <span className="app-side-item-label min-w-0 flex-1">
                            <CategoryGlyph
                              icon={category.icon}
                              name={category.name}
                              categoryId={category.id}
                            />
                            <span className="truncate">{category.name}</span>
                          </span>
                          {(count > 0 || isDragTarget) && (
                            <span
                              className={`app-side-count ml-auto flex shrink-0 justify-center tabular-nums ${
                                isDragTarget ? 'text-status-green!' : ''
                              }`}
                            >
                              {count}
                            </span>
                          )}
                        </Button>

                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              onClick={(e) => e.stopPropagation()}
                              className="linear-icon-button app-side-action-button mr-0.5 shrink-0 text-tertiary hover:text-foreground"
                              title={t('categorySidebar.category-actions', { name: category.name })}
                              aria-label={t('categorySidebar.category-actions', {
                                name: category.name,
                              })}
                            >
                              <Ellipsis className="size-3.5" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
                            <DropdownMenuItem
                              onSelect={() => handleEditCategory(category)}
                              className="gap-2"
                            >
                              <PencilLine className="size-3.5" aria-hidden="true" />
                              <span>{t('categorySidebar.edit-category')}</span>
                            </DropdownMenuItem>
                            {category.isCustom ? (
                              <DropdownMenuItem
                                onSelect={() => {
                                  void handleDeleteCategory(category);
                                }}
                                className="gap-2 text-destructive focus:text-destructive"
                              >
                                <Trash2 className="size-3.5" aria-hidden="true" />
                                <span>{t('categorySidebar.delete-category')}</span>
                              </DropdownMenuItem>
                            ) : (
                              <DropdownMenuItem
                                onSelect={() => {
                                  void handleHideDefaultCategory(category);
                                }}
                                className="gap-2"
                              >
                                <EyeOff className="size-3.5" aria-hidden="true" />
                                <span>{t('categorySidebar.hide-default-category')}</span>
                              </DropdownMenuItem>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    );
                  })}
                </div>
              </div>
            </section>
          </ContextSidebarBody>
          <div className="context-sidebar-foot border-t border-subtle px-gutter py-2.5">
            {isStarsSynced && (
              <div className="app-side-foot-status justify-between">
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <span className="app-status-dot" aria-hidden="true" />
                  <span className="truncate">{t('categorySidebar.synced')}</span>
                </span>
                <CircleCheck className="size-3.5 shrink-0" aria-hidden="true" />
              </div>
            )}
            <TooltipProvider delayDuration={300}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <div
                    data-testid="sidebar-last-sync"
                    tabIndex={0}
                    aria-label={`${t('searchBar.last-synced')}: ${formattedLastSyncFull ?? formattedLastSync}`}
                    className="app-side-foot-meta min-w-0 rounded-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="inline-flex min-w-0 items-center gap-1.5">
                      <Clock className="size-3 shrink-0" aria-hidden="true" />
                      <span className="truncate">{t('searchBar.last-synced')}</span>
                    </span>
                    <span className="shrink-0 tabular-nums text-secondary">
                      {formattedLastSync}
                    </span>
                  </div>
                </TooltipTrigger>
                <TooltipContent side="right" className="whitespace-nowrap">
                  <p className="font-medium text-foreground">{t('searchBar.last-synced')}</p>
                  <p className="mt-0.5 text-secondary tabular-nums">
                    {formattedLastSyncFull ?? formattedLastSync}
                  </p>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </div>
        </div>
      </div>

      {editModalOpen && (
        <Suspense fallback={null}>
          <LazyCategoryEditModal
            isOpen={editModalOpen}
            onClose={handleCloseModal}
            category={editingCategory}
            isCreating={isCreatingCategory}
          />
        </Suspense>
      )}

      <Dialog
        open={Boolean(renamingSmartView)}
        onOpenChange={(open) => {
          if (!open) setRenamingSmartView(null);
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('smartViews.rename-title')}</DialogTitle>
            <DialogDescription>{t('smartViews.rename-message')}</DialogDescription>
          </DialogHeader>
          <Input
            type="text"
            autoFocus
            value={renameSmartViewDraft}
            onChange={(e) => setRenameSmartViewDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                handleConfirmRenameSmartView();
              }
            }}
            aria-label={t('smartViews.rename-title')}
            placeholder={t('smartViews.name-placeholder')}
            maxLength={48}
          />
          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setRenamingSmartView(null)}
            >
              {t('smartViews.cancel')}
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={!renameSmartViewDraft.trim()}
              onClick={handleConfirmRenameSmartView}
            >
              {t('smartViews.rename')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </aside>
  );
};
