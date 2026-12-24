import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from './types';
import type { Release, Repository } from '../types';

type StoreState = {
  repositories: Repository[];
  releases: Release[];
};

const mocks = vi.hoisted(() => {
  let state: StoreState = { repositories: [], releases: [] };
  const storeListeners = new Set<(next: StoreState, prev: StoreState) => void>();
  const list = vi.fn();
  const enable = vi.fn();
  const disable = vi.fn();
  const uninstall = vi.fn();
  const pushSnapshot = vi.fn();

  return {
    list,
    enable,
    disable,
    uninstall,
    pushSnapshot,
    setState(partial: Partial<StoreState>) {
      const prev = state;
      state = { ...state, ...partial };
      for (const listener of storeListeners) listener(state, prev);
    },
    resetState(initial: StoreState) {
      state = initial;
      storeListeners.clear();
    },
    useAppStore: {
      getState: () => state,
      subscribe: (listener: (next: StoreState, prev: StoreState) => void) => {
        storeListeners.add(listener);
        return () => storeListeners.delete(listener);
      },
    },
  };
});

vi.mock('../store/useAppStore', () => ({ useAppStore: mocks.useAppStore }));
vi.mock('../services/electronProxy', () => ({ isElectron: () => true }));
vi.mock('../services/logger', () => ({ logger: { warn: vi.fn() } }));
vi.mock('./pluginClient', () => ({
  pluginClient: {
    isSupported: () => true,
    list: mocks.list,
    enable: mocks.enable,
    disable: mocks.disable,
    uninstall: mocks.uninstall,
    installFromDirectory: vi.fn(),
    pushSnapshot: mocks.pushSnapshot,
  },
}));

import { pluginRegistry } from './pluginRegistry';
import { startPluginSnapshotBridge, stopPluginSnapshotBridge } from './pluginSnapshotBridge';

function makeRepo(id: number): Repository {
  return {
    id,
    name: `repo-${id}`,
    full_name: `owner/repo-${id}`,
    description: 'Example repo',
    html_url: `https://github.com/owner/repo-${id}`,
    stargazers_count: 10,
    forks: 1,
    forks_count: 1,
    language: 'TypeScript',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-02T00:00:00Z',
    pushed_at: '2026-01-03T00:00:00Z',
    owner: { login: 'owner', avatar_url: 'https://avatars.githubusercontent.com/u/1' },
    topics: ['electron'],
  };
}

function makeRelease(id: number): Release {
  return {
    id,
    tag_name: `v1.0.${id}`,
    name: `Release ${id}`,
    body: 'Notes',
    published_at: '2026-01-04T00:00:00Z',
    html_url: `https://github.com/owner/repo-1/releases/tag/v1.0.${id}`,
    prerelease: false,
    repository: { id: 1, full_name: 'owner/repo-1', name: 'repo-1' },
    assets: [],
  };
}

function makePlugin(
  id: string,
  permissions: string[],
  overrides: Partial<InstalledPlugin> = {},
): InstalledPlugin {
  return {
    directoryName: id,
    manifest: {
      manifestVersion: 1,
      id,
      name: id,
      version: '1.0.0',
      apiVersion: '1.0',
      permissions,
      contributes: {},
    },
    enabled: true,
    status: 'active',
    grantedPermissions: permissions,
    ...overrides,
  };
}

