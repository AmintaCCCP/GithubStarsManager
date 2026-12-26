import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const sampleRepo = {
    id: 1,
    name: 'demo-repo',
    full_name: 'alice/demo-repo',
    description: 'Demo repository',
    html_url: 'https://github.com/alice/demo-repo',
    stargazers_count: 100,
    forks_count: 5,
    forks: 5,
    language: 'TypeScript',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-02T00:00:00.000Z',
    pushed_at: '2026-01-03T00:00:00.000Z',
    owner: { login: 'alice', avatar_url: 'https://example.com/alice.png' },
    topics: [],
  };

  const storeState = {
    isAuthenticated: true,
    user: { id: 1, login: 'alice', avatar_url: 'https://example.com/alice.png' },
    githubToken: 'token-alice',
    currentView: 'repositories' as const,
    settingsReturnView: null as string | null,
    selectedCategory: 'all',
    themeMode: 'dark' as const,
    systemTheme: 'dark' as const,
    themePresetLight: 'default' as const,
    themePresetDark: 'default' as const,
    themeTokens: {},
    language: 'en' as const,
    hasHydrated: true,
    repositories: [sampleRepo],
    searchResults: [sampleRepo],
    searchFilters: {
      query: '',
      tags: [],
      languages: [],
      platforms: [],
      licenses: [],
      sortBy: 'stars',
      sortOrder: 'desc',
    },
    customCategories: [],
    hiddenDefaultCategoryIds: [],
    defaultCategoryOverrides: {},
    categoryMatchMode: 'effective',
    similarView: null,
    exitSimilarView: vi.fn(),
    setSelectedCategory: vi.fn(),
    setSettingsReturnView: vi.fn(),
    setCurrentView: vi.fn(),
  };

  return {
    storeState,
    renderCounts: {
      categorySidebar: 0,
      searchBar: 0,
      repositoryList: 0,
      workspacePageHeader: 0,
    },
    useAppStore: Object.assign(
      vi.fn((selector?: (state: typeof storeState) => unknown) =>
        selector ? selector(storeState) : storeState,
      ),
      {
        getState: vi.fn(() => storeState),
      },
    ),
  };
});

vi.mock('./store/useAppStore', () => ({
  useAppStore: mocks.useAppStore,
  getAllCategories: () => [{ id: 'all', name: 'All', icon: '📁', keywords: [] }],
  getOrderedCategories: () => [{ id: 'all', name: 'All', icon: '📁', keywords: [] }],
  sortCategoriesByOrder: (items: unknown[]) => items,
}));

