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
  backend: { isAvailable: false, syncSettings: vi.fn() },
}));

vi.mock('../../../store/useAppStore', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      language: 'zh',
      user: { id: 1, login: 'octocat', name: 'Octo', avatar_url: '', email: null },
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
    mocks.backend.isAvailable = false;
    mocks.getCurrentUser.mockResolvedValue({
      id: 1,
      login: 'octocat',
      name: 'Octo',
      avatar_url: '',
      email: null,
    });
  });

  it('updates the token for the same GitHub user without logging out and clears token-expired banner state', async () => {
    githubStatusStore.reportTokenExpired();
    expect(githubStatusStore.getSnapshot().tokenExpired).toBe(true);

    const { result } = renderHook(() => useGitHubTokenActions());
    act(() => result.current.setTokenInput('ghp_new'));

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
    expect(result.current.tokenInput).toBe('');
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
