import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useStarHygieneCleanup } from './useStarHygieneCleanup';
import { useAppStore } from '../../../store/useAppStore';
import type { Repository } from '../../../types';

const mockToast = vi.hoisted(() => vi.fn());
const mockUnstarRepository = vi.hoisted(() => vi.fn());
const mockForceSyncToBackend = vi.hoisted(() => vi.fn());

vi.mock('../../../hooks/useDialog', () => ({
  useOptionalDialog: () => ({
    toast: mockToast,
    toastUndo: vi.fn(),
    confirm: vi.fn(),
  }),
}));

vi.mock('../../../services/githubApiFactory', () => ({
  createGitHubApiService: () => ({
    unstarRepository: mockUnstarRepository,
  }),
}));

vi.mock('../../../services/autoSync', () => ({
  forceSyncToBackend: mockForceSyncToBackend,
}));

vi.mock('../../../store/useAppStore', () => ({
  useAppStore: vi.fn(),
}));

function makeRepo(id: number, fullName: string): Repository {
  return {
    id,
    name: fullName.split('/')[1] || 'repo',
    full_name: fullName,
    description: 'desc',
    html_url: `https://github.com/${fullName}`,
    stargazers_count: 10,
    forks_count: 0,
    forks: 0,
    language: 'TypeScript',
    created_at: '2024-01-01T00:00:00Z',
    updated_at: '2024-01-01T00:00:00Z',
    pushed_at: '2022-01-01T00:00:00Z',
    owner: { login: fullName.split('/')[0] || 'owner', avatar_url: '' },
    topics: [],
  };
}

describe('useStarHygieneCleanup', () => {
  const updateRepository = vi.fn();
  const deleteRepositories = vi.fn();

  function mockStoreState(overrides: { githubToken?: string | null; repositories?: Repository[] }) {
    const state = {
      language: 'zh',
      repositories: overrides.repositories ?? [makeRepo(1, 'org/a'), makeRepo(2, 'org/b')],
      githubToken: overrides.githubToken === undefined ? 'tok_test' : overrides.githubToken,
      user: { id: 1, login: 'tester' },
      updateRepository,
      deleteRepositories,
    };
    vi.mocked(useAppStore).mockImplementation((selector: unknown) =>
      typeof selector === 'function' ? (selector as (s: typeof state) => unknown)(state) : state,
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockForceSyncToBackend.mockResolvedValue(undefined);
    mockUnstarRepository.mockResolvedValue(undefined);
  });

  it('shows an error toast when githubToken is missing instead of failing silently', async () => {
    mockStoreState({ githubToken: null });
    const { result } = renderHook(() => useStarHygieneCleanup());

    await act(async () => {
      await result.current.startCleanup([1], true);
    });

    expect(mockToast).toHaveBeenCalledWith(expect.any(String), 'error');
    expect(mockUnstarRepository).not.toHaveBeenCalled();
  });

  it('shows a warning toast when no valid target repositories exist', async () => {
    mockStoreState({ repositories: [makeRepo(1, 'org/a')] });
    const { result } = renderHook(() => useStarHygieneCleanup());

    await act(async () => {
      await result.current.startCleanup([999], true);
    });

    expect(mockToast).toHaveBeenCalledWith(expect.any(String), 'warning');
    expect(mockUnstarRepository).not.toHaveBeenCalled();
  });

  it('shows warning toast on partial failure and error toast on total failure', async () => {
    mockStoreState({});
    mockUnstarRepository
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('API rate limit exceeded'));

    const { result } = renderHook(() => useStarHygieneCleanup());
    await act(async () => {
      await result.current.startCleanup([1, 2], true);
    });

    expect(result.current.runState.items[0].status).toBe('success');
    expect(result.current.runState.items[1].status).toBe('failed');
    expect(result.current.runState.items[1].errorReason).toContain('限流');
    expect(mockToast).toHaveBeenCalledWith(expect.any(String), 'warning');

    mockToast.mockClear();
    mockUnstarRepository.mockRejectedValue(new Error('Network error'));
    await act(async () => {
      await result.current.startCleanup([1], true);
    });
    expect(mockToast).toHaveBeenCalledWith(expect.any(String), 'error');
  });

  it('shows success toast on tombstone permanent deletion and warning toast on sync failure', async () => {
    mockStoreState({});
    const { result } = renderHook(() => useStarHygieneCleanup());

    await act(async () => {
      await result.current.removeTombstonesPermanently([1]);
    });
    expect(deleteRepositories).toHaveBeenCalledWith([1]);
    expect(mockToast).toHaveBeenCalledWith(expect.any(String), 'success');

    mockToast.mockClear();
    mockForceSyncToBackend.mockRejectedValueOnce(new Error('sync failed'));
    await act(async () => {
      await result.current.removeTombstonesPermanently([2]);
    });
    expect(mockToast).toHaveBeenCalledWith(expect.any(String), 'warning');
  });

  it('shows info toast when exporting empty tombstones list', () => {
    mockStoreState({});
    const { result } = renderHook(() => useStarHygieneCleanup());

    act(() => {
      result.current.exportTombstonesMarkdown([]);
    });

    expect(mockToast).toHaveBeenCalledWith(expect.any(String), 'info');
  });
});
