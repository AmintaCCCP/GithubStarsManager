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

const toastMock = vi.hoisted(() => vi.fn());

vi.mock('../../../hooks/useDialog', () => ({
  useDialog: () => ({ toast: toastMock }),
}));

import { useForkMonitor } from './useForkMonitor';
import { getForkMonitorSchedulerCapabilities } from './useForkMonitorBridge';
import { backend } from '../../../services/backendAdapter';

describe('useForkMonitor scheduler delegation', () => {
  const originalElectronAPI = (window as unknown as Record<string, unknown>).electronAPI;
  const originalNotification = globalThis.Notification;

  beforeEach(() => {
    localStorage.clear();
    toastMock.mockReset();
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
    Object.defineProperty(globalThis, 'Notification', {
      value: originalNotification,
      configurable: true,
      writable: true,
    });
    vi.restoreAllMocks();
  });

  it('declares explicit capability boundaries for renderer, electron, and backend modes', () => {
    expect(getForkMonitorSchedulerCapabilities('renderer')).toEqual({
      supportsDesktopNotification: true,
      usesBrowserNotificationPermission: true,
      requiresRemoteConfigSync: false,
    });
    expect(getForkMonitorSchedulerCapabilities('electron')).toEqual({
      supportsDesktopNotification: true,
      usesBrowserNotificationPermission: false,
      requiresRemoteConfigSync: true,
    });
    expect(getForkMonitorSchedulerCapabilities('backend')).toEqual({
      supportsDesktopNotification: false,
      usesBrowserNotificationPermission: false,
      requiresRemoteConfigSync: true,
    });
  });

  it('delegates to Electron main-process forkMonitor IPC, disables renderer setInterval, and shows manual completion toast even when newlyDetectedRepos is non-empty', async () => {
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

    let runResult: Awaited<ReturnType<typeof result.current.runMonitorNow>> | undefined;
    await act(async () => {
      runResult = await result.current.runMonitorNow();
    });
    expect(runNow).toHaveBeenCalledOnce();
    expect(runResult?.ok).toBe(true);
    expect(result.current.monitorLastSummary?.behindCount).toBe(1);
    expect(toastMock).toHaveBeenCalledWith(expect.any(String), 'success');
  });

  it('surfaces error feedback when Electron bridge.runNow returns success: false or throws', async () => {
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
    const runNow = vi
      .fn()
      .mockResolvedValueOnce({ success: false, error: 'IPC scheduler busy' })
      .mockRejectedValueOnce(new Error('Main process disconnected'));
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

    await waitFor(() => {
      expect(syncConfig).toHaveBeenCalled();
    });

    let firstResult: Awaited<ReturnType<typeof result.current.runMonitorNow>> | undefined;
    await act(async () => {
      firstResult = await result.current.runMonitorNow();
    });
    expect(firstResult?.ok).toBe(false);
    expect(firstResult?.error).toContain('IPC scheduler busy');
    expect(toastMock).toHaveBeenCalledWith(expect.stringContaining('IPC scheduler busy'), 'error');

    toastMock.mockReset();

    let secondResult: Awaited<ReturnType<typeof result.current.runMonitorNow>> | undefined;
    await act(async () => {
      secondResult = await result.current.runMonitorNow();
    });
    expect(secondResult?.ok).toBe(false);
    expect(secondResult?.error).toContain('Main process disconnected');
    expect(toastMock).toHaveBeenCalledWith(
      expect.stringContaining('Main process disconnected'),
      'error',
    );
  });

  it('does not toast settings-saved or forge nextRunAt when Electron updateMonitorConfig fails', async () => {
    const requestPermission = vi.fn();
    Object.defineProperty(globalThis, 'Notification', {
      value: { permission: 'default', requestPermission },
      configurable: true,
      writable: true,
    });

    let failSync = false;
    const syncConfig = vi.fn().mockImplementation(async () => {
      if (failSync) {
        return { success: false, error: 'IPC write failed' };
      }
      return {
        success: true,
        status: {
          running: false,
          enabled: false,
          accountKey: 'alice',
          intervalMinutes: 60,
          nextRunAt: null,
          lastSummary: null,
        },
      };
    });

    (window as unknown as Record<string, unknown>).electronAPI = {
      forkMonitor: {
        syncConfig,
        getStatus: vi.fn(),
        runNow: vi.fn(),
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

    await waitFor(() => {
      expect(syncConfig).toHaveBeenCalled();
    });

    failSync = true;
    let saveRes: Awaited<ReturnType<typeof result.current.updateMonitorConfig>> | undefined;
    await act(async () => {
      saveRes = await result.current.updateMonitorConfig({
        enabled: true,
        intervalMinutes: 30,
        desktopNotificationEnabled: true,
        aggregateSummary: true,
        quietHours: { enabled: false, start: '23:00', end: '08:00' },
      });
    });

    expect(requestPermission).not.toHaveBeenCalled();
    expect(saveRes?.ok).toBe(false);
    expect(saveRes?.error).toContain('IPC write failed');
    expect(result.current.monitorNextRunAt).toBeNull();
    expect(result.current.monitorSyncError).toContain('IPC write failed');
    expect(toastMock).not.toHaveBeenCalledWith(expect.any(String), 'success');
    expect(toastMock).toHaveBeenCalledWith(expect.stringContaining('IPC write failed'), 'error');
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

  it('returns failure without forging nextRunAt or showing settings-saved when backend PUT /api/fork-monitor/config fails', async () => {
    vi.spyOn(backend, 'isAvailable', 'get').mockReturnValue(true);
    vi.spyOn(backend, 'backendUrl', 'get').mockReturnValue('http://127.0.0.1:3001');

    let putMode: 'ok' | 'http500' | 'network' = 'ok';
    let putCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/fork-monitor/config') && init?.method === 'PUT') {
        putCalls += 1;
        if (putMode === 'http500') {
          return new Response(JSON.stringify({ error: 'Backend storage locked' }), { status: 500 });
        }
        if (putMode === 'network') {
          throw new Error('Network unreachable');
        }
        return new Response(JSON.stringify({ enabled: false }), { status: 200 });
      }
      if (url.endsWith('/api/fork-monitor/status')) {
        return new Response(
          JSON.stringify({
            enabled: false,
            intervalMinutes: 60,
            isRunning: false,
            lastRunAt: null,
            lastRateLimited: false,
            forkCount: 1,
            statuses: {},
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const { result } = renderHook(() =>
      useForkMonitor({
        accountKey: 'alice',
        ownerForks: [sampleFork],
        forkSyncMap: {},
        forkIsRefreshing: false,
        onSnapshotsUpdated: vi.fn(),
      }),
    );

    await waitFor(() => {
      expect(putCalls).toBeGreaterThanOrEqual(1);
    });

    putMode = 'http500';
    let httpFailRes: Awaited<ReturnType<typeof result.current.updateMonitorConfig>> | undefined;
    await act(async () => {
      httpFailRes = await result.current.updateMonitorConfig({
        enabled: true,
        intervalMinutes: 30,
        desktopNotificationEnabled: true,
        aggregateSummary: true,
        quietHours: { enabled: false, start: '23:00', end: '08:00' },
      });
    });

    expect(httpFailRes?.ok).toBe(false);
    expect(httpFailRes?.statusCode).toBe(500);
    expect(httpFailRes?.error).toContain('Backend storage locked');
    expect(result.current.monitorNextRunAt).toBeNull();
    expect(result.current.monitorSyncError).toContain('Backend storage locked');
    expect(toastMock).not.toHaveBeenCalledWith(expect.any(String), 'success');
    expect(toastMock).toHaveBeenCalledWith(
      expect.stringContaining('Backend storage locked'),
      'error',
    );

    toastMock.mockReset();

    putMode = 'network';
    let netFailRes: Awaited<ReturnType<typeof result.current.updateMonitorConfig>> | undefined;
    await act(async () => {
      netFailRes = await result.current.updateMonitorConfig({
        enabled: true,
        intervalMinutes: 60,
        desktopNotificationEnabled: true,
        aggregateSummary: true,
        quietHours: { enabled: false, start: '23:00', end: '08:00' },
      });
    });

    expect(netFailRes?.ok).toBe(false);
    expect(netFailRes?.errorCode).toBe('network_error');
    expect(netFailRes?.error).toContain('Network unreachable');
    expect(result.current.monitorNextRunAt).toBeNull();
    expect(toastMock).not.toHaveBeenCalledWith(expect.any(String), 'success');
  });

  it('surfaces error feedback when backend POST /api/fork-monitor/run-now fails', async () => {
    vi.spyOn(backend, 'isAvailable', 'get').mockReturnValue(true);
    vi.spyOn(backend, 'backendUrl', 'get').mockReturnValue('http://127.0.0.1:3001');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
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
            lastRunAt: null,
            lastRateLimited: false,
            forkCount: 1,
            statuses: {},
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/fork-monitor/run-now')) {
        return new Response(JSON.stringify({ error: 'Upstream check timeout' }), { status: 503 });
      }
      return new Response('{}', { status: 404 });
    });

    const { result } = renderHook(() =>
      useForkMonitor({
        accountKey: 'alice',
        ownerForks: [sampleFork],
        forkSyncMap: {},
        forkIsRefreshing: false,
        onSnapshotsUpdated: vi.fn(),
      }),
    );

    let runResult: Awaited<ReturnType<typeof result.current.runMonitorNow>> | undefined;
    await act(async () => {
      runResult = await result.current.runMonitorNow();
    });

    expect(runResult?.ok).toBe(false);
    expect(runResult?.statusCode).toBe(503);
    expect(runResult?.error).toContain('Upstream check timeout');
    expect(toastMock).toHaveBeenCalledWith(
      expect.stringContaining('Upstream check timeout'),
      'error',
    );
  });

  it('does not suppress a later backend sync after saving in renderer mode', async () => {
    vi.restoreAllMocks();
    const isAvailable = vi.spyOn(backend, 'isAvailable', 'get').mockReturnValue(false);
    const backendUrl = vi.spyOn(backend, 'backendUrl', 'get').mockReturnValue(null);
    let putCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/fork-monitor/config') && init?.method === 'PUT') {
        putCalls += 1;
        return new Response(JSON.stringify({ enabled: true }), { status: 200 });
      }
      if (url.endsWith('/api/fork-monitor/status')) {
        return new Response(
          JSON.stringify({
            enabled: true,
            intervalMinutes: 60,
            isRunning: false,
            lastRunAt: null,
            lastRateLimited: false,
            forkCount: 1,
            statuses: {},
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const ownerForks = [sampleFork];
    const onSnapshotsUpdated = vi.fn();
    const { result, rerender } = renderHook(() =>
      useForkMonitor({
        accountKey: 'alice',
        ownerForks,
        forkSyncMap: {},
        forkIsRefreshing: false,
        onSnapshotsUpdated,
      }),
    );

    expect(result.current.monitorSchedulerMode).toBe('renderer');
    await act(async () => {
      await result.current.updateMonitorConfig({
        enabled: true,
        intervalMinutes: 60,
        desktopNotificationEnabled: true,
        aggregateSummary: true,
        quietHours: { enabled: false, start: '23:00', end: '08:00' },
      });
    });
    expect(putCalls).toBe(0);

    isAvailable.mockReturnValue(true);
    backendUrl.mockReturnValue('http://127.0.0.1:3001');
    rerender();

    await waitFor(() => {
      expect(putCalls).toBe(1);
    });
  });

  it('returns invalid_response without forging nextRunAt when backend config PUT returns 200 HTML', async () => {
    vi.spyOn(backend, 'isAvailable', 'get').mockReturnValue(true);
    vi.spyOn(backend, 'backendUrl', 'get').mockReturnValue('http://127.0.0.1:3001');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/fork-monitor/config') && init?.method === 'PUT') {
        return new Response('<html><body>SPA fallback</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        });
      }
      if (url.endsWith('/api/fork-monitor/status')) {
        return new Response(
          JSON.stringify({
            enabled: false,
            intervalMinutes: 60,
            isRunning: false,
            lastRunAt: null,
            lastRateLimited: false,
            forkCount: 1,
            statuses: {},
          }),
          { status: 200 },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const { result } = renderHook(() =>
      useForkMonitor({
        accountKey: 'alice',
        ownerForks: [sampleFork],
        forkSyncMap: {},
        forkIsRefreshing: false,
        onSnapshotsUpdated: vi.fn(),
      }),
    );

    let saveRes: Awaited<ReturnType<typeof result.current.updateMonitorConfig>> | undefined;
    await act(async () => {
      saveRes = await result.current.updateMonitorConfig({
        enabled: true,
        intervalMinutes: 30,
        desktopNotificationEnabled: true,
        aggregateSummary: true,
        quietHours: { enabled: false, start: '23:00', end: '08:00' },
      });
    });

    expect(saveRes?.ok).toBe(false);
    expect(saveRes?.errorCode).toBe('invalid_response');
    expect(saveRes?.statusCode).toBe(200);
    expect(saveRes?.error).toContain('HTTP 200');
    expect(result.current.monitorNextRunAt).toBeNull();
    expect(result.current.monitorSyncError).toContain('HTTP 200');
    expect(toastMock).not.toHaveBeenCalledWith(expect.any(String), 'success');
  });

  it('returns invalid_response when backend POST /api/fork-monitor/run-now returns 200 with non-JSON body', async () => {
    vi.spyOn(backend, 'isAvailable', 'get').mockReturnValue(true);
    vi.spyOn(backend, 'backendUrl', 'get').mockReturnValue('http://127.0.0.1:3001');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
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
            lastRunAt: null,
            lastRateLimited: false,
            forkCount: 1,
            statuses: {},
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/fork-monitor/run-now')) {
        return new Response('<html><body>Bad Gateway Proxy</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        });
      }
      return new Response('{}', { status: 404 });
    });

    const { result } = renderHook(() =>
      useForkMonitor({
        accountKey: 'alice',
        ownerForks: [sampleFork],
        forkSyncMap: {},
        forkIsRefreshing: false,
        onSnapshotsUpdated: vi.fn(),
      }),
    );

    let runResult: Awaited<ReturnType<typeof result.current.runMonitorNow>> | undefined;
    await act(async () => {
      runResult = await result.current.runMonitorNow();
    });

    expect(runResult?.ok).toBe(false);
    expect(runResult?.errorCode).toBe('invalid_response');
    expect(runResult?.statusCode).toBe(200);
    expect(toastMock).toHaveBeenCalledWith(expect.any(String), 'error');
  });

  it('returns invalid_response when backend POST /api/fork-monitor/run-now returns 200 with an empty object', async () => {
    vi.spyOn(backend, 'isAvailable', 'get').mockReturnValue(true);
    vi.spyOn(backend, 'backendUrl', 'get').mockReturnValue('http://127.0.0.1:3001');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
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
            lastRunAt: null,
            lastRateLimited: false,
            forkCount: 1,
            statuses: {},
          }),
          { status: 200 },
        );
      }
      if (url.endsWith('/api/fork-monitor/run-now')) {
        return new Response(JSON.stringify({}), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    });

    const { result } = renderHook(() =>
      useForkMonitor({
        accountKey: 'alice',
        ownerForks: [sampleFork],
        forkSyncMap: {},
        forkIsRefreshing: false,
        onSnapshotsUpdated: vi.fn(),
      }),
    );

    let runResult: Awaited<ReturnType<typeof result.current.runMonitorNow>> | undefined;
    await act(async () => {
      runResult = await result.current.runMonitorNow();
    });

    expect(runResult?.ok).toBe(false);
    expect(runResult?.errorCode).toBe('invalid_response');
    expect(runResult?.statusCode).toBe(200);
    expect(toastMock).toHaveBeenCalledWith(expect.stringContaining('HTTP 200'), 'error');
  });
});
