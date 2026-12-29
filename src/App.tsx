import React, {
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useCallback,
  useDeferredValue,
  useState,
  useRef,
} from 'react';
import { Header } from './components/Header';
import { SkipLinks } from './components/SkipLinks';
import { SearchBar, RepositoriesHeaderActions } from './components/SearchBar';
import { RepositoryList, type MobileRepositoryAnalysisActions } from './components/RepositoryList';
import { CategorySidebar } from './components/CategorySidebar';
import { WorkspacePageHeader } from './components/WorkspacePageHeader';
import { useIsMobile } from './hooks/useIsMobile';
import { KeepAliveViewActiveContext, useKeepAliveViewActive } from './hooks/useKeepAliveViewActive';

import { DebugModeIndicator } from './components/DebugModeIndicator';

import { BackToTop } from './components/BackToTop';
import { ErrorBoundary } from './components/ErrorBoundary';
import { useAppStore, getAllCategories } from './store/useAppStore';
import { useSystemThemeSync } from './hooks/useSystemThemeSync';
import { resolveTheme, selectAppShellState } from './store/selectors';
import { useShallow } from 'zustand/react/shallow';
import { applyThemePreset } from './lib/themePresets';
import { applyThemeTokens } from './utils/themeTokens';
import { changeAppLanguage, ensureLanguageTierLoaded } from './i18n';
import { useAutoUpdateCheck } from './hooks/useAutoUpdateCheck';
import { useWebHashRouting } from './hooks/useWebHashRouting';
import * as dialogHook from './hooks/useDialog';
import {
  requestLeaveSettingsIfDirty,
  setGlobalSettingsDirtyEntry,
  useSettingsDirtyState,
} from './components/settings/SettingsDirtyContext';
import { logger } from './services/logger';
import { UpdateNotificationBanner } from './components/UpdateNotificationBanner';
import { ProfileStatusBanners } from './components/ProfileStatusBanners';
import { ListsPushIndicator } from './components/ListsPushIndicator';
import { BackgroundAIAnalysisIndicator } from './components/BackgroundAIAnalysisIndicator';
import { BackgroundVectorIndexingIndicator } from './components/BackgroundVectorIndexingIndicator';
import { FloatingOverlayDock } from './components/FloatingOverlayDock';
import { aiAnalysisJobController } from './hooks/aiAnalysisJobController';
import { vectorIndexingJobController } from './hooks/vectorIndexingJobController';
import { githubStatusStore } from './hooks/githubStatusStore';
import type { AppState } from './types';
import { PluginPageHost } from './components/PluginPageHost';
import { DeepLinkHost } from './components/DeepLinkHost';
import { AheadForkExplorerHost } from './components/AheadForkExplorerHost';
import { GlobalCommandPalette } from './components/GlobalCommandPalette';
import { useBackendLifecycle } from './features/lifecycle/hooks/useBackendLifecycle';
import { useAICacheMaintenance } from './hooks/useAICacheMaintenance';
import { useAppHeaderOffset } from './hooks/useToastViewportOffset';
import { useForkMonitorRootBridge } from './features/forks/hooks/useForkMonitorBridge';
import { hasActiveSearchFilters } from './utils/repoSearch';
import { isElectron, loadEncryptedXAuthViaDesktop } from './services/electronProxy';
import { useT } from './i18n/useT';
import { AppShellSkeleton, ViewContentSkeleton } from './components/ui/skeleton';
import { filterRepositoriesByCategory } from './utils/categoryUtils';

const LazyLoginScreen = React.lazy(() =>
  import('./components/LoginScreen').then((module) => ({ default: module.LoginScreen })),
);

const loadDeferredLocaleForActiveLanguage = () => {
  const activeLanguage = useAppStore.getState().language;
  if (!activeLanguage) return Promise.resolve();
  return ensureLanguageTierLoaded(activeLanguage, 'deferred').catch((error) => {
    logger.warn('i18n', 'Failed to load deferred locale bundle', { activeLanguage, error });
  });
};

