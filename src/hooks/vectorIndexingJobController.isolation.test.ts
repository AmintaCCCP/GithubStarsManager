import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmbeddingConfig, Repository, VectorSearchConfig } from '../types';
import { useAppStore } from '../store/useAppStore';
import { useVectorIndexCounts } from '../features/settings/hooks/useUnindexedRepoCount';
import { vectorIndexingJobController } from './vectorIndexingJobController';
import { EMBEDDING_FORMAT_VERSION } from '../services/vectorSearchService';
import { resolveVectorIndexIdentity } from '../constants/builtinOnnxModels';

vi.unmock('../store/useAppStore');

const t = ((key: string) => key) as Parameters<
  typeof vectorIndexingJobController.startIndex
>[0]['t'];

const cloudflareEmbedding: EmbeddingConfig = {
  id: 'emb-openai',
  name: 'OpenAI Embedding',
  apiType: 'openai',
  baseUrl: 'https://api.openai.com',
  apiKey: 'sk-test-key',
  model: 'text-embedding-3-small',
  dimensions: 1536,
  isActive: true,
};

const cloudflareConfig: VectorSearchConfig = {
  enabled: true,
  storageBackend: 'cloudflare',
  embeddingProvider: 'external-api',
  builtinModelId: 'bge-small-zh-v1.5',
  workerUrl: 'https://vector.example.workers.dev',
  authToken: 'cf-secret-token',
  embeddingConfigId: 'emb-openai',
  indexMode: 'description',
  readmeMaxChars: 6000,
  batchSize: 32,
  embedConcurrency: 1,
  embeddingFormatVersion: EMBEDDING_FORMAT_VERSION,
};

const localConfig: VectorSearchConfig = {
  ...cloudflareConfig,
  storageBackend: 'local',
  embeddingProvider: 'builtin-onnx',
  builtinModelId: 'bge-small-zh-v1.5',
};

const makeAnalyzedRepo = (id: number, overrides: Partial<Repository> = {}): Repository =>
  ({
    id,
    name: `repo-${id}`,
    full_name: `owner/repo-${id}`,
    owner: { login: 'owner', avatar_url: '' },
    html_url: `https://github.com/owner/repo-${id}`,
    description: `Repo ${id}`,
    stargazers_count: 100,
    language: 'TypeScript',
    topics: [],
    created_at: '2025-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    pushed_at: '2026-01-01T00:00:00.000Z',
    analyzed_at: '2026-01-05T00:00:00.000Z',
    analysis_failed: false,
    license: 'MIT',
    ...overrides,
  }) as Repository;

