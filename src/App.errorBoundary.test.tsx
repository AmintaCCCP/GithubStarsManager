import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { i18n } from './i18n';
import enErrors from './locales/en/errors.json';

const mocks = vi.hoisted(() => {
  const storeState = {
    isAuthenticated: true,
    currentView: 'repositories',
    selectedCategory: 'all',
    themeMode: 'light',
    systemTheme: 'light',
    themePresetLight: 'default',
    themePresetDark: 'default',
    themeTokens: {},
    language: 'en',
    hasHydrated: true,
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
    repositories: [],
    customCategories: [],
    hiddenDefaultCategoryIds: [],
    defaultCategoryOverrides: {},
    categoryMatchMode: 'any',
    setSelectedCategory: vi.fn(),
    similarView: null,
    exitSimilarView: vi.fn(),
  };

  return {
    storeState,
    shouldThrowInRepoList: true,
    useAppStore: vi.fn((selector?: (state: typeof storeState) => unknown) =>
      selector ? selector(storeState) : storeState,
    ),
  };
});

Object.assign(mocks.useAppStore, {
  getState: vi.fn(() => mocks.storeState),
});

vi.mock('./store/useAppStore', () => ({
  useAppStore: mocks.useAppStore,
  getAllCategories: () => [],
  getOrderedCategories: () => [],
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

vi.mock('./hooks/useAutoUpdateCheck', () => ({ useAutoUpdateCheck: vi.fn() }));
vi.mock('./hooks/useSystemThemeSync', () => ({ useSystemThemeSync: vi.fn() }));
vi.mock('./hooks/useWebHashRouting', () => ({ useWebHashRouting: vi.fn() }));
vi.mock('./hooks/useAICacheMaintenance', () => ({ useAICacheMaintenance: vi.fn() }));
vi.mock('./features/lifecycle/hooks/useBackendLifecycle', () => ({ useBackendLifecycle: vi.fn() }));
vi.mock('./lib/themePresets', () => ({ applyThemePreset: vi.fn() }));
vi.mock('./utils/themeTokens', () => ({ applyThemeTokens: vi.fn() }));
vi.mock('./services/electronProxy', () => ({
  isElectron: () => false,
  loadEncryptedXAuthViaDesktop: vi.fn().mockResolvedValue(null),
  desktopBridge: {
    isSupported: () => false,
    setLanguage: vi.fn(),
  },
}));

vi.mock('./components/Header', () => ({
  Header: () => (
    <header data-testid="app-header">
      <button type="button">Switch Tab</button>
    </header>
  ),
}));
vi.mock('./components/LoginScreen', () => ({ LoginScreen: () => null }));
vi.mock('./components/SearchBar', () => ({
  SearchBar: () => null,
  RepositoriesHeaderActions: () => null,
}));
vi.mock('./components/CategorySidebar', () => ({ CategorySidebar: () => null }));
vi.mock('./components/WorkspacePageHeader', () => ({ WorkspacePageHeader: () => null }));
vi.mock('./components/BackToTop', () => ({ BackToTop: () => null }));
vi.mock('./components/DebugModeIndicator', () => ({ DebugModeIndicator: () => null }));
vi.mock('./components/ProfileStatusBanners', () => ({ ProfileStatusBanners: () => null }));
vi.mock('./components/UpdateNotificationBanner', () => ({ UpdateNotificationBanner: () => null }));
vi.mock('./components/ListsPushIndicator', () => ({ ListsPushIndicator: () => null }));
vi.mock('./components/PluginPageHost', () => ({ PluginPageHost: () => null }));
vi.mock('./components/DeepLinkHost', () => ({ DeepLinkHost: () => null }));

vi.mock('./components/RepositoryList', () => ({
  RepositoryList: () => {
    if (mocks.shouldThrowInRepoList) {
      throw new Error("Cannot read properties of undefined (reading 'stargazers_count')");
    }
    return <div data-testid="repo-list-ok">Repositories loaded</div>;
  },
}));

import App from './App';

describe('App RepositoriesView ErrorBoundary isolation', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(async () => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.shouldThrowInRepoList = true;
    i18n.addResourceBundle('en', 'errors', enErrors, true, true);
    await i18n.changeLanguage('en');
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it('keeps Header mounted and recovers RepositoriesView in place on Try Again', () => {
    render(<App />);

    expect(screen.getByTestId('app-header')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Switch Tab' })).toBeEnabled();
    expect(
      screen.getByRole('heading', { name: enErrors.errorBoundary.viewTitle }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Cannot read properties of undefined (reading 'stargazers_count')"),
    ).toBeInTheDocument();

    mocks.shouldThrowInRepoList = false;
    fireEvent.click(screen.getByRole('button', { name: enErrors.errorBoundary.tryAgain }));

    expect(screen.getByTestId('app-header')).toBeInTheDocument();
    expect(screen.getByTestId('repo-list-ok')).toBeInTheDocument();
  });
});