describe('pluginSnapshotBridge', () => {
  const originalElectronAPI = window.electronAPI;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    stopPluginSnapshotBridge();
    pluginRegistry.resetForTests();
    mocks.resetState({ repositories: [makeRepo(1)], releases: [makeRelease(10)] });
    mocks.list.mockResolvedValue({ plugins: [], invalidPlugins: [] });
    mocks.enable.mockResolvedValue({ success: true });
    mocks.disable.mockResolvedValue({ success: true });
    mocks.uninstall.mockResolvedValue({ success: true });
    mocks.pushSnapshot.mockResolvedValue({
      success: true,
      counts: { repositories: 0, releases: 0 },
    });
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: { plugins: {} },
    });
  });

  afterEach(() => {
    stopPluginSnapshotBridge();
    vi.useRealTimers();
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      writable: true,
      value: originalElectronAPI,
    });
  });

  it('emits zero pushSnapshot IPC calls on startup and store edits when no catalog-reading plugin is active', async () => {
    startPluginSnapshotBridge();
    await pluginRegistry.ensureLoaded();

    mocks.setState({ repositories: [makeRepo(1), makeRepo(2)] });
    mocks.setState({ releases: [makeRelease(10), makeRelease(11)] });
    await vi.advanceTimersByTimeAsync(1000);

    expect(mocks.pushSnapshot).not.toHaveBeenCalled();

    // Non-catalog plugin (e.g. ai:invoke only) must still not trigger snapshot pushes.
    mocks.list.mockResolvedValueOnce({
      plugins: [makePlugin('com.example.ai', ['ai:invoke'])],
      invalidPlugins: [],
    });
    await pluginRegistry.enable('com.example.ai', ['ai:invoke']);
    mocks.setState({ repositories: [makeRepo(3)] });
    await vi.advanceTimersByTimeAsync(1000);

    expect(mocks.pushSnapshot).not.toHaveBeenCalled();
  });

  it('pushes immediately when enabling a repositories:read plugin and sends empty releases', async () => {
    const repo = makeRepo(1);
    const release = makeRelease(10);
    mocks.resetState({ repositories: [repo], releases: [release] });

    startPluginSnapshotBridge();
    await pluginRegistry.ensureLoaded();
    expect(mocks.pushSnapshot).not.toHaveBeenCalled();

    mocks.list.mockResolvedValueOnce({
      plugins: [makePlugin('com.example.repos', ['repositories:read'])],
      invalidPlugins: [],
    });
    await pluginRegistry.enable('com.example.repos', ['repositories:read']);

    expect(mocks.pushSnapshot).toHaveBeenCalledTimes(1);
    expect(mocks.pushSnapshot).toHaveBeenCalledWith({
      repositories: [repo],
      releases: [],
    });

    // Release edits do not trigger IPC when only repositories:read is active.
    mocks.setState({ releases: [makeRelease(11)] });
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.pushSnapshot).toHaveBeenCalledTimes(1);

    // Repository edits debounce by 300ms and push only repositories.
    const nextRepo = makeRepo(2);
    mocks.setState({ repositories: [repo, nextRepo] });
    expect(mocks.pushSnapshot).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(300);
    expect(mocks.pushSnapshot).toHaveBeenCalledTimes(2);
    expect(mocks.pushSnapshot).toHaveBeenLastCalledWith({
      repositories: [repo, nextRepo],
      releases: [],
    });
  });

  it('pushes only releases when only releases:read or downloads:create is active', async () => {
    const repo = makeRepo(1);
    const release = makeRelease(10);
    mocks.resetState({ repositories: [repo], releases: [release] });

    startPluginSnapshotBridge();
    mocks.list.mockResolvedValueOnce({
      plugins: [makePlugin('com.example.releases', ['downloads:create'])],
      invalidPlugins: [],
    });
    await pluginRegistry.enable('com.example.releases', ['downloads:create']);

    expect(mocks.pushSnapshot).toHaveBeenCalledTimes(1);
    expect(mocks.pushSnapshot).toHaveBeenCalledWith({
      repositories: [],
      releases: [release],
    });
  });

  it('clears retained snapshot memory and stops scheduling when the last catalog plugin is disabled', async () => {
    const repo = makeRepo(1);
    mocks.resetState({ repositories: [repo], releases: [] });

    startPluginSnapshotBridge();
    mocks.list.mockResolvedValueOnce({
      plugins: [makePlugin('com.example.repos', ['privateRepositories:read'])],
      invalidPlugins: [],
    });
    await pluginRegistry.enable('com.example.repos', ['privateRepositories:read']);
    expect(mocks.pushSnapshot).toHaveBeenCalledTimes(1);

    // Schedule a debounced store update, then disable before the 300ms timer fires.
    mocks.setState({ repositories: [repo, makeRepo(2)] });
    mocks.list.mockResolvedValueOnce({
      plugins: [
        makePlugin('com.example.repos', ['privateRepositories:read'], {
          enabled: false,
          status: 'disabled',
        }),
      ],
      invalidPlugins: [],
    });
    await pluginRegistry.disable('com.example.repos');

    // Disabling clears main-process retained snapshot once with empty arrays.
    expect(mocks.pushSnapshot).toHaveBeenCalledTimes(2);
    expect(mocks.pushSnapshot).toHaveBeenLastCalledWith({
      repositories: [],
      releases: [],
    });

    // Subsequent store edits and elapsed timers emit no further IPC calls.
    mocks.setState({ repositories: [makeRepo(3)] });
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.pushSnapshot).toHaveBeenCalledTimes(2);
  });
});