const LazyReleaseTimeline = React.lazy(() =>
  Promise.all([import('./components/ReleaseTimeline'), loadDeferredLocaleForActiveLanguage()]).then(
    ([module]) => ({ default: module.ReleaseTimeline }),
  ),
);
const LazyForkTimeline = React.lazy(() =>
  Promise.all([import('./components/ForkTimeline'), loadDeferredLocaleForActiveLanguage()]).then(
    ([module]) => ({ default: module.ForkTimeline }),
  ),
);
const LazySettingsPanel = React.lazy(() =>
  Promise.all([import('./components/SettingsPanel'), loadDeferredLocaleForActiveLanguage()]).then(
    ([module]) => ({ default: module.SettingsPanel }),
  ),
);
const LazyDiscoveryView = React.lazy(() =>
  Promise.all([import('./components/DiscoveryView'), loadDeferredLocaleForActiveLanguage()]).then(
    ([module]) => ({ default: module.DiscoveryView }),
  ),
);
const LazyGistView = React.lazy(() =>
  Promise.all([import('./components/GistView'), loadDeferredLocaleForActiveLanguage()]).then(
    ([module]) => ({ default: module.GistView }),
  ),
);

const DEFAULT_SIDEBAR_WIDTH = 256;
const MIN_SIDEBAR_WIDTH = 196;
const MAX_SIDEBAR_WIDTH = 340;
const SIDEBAR_WIDTH_STORAGE_KEY = 'gsm:sidebar-width';

function readPersistedSidebarWidth(): number {
  try {
    const raw = localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
    const parsed = raw ? Number(raw) : NaN;
    if (Number.isFinite(parsed) && parsed >= MIN_SIDEBAR_WIDTH && parsed <= MAX_SIDEBAR_WIDTH) {
      return Math.round(parsed);
    }
  } catch {
    // Ignore storage read failures in restricted environments.
  }
  return DEFAULT_SIDEBAR_WIDTH;
}

const ViewLoadingFallback: React.FC = () => {
  const t = useT('app');
  return <ViewContentSkeleton label={t('appShell.loading')} />;
};

// 懒视图只保留错误边界。Suspense 上移到 App 视图容器的外层：这样懒模块
// 加载期间整个淡入容器都不挂载，动画在目标内容真正提交时才开始播放，
// 而不是先在 loading 占位上播完。
const LazyViewBoundary: React.FC<{ children: React.ReactNode; resetKey?: string | number }> = ({
  children,
  resetKey,
}) => (
  <ErrorBoundary scope="view" resetKey={resetKey}>
    {children}
  </ErrorBoundary>
);

/**
 * Main repository view combining category sidebar, search bar, and repository list.
 * Switches between search results and full list based on active search filters.
 */
