import { makeT } from '../../i18n/useT';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BackendPanel } from './BackendPanel';

const mocks = vi.hoisted(() => {
  const storeState = {
    language: 'zh',
    repositories: [],
    releases: [],
    aiConfigs: [],
    webdavConfigs: [],
    activeAIConfig: null,
    activeWebDAVConfig: null,
    hiddenDefaultCategoryIds: [],
    categoryOrder: [],
    customCategories: [],
    assetFilters: {},
    collapsedSidebarCategoryCount: 20,
    backendApiSecret: null,
    githubToken: 'ghp-local-token',
    setBackendApiSecret: vi.fn(),
    setRepositories: vi.fn(),
    setReleases: vi.fn(),
    setAIConfigs: vi.fn(),
    setWebDAVConfigs: vi.fn(),
    showDefaultCategory: vi.fn(),
    hideDefaultCategory: vi.fn(),
  };

  return {
    storeState,
    useAppStore: vi.fn((selector?: (state: typeof storeState) => unknown) =>
      selector ? selector(storeState) : storeState,
    ),
    backend: {
      init: vi.fn(),
      checkHealth: vi.fn(),
      verifyAuth: vi.fn(),
      isAvailable: true,
      configuredUrl: null as string | null,
      backendUrl: null as string | null,
      rememberActiveUrl: vi.fn(),
      syncRepositories: vi.fn(),
      syncReleases: vi.fn(),
      syncAIConfigs: vi.fn(),
      syncWebDAVConfigs: vi.fn(),
      syncSettings: vi.fn(),
      fetchRepositories: vi.fn(),
      fetchReleases: vi.fn(),
      fetchAIConfigs: vi.fn(),
      fetchWebDAVConfigs: vi.fn(),
      fetchSettings: vi.fn(),
    },
    tryRestoreAuthFromBackend: vi.fn(),
    syncLocalGitHubTokenToBackend: vi.fn(),
    toast: vi.fn(),
    confirm: vi.fn(),
  };
});

vi.mock('../../store/useAppStore', () => ({ useAppStore: mocks.useAppStore }));
vi.mock('../../services/backendAdapter', () => ({ backend: mocks.backend }));
vi.mock('../../services/autoSync', () => ({
  tryRestoreAuthFromBackend: mocks.tryRestoreAuthFromBackend,
  syncLocalGitHubTokenToBackend: mocks.syncLocalGitHubTokenToBackend,
}));
vi.mock('../../hooks/useDialog', () => ({
  useDialog: () => ({ toast: mocks.toast, confirm: mocks.confirm }),
}));

const health = { version: '0.1.0', timestamp: '2026-08-19T00:00:00Z' };
const t = makeT('en', 'app');

describe('BackendPanel token synchronization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.backend.init.mockResolvedValue(undefined);
    mocks.backend.verifyAuth.mockResolvedValue(true);
    mocks.syncLocalGitHubTokenToBackend.mockResolvedValue(true);
    mocks.tryRestoreAuthFromBackend.mockResolvedValue(false);
  });

  it('syncs the local GitHub token when the backend becomes reachable on panel mount', async () => {
    mocks.backend.checkHealth.mockResolvedValue(health);

    render(<BackendPanel t={t} />);

    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.syncLocalGitHubTokenToBackend).toHaveBeenCalledOnce();
    expect(screen.getByText('Connected')).toBeTruthy();
  });

  it('syncs the local GitHub token after a successful manual test connection', async () => {
    mocks.backend.checkHealth.mockResolvedValueOnce(null).mockResolvedValue(health);

    render(<BackendPanel t={t} />);

    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.syncLocalGitHubTokenToBackend).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('Test Connection'));

    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.backend.init).toHaveBeenCalledWith(undefined, { allowAutoDetect: true });
    expect(mocks.syncLocalGitHubTokenToBackend).toHaveBeenCalledOnce();
  });

  it('does not sync the token when the backend is unreachable', async () => {
    mocks.backend.checkHealth.mockResolvedValue(null);

    render(<BackendPanel t={t} />);

    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.syncLocalGitHubTokenToBackend).not.toHaveBeenCalled();
    expect(screen.getByText('Not Connected')).toBeTruthy();
  });

  it('displays an inline field error and focuses the URL input on invalid backend URL', async () => {
    mocks.backend.checkHealth.mockResolvedValue(null);
    render(<BackendPanel t={t} />);

    await act(async () => {
      await Promise.resolve();
    });

    const urlInput = screen.getByLabelText(/Backend URL/i);
    fireEvent.change(urlInput, { target: { value: 'http://127.example.com' } });
    fireEvent.click(screen.getByText('Test Connection'));

    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(urlInput).toHaveAttribute('aria-invalid', 'true');
    expect(document.activeElement).toBe(urlInput);
    expect(mocks.toast).not.toHaveBeenCalled();

    fireEvent.change(urlInput, { target: { value: 'https://valid.example.com' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(urlInput).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('toggles API secret visibility and surfaces inline secret errors on auth failure', async () => {
    mocks.backend.checkHealth.mockResolvedValue(health);
    mocks.backend.verifyAuth.mockResolvedValueOnce(false);

    render(<BackendPanel t={t} />);

    await act(async () => {
      await Promise.resolve();
    });

    const secretInput = screen.getByLabelText(/API Secret/i);
    expect(secretInput).toHaveAttribute('type', 'password');
    expect(secretInput.getAttribute('placeholder')).not.toMatch(/optional/i);
    expect(screen.getByText(/data\/\.api-secret/i)).toBeInTheDocument();

    const toggle = screen.getByRole('button', { name: /Show|显示/ });
    fireEvent.click(toggle);
    expect(secretInput).toHaveAttribute('type', 'text');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');

    fireEvent.change(secretInput, { target: { value: 'wrong-secret' } });
    fireEvent.click(screen.getByText('Test Connection'));

    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(secretInput).toHaveAttribute('aria-invalid', 'true');
    expect(document.activeElement).toBe(secretInput);
  });

  it('renders Backend Server only once in the card row without a duplicate section heading', async () => {
    mocks.backend.checkHealth.mockResolvedValue(null);
    render(<BackendPanel t={t} />);

    await act(async () => {
      await Promise.resolve();
    });

    expect(
      screen.queryByRole('heading', { name: t('backendPanel.backend-server') }),
    ).not.toBeInTheDocument();
    expect(screen.getAllByText(t('backendPanel.backend-server'))).toHaveLength(1);
  });
});
