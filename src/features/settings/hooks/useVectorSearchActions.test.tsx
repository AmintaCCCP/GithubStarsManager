import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repository } from '../../../types';
import { useVectorSearchActions, type VectorIndexDraft } from './useVectorSearchActions';
import { useAppStore } from '../../../store/useAppStore';
import { vectorIndexingJobController } from '../../../hooks/vectorIndexingJobController';

const mocks = vi.hoisted(() => ({
  useAppStore: vi.fn(),
  needsReindex: vi.fn(),
  indexAllRepos: vi.fn(),
  cleanup: vi.fn(),
  testEmbeddingConnection: vi.fn(),
  setVectorIndexingState: vi.fn(),
  setVectorSearchConfig: vi.fn(),
  setVectorSearchStatus: vi.fn(),
  updateRepositoriesMetadata: vi.fn(),
  getRepositoryReadme: vi.fn(),
  graphqlFetchRepositoryReadmes: vi.fn(),
  localClear: vi.fn(),
  localGetStatus: vi.fn(),
  reconcileRemoteVectorIndexState: vi.fn(),
}));

vi.mock('../../../store/useAppStore', () => ({
  EMBEDDING_FORMAT_VERSION: 3,
  LEGACY_EMBEDDING_FORMAT_VERSION: 1,
  isKnownEmbeddingFormatVersion: (value: unknown) => value === 1 || value === 2 || value === 3,
  useAppStore: mocks.useAppStore,
}));
vi.mock('../../../services/vectorSearchService', () => ({
  EMBEDDING_FORMAT_VERSION: 3,
  DEFAULT_EMBED_CONCURRENCY: 3,
  EmbeddingClient: class {
    testConnection = mocks.testEmbeddingConnection;
  },
  VectorSearchService: class {
    cleanup = mocks.cleanup;
    testConnection = vi.fn();
  },
  LocalVectorStore: class {
    clear = mocks.localClear;
    getStatus = mocks.localGetStatus;
  },
  createEmbeddingClient: () => ({
    testConnection: mocks.testEmbeddingConnection,
  }),
  createVectorStore: () => ({
    cleanup: mocks.cleanup,
    testConnection: vi.fn(),
  }),
  indexAllRepos: mocks.indexAllRepos,
  needsReindex: mocks.needsReindex,
  reconcileRemoteVectorIndexState: mocks.reconcileRemoteVectorIndexState,
  // 与真实实现同构：分析过滤 → 增量 needsReindex → 按 id 首条去重
  selectIndexableRepos: (
    repos: Repository[],
    options: { incremental?: boolean; formatVersion?: number; currentFormatVersion?: number } = {},
  ) => {
    let indexable = repos.filter((repo) => repo.analyzed_at && !repo.analysis_failed);
    if (options.incremental) {
      const formatVersionChanged =
        (options.formatVersion ?? 1) < (options.currentFormatVersion ?? 3);
      indexable = indexable.filter((repo) => mocks.needsReindex(repo, formatVersionChanged));
    }
    const seen = new Set<number>();
    return indexable.filter((repo) => {
      if (seen.has(repo.id)) return false;
      seen.add(repo.id);
      return true;
    });
  },
}));
vi.mock('../../../services/githubApi', () => ({
  GitHubApiService: class {
    getRepositoryReadme = mocks.getRepositoryReadme;
    graphqlFetchRepositoryReadmes = mocks.graphqlFetchRepositoryReadmes;
    setBackendUrl = vi.fn();
    setBackendAuthToken = vi.fn();
  },
}));
vi.mock('../../../utils/licenseFilter', () => ({
  normalizeLicense: (value: string | null) => value,
}));

const repository = {
  id: 1,
  name: 'repository',
  full_name: 'owner/repository',
  owner: { login: 'owner' },
  analyzed_at: '2026-08-25T00:00:00.000Z',
  analysis_failed: false,
  license: null,
} as Repository;

const draft: VectorIndexDraft = {
  apiType: 'openai',
  baseUrl: 'https://example.com/v1',
  apiKey: 'key',
  model: 'text-embedding-3-small',
  dimensions: 1536,
  workerUrl: 'https://worker.example.com',
  authToken: 'worker-token',
  indexMode: 'description',
  readmeMaxChars: 6000,
};

const createStoreState = () => ({
  embeddingConfigs: [
    {
      id: 'embedding',
      name: 'Embedding',
      apiType: 'openai' as const,
      baseUrl: 'https://example.com/v1',
      apiKey: 'key',
      model: 'text-embedding-3-small',
      dimensions: 1536,
      isActive: true,
    },
  ],
  activeEmbeddingConfig: 'embedding',
  vectorSearchConfig: {
    embeddingFormatVersion: 1,
    enabled: true,
    workerUrl: 'https://worker.example.com',
  },
  repositories: [repository],
  githubToken: null as string | null,
  vectorIndexingState: {
    isIndexing: false,
    phase: null,
    phaseDone: 0,
    phaseTotal: 0,
    pausedForQuery: false,
    result: null,
  },
  setVectorSearchStatus: mocks.setVectorSearchStatus,
  setVectorIndexingState: mocks.setVectorIndexingState,
  setVectorSearchConfig: mocks.setVectorSearchConfig,
  updateRepositoriesMetadata: mocks.updateRepositoriesMetadata,
});

