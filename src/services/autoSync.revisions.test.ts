import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repository } from '../types';
import {
  flushAutoSyncBeforeSwitch,
  forceSyncToBackend,
  resetSyncHashes,
  startAutoSync,
  stopAutoSync,
  syncFromBackend,
} from './autoSync';
import { backend, type SyncRevisions } from './backendAdapter';
import { useAppStore } from '../store/useAppStore';

vi.mock('./backendAdapter', () => ({
  backend: {
    isAvailable: true,
    fetchSyncRevisions: vi.fn(),
    fetchRepositories: vi.fn(),
    fetchReleases: vi.fn(),
    fetchAIConfigs: vi.fn(),
    fetchWebDAVConfigs: vi.fn(),
    fetchEmbeddingConfigs: vi.fn(),
    fetchVectorSearchConfig: vi.fn(),
    fetchSettings: vi.fn(),
    syncRepositories: vi.fn().mockResolvedValue(undefined),
    syncReleases: vi.fn().mockResolvedValue(undefined),
    syncAIConfigs: vi.fn().mockResolvedValue(undefined),
    syncWebDAVConfigs: vi.fn().mockResolvedValue(undefined),
    syncEmbeddingConfigs: vi.fn().mockResolvedValue(undefined),
    syncVectorSearchConfig: vi.fn().mockResolvedValue(undefined),
    syncSettings: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('../store/useAppStore', async () => await vi.importActual('../store/useAppStore'));

const createRepository = (id: number, overrides: Partial<Repository> = {}): Repository => ({
  id,
  name: `repo-${id}`,
  full_name: `owner/repo-${id}`,
  description: 'A test repository',
  html_url: `https://github.com/owner/repo-${id}`,
  stargazers_count: 10,
  forks_count: 1,
  forks: 1,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  pushed_at: '2026-01-03T00:00:00.000Z',
  owner: {
    login: 'owner',
    avatar_url: 'https://github.com/avatar.png',
  },
  topics: ['test'],
  ...overrides,
});

const baseRevisions = (overrides: Partial<SyncRevisions> = {}): SyncRevisions => ({
  repos: 1,
  releases: 1,
  ai: 1,
  webdav: 1,
  embedding: 1,
  vectorSearch: 1,
  settings: 1,
  ...overrides,
});

function setVisibilityState(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
}

describe('autoSync per-slice revisions, visibility pause, and dirty-slice pushes', () => {
  let originalState: ReturnType<typeof useAppStore.getState>;
  let unsubscribe: (() => void) | undefined;

  beforeEach(() => {
    originalState = useAppStore.getState();
    vi.clearAllMocks();
    resetSyncHashes();
    setVisibilityState('visible');

    vi.mocked(backend.fetchSyncRevisions).mockResolvedValue({
      status: 'ok',
      revisions: baseRevisions(),
      etag: 'W/"revisions:1-1-1-1-1-1-1"',
    });
    vi.mocked(backend.fetchRepositories).mockResolvedValue({
      repositories: [createRepository(1)],
      total: 1,
    });
    vi.mocked(backend.fetchReleases).mockResolvedValue({ releases: [], total: 0 });
    vi.mocked(backend.fetchAIConfigs).mockResolvedValue([]);
    vi.mocked(backend.fetchWebDAVConfigs).mockResolvedValue([]);
    vi.mocked(backend.fetchEmbeddingConfigs).mockResolvedValue([]);
    vi.mocked(backend.fetchVectorSearchConfig).mockResolvedValue({
      enabled: false,
      workerUrl: '',
      authToken: '',
      embeddingConfigId: '',
      indexMode: 'readme',
      readmeMaxChars: 6000,
    });
    vi.mocked(backend.fetchSettings).mockResolvedValue({});
  });

  afterEach(() => {
    if (unsubscribe) {
      stopAutoSync(unsubscribe);
      unsubscribe = undefined;
    }
    vi.useRealTimers();
    setVisibilityState('visible');
    useAppStore.setState(originalState);
  });

  it('issues only GET /api/sync/revisions on unchanged polls (regression: never fetches /api/repositories)', async () => {
    // First pull bootstraps all 7 slices and caches revisions + manifest ETag.
    await syncFromBackend();
    expect(backend.fetchSyncRevisions).toHaveBeenCalledTimes(1);
    expect(backend.fetchRepositories).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();

    // Subsequent idle poll receives 304 Not Modified from /api/sync/revisions.
    vi.mocked(backend.fetchSyncRevisions).mockResolvedValueOnce({
      status: 'not_modified',
      etag: 'W/"revisions:1-1-1-1-1-1-1"',
    });

    await syncFromBackend();

    expect(backend.fetchSyncRevisions).toHaveBeenCalledWith('W/"revisions:1-1-1-1-1-1-1"');
    expect(backend.fetchRepositories).not.toHaveBeenCalled();
    expect(backend.fetchReleases).not.toHaveBeenCalled();
    expect(backend.fetchAIConfigs).not.toHaveBeenCalled();
    expect(backend.fetchWebDAVConfigs).not.toHaveBeenCalled();
    expect(backend.fetchEmbeddingConfigs).not.toHaveBeenCalled();
    expect(backend.fetchVectorSearchConfig).not.toHaveBeenCalled();
    expect(backend.fetchSettings).not.toHaveBeenCalled();
  });

  it('fetches only the slice whose revision advanced', async () => {
    await syncFromBackend();
    vi.clearAllMocks();

    vi.mocked(backend.fetchSyncRevisions).mockResolvedValueOnce({
      status: 'ok',
      revisions: baseRevisions({ settings: 2 }),
      etag: 'W/"revisions:1-1-1-1-1-1-2"',
    });
    vi.mocked(backend.fetchSettings).mockResolvedValueOnce({
      activeAIConfig: 'ai-remote',
    });

    await syncFromBackend();

    expect(backend.fetchSettings).toHaveBeenCalledTimes(1);
    expect(backend.fetchRepositories).not.toHaveBeenCalled();
    expect(backend.fetchReleases).not.toHaveBeenCalled();
    expect(backend.fetchAIConfigs).not.toHaveBeenCalled();
    expect(backend.fetchWebDAVConfigs).not.toHaveBeenCalled();
    expect(backend.fetchEmbeddingConfigs).not.toHaveBeenCalled();
    expect(backend.fetchVectorSearchConfig).not.toHaveBeenCalled();
    expect(useAppStore.getState().activeAIConfig).toBe('ai-remote');
  });

  it('pauses 5s polling when document is hidden and checks immediately when visible or focused', async () => {
    vi.useFakeTimers();
    await syncFromBackend();
    vi.clearAllMocks();

    vi.mocked(backend.fetchSyncRevisions).mockResolvedValue({
      status: 'not_modified',
      etag: 'W/"revisions:1-1-1-1-1-1-1"',
    });

    unsubscribe = startAutoSync();

    // Visible tab polls after 5s
    await vi.advanceTimersByTimeAsync(5000);
    expect(backend.fetchSyncRevisions).toHaveBeenCalledTimes(1);

    // Move tab to background -> polling pauses completely
    setVisibilityState('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    vi.clearAllMocks();

    await vi.advanceTimersByTimeAsync(20000);
    expect(backend.fetchSyncRevisions).not.toHaveBeenCalled();
    expect(backend.fetchRepositories).not.toHaveBeenCalled();

    // Return tab to visible -> triggers an immediate revision check and resumes interval
    setVisibilityState('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    expect(backend.fetchSyncRevisions).toHaveBeenCalledTimes(1);

    // Window focus also triggers an immediate revision check
    window.dispatchEvent(new Event('focus'));
    await Promise.resolve();
    expect(backend.fetchSyncRevisions).toHaveBeenCalledTimes(2);
  });

  it('pushes only the settings slice on a preference edit (regression: never calls syncRepositories)', async () => {
    vi.useFakeTimers();
    unsubscribe = startAutoSync();
    vi.clearAllMocks();

    useAppStore.setState({ activeAIConfig: 'ai-pref-1' });
    await vi.advanceTimersByTimeAsync(2000);

    expect(backend.syncSettings).toHaveBeenCalledTimes(1);
    expect(backend.syncSettings).toHaveBeenCalledWith(
      expect.objectContaining({ activeAIConfig: 'ai-pref-1' }),
    );
    expect(backend.syncRepositories).not.toHaveBeenCalled();
    expect(backend.syncReleases).not.toHaveBeenCalled();
    expect(backend.syncAIConfigs).not.toHaveBeenCalled();
    expect(backend.syncWebDAVConfigs).not.toHaveBeenCalled();
    expect(backend.syncEmbeddingConfigs).not.toHaveBeenCalled();
    expect(backend.syncVectorSearchConfig).not.toHaveBeenCalled();
  });

  it('pulls all 7 slices on force: true and pushes all 7 slices on forceSyncToBackend({ fullSync: true })', async () => {
    await syncFromBackend();
    vi.clearAllMocks();

    await syncFromBackend({ force: true });

    // Revisions must be snapshotted before slice fetches so a concurrent write
    // cannot be marked as already-seen with stale slice data.
    expect(backend.fetchSyncRevisions).toHaveBeenCalledTimes(1);
    expect(vi.mocked(backend.fetchSyncRevisions).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(backend.fetchRepositories).mock.invocationCallOrder[0],
    );
    expect(backend.fetchRepositories).toHaveBeenCalledTimes(1);
    expect(backend.fetchReleases).toHaveBeenCalledTimes(1);
    expect(backend.fetchAIConfigs).toHaveBeenCalledTimes(1);
    expect(backend.fetchWebDAVConfigs).toHaveBeenCalledTimes(1);
    expect(backend.fetchEmbeddingConfigs).toHaveBeenCalledTimes(1);
    expect(backend.fetchVectorSearchConfig).toHaveBeenCalledTimes(1);
    expect(backend.fetchSettings).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();
    await forceSyncToBackend({ fullSync: true });

    expect(backend.syncRepositories).toHaveBeenCalledTimes(1);
    expect(backend.syncReleases).toHaveBeenCalledTimes(1);
    expect(backend.syncAIConfigs).toHaveBeenCalledTimes(1);
    expect(backend.syncWebDAVConfigs).toHaveBeenCalledTimes(1);
    expect(backend.syncEmbeddingConfigs).toHaveBeenCalledTimes(1);
    expect(backend.syncVectorSearchConfig).toHaveBeenCalledTimes(1);
    expect(backend.syncSettings).toHaveBeenCalledTimes(1);
  });

  it('flushes an in-flight push before profile switch without falling back to a full push', async () => {
    vi.useFakeTimers();
    let resolveSettings!: () => void;
    const settingsPush = new Promise<void>((resolve) => {
      resolveSettings = resolve;
    });
    vi.mocked(backend.syncSettings).mockReturnValueOnce(settingsPush);

    unsubscribe = startAutoSync();
    useAppStore.setState({ activeAIConfig: 'ai-before-switch' });
    await vi.advanceTimersByTimeAsync(2000);
    expect(backend.syncSettings).toHaveBeenCalledTimes(1);

    let flushed = false;
    const flushPromise = flushAutoSyncBeforeSwitch(1000).then(() => {
      flushed = true;
    });
    await Promise.resolve();
    expect(flushed).toBe(false);

    resolveSettings();
    await flushPromise;

    expect(backend.syncSettings).toHaveBeenCalledTimes(1);
    expect(backend.syncRepositories).not.toHaveBeenCalled();
    expect(backend.syncReleases).not.toHaveBeenCalled();
    expect(backend.syncAIConfigs).not.toHaveBeenCalled();
    expect(backend.syncWebDAVConfigs).not.toHaveBeenCalled();
    expect(backend.syncEmbeddingConfigs).not.toHaveBeenCalled();
    expect(backend.syncVectorSearchConfig).not.toHaveBeenCalled();
  });

  it('falls back cleanly to the 7-endpoint pull path when /api/sync/revisions returns 404 (unsupported)', async () => {
    vi.mocked(backend.fetchSyncRevisions).mockResolvedValueOnce({ status: 'unsupported' });

    await syncFromBackend();

    expect(backend.fetchSyncRevisions).toHaveBeenCalledTimes(1);
    expect(backend.fetchRepositories).toHaveBeenCalledTimes(1);
    expect(backend.fetchReleases).toHaveBeenCalledTimes(1);
    expect(backend.fetchSettings).toHaveBeenCalledTimes(1);

    // Next poll remembers the server is older and skips /api/sync/revisions
    vi.clearAllMocks();
    await syncFromBackend();
    expect(backend.fetchSyncRevisions).not.toHaveBeenCalled();
    expect(backend.fetchRepositories).toHaveBeenCalledTimes(1);
  });
});
