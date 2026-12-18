import { Profiler } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('./store/useAppStore');

import App from './App';
import { useAppStore } from './store/useAppStore';
import type { Repository } from './types';

const shellRenderCounts = vi.hoisted(() => ({
  header: 0,
  profileStatusBanners: 0,
  updateNotificationBanner: 0,
  backToTop: 0,
}));

vi.mock('./components/Header', () => ({
  Header: () => {
    shellRenderCounts.header += 1;
    return <header data-testid="mock-header" />;
  },
}));

vi.mock('./components/ProfileStatusBanners', () => ({
  ProfileStatusBanners: () => {
    shellRenderCounts.profileStatusBanners += 1;
    return null;
  },
}));

vi.mock('./components/UpdateNotificationBanner', () => ({
  UpdateNotificationBanner: () => {
    shellRenderCounts.updateNotificationBanner += 1;
    return null;
  },
}));

vi.mock('./components/BackToTop', () => ({
  BackToTop: () => {
    shellRenderCounts.backToTop += 1;
    return null;
  },
}));

vi.mock('./components/DebugModeIndicator', () => ({ DebugModeIndicator: () => null }));
vi.mock('./components/SyncModeChoiceModal', () => ({ SyncModeChoiceModal: () => null }));
vi.mock('./components/ListsPushIndicator', () => ({ ListsPushIndicator: () => null }));
vi.mock('./components/PluginPageHost', () => ({ PluginPageHost: () => null }));
vi.mock('./components/DeepLinkHost', () => ({ DeepLinkHost: () => null }));
vi.mock('./components/SearchBar', () => ({ SearchBar: () => <div data-testid="mock-search-bar" /> }));
vi.mock('./components/CategorySidebar', () => ({ CategorySidebar: () => <aside data-testid="mock-sidebar" /> }));
vi.mock('./components/RepositoryList', () => ({
  RepositoryList: ({ repositories, isPreSorted }: { repositories: Repository[]; isPreSorted?: boolean }) => (
    <div data-testid="mock-repo-list" data-pre-sorted={String(Boolean(isPreSorted))}>
      {repositories.length}
    </div>
  ),
}));
vi.mock('./components/WorkspacePageHeader', () => ({ WorkspacePageHeader: () => <div /> }));
vi.mock('./components/ReleaseTimeline', () => ({
  ReleaseTimeline: () => <div data-testid="mock-releases" />,
}));
vi.mock('./hooks/useAutoUpdateCheck', () => ({ useAutoUpdateCheck: () => undefined }));
vi.mock('./hooks/useWebHashRouting', () => ({ useWebHashRouting: () => undefined }));
vi.mock('./hooks/useSystemThemeSync', () => ({ useSystemThemeSync: () => undefined }));
vi.mock('./hooks/useAICacheMaintenance', () => ({ useAICacheMaintenance: () => undefined }));
vi.mock('./features/lifecycle/hooks/useBackendLifecycle', () => ({ useBackendLifecycle: () => undefined }));
vi.mock('./lib/themePresets', () => ({ applyThemePreset: () => undefined }));
vi.mock('./utils/themeTokens', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./utils/themeTokens')>();
  return {
    ...actual,
    applyThemeTokens: () => undefined,
  };
});
vi.mock('./i18n', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./i18n')>();
  return {
    ...actual,
    changeAppLanguage: () => Promise.resolve(),
  };
});

const makeRepository = (id: number): Repository => ({
  id,
  name: `repo-${id}`,
  full_name: `owner/repo-${id}`,
  description: `Description ${id}`,
  html_url: `https://github.com/owner/repo-${id}`,
  stargazers_count: 100 + id,
  forks_count: 1,
  forks: 1,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  pushed_at: '2026-01-03T00:00:00.000Z',
  owner: { login: 'owner', avatar_url: '' },
  topics: [],
});

