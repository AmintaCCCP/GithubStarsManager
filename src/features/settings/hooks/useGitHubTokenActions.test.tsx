import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { githubStatusStore } from '../../../hooks/githubStatusStore';
import { useGitHubTokenActions } from './useGitHubTokenActions';

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  setReportAuthStatus: vi.fn(),
  setUser: vi.fn(),
  setGitHubToken: vi.fn(),
  toast: vi.fn(),
  syncSettings: vi.fn(),
  githubToken: null as string | null,
  backend: { isAvailable: false, syncSettings: vi.fn() },
}));

vi.mock('../../../store/useAppStore', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      language: 'zh',
      user: { id: 1, login: 'octocat', name: 'Octo', avatar_url: '', email: null },
      githubToken: mocks.githubToken,
      setUser: mocks.setUser,
      setGitHubToken: mocks.setGitHubToken,
    }),
}));
vi.mock('../../../hooks/useDialog', () => ({
  useDialog: () => ({ toast: mocks.toast }),
}));
vi.mock('../../../services/githubApi', () => ({
  GITHUB_TOKEN_INVALID_ERROR: 'GitHub token expired or invalid',
  GitHubApiService: class {
    setReportAuthStatus(enabled: boolean) {
      mocks.setReportAuthStatus(enabled);
    }
    getCurrentUser() {
      return mocks.getCurrentUser();
    }
  },
}));
vi.mock('../../../services/backendAdapter', () => ({ backend: mocks.backend }));

describe('useGitHubTokenActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    githubStatusStore.resetForTest();
    mocks.githubToken = null;
    mocks.backend.isAvailable = false;
    mocks.backend.syncSettings.mockResolvedValue(undefined);
    mocks.getCurrentUser.mockResolvedValue({
      id: 1,
      login: 'octocat',
      name: 'Octo',
      avatar_url: '',
      email: null,
    });
  });

  it('hydrates tokenInput from the stored githubToken and syncs async store updates without clobbering drafts', () => {
    mocks.githubToken = 'ghp_saved_initial';
    const { result, rerender } = renderHook(() => useGitHubTokenActions());
    expect(result.current.tokenInput).toBe('ghp_saved_initial');

    // External update (e.g., backend restore or account switch) syncs when unmodified
    mocks.githubToken = 'ghp_synced_from_store';
    rerender();
    expect(result.current.tokenInput).toBe('ghp_synced_from_store');

    // User enters a custom draft: external store change must not overwrite it
    act(() => result.current.setTokenInput('ghp_user_draft'));
    mocks.githubToken = 'ghp_background_change';
    rerender();
    expect(result.current.tokenInput).toBe('ghp_user_draft');
  });

  it('syncs tokenInput when githubToken hydrates asynchronously from null', () => {
    mocks.githubToken = null;
    const { result, rerender } = renderHook(() => useGitHubTokenActions());
    expect(result.current.tokenInput).toBe('');

    mocks.githubToken = 'ghp_hydrated_later';
    rerender();
    expect(result.current.tokenInput).toBe('ghp_hydrated_later');
  });

  it('updates the token for the same GitHub user without logging out, clears token-expired banner state, and retains the saved token', async () => {
    githubStatusStore.reportTokenExpired();
    expect(githubStatusStore.getSnapshot().tokenExpired).toBe(true);

    const { result } = renderHook(() => useGitHubTokenActions());
    act(() => result.current.setTokenInput('  ghp_new  '));

    await act(async () => {
      await result.current.updateToken();
    });

    expect(mocks.setReportAuthStatus).toHaveBeenCalledWith(false);
    expect(mocks.setGitHubToken).toHaveBeenCalledWith('ghp_new');
    expect(mocks.setUser).toHaveBeenCalledWith(
      expect.objectContaining({ id: 1, login: 'octocat' }),
    );
    expect(githubStatusStore.getSnapshot().tokenExpired).toBe(false);
    expect(mocks.toast).toHaveBeenCalledWith('GitHub Token 已更新', 'success');
    expect(result.current.tokenInput).toBe('ghp_new');
  });

  it('preserves the user draft for retry when backend sync fails', async () => {
    mocks.githubToken = 'ghp_existing';
    mocks.backend.isAvailable = true;
    mocks.backend.syncSettings.mockRejectedValue(new Error('network error'));

    const { result } = renderHook(() => useGitHubTokenActions());
    expect(result.current.tokenInput).toBe('ghp_existing');

    act(() => result.current.setTokenInput('ghp_failed_update'));

    let res!: Awaited<ReturnType<typeof result.current.updateToken>>;
    await act(async () => {
      res = await result.current.updateToken();
    });

    expect(res.ok).toBe(false);
    expect(mocks.setGitHubToken).not.toHaveBeenCalled();
    expect(result.current.tokenInput).toBe('ghp_failed_update');
  });

  it('returns an inline field error when token input is empty', async () => {
    const { result } = renderHook(() => useGitHubTokenActions());

    let res!: Awaited<ReturnType<typeof result.current.updateToken>>;
    await act(async () => {
      res = await result.current.updateToken();
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.fieldErrors?.token).toBeTruthy();
    }
    expect(mocks.setGitHubToken).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('refuses a token that belongs to a different GitHub account with a field error', async () => {
    mocks.getCurrentUser.mockResolvedValue({
      id: 2,
      login: 'other',
      name: 'Other',
      avatar_url: '',
      email: null,
    });
    const { result } = renderHook(() => useGitHubTokenActions());
    act(() => result.current.setTokenInput('ghp_other'));

    let res!: Awaited<ReturnType<typeof result.current.updateToken>>;
    await act(async () => {
      res = await result.current.updateToken();
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.fieldErrors?.token).toContain('other');
    }
    expect(mocks.setGitHubToken).not.toHaveBeenCalled();
    expect(mocks.setUser).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('disables global auth status reporting when validating an invalid candidate token', async () => {
    mocks.getCurrentUser.mockRejectedValue(new Error('GitHub token expired or invalid'));
    const { result } = renderHook(() => useGitHubTokenActions());
    act(() => result.current.setTokenInput('ghp_bad'));

    let res!: Awaited<ReturnType<typeof result.current.updateToken>>;
    await act(async () => {
      res = await result.current.updateToken();
    });

    expect(res.ok).toBe(false);
    expect(mocks.setReportAuthStatus).toHaveBeenCalledWith(false);
    expect(githubStatusStore.getSnapshot().tokenExpired).toBe(false);
    expect(mocks.setGitHubToken).not.toHaveBeenCalled();
  });
});
