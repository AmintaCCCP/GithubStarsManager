import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ElectronLocalAppInfo } from '../../../types/electron-desktop-extensions';
import {
  LOCAL_APP_SCAN_CACHE_TTL_MS,
  resetLocalAppScanCacheForTests,
  useLocalAppUpdater,
} from './useLocalAppUpdater';
import {
  loadReleaseMonitorSnapshot,
  saveRepoReleaseRule,
} from '../../../services/releaseMonitorStorage';

const mockApps: ElectronLocalAppInfo[] = [
  {
    type: 'macos_app',
    display_name: 'Caprine',
    bundle_id: 'com.sindresorhus.caprine',
    install_path: '/Applications/Caprine.app',
    version: '2.58.0',
  },
  {
    type: 'macos_app',
    display_name: 'Obsidian',
    bundle_id: 'md.obsidian',
    install_path: '/Applications/Obsidian.app',
    version: '1.7.0',
  },
];

function installDesktopLocalAppsMock(
  scanImpl: () => Promise<{ ok: boolean; apps: ElectronLocalAppInfo[] }>,
) {
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    writable: true,
    value: {
      isElectron: true,
      localApps: {
        scan: vi.fn(scanImpl),
        probeVersion: vi.fn(),
        selectPath: vi.fn(),
        applyUpdate: vi.fn(),
        rollback: vi.fn(),
        listBackups: vi.fn(),
        runHook: vi.fn(),
      },
    },
  });
}

