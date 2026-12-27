import { makeT } from '../../i18n/useT';
import { readSessionBackendSecret } from '../../store/persistence/authStorage';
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
      probeConnection: vi.fn(),
      saveConfiguredUrl: vi.fn(),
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
    window.sessionStorage.clear();
    window.localStorage.clear();
    mocks.storeState.backendApiSecret = null;
    mocks.backend.configuredUrl = null;
    mocks.backend.backendUrl = null;
    mocks.backend.isAvailable = true;
    mocks.backend.init.mockReset();
    mocks.backend.init.mockImplementation(async (url?: string) => {
      if (url) {
        mocks.backend.backendUrl = url.endsWith('/api') ? url : `${url}/api`;
      }
    });
    mocks.backend.verifyAuth.mockResolvedValue(true);
    mocks.backend.probeConnection.mockResolvedValue({
      ok: true,
      url: 'http://localhost:3000/api',
      health: { status: 'ok', ...health },
    });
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

  it('keeps Test Connection strictly read-only without persisting settings or syncing tokens', async () => {
    mocks.backend.checkHealth.mockResolvedValue(null);

    render(<BackendPanel t={t} />);

    await act(async () => {
      await Promise.resolve();
    });

    const urlInput = screen.getByLabelText(/Backend URL/i);
    const secretInput = screen.getByLabelText(/API Secret/i);
    fireEvent.change(urlInput, { target: { value: 'https://draft.example.com:4000' } });
    fireEvent.change(secretInput, { target: { value: 'draft-secret' } });

    fireEvent.click(screen.getByRole('button', { name: 'Test Connection' }));

    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.backend.probeConnection).toHaveBeenCalledWith(
      'https://draft.example.com:4000',
      'draft-secret',
      { allowAutoDetect: false },
    );
    expect(mocks.backend.saveConfiguredUrl).not.toHaveBeenCalled();
    expect(mocks.storeState.setBackendApiSecret).not.toHaveBeenCalled();
    expect(mocks.syncLocalGitHubTokenToBackend).not.toHaveBeenCalled();
    expect(screen.getByText('Connected')).toBeTruthy();
    expect(screen.getByText(/0\.1\.0/)).toBeTruthy();
  });

  it('saves settings even when offline without rolling back and shows an offline saved notice', async () => {
    mocks.backend.checkHealth.mockResolvedValue(null);
    mocks.backend.isAvailable = false;
    mocks.backend.probeConnection.mockResolvedValueOnce({
      ok: false,
      code: 'BACKEND_UNAVAILABLE',
    });

    render(<BackendPanel t={t} />);

    await act(async () => {
      await Promise.resolve();
    });

    const urlInput = screen.getByLabelText(/Backend URL/i);
    const secretInput = screen.getByLabelText(/API Secret/i);
    fireEvent.change(urlInput, { target: { value: 'https://offline-nas.example.com:3000' } });
    fireEvent.change(secretInput, { target: { value: 'my-secret' } });

    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.backend.saveConfiguredUrl).toHaveBeenCalledWith(
      'https://offline-nas.example.com:3000',
    );
    expect(mocks.storeState.setBackendApiSecret).not.toHaveBeenCalled();
    expect(readSessionBackendSecret()).toBe('my-secret');
    expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'info');
    expect(screen.getByText(t('backendPanel.saved-offline-notice'))).toBeTruthy();
  });

  it('shows unified auth_failed red status badge without green Connected contradiction on secret mismatch', async () => {
    mocks.backend.checkHealth.mockResolvedValue(health);
    mocks.backend.isAvailable = true;
    mocks.backend.probeConnection.mockResolvedValueOnce({
      ok: false,
      code: 'UNAUTHORIZED',
    });

    render(<BackendPanel t={t} />);

    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText('Connected')).toBeTruthy();

    const urlInput = screen.getByLabelText(/Backend URL/i);
    const secretInput = screen.getByLabelText(/API Secret/i);
    fireEvent.change(urlInput, { target: { value: 'https://nas.example.com:3000' } });
    fireEvent.change(secretInput, { target: { value: 'wrong-secret' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.queryByText('Connected')).toBeNull();
    expect(screen.getByText('Auth Failed')).toBeTruthy();
    expect(mocks.backend.saveConfiguredUrl).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'error');
  });

  it('syncs the local GitHub token after saving settings when the backend is reachable', async () => {
    mocks.backend.checkHealth.mockResolvedValueOnce(null).mockResolvedValue(health);

    render(<BackendPanel t={t} />);

    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.syncLocalGitHubTokenToBackend).not.toHaveBeenCalled();

    const urlInput = screen.getByLabelText(/Backend URL/i);
    fireEvent.change(urlInput, { target: { value: 'https://nas.example.com:3000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.backend.saveConfiguredUrl).toHaveBeenCalledWith('https://nas.example.com:3000');
    expect(mocks.backend.init).toHaveBeenCalledWith('https://nas.example.com:3000');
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

  it('renders the unreachable backend warning as a static notice without role=status', async () => {
    mocks.backend.isAvailable = false;
    mocks.backend.checkHealth.mockResolvedValue(null);

    render(<BackendPanel t={t} />);

    await act(async () => {
      await Promise.resolve();
    });

    const warning = screen.getByText(/The backend is unreachable right now/);
    expect(warning).not.toHaveAttribute('role');
    expect(warning).not.toHaveAttribute('aria-live');
  });

  it('displays an inline field error and focuses the URL input on invalid backend URL', async () => {
    mocks.backend.checkHealth.mockResolvedValue(null);
    render(<BackendPanel t={t} />);

    await act(async () => {
      await Promise.resolve();
    });

    const urlInput = screen.getByLabelText(/Backend URL/i);
    fireEvent.change(urlInput, { target: { value: 'http://127.example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Test Connection' }));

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
    mocks.backend.probeConnection.mockResolvedValueOnce({
      ok: false,
      code: 'UNAUTHORIZED',
    });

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
    fireEvent.click(screen.getByRole('button', { name: 'Test Connection' }));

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