vi.mock('./hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('./hooks/useAutoUpdateCheck', () => ({ useAutoUpdateCheck: vi.fn() }));
vi.mock('./hooks/useWebHashRouting', () => ({ useWebHashRouting: vi.fn() }));
vi.mock('./hooks/useSystemThemeSync', () => ({ useSystemThemeSync: vi.fn() }));
vi.mock('./hooks/useAICacheMaintenance', () => ({ useAICacheMaintenance: vi.fn() }));
vi.mock('./features/lifecycle/hooks/useBackendLifecycle', () => ({ useBackendLifecycle: vi.fn() }));
vi.mock('./hooks/aiAnalysisJobController', () => ({
  aiAnalysisJobController: { abortAllJobs: vi.fn() },
  useAIAnalysisJobs: () => ({
    repositories: {
      kind: 'repositories',
      originView: 'repositories',
      isRunning: false,
      isPaused: false,
      progress: { current: 0, total: 0 },
      currentItemLabel: null,
    },
    discovery: {
      kind: 'discovery',
      originView: 'subscription',
      isRunning: false,
      isPaused: false,
      progress: { current: 0, total: 0 },
      currentItemLabel: null,
    },
  }),
}));
vi.mock('./services/logger', () => ({
  logger: {
    setLevel: vi.fn(),
    isDebugMode: vi.fn(() => false),
    info: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
    errorFromError: vi.fn(),
  },
}));
vi.mock('./components/LoginScreen', () => ({ LoginScreen: () => null }));
vi.mock('./components/Header', () => ({ Header: () => null }));
vi.mock('./components/DebugModeIndicator', () => ({ DebugModeIndicator: () => null }));
vi.mock('./components/BackToTop', () => ({ BackToTop: () => null }));
vi.mock('./components/UpdateNotificationBanner', () => ({ UpdateNotificationBanner: () => null }));
vi.mock('./components/ProfileStatusBanners', () => ({ ProfileStatusBanners: () => null }));
vi.mock('./components/ListsPushIndicator', () => ({ ListsPushIndicator: () => null }));
vi.mock('./components/BackgroundAIAnalysisIndicator', () => ({
  BackgroundAIAnalysisIndicator: () => null,
}));
vi.mock('./components/FloatingOverlayDock', () => ({ FloatingOverlayDock: () => null }));
vi.mock('./components/PluginPageHost', () => ({ PluginPageHost: () => null }));
vi.mock('./components/DeepLinkHost', () => ({ DeepLinkHost: () => null }));
vi.mock('./components/ErrorBoundary', () => ({
  ErrorBoundary: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('./components/CategorySidebar', () => ({
  CategorySidebar: () => {
    mocks.renderCounts.categorySidebar += 1;
    return <aside data-testid="mock-category-sidebar" />;
  },
}));
vi.mock('./components/SearchBar', () => ({
  SearchBar: () => {
    mocks.renderCounts.searchBar += 1;
    return <div data-testid="mock-search-bar" />;
  },
  RepositoriesHeaderActions: () => null,
}));
vi.mock('./components/RepositoryList', () => ({
  RepositoryList: () => {
    mocks.renderCounts.repositoryList += 1;
    return <div data-testid="mock-repository-list" />;
  },
}));
vi.mock('./components/WorkspacePageHeader', () => ({
  WorkspacePageHeader: () => {
    mocks.renderCounts.workspacePageHeader += 1;
    return <div data-testid="mock-workspace-header" />;
  },
}));

import App from './App';

describe('Desktop sidebar resize RAF & DOM-ref performance', () => {
  const originalRaf = window.requestAnimationFrame;
  const originalCancelRaf = window.cancelAnimationFrame;
  const originalGetComputedStyle = window.getComputedStyle;

  let nextRafId = 1;
  let rafCallbacks = new Map<number, FrameRequestCallback>();
  let rafRequestCount = 0;
  let rafCancelCount = 0;

  const flushRaf = () => {
    const callbacks = Array.from(rafCallbacks.entries());
    rafCallbacks.clear();
    for (const [, cb] of callbacks) {
      cb(performance.now());
    }
  };

  const drainRaf = () => {
    while (rafCallbacks.size > 0) {
      flushRaf();
    }
  };

  const resetRenderCounts = () => {
    mocks.renderCounts.categorySidebar = 0;
    mocks.renderCounts.searchBar = 0;
    mocks.renderCounts.repositoryList = 0;
    mocks.renderCounts.workspacePageHeader = 0;
  };

  beforeEach(() => {
    localStorage.removeItem('gsm:sidebar-width');
    nextRafId = 1;
    rafCallbacks = new Map();
    rafRequestCount = 0;
    rafCancelCount = 0;
    resetRenderCounts();

    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      rafRequestCount += 1;
      const id = nextRafId++;
      rafCallbacks.set(id, cb);
      return id;
    });
    window.cancelAnimationFrame = vi.fn((id: number) => {
      if (rafCallbacks.delete(id)) {
        rafCancelCount += 1;
      }
    });
  });

  afterEach(() => {
    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCancelRaf;
    window.getComputedStyle = originalGetComputedStyle;
    localStorage.removeItem('gsm:sidebar-width');
    vi.restoreAllMocks();
  });

  it('triggers 0 React rerenders during pointermove, coalesces RAF writes, clamps width, and commits once on pointerup', () => {
    const { container } = render(<App />);

    const workspace = container.querySelector<HTMLElement>('.route-workspace');
    const resizer = screen.getByRole('separator');
    expect(workspace).not.toBeNull();
    expect(workspace!.style.getPropertyValue('--app-sidebar-width')).toBe('256px');
    expect(resizer).toHaveAttribute('aria-valuenow', '256');

    // Clear initial mount render counts and nested theme RAF calls
    drainRaf();
    resetRenderCounts();
    rafRequestCount = 0;
    rafCancelCount = 0;

    // Start dragging from x = 256
    fireEvent.pointerDown(resizer, { button: 0, clientX: 256 });

    // Visual resizing state toggled via DOM without React rerenders
    expect(workspace!.dataset.resizing).toBe('true');
    expect(workspace!.classList.contains('select-none')).toBe(true);
    expect(resizer.dataset.resizing).toBe('true');
    expect(mocks.renderCounts).toEqual({
      categorySidebar: 0,
      searchBar: 0,
      repositoryList: 0,
      workspacePageHeader: 0,
    });

    // Multiple pointermove events in the same frame should coalesce into a single RAF
    for (let dx = 4; dx <= 40; dx += 4) {
      fireEvent.pointerMove(window, { clientX: 256 + dx });
    }
    expect(rafRequestCount).toBe(1);
    expect(mocks.renderCounts).toEqual({
      categorySidebar: 0,
      searchBar: 0,
      repositoryList: 0,
      workspacePageHeader: 0,
    });

    // Flush the animation frame: DOM ref updates, still 0 React rerenders
    act(() => {
      flushRaf();
    });
    expect(workspace!.style.getPropertyValue('--app-sidebar-width')).toBe('296px');
    expect(resizer).toHaveAttribute('aria-valuenow', '296');
    expect(localStorage.getItem('gsm:sidebar-width')).toBeNull();
    expect(mocks.renderCounts).toEqual({
      categorySidebar: 0,
      searchBar: 0,
      repositoryList: 0,
      workspacePageHeader: 0,
    });

    // Drag past upper bound (340) and then settle at 312 without flushing RAF yet
    fireEvent.pointerMove(window, { clientX: 500 });
    act(() => {
      flushRaf();
    });
    expect(workspace!.style.getPropertyValue('--app-sidebar-width')).toBe('340px');
    expect(resizer).toHaveAttribute('aria-valuenow', '340');

    // Move to 312 (pending RAF) and release pointer
    fireEvent.pointerMove(window, { clientX: 312 });
    expect(rafCallbacks.size).toBe(1);
    expect(mocks.renderCounts).toEqual({
      categorySidebar: 0,
      searchBar: 0,
      repositoryList: 0,
      workspacePageHeader: 0,
    });

    fireEvent.pointerUp(window);

    // Pending RAF was cancelled, final width flushed to DOM, visual state cleared,
    // React committed once, and localStorage persisted
    expect(rafCancelCount).toBe(1);
    expect(rafCallbacks.size).toBe(0);
    expect(workspace!.dataset.resizing).toBeUndefined();
    expect(workspace!.classList.contains('select-none')).toBe(false);
    expect(resizer.dataset.resizing).toBeUndefined();
    expect(workspace!.style.getPropertyValue('--app-sidebar-width')).toBe('312px');
    expect(resizer).toHaveAttribute('aria-valuenow', '312');
    expect(localStorage.getItem('gsm:sidebar-width')).toBe('312');
    expect(mocks.renderCounts).toEqual({
      categorySidebar: 1,
      searchBar: 1,
      repositoryList: 1,
      workspacePageHeader: 1,
    });
  });

  it('handles pointercancel and unmount cleanup without leaking RAF or window listeners', () => {
    const { container, unmount } = render(<App />);
    const workspace = container.querySelector<HTMLElement>('.route-workspace')!;
    const resizer = screen.getByRole('separator');

    drainRaf();
    resetRenderCounts();
    rafCancelCount = 0;

    // pointercancel should cancel pending RAF, flush clamped min width, and persist
    fireEvent.pointerDown(resizer, { button: 0, clientX: 256 });
    fireEvent.pointerMove(window, { clientX: 50 }); // clamps to 196
    expect(rafCallbacks.size).toBe(1);
    expect(mocks.renderCounts.repositoryList).toBe(0);

    fireEvent.pointerCancel(window);
    expect(rafCancelCount).toBe(1);
    expect(workspace.dataset.resizing).toBeUndefined();
    expect(workspace.style.getPropertyValue('--app-sidebar-width')).toBe('196px');
    expect(resizer).toHaveAttribute('aria-valuenow', '196');
    expect(localStorage.getItem('gsm:sidebar-width')).toBe('196');

    // Start another drag and unmount mid-drag
    rafCancelCount = 0;
    fireEvent.pointerDown(resizer, { button: 0, clientX: 196 });
    fireEvent.pointerMove(window, { clientX: 240 });
    expect(rafCallbacks.size).toBe(1);

    unmount();
    expect(rafCancelCount).toBe(1);
    expect(rafCallbacks.size).toBe(0);
    expect(localStorage.getItem('gsm:sidebar-width')).toBe('240');

    // Subsequent window pointermove events must not throw or schedule RAF
    const rafCountBefore = rafRequestCount;
    fireEvent.pointerMove(window, { clientX: 300 });
    expect(rafRequestCount).toBe(rafCountBefore);
  });

  it('supports keyboard resize and double-click reset in both LTR and RTL modes', () => {
    const { container } = render(<App />);
    const workspace = container.querySelector<HTMLElement>('.route-workspace')!;
    const resizer = screen.getByRole('separator');

    // LTR keyboard checks
    fireEvent.keyDown(resizer, { key: 'ArrowRight' });
    expect(workspace.style.getPropertyValue('--app-sidebar-width')).toBe('272px');
    expect(resizer).toHaveAttribute('aria-valuenow', '272');
    expect(localStorage.getItem('gsm:sidebar-width')).toBe('272');

    fireEvent.keyDown(resizer, { key: 'ArrowLeft', shiftKey: true });
    expect(workspace.style.getPropertyValue('--app-sidebar-width')).toBe('240px');
    expect(resizer).toHaveAttribute('aria-valuenow', '240');
    expect(localStorage.getItem('gsm:sidebar-width')).toBe('240');

    fireEvent.keyDown(resizer, { key: 'Home' });
    expect(resizer).toHaveAttribute('aria-valuenow', '196');
    expect(localStorage.getItem('gsm:sidebar-width')).toBe('196');

    fireEvent.keyDown(resizer, { key: 'End' });
    expect(resizer).toHaveAttribute('aria-valuenow', '340');
    expect(localStorage.getItem('gsm:sidebar-width')).toBe('340');

    fireEvent.keyDown(resizer, { key: 'Enter' });
    expect(resizer).toHaveAttribute('aria-valuenow', '256');
    expect(localStorage.getItem('gsm:sidebar-width')).toBe('256');

    fireEvent.keyDown(resizer, { key: 'ArrowRight', shiftKey: true });
    expect(resizer).toHaveAttribute('aria-valuenow', '288');

    fireEvent.keyDown(resizer, { key: '0' });
    expect(resizer).toHaveAttribute('aria-valuenow', '256');

    // RTL mode: dragging left widens sidebar, ArrowLeft widens sidebar
    window.getComputedStyle = vi.fn(() => ({ direction: 'rtl' }) as CSSStyleDeclaration);

    fireEvent.keyDown(resizer, { key: 'ArrowLeft' });
    expect(resizer).toHaveAttribute('aria-valuenow', '272');
    expect(localStorage.getItem('gsm:sidebar-width')).toBe('272');

    fireEvent.pointerDown(resizer, { button: 0, clientX: 300 });
    fireEvent.pointerMove(window, { clientX: 270 }); // -30px in RTL => +30px width => 302
    fireEvent.pointerUp(window);
    expect(workspace.style.getPropertyValue('--app-sidebar-width')).toBe('302px');
    expect(resizer).toHaveAttribute('aria-valuenow', '302');
    expect(localStorage.getItem('gsm:sidebar-width')).toBe('302');

    // Double-click resets to default 256
    fireEvent.doubleClick(resizer);
    expect(workspace.style.getPropertyValue('--app-sidebar-width')).toBe('256px');
    expect(resizer).toHaveAttribute('aria-valuenow', '256');
    expect(localStorage.getItem('gsm:sidebar-width')).toBe('256');
  });
});