describe('useLocalAppUpdater', () => {
  const originalElectronAPI = window.electronAPI;

  beforeEach(() => {
    localStorage.clear();
    resetLocalAppScanCacheForTests();
    vi.useRealTimers();
  });

  afterEach(() => {
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: originalElectronAPI,
    });
    resetLocalAppScanCacheForTests();
    vi.useRealTimers();
  });

  it('degrades silently in Web environments when window.electronAPI.localApps is absent', async () => {
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: undefined,
    });

    const { result } = renderHook(() => useLocalAppUpdater('acct-web'));
    expect(result.current.isDesktop).toBe(false);

    const apps = await result.current.scanApps();
    expect(apps).toEqual([]);

    const syncRes = await result.current.syncLocalAppsInBackground(
      [{ full_name: 'sindresorhus/caprine', name: 'caprine' }],
      {},
    );
    expect(syncRes).toBeNull();
  });

  it('caches scan results for 15 minutes and bypasses cache when force is true', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-01T10:00:00Z'));

    const scanMock = vi.fn(async () => ({ ok: true, apps: mockApps }));
    installDesktopLocalAppsMock(scanMock);

    const { result } = renderHook(() => useLocalAppUpdater('acct-cache'));

    await act(async () => {
      await result.current.scanApps();
    });
    expect(scanMock).toHaveBeenCalledTimes(1);
    expect(result.current.scannedApps).toHaveLength(2);

    // Within 15 min TTL: skips redundant IPC scan
    vi.advanceTimersByTime(LOCAL_APP_SCAN_CACHE_TTL_MS - 1000);
    await act(async () => {
      await result.current.scanApps();
    });
    expect(scanMock).toHaveBeenCalledTimes(1);

    // Force refresh bypasses TTL
    await act(async () => {
      await result.current.scanApps({ force: true });
    });
    expect(scanMock).toHaveBeenCalledTimes(2);

    // After TTL expires, next scan refreshes automatically
    vi.advanceTimersByTime(LOCAL_APP_SCAN_CACHE_TTL_MS + 1000);
    await act(async () => {
      await result.current.scanApps();
    });
    expect(scanMock).toHaveBeenCalledTimes(3);
  });

  it('deduplicates concurrent scanApps calls and stays safe on unmount', async () => {
    const deferred: {
      resolve?: (value: { ok: boolean; apps: ElectronLocalAppInfo[] }) => void;
    } = {};
    const scanMock = vi.fn(
      () =>
        new Promise<{ ok: boolean; apps: ElectronLocalAppInfo[] }>((resolve) => {
          deferred.resolve = resolve;
        }),
    );
    installDesktopLocalAppsMock(scanMock);

    const { result, unmount } = renderHook(() => useLocalAppUpdater('acct-concurrent'));

    let p1!: Promise<ElectronLocalAppInfo[]>;
    let p2!: Promise<ElectronLocalAppInfo[]>;
    act(() => {
      p1 = result.current.scanApps();
      p2 = result.current.scanApps();
    });

    expect(scanMock).toHaveBeenCalledTimes(1);

    // Unmount before scan resolves: should not throw when resolving
    unmount();
    deferred.resolve?.({ ok: true, apps: mockApps });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toHaveLength(2);
    expect(r2).toHaveLength(2);
  });

  it('auto-binds only high-confidence matches and preserves manual rules', async () => {
    installDesktopLocalAppsMock(async () => ({ ok: true, apps: mockApps }));

    // Pre-configure a manual rule on caprine for a separate check, then test unbound caprine + low-confidence obsidian
    saveRepoReleaseRule('acct-auto', 'owner/manual-repo', {
      prerelease_mode: 'inherit',
      version_include_regex: '',
      version_exclude_regex: '',
      installed_version: 'v1.0.0',
    });

    const { result } = renderHook(() => useLocalAppUpdater('acct-auto'));
    const repos = [
      { full_name: 'sindresorhus/caprine', name: 'caprine' },
      { full_name: 'obsidianmd/obsidian-releases', name: 'obsidian-releases' },
    ];

    await act(async () => {
      const syncResult = await result.current.syncLocalAppsInBackground(repos, {});
      expect(syncResult?.appliedRepoKeys).toEqual(['sindresorhus/caprine']);
    });

    expect(result.current.autoBoundRules['sindresorhus/caprine']?.installed_version).toBe('2.58.0');
    expect(result.current.autoBoundRules['obsidianmd/obsidian-releases']).toBeUndefined();

    const persisted = loadReleaseMonitorSnapshot('acct-auto').repoRules;
    expect(persisted['sindresorhus/caprine']?.installed_version).toBe('2.58.0');
    expect(persisted['sindresorhus/caprine']?.local_target?.bundle_id).toBe(
      'com.sindresorhus.caprine',
    );
    expect(persisted['obsidianmd/obsidian-releases']).toBeUndefined();
  });

  it('discards stale async scan results when accountKey switches mid-scan', async () => {
    const deferred: {
      resolve?: (value: { ok: boolean; apps: ElectronLocalAppInfo[] }) => void;
    } = {};
    const scanMock = vi.fn(
      () =>
        new Promise<{ ok: boolean; apps: ElectronLocalAppInfo[] }>((resolve) => {
          deferred.resolve = resolve;
        }),
    );
    installDesktopLocalAppsMock(scanMock);

    const { result, rerender } = renderHook(
      ({ account }: { account: string }) => useLocalAppUpdater(account),
      { initialProps: { account: 'acct-a' } },
    );

    const reposA = [{ full_name: 'sindresorhus/caprine', name: 'caprine' }];
    let syncPromise!: ReturnType<typeof result.current.syncLocalAppsInBackground>;
    act(() => {
      syncPromise = result.current.syncLocalAppsInBackground(reposA, {});
    });

    // Switch account before the scan resolves (keep-alive container keeps hook mounted)
    rerender({ account: 'acct-b' });
    expect(result.current.autoBoundRules).toEqual({});

    await act(async () => {
      deferred.resolve?.({ ok: true, apps: mockApps });
      const res = await syncPromise;
      expect(res).toBeNull();
    });

    // Account B state must not be polluted by Account A's stale scan result
    expect(result.current.autoBoundRules).toEqual({});
    expect(loadReleaseMonitorSnapshot('acct-b').repoRules).toEqual({});
    expect(loadReleaseMonitorSnapshot('acct-a').repoRules).toEqual({});
  });

  it('preserves cached scannedApps when a forced rescan fails or throws', async () => {
    const scanMock = vi
      .fn<() => Promise<{ ok: boolean; apps: ElectronLocalAppInfo[] }>>()
      .mockResolvedValueOnce({ ok: true, apps: mockApps })
      .mockResolvedValueOnce({ ok: false, apps: [] })
      .mockRejectedValueOnce(new Error('IPC scan failed'));
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    installDesktopLocalAppsMock(scanMock);
    const { result } = renderHook(() => useLocalAppUpdater('acct-cache-preserve'));

    try {
      await act(async () => {
        await result.current.scanApps();
      });
      expect(result.current.scannedApps).toHaveLength(2);

      // Forced rescan returns ok: false -> keeps previous cached apps
      await act(async () => {
        const apps = await result.current.scanApps({ force: true });
        expect(apps).toHaveLength(2);
      });
      expect(result.current.scannedApps).toHaveLength(2);

      // Forced rescan throws -> still keeps previous cached apps
      await act(async () => {
        const apps = await result.current.scanApps({ force: true });
        expect(apps).toHaveLength(2);
      });
      expect(result.current.scannedApps).toHaveLength(2);
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });
});
