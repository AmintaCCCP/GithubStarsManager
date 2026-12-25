import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Release, Repository } from '../types';
import {
  flushAutoSyncBeforeSwitch,
  forceSyncToBackend,
  resetSyncHashes,
  startAutoSync,
  stopAutoSync,
  syncFromBackend,
  syncToBackend,
} from './autoSync';
import { backend } from './backendAdapter';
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
    deleteRepository: vi.fn().mockResolvedValue(undefined),
    deleteRepositories: vi.fn().mockResolvedValue({ status: 'ok' }),
    syncReleases: vi.fn().mockResolvedValue(undefined),
    updateReleaseReadStatus: vi.fn().mockResolvedValue(true),
    updateReleasesReadStatus: vi.fn().mockResolvedValue({ status: 'ok', missingIds: [] }),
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
  description: `Description ${id}`,
  html_url: `https://github.com/owner/repo-${id}`,
  stargazers_count: id * 10,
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

const createRelease = (id: number, repoId: number, overrides: Partial<Release> = {}): Release => ({
  id,
  tag_name: `v1.0.${id}`,
  name: `Release ${id}`,
  body: `Notes ${id}`,
  published_at: '2026-01-01T00:00:00.000Z',
  html_url: `https://github.com/owner/repo-${repoId}/releases/tag/v1.0.${id}`,
  assets: [],
  repository: {
    id: repoId,
    full_name: `owner/repo-${repoId}`,
    name: `repo-${repoId}`,
  },
  is_read: false,
  ...overrides,
});

