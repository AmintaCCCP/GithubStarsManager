import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useForkMonitor } from './useForkMonitor';
import { useAppStore } from '../../../store/useAppStore';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import {
  saveForkMonitorConfig,
  loadForkMonitorSnapshot,
} from '../../../services/forkMonitorStorage';
import { createEmptyRiskSignals } from '../application/forkSyncClassification';
import type { ForkRepo, ForkSyncCheckResult } from '../../../types';

vi.mock('../../../store/useAppStore', () => ({
  useAppStore: vi.fn(),
}));

vi.mock('../../../services/githubApiFactory', () => ({
  createGitHubApiService: vi.fn(),
}));

const toastMock = vi.fn();
vi.mock('../../../hooks/useDialog', () => ({
  useDialog: () => ({
    toast: toastMock,
  }),
}));

const mockUseAppStore = vi.mocked(useAppStore);
const mockCreateGitHubApiService = vi.mocked(createGitHubApiService);

const makeFork = (id: number, owner: string, name: string): ForkRepo => ({
  id,
  name,
  fork: true,
  full_name: `${owner}/${name}`,
  description: '',
  html_url: `https://github.com/${owner}/${name}`,
  stargazers_count: 1,
  forks_count: 1,
  forks: 1,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  pushed_at: '2026-01-03T00:00:00.000Z',
  default_branch: 'main',
  owner: { login: owner, avatar_url: '' },
  source: {
    id: id + 1000,
    full_name: `upstream/${name}`,
    name,
    description: null,
    html_url: `https://github.com/upstream/${name}`,
    stargazers_count: 10,
    forks_count: 2,
    updated_at: '2026-01-04T00:00:00.000Z',
    owner: { login: 'upstream', avatar_url: '' },
  },
  parent: {
    id: id + 1000,
    full_name: `upstream/${name}`,
    name,
    html_url: `https://github.com/upstream/${name}`,
    archived: false,
  },
});

const makeResult = (
  status: ForkSyncCheckResult['status'],
  overrides: Partial<ForkSyncCheckResult> = {},
): ForkSyncCheckResult => ({
  status,
  behindBy: status === 'behind' || status === 'diverged' ? 2 : 0,
  aheadBy: status === 'diverged' ? 1 : 0,
  riskSignals: createEmptyRiskSignals(),
  ...overrides,
});

let storeState: {
  githubToken: string;
  user: { id: number; login: string } | null;
  forks: ForkRepo[];
  language: 'en';
};