const RepositoriesView = React.memo(
  ({
    selectedCategory,
    onCategorySelect,
  }: {
    selectedCategory: string;
    onCategorySelect: (category: string) => void;
  }) => {
    const t = useT('app');
    const isViewActive = useKeepAliveViewActive();
    const similarView = useAppStore((state) => state.similarView);
    const exitSimilarView = useAppStore((state) => state.exitSimilarView);
    const {
      repositories,
      searchResults,
      searchFilters,
      language,
      customCategories,
      hiddenDefaultCategoryIds,
      defaultCategoryOverrides,
      categoryMatchMode,
    } = useAppStore(
      useShallow((state) => ({
        repositories: state.repositories,
        searchResults: state.searchResults,
        searchFilters: state.searchFilters,
        language: state.language,
        customCategories: state.customCategories,
        hiddenDefaultCategoryIds: state.hiddenDefaultCategoryIds,
        defaultCategoryOverrides: state.defaultCategoryOverrides,
        categoryMatchMode: state.categoryMatchMode,
      })),
    );
    const isActive = hasActiveSearchFilters(searchFilters);
    const allCategories = useMemo(
      () =>
        getAllCategories(
          customCategories,
          language,
          hiddenDefaultCategoryIds,
          defaultCategoryOverrides,
        ),
      [customCategories, language, hiddenDefaultCategoryIds, defaultCategoryOverrides],
    );
    const currentCategory = allCategories.find((category) => category.id === selectedCategory);
    const currentCategoryRepositories = useMemo(() => {
      if (selectedCategory === 'all') return repositories;
      const category = allCategories.find((item) => item.id === selectedCategory);
      return category
        ? filterRepositoriesByCategory(repositories, category, categoryMatchMode)
        : [];
    }, [repositories, selectedCategory, allCategories, categoryMatchMode]);
    const analyzedRepositoryCount = useMemo(
      () =>
        currentCategoryRepositories.reduce(
          (count, repository) =>
            count + (repository.analyzed_at && !repository.analysis_failed ? 1 : 0),
          0,
        ),
      [currentCategoryRepositories],
    );
    // Similar view preserves the user's sort preference, which is not a search
    // filter and must not trigger the "search takes precedence" exit.
    const hasActiveQueryOrFilter = hasActiveSearchFilters({
      ...searchFilters,
      sortBy: 'stars',
      sortOrder: 'desc',
    });

    // 相似视图下用户发起搜索时，自动退出相似视图（搜索优先于相似浏览，避免界面歧义）
    useEffect(() => {
      if (similarView?.active && hasActiveQueryOrFilter) {
        exitSimilarView();
      }
    }, [similarView?.active, hasActiveQueryOrFilter, exitSimilarView]);

    const [sidebarWidth, setSidebarWidth] = useState<number>(readPersistedSidebarWidth);
    const sidebarWidthRef = useRef<number>(sidebarWidth);
    const workspaceRef = useRef<HTMLDivElement | null>(null);
    const separatorRef = useRef<HTMLDivElement | null>(null);
    const resizeCleanupRef = useRef<(() => void) | null>(null);
    const isMobile = useIsMobile();
    const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
    const [showAISummary, setShowAISummary] = useState(true);
    const [mobileAnalysisActions, setMobileAnalysisActions] = useState<
      MobileRepositoryAnalysisActions | undefined
    >(undefined);

    useEffect(() => {
      if (!isMobile && mobileDrawerOpen) {
        setMobileDrawerOpen(false);
      }
    }, [isMobile, mobileDrawerOpen]);

    useEffect(
      () => () => {
        resizeCleanupRef.current?.();
      },
      [],
    );

    const persistSidebarWidth = useCallback((width: number) => {
      try {
        localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(width));
      } catch {
        // Ignore storage write failures in restricted environments.
      }
    }, []);

    const applySidebarWidthToDom = useCallback((width: number) => {
      sidebarWidthRef.current = width;
      workspaceRef.current?.style.setProperty('--app-sidebar-width', `${width}px`);
      separatorRef.current?.setAttribute('aria-valuenow', String(width));
    }, []);

    const setResizingVisualState = useCallback((active: boolean) => {
      const workspace = workspaceRef.current;
      if (workspace) {
        if (active) {
          workspace.dataset.resizing = 'true';
          workspace.classList.add('select-none');
        } else {
          delete workspace.dataset.resizing;
          workspace.classList.remove('select-none');
        }
      }
      const separator = separatorRef.current;
      if (separator) {
        if (active) {
          separator.dataset.resizing = 'true';
        } else {
          delete separator.dataset.resizing;
        }
      }
    }, []);

    const commitSidebarWidth = useCallback(
      (nextWidth: number) => {
        // End any in-flight drag first so its deferred persist (stopResizing) cannot
        // overwrite the value we are about to commit.
        resizeCleanupRef.current?.();
        const clamped = Math.min(
          MAX_SIDEBAR_WIDTH,
          Math.max(MIN_SIDEBAR_WIDTH, Math.round(nextWidth)),
        );
        applySidebarWidthToDom(clamped);
        setSidebarWidth(clamped);
        persistSidebarWidth(clamped);
      },
      [applySidebarWidthToDom, persistSidebarWidth],
    );

    const handleSidebarResizeStart = useCallback(
      (event: React.PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return;
        event.preventDefault();
        resizeCleanupRef.current?.();
        const startX = event.clientX;
        // In RTL the sidebar sits on the right, so dragging left must widen it.
        const directionSign = getComputedStyle(event.currentTarget).direction === 'rtl' ? -1 : 1;
        const startWidth = sidebarWidthRef.current;
        let latestWidth = startWidth;
        let rafId: number | null = null;
        let cleanedUp = false;
        setResizingVisualState(true);

        const flushWidth = () => {
          rafId = null;
          applySidebarWidthToDom(latestWidth);
        };

        const handlePointerMove = (moveEvent: PointerEvent) => {
          const next = Math.min(
            MAX_SIDEBAR_WIDTH,
            Math.max(
              MIN_SIDEBAR_WIDTH,
              Math.round(startWidth + directionSign * (moveEvent.clientX - startX)),
            ),
          );
          if (next === latestWidth) return;
          latestWidth = next;
          if (rafId === null) {
            rafId = window.requestAnimationFrame(flushWidth);
          }
        };

        const stopResizing = () => {
          if (cleanedUp) return;
          cleanedUp = true;
          if (rafId !== null) {
            window.cancelAnimationFrame(rafId);
            rafId = null;
          }
          applySidebarWidthToDom(latestWidth);
          setResizingVisualState(false);
          window.removeEventListener('pointermove', handlePointerMove);
          window.removeEventListener('pointerup', stopResizing);
          window.removeEventListener('pointercancel', stopResizing);
          resizeCleanupRef.current = null;
          setSidebarWidth(latestWidth);
          persistSidebarWidth(latestWidth);
        };

        window.addEventListener('pointermove', handlePointerMove);
        window.addEventListener('pointerup', stopResizing);
        window.addEventListener('pointercancel', stopResizing);
        resizeCleanupRef.current = stopResizing;
      },
      [applySidebarWidthToDom, persistSidebarWidth, setResizingVisualState],
    );

    const handleSidebarResizeReset = useCallback(() => {
      commitSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
    }, [commitSidebarWidth]);

    const handleSidebarResizeKeyDown = useCallback(
      (event: React.KeyboardEvent<HTMLDivElement>) => {
        // Arrow keys follow the visual side: in RTL the sidebar is on the right.
        const step =
          (event.shiftKey ? 32 : 16) *
          (getComputedStyle(event.currentTarget).direction === 'rtl' ? -1 : 1);
        switch (event.key) {
          case 'ArrowLeft':
            event.preventDefault();
            commitSidebarWidth(sidebarWidthRef.current - step);
            break;
          case 'ArrowRight':
            event.preventDefault();
            commitSidebarWidth(sidebarWidthRef.current + step);
            break;
          case 'Home':
            event.preventDefault();
            commitSidebarWidth(MIN_SIDEBAR_WIDTH);
            break;
          case 'End':
            event.preventDefault();
            commitSidebarWidth(MAX_SIDEBAR_WIDTH);
            break;
          case 'Enter':
          case '0':
            event.preventDefault();
            commitSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
            break;
          default:
            break;
        }
      },
      [commitSidebarWidth],
    );

    // 相似仓库视图激活时，列表数据源切换为相似结果，且忽略分类过滤
    const isNormalCategoryBrowsing = !isActive && !similarView?.active;
    const listRepositories = similarView?.active
      ? similarView.similarResults
      : isActive
        ? searchResults
        : currentCategoryRepositories;
    const currentCategoryTitle =
      selectedCategory === 'all'
        ? t('categorySidebar.all-repositories')
        : (currentCategory?.name ?? t('categorySidebar.all-repositories'));

    const isFirstRunEmptyCanvas = repositories.length === 0 && !isActive && !similarView?.active;

    if (isFirstRunEmptyCanvas) {
      return (
        <div
          id={isViewActive ? 'main-content' : undefined}
          tabIndex={-1}
          className="flex min-h-[calc(100vh-4rem)] w-full items-center justify-center px-4 py-8 sm:px-6 focus:outline-none"
        >
          <div className="w-full max-w-xl">
            <RepositoryList
              repositories={listRepositories}
              selectedCategory="all"
              isPreSorted={false}
              showAISummary={showAISummary}
              onShowAISummaryChange={setShowAISummary}
              onMobileAnalysisActionsChange={setMobileAnalysisActions}
            />
          </div>
        </div>
      );
    }

    return (
      <div
        ref={workspaceRef}
        className="route-workspace data-[resizing=true]:select-none"
        style={{ '--app-sidebar-width': `${sidebarWidth}px` } as React.CSSProperties}
      >
        <CategorySidebar
          repositories={repositories}
          selectedCategory={selectedCategory}
          onCategorySelect={onCategorySelect}
          mobileOpen={mobileDrawerOpen}
          onMobileOpenChange={setMobileDrawerOpen}
        />
        <div
          ref={separatorRef}
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={t('appShell.sidebar-resizer')}
          aria-valuenow={sidebarWidth}
          aria-valuemin={MIN_SIDEBAR_WIDTH}
          aria-valuemax={MAX_SIDEBAR_WIDTH}
          onPointerDown={handleSidebarResizeStart}
          onDoubleClick={handleSidebarResizeReset}
          onKeyDown={handleSidebarResizeKeyDown}
          className="group hidden w-2 shrink-0 cursor-col-resize items-stretch justify-center self-stretch rounded-sm select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:flex"
        >
          <div className="w-px bg-border transition-[width,background-color] duration-micro ease-out-subtle group-hover:w-[2px] group-hover:bg-accent-solid/70 group-focus-visible:w-[2px] group-focus-visible:bg-accent-solid/70 group-data-[resizing=true]:w-[2px] group-data-[resizing=true]:bg-accent-solid/70" />
        </div>
        <div
          id={isViewActive ? 'main-content' : undefined}
          tabIndex={-1}
          className={`workspace-content app-workspace-content flex flex-col p-0! lg:py-2! lg:pr-2.5! lg:pl-0! focus:outline-none ${isMobile ? 'gap-0!' : ''}`}
        >
          {isMobile ? (
            <>
              <div className="sticky top-[44px] z-30 border-b border-subtle bg-navigator/95 px-3 pt-1.5 pb-2 backdrop-blur-sm">
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <h1 className="m-0 flex min-w-0 items-baseline gap-1.5 truncate text-[15px] font-semibold leading-5 tracking-[-0.011em] text-foreground">
                    <span className="truncate">{currentCategoryTitle}</span>
                    <span
                      className="shrink-0 text-label-sm font-normal text-tertiary"
                      aria-hidden="true"
                    >
                      ·
                    </span>
                    <span className="shrink-0 text-label-sm font-normal text-tertiary tabular-nums">
                      {currentCategoryRepositories.length}
                    </span>
                  </h1>
                </div>
                <SearchBar
                  onOpenMobileDrawer={() => setMobileDrawerOpen(true)}
                  isMobileDrawerOpen={mobileDrawerOpen}
                  activeCategoryLabel={currentCategoryTitle}
                  hasActiveCategoryFilter={selectedCategory !== 'all'}
                  showAISummary={showAISummary}
                  onShowAISummaryChange={setShowAISummary}
                  mobileAnalysisActions={mobileAnalysisActions}
                />
              </div>
              <div className="min-w-0 flex-1 px-3 pt-2.5 pb-4">
                <RepositoryList
                  repositories={listRepositories}
                  selectedCategory={similarView?.active ? 'all' : selectedCategory}
                  isCategoryFiltered={isNormalCategoryBrowsing}
                  isPreSorted={isActive && !similarView?.active && searchResults !== repositories}
                  showAISummary={showAISummary}
                  onShowAISummaryChange={setShowAISummary}
                  onMobileAnalysisActionsChange={setMobileAnalysisActions}
                />
              </div>
            </>
          ) : (
            <div className="min-w-0 flex-1 space-y-4 px-4 py-4 sm:px-5">
              <WorkspacePageHeader
                eyebrow={t('categorySidebar.workspace-label')}
                section={t('header.menu-repositories')}
                title={currentCategoryTitle}
                meta={
                  <div className="flex items-center gap-2 text-label-sm text-tertiary tabular-nums">
                    <span>
                      {t('categorySidebar.repository-count', {
                        count: currentCategoryRepositories.length,
                      })}
                    </span>
                    {analyzedRepositoryCount > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>
                          {t('searchResultStats.ai-analyzed-count', {
                            count: analyzedRepositoryCount,
                          })}
                        </span>
                      </>
                    )}
                  </div>
                }
                actions={<RepositoriesHeaderActions analysisActions={mobileAnalysisActions} />}
              />
              <SearchBar
                showAISummary={showAISummary}
                onShowAISummaryChange={setShowAISummary}
                mobileAnalysisActions={mobileAnalysisActions}
              />
              <RepositoryList
                repositories={listRepositories}
                selectedCategory={similarView?.active ? 'all' : selectedCategory}
                isCategoryFiltered={isNormalCategoryBrowsing}
                isPreSorted={isActive && !similarView?.active && searchResults !== repositories}
                showAISummary={showAISummary}
                onShowAISummaryChange={setShowAISummary}
                onMobileAnalysisActionsChange={setMobileAnalysisActions}
              />
            </div>
          )}
        </div>
      </div>
    );
  },
);
RepositoriesView.displayName = 'RepositoriesView';