let storeState = createStoreState();
const mockUseAppStore = vi.mocked(useAppStore);

describe('useVectorSearchActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vectorIndexingJobController._resetForTests();
    storeState = createStoreState();
    mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
      selector ? selector(storeState) : storeState) as typeof useAppStore);
    Object.assign(mockUseAppStore, { getState: () => storeState });
    mocks.cleanup.mockResolvedValue(undefined);
    mocks.needsReindex.mockReset();
    mocks.needsReindex.mockReturnValue(false);
    mocks.localClear.mockResolvedValue({ deleted: 1 });
    mocks.localGetStatus.mockResolvedValue({ vectorCount: 0, dimensions: 0 });
  });

  it('keeps the embedding format migration pending when indexing has failed repositories', async () => {
    mocks.indexAllRepos.mockResolvedValue({
      indexed: 0,
      skipped: 0,
      errors: 1,
      indexedRepoIds: [],
    });
    const { result } = renderHook(() => useVectorSearchActions());

    await act(async () => {
      await result.current.rebuildIndex(draft);
    });

    expect(mocks.setVectorSearchConfig).not.toHaveBeenCalled();
    expect(mocks.cleanup).not.toHaveBeenCalled();
    expect(mocks.setVectorIndexingState).toHaveBeenLastCalledWith(
      expect.objectContaining({
        isIndexing: false,
        result: expect.objectContaining({ errors: 1 }),
      }),
    );
  });

  it('keeps the format migration pending when an existing legacy vector is excluded from indexing', async () => {
    storeState.repositories = [
      repository,
      {
        ...repository,
        id: 2,
        analyzed_at: undefined,
        analysis_failed: true,
        vector_indexed_at: '2026-08-01T00:00:00.000Z',
      } as Repository,
    ];
    mocks.indexAllRepos.mockResolvedValue({
      indexed: 1,
      skipped: 1,
      errors: 0,
      indexedRepoIds: [1],
    });
    const { result } = renderHook(() => useVectorSearchActions());

    await act(async () => {
      await result.current.rebuildIndex(draft);
    });
    await act(async () => {
      await result.current.rebuildIndex(draft);
    });

    expect(mocks.setVectorSearchConfig).not.toHaveBeenCalled();
    expect(mocks.cleanup).toHaveBeenNthCalledWith(1, ['1', '2'], expect.any(AbortSignal));
    expect(mocks.cleanup).toHaveBeenNthCalledWith(2, ['1', '2'], expect.any(AbortSignal));
    expect(mocks.updateRepositoriesMetadata).not.toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ id: 2 })]),
    );
    expect(mocks.setVectorSearchStatus).toHaveBeenLastCalledWith(
      expect.objectContaining({ vectorCount: 2 }),
      expect.any(String),
    );
  });

  it('counts unindexed repositories among eligible ones (migration forces all eligible)', () => {
    storeState.repositories = [
      repository,
      { ...repository, id: 2 } as Repository,
      { ...repository, id: 3, analyzed_at: undefined } as Repository,
      {
        ...repository,
        id: 4,
        analyzed_at: '2026-08-25T00:00:00.000Z',
        analysis_failed: true,
      } as Repository,
    ];
    // formatVersionChanged = true here (fixture embeddingFormatVersion 1 < 3):
    // eligible repos count regardless of per-repo predicate args.
    mocks.needsReindex.mockImplementation((repo: Repository) => repo.id !== 99);
    const { result } = renderHook(() => useVectorSearchActions());
    expect(result.current.unindexedRepoCount).toBe(2);
    expect(result.current.incrementalTargetCount).toBe(2);
  });

  it('excludes up-to-date repositories when no migration is pending', () => {
    storeState.vectorSearchConfig.embeddingFormatVersion = 3;
    storeState.repositories = [repository, { ...repository, id: 2 } as Repository];
    mocks.needsReindex.mockImplementation((repo: Repository) => repo.id === 2);
    const { result } = renderHook(() => useVectorSearchActions());
    expect(result.current.unindexedRepoCount).toBe(1);
    expect(result.current.incrementalTargetCount).toBe(1);
  });

  it('reports zero unindexed repositories when vector search is disabled', () => {
    storeState.vectorSearchConfig.enabled = false;
    mocks.needsReindex.mockReturnValue(true);
    const { result } = renderHook(() => useVectorSearchActions());
    expect(result.current.unindexedRepoCount).toBe(0);
  });

  it('refuses to index against a worker URL that was never saved', async () => {
    const { result } = renderHook(() => useVectorSearchActions());

    await act(async () => {
      await result.current.rebuildIndex({ ...draft, workerUrl: 'https://other.example.com' });
    });

    expect(mocks.indexAllRepos).not.toHaveBeenCalled();
    expect(mocks.setVectorIndexingState).toHaveBeenCalledWith(
      expect.objectContaining({
        isIndexing: false,
        result: expect.objectContaining({ errors: 1 }),
      }),
    );
  });

  it('saves confirmed index stamps when indexing is cancelled', async () => {
    mocks.indexAllRepos.mockImplementation(
      (
        _repos,
        _client,
        _worker,
        options: {
          onRepoIndexed?: (id: number) => void;
          signal: AbortSignal;
        },
      ) =>
        new Promise((_resolve, reject) => {
          options.onRepoIndexed?.(1);
          options.signal.addEventListener('abort', () => reject(new Error('Aborted')));
        }),
    );
    const { result } = renderHook(() => useVectorSearchActions());

    let indexing!: Promise<void>;
    act(() => {
      indexing = result.current.rebuildIndex(draft);
    });
    await waitFor(() => expect(mocks.indexAllRepos).toHaveBeenCalledTimes(1));
    act(() => {
      result.current.abortIndexing();
    });
    await act(async () => {
      await indexing;
    });

    // 取消前已确认上传的仓库仍要写入标记，避免下次增量索引重复上传
    expect(mocks.updateRepositoriesMetadata).toHaveBeenCalledWith([
      expect.objectContaining({
        id: 1,
        patch: expect.objectContaining({ vector_indexed_at: expect.any(String) }),
      }),
    ]);
  });

  it('treats an AbortError from cleanup as a cancelled index operation', async () => {
    mocks.indexAllRepos.mockResolvedValue({
      indexed: 1,
      skipped: 0,
      errors: 0,
      indexedRepoIds: [1],
    });
    mocks.cleanup.mockImplementation(
      (_ids: string[], signal: AbortSignal) =>
        new Promise<void>((_, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        }),
    );
    const { result } = renderHook(() => useVectorSearchActions());

    let indexing!: Promise<void>;
    act(() => {
      indexing = result.current.rebuildIndex(draft);
    });
    await waitFor(() => expect(mocks.cleanup).toHaveBeenCalledTimes(1));
    act(() => {
      result.current.abortIndexing();
    });
    await act(async () => {
      await indexing;
    });

    expect(mocks.setVectorIndexingState).toHaveBeenLastCalledWith({
      isIndexing: false,
      phase: null,
      pausedForQuery: false,
      result: null,
    });
    expect(mocks.setVectorSearchConfig).not.toHaveBeenCalled();
  });

  it('passes both readmeBatchFetcher and readmeFetcher to indexAllRepos when githubToken is configured', async () => {
    storeState.githubToken = 'ghp_test_token';
    mocks.graphqlFetchRepositoryReadmes.mockResolvedValue(
      new Map([['owner/repository', '# Batch README']]),
    );
    mocks.getRepositoryReadme.mockResolvedValue('# REST README');
    mocks.indexAllRepos.mockResolvedValue({
      indexed: 1,
      skipped: 0,
      errors: 0,
      indexedRepoIds: [1],
    });

    const { result } = renderHook(() => useVectorSearchActions());
    await act(async () => {
      await result.current.rebuildIndex({ ...draft, indexMode: 'readme' });
    });

    expect(mocks.indexAllRepos).toHaveBeenCalledTimes(1);
    const options = mocks.indexAllRepos.mock.calls[0][3] as {
      readmeFetcher?: (owner: string, repo: string, signal?: AbortSignal) => Promise<string>;
      readmeBatchFetcher?: (
        fullNames: string[],
        signal?: AbortSignal,
      ) => Promise<Map<string, string>>;
    };
    expect(typeof options.readmeBatchFetcher).toBe('function');
    expect(typeof options.readmeFetcher).toBe('function');

    const batchResult = await options.readmeBatchFetcher!(['owner/repository']);
    expect(batchResult.get('owner/repository')).toBe('# Batch README');
    expect(mocks.graphqlFetchRepositoryReadmes).toHaveBeenCalledWith(['owner/repository'], {
      signal: undefined,
    });

    const singleResult = await options.readmeFetcher!('owner', 'repository');
    expect(singleResult).toBe('# REST README');
    expect(mocks.getRepositoryReadme).toHaveBeenCalledWith('owner', 'repository', undefined);
  });

  it('returns the live probe result from testEmbedding on success', async () => {
    mocks.testEmbeddingConnection.mockResolvedValue({ success: true, dimensions: 3072 });
    const { result } = renderHook(() => useVectorSearchActions());

    let probeResult: Awaited<ReturnType<typeof result.current.testEmbedding>> | undefined;
    await act(async () => {
      probeResult = await result.current.testEmbedding({
        apiType: 'openai',
        baseUrl: 'https://api.openai.com',
        apiKey: 'test-key',
        model: 'text-embedding-3-large',
        dimensions: 1536,
      });
    });

    expect(probeResult).toEqual({ success: true, dimensions: 3072 });
    expect(result.current.embeddingTestResult).toEqual({ success: true, dimensions: 3072 });
    expect(result.current.testingEmbedding).toBe(false);
  });

  it('returns an error probe result when testEmbedding throws', async () => {
    mocks.testEmbeddingConnection.mockRejectedValue(new Error('Invalid API key'));
    const { result } = renderHook(() => useVectorSearchActions());

    let probeResult: Awaited<ReturnType<typeof result.current.testEmbedding>> | undefined;
    await act(async () => {
      probeResult = await result.current.testEmbedding({
        apiType: 'openai',
        baseUrl: 'https://api.openai.com',
        apiKey: 'bad-key',
        model: 'text-embedding-3-large',
        dimensions: 1536,
      });
    });

    expect(probeResult).toEqual({ success: false, dimensions: 0, error: 'Invalid API key' });
    expect(result.current.embeddingTestResult).toEqual({
      success: false,
      dimensions: 0,
      error: 'Invalid API key',
    });
    expect(result.current.testingEmbedding).toBe(false);
  });

  it('keeps only the latest probe result and loading state when probes overlap', async () => {
    let resolveFirst!: (value: { success: boolean; dimensions: number }) => void;
    let resolveSecond!: (value: { success: boolean; dimensions: number }) => void;
    mocks.testEmbeddingConnection
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          }),
      );
    const { result } = renderHook(() => useVectorSearchActions());
    const draft = {
      apiType: 'openai' as const,
      baseUrl: 'https://api.openai.com',
      apiKey: 'key',
      model: 'text-embedding-3-large',
      dimensions: 1536,
    };

    let first: Promise<unknown> | undefined;
    let second: Promise<unknown> | undefined;
    await act(async () => {
      first = result.current.testEmbedding(draft);
      second = result.current.testEmbedding({ ...draft, model: 'other-model' });
    });
    expect(result.current.testingEmbedding).toBe(true);

    await act(async () => {
      resolveSecond({ success: true, dimensions: 1024 });
      await second;
    });
    expect(result.current.embeddingTestResult).toEqual({ success: true, dimensions: 1024 });
    expect(result.current.testingEmbedding).toBe(false);

    // A late response from the superseded probe must not overwrite the state
    // of the newer one (and must not clear its loading/result state).
    await act(async () => {
      resolveFirst({ success: true, dimensions: 3072 });
      await first;
    });
    expect(result.current.embeddingTestResult).toEqual({ success: true, dimensions: 1024 });
    expect(result.current.testingEmbedding).toBe(false);
  });

  it('drops an in-flight probe result after resetEmbeddingTest', async () => {
    let resolveProbe!: (value: { success: boolean; dimensions: number }) => void;
    mocks.testEmbeddingConnection.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveProbe = resolve;
        }),
    );
    const { result } = renderHook(() => useVectorSearchActions());

    let probe: Promise<unknown> | undefined;
    await act(async () => {
      probe = result.current.testEmbedding({
        apiType: 'openai',
        baseUrl: 'https://api.openai.com',
        apiKey: 'key',
        model: 'text-embedding-3-large',
        dimensions: 1536,
      });
    });
    expect(result.current.testingEmbedding).toBe(true);

    await act(async () => {
      result.current.resetEmbeddingTest();
    });
    expect(result.current.testingEmbedding).toBe(false);
    expect(result.current.embeddingTestResult).toBeNull();

    await act(async () => {
      resolveProbe({ success: true, dimensions: 3072 });
      await probe;
    });
    expect(result.current.embeddingTestResult).toBeNull();
    expect(result.current.testingEmbedding).toBe(false);
  });

  it('aborts an in-flight indexing job from a remounted hook after settings unmount and flushes stamps', async () => {
    mocks.indexAllRepos.mockImplementation(
      (
        _repos,
        _client,
        _worker,
        options: {
          onRepoIndexed?: (id: number) => void;
          signal: AbortSignal;
        },
      ) =>
        new Promise((_resolve, reject) => {
          options.onRepoIndexed?.(1);
          options.signal.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
        }),
    );

    const firstMount = renderHook(() => useVectorSearchActions());
    let indexing!: Promise<void>;
    act(() => {
      indexing = firstMount.result.current.rebuildIndex(draft);
    });
    await waitFor(() => expect(mocks.indexAllRepos).toHaveBeenCalledTimes(1));

    // User navigates away from Vector Search settings -> unmounts first hook instance
    firstMount.unmount();

    // User returns (or FloatingOverlayDock calls abort) -> remounted hook aborts the singleton job
    const secondMount = renderHook(() => useVectorSearchActions());
    act(() => {
      secondMount.result.current.abortIndexing();
    });
    await act(async () => {
      await indexing;
    });

    expect(mocks.updateRepositoriesMetadata).toHaveBeenCalledWith([
      expect.objectContaining({
        id: 1,
        patch: expect.objectContaining({ vector_indexed_at: expect.any(String) }),
      }),
    ]);
    expect(mocks.setVectorIndexingState).toHaveBeenLastCalledWith({
      isIndexing: false,
      phase: null,
      pausedForQuery: false,
      result: null,
    });
  });

  it('ignores concurrent rebuildIndex or incrementalIndex calls while a job is already active', async () => {
    let resolveJob!: (value: {
      indexed: number;
      skipped: number;
      errors: number;
      indexedRepoIds: number[];
    }) => void;
    mocks.indexAllRepos.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveJob = resolve;
        }),
    );

    const { result } = renderHook(() => useVectorSearchActions());
    let firstRun!: Promise<void>;
    act(() => {
      firstRun = result.current.rebuildIndex(draft);
    });
    await waitFor(() => expect(mocks.indexAllRepos).toHaveBeenCalledTimes(1));

    // Second concurrent call is synchronously ignored by the singleton guard
    await act(async () => {
      await result.current.incrementalIndex(draft);
      await result.current.rebuildIndex(draft);
    });
    expect(mocks.indexAllRepos).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveJob({ indexed: 1, skipped: 0, errors: 0, indexedRepoIds: [1] });
      await firstRun;
    });
  });

  it('silently aborts and resets indexing state on logout or account switch without letting stale callbacks write back', async () => {
    let capturedOptions:
      | {
          onProgress?: (
            phase: 'readme' | 'embedding' | 'uploading',
            done: number,
            total: number,
          ) => void;
          onRepoIndexed?: (id: number) => void;
          signal: AbortSignal;
        }
      | undefined;
    let resolveStale!: (value: {
      indexed: number;
      skipped: number;
      errors: number;
      indexedRepoIds: number[];
    }) => void;

    mocks.indexAllRepos.mockImplementation(
      (
        _repos,
        _client,
        _worker,
        options: {
          onProgress?: (
            phase: 'readme' | 'embedding' | 'uploading',
            done: number,
            total: number,
          ) => void;
          onRepoIndexed?: (id: number) => void;
          signal: AbortSignal;
        },
      ) => {
        capturedOptions = options;
        return new Promise((resolve) => {
          resolveStale = resolve;
        });
      },
    );

    const { result } = renderHook(() => useVectorSearchActions());
    let run!: Promise<void>;
    act(() => {
      run = result.current.rebuildIndex(draft);
    });
    await waitFor(() => expect(mocks.indexAllRepos).toHaveBeenCalledTimes(1));

    act(() => {
      vectorIndexingJobController.abortSilentlyAndReset();
    });

    expect(capturedOptions?.signal.aborted).toBe(true);
    expect(mocks.setVectorIndexingState).toHaveBeenLastCalledWith({
      isIndexing: false,
      phase: null,
      phaseDone: 0,
      phaseTotal: 0,
      pausedForQuery: false,
      result: null,
    });

    mocks.setVectorIndexingState.mockClear();
    mocks.updateRepositoriesMetadata.mockClear();

    // Late progress/resolve from stale run must be ignored
    await act(async () => {
      capturedOptions?.onProgress?.('embedding', 1, 1);
      capturedOptions?.onRepoIndexed?.(1);
      resolveStale({ indexed: 1, skipped: 0, errors: 0, indexedRepoIds: [1] });
      await run;
    });

    expect(mocks.setVectorIndexingState).not.toHaveBeenCalled();
    expect(mocks.updateRepositoriesMetadata).not.toHaveBeenCalled();
  });

  it('clears repository index stamps after clearing the local vector index', async () => {
    storeState.vectorSearchConfig = {
      enabled: true,
      embeddingFormatVersion: 3,
      storageBackend: 'local',
      embeddingProvider: 'builtin-onnx',
      builtinModelId: 'bge-small-zh-v1.5',
      workerUrl: '',
      authToken: '',
      embeddingConfigId: '',
      indexMode: 'readme',
      readmeMaxChars: 6000,
    } as typeof storeState.vectorSearchConfig;
    storeState.repositories = [
      {
        ...repository,
        vector_indexed_at: '2026-08-01T00:00:00.000Z',
        vector_indexed_license: null,
        vector_indexed_identity: 'local|model',
      } as Repository,
    ];
    const { result } = renderHook(() => useVectorSearchActions());

    await act(async () => {
      await result.current.clearLocalIndex();
    });

    expect(mocks.localClear).toHaveBeenCalledTimes(1);
    expect(mocks.updateRepositoriesMetadata).toHaveBeenCalledWith([
      expect.objectContaining({
        id: 1,
        patch: expect.objectContaining({
          vector_indexed_at: undefined,
          vector_indexed_license: undefined,
          vector_indexed_identity: undefined,
        }),
      }),
    ]);
  });

  it('rejects clearing the local index while indexing is running', async () => {
    storeState.vectorIndexingState.isIndexing = true;
    const { result } = renderHook(() => useVectorSearchActions());

    await expect(result.current.clearLocalIndex()).rejects.toThrow(
      'Cannot clear local index while indexing',
    );
    expect(mocks.localClear).not.toHaveBeenCalled();
    expect(mocks.updateRepositoriesMetadata).not.toHaveBeenCalled();
  });

  it('preserves cloudflare indexed state when switching to local and rebuild fails with 0 indexed', async () => {
    const cloudflareIdentity = JSON.stringify({
      v: 1,
      storageBackend: 'cloudflare',
      workerUrl: 'https://worker.example.com',
      embeddingProvider: 'external-api',
      modelId: 'external:openai:https://example.com/v1:text-embedding-3-small',
      dimensions: 1536,
      externalEndpoint: 'https://example.com/v1',
    });
    const indexedRepo: Repository = {
      ...repository,
      id: 10,
      vector_indexed_at: '2026-08-26T00:00:00.000Z',
      vector_indexed_identity: cloudflareIdentity,
      vector_indexed_license: null,
      vector_index_states: {
        [cloudflareIdentity]: {
          indexedAt: '2026-08-26T00:00:00.000Z',
          license: null,
          formatVersion: 3,
        },
      },
    };
    storeState.repositories = [indexedRepo];
    storeState.vectorSearchConfig = {
      enabled: true,
      embeddingFormatVersion: 3,
      storageBackend: 'local',
      embeddingProvider: 'builtin-onnx',
      builtinModelId: 'bge-small-zh-v1.5',
      workerUrl: 'https://worker.example.com',
      authToken: 'worker-token',
      embeddingConfigId: 'embedding',
      indexMode: 'readme',
      readmeMaxChars: 6000,
    } as typeof storeState.vectorSearchConfig;
    mocks.indexAllRepos.mockResolvedValue({
      indexed: 0,
      skipped: 0,
      errors: 1,
      error: 'ONNX runtime failed to initialize',
      indexedRepoIds: [],
    });

    const { result } = renderHook(() => useVectorSearchActions());
    await act(async () => {
      await result.current.rebuildIndex({
        ...draft,
        storageBackend: 'local',
        embeddingProvider: 'builtin-onnx',
        builtinModelId: 'bge-small-zh-v1.5',
        model: 'bge-small-zh-v1.5',
        dimensions: 512,
      });
    });

    // Rebuild failed with 0 indexed: must NOT wipe cloudflare stamps or overwrite vectorSearchStatus
    expect(mocks.updateRepositoriesMetadata).not.toHaveBeenCalled();
    expect(mocks.setVectorSearchStatus).not.toHaveBeenCalled();
    expect(storeState.repositories[0].vector_index_states?.[cloudflareIdentity]).toEqual({
      indexedAt: '2026-08-26T00:00:00.000Z',
      license: null,
      formatVersion: 3,
    });
  });

  it('preserves cloudflare stamps when rebuilding local index succeeds and when clearing local index', async () => {
    const cloudflareIdentity = JSON.stringify({
      v: 1,
      storageBackend: 'cloudflare',
      workerUrl: 'https://worker.example.com',
      embeddingProvider: 'external-api',
      modelId: 'external:openai:https://example.com/v1:text-embedding-3-small',
      dimensions: 1536,
      externalEndpoint: 'https://example.com/v1',
    });
    const localIdentity = JSON.stringify({
      v: 1,
      storageBackend: 'local',
      workerUrl: '',
      embeddingProvider: 'builtin-onnx',
      modelId: 'builtin:bge-small-zh-v1.5',
      dimensions: 512,
      externalEndpoint: '',
    });
    const repoWithCloudflare: Repository = {
      ...repository,
      id: 20,
      vector_indexed_at: '2026-08-26T00:00:00.000Z',
      vector_indexed_identity: cloudflareIdentity,
      vector_indexed_license: 'MIT',
      license: 'MIT',
      vector_index_states: {
        [cloudflareIdentity]: {
          indexedAt: '2026-08-26T00:00:00.000Z',
          license: 'MIT',
          formatVersion: 3,
        },
      },
    };
    storeState.repositories = [repoWithCloudflare];
    storeState.vectorSearchConfig = {
      enabled: true,
      embeddingFormatVersion: 3,
      storageBackend: 'local',
      embeddingProvider: 'builtin-onnx',
      builtinModelId: 'bge-small-zh-v1.5',
      workerUrl: 'https://worker.example.com',
      authToken: 'worker-token',
      embeddingConfigId: 'embedding',
      indexMode: 'readme',
      readmeMaxChars: 6000,
    } as typeof storeState.vectorSearchConfig;
    mocks.updateRepositoriesMetadata.mockImplementation(
      (updates: Array<{ id: number; patch: Partial<Repository> }>) => {
        storeState.repositories = storeState.repositories.map((repo) => {
          const update = updates.find((u) => u.id === repo.id);
          return update ? { ...repo, ...update.patch } : repo;
        });
      },
    );
    mocks.indexAllRepos.mockImplementation(
      async (_repos, _client, _store, options: { onRepoIndexed?: (id: number) => void }) => {
        options.onRepoIndexed?.(20);
        return { indexed: 1, skipped: 0, errors: 0, indexedRepoIds: [20] };
      },
    );

    const { result } = renderHook(() => useVectorSearchActions());
    await act(async () => {
      await result.current.rebuildIndex({
        ...draft,
        storageBackend: 'local',
        embeddingProvider: 'builtin-onnx',
        builtinModelId: 'bge-small-zh-v1.5',
        model: 'bge-small-zh-v1.5',
        dimensions: 512,
      });
    });

    // Both cloudflare and local identities must coexist after local rebuild
    expect(storeState.repositories[0].vector_index_states?.[cloudflareIdentity]).toEqual({
      indexedAt: '2026-08-26T00:00:00.000Z',
      license: 'MIT',
      formatVersion: 3,
    });
    expect(storeState.repositories[0].vector_index_states?.[localIdentity]).toEqual(
      expect.objectContaining({
        indexedAt: expect.any(String),
        license: 'MIT',
        formatVersion: 3,
      }),
    );

    // Clearing local index must remove ONLY local identity while keeping cloudflare intact
    await act(async () => {
      await result.current.clearLocalIndex();
    });

    expect(storeState.repositories[0].vector_index_states?.[localIdentity]).toBeUndefined();
    expect(storeState.repositories[0].vector_index_states?.[cloudflareIdentity]).toEqual({
      indexedAt: '2026-08-26T00:00:00.000Z',
      license: 'MIT',
      formatVersion: 3,
    });
    expect(storeState.repositories[0].vector_indexed_identity).toBe(cloudflareIdentity);
  });

  it('syncRemoteIndexState recovers remote patches and updates status without bumping embeddingFormatVersion', async () => {
    mocks.reconcileRemoteVectorIndexState.mockResolvedValue({
      status: 'recovered',
      recoveredCount: 1,
      remoteVectorCount: 1,
      remoteDimensions: 1536,
      patches: [
        {
          id: 1,
          patch: {
            vector_indexed_at: '2026-08-26T00:00:00.000Z',
          },
        },
      ],
    });

    const { result } = renderHook(() => useVectorSearchActions());
    let syncRes: Awaited<ReturnType<typeof result.current.syncRemoteIndexState>> | undefined;
    await act(async () => {
      syncRes = await result.current.syncRemoteIndexState({
        ...draft,
        storageBackend: 'cloudflare',
      });
    });

    expect(syncRes).toMatchObject({
      status: 'recovered',
      recoveredCount: 1,
      remoteVectorCount: 1,
      remoteDimensions: 1536,
    });
    expect(mocks.updateRepositoriesMetadata).toHaveBeenCalledTimes(1);
    expect(mocks.setVectorSearchStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        connected: true,
        vectorCount: 1,
        dimensions: 1536,
        backend: 'cloudflare',
        lastSyncAt: expect.any(String),
      }),
      expect.any(String),
    );
    expect(mocks.reconcileRemoteVectorIndexState).toHaveBeenCalledWith(
      expect.any(Array),
      expect.anything(),
      expect.objectContaining({
        currentIdentity: expect.any(String),
        currentFormatVersion: 1,
      }),
    );
    expect(mocks.setVectorSearchConfig).not.toHaveBeenCalled();
    expect(result.current.remoteSyncResult?.status).toBe('recovered');
  });

  it('syncRemoteIndexState preserves lastSyncAt on already-synced and ignores stale responses after reset', async () => {
    Object.assign(storeState, {
      vectorSearchStatus: {
        connected: true,
        vectorCount: 1,
        dimensions: 1536,
        backend: 'cloudflare',
        lastSyncAt: '2026-08-20T12:00:00.000Z',
      },
    });
    mocks.reconcileRemoteVectorIndexState.mockResolvedValueOnce({
      status: 'already-synced',
      recoveredCount: 0,
      remoteVectorCount: 1,
      remoteDimensions: 1536,
      patches: [],
    });

    const { result } = renderHook(() => useVectorSearchActions());
    await act(async () => {
      await result.current.syncRemoteIndexState({ ...draft, storageBackend: 'cloudflare' });
    });

    expect(mocks.setVectorSearchStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        connected: true,
        vectorCount: 1,
        lastSyncAt: '2026-08-20T12:00:00.000Z',
        backend: 'cloudflare',
      }),
      expect.any(String),
    );

    // Stale in-flight sync invalidated by resetRemoteSyncResult must not mutate store or result
    mocks.updateRepositoriesMetadata.mockClear();
    let resolveDelayed!: (value: {
      status: 'recovered';
      recoveredCount: number;
      remoteVectorCount: number;
      remoteDimensions: number;
      patches: Array<{ id: number; patch: Partial<Repository> }>;
    }) => void;
    mocks.reconcileRemoteVectorIndexState.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDelayed = resolve;
        }),
    );

    let pendingSync!: Promise<unknown>;
    act(() => {
      pendingSync = result.current.syncRemoteIndexState({ ...draft, storageBackend: 'cloudflare' });
    });
    expect(result.current.syncingRemoteState).toBe(true);

    act(() => {
      result.current.resetRemoteSyncResult();
    });
    expect(result.current.syncingRemoteState).toBe(false);
    expect(result.current.remoteSyncResult).toBeNull();

    await act(async () => {
      resolveDelayed({
        status: 'recovered',
        recoveredCount: 1,
        remoteVectorCount: 1,
        remoteDimensions: 1536,
        patches: [{ id: 1, patch: { vector_indexed_at: '2026-08-26T00:00:00.000Z' } }],
      });
      await pendingSync;
    });

    expect(mocks.updateRepositoriesMetadata).not.toHaveBeenCalled();
    expect(result.current.remoteSyncResult).toBeNull();
  });

  it('syncRemoteIndexState returns unsupported for local backend and error on network failure', async () => {
    const { result } = renderHook(() => useVectorSearchActions());

    let localRes: Awaited<ReturnType<typeof result.current.syncRemoteIndexState>> | undefined;
    await act(async () => {
      localRes = await result.current.syncRemoteIndexState({
        ...draft,
        storageBackend: 'local',
      });
    });
    expect(localRes?.status).toBe('unsupported');
    expect(mocks.reconcileRemoteVectorIndexState).not.toHaveBeenCalled();

    mocks.reconcileRemoteVectorIndexState.mockRejectedValueOnce(new Error('Worker 502'));
    let errorRes: Awaited<ReturnType<typeof result.current.syncRemoteIndexState>> | undefined;
    await act(async () => {
      errorRes = await result.current.syncRemoteIndexState({
        ...draft,
        storageBackend: 'cloudflare',
      });
    });
    expect(errorRes).toMatchObject({
      status: 'error',
      error: 'Worker 502',
    });
    expect(result.current.remoteSyncResult).toMatchObject({
      status: 'error',
      error: 'Worker 502',
    });
  });

  it('drops stale refreshLocalVectorStatus responses when a newer model request resolves first', async () => {
    let resolveSlow!: (status: {
      vectorCount: number;
      dimensions: number;
      engine: 'indexeddb';
      modelId: string;
    }) => void;
    let resolveFast!: (status: {
      vectorCount: number;
      dimensions: number;
      engine: 'indexeddb';
      modelId: string;
    }) => void;

    mocks.localGetStatus
      .mockResolvedValueOnce({
        vectorCount: 10,
        dimensions: 512,
        engine: 'indexeddb',
        modelId: 'builtin:bge-small-zh-v1.5',
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSlow = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFast = resolve;
          }),
      );

    const { result } = renderHook(() => useVectorSearchActions());
    await waitFor(() => {
      expect(mocks.localGetStatus).toHaveBeenCalledTimes(1);
    });

    let slowPromise!: Promise<unknown>;
    let fastPromise!: Promise<unknown>;
    act(() => {
      slowPromise = result.current.refreshLocalVectorStatus('builtin:bge-small-en-v1.5');
      fastPromise = result.current.refreshLocalVectorStatus('builtin:bge-m3');
    });

    await act(async () => {
      resolveFast({
        vectorCount: 5,
        dimensions: 1024,
        engine: 'indexeddb',
        modelId: 'builtin:bge-m3',
      });
      await fastPromise;
    });
    expect(result.current.localVectorStatus?.modelId).toBe('builtin:bge-m3');
    expect(result.current.localVectorStatus?.vectorCount).toBe(5);

    await act(async () => {
      resolveSlow({
        vectorCount: 99,
        dimensions: 384,
        engine: 'indexeddb',
        modelId: 'builtin:bge-small-en-v1.5',
      });
      await slowPromise;
    });
    expect(result.current.localVectorStatus?.modelId).toBe('builtin:bge-m3');
    expect(result.current.localVectorStatus?.vectorCount).toBe(5);
  });

  it('clears only the target model identity when clearLocalIndex uses scope current-model', async () => {
    const zhIdentity = JSON.stringify({
      v: 1,
      storageBackend: 'local',
      workerUrl: '',
      embeddingProvider: 'builtin-onnx',
      modelId: 'builtin:bge-small-zh-v1.5',
      dimensions: 512,
      externalEndpoint: '',
    });
    const enIdentity = JSON.stringify({
      v: 1,
      storageBackend: 'local',
      workerUrl: '',
      embeddingProvider: 'builtin-onnx',
      modelId: 'builtin:bge-small-en-v1.5',
      dimensions: 384,
      externalEndpoint: '',
    });
    storeState.vectorSearchConfig = {
      enabled: true,
      embeddingFormatVersion: 3,
      storageBackend: 'local',
      embeddingProvider: 'builtin-onnx',
      builtinModelId: 'bge-small-zh-v1.5',
      workerUrl: '',
      authToken: '',
      embeddingConfigId: '',
      indexMode: 'readme',
      readmeMaxChars: 6000,
    } as typeof storeState.vectorSearchConfig;
    storeState.repositories = [
      {
        ...repository,
        vector_indexed_at: '2026-08-01T00:00:00.000Z',
        vector_indexed_identity: zhIdentity,
        vector_index_states: {
          [zhIdentity]: { indexedAt: '2026-08-01T00:00:00.000Z', license: null, formatVersion: 3 },
          [enIdentity]: { indexedAt: '2026-08-02T00:00:00.000Z', license: null, formatVersion: 3 },
        },
      } as Repository,
    ];
    mocks.localClear.mockResolvedValue(1);
    mocks.localGetStatus.mockResolvedValue({
      vectorCount: 0,
      dimensions: 0,
      engine: 'indexeddb',
      modelId: 'builtin:bge-small-zh-v1.5',
      totalVectorCount: 1,
    });

    const { result } = renderHook(() => useVectorSearchActions());
    await act(async () => {
      await result.current.clearLocalIndex({
        scope: 'current-model',
        modelId: 'builtin:bge-small-zh-v1.5',
        identity: zhIdentity,
      });
    });

    expect(mocks.localClear).toHaveBeenCalledTimes(1);
    expect(mocks.updateRepositoriesMetadata).toHaveBeenCalledWith([
      expect.objectContaining({
        id: 1,
        patch: expect.objectContaining({
          vector_index_states: {
            [enIdentity]: {
              indexedAt: '2026-08-02T00:00:00.000Z',
              license: null,
              formatVersion: 3,
            },
          },
        }),
      }),
    ]);
  });
});
