import React, { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { githubStatusStore } from './hooks/githubStatusStore';

const mocks = vi.hoisted(() => {
  const storeState = {
    isAuthenticated: true,
    user: { id: 1, login: 'alice', avatar_url: 'https://example.com/alice.png' } as {
      id: number;
      login: string;
      avatar_url: string;
    } | null,
    githubToken: 'token-alice' as string | null,
    currentView: 'repositories' as
      'repositories' | 'gists' | 'releases' | 'forks' | 'settings' | 'subscription',
    settingsReturnView: null as string | null,
    selectedCategory: 'all',
    themeMode: 'dark' as const,
    systemTheme: 'dark' as const,
    themePresetLight: 'default' as const,
    themePresetDark: 'default' as const,
    themeTokens: {},
    language: 'en' as const,
    hasHydrated: true,
    repositories: [],
    searchResults: [],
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
    useAppStore: Object.assign(
      vi.fn((selector?: (state: typeof storeState) => unknown) =>
        selector ? selector(storeState) : storeState,
      ),
      {
        getState: vi.fn(() => storeState),
      },
    ),
    abortAllJobs: vi.fn(),
    releasesMountCount: 0,
    reposMountCount: 0,
  };
});

vi.mock('./store/useAppStore', () => ({
  useAppStore: mocks.useAppStore,
  getAllCategories: () => [{ id: 'all', name: 'All', icon: '📁', keywords: [] }],
  getOrderedCategories: () => [{ id: 'all', name: 'All', icon: '📁', keywords: [] }],
  sortCategoriesByOrder: (items: unknown[]) => items,
}));

vi.mock('./hooks/aiAnalysisJobController', () => ({
  aiAnalysisJobController: {
    abortAllJobs: mocks.abortAllJobs,
  },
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

vi.mock('./hooks/useAutoUpdateCheck', () => ({ useAutoUpdateCheck: vi.fn() }));
vi.mock('./hooks/useWebHashRouting', () => ({ useWebHashRouting: vi.fn() }));
vi.mock('./hooks/useSystemThemeSync', () => ({ useSystemThemeSync: vi.fn() }));
vi.mock('./hooks/useAICacheMaintenance', () => ({ useAICacheMaintenance: vi.fn() }));
vi.mock('./features/lifecycle/hooks/useBackendLifecycle', () => ({ useBackendLifecycle: vi.fn() }));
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
vi.mock('./components/LoginScreen', () => ({
  LoginScreen: () => <div data-testid="login-screen" />,
}));
vi.mock('./components/Header', () => ({ Header: () => <header data-testid="app-header" /> }));
vi.mock('./components/CategorySidebar', () => ({ CategorySidebar: () => null }));
vi.mock('./components/SearchBar', () => ({
  SearchBar: () => null,
  RepositoriesHeaderActions: () => null,
}));
vi.mock('./components/WorkspacePageHeader', () => ({ WorkspacePageHeader: () => null }));
vi.mock('./components/DebugModeIndicator', () => ({ DebugModeIndicator: () => null }));
vi.mock('./components/BackToTop', () => ({ BackToTop: () => null }));
vi.mock('./components/UpdateNotificationBanner', () => ({ UpdateNotificationBanner: () => null }));
vi.mock('./components/ProfileStatusBanners', () => ({ ProfileStatusBanners: () => null }));
vi.mock('./components/ListsPushIndicator', () => ({ ListsPushIndicator: () => null }));
vi.mock('./components/PluginPageHost', () => ({ PluginPageHost: () => null }));
vi.mock('./components/DeepLinkHost', () => ({ DeepLinkHost: () => null }));
vi.mock('./components/ErrorBoundary', () => ({
  ErrorBoundary: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('./components/RepositoryList', () => ({
  RepositoryList: () => {
    const [selectedCount, setSelectedCount] = useState(0);
    React.useEffect(() => {
      mocks.reposMountCount += 1;
    }, []);
    return (
      <div data-testid="mock-repo-list">
        <span data-testid="repo-local-state">{selectedCount}</span>
        <button type="button" onClick={() => setSelectedCount((n) => n + 1)}>
          Increment Repo State
        </button>
      </div>
    );
  },
}));

vi.mock('./components/ReleaseTimeline', () => ({
  ReleaseTimeline: () => {
    const [expanded, setExpanded] = useState(false);
    React.useEffect(() => {
      mocks.releasesMountCount += 1;
    }, []);
    return (
      <div data-testid="mock-release-timeline">
        <span data-testid="release-local-state">{expanded ? 'expanded' : 'collapsed'}</span>
        <button type="button" onClick={() => setExpanded(true)}>
          Expand Release Notes
        </button>
      </div>
    );
  },
}));

import App from './App';

const switchView = async (
  rerender: (ui: React.ReactElement) => void,
  view: typeof mocks.storeState.currentView,
) => {
  mocks.storeState.currentView = view;
  await act(async () => {
    rerender(<App />);
    await Promise.resolve();
    await Promise.resolve();
  });
};

describe('App keep-alive views, scroll restoration, and account reset', () => {
  let scrollToSpy: ReturnType<typeof vi.fn>;
  let currentScrollY = 0;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.releasesMountCount = 0;
    mocks.reposMountCount = 0;
    mocks.storeState.isAuthenticated = true;
    mocks.storeState.user = { id: 1, login: 'alice', avatar_url: 'https://example.com/alice.png' };
    mocks.storeState.githubToken = 'token-alice';
    mocks.storeState.currentView = 'repositories';
    currentScrollY = 0;

    Object.defineProperty(window, 'scrollY', {
      configurable: true,
      get: () => currentScrollY,
    });
    scrollToSpy = vi.fn((options?: ScrollToOptions | number, y?: number) => {
      if (typeof options === 'number') {
        currentScrollY = y ?? 0;
      } else if (options && typeof options.top === 'number') {
        currentScrollY = options.top;
      }
    });
    window.scrollTo = scrollToSpy as unknown as typeof window.scrollTo;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('lazily mounts views on first visit, preserves local state and scroll offsets, and marks inactive views inert', async () => {
    const { rerender } = render(<App />);

    // Initial mount: only repositories is mounted; releases has not mounted yet
    expect(screen.getByTestId('mock-repo-list')).toBeInTheDocument();
    expect(screen.queryByTestId('mock-release-timeline')).not.toBeInTheDocument();
    expect(mocks.reposMountCount).toBe(1);
    expect(mocks.releasesMountCount).toBe(0);

    // Mutate local state and scroll position in Repositories
    fireEvent.click(screen.getByRole('button', { name: 'Increment Repo State' }));
    expect(screen.getByTestId('repo-local-state')).toHaveTextContent('1');
    currentScrollY = 420;
    fireEvent.scroll(window);

    // Switch to Releases
    await switchView(rerender, 'releases');
    await waitFor(() => expect(screen.getByTestId('mock-release-timeline')).toBeInTheDocument());
    expect(mocks.releasesMountCount).toBe(1);
    expect(scrollToSpy).toHaveBeenLastCalledWith({ top: 0, behavior: 'auto' });

    // Inactive Repositories pane is hidden, aria-hidden, and inert
    const reposPane = document.querySelector<HTMLElement>('[data-keep-alive-view="repositories"]');
    expect(reposPane?.getAttribute('data-active')).toBe('false');
    expect(reposPane?.getAttribute('aria-hidden')).toBe('true');
    expect(reposPane?.hasAttribute('hidden')).toBe(true);
    expect(reposPane?.hasAttribute('inert')).toBe(true);

    // Mutate local state and scroll position in Releases
    fireEvent.click(screen.getByRole('button', { name: 'Expand Release Notes' }));
    expect(screen.getByTestId('release-local-state')).toHaveTextContent('expanded');
    currentScrollY = 260;
    fireEvent.scroll(window);

    // Return to Repositories: local state and scroll offset restored without remounting
    await switchView(rerender, 'repositories');
    expect(mocks.reposMountCount).toBe(1);
    expect(screen.getByTestId('repo-local-state')).toHaveTextContent('1');
    expect(scrollToSpy).toHaveBeenLastCalledWith({ top: 420, behavior: 'auto' });

    // Return to Releases: local state and scroll offset restored without remounting
    await switchView(rerender, 'releases');
    expect(mocks.releasesMountCount).toBe(1);
    expect(screen.getByTestId('release-local-state')).toHaveTextContent('expanded');
    expect(scrollToSpy).toHaveBeenLastCalledWith({ top: 260, behavior: 'auto' });
  });

  it('aborts active AI jobs and resets kept-alive views and scroll offsets on account switch and logout', async () => {
    const { rerender } = render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Increment Repo State' }));
    expect(screen.getByTestId('repo-local-state')).toHaveTextContent('1');
    currentScrollY = 500;
    fireEvent.scroll(window);

    await switchView(rerender, 'releases');
    await waitFor(() => expect(screen.getByTestId('mock-release-timeline')).toBeInTheDocument());

    // Switch account from alice -> bob
    const resetSessionSpy = vi.spyOn(githubStatusStore, 'resetSession');
    mocks.storeState.user = { id: 2, login: 'bob', avatar_url: 'https://example.com/bob.png' };
    mocks.storeState.githubToken = 'token-bob';
    mocks.storeState.currentView = 'repositories';
    await act(async () => {
      rerender(<App />);
      await Promise.resolve();
    });

    expect(mocks.abortAllJobs).toHaveBeenCalledTimes(1);
    expect(resetSessionSpy).toHaveBeenCalledTimes(1);
    expect(mocks.storeState.setSettingsReturnView).toHaveBeenCalledWith(null);
    // Previous-account local state and Releases view instance are completely cleared
    expect(screen.getByTestId('repo-local-state')).toHaveTextContent('0');
    expect(screen.queryByTestId('mock-release-timeline')).not.toBeInTheDocument();
    expect(scrollToSpy).toHaveBeenLastCalledWith({ top: 0, behavior: 'auto' });

    // Logout also aborts active jobs and resets GitHub status state
    mocks.storeState.isAuthenticated = false;
    mocks.storeState.user = null;
    mocks.storeState.githubToken = null;
    await act(async () => {
      rerender(<App />);
      await Promise.resolve();
    });

    expect(mocks.abortAllJobs).toHaveBeenCalledTimes(2);
    expect(resetSessionSpy).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('login-screen')).toBeInTheDocument();
  });
});