const ReleasesView = React.memo(() => (
  <LazyViewBoundary>
    <LazyReleaseTimeline />
  </LazyViewBoundary>
));
ReleasesView.displayName = 'ReleasesView';

const GistsView = React.memo(() => (
  <LazyViewBoundary>
    <LazyGistView />
  </LazyViewBoundary>
));
GistsView.displayName = 'GistsView';

const ForksView = React.memo(() => (
  <LazyViewBoundary>
    <LazyForkTimeline />
  </LazyViewBoundary>
));
ForksView.displayName = 'ForksView';

const SettingsView = React.memo(() => (
  <LazyViewBoundary>
    <LazySettingsPanel />
  </LazyViewBoundary>
));
SettingsView.displayName = 'SettingsView';

const DiscoverySubscriptionView = React.memo(() => <LazyDiscoveryView />);
DiscoverySubscriptionView.displayName = 'DiscoverySubscriptionView';

const useNullDialog = () => null;

function useSafeOptionalDialog() {
  const useDialogContext = Object.hasOwn(dialogHook, 'useOptionalDialog')
    ? dialogHook.useOptionalDialog
    : useNullDialog;
  return useDialogContext();
}

function App() {
  const t = useT('app');
  const dialog = useSafeOptionalDialog();
  const settingsDirty = useSettingsDirtyState();
  const {
    isAuthenticated,
    user,
    githubToken,
    currentView,
    selectedCategory,
    themeMode,
    systemTheme,
    themePresetLight,
    themePresetDark,
    themeTokens,
    language,
    hasHydrated,
    setSelectedCategory,
    setSettingsReturnView,
  } = useAppStore(useShallow(selectAppShellState));

  const confirmLeaveSettings = useCallback(
    (targetView?: AppState['currentView']) =>
      requestLeaveSettingsIfDirty({
        dialog,
        t,
        targetLabel: targetView ? t(`header.menu-${targetView}`) : undefined,
      }),
    [dialog, t],
  );

  useAutoUpdateCheck();
  useBackendLifecycle(hasHydrated);
  useAICacheMaintenance(hasHydrated);
  useForkMonitorRootBridge();
  const topShellRef = useRef<HTMLDivElement | null>(null);
  useAppHeaderOffset(topShellRef);
  useWebHashRouting({
    hasHydrated,
    isAuthenticated,
    currentView,
    selectedCategory,
    confirmLeaveSettings,
  });

  useEffect(() => {
    if (
      !isAuthenticated ||
      currentView !== 'settings' ||
      !settingsDirty.isDirty ||
      settingsDirty.bypassBeforeUnload
    ) {
      return;
    }
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [isAuthenticated, currentView, settingsDirty.isDirty, settingsDirty.bypassBeforeUnload]);

  const theme = resolveTheme(themeMode, systemTheme);
  useSystemThemeSync(themeMode);

  // Restore persisted frontend debug level at startup so capture is active
  // app-wide, not only after DiagnosticLogsPanel mounts.
  useEffect(() => {
    if (sessionStorage.getItem('gsm:frontend-debug') === 'true') {
      logger.setLevel('debug');
    }
  }, []);

  // Restore persisted encrypted X auth cookies on desktop startup after hydration completes (#356)
  useEffect(() => {
    if (!hasHydrated || !isElectron()) return;
    loadEncryptedXAuthViaDesktop()
      .then((auth) => {
        if (auth) {
          const current = useAppStore.getState().xTweetAuth;
          if (!current || current.authToken !== auth.authToken || current.ct0 !== auth.ct0) {
            logger.info('xAuth', 'Restoring encrypted X auth from disk');
            useAppStore.getState().setXTweetAuth(auth);
          } else {
            logger.debug(
              'xAuth',
              'Encrypted X auth already matches in-memory state; skipping restore',
            );
          }
        } else {
          logger.debug('xAuth', 'No encrypted X auth found on disk');
        }
      })
      .catch((err: unknown) => {
        logger.errorFromError('xAuth', 'Failed to load encrypted X auth from disk', err);
      });
  }, [hasHydrated]);

  useEffect(() => {
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
    // Suppress every color transition for one frame so the theme flip snaps
    // instead of smearing across the whole shell (better-ui recipe).
    const style = document.createElement('style');
    style.textContent = '*,*::before,*::after{transition:none !important}';
    document.head.appendChild(style);
    const raf = requestAnimationFrame(() => requestAnimationFrame(() => style.remove()));
    return () => {
      cancelAnimationFrame(raf);
      style.remove();
    };
  }, [theme]);

  // Theme preset (palette/radius/font/shadow skin) rides on data-theme;
  // 深浅模式可分别配置，随解析出的主题切换生效。
  const activeThemePreset = theme === 'dark' ? themePresetDark : themePresetLight;
  useEffect(() => {
    applyThemePreset(activeThemePreset);
  }, [activeThemePreset]);

  // Theme token（开发守则 §14）：内联 CSS 变量覆盖预设；恢复默认时删掉内联值，
  // 预设的 --radius / --primary 自然重新生效。排在预设 effect 之后即可。
  useEffect(() => {
    applyThemeTokens(themeTokens, undefined, theme);
  }, [themeTokens, theme, activeThemePreset]);

  // 视图切换并发渲染：切换瞬间先保留旧视图画面，新视图在低优先级渲染完
  // 再一次性提交，避免重视图（几百张卡片）同步挂载造成的长帧卡顿。
  const deferredView = useDeferredValue(currentView);
  type AppView = AppState['currentView'];

  // Account session identity used to isolate kept-alive views, scroll offsets,
  // and app-scoped AI analysis jobs across account switches or logout.
  const authSessionIdentity = isAuthenticated
    ? `${githubToken ?? ''}\u0000${user?.id ?? ''}\u0000${user?.login ?? ''}`
    : '__logged_out__';
  const prevAuthSessionIdentityRef = useRef(authSessionIdentity);
  const [workspaceSessionKey, setWorkspaceSessionKey] = useState(0);
  const [visitedViews, setVisitedViews] = useState<AppView[]>(() => [deferredView]);

  const scrollOffsetsRef = useRef<Partial<Record<AppView, number>>>({});
  const activeViewRef = useRef<AppView>(deferredView);
  const isRestoringScrollRef = useRef(false);

  // Reset kept-alive view trees, saved scroll offsets, and active AI jobs on
  // logout or account switch so no previous-account state leaks.
  useEffect(() => {
    if (prevAuthSessionIdentityRef.current === authSessionIdentity) return;
    prevAuthSessionIdentityRef.current = authSessionIdentity;
    aiAnalysisJobController.abortAllJobs();
    vectorIndexingJobController.abortSilentlyAndReset();
    githubStatusStore.resetSession();
    setGlobalSettingsDirtyEntry(null);
    scrollOffsetsRef.current = {};
    setSettingsReturnView?.(null);
    setWorkspaceSessionKey((prev) => prev + 1);
    setVisitedViews([currentView]);
    activeViewRef.current = currentView;
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [authSessionIdentity, currentView, setSettingsReturnView]);

  // Lazily mount each top-level view on its first visit.
  useEffect(() => {
    if (!isAuthenticated) return;
    setVisitedViews((prev) => (prev.includes(deferredView) ? prev : [...prev, deferredView]));
  }, [deferredView, isAuthenticated]);

  const mountedViews = useMemo<AppView[]>(
    () => (visitedViews.includes(deferredView) ? visitedViews : [...visitedViews, deferredView]),
    [visitedViews, deferredView],
  );

  // Track the active view's scroll offset continuously so hiding the previous
  // view via display:none cannot clamp window.scrollY before it is saved.
  useEffect(() => {
    if (!isAuthenticated) return;
    const handleScroll = () => {
      if (isRestoringScrollRef.current) return;
      scrollOffsetsRef.current[activeViewRef.current] = window.scrollY;
    };
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', handleScroll);
    };
  }, [isAuthenticated]);

  // Restore the target view's saved scroll offset before paint on view switch.
  // Keep isRestoringScrollRef active across the browser's async scroll event
  // frame so programmatic window.scrollTo does not overwrite the saved offset.
  useLayoutEffect(() => {
    if (!isAuthenticated) return;
    const previousView = activeViewRef.current;
    if (previousView !== deferredView && scrollOffsetsRef.current[previousView] === undefined) {
      scrollOffsetsRef.current[previousView] = window.scrollY;
    }
    activeViewRef.current = deferredView;
    const targetY = scrollOffsetsRef.current[deferredView] ?? 0;
    isRestoringScrollRef.current = true;
    window.scrollTo({ top: targetY, behavior: 'auto' });
    let frameId: number | null = null;
    if (typeof window.requestAnimationFrame === 'function') {
      frameId = window.requestAnimationFrame(() => {
        frameId = null;
        isRestoringScrollRef.current = false;
      });
    } else {
      isRestoringScrollRef.current = false;
    }
    return () => {
      if (frameId !== null && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(frameId);
      }
      isRestoringScrollRef.current = false;
    };
  }, [deferredView, isAuthenticated]);

  // Language side effect: zustand 的 language 是唯一事实源，这里只负责装载
  // 语言包、切换 i18next 并同步 <html lang>。
  useEffect(() => {
    if (!language) return;
    void changeAppLanguage(language).catch((error) => {
      logger.warn('i18n', 'Failed to change app language', { language, error });
    });
  }, [language]);

  useEffect(() => {
    if (currentView !== 'repositories' && language) {
      void ensureLanguageTierLoaded(language, 'deferred').catch((error) => {
        logger.warn('i18n', 'Failed to load deferred locale bundle for view', {
          currentView,
          language,
          error,
        });
      });
    }
  }, [currentView, language]);

  const handleCategorySelect = useCallback(
    (category: string) => {
      // 相似仓库视图下点击分类 = 离开相似视图并切换到该分类，避免交互歧义
      if (useAppStore.getState().similarView?.active) {
        useAppStore.getState().exitSimilarView();
      }
      setSelectedCategory(category);
    },
    [setSelectedCategory],
  );

  const renderView = useCallback(
    (view: AppView) => {
      switch (view) {
        case 'repositories':
          return (
            <ErrorBoundary scope="view" resetKey={`${view}:${selectedCategory}`}>
              <RepositoriesView
                selectedCategory={selectedCategory}
                onCategorySelect={handleCategorySelect}
              />
            </ErrorBoundary>
          );
        case 'gists':
          return <GistsView />;
        case 'releases':
          return <ReleasesView />;
        case 'forks':
          return <ForksView />;
        case 'subscription':
          return (
            <ErrorBoundary scope="view" resetKey={view}>
              <DiscoverySubscriptionView />
            </ErrorBoundary>
          );
        case 'settings':
          return <SettingsView />;
        default:
          return null;
      }
    },
    [selectedCategory, handleCategorySelect],
  );

  // Show loading state while store is hydrating to ensure correct theme is applied
  if (!hasHydrated) {
    return <AppShellSkeleton label={t('appShell.loading')} />;
  }

  if (!isAuthenticated) {
    return (
      <>
        <SkipLinks />
        <ProfileStatusBanners />
        <Suspense fallback={<AppShellSkeleton label={t('appShell.loading')} />}>
          <LazyLoginScreen />
        </Suspense>
        <DeepLinkHost hasHydrated={hasHydrated} />
      </>
    );
  }

  return (
    <div className="ui-shell min-h-screen bg-navigator text-foreground transition-colors duration-200">
      <SkipLinks />
      <div ref={topShellRef} className="sticky top-0 z-header" data-testid="app-top-shell">
        <ProfileStatusBanners />
        <UpdateNotificationBanner />
        <Header />
      </div>
      <main tabIndex={-1} className="app-main focus:outline-none">
        {/* Lazy-mounted keep-alive shell: each top-level view mounts on first
            visit and remains mounted across tab switches. Inactive views are
            hidden via CSS display hiding, hidden, aria-hidden, and inert so
            off-screen controls cannot receive focus, shortcuts, or AT focus. */}
        {mountedViews.map((view) => {
          const isActive = view === deferredView;
          return (
            <div
              key={`${workspaceSessionKey}:${view}`}
              data-keep-alive-view={view}
              data-active={isActive ? 'true' : 'false'}
              hidden={!isActive}
              aria-hidden={isActive ? undefined : true}
              inert={!isActive ? true : undefined}
              className={isActive ? 'motion-safe:animate-fade-in' : 'hidden'}
            >
              <KeepAliveViewActiveContext value={isActive}>
                <Suspense fallback={<ViewLoadingFallback />}>{renderView(view)}</Suspense>
              </KeepAliveViewActiveContext>
            </div>
          );
        })}
      </main>
      <FloatingOverlayDock>
        <BackToTop />
        <BackgroundAIAnalysisIndicator />
        <BackgroundVectorIndexingIndicator />
        <ListsPushIndicator />
        <DebugModeIndicator />
      </FloatingOverlayDock>
      <PluginPageHost />
      <DeepLinkHost hasHydrated={hasHydrated} />
      <AheadForkExplorerHost />
      <GlobalCommandPalette />
    </div>
  );
}

export default App;
