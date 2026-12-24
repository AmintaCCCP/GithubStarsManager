import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repository } from '../types';
import { forceSyncToBackend, resetSyncHashes, startAutoSync, stopAutoSync } from './autoSync';
import { backend } from './backendAdapter';
import { useAppStore } from '../store/useAppStore';

vi.mock('./backendAdapter', () => ({
  backend: {
    isAvailable: true,
    fetchSyncRevisions: vi.fn().mockResolvedValue({ status: 'not_modified', etag: '' }),
    fetchRepositories: vi.fn().mockResolvedValue({ repositories: [], total: 0 }),
    fetchReleases: vi.fn().mockResolvedValue({ releases: [], total: 0 }),
    fetchAIConfigs: vi.fn().mockResolvedValue([]),
    fetchWebDAVConfigs: vi.fn().mockResolvedValue([]),
    fetchEmbeddingConfigs: vi.fn().mockResolvedValue([]),
    fetchVectorSearchConfig: vi.fn().mockResolvedValue({
      enabled: false,
      workerUrl: '',
      authToken: '',
      embeddingConfigId: '',
      indexMode: 'readme',
      readmeMaxChars: 6000,
    }),
    fetchSettings: vi.fn().mockResolvedValue({}),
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
  description: 'Test repository',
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

describe('autoSync bounded periodic flush', () => {
  let originalState: ReturnType<typeof useAppStore.getState>;
  let unsubscribe: (() => void) | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    originalState = useAppStore.getState();
    vi.clearAllMocks();
    resetSyncHashes();
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    });
    useAppStore.setState({
      repositories: Array.from({ length: 15 }, (_, index) => createRepository(index + 1)),
    });
    unsubscribe = startAutoSync();
  });

  afterEach(() => {
    if (unsubscribe) {
      stopAutoSync(unsubscribe);
      unsubscribe = undefined;
    }
    vi.useRealTimers();
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
    useAppStore.setState(originalState);
  });

  it('flushes repositories on the 15s max-wait ceiling when updates arrive faster than the 2s debounce', async () => {
    // 8 updates spaced 1.8s apart (< 2s debounce, < 10-item batch threshold)
    // Total elapsed after 8th update: 7 * 1800 = 12,600ms; still resets 2s debounce each time.
    for (let i = 1; i <= 8; i += 1) {
      useAppStore.getState().updateRepository(
        createRepository(i, {
          ai_summary: `summary-${i}`,
          analyzed_at: '2026-01-04T00:00:00.000Z',
        }),
      );
      if (i < 8) {
        await vi.advanceTimersByTimeAsync(1800);
      }
    }

    expect(backend.syncRepositories).not.toHaveBeenCalled();

    // Another update at 14.4s resets the 2s debounce past 16s, but max-wait fires at 15.0s.
    await vi.advanceTimersByTimeAsync(1800);
    useAppStore
      .getState()
      .updateRepository(
        createRepository(9, { ai_summary: 'summary-9', analyzed_at: '2026-01-04T00:00:00.000Z' }),
      );
    expect(backend.syncRepositories).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(600);
    expect(backend.syncRepositories).toHaveBeenCalledTimes(1);
  });

  it('flushes immediately after 10 rapid repository updates without waiting for a 2s idle gap', async () => {
    for (let i = 1; i <= 9; i += 1) {
      useAppStore.getState().updateRepository(
        createRepository(i, {
          ai_summary: `summary-${i}`,
          analyzed_at: '2026-01-04T00:00:00.000Z',
        }),
      );
      await vi.advanceTimersByTimeAsync(200);
    }

    expect(backend.syncRepositories).not.toHaveBeenCalled();

    useAppStore
      .getState()
      .updateRepository(
        createRepository(10, { ai_summary: 'summary-10', analyzed_at: '2026-01-04T00:00:00.000Z' }),
      );
    await Promise.resolve();

    expect(backend.syncRepositories).toHaveBeenCalledTimes(1);
  });

  it('clears pending debounce and max-wait timers when forceSyncToBackend runs', async () => {
    useAppStore
      .getState()
      .updateRepository(
        createRepository(1, { ai_summary: 'summary-1', analyzed_at: '2026-01-04T00:00:00.000Z' }),
      );

    await forceSyncToBackend();
    expect(backend.syncRepositories).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(20_000);
    expect(backend.syncRepositories).toHaveBeenCalledTimes(1);
  });
});