describe('autoSync incremental dirty-item delta sync', () => {
  let originalState: ReturnType<typeof useAppStore.getState>;
  let unsubscribe: (() => void) | undefined;

  beforeEach(() => {
    originalState = useAppStore.getState();
    vi.clearAllMocks();
    resetSyncHashes();

    vi.mocked(backend.syncRepositories).mockResolvedValue(undefined);
    vi.mocked(backend.deleteRepository).mockResolvedValue(undefined);
    vi.mocked(backend.deleteRepositories).mockResolvedValue({ status: 'ok' });
    vi.mocked(backend.syncReleases).mockResolvedValue(undefined);
    vi.mocked(backend.updateReleaseReadStatus).mockResolvedValue(true);
    vi.mocked(backend.updateReleasesReadStatus).mockResolvedValue({ status: 'ok', missingIds: [] });
    vi.mocked(backend.fetchSyncRevisions).mockResolvedValue({ status: 'unsupported' });
    vi.mocked(backend.fetchRepositories).mockResolvedValue({ repositories: [], total: 0 });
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
    useAppStore.setState(originalState);
  });

  it('sends only the modified repository with isFullSync: false on updateRepository', async () => {
    vi.useFakeTimers();
    const repos = [createRepository(1), createRepository(2), createRepository(3)];
    useAppStore.setState({ repositories: repos, releases: [] });

    unsubscribe = startAutoSync();
    vi.clearAllMocks();

    const edited = { ...repos[1], custom_description: 'Edited note', custom_tags: ['featured'] };
    useAppStore.getState().updateRepository(edited);

    await vi.advanceTimersByTimeAsync(2000);

    expect(backend.syncRepositories).toHaveBeenCalledTimes(1);
    expect(backend.syncRepositories).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          id: 2,
          custom_description: 'Edited note',
          custom_tags: ['featured'],
        }),
      ],
      { isFullSync: false },
    );
    expect(backend.deleteRepository).not.toHaveBeenCalled();
    expect(backend.syncReleases).not.toHaveBeenCalled();
  });

  it('routes is_read-only release toggles through PATCH /api/releases/:id instead of full syncReleases', async () => {
    vi.useFakeTimers();
    const releases = [createRelease(10, 1), createRelease(20, 2), createRelease(30, 3)];
    useAppStore.setState({ repositories: [createRepository(1)], releases });

    unsubscribe = startAutoSync();
    vi.clearAllMocks();

    useAppStore.setState((state) => ({
      releases: state.releases.map((r) => (r.id === 20 ? { ...r, is_read: true } : r)),
    }));

    await vi.advanceTimersByTimeAsync(2000);

    expect(backend.updateReleaseReadStatus).toHaveBeenCalledTimes(1);
    expect(backend.updateReleaseReadStatus).toHaveBeenCalledWith(20, true);
    expect(backend.syncReleases).not.toHaveBeenCalled();
    expect(backend.syncRepositories).not.toHaveBeenCalled();
  });

  it('falls back to single-item PUT /api/releases when PATCH /api/releases/:id returns 404 (false)', async () => {
    vi.useFakeTimers();
    const releases = [createRelease(10, 1), createRelease(20, 2)];
    useAppStore.setState({ repositories: [createRepository(1)], releases });
    vi.mocked(backend.updateReleaseReadStatus).mockResolvedValueOnce(false);

    unsubscribe = startAutoSync();
    vi.clearAllMocks();

    useAppStore.setState((state) => ({
      releases: state.releases.map((r) => (r.id === 20 ? { ...r, is_read: true } : r)),
    }));

    await vi.advanceTimersByTimeAsync(2000);

    expect(backend.updateReleaseReadStatus).toHaveBeenCalledWith(20, true);
    expect(backend.syncReleases).toHaveBeenCalledTimes(1);
    expect(backend.syncReleases).toHaveBeenCalledWith([
      expect.objectContaining({ id: 20, is_read: true }),
    ]);
  });

  it('sends only the changed release via PUT /api/releases on metadata or asset-read edits', async () => {
    vi.useFakeTimers();
    const releases = [
      createRelease(10, 1, { updated_asset_ids: [100] }),
      createRelease(20, 2),
      createRelease(30, 3),
    ];
    useAppStore.setState({ repositories: [createRepository(1)], releases });

    unsubscribe = startAutoSync();
    vi.clearAllMocks();

    useAppStore.getState().markAssetAsRead(100);

    await vi.advanceTimersByTimeAsync(2000);

    expect(backend.updateReleaseReadStatus).not.toHaveBeenCalled();
    expect(backend.syncReleases).toHaveBeenCalledTimes(1);
    expect(backend.syncReleases).toHaveBeenCalledWith([
      expect.objectContaining({ id: 10, updated_asset_ids: [] }),
    ]);
  });

  it('deletes a single unstarred repository via DELETE /api/repositories/:id without uploading remaining repos or releases', async () => {
    vi.useFakeTimers();
    const repos = [createRepository(1), createRepository(2), createRepository(3)];
    const releases = [createRelease(10, 1), createRelease(20, 2), createRelease(30, 3)];
    useAppStore.setState({ repositories: repos, releases });

    unsubscribe = startAutoSync();
    vi.clearAllMocks();

    useAppStore.getState().deleteRepository(2);

    await vi.advanceTimersByTimeAsync(2000);

    expect(backend.deleteRepository).toHaveBeenCalledTimes(1);
    expect(backend.deleteRepository).toHaveBeenCalledWith(2);
    expect(backend.syncRepositories).not.toHaveBeenCalled();
    expect(backend.syncReleases).not.toHaveBeenCalled();
  });

  it('re-queues failed incremental repo edits/deletes, blocks background polls, and retries cleanly', async () => {
    vi.useFakeTimers();
    const repos = [createRepository(1), createRepository(2), createRepository(3)];
    useAppStore.setState({ repositories: repos, releases: [] });

    unsubscribe = startAutoSync();
    vi.clearAllMocks();

    // Edit repo 1 and delete repo 3
    useAppStore
      .getState()
      .updateRepository({ ...repos[0], custom_description: 'Pending local edit' });
    useAppStore.getState().deleteRepository(3);

    vi.mocked(backend.syncRepositories).mockRejectedValueOnce(new Error('network down'));
    await vi.advanceTimersByTimeAsync(2000);

    expect(backend.syncRepositories).toHaveBeenCalledTimes(1);
    expect(backend.syncRepositories).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 1, custom_description: 'Pending local edit' })],
      { isFullSync: false },
    );

    // Background poll must NOT overwrite pending local edits while dirty/deleted IDs are queued
    vi.mocked(backend.fetchRepositories).mockResolvedValue({
      repositories: [
        createRepository(1, { custom_description: 'Stale remote' }),
        createRepository(2),
        createRepository(3),
      ],
      total: 3,
    });
    await syncFromBackend();
    expect(backend.fetchRepositories).not.toHaveBeenCalled();
    expect(useAppStore.getState().repositories.find((r) => r.id === 1)?.custom_description).toBe(
      'Pending local edit',
    );
    expect(useAppStore.getState().repositories.find((r) => r.id === 3)).toBeUndefined();

    // Subsequent retry pushes only the retained dirty repo 1 and deleted repo 3
    vi.mocked(backend.syncRepositories).mockResolvedValueOnce(undefined);
    const ok = await syncToBackend();
    expect(ok).toBe(true);
    expect(backend.syncRepositories).toHaveBeenCalledTimes(2);
    expect(backend.syncRepositories).toHaveBeenLastCalledWith(
      [expect.objectContaining({ id: 1, custom_description: 'Pending local edit' })],
      { isFullSync: false },
    );
    expect(backend.deleteRepository).toHaveBeenCalledTimes(1);
    expect(backend.deleteRepository).toHaveBeenCalledWith(3);
  });

  it('re-queues failed incremental release read updates and retries cleanly', async () => {
    vi.useFakeTimers();
    const releases = [createRelease(10, 1), createRelease(20, 2)];
    useAppStore.setState({ repositories: [createRepository(1)], releases });

    unsubscribe = startAutoSync();
    vi.clearAllMocks();

    useAppStore.setState((state) => ({
      releases: state.releases.map((r) => (r.id === 10 ? { ...r, is_read: true } : r)),
    }));

    vi.mocked(backend.updateReleaseReadStatus).mockRejectedValueOnce(new Error('server 503'));
    await vi.advanceTimersByTimeAsync(2000);
    expect(backend.updateReleaseReadStatus).toHaveBeenCalledTimes(1);

    // Background poll is blocked while release delta is pending
    await syncFromBackend();
    expect(backend.fetchReleases).not.toHaveBeenCalled();

    // Retry succeeds with the same single release PATCH
    vi.mocked(backend.updateReleaseReadStatus).mockResolvedValueOnce(true);
    const ok = await syncToBackend();
    expect(ok).toBe(true);
    expect(backend.updateReleaseReadStatus).toHaveBeenCalledTimes(2);
    expect(backend.updateReleaseReadStatus).toHaveBeenLastCalledWith(10, true);
    expect(backend.syncReleases).not.toHaveBeenCalled();
  });

  it('flushes only tracked incremental repo edits on default forceSyncToBackend()', async () => {
    const repos = [createRepository(1), createRepository(2)];
    const releases = [createRelease(10, 1), createRelease(20, 2)];
    useAppStore.setState({ repositories: repos, releases });

    unsubscribe = startAutoSync();
    vi.clearAllMocks();

    useAppStore.getState().updateRepository({ ...repos[0], custom_description: 'Edited' });
    await forceSyncToBackend();

    expect(backend.syncRepositories).toHaveBeenCalledTimes(1);
    expect(backend.syncRepositories).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 1, custom_description: 'Edited' })],
      { isFullSync: false },
    );
    expect(backend.syncReleases).not.toHaveBeenCalled();
    expect(backend.syncAIConfigs).not.toHaveBeenCalled();
    expect(backend.syncWebDAVConfigs).not.toHaveBeenCalled();
    expect(backend.syncEmbeddingConfigs).not.toHaveBeenCalled();
    expect(backend.syncVectorSearchConfig).not.toHaveBeenCalled();
    expect(backend.syncSettings).not.toHaveBeenCalled();
  });

  it('deletes only the unstarred repository on default forceSyncToBackend()', async () => {
    const repos = [createRepository(1), createRepository(2)];
    const releases = [createRelease(10, 1)];
    useAppStore.setState({ repositories: repos, releases });

    unsubscribe = startAutoSync();
    vi.clearAllMocks();

    useAppStore.getState().deleteRepository(1);
    await forceSyncToBackend();

    expect(backend.deleteRepository).toHaveBeenCalledTimes(1);
    expect(backend.deleteRepository).toHaveBeenCalledWith(1);
    expect(backend.syncRepositories).not.toHaveBeenCalled();
    expect(backend.syncReleases).not.toHaveBeenCalled();
  });

  it('skips backend writes when forceSyncToBackend() is called with no pending local changes', async () => {
    const repos = [createRepository(1), createRepository(2)];
    const releases = [createRelease(10, 1)];
    useAppStore.setState({ repositories: repos, releases });

    unsubscribe = startAutoSync();
    vi.clearAllMocks();

    await forceSyncToBackend();

    expect(backend.syncRepositories).not.toHaveBeenCalled();
    expect(backend.syncReleases).not.toHaveBeenCalled();
    expect(backend.syncAIConfigs).not.toHaveBeenCalled();
    expect(backend.syncWebDAVConfigs).not.toHaveBeenCalled();
    expect(backend.syncEmbeddingConfigs).not.toHaveBeenCalled();
    expect(backend.syncVectorSearchConfig).not.toHaveBeenCalled();
    expect(backend.syncSettings).not.toHaveBeenCalled();
  });

  it('pushes all 7 slices and full collections when forceSyncToBackend({ fullSync: true }) is called', async () => {
    const repos = [createRepository(1), createRepository(2)];
    const releases = [createRelease(10, 1), createRelease(20, 2)];
    useAppStore.setState({ repositories: repos, releases });

    unsubscribe = startAutoSync();
    vi.clearAllMocks();

    useAppStore.getState().updateRepository({ ...repos[0], custom_description: 'Edited' });
    await forceSyncToBackend({ fullSync: true });

    expect(backend.syncRepositories).toHaveBeenCalledTimes(1);
    expect(backend.syncRepositories).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ id: 1, custom_description: 'Edited' }),
        expect.objectContaining({ id: 2 }),
      ]),
    );
    expect(backend.syncReleases).toHaveBeenCalledTimes(1);
    expect(backend.syncReleases).toHaveBeenCalledWith(releases);
    expect(backend.syncAIConfigs).toHaveBeenCalledTimes(1);
    expect(backend.syncWebDAVConfigs).toHaveBeenCalledTimes(1);
    expect(backend.syncEmbeddingConfigs).toHaveBeenCalledTimes(1);
    expect(backend.syncVectorSearchConfig).toHaveBeenCalledTimes(1);
    expect(backend.syncSettings).toHaveBeenCalledTimes(1);
  });

  it('flushes pending incremental edits before profile switch without dropping dirty IDs', async () => {
    vi.useFakeTimers();
    const repos = [createRepository(1), createRepository(2)];
    useAppStore.setState({ repositories: repos, releases: [] });

    unsubscribe = startAutoSync();
    vi.clearAllMocks();

    useAppStore.getState().updateRepository({ ...repos[1], custom_description: 'Before switch' });
    await flushAutoSyncBeforeSwitch(1000);

    expect(backend.syncRepositories).toHaveBeenCalledTimes(1);
    expect(backend.syncRepositories).toHaveBeenCalledWith(
      [expect.objectContaining({ id: 2, custom_description: 'Before switch' })],
      { isFullSync: false },
    );
  });

  it('batches 20 repository deletes into 1 deleteRepositories call without calling deleteRepository', async () => {
    vi.useFakeTimers();
    const repos = Array.from({ length: 25 }, (_, i) => createRepository(i + 1));
    useAppStore.setState({ repositories: repos, releases: [] });

    unsubscribe = startAutoSync();
    vi.clearAllMocks();

    useAppStore.setState((state) => ({
      repositories: state.repositories.filter((r) => r.id > 20),
    }));

    await vi.advanceTimersByTimeAsync(2000);

    expect(backend.deleteRepositories).toHaveBeenCalledTimes(1);
    const calledIds = vi.mocked(backend.deleteRepositories).mock.calls[0][0];
    expect(calledIds).toHaveLength(20);
    expect([...calledIds].sort((a, b) => a - b)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 1),
    );
    expect(backend.deleteRepository).not.toHaveBeenCalled();
    expect(backend.syncRepositories).not.toHaveBeenCalled();
  });

  it('batches 20 release read updates into 1 updateReleasesReadStatus call and upserts only missing IDs', async () => {
    vi.useFakeTimers();
    const releases = Array.from({ length: 25 }, (_, i) =>
      createRelease(i + 1, 1, { is_read: false }),
    );
    useAppStore.setState({ repositories: [createRepository(1)], releases });
    vi.mocked(backend.updateReleasesReadStatus).mockResolvedValueOnce({
      status: 'ok',
      missingIds: [3, 17],
    });

    unsubscribe = startAutoSync();
    vi.clearAllMocks();

    useAppStore.setState((state) => ({
      releases: state.releases.map((r) => (r.id <= 20 ? { ...r, is_read: true } : r)),
    }));

    await vi.advanceTimersByTimeAsync(2000);

    expect(backend.updateReleasesReadStatus).toHaveBeenCalledTimes(1);
    const updates = vi.mocked(backend.updateReleasesReadStatus).mock.calls[0][0];
    expect(updates).toHaveLength(20);
    expect(updates.every((u) => u.is_read === true)).toBe(true);
    expect(backend.updateReleaseReadStatus).not.toHaveBeenCalled();

    // Only missing IDs are upserted via syncReleases
    expect(backend.syncReleases).toHaveBeenCalledTimes(1);
    expect(backend.syncReleases).toHaveBeenCalledWith([
      expect.objectContaining({ id: 3, is_read: true }),
      expect.objectContaining({ id: 17, is_read: true }),
    ]);
  });

  it('falls back to single-item deleteRepository when deleteRepositories returns 404 (unsupported)', async () => {
    vi.useFakeTimers();
    const repos = [
      createRepository(1),
      createRepository(2),
      createRepository(3),
      createRepository(4),
    ];
    useAppStore.setState({ repositories: repos, releases: [] });
    vi.mocked(backend.deleteRepositories).mockResolvedValueOnce({ status: 'unsupported' });

    unsubscribe = startAutoSync();
    vi.clearAllMocks();

    useAppStore.getState().deleteRepository(1);
    useAppStore.getState().deleteRepository(2);
    useAppStore.getState().deleteRepository(3);

    await vi.advanceTimersByTimeAsync(2000);

    expect(backend.deleteRepositories).toHaveBeenCalledTimes(1);
    expect(backend.deleteRepository).toHaveBeenCalledTimes(3);
    expect(
      vi
        .mocked(backend.deleteRepository)
        .mock.calls.map((c) => c[0])
        .sort((a, b) => a - b),
    ).toEqual([1, 2, 3]);
  });

  it('falls back to single-item updateReleaseReadStatus when updateReleasesReadStatus returns 404 (unsupported)', async () => {
    vi.useFakeTimers();
    const releases = [createRelease(10, 1), createRelease(20, 1), createRelease(30, 1)];
    useAppStore.setState({ repositories: [createRepository(1)], releases });
    vi.mocked(backend.updateReleasesReadStatus).mockResolvedValueOnce({ status: 'unsupported' });
    vi.mocked(backend.updateReleaseReadStatus)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);

    unsubscribe = startAutoSync();
    vi.clearAllMocks();

    useAppStore.setState((state) => ({
      releases: state.releases.map((r) =>
        r.id === 10 || r.id === 20 ? { ...r, is_read: true } : r,
      ),
    }));

    await vi.advanceTimersByTimeAsync(2000);

    expect(backend.updateReleasesReadStatus).toHaveBeenCalledTimes(1);
    expect(backend.updateReleaseReadStatus).toHaveBeenCalledTimes(2);
    expect(backend.updateReleaseReadStatus).toHaveBeenNthCalledWith(1, 10, true);
    expect(backend.updateReleaseReadStatus).toHaveBeenNthCalledWith(2, 20, true);
    expect(backend.syncReleases).toHaveBeenCalledTimes(1);
    expect(backend.syncReleases).toHaveBeenCalledWith([
      expect.objectContaining({ id: 20, is_read: true }),
    ]);
  });

  it('re-queues batch delete and batch release read failures for clean retry', async () => {
    vi.useFakeTimers();
    const repos = [createRepository(1), createRepository(2), createRepository(3)];
    const releases = [createRelease(10, 3), createRelease(20, 3)];
    useAppStore.setState({ repositories: repos, releases });

    unsubscribe = startAutoSync();
    vi.clearAllMocks();

    useAppStore.getState().deleteRepository(1);
    useAppStore.getState().deleteRepository(2);
    useAppStore.setState((state) => ({
      releases: state.releases.map((r) => ({ ...r, is_read: true })),
    }));

    vi.mocked(backend.deleteRepositories).mockRejectedValueOnce(new Error('503 delete'));
    vi.mocked(backend.updateReleasesReadStatus).mockRejectedValueOnce(new Error('503 releases'));

    await vi.advanceTimersByTimeAsync(2000);
    expect(backend.deleteRepositories).toHaveBeenCalledTimes(1);
    expect(backend.updateReleasesReadStatus).toHaveBeenCalledTimes(1);

    // Retry succeeds with the re-queued snapshots
    vi.mocked(backend.deleteRepositories).mockResolvedValueOnce({ status: 'ok' });
    vi.mocked(backend.updateReleasesReadStatus).mockResolvedValueOnce({
      status: 'ok',
      missingIds: [],
    });

    const ok = await syncToBackend();
    expect(ok).toBe(true);
    expect(backend.deleteRepositories).toHaveBeenCalledTimes(2);
    expect(backend.updateReleasesReadStatus).toHaveBeenCalledTimes(2);
  });

  it('benchmark: batch endpoints reduce 20 repo deletes + 20 release read updates from 40 requests to 2 with >= 10x speedup', async () => {
    const PER_REQUEST_LATENCY_MS = 25;
    const waitLatency = () =>
      new Promise<void>((resolve) => setTimeout(resolve, PER_REQUEST_LATENCY_MS));

    // Baseline ("before"): serial single-item calls (20 deletes + 20 release read updates = 40 requests)
    const reposBefore = Array.from({ length: 25 }, (_, i) => createRepository(i + 1));
    const releasesBefore = Array.from({ length: 25 }, (_, i) =>
      createRelease(i + 1, 25, { is_read: false }),
    );
    useAppStore.setState({ repositories: reposBefore, releases: releasesBefore });

    const savedDeleteBatch = backend.deleteRepositories;
    const savedReleaseBatch = backend.updateReleasesReadStatus;
    let beforeRequests = 0;
    let beforeElapsedMs = 0;

    try {
      (backend as unknown as Record<string, unknown>).deleteRepositories = undefined;
      (backend as unknown as Record<string, unknown>).updateReleasesReadStatus = undefined;

      vi.mocked(backend.deleteRepository).mockImplementation(async () => {
        beforeRequests++;
        await waitLatency();
      });
      vi.mocked(backend.updateReleaseReadStatus).mockImplementation(async () => {
        beforeRequests++;
        await waitLatency();
        return true;
      });

      unsubscribe = startAutoSync();
      useAppStore.setState((state) => ({
        repositories: state.repositories.filter((r) => r.id > 20),
        releases: state.releases.map((r) => (r.id <= 20 ? { ...r, is_read: true } : r)),
      }));

      const beforeStart = performance.now();
      const beforeOk = await syncToBackend();
      beforeElapsedMs = performance.now() - beforeStart;
      expect(beforeOk).toBe(true);
      stopAutoSync(unsubscribe);
      unsubscribe = undefined;
    } finally {
      (backend as unknown as Record<string, unknown>).deleteRepositories = savedDeleteBatch;
      (backend as unknown as Record<string, unknown>).updateReleasesReadStatus = savedReleaseBatch;
    }

    // Optimized ("after"): transactional batch endpoints (1 repo batch delete + 1 release batch read = 2 requests)
    resetSyncHashes();
    const reposAfter = Array.from({ length: 25 }, (_, i) => createRepository(i + 1));
    const releasesAfter = Array.from({ length: 25 }, (_, i) =>
      createRelease(i + 1, 25, { is_read: false }),
    );
    useAppStore.setState({ repositories: reposAfter, releases: releasesAfter });

    let afterRequests = 0;
    vi.mocked(backend.deleteRepositories).mockImplementation(async () => {
      afterRequests++;
      await waitLatency();
      return { status: 'ok' };
    });
    vi.mocked(backend.updateReleasesReadStatus).mockImplementation(async () => {
      afterRequests++;
      await waitLatency();
      return { status: 'ok', missingIds: [] };
    });

    unsubscribe = startAutoSync();
    useAppStore.setState((state) => ({
      repositories: state.repositories.filter((r) => r.id > 20),
      releases: state.releases.map((r) => (r.id <= 20 ? { ...r, is_read: true } : r)),
    }));

    const afterStart = performance.now();
    const afterOk = await syncToBackend();
    const afterElapsedMs = performance.now() - afterStart;
    expect(afterOk).toBe(true);

    expect(beforeRequests).toBe(40);
    expect(afterRequests).toBe(2);
    expect(beforeElapsedMs / Math.max(afterElapsedMs, 1)).toBeGreaterThanOrEqual(10);
  });
});

