import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repository } from '../../../types';
import { useBulkRepositoryActions } from './useBulkRepositoryActions';

const confirmMock = vi.fn().mockResolvedValue(true);
const toastMock = vi.fn();
const unstarRepositoryMock = vi.fn().mockResolvedValue(undefined);
const removeRepositoriesMock = vi.fn();
const setRepositoriesMock = vi.fn();

vi.mock('../../../hooks/useDialog', () => ({
  useDialog: () => ({
    toast: toastMock,
    confirm: confirmMock,
    prompt: vi.fn(),
  }),
}));

vi.mock('../../../services/githubApiFactory', () => ({
  createGitHubApiService: () => ({
    unstarRepository: unstarRepositoryMock,
  }),
}));

vi.mock('../../../services/backendSync', () => ({
  syncCustomCategoriesToBackend: vi.fn().mockResolvedValue(undefined),
  syncRepositoriesToBackend: vi.fn().mockResolvedValue(undefined),
  syncSubscriptionsToBackend: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../store/useAppStore', () => ({
  useAppStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      githubToken: 'token-123',
      repositories: [],
      customCategories: [],
      subscriptions: [],
      setRepositories: setRepositoriesMock,
      deleteRepositories: removeRepositoriesMock,
      removeRepositories: removeRepositoriesMock,
      updateRepository: vi.fn(),
      addSubscription: vi.fn(),
      removeSubscription: vi.fn(),
      isWebDAVConnected: false,
      webdavConfig: null,
      isBackendConnected: false,
      backendConfig: null,
    }),
}));

const makeRepo = (overrides: Partial<Repository> = {}): Repository => ({
  id: 1,
  name: 'active-repo',
  full_name: 'octo/active-repo',
  description: 'Demo',
  html_url: 'https://github.com/octo/active-repo',
  stargazers_count: 10,
  forks: 1,
  forks_count: 1,
  open_issues_count: 0,
  language: 'TypeScript',
  topics: [],
  created_at: '2024-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  pushed_at: '2026-01-01T00:00:00Z',
  default_branch: 'main',
  archived: false,
  disabled: false,
  license: 'MIT',
  owner: { login: 'octo', avatar_url: 'https://example.com/a.png' },
  ...overrides,
});

describe('useBulkRepositoryActions.unstar skipConfirm option', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('skips modal confirm when skipConfirm is true', async () => {
    const { result } = renderHook(() => useBulkRepositoryActions({ allCategories: [] }));
    const repo = makeRepo();

    await act(async () => {
      await result.current.unstar([repo], { skipConfirm: true });
    });

    expect(confirmMock).not.toHaveBeenCalled();
    expect(unstarRepositoryMock).toHaveBeenCalledWith(
      'octo',
      'active-repo',
      expect.any(AbortSignal),
    );
    expect(removeRepositoriesMock).toHaveBeenCalledWith([1]);
  });

  it('shows modal confirm when skipConfirm is omitted', async () => {
    const { result } = renderHook(() => useBulkRepositoryActions({ allCategories: [] }));
    const repo = makeRepo();

    await act(async () => {
      await result.current.unstar([repo]);
    });

    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(unstarRepositoryMock).toHaveBeenCalledWith(
      'octo',
      'active-repo',
      expect.any(AbortSignal),
    );
  });
});
