import { renderHook, act, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ForkRepo } from '../../../types';

const sampleFork = {
  id: 101,
  name: 'demo-fork',
  full_name: 'alice/demo-fork',
  fork: true,
  archived: false,
  default_branch: 'main',
  parent: {
    id: 1,
    full_name: 'upstream/demo-fork',
    name: 'demo-fork',
    html_url: 'https://github.com/upstream/demo-fork',
  },
} as unknown as ForkRepo;

const storeState = vi.hoisted(() => ({
  githubToken: 'ghp_test_token' as string | null,
  user: { id: 1, login: 'alice' },
  forks: [] as ForkRepo[],
  language: 'en' as const,
  routeMode: 'auto' as const,
  backendApiSecret: null as string | null,
  setCurrentView: vi.fn(),
}));

vi.mock('../../../store/useAppStore', () => {
  const useAppStore = (selector: (s: typeof storeState) => unknown) => selector(storeState);
  useAppStore.getState = () => storeState;
  useAppStore.setState = (partial: Partial<typeof storeState>) => {
    Object.assign(storeState, partial);
  };
  return { useAppStore };
});

vi.mock('../../../hooks/useDialog', () => ({
  useDialog: () => ({ toast: vi.fn() }),
}));

import { useForkMonitor } from './useForkMonitor';
import { backend } from '../../../services/backendAdapter';

describe('useForkMonitor scheduler delegation', () => {
  const originalElectronAPI = (window as unknown as Record<string, unknown>).electronAPI;

  beforeEach(() => {
    localStorage.clear();
    storeState.githubToken = 'ghp_test_token';
    storeState.forks = [sampleFork];
    delete (window as unknown as Record<string, unknown>).electronAPI;
    vi.spyOn(backend, 'isAvailable', 'get').mockReturnValue(false);
    vi.spyOn(backend, 'backendUrl', 'get').mockReturnValue(null);
  });

  afterEach(() => {
    if (originalElectronAPI !== undefined) {
      (window as unknown as Record<string, unknown>).electronAPI = originalElectronAPI;
    } else {
      delete (window as unknown as Record<string, unknown>).electronAPI;
    }
    vi.restoreAllMocks();
  });

  it('delegates to Electron main-process forkMonitor IPC and disables renderer setInterval', async () => {
    const setIntervalSpy = vi.spyOn(window, 'setInterval');
    const syncConfig = vi.fn().mockResolvedValue({
      success: true,
      status: {
        running: false,
        enabled: true,
        accountKey: 'alice',
        intervalMinutes: 60,
        nextRunAt: '2026-12-28T01:00:00.000Z',
        lastSummary: null,
      },
    });
    const runNow = vi.fn().mockResolvedValue({
      success: true,
      summary: {
        checkedAt: '2026-12-28T00:00:00.000Z',
        checkedCount: 1,
        behindCount: 1,
        divergedCount: 0,
        failedCount: 0,
        newlyDetectedRepos: ['alice/demo-fork'],
      },
    });
    const getStatus = vi.fn().mockResolvedValue({
      running: false,
      enabled: true,
      accountKey: 'alice',
      intervalMinutes: 60,
      nextRunAt: '2026-12-28T01:00:00.000Z',
      lastSummary: null,
    });

    (window as unknown as Record<string, unknown>).electronAPI = {
      forkMonitor: {
        syncConfig,
        getStatus,
        runNow,
        clearAuth: vi.fn().mockResolvedValue({ success: true }),
        onResult: vi.fn(() => () => {}),
        onFocusForks: vi.fn(() => () => {}),
      },
    };

    const { result } = renderHook(() =>
      useForkMonitor({
        accountKey: 'alice',
        ownerForks: [sampleFork],
        forkSyncMap: {},
        forkIsRefreshing: false,
        onSnapshotsUpdated: vi.fn(),
      }),
    );

    expect(result.current.monitorSchedulerMode).toBe('electron');
    await waitFor(() => {
      expect(syncConfig).toHaveBeenCalled();
    });
    expect(setIntervalSpy.mock.calls.filter(([, delay]) => Number(delay) >= 60_000)).toHaveLength(
      0,
    );

    await act(async () => {
      await result.current.runMonitorNow();
    });
    expect(runNow).toHaveBeenCalledOnce();
    expect(result.current.monitorLastSummary?.behindCount).toBe(1);
  });

  it('delegates to backend /api/fork-monitor/* in non-Electron backend mode and disables renderer setInterval', async () => {
    const setIntervalSpy = vi.spyOn(window, 'setInterval');
    vi.spyOn(backend, 'isAvailable', 'get').mockReturnValue(true);
    vi.spyOn(backend, 'backendUrl', 'get').mockReturnValue('http://127.0.0.1:3001');

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/fork-monitor/config')) {
        return new Response(JSON.stringify({ enabled: true }), { status: 200 });
      }
      if (url.endsWith('/api/fork-monitor/status')) {
        return new Response(
          JSON.stringify({
            enabled: true,
            intervalMinutes: 60,
            isRunning: false,
            lastRunAt: '2026-12-28T00:00:00.000Z',
            lastRateLimited: false,
            forkCount: 1,
            statuses: {
              'alice/demo-fork': {
                status: 'behind',
                behindBy: 3,
                aheadBy: 0,
                checkedAt: '2026-12-28T00:00:00.000Z',
              },
            },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/fork-monitor/run-now')) {
        return new Response(
          JSON.stringify({
            ok: true,
            checkedCount: 1,
            behindCount: 1,
            divergedCount: 0,
            failedCount: 0,
            rateLimited: false,
            checkedAt: '2026-12-28T00:05:00.000Z',
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const onSnapshotsUpdated = vi.fn();
    const { result } = renderHook(() =>
      useForkMonitor({
        accountKey: 'alice',
        ownerForks: [sampleFork],
        forkSyncMap: {},
        forkIsRefreshing: false,
        onSnapshotsUpdated,
      }),
    );

    expect(result.current.monitorSchedulerMode).toBe('backend');
    await waitFor(() => {
      expect(onSnapshotsUpdated).toHaveBeenCalled();
    });
    expect(setIntervalSpy.mock.calls.filter(([, delay]) => Number(delay) >= 60_000)).toHaveLength(
      0,
    );

    await act(async () => {
      await result.current.runMonitorNow();
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      'http://127.0.0.1:3001/api/fork-monitor/run-now',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(result.current.monitorLastSummary?.behindCount).toBe(1);
  });
});
