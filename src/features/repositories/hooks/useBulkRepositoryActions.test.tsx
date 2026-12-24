import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repository } from '../../../types';
import { GitHubArchivedRepositoryError } from '../../../services/githubApi';
import { useBulkRepositoryActions } from './useBulkRepositoryActions';
import { useAppStore } from '../../../store/useAppStore';

const mocks = vi.hoisted(() => ({
  useAppStore: vi.fn(),
  toast: vi.fn(),
  confirm: vi.fn(),
  unstarRepository: vi.fn(),
  forceSyncToBackend: vi.fn(),
  useForegroundTaskGuard: vi.fn(),
}));

vi.mock('../../../store/useAppStore', () => ({
  useAppStore: mocks.useAppStore,
}));

vi.mock('../../../hooks/useDialog', () => ({
  useDialog: () => ({ toast: mocks.toast, confirm: mocks.confirm }),
}));

vi.mock('../../../hooks/useForegroundTaskGuard', () => ({
  useForegroundTaskGuard: mocks.useForegroundTaskGuard,
}));

vi.mock('../../../services/githubApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/githubApi')>();
  return {
    ...actual,
    GitHubApiService: vi.fn(function GitHubApiService() {
      return { unstarRepository: mocks.unstarRepository };
    }),
  };
});

vi.mock('../../../services/autoSync', () => ({
  forceSyncToBackend: mocks.forceSyncToBackend,
}));

const repository = (id: number, overrides: Partial<Repository> = {}): Repository => ({
  id,
  name: `repository-${id}`,
  full_name: `owner/repository-${id}`,
  description: 'Repository description',
  html_url: `https://github.com/owner/repository-${id}`,
  stargazers_count: 10,
  forks_count: 1,
  forks: 1,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  pushed_at: '2026-01-03T00:00:00.000Z',
  owner: { login: 'owner', avatar_url: 'https://example.com/avatar.png' },
  topics: [],
  ...overrides,
});

const categories = [
  { id: 'all', name: '全部分类', icon: 'folder', keywords: [] },
  { id: 'tools', name: '工具', icon: 'wrench', keywords: ['tool'], isCustom: true },
];

const createStoreState = () => ({
  githubToken: 'github-token',
  language: 'zh' as const,
  updateRepositoriesMetadata: vi.fn(),
  deleteRepositories: vi.fn(),
  batchSubscribeReleases: vi.fn(),
  batchUnsubscribeReleases: vi.fn(),
  releaseSubscriptions: new Set<number>(),
});

let storeState = createStoreState();
const mockUseAppStore = vi.mocked(useAppStore);
const renderActions = () =>
  renderHook(() => useBulkRepositoryActions({ allCategories: categories }));

