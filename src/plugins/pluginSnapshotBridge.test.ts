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
  const patchSnapshot = vi.fn();
  const supportsPatchSnapshot = vi.fn(() => true);

  return {
    list,
    enable,
    disable,
    uninstall,
    pushSnapshot,
    patchSnapshot,
    supportsPatchSnapshot,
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
    patchSnapshot: mocks.patchSnapshot,
    supportsPatchSnapshot: mocks.supportsPatchSnapshot,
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
    mocks.patchSnapshot.mockResolvedValue({
      success: true,
      counts: { repositories: 0, releases: 0 },
    });
    mocks.supportsPatchSnapshot.mockReturnValue(true);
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
    expect(mocks.patchSnapshot).not.toHaveBeenCalled();

    // Non-catalog plugin (e.g. ai:invoke only) must still not trigger snapshot pushes.
    mocks.list.mockResolvedValueOnce({
      plugins: [makePlugin('com.example.ai', ['ai:invoke'])],
      invalidPlugins: [],
    });
    await pluginRegistry.enable('com.example.ai', ['ai:invoke']);
    mocks.setState({ repositories: [makeRepo(3)] });
    await vi.advanceTimersByTimeAsync(1000);

    expect(mocks.pushSnapshot).not.toHaveBeenCalled();
    expect(mocks.patchSnapshot).not.toHaveBeenCalled();
  });

  it('pushes projected initial snapshot and patches only changed repositories incrementally', async () => {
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
    const initialPayload = mocks.pushSnapshot.mock.calls[0][0];
    expect(initialPayload.releases).toEqual([]);
    expect(initialPayload.repositories).toHaveLength(1);
    expect(initialPayload.repositories[0]).toMatchObject({
      id: 1,
      full_name: 'owner/repo-1',
      owner: { login: 'owner' },
    });
    expect('avatar_url' in initialPayload.repositories[0].owner).toBe(false);

    // Release edits do not trigger IPC when only repositories:read is active.
    mocks.setState({ releases: [makeRelease(11)] });
    await vi.advanceTimersByTimeAsync(1000);
    expect(mocks.pushSnapshot).toHaveBeenCalledTimes(1);
    expect(mocks.patchSnapshot).not.toHaveBeenCalled();

    // Repository edits debounce by 300ms and send incremental patch with only the new repo.
    const nextRepo = makeRepo(2);
    mocks.setState({ repositories: [repo, nextRepo] });
    expect(mocks.patchSnapshot).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300);
    expect(mocks.pushSnapshot).toHaveBeenCalledTimes(1);
    expect(mocks.patchSnapshot).toHaveBeenCalledTimes(1);
    expect(mocks.patchSnapshot.mock.calls[0][0]).toEqual({
      upsertRepositories: [expect.objectContaining({ id: 2, full_name: 'owner/repo-2' })],
    });
  });

  it('emits zero IPC when only non-plugin fields (ai_summary, custom_notes, custom_tags, release.is_read) change', async () => {
    const repo = makeRepo(1);
    const release = makeRelease(10);
    mocks.resetState({ repositories: [repo], releases: [release] });

    startPluginSnapshotBridge();
    mocks.list.mockResolvedValueOnce({
      plugins: [makePlugin('com.example.all', ['repositories:read', 'releases:read'])],
      invalidPlugins: [],
    });
    await pluginRegistry.enable('com.example.all', ['repositories:read', 'releases:read']);
    expect(mocks.pushSnapshot).toHaveBeenCalledTimes(1);

    mocks.setState({
      repositories: [
        {
          ...repo,
          ai_summary: 'AI generated summary',
          custom_notes: 'Personal notes',
          custom_tags: ['favorite'],
        },
      ],
      releases: [
        {
          ...release,
          is_read: true,
        },
      ],
    });
    await vi.advanceTimersByTimeAsync(1000);

    expect(mocks.pushSnapshot).toHaveBeenCalledTimes(1);
    expect(mocks.patchSnapshot).not.toHaveBeenCalled();
  });

  it('falls back to full pushSnapshot when main process responds with needsFullSync or patchSnapshot is unsupported', async () => {
    const repo = makeRepo(1);
    mocks.resetState({ repositories: [repo], releases: [] });

    startPluginSnapshotBridge();
    mocks.list.mockResolvedValueOnce({
      plugins: [makePlugin('com.example.repos', ['repositories:read'])],
      invalidPlugins: [],
    });
    await pluginRegistry.enable('com.example.repos', ['repositories:read']);
    expect(mocks.pushSnapshot).toHaveBeenCalledTimes(1);

    mocks.patchSnapshot.mockResolvedValueOnce({
      success: false,
      needsFullSync: true,
      error: { code: 'PLUGIN_SNAPSHOT_NOT_INITIALIZED', message: 'Not initialized' },
    });

    const repo2 = makeRepo(2);
    mocks.setState({ repositories: [repo, repo2] });
    await vi.advanceTimersByTimeAsync(300);

    expect(mocks.patchSnapshot).toHaveBeenCalledTimes(1);
    expect(mocks.pushSnapshot).toHaveBeenCalledTimes(2);
    expect(mocks.pushSnapshot.mock.calls[1][0].repositories).toHaveLength(2);

    // When preload does not expose patchSnapshot, fall back to pushSnapshot directly.
    mocks.supportsPatchSnapshot.mockReturnValue(false);
    mocks.setState({ repositories: [repo, repo2, makeRepo(3)] });
    await vi.advanceTimersByTimeAsync(300);
    expect(mocks.patchSnapshot).toHaveBeenCalledTimes(1);
    expect(mocks.pushSnapshot).toHaveBeenCalledTimes(3);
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
      releases: [expect.objectContaining({ id: 10, tag_name: 'v1.0.10' })],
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