describe('useForkMonitor', () => {
  beforeEach(() => {
    localStorage.clear();
    toastMock.mockReset();
    mockCreateGitHubApiService.mockReset();
    storeState = {
      githubToken: 'token',
      user: { id: 1, login: 'alice' },
      forks: [],
      language: 'en',
    };
    mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
      selector ? selector(storeState) : storeState) as typeof useAppStore);
    Object.assign(mockUseAppStore, {
      getState: () => storeState,
      setState: (partial: Partial<typeof storeState>) => {
        storeState = { ...storeState, ...partial };
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends one notification per repo when aggregation is off and keeps the summary scoped to the monitored account', async () => {
    saveForkMonitorConfig('alice', {
      enabled: true,
      intervalMinutes: 60,
      desktopNotificationEnabled: false,
      aggregateSummary: false,
      quietHours: { enabled: false, start: '23:00', end: '08:00' },
    });

    const forkA = makeFork(1, 'alice', 'fork-a');
    const forkB = makeFork(2, 'alice', 'fork-b');
    let resolveChecks: (() => void) | null = null;
    const pendingChecks = new Promise<void>((resolve) => {
      resolveChecks = resolve;
    });

    mockCreateGitHubApiService.mockReturnValue({
      checkForkSyncNeeded: vi.fn(async () => {
        await pendingChecks;
        return makeResult('behind');
      }),
    } as unknown as ReturnType<typeof createGitHubApiService>);

    const onSnapshotsUpdated = vi.fn();
    const { result, rerender } = renderHook(
      ({ accountKey, ownerForks }) =>
        useForkMonitor({
          accountKey,
          ownerForks,
          forkSyncMap: {},
          forkIsRefreshing: false,
          onSnapshotsUpdated,
        }),
      { initialProps: { accountKey: 'alice', ownerForks: [forkA, forkB] } },
    );

    let pendingRun: Promise<unknown> | undefined;
    act(() => {
      pendingRun = result.current.runMonitorNow();
    });

    // User switches owner while the alice run is still in flight.
    rerender({ accountKey: 'bob', ownerForks: [] });

    await act(async () => {
      resolveChecks?.();
      await pendingRun;
    });

    expect(toastMock).toHaveBeenCalledTimes(2);
    expect(toastMock).toHaveBeenCalledWith(expect.stringContaining('alice/fork-a'), 'info');
    expect(toastMock).toHaveBeenCalledWith(expect.stringContaining('alice/fork-b'), 'info');

    expect(loadForkMonitorSnapshot('alice').lastSummary?.newlyDetectedRepos).toEqual([
      'alice/fork-a',
      'alice/fork-b',
    ]);
    expect(loadForkMonitorSnapshot('bob').lastSummary).toBeNull();
    expect(result.current.monitorLastSummary).toBeNull();
    expect(onSnapshotsUpdated).toHaveBeenCalledOnce();
  });

  it('aborts the round and reports rate limiting when a check hits the GitHub rate limit', async () => {
    saveForkMonitorConfig('alice', {
      enabled: true,
      intervalMinutes: 60,
      desktopNotificationEnabled: false,
      aggregateSummary: true,
      quietHours: { enabled: false, start: '23:00', end: '08:00' },
    });

    const forks = [1, 2, 3].map((id) => makeFork(id, 'alice', `fork-${id}`));
    mockCreateGitHubApiService.mockReturnValue({
      checkForkSyncNeeded: vi.fn(async (_owner, repo: string) => {
        if (repo === 'fork-1') {
          return makeResult('check_failed', {
            errorReason: 'GitHub API rate limit exceeded. Resets at 12:00',
          });
        }
        await new Promise((_resolve, reject) => {
          setTimeout(() => reject(new DOMException('Aborted', 'AbortError')), 5);
        });
        return makeResult('identical');
      }),
    } as unknown as ReturnType<typeof createGitHubApiService>);

    const { result } = renderHook(() =>
      useForkMonitor({
        accountKey: 'alice',
        ownerForks: forks,
        forkSyncMap: {},
        forkIsRefreshing: false,
        onSnapshotsUpdated: vi.fn(),
      }),
    );

    await act(async () => {
      await result.current.runMonitorNow();
    });

    expect(result.current.monitorLastSummary?.rateLimited).toBe(true);
    expect(result.current.monitorLastSummary?.failedCount).toBe(1);
    expect(toastMock).toHaveBeenCalledWith(expect.stringContaining('GitHub API'), 'warning');
  });

  it('runs on the configured interval while mounted and clears the timer on unmount', async () => {
    vi.useFakeTimers();
    saveForkMonitorConfig('alice', {
      enabled: true,
      intervalMinutes: 30,
      desktopNotificationEnabled: false,
      aggregateSummary: true,
      quietHours: { enabled: false, start: '23:00', end: '08:00' },
    });

    const checkForkSyncNeeded = vi.fn(async () => makeResult('identical'));
    mockCreateGitHubApiService.mockReturnValue({
      checkForkSyncNeeded,
    } as unknown as ReturnType<typeof createGitHubApiService>);

    const { unmount } = renderHook(() =>
      useForkMonitor({
        accountKey: 'alice',
        ownerForks: [makeFork(1, 'alice', 'fork-a')],
        forkSyncMap: {},
        forkIsRefreshing: false,
        onSnapshotsUpdated: vi.fn(),
      }),
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
    });
    expect(checkForkSyncNeeded).toHaveBeenCalledTimes(1);

    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
    });
    expect(checkForkSyncNeeded).toHaveBeenCalledTimes(1);
  });

  it('polls tracked non-default branches and reports updates via onBranchSnapshotsUpdated', async () => {
    saveForkMonitorConfig('alice', {
      enabled: true,
      intervalMinutes: 60,
      desktopNotificationEnabled: false,
      aggregateSummary: true,
      quietHours: { enabled: false, start: '23:00', end: '08:00' },
    });

    const forkWithTracked = {
      ...makeFork(1, 'alice', 'fork-a'),
      trackedBranches: ['dev', 'release/2.x'],
    };
    const checkForkSyncNeeded = vi.fn(async (_owner: string, _repo: string, branch: string) =>
      branch === 'dev' ? makeResult('behind') : makeResult('identical'),
    );
    mockCreateGitHubApiService.mockReturnValue({
      checkForkSyncNeeded,
    } as unknown as ReturnType<typeof createGitHubApiService>);

    const onSnapshotsUpdated = vi.fn();
    const onBranchSnapshotsUpdated = vi.fn();
    const { result } = renderHook(() =>
      useForkMonitor({
        accountKey: 'alice',
        ownerForks: [forkWithTracked],
        forkSyncMap: {},
        forkIsRefreshing: false,
        onSnapshotsUpdated,
        onBranchSnapshotsUpdated,
      }),
    );

    await act(async () => {
      await result.current.runMonitorNow();
    });

    expect(checkForkSyncNeeded).toHaveBeenCalledWith(
      'alice',
      'fork-a',
      'main',
      'upstream/fork-a',
      expect.any(AbortSignal),
      expect.any(Object),
    );
    expect(checkForkSyncNeeded).toHaveBeenCalledWith(
      'alice',
      'fork-a',
      'dev',
      'upstream/fork-a',
      expect.any(AbortSignal),
      expect.any(Object),
    );
    expect(checkForkSyncNeeded).toHaveBeenCalledWith(
      'alice',
      'fork-a',
      'release/2.x',
      'upstream/fork-a',
      expect.any(AbortSignal),
      expect.any(Object),
    );
    expect(onBranchSnapshotsUpdated).toHaveBeenCalledOnce();
    const updates = onBranchSnapshotsUpdated.mock.calls[0][0];
    expect(updates).toHaveLength(2);
    expect(updates.find((u: { branch: string }) => u.branch === 'dev')?.snapshot.status).toBe(
      'behind',
    );
  });
});