describe('App shell store subscription scoping', () => {
  const initialState = useAppStore.getState();

  beforeEach(() => {
    shellRenderCounts.header = 0;
    shellRenderCounts.profileStatusBanners = 0;
    shellRenderCounts.updateNotificationBanner = 0;
    shellRenderCounts.backToTop = 0;

    useAppStore.setState({
      ...initialState,
      isAuthenticated: true,
      hasHydrated: true,
      currentView: 'repositories',
      selectedCategory: 'all',
      repositories: [makeRepository(1), makeRepository(2)],
      searchResults: [],
    });
  });

  afterEach(() => {
    cleanup();
    useAppStore.setState(initialState, true);
  });

  it('does not re-render root App or shell children on repositories, searchResults, or searchFilters updates', () => {
    let appRenders = 0;
    render(
      <Profiler
        id="app-root"
        onRender={() => {
          appRenders += 1;
        }}
      >
        <App />
      </Profiler>,
    );

    expect(shellRenderCounts.header).toBeGreaterThanOrEqual(1);

    // Reset counters after initial mount
    appRenders = 0;
    shellRenderCounts.header = 0;
    shellRenderCounts.profileStatusBanners = 0;
    shellRenderCounts.updateNotificationBanner = 0;
    shellRenderCounts.backToTop = 0;

    act(() => {
      const repo1 = useAppStore.getState().repositories[0];
      useAppStore.getState().updateRepository({
        ...repo1,
        stargazers_count: repo1.stargazers_count + 1,
      });
    });

    act(() => {
      useAppStore.getState().setSearchResults([useAppStore.getState().repositories[0]]);
    });

    act(() => {
      useAppStore.getState().setSearchFilters({ query: 'repo-1' });
    });

    console.info(
      `[bench] App shell re-renders after repo + searchResults + searchFilters updates: app=${appRenders}, header=${shellRenderCounts.header}`,
    );

    expect(shellRenderCounts.header).toBe(0);
    expect(shellRenderCounts.profileStatusBanners).toBe(0);
    expect(shellRenderCounts.updateNotificationBanner).toBe(0);
    expect(shellRenderCounts.backToTop).toBe(0);
  });

  it('keeps the repository list updating after subscriptions moved into RepositoriesView', () => {
    render(<App />);

    expect(screen.getByTestId('mock-repo-list')).toHaveTextContent('2');

    act(() => {
      useAppStore.getState().setRepositories([
        makeRepository(1),
        makeRepository(2),
        makeRepository(3),
      ]);
    });

    expect(screen.getByTestId('mock-repo-list')).toHaveTextContent('3');

    act(() => {
      useAppStore.getState().setSearchResults([useAppStore.getState().repositories[0]]);
      useAppStore.getState().setSearchFilters({ query: 'repo-1' });
    });

    expect(screen.getByTestId('mock-repo-list')).toHaveTextContent('1');
  });

  it('does not re-render App shell while on another view (releases) when repositories update', async () => {
    useAppStore.setState({ currentView: 'releases' });

    await act(async () => {
      render(<App />);
    });

    shellRenderCounts.header = 0;
    shellRenderCounts.profileStatusBanners = 0;
    shellRenderCounts.updateNotificationBanner = 0;
    shellRenderCounts.backToTop = 0;

    act(() => {
      const repo1 = useAppStore.getState().repositories[0];
      useAppStore.getState().updateRepository({
        ...repo1,
        ai_summary: 'Background sync update',
      });
    });

    expect(shellRenderCounts.header).toBe(0);
    expect(shellRenderCounts.profileStatusBanners).toBe(0);
    expect(shellRenderCounts.updateNotificationBanner).toBe(0);
    expect(shellRenderCounts.backToTop).toBe(0);
  });

  it('passes isPreSorted only when active searchResults is distinct from repositories and similarView is inactive', () => {
    const repos = [makeRepository(1), makeRepository(2)];
    useAppStore.setState({
      repositories: repos,
      searchResults: repos,
      searchFilters: {
        ...initialState.searchFilters,
        sortBy: 'updated',
      },
      similarView: null,
    });

    render(<App />);

    // searchResults === repositories means initial/unsorted reference, so RepositoryList must still sort.
    expect(screen.getByTestId('mock-repo-list')).toHaveAttribute('data-pre-sorted', 'false');

    act(() => {
      useAppStore.getState().setSearchResults([repos[1], repos[0]]);
    });
    expect(screen.getByTestId('mock-repo-list')).toHaveAttribute('data-pre-sorted', 'true');

    act(() => {
      useAppStore.getState().enterSimilarView([repos[0]], repos[1]);
    });
    expect(screen.getByTestId('mock-repo-list')).toHaveAttribute('data-pre-sorted', 'false');
  });
});