describe('vector index state isolation across config switches and failed rebuilds', () => {
  const originalFetch = globalThis.fetch;
  const originalElectronAPI = window.electronAPI;

  beforeEach(() => {
    vi.clearAllMocks();
    vectorIndexingJobController._resetForTests();
    useAppStore.setState({
      repositories: [makeAnalyzedRepo(1), makeAnalyzedRepo(2), makeAnalyzedRepo(3)],
      embeddingConfigs: [cloudflareEmbedding],
      activeEmbeddingConfig: cloudflareEmbedding.id,
      vectorSearchConfig: cloudflareConfig,
      vectorSearchStatus: { connected: false, vectorCount: 0, dimensions: 0 },
      vectorSearchStatusByIdentity: {},
      vectorIndexingState: {
        isIndexing: false,
        phase: null,
        phaseDone: 0,
        phaseTotal: 0,
        pausedForQuery: false,
        result: null,
      },
      githubToken: null,
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    Object.defineProperty(window, 'electronAPI', {
      value: originalElectronAPI,
      writable: true,
      configurable: true,
    });
  });

  it('reproduces user scenario: Cloudflare indexed -> switch to Local -> failed rebuild (0 succeeded) -> switch back to Cloudflare retains 0 incremental count', async () => {
    // Mock OpenAI embeddings + Cloudflare Worker upsert/cleanup
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/v1/embeddings')) {
        const body = JSON.parse(String(init?.body || '{}')) as { input?: string[] };
        const texts = body.input ?? [];
        return new Response(
          JSON.stringify({
            data: texts.map((_, index) => ({ index, embedding: [0.1, 0.2, 0.3] })),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/upsert')) {
        const body = JSON.parse(String(init?.body || '{}')) as { vectors?: unknown[] };
        return new Response(
          JSON.stringify({ success: true, upserted: body.vectors?.length ?? 0 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/cleanup')) {
        return new Response(JSON.stringify({ success: true, deleted: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    // Step 1: Index all 3 repos under External API + Cloudflare
    await vectorIndexingJobController.startIndex({
      draft: {
        storageBackend: 'cloudflare',
        embeddingProvider: 'external-api',
        apiType: cloudflareEmbedding.apiType,
        baseUrl: cloudflareEmbedding.baseUrl,
        apiKey: cloudflareEmbedding.apiKey,
        model: cloudflareEmbedding.model,
        dimensions: cloudflareEmbedding.dimensions,
        workerUrl: cloudflareConfig.workerUrl,
        authToken: cloudflareConfig.authToken,
        indexMode: 'description',
        readmeMaxChars: 6000,
      },
      incremental: false,
      t,
    });

    const { result: counts, rerender } = renderHook(() => useVectorIndexCounts());
    expect(counts.current.incrementalTargetCount).toBe(0);
    expect(counts.current.unindexedRepoCount).toBe(0);
    expect(useAppStore.getState().vectorSearchStatus).toMatchObject({
      connected: true,
      vectorCount: 3,
      dimensions: 1536,
      backend: 'cloudflare',
    });

    // Step 2: Switch to Local ONNX + Local vector store
    act(() => {
      useAppStore.getState().setVectorSearchConfig(localConfig);
    });
    rerender();
    expect(counts.current.incrementalTargetCount).toBe(3);
    expect(counts.current.unindexedRepoCount).toBe(3);

    // Step 3: Trigger Rebuild Index on Local, which completely fails (0 succeeded, 3 failed)
    Object.defineProperty(window, 'electronAPI', {
      value: {
        onnxModels: {
          embed: vi.fn(async () => ({
            ok: false,
            error: 'ONNX runtime failed to load',
          })),
          cancelInference: vi.fn(async () => ({ ok: true })),
        },
        vectorStore: {
          upsert: vi.fn(async () => ({ upserted: 0 })),
          query: vi.fn(async () => ({ matches: [] })),
          delete: vi.fn(async () => ({ deleted: 0 })),
          cleanup: vi.fn(async () => ({ deleted: 0 })),
          getStatus: vi.fn(async () => ({
            vectorCount: 0,
            dimensions: 0,
            storageBytes: 0,
            dbPath: '/tmp/local.db',
            engine: 'sqlite',
          })),
          clear: vi.fn(async () => ({ deleted: 0 })),
        },
      },
      writable: true,
      configurable: true,
    });

    await vectorIndexingJobController.startIndex({
      draft: {
        storageBackend: 'local',
        embeddingProvider: 'builtin-onnx',
        builtinModelId: 'bge-small-zh-v1.5',
        apiType: cloudflareEmbedding.apiType,
        baseUrl: cloudflareEmbedding.baseUrl,
        apiKey: cloudflareEmbedding.apiKey,
        model: 'bge-small-zh-v1.5',
        dimensions: 512,
        workerUrl: cloudflareConfig.workerUrl,
        authToken: cloudflareConfig.authToken,
        indexMode: 'description',
        readmeMaxChars: 6000,
      },
      incremental: false,
      t,
    });

    expect(useAppStore.getState().vectorIndexingState.result).toMatchObject({
      indexed: 0,
      errors: 3,
      error: 'ONNX runtime failed to load',
    });

    // Step 4: Switch back to External API + Cloudflare
    act(() => {
      useAppStore.getState().setVectorSearchConfig(cloudflareConfig);
    });
    rerender();

    // Cloudflare incremental count MUST still be 0 (not 3!)
    expect(counts.current.incrementalTargetCount).toBe(0);
    expect(counts.current.unindexedRepoCount).toBe(0);

    // Editing 1 repo afterwards should only mark that 1 repo for incremental indexing
    act(() => {
      useAppStore.getState().updateRepositoriesMetadata([
        {
          id: 2,
          patch: { last_edited: '2099-01-01T00:00:00.000Z' },
        },
      ]);
    });
    rerender();
    expect(counts.current.incrementalTargetCount).toBe(1);
    expect(counts.current.unindexedRepoCount).toBe(1);
  });

  it('keeps Cloudflare and Local indexed states independent even when Local rebuild succeeds', async () => {
    // Index only repos 1 and 2 on Cloudflare (repo 3 not yet analyzed)
    useAppStore.setState({
      repositories: [
        makeAnalyzedRepo(1),
        makeAnalyzedRepo(2),
        makeAnalyzedRepo(3, { analyzed_at: undefined }),
      ],
    });
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/v1/embeddings')) {
        const body = JSON.parse(String(init?.body || '{}')) as { input?: string[] };
        const texts = body.input ?? [];
        return new Response(
          JSON.stringify({
            data: texts.map((_, index) => ({ index, embedding: [0.1, 0.2, 0.3] })),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/upsert')) {
        const body = JSON.parse(String(init?.body || '{}')) as { vectors?: unknown[] };
        return new Response(
          JSON.stringify({ success: true, upserted: body.vectors?.length ?? 0 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/cleanup')) {
        return new Response(JSON.stringify({ success: true, deleted: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    await vectorIndexingJobController.startIndex({
      draft: {
        storageBackend: 'cloudflare',
        embeddingProvider: 'external-api',
        apiType: cloudflareEmbedding.apiType,
        baseUrl: cloudflareEmbedding.baseUrl,
        apiKey: cloudflareEmbedding.apiKey,
        model: cloudflareEmbedding.model,
        dimensions: cloudflareEmbedding.dimensions,
        workerUrl: cloudflareConfig.workerUrl,
        authToken: cloudflareConfig.authToken,
        indexMode: 'description',
        readmeMaxChars: 6000,
      },
      incremental: false,
      t,
    });

    // Now repo 3 gets analyzed -> Cloudflare has 1 unindexed repo (repo 3)
    act(() => {
      useAppStore.getState().updateRepositoriesMetadata([
        {
          id: 3,
          patch: { analyzed_at: '2026-01-06T00:00:00.000Z' },
        },
      ]);
    });

    const { result, rerender } = renderHook(() => useVectorIndexCounts());
    expect(result.current.incrementalTargetCount).toBe(1);

    // Switch to Local and rebuild all 3 repos successfully
    act(() => {
      useAppStore.getState().setVectorSearchConfig(localConfig);
    });
    rerender();
    expect(result.current.incrementalTargetCount).toBe(3);

    Object.defineProperty(window, 'electronAPI', {
      value: {
        onnxModels: {
          embed: vi.fn(async ({ texts }: { texts: string[] }) => ({
            ok: true,
            vectors: texts.map(() => [0.5, 0.5]),
          })),
          cancelInference: vi.fn(async () => ({ ok: true })),
        },
        vectorStore: {
          upsert: vi.fn(async ({ vectors }: { vectors: unknown[] }) => ({
            upserted: vectors.length,
          })),
          query: vi.fn(async () => ({ matches: [] })),
          delete: vi.fn(async () => ({ deleted: 0 })),
          cleanup: vi.fn(async () => ({ deleted: 0 })),
          getStatus: vi.fn(async () => ({
            vectorCount: 3,
            dimensions: 512,
            storageBytes: 1024,
            dbPath: '/tmp/local.db',
            engine: 'sqlite',
          })),
          clear: vi.fn(async () => ({ deleted: 3 })),
        },
      },
      writable: true,
      configurable: true,
    });

    await vectorIndexingJobController.startIndex({
      draft: {
        storageBackend: 'local',
        embeddingProvider: 'builtin-onnx',
        builtinModelId: 'bge-small-zh-v1.5',
        apiType: cloudflareEmbedding.apiType,
        baseUrl: cloudflareEmbedding.baseUrl,
        apiKey: cloudflareEmbedding.apiKey,
        model: 'bge-small-zh-v1.5',
        dimensions: 512,
        workerUrl: cloudflareConfig.workerUrl,
        authToken: cloudflareConfig.authToken,
        indexMode: 'description',
        readmeMaxChars: 6000,
      },
      incremental: false,
      t,
    });
    rerender();
    expect(result.current.incrementalTargetCount).toBe(0);

    // Switch back to Cloudflare -> still exactly 1 repo unindexed (repo 3), NOT 0 and NOT 3
    act(() => {
      useAppStore.getState().setVectorSearchConfig(cloudflareConfig);
    });
    rerender();
    expect(result.current.incrementalTargetCount).toBe(1);
  });

  it('recovers wiped local state from Cloudflare /get-by-ids before incremental index and avoids re-calling Embedding API', async () => {
    // Simulate a user whose local state was already wiped by the old bug:
    // all repos have no vector_indexed_at / vector_index_states, vectorSearchStatus is 0,
    // while Cloudflare Vectorize ALREADY has repos 1 & 2 indexed (and repo 3 is newly added).
    const embedSpy = vi.fn();
    const upsertSpy = vi.fn();
    const getByIdsSpy = vi.fn();

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/status')) {
        return new Response(JSON.stringify({ success: true, vectorCount: 2, dimensions: 1536 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/get-by-ids')) {
        const body = JSON.parse(String(init?.body || '{}')) as { ids?: string[] };
        getByIdsSpy(body.ids);
        return new Response(
          JSON.stringify({
            success: true,
            records: [
              { id: '1', metadata: { full_name: 'owner/repo-1', license: 'MIT' } },
              { id: '2', metadata: { full_name: 'owner/repo-2', license: 'MIT' } },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/v1/embeddings')) {
        const body = JSON.parse(String(init?.body || '{}')) as { input?: string[] };
        const texts = body.input ?? [];
        embedSpy(texts);
        return new Response(
          JSON.stringify({
            data: texts.map((_, index) => ({ index, embedding: [0.1, 0.2, 0.3] })),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/upsert')) {
        const body = JSON.parse(String(init?.body || '{}')) as { vectors?: Array<{ id: string }> };
        upsertSpy(body.vectors?.map((v) => v.id) ?? []);
        return new Response(
          JSON.stringify({ success: true, upserted: body.vectors?.length ?? 0 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    const { result, rerender } = renderHook(() => useVectorIndexCounts());
    // Before recovery, local dirty state thinks all 3 repos need indexing
    expect(result.current.incrementalTargetCount).toBe(3);

    await vectorIndexingJobController.startIndex({
      draft: {
        storageBackend: 'cloudflare',
        embeddingProvider: 'external-api',
        apiType: cloudflareEmbedding.apiType,
        baseUrl: cloudflareEmbedding.baseUrl,
        apiKey: cloudflareEmbedding.apiKey,
        model: cloudflareEmbedding.model,
        dimensions: cloudflareEmbedding.dimensions,
        workerUrl: cloudflareConfig.workerUrl,
        authToken: cloudflareConfig.authToken,
        indexMode: 'description',
        readmeMaxChars: 6000,
      },
      incremental: true,
      t,
    });

    rerender();
    expect(getByIdsSpy).toHaveBeenCalledWith(['1', '2', '3']);
    // Embedding API was ONLY called for repo 3 (NOT repos 1 & 2 that already existed in Cloudflare!)
    expect(embedSpy).toHaveBeenCalledTimes(1);
    expect(embedSpy.mock.calls[0][0]).toHaveLength(1);
    expect(embedSpy.mock.calls[0][0][0]).toContain('owner/repo-3');
    expect(upsertSpy).toHaveBeenCalledWith(['3']);

    // All 3 repos are now marked indexed locally -> incrementalTargetCount is 0
    expect(result.current.incrementalTargetCount).toBe(0);
    expect(useAppStore.getState().vectorSearchStatus).toMatchObject({
      connected: true,
      vectorCount: 3,
      dimensions: 1536,
      backend: 'cloudflare',
    });
  });

  it('recovers all wiped repos with ZERO Embedding API calls when all repos already exist in Cloudflare', async () => {
    const embedSpy = vi.fn();

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/status')) {
        return new Response(JSON.stringify({ success: true, vectorCount: 3, dimensions: 1536 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/get-by-ids')) {
        return new Response(
          JSON.stringify({
            success: true,
            records: [
              { id: '1', metadata: { full_name: 'owner/repo-1', license: 'MIT' } },
              { id: '2', metadata: { full_name: 'owner/repo-2', license: 'MIT' } },
              { id: '3', metadata: { full_name: 'owner/repo-3', license: 'MIT' } },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/v1/embeddings')) {
        embedSpy();
        throw new Error('Embedding API must NOT be called when all repos already exist remotely');
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    const { result, rerender } = renderHook(() => useVectorIndexCounts());
    expect(result.current.incrementalTargetCount).toBe(3);

    await vectorIndexingJobController.startIndex({
      draft: {
        storageBackend: 'cloudflare',
        embeddingProvider: 'external-api',
        apiType: cloudflareEmbedding.apiType,
        baseUrl: cloudflareEmbedding.baseUrl,
        apiKey: cloudflareEmbedding.apiKey,
        model: cloudflareEmbedding.model,
        dimensions: cloudflareEmbedding.dimensions,
        workerUrl: cloudflareConfig.workerUrl,
        authToken: cloudflareConfig.authToken,
        indexMode: 'description',
        readmeMaxChars: 6000,
      },
      incremental: true,
      t,
    });

    rerender();
    expect(embedSpy).not.toHaveBeenCalled();
    expect(result.current.incrementalTargetCount).toBe(0);
    expect(useAppStore.getState().vectorSearchStatus?.vectorCount).toBe(3);
  });

  it('reconciles missing local state even when the remote vector count equals the local indexed count', async () => {
    const currentIdentity = resolveVectorIndexIdentity(cloudflareConfig, cloudflareEmbedding);
    const localState = {
      indexedAt: '2026-01-10T00:00:00.000Z',
      license: 'MIT',
      formatVersion: EMBEDDING_FORMAT_VERSION,
    };
    useAppStore.setState({
      repositories: [
        makeAnalyzedRepo(1, {
          vector_indexed_at: localState.indexedAt,
          vector_indexed_identity: currentIdentity,
          vector_indexed_license: 'MIT',
          vector_index_states: { [currentIdentity]: localState },
        }),
        makeAnalyzedRepo(2, {
          vector_indexed_at: localState.indexedAt,
          vector_indexed_identity: currentIdentity,
          vector_indexed_license: 'MIT',
          vector_index_states: { [currentIdentity]: localState },
        }),
        makeAnalyzedRepo(3),
      ],
    });

    const embedSpy = vi.fn();
    const getByIdsSpy = vi.fn();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/status')) {
        return new Response(JSON.stringify({ success: true, vectorCount: 2, dimensions: 1536 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/get-by-ids')) {
        const body = JSON.parse(String(init?.body || '{}')) as { ids?: string[] };
        getByIdsSpy(body.ids);
        return new Response(
          JSON.stringify({
            success: true,
            records: [
              {
                id: '3',
                metadata: {
                  full_name: 'owner/repo-3',
                  description: 'Repo 3',
                  language: 'TypeScript',
                  stars: 100,
                  tags: [],
                  license: 'MIT',
                  index_identity: currentIdentity,
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/v1/embeddings')) {
        embedSpy();
        throw new Error('Embedding API must not be called for a repo already present remotely');
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    await vectorIndexingJobController.startIndex({
      draft: {
        storageBackend: 'cloudflare',
        embeddingProvider: 'external-api',
        apiType: cloudflareEmbedding.apiType,
        baseUrl: cloudflareEmbedding.baseUrl,
        apiKey: cloudflareEmbedding.apiKey,
        model: cloudflareEmbedding.model,
        dimensions: cloudflareEmbedding.dimensions,
        workerUrl: cloudflareConfig.workerUrl,
        authToken: cloudflareConfig.authToken,
        indexMode: 'description',
        readmeMaxChars: 6000,
      },
      incremental: true,
      t,
    });

    expect(getByIdsSpy).toHaveBeenCalledWith(['3']);
    expect(embedSpy).not.toHaveBeenCalled();
    expect(
      useAppStore
        .getState()
        .repositories.every((repo) => Boolean(repo.vector_index_states?.[currentIdentity])),
    ).toBe(true);
  });

  it('blocks accidental paid re-embedding when local state is wiped, remote has vectors, and old Worker returns 404 on /get-by-ids', async () => {
    const embedSpy = vi.fn();

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/status')) {
        return new Response(
          JSON.stringify({ success: true, vectorCount: 3000, dimensions: 1536 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/get-by-ids')) {
        return new Response(JSON.stringify({ error: 'Not Found' }), {
          status: 404,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/v1/embeddings')) {
        embedSpy();
        throw new Error(
          'Must NOT call paid Embedding API when Worker is outdated and local is empty',
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    }) as typeof fetch;

    await vectorIndexingJobController.startIndex({
      draft: {
        storageBackend: 'cloudflare',
        embeddingProvider: 'external-api',
        apiType: cloudflareEmbedding.apiType,
        baseUrl: cloudflareEmbedding.baseUrl,
        apiKey: cloudflareEmbedding.apiKey,
        model: cloudflareEmbedding.model,
        dimensions: cloudflareEmbedding.dimensions,
        workerUrl: cloudflareConfig.workerUrl,
        authToken: cloudflareConfig.authToken,
        indexMode: 'description',
        readmeMaxChars: 6000,
      },
      incremental: true,
      t,
    });

    expect(embedSpy).not.toHaveBeenCalled();
    const state = useAppStore.getState();
    expect(state.vectorIndexingState.result).toMatchObject({
      indexed: 0,
      errors: 1,
      error: 'vectorSearchSettings.remote-sync-worker-outdated',
    });
    expect(state.vectorSearchStatus).toMatchObject({
      connected: true,
      vectorCount: 3000,
      dimensions: 1536,
      backend: 'cloudflare',
    });
  });
});