describe('useBulkRepositoryActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeState = createStoreState();
    mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
      selector ? selector(storeState) : storeState) as typeof useAppStore);
    mocks.confirm.mockResolvedValue(true);
    mocks.forceSyncToBackend.mockResolvedValue(undefined);
    mocks.unstarRepository.mockResolvedValue(undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('has zero side effects when batch unstar confirmation is cancelled', async () => {
    mocks.confirm.mockResolvedValue(false);
    const { result } = renderActions();

    await act(async () => {
      await result.current.unstar([repository(1)]);
    });

    expect(mocks.unstarRepository).not.toHaveBeenCalled();
    expect(storeState.deleteRepositories).not.toHaveBeenCalled();
    expect(mocks.forceSyncToBackend).not.toHaveBeenCalled();
  });

  it('deletes only remote-successful repositories, reports partial batch unstar failure, and syncs once', async () => {
    const first = repository(1);
    const second = repository(2);
    mocks.unstarRepository
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('network unavailable'));
    const { result } = renderActions();

    await act(async () => {
      await result.current.unstar([first, second]);
    });

    expect(storeState.deleteRepositories).toHaveBeenCalledTimes(1);
    expect(storeState.deleteRepositories).toHaveBeenCalledWith([first.id]);
    expect(mocks.forceSyncToBackend).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('失败 (1 个)'), 'error');
  });

  it('aborts batch unstar early without confirm or API calls when all selected repositories are archived', async () => {
    const archivedA = repository(1, { archived: true });
    const archivedB = repository(2, { archived: true });
    const { result } = renderActions();

    let completed = true;
    await act(async () => {
      completed = await result.current.unstar([archivedA, archivedB]);
    });

    expect(completed).toBe(false);
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.unstarRepository).not.toHaveBeenCalled();
    expect(storeState.deleteRepositories).not.toHaveBeenCalled();
    expect(mocks.forceSyncToBackend).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(
      '所选仓库均已归档，GitHub 限制了对其的 Star/Unstar 操作。',
      'warning',
    );
  });

  it('skips archived repositories in mixed selections, confirms only unstarTargets, and reports skipped repos', async () => {
    const active = repository(1, { archived: false });
    const unknownState = repository(2, { archived: undefined });
    const archived = repository(3, { archived: true });
    const { result } = renderActions();

    let completed = false;
    await act(async () => {
      completed = await result.current.unstar([active, unknownState, archived]);
    });

    expect(completed).toBe(true);
    expect(mocks.confirm).toHaveBeenCalledWith(
      '取消Star确认',
      '确定要取消 2 个仓库的 Star 吗？此操作不可撤销！',
      expect.any(Object),
    );
    expect(mocks.unstarRepository).toHaveBeenCalledTimes(2);
    expect(mocks.unstarRepository).toHaveBeenCalledWith(
      'owner',
      'repository-1',
      expect.any(AbortSignal),
    );
    expect(mocks.unstarRepository).toHaveBeenCalledWith(
      'owner',
      'repository-2',
      expect.any(AbortSignal),
    );
    expect(storeState.deleteRepositories).toHaveBeenCalledTimes(1);
    expect(storeState.deleteRepositories).toHaveBeenCalledWith([active.id, unknownState.id]);
    expect(mocks.forceSyncToBackend).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.stringContaining(
        '已跳过 1 个已归档仓库（GitHub 限制了对其的 Star/Unstar 操作）：\nowner/repository-3',
      ),
      'warning',
    );
  });

  it('uses singular and plural English skipped-archived copy for 1 vs 2 archived repositories', async () => {
    storeState.language = 'en' as unknown as typeof storeState.language;
    const active = repository(1, { archived: false });
    const archivedOne = repository(2, { archived: true });
    const archivedTwo = repository(3, { archived: true });
    const { result } = renderActions();

    await act(async () => {
      await result.current.unstar([active, archivedOne]);
    });
    expect(mocks.toast).toHaveBeenLastCalledWith(
      expect.stringContaining(
        'Skipped 1 archived repository (GitHub restricts Star/Unstar operations):\nowner/repository-2',
      ),
      'warning',
    );

    await act(async () => {
      await result.current.unstar([active, archivedOne, archivedTwo]);
    });
    expect(mocks.toast).toHaveBeenLastCalledWith(
      expect.stringContaining(
        'Skipped 2 archived repositories (GitHub restricts Star/Unstar operations):\nowner/repository-2\nowner/repository-3',
      ),
      'warning',
    );
  });

  it('shows a success toast when all selected repositories are unstarred without archived skips or failures', async () => {
    const active = repository(1, { archived: false });
    const { result } = renderActions();

    let completed = false;
    await act(async () => {
      completed = await result.current.unstar([active]);
    });

    expect(completed).toBe(true);
    expect(mocks.toast).toHaveBeenCalledWith('成功取消 1 个仓库的 Star', 'success');
  });

  it('records archived failure reason when remote unstar throws GitHubArchivedRepositoryError', async () => {
    const active = repository(1, { archived: false });
    const staleArchived = repository(2, { archived: undefined });
    mocks.unstarRepository
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new GitHubArchivedRepositoryError());
    const { result } = renderActions();

    await act(async () => {
      await result.current.unstar([active, staleArchived]);
    });

    expect(storeState.deleteRepositories).toHaveBeenCalledTimes(1);
    expect(storeState.deleteRepositories).toHaveBeenCalledWith([active.id]);
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.stringContaining('owner/repository-2（已归档，GitHub 限制 Star/Unstar）'),
      'error',
    );
  });

  it('restores original fields through the pure patch and syncs exactly once', async () => {
    const target = repository(1, {
      custom_description: 'Custom description',
      custom_tags: ['custom'],
      custom_category: '工具',
      category_locked: true,
      ai_summary: 'AI summary',
      ai_tags: ['ai'],
      analyzed_at: '2026-02-01T00:00:00.000Z',
    });
    const { result } = renderActions();

    await act(async () => {
      await result.current.restore([target], {
        description: { enabled: true, target: 'original' },
        tags: { enabled: true, target: 'original' },
        category: { enabled: true, target: 'original' },
      });
    });

    expect(storeState.updateRepositoriesMetadata).toHaveBeenCalledTimes(1);
    expect(storeState.updateRepositoriesMetadata).toHaveBeenCalledWith([
      {
        id: target.id,
        patch: expect.objectContaining({
          id: target.id,
          custom_description: undefined,
          custom_tags: undefined,
          custom_category: undefined,
          category_locked: false,
          ai_summary: undefined,
        }),
      },
    ]);
    expect(mocks.forceSyncToBackend).toHaveBeenCalledTimes(1);
  });

  it('uses category and lock patches while synchronizing each completed batch once', async () => {
    const categorized = repository(1, { ai_tags: ['tool'], custom_category: '手动' });
    const notCategorized = repository(2);
    const { result } = renderActions();

    await act(async () => {
      await result.current.categorize([categorized], '工具');
    });
    expect(storeState.updateRepositoriesMetadata).toHaveBeenCalledTimes(1);
    expect(storeState.updateRepositoriesMetadata).toHaveBeenCalledWith([
      {
        id: categorized.id,
        patch: expect.objectContaining({ id: categorized.id, custom_category: undefined }),
      },
    ]);
    expect(mocks.forceSyncToBackend).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();
    mocks.forceSyncToBackend.mockResolvedValue(undefined);
    await act(async () => {
      await result.current.lockCategory([categorized, notCategorized]);
    });
    expect(storeState.updateRepositoriesMetadata).toHaveBeenCalledTimes(1);
    expect(storeState.updateRepositoriesMetadata).toHaveBeenCalledWith([
      {
        id: categorized.id,
        patch: expect.objectContaining({ id: categorized.id, category_locked: true }),
      },
    ]);
    expect(mocks.forceSyncToBackend).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();
    mocks.forceSyncToBackend.mockResolvedValue(undefined);
    await act(async () => {
      await result.current.unlockCategory([categorized, notCategorized]);
    });
    expect(storeState.updateRepositoriesMetadata).toHaveBeenCalledTimes(1);
    expect(storeState.updateRepositoriesMetadata).toHaveBeenCalledWith([
      {
        id: categorized.id,
        patch: expect.objectContaining({ id: categorized.id, category_locked: false }),
      },
      {
        id: notCategorized.id,
        patch: expect.objectContaining({ id: notCategorized.id, category_locked: false }),
      },
    ]);
    expect(mocks.forceSyncToBackend).toHaveBeenCalledTimes(1);
  });

  it('keeps release subscription markers and subscriptions consistent on subscribe and unsubscribe', async () => {
    const alreadySubscribed = repository(1, {
      subscribed_to_releases: true,
      has_fetched_releases: true,
      last_release_fetch_time: '2026-08-20T00:00:00.000Z',
    });
    const toSubscribe = repository(2);
    storeState.releaseSubscriptions = new Set([alreadySubscribed.id]);
    const { result } = renderActions();

    await act(async () => {
      await result.current.subscribe([alreadySubscribed, toSubscribe]);
    });
    expect(storeState.updateRepositoriesMetadata).toHaveBeenCalledTimes(1);
    expect(storeState.updateRepositoriesMetadata).toHaveBeenCalledWith([
      {
        id: alreadySubscribed.id,
        patch: expect.objectContaining({ id: alreadySubscribed.id, subscribed_to_releases: true }),
      },
      {
        id: toSubscribe.id,
        patch: expect.objectContaining({ id: toSubscribe.id, subscribed_to_releases: true }),
      },
    ]);
    expect(storeState.batchSubscribeReleases).toHaveBeenCalledTimes(1);
    expect(storeState.batchSubscribeReleases).toHaveBeenCalledWith([toSubscribe.id]);
    expect(mocks.forceSyncToBackend).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();
    mocks.forceSyncToBackend.mockResolvedValue(undefined);
    await act(async () => {
      await result.current.unsubscribe([alreadySubscribed, toSubscribe]);
    });
    expect(storeState.batchUnsubscribeReleases).toHaveBeenCalledTimes(1);
    expect(storeState.batchUnsubscribeReleases).toHaveBeenCalledWith([alreadySubscribed.id]);
    expect(storeState.updateRepositoriesMetadata).toHaveBeenCalledTimes(1);
    expect(storeState.updateRepositoriesMetadata).toHaveBeenCalledWith([
      {
        id: alreadySubscribed.id,
        patch: expect.objectContaining({
          id: alreadySubscribed.id,
          subscribed_to_releases: false,
          has_fetched_releases: false,
          last_release_fetch_time: undefined,
        }),
      },
    ]);
    expect(mocks.forceSyncToBackend).toHaveBeenCalledTimes(1);
  });

  it('tracks per-item unstar progress, stops remaining requests, flushes succeeded deletions once, and releases foreground guard', async () => {
    storeState.language = 'en' as unknown as 'zh';
    const repos = [repository(1), repository(2), repository(3), repository(4), repository(5)];
    const resolvers: Array<() => void> = [];
    const signals: Array<AbortSignal | undefined> = [];
    mocks.unstarRepository.mockImplementation(
      (_owner: string, _name: string, signal?: AbortSignal) =>
        new Promise<void>((resolve, reject) => {
          signals.push(signal);
          if (resolvers.length === 0) {
            resolvers.push(resolve);
            return;
          }
          signal?.addEventListener(
            'abort',
            () => {
              reject(new DOMException('Aborted', 'AbortError'));
            },
            { once: true },
          );
        }),
    );

    const { result } = renderActions();

    let unstarPromise!: Promise<boolean>;
    await act(async () => {
      unstarPromise = result.current.unstar(repos);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.isUnstarring).toBe(true);
    expect(result.current.unstarProgress).toEqual({ current: 0, total: 5 });
    expect(mocks.useForegroundTaskGuard).toHaveBeenLastCalledWith(true);
    // Bounded concurrency = 3: first 3 start in parallel, remaining 2 are queued
    expect(mocks.unstarRepository).toHaveBeenCalledTimes(3);
    expect(mocks.unstarRepository).toHaveBeenCalledWith(
      'owner',
      'repository-1',
      expect.any(AbortSignal),
    );

    act(() => {
      result.current.requestStopUnstar();
    });
    expect(signals.every((signal) => signal?.aborted)).toBe(true);

    let completed!: boolean;
    await act(async () => {
      resolvers[0]();
      completed = await unstarPromise;
    });

    expect(completed).toBe(true);
    expect(result.current.isUnstarring).toBe(false);
    expect(result.current.unstarProgress).toEqual({ current: 0, total: 0 });
    expect(mocks.useForegroundTaskGuard).toHaveBeenLastCalledWith(false);
    // Remaining 2 repos were never dispatched
    expect(mocks.unstarRepository).toHaveBeenCalledTimes(3);
    expect(storeState.deleteRepositories).toHaveBeenCalledTimes(1);
    expect(storeState.deleteRepositories).toHaveBeenCalledWith([1]);
    expect(mocks.forceSyncToBackend).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith(
      'Bulk unstar stopped: 1 unstarred, 0 failed, 4 remaining',
      'warning',
    );
  });

  it('reports failed and remaining counts when bulk unstar is stopped after a failure', async () => {
    storeState.language = 'en' as unknown as 'zh';
    const repos = [repository(1), repository(2), repository(3), repository(4)];
    let rejectFirst!: (err: Error) => void;
    let callCount = 0;
    mocks.unstarRepository.mockImplementation(
      (_owner: string, _name: string, signal?: AbortSignal) =>
        new Promise<void>((_resolve, reject) => {
          callCount += 1;
          if (callCount === 1) {
            rejectFirst = reject;
            return;
          }
          signal?.addEventListener(
            'abort',
            () => {
              reject(new DOMException('Aborted', 'AbortError'));
            },
            { once: true },
          );
        }),
    );

    const { result } = renderActions();

    let unstarPromise!: Promise<boolean>;
    await act(async () => {
      unstarPromise = result.current.unstar(repos);
      await Promise.resolve();
      await Promise.resolve();
    });

    act(() => {
      result.current.requestStopUnstar();
    });

    await act(async () => {
      rejectFirst(new Error('network error'));
      await unstarPromise;
    });

    expect(mocks.unstarRepository).toHaveBeenCalledTimes(3);
    expect(storeState.deleteRepositories).not.toHaveBeenCalled();
    expect(mocks.forceSyncToBackend).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.stringContaining('Bulk unstar stopped: 0 unstarred, 1 failed, 3 remaining'),
      'error',
    );
  });

  it('isolates per-item errors under bounded concurrency and achieves >= 2.5x speedup over serial', async () => {
    const LATENCY_MS = 20;
    const ITEM_COUNT = 30;
    const repos = Array.from({ length: ITEM_COUNT }, (_, i) => repository(i + 1));

    let inFlight = 0;
    let peakInFlight = 0;
    mocks.unstarRepository.mockImplementation(async (_owner: string, name: string) => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      try {
        await new Promise((resolve) => setTimeout(resolve, LATENCY_MS));
        if (name === 'repository-5') throw new GitHubArchivedRepositoryError();
        if (name === 'repository-12') throw new Error('temporary 500');
      } finally {
        inFlight -= 1;
      }
    });

    const { result } = renderActions();
    const start = performance.now();
    await act(async () => {
      await result.current.unstar(repos);
    });
    const elapsedMs = performance.now() - start;
    const serialBaselineMs = ITEM_COUNT * LATENCY_MS;

    expect(peakInFlight).toBeGreaterThan(1);
    expect(peakInFlight).toBeLessThanOrEqual(3);
    expect(elapsedMs).toBeLessThan(serialBaselineMs / 2.5);
    expect(storeState.deleteRepositories).toHaveBeenCalledTimes(1);
    expect(storeState.deleteRepositories.mock.calls[0][0]).toHaveLength(ITEM_COUNT - 2);
    expect(mocks.forceSyncToBackend).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.stringContaining('owner/repository-5（已归档，GitHub 限制 Star/Unstar）'),
      'error',
    );
  });

  it('stops bulk unstar when an external AbortError fires (e.g. rate-limit wait cancelled) without dispatching queued repos', async () => {
    storeState.language = 'en' as unknown as 'zh';
    const repos = Array.from({ length: 6 }, (_, i) => repository(i + 1));
    const signals: Array<AbortSignal | undefined> = [];

    mocks.unstarRepository.mockImplementation(
      async (_owner: string, name: string, signal?: AbortSignal) => {
        signals.push(signal);
        if (name === 'repository-1') return;
        if (name === 'repository-2') {
          const abortErr = new Error('Aborted');
          abortErr.name = 'AbortError';
          throw abortErr;
        }
        await new Promise<void>((_resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () => {
              const abortErr = new Error('Aborted');
              abortErr.name = 'AbortError';
              reject(abortErr);
            },
            { once: true },
          );
        });
      },
    );

    const { result } = renderActions();
    let completed = false;
    await act(async () => {
      completed = await result.current.unstar(repos);
    });

    expect(completed).toBe(true);
    expect(mocks.unstarRepository).toHaveBeenCalledTimes(3);
    expect(signals.every((signal) => signal?.aborted)).toBe(true);
    expect(storeState.deleteRepositories).toHaveBeenCalledTimes(1);
    expect(storeState.deleteRepositories).toHaveBeenCalledWith([1]);
    expect(mocks.forceSyncToBackend).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith(
      'Bulk unstar stopped: 1 unstarred, 0 failed, 5 remaining',
      'warning',
    );
  });
});
