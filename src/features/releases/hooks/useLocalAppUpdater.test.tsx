import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ElectronLocalAppInfo } from '../../../types/electron-desktop-extensions';
import {
  LOCAL_APP_SCAN_CACHE_TTL_MS,
  resetLocalAppBackupCacheForTests,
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
    resetLocalAppBackupCacheForTests();
    vi.useRealTimers();
  });

  afterEach(() => {
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: originalElectronAPI,
    });
    resetLocalAppScanCacheForTests();
    resetLocalAppBackupCacheForTests();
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

  it('auto-hydrates disk backups via listAllBackups on mount and deduplicates subsequent calls', async () => {
    const listAllBackupsMock = vi.fn(async () => ({
      ok: true,
      backupsByRepo: {
        'owner/demo': [
          {
            id: 'bk-1',
            repoFullName: 'owner/demo',
            type: 'macos_app' as const,
            installPath: '/Applications/Demo.app',
            backupPath: '/tmp/bk-1',
            previousVersion: '1.0.0',
            createdAt: '2026-07-01T10:00:00.000Z',
          },
        ],
      },
    }));

    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: {
        isElectron: true,
        localApps: {
          scan: vi.fn(async () => ({ ok: true, apps: [] })),
          probeVersion: vi.fn(),
          selectPath: vi.fn(),
          applyUpdate: vi.fn(),
          rollback: vi.fn(),
          listBackups: vi.fn(async () => ({ ok: true, backups: [] })),
          listAllBackups: listAllBackupsMock,
          runHook: vi.fn(),
        },
      },
    });

    const { result, unmount } = renderHook(() => useLocalAppUpdater('acct-hydrate'));
    await act(async () => {
      await Promise.resolve();
    });

    expect(listAllBackupsMock).toHaveBeenCalledTimes(1);
    expect(result.current.backupsByRepo['owner/demo']?.[0]?.previousVersion).toBe('1.0.0');

    // Remounting reuses module-level cache without calling listAllBackups again
    unmount();
    const { result: result2 } = renderHook(() => useLocalAppUpdater('acct-hydrate'));
    await act(async () => {
      await result2.current.hydrateAllBackups();
    });
    expect(listAllBackupsMock).toHaveBeenCalledTimes(1);
    expect(result2.current.backupsByRepo['owner/demo']?.[0]?.previousVersion).toBe('1.0.0');
  });

  it('logs installer_launched and file_opened as warning notices and records rollback logs with quitRunningApp', async () => {
    const applyUpdateMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, mode: 'installer_launched' })
      .mockResolvedValueOnce({ ok: true, mode: 'file_opened' });
    const rollbackMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        errorCode: 'APP_RUNNING',
        appRunning: true,
        error: 'App is running',
      })
      .mockResolvedValueOnce({
        ok: true,
        restoredVersion: '1.0.0',
      });

    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: {
        isElectron: true,
        localApps: {
          scan: vi.fn(async () => ({ ok: true, apps: [] })),
          probeVersion: vi.fn(),
          selectPath: vi.fn(),
          applyUpdate: applyUpdateMock,
          rollback: rollbackMock,
          listBackups: vi.fn(async () => ({ ok: true, backups: [] })),
          runHook: vi.fn(),
        },
      },
    });

    const { result } = renderHook(() => useLocalAppUpdater('acct-logs'));

    await act(async () => {
      await result.current.applyUpdate({
        task: {
          id: 'task-inst',
          repoFullName: 'owner/demo',
          tagName: 'v2.0.0',
          finalPath: '/tmp/Demo.pkg',
          assetName: 'Demo.pkg',
          checksumStatus: 'verified',
        },
      });
    });
    expect(result.current.logsByTaskId['task-inst']?.status).toBe('warning');
    expect(result.current.logsByTaskId['task-inst']?.kind).toBe('installer_launched');

    await act(async () => {
      await result.current.applyUpdate({
        task: {
          id: 'task-file',
          repoFullName: 'owner/demo',
          tagName: 'v2.0.0',
          finalPath: '/tmp/source.tar.gz',
          assetName: 'source.tar.gz',
          checksumStatus: 'verified',
        },
      });
    });
    expect(result.current.logsByTaskId['task-file']?.status).toBe('warning');
    expect(result.current.logsByTaskId['task-file']?.kind).toBe('file_opened');

    // Rollback blocked by APP_RUNNING -> records warning log on both taskId and repo
    await act(async () => {
      const res = await result.current.rollbackUpdate('owner/demo', {
        taskId: 'task-inst',
      });
      expect(res.ok).toBe(false);
      expect(res.errorCode).toBe('APP_RUNNING');
    });
    expect(result.current.logsByTaskId['task-inst']?.status).toBe('warning');
    expect(result.current.logsByTaskId['task-inst']?.errorCode).toBe('APP_RUNNING');
    expect(result.current.rollbackLogsByRepo['owner/demo']?.errorCode).toBe('APP_RUNNING');

    // Retry with quitRunningApp: true -> forwards flag and records rollback success
    await act(async () => {
      const res = await result.current.rollbackUpdate('owner/demo', {
        taskId: 'task-inst',
        quitRunningApp: true,
      });
      expect(res.ok).toBe(true);
    });
    expect(rollbackMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ repoFullName: 'owner/demo', quitRunningApp: true }),
    );
    expect(result.current.logsByTaskId['task-inst']?.status).toBe('success');
    expect(result.current.logsByTaskId['task-inst']?.kind).toBe('rollback');
    expect(result.current.logsByTaskId['task-inst']?.restoredVersion).toBe('1.0.0');
  });

  it('re-reads the disk backup list after a failed rollback so a stale quick-rollback entry disappears', async () => {
    const backup = {
      id: 'bk-1',
      repoFullName: 'owner/demo',
      targetPath: '/Applications/Demo.app',
      payloadPath: '/tmp/bk-1/Demo.app',
      targetType: 'macos_app',
      previousVersion: '1.0.0',
      createdAt: '2026-06-05T10:00:00.000Z',
    };
    const listBackupsMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, backups: [backup] })
      .mockResolvedValueOnce({ ok: true, backups: [] });
    const rollbackMock = vi.fn(async () => ({
      ok: false,
      errorCode: 'NO_BACKUP_FOUND',
      error: 'No rollback backup found',
    }));

    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: {
        isElectron: true,
        localApps: {
          scan: vi.fn(async () => ({ ok: true, apps: [] })),
          probeVersion: vi.fn(),
          selectPath: vi.fn(),
          applyUpdate: vi.fn(),
          rollback: rollbackMock,
          listBackups: listBackupsMock,
          runHook: vi.fn(),
        },
      },
    });

    const { result } = renderHook(() => useLocalAppUpdater('acct-stale'));
    await act(async () => {
      await result.current.ensureBackupsLoaded(['owner/demo']);
    });
    expect(result.current.backupsByRepo['owner/demo']).toEqual([backup]);

    await act(async () => {
      const res = await result.current.rollbackUpdate('owner/demo', { backupId: 'bk-1' });
      expect(res.ok).toBe(false);
    });
    // The failed attempt triggered a fresh listing, which now reports no backups.
    expect(listBackupsMock).toHaveBeenCalledTimes(2);
    expect(result.current.backupsByRepo['owner/demo']).toEqual([]);
    expect(result.current.rollbackLogsByRepo['owner/demo']?.errorCode).toBe('NO_BACKUP_FOUND');
  });

  it('keeps the previously known backup list when a refresh fails', async () => {
    const backup = {
      id: 'bk-1',
      repoFullName: 'owner/demo',
      targetPath: '/Applications/Demo.app',
      payloadPath: '/tmp/bk-1/Demo.app',
      targetType: 'macos_app',
      previousVersion: '1.0.0',
      createdAt: '2026-06-05T10:00:00.000Z',
    };
    const listBackupsMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, backups: [backup] })
      .mockResolvedValueOnce({ ok: false, backups: [] });

    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: {
        isElectron: true,
        localApps: {
          scan: vi.fn(async () => ({ ok: true, apps: [] })),
          probeVersion: vi.fn(),
          selectPath: vi.fn(),
          applyUpdate: vi.fn(),
          rollback: vi.fn(),
          listBackups: listBackupsMock,
          runHook: vi.fn(),
        },
      },
    });

    const { result } = renderHook(() => useLocalAppUpdater('acct-refresh-fail'));
    await act(async () => {
      await result.current.refreshBackups('owner/demo');
    });
    expect(result.current.backupsByRepo['owner/demo']).toEqual([backup]);

    await act(async () => {
      await result.current.refreshBackups('owner/demo');
    });
    expect(result.current.backupsByRepo['owner/demo']).toEqual([backup]);
  });

  it('refreshes already-bound app and executable versions on forced rescan and notifies onRepoRulesUpdated', async () => {
    const scanMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        apps: [
          {
            type: 'macos_app' as const,
            display_name: 'Caprine',
            bundle_id: 'com.sindresorhus.caprine',
            install_path: '/Applications/Caprine.app',
            version: '2.58.0',
          },
        ],
      })
      .mockResolvedValueOnce({
        ok: true,
        apps: [
          {
            type: 'macos_app' as const,
            display_name: 'Caprine',
            bundle_id: 'com.sindresorhus.caprine',
            install_path: '/Applications/Caprine.app',
            version: '2.60.0',
          },
        ],
      });
    const probeMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, version: '14.0.0' })
      .mockResolvedValueOnce({ ok: true, version: '14.1.1' });

    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: {
        isElectron: true,
        localApps: {
          scan: scanMock,
          probeVersion: probeMock,
          selectPath: vi.fn(),
          applyUpdate: vi.fn(),
          rollback: vi.fn(),
          listBackups: vi.fn(),
          runHook: vi.fn(),
        },
      },
    });

    // Pre-seed a bound executable target and a manual-only rule
    saveRepoReleaseRule('acct-rescan', 'BurntSushi/ripgrep', {
      prerelease_mode: 'inherit',
      version_include_regex: '',
      version_exclude_regex: '',
      installed_version: '14.0.0',
      local_target: {
        type: 'executable',
        display_name: 'rg',
        install_path: '/usr/local/bin/rg',
        version_args: ['--version'],
      },
    });
    saveRepoReleaseRule('acct-rescan', 'owner/manual', {
      prerelease_mode: 'inherit',
      version_include_regex: '',
      version_exclude_regex: '',
      installed_version: '1.0.0',
    });

    const onRepoRulesUpdated = vi.fn();
    const { result } = renderHook(() => useLocalAppUpdater('acct-rescan', { onRepoRulesUpdated }));
    const repos = [
      { full_name: 'sindresorhus/caprine', name: 'caprine' },
      { full_name: 'BurntSushi/ripgrep', name: 'ripgrep' },
      { full_name: 'owner/manual', name: 'manual' },
    ];

    // First scan auto-binds caprine at 2.58.0
    await act(async () => {
      const initialRules = loadReleaseMonitorSnapshot('acct-rescan').repoRules;
      await result.current.syncLocalAppsInBackground(repos, initialRules);
    });
    expect(
      loadReleaseMonitorSnapshot('acct-rescan').repoRules['sindresorhus/caprine']
        ?.installed_version,
    ).toBe('2.58.0');
    expect(scanMock).toHaveBeenCalledTimes(1);
    expect(probeMock).toHaveBeenCalledTimes(1);

    // Non-forced sync within 15-min TTL uses cached scan and skips redundant scan/probe
    await act(async () => {
      const currentRules = loadReleaseMonitorSnapshot('acct-rescan').repoRules;
      const cachedRes = await result.current.syncLocalAppsInBackground(repos, currentRules);
      expect(cachedRes?.refreshedRepoKeys).toEqual([]);
    });
    expect(scanMock).toHaveBeenCalledTimes(1);
    expect(probeMock).toHaveBeenCalledTimes(1);

    // Forced rescan picks up upgraded caprine (2.60.0) and upgraded rg (14.1.1) via probeVersion
    await act(async () => {
      const currentRules = loadReleaseMonitorSnapshot('acct-rescan').repoRules;
      const res = await result.current.syncLocalAppsInBackground(repos, currentRules, {
        force: true,
      });
      expect(res?.refreshedRepoKeys.sort()).toEqual(['burntsushi/ripgrep', 'sindresorhus/caprine']);
    });

    const persisted = loadReleaseMonitorSnapshot('acct-rescan').repoRules;
    expect(persisted['sindresorhus/caprine']?.installed_version).toBe('2.60.0');
    expect(persisted['burntsushi/ripgrep']?.installed_version).toBe('14.1.1');
    expect(persisted['owner/manual']?.installed_version).toBe('1.0.0');
    expect(onRepoRulesUpdated).toHaveBeenCalled();
  });

  it('does not overwrite concurrent manual rule edits or resurrect deleted rules during async scan/probe', async () => {
    const scanDeferred: {
      resolve?: (value: { ok: boolean; apps: ElectronLocalAppInfo[] }) => void;
    } = {};
    const probeDeferred: {
      resolve?: (value: { ok: boolean; version?: string }) => void;
    } = {};

    const scanMock = vi.fn(
      () =>
        new Promise<{ ok: boolean; apps: ElectronLocalAppInfo[] }>((resolve) => {
          scanDeferred.resolve = resolve;
        }),
    );
    const probeMock = vi.fn(
      () =>
        new Promise<{ ok: boolean; version?: string }>((resolve) => {
          probeDeferred.resolve = resolve;
        }),
    );

    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: {
        isElectron: true,
        localApps: {
          scan: scanMock,
          probeVersion: probeMock,
          selectPath: vi.fn(),
          applyUpdate: vi.fn(),
          rollback: vi.fn(),
          listBackups: vi.fn(),
          runHook: vi.fn(),
        },
      },
    });

    // Seed two bound rules before starting background sync
    saveRepoReleaseRule('acct-race', 'sindresorhus/caprine', {
      prerelease_mode: 'inherit',
      version_include_regex: '',
      version_exclude_regex: '',
      installed_version: '2.58.0',
      local_target: {
        type: 'macos_app',
        display_name: 'Caprine',
        bundle_id: 'com.sindresorhus.caprine',
        install_path: '/Applications/Caprine.app',
      },
    });
    saveRepoReleaseRule('acct-race', 'BurntSushi/ripgrep', {
      prerelease_mode: 'inherit',
      version_include_regex: '',
      version_exclude_regex: '',
      installed_version: '14.0.0',
      local_target: {
        type: 'executable',
        display_name: 'rg',
        install_path: '/usr/local/bin/rg',
      },
    });

    const onRepoRulesUpdated = vi.fn();
    const { result } = renderHook(() => useLocalAppUpdater('acct-race', { onRepoRulesUpdated }));
    const repos = [
      { full_name: 'sindresorhus/caprine', name: 'caprine' },
      { full_name: 'BurntSushi/ripgrep', name: 'ripgrep' },
    ];
    const staleInitialRules = loadReleaseMonitorSnapshot('acct-race').repoRules;

    let syncPromise!: ReturnType<typeof result.current.syncLocalAppsInBackground>;
    act(() => {
      syncPromise = result.current.syncLocalAppsInBackground(repos, staleInitialRules, {
        force: true,
      });
    });

    // While scan is in-flight, user resets Caprine rule (deletes it) and triggers clearAutoBoundRule
    act(() => {
      saveRepoReleaseRule('acct-race', 'sindresorhus/caprine', {
        prerelease_mode: 'inherit',
        version_include_regex: '',
        version_exclude_regex: '',
        installed_version: '',
        local_target: null,
      });
      result.current.clearAutoBoundRule('sindresorhus/caprine');
    });

    // Resolve scan with newer Caprine 2.60.0 -> probeVersion now starts for ripgrep
    await act(async () => {
      scanDeferred.resolve?.({
        ok: true,
        apps: [
          {
            type: 'macos_app',
            display_name: 'Caprine',
            bundle_id: 'com.sindresorhus.caprine',
            install_path: '/Applications/Caprine.app',
            version: '2.60.0',
          },
        ],
      });
      await Promise.resolve();
    });

    // While probeVersion is in-flight, user manually edits ripgrep to 99.0.0
    act(() => {
      saveRepoReleaseRule('acct-race', 'BurntSushi/ripgrep', {
        prerelease_mode: 'inherit',
        version_include_regex: '',
        version_exclude_regex: '',
        installed_version: '99.0.0',
        local_target: {
          type: 'executable',
          display_name: 'rg',
          install_path: '/custom/rg',
        },
      });
      result.current.clearAutoBoundRule('BurntSushi/ripgrep');
    });

    await act(async () => {
      probeDeferred.resolve?.({ ok: true, version: '14.1.1' });
      const syncRes = await syncPromise;
      expect(syncRes?.refreshedRepoKeys).toEqual([]);
      expect(syncRes?.appliedRepoKeys).toEqual([]);
    });

    const persisted = loadReleaseMonitorSnapshot('acct-race').repoRules;
    // Deleted Caprine rule must stay deleted (not resurrected or re-auto-bound)
    expect(persisted['sindresorhus/caprine']).toBeUndefined();
    // Manually edited ripgrep rule must retain user's 99.0.0 and /custom/rg
    expect(persisted['burntsushi/ripgrep']?.installed_version).toBe('99.0.0');
    expect(persisted['burntsushi/ripgrep']?.local_target?.install_path).toBe('/custom/rg');
  });

  it('refreshes bound targets for a newly switched account on scan cache hit without rescanning', async () => {
    const scanMock = vi.fn(async () => ({
      ok: true,
      apps: [
        {
          type: 'macos_app' as const,
          display_name: 'Caprine',
          bundle_id: 'com.sindresorhus.caprine',
          install_path: '/Applications/Caprine.app',
          version: '2.60.0',
        },
      ],
    }));
    installDesktopLocalAppsMock(scanMock);

    saveRepoReleaseRule('acct-first', 'sindresorhus/caprine', {
      prerelease_mode: 'inherit',
      version_include_regex: '',
      version_exclude_regex: '',
      installed_version: '2.58.0',
      local_target: {
        type: 'macos_app',
        display_name: 'Caprine',
        bundle_id: 'com.sindresorhus.caprine',
        install_path: '/Applications/Caprine.app',
      },
    });
    saveRepoReleaseRule('acct-second', 'sindresorhus/caprine', {
      prerelease_mode: 'inherit',
      version_include_regex: '',
      version_exclude_regex: '',
      installed_version: '2.55.0',
      local_target: {
        type: 'macos_app',
        display_name: 'Caprine',
        bundle_id: 'com.sindresorhus.caprine',
        install_path: '/Applications/Caprine.app',
      },
    });

    const repos = [{ full_name: 'sindresorhus/caprine', name: 'caprine' }];
    const { result, rerender } = renderHook(
      ({ account }: { account: string }) => useLocalAppUpdater(account),
      { initialProps: { account: 'acct-first' } },
    );

    await act(async () => {
      const res = await result.current.syncLocalAppsInBackground(
        repos,
        loadReleaseMonitorSnapshot('acct-first').repoRules,
      );
      expect(res?.refreshedRepoKeys).toEqual(['sindresorhus/caprine']);
    });
    expect(scanMock).toHaveBeenCalledTimes(1);
    expect(
      loadReleaseMonitorSnapshot('acct-first').repoRules['sindresorhus/caprine']?.installed_version,
    ).toBe('2.60.0');

    // Switch account within 15-min TTL: reuses cached scan apps and refreshes acct-second once
    rerender({ account: 'acct-second' });
    await act(async () => {
      const res = await result.current.syncLocalAppsInBackground(
        repos,
        loadReleaseMonitorSnapshot('acct-second').repoRules,
      );
      expect(res?.refreshedRepoKeys).toEqual(['sindresorhus/caprine']);
    });
    expect(scanMock).toHaveBeenCalledTimes(1);
    expect(
      loadReleaseMonitorSnapshot('acct-second').repoRules['sindresorhus/caprine']
        ?.installed_version,
    ).toBe('2.60.0');
  });

  it('propagates didScan: false to concurrent waiters when an in-flight scan fails', async () => {
    const scanDeferred: {
      resolve?: (value: { ok: boolean; apps: ElectronLocalAppInfo[] }) => void;
    } = {};
    const scanMock = vi
      .fn<() => Promise<{ ok: boolean; apps: ElectronLocalAppInfo[] }>>()
      .mockResolvedValueOnce({ ok: true, apps: mockApps })
      .mockImplementationOnce(
        () =>
          new Promise<{ ok: boolean; apps: ElectronLocalAppInfo[] }>((resolve) => {
            scanDeferred.resolve = resolve;
          }),
      );
    const probeMock = vi.fn(async () => ({ ok: true, version: '14.2.0' }));

    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: {
        isElectron: true,
        localApps: {
          scan: scanMock,
          probeVersion: probeMock,
          selectPath: vi.fn(),
          applyUpdate: vi.fn(),
          rollback: vi.fn(),
          listBackups: vi.fn(),
          runHook: vi.fn(),
        },
      },
    });

    saveRepoReleaseRule('acct-inflight-fail', 'BurntSushi/ripgrep', {
      prerelease_mode: 'inherit',
      version_include_regex: '',
      version_exclude_regex: '',
      installed_version: '14.0.0',
      local_target: {
        type: 'executable',
        display_name: 'rg',
        install_path: '/usr/local/bin/rg',
      },
    });

    const repos = [{ full_name: 'BurntSushi/ripgrep', name: 'ripgrep' }];
    const { result } = renderHook(() => useLocalAppUpdater('acct-inflight-fail'));

    // First scan succeeds and populates cache + records refreshed scan timestamp
    await act(async () => {
      await result.current.syncLocalAppsInBackground(
        repos,
        loadReleaseMonitorSnapshot('acct-inflight-fail').repoRules,
      );
    });
    expect(probeMock).toHaveBeenCalledTimes(1);

    // Start a forced scan that fails, while a concurrent non-forced sync waits on inFlight
    vi.useFakeTimers();
    vi.advanceTimersByTime(LOCAL_APP_SCAN_CACHE_TTL_MS + 1000);

    let forcedPromise!: Promise<ElectronLocalAppInfo[]>;
    let waiterPromise!: ReturnType<typeof result.current.syncLocalAppsInBackground>;
    act(() => {
      forcedPromise = result.current.scanApps({ force: true });
      waiterPromise = result.current.syncLocalAppsInBackground(
        repos,
        loadReleaseMonitorSnapshot('acct-inflight-fail').repoRules,
      );
    });

    await act(async () => {
      scanDeferred.resolve?.({ ok: false, apps: [] });
      await forcedPromise;
      const waiterRes = await waiterPromise;
      expect(waiterRes?.refreshedRepoKeys).toEqual([]);
    });

    // Waiter must not trigger probeVersion because the in-flight scan failed (didScan: false)
    expect(probeMock).toHaveBeenCalledTimes(1);
  });

  it('re-scans after a rule save instead of refreshing from a stale cached scan that would regress installed_version', async () => {
    const scanMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        apps: [
          {
            type: 'macos_app' as const,
            display_name: 'Caprine',
            bundle_id: 'com.sindresorhus.caprine',
            install_path: '/Applications/Caprine.app',
            version: '2.58.0',
          },
        ],
      })
      .mockResolvedValueOnce({ ok: false, apps: [] });
    const probeMock = vi.fn(async () => ({
      ok: true,
      version: '2.60.0',
      bundleId: 'com.sindresorhus.caprine',
    }));

    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: {
        isElectron: true,
        localApps: {
          scan: scanMock,
          probeVersion: probeMock,
          selectPath: vi.fn(),
          applyUpdate: vi.fn(),
          rollback: vi.fn(),
          listBackups: vi.fn(),
          runHook: vi.fn(),
        },
      },
    });

    const boundTarget = {
      type: 'macos_app' as const,
      display_name: 'Caprine',
      bundle_id: 'com.sindresorhus.caprine',
      install_path: '/Applications/Caprine.app',
    };
    saveRepoReleaseRule('acct-stale-cache', 'sindresorhus/caprine', {
      prerelease_mode: 'inherit',
      version_include_regex: '',
      version_exclude_regex: '',
      installed_version: '2.58.0',
      local_target: boundTarget,
    });

    const repos = [{ full_name: 'sindresorhus/caprine', name: 'caprine' }];
    const { result } = renderHook(() => useLocalAppUpdater('acct-stale-cache'));

    // First scan populates the module-level cache with 2.58.0
    await act(async () => {
      await result.current.syncLocalAppsInBackground(
        repos,
        loadReleaseMonitorSnapshot('acct-stale-cache').repoRules,
      );
    });
    expect(scanMock).toHaveBeenCalledTimes(1);

    // Simulate in-app update: mark installed version 2.60.0 (same flow as handleMarkInstalled)
    act(() => {
      result.current.clearAutoBoundRule('sindresorhus/caprine');
      saveRepoReleaseRule('acct-stale-cache', 'sindresorhus/caprine', {
        prerelease_mode: 'inherit',
        version_include_regex: '',
        version_exclude_regex: '',
        installed_version: '2.60.0',
        local_target: boundTarget,
      });
    });

    // Forced rescan whose scan fails must not reuse cached 2.58.0 and downgrade the version
    await act(async () => {
      await result.current.syncLocalAppsInBackground(
        repos,
        loadReleaseMonitorSnapshot('acct-stale-cache').repoRules,
        { force: true },
      );
    });
    expect(scanMock).toHaveBeenCalledTimes(2);
    expect(probeMock).toHaveBeenCalledTimes(1);
    expect(
      loadReleaseMonitorSnapshot('acct-stale-cache').repoRules['sindresorhus/caprine']
        ?.installed_version,
    ).toBe('2.60.0');
  });

  it('ignores probed versions when the probed bundleId conflicts with the bound macOS target', async () => {
    const scanMock = vi.fn(async () => ({ ok: true, apps: [] as ElectronLocalAppInfo[] }));
    const probeMock = vi.fn(async () => ({
      ok: true,
      version: '9.9.9',
      bundleId: 'com.other.beta',
    }));

    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: {
        isElectron: true,
        localApps: {
          scan: scanMock,
          probeVersion: probeMock,
          selectPath: vi.fn(),
          applyUpdate: vi.fn(),
          rollback: vi.fn(),
          listBackups: vi.fn(),
          runHook: vi.fn(),
        },
      },
    });

    saveRepoReleaseRule('acct-probe-mismatch', 'sindresorhus/caprine', {
      prerelease_mode: 'inherit',
      version_include_regex: '',
      version_exclude_regex: '',
      installed_version: '2.58.0',
      local_target: {
        type: 'macos_app',
        display_name: 'Caprine',
        bundle_id: 'com.sindresorhus.caprine',
        install_path: '/Applications/Caprine.app',
      },
    });

    const repos = [{ full_name: 'sindresorhus/caprine', name: 'caprine' }];
    const { result } = renderHook(() => useLocalAppUpdater('acct-probe-mismatch'));
    await act(async () => {
      await result.current.syncLocalAppsInBackground(
        repos,
        loadReleaseMonitorSnapshot('acct-probe-mismatch').repoRules,
        { force: true },
      );
    });

    expect(probeMock).toHaveBeenCalledTimes(1);
    expect(
      loadReleaseMonitorSnapshot('acct-probe-mismatch').repoRules['sindresorhus/caprine']
        ?.installed_version,
    ).toBe('2.58.0');
  });

  it('exposes scanError when localApps.scan returns an error or throws and clears it on next success', async () => {
    const scanMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        apps: [] as ElectronLocalAppInfo[],
        error: 'Applications directory unreadable',
      })
      .mockRejectedValueOnce(new Error('IPC scan channel timed out'))
      .mockResolvedValueOnce({
        ok: true,
        apps: [
          {
            type: 'macos_app',
            display_name: 'DemoApp',
            version: '1.2.0',
            install_path: '/Applications/DemoApp.app',
          },
        ] as ElectronLocalAppInfo[],
      });

    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: {
        isElectron: true,
        localApps: {
          scan: scanMock,
          probeVersion: vi.fn(),
          selectPath: vi.fn(),
          applyUpdate: vi.fn(),
          rollback: vi.fn(),
          listBackups: vi.fn(),
          runHook: vi.fn(),
        },
      },
    });

    const repos = [{ full_name: 'owner/demo', name: 'demo' }];
    const { result } = renderHook(() => useLocalAppUpdater('acct-scan-err'));

    type SyncResult = Awaited<ReturnType<typeof result.current.syncLocalAppsInBackground>>;
    const results: SyncResult[] = [];
    await act(async () => {
      results.push(await result.current.syncLocalAppsInBackground(repos, {}, { force: true }));
    });
    expect(results[0]?.scanError).toBe('Applications directory unreadable');
    expect(result.current.scanError).toBe('Applications directory unreadable');

    await act(async () => {
      results.push(await result.current.syncLocalAppsInBackground(repos, {}, { force: true }));
    });
    expect(results[1]?.scanError).toBe('IPC scan channel timed out');
    expect(result.current.scanError).toBe('IPC scan channel timed out');

    await act(async () => {
      results.push(await result.current.syncLocalAppsInBackground(repos, {}, { force: true }));
    });
    expect(results[2]?.scanError).toBeNull();
    expect(result.current.scanError).toBeNull();
    expect(result.current.scannedApps).toHaveLength(1);
  });

  it('keeps the latest scanError when a non-forced sync reuses cached apps', async () => {
    const scanMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, apps: mockApps })
      .mockResolvedValueOnce({
        ok: false,
        apps: [] as ElectronLocalAppInfo[],
        error: 'Applications directory unreadable',
      })
      .mockResolvedValueOnce({ ok: true, apps: mockApps });
    installDesktopLocalAppsMock(scanMock);

    const repos = [{ full_name: 'sindresorhus/caprine', name: 'caprine' }];
    const { result } = renderHook(() => useLocalAppUpdater('acct-scan-cache-error'));

    await act(async () => {
      await result.current.syncLocalAppsInBackground(repos, {}, { force: true });
    });
    expect(result.current.scanError).toBeNull();

    await act(async () => {
      await result.current.syncLocalAppsInBackground(repos, {}, { force: true });
    });
    expect(result.current.scanError).toBe('Applications directory unreadable');
    expect(result.current.scannedApps).toHaveLength(2);

    await act(async () => {
      await result.current.syncLocalAppsInBackground(repos, {});
    });
    expect(scanMock).toHaveBeenCalledTimes(2);
    expect(result.current.scanError).toBe('Applications directory unreadable');
    expect(result.current.scannedApps).toHaveLength(2);

    await act(async () => {
      await result.current.syncLocalAppsInBackground(repos, {}, { force: true });
    });
    expect(result.current.scanError).toBeNull();
  });
});