describe('BackendAdapter incremental HTTP contracts', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  async function createConnectedAdapter(fetchImpl: typeof fetch) {
    globalThis.fetch = fetchImpl;
    const actual = await vi.importActual<typeof import('./backendAdapter')>('./backendAdapter');
    const adapter = Object.create(Object.getPrototypeOf(actual.backend)) as typeof actual.backend;
    (adapter as unknown as { _backendUrl: string; _apiSecret: string | null })._backendUrl =
      'http://localhost:3000/api';
    (adapter as unknown as { _backendUrl: string; _apiSecret: string | null })._apiSecret = null;
    return adapter;
  }

  it('defaults syncRepositories to isFullSync: true and sends isFullSync: false when requested', async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    const adapter = await createConnectedAdapter(
      vi.fn(async (input, init) => {
        calls.push({ url: String(input), method: init?.method, body: String(init?.body ?? '') });
        return new Response(JSON.stringify({ upserted: 1 }), { status: 200 });
      }) as unknown as typeof fetch,
    );

    const repo = createRepository(1);
    await adapter.syncRepositories([repo]);
    await adapter.syncRepositories([repo], { isFullSync: false });

    expect(calls).toHaveLength(2);
    expect(new URL(calls[0].url).pathname).toBe('/api/repositories');
    expect(calls[0].method).toBe('PUT');
    expect(JSON.parse(calls[0].body!)).toEqual({ repositories: [repo], isFullSync: true });

    expect(new URL(calls[1].url).pathname).toBe('/api/repositories');
    expect(calls[1].method).toBe('PUT');
    expect(JSON.parse(calls[1].body!)).toEqual({ repositories: [repo], isFullSync: false });
  });

  it('sends DELETE /api/repositories/:id and treats 404 as idempotent success', async () => {
    const calls: Array<{ url: string; method?: string }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method });
      const status = calls.length === 1 ? 200 : 404;
      return new Response(JSON.stringify({ deleted: status === 200 }), { status });
    });
    const adapter = await createConnectedAdapter(fetchMock as unknown as typeof fetch);

    await expect(adapter.deleteRepository(42)).resolves.toBeUndefined();
    await expect(adapter.deleteRepository(99)).resolves.toBeUndefined();

    expect(new URL(calls[0].url).pathname).toBe('/api/repositories/42');
    expect(calls[0].method).toBe('DELETE');
    expect(new URL(calls[1].url).pathname).toBe('/api/repositories/99');
    expect(calls[1].method).toBe('DELETE');
  });

  it('sends PATCH /api/releases/:id with is_read and returns false on 404', async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method, body: String(init?.body ?? '') });
      const status = calls.length === 1 ? 200 : 404;
      return new Response(JSON.stringify({ id: 7, is_read: true }), { status });
    });
    const adapter = await createConnectedAdapter(fetchMock as unknown as typeof fetch);

    await expect(adapter.updateReleaseReadStatus(7, true)).resolves.toBe(true);
    await expect(adapter.updateReleaseReadStatus(8, false)).resolves.toBe(false);

    expect(new URL(calls[0].url).pathname).toBe('/api/releases/7');
    expect(calls[0].method).toBe('PATCH');
    expect(JSON.parse(calls[0].body!)).toEqual({ is_read: true });

    expect(new URL(calls[1].url).pathname).toBe('/api/releases/8');
    expect(calls[1].method).toBe('PATCH');
    expect(JSON.parse(calls[1].body!)).toEqual({ is_read: false });
  });

  it('sends POST /api/repositories/batch-delete and returns unsupported on 404', async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method, body: String(init?.body ?? '') });
      const status = calls.length === 1 ? 200 : 404;
      return new Response(JSON.stringify({ deleted: 2, releasesDeleted: 1 }), { status });
    });
    const adapter = await createConnectedAdapter(fetchMock as unknown as typeof fetch);

    await expect(adapter.deleteRepositories([1, 2])).resolves.toEqual({ status: 'ok' });
    await expect(adapter.deleteRepositories([3, 4])).resolves.toEqual({ status: 'unsupported' });

    expect(new URL(calls[0].url).pathname).toBe('/api/repositories/batch-delete');
    expect(calls[0].method).toBe('POST');
    expect(JSON.parse(calls[0].body!)).toEqual({ ids: [1, 2] });

    expect(new URL(calls[1].url).pathname).toBe('/api/repositories/batch-delete');
    expect(calls[1].method).toBe('POST');
    expect(JSON.parse(calls[1].body!)).toEqual({ ids: [3, 4] });
  });

  it('sends POST /api/releases/batch-read, returns missingIds on 200, and unsupported on 404', async () => {
    const calls: Array<{ url: string; method?: string; body?: string }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method, body: String(init?.body ?? '') });
      if (calls.length === 1) {
        return new Response(JSON.stringify({ updated: 1, missingIds: [9] }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
    });
    const adapter = await createConnectedAdapter(fetchMock as unknown as typeof fetch);

    await expect(
      adapter.updateReleasesReadStatus([
        { id: 7, is_read: true },
        { id: 9, is_read: false },
      ]),
    ).resolves.toEqual({ status: 'ok', missingIds: [9] });

    await expect(adapter.updateReleasesReadStatus([{ id: 8, is_read: true }])).resolves.toEqual({
      status: 'unsupported',
    });

    expect(new URL(calls[0].url).pathname).toBe('/api/releases/batch-read');
    expect(calls[0].method).toBe('POST');
    expect(JSON.parse(calls[0].body!)).toEqual({
      updates: [
        { id: 7, is_read: true },
        { id: 9, is_read: false },
      ],
    });
  });
});
