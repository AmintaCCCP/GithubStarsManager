import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

const getDbMock = vi.fn();

vi.mock('../../src/db/connection.js', () => ({
  getDb: () => getDbMock(),
}));

vi.mock('../../src/services/crypto.js', () => ({
  decrypt: (value: string) => value,
  encrypt: (value: string) => value,
}));

vi.mock('../../src/config.js', () => ({
  config: { encryptionKey: 'test-encryption-key' },
}));

const { default: configsRouter } = await import('../../src/routes/configs.js');

const createTestApp = () => {
  const app = express();
  app.use(express.json());
  app.use(configsRouter);
  return app;
};

// PUT binds params in INSERT order; capture them so we can assert what persisted.
function capturePut(): { params: unknown[][] } {
  const capture = { params: [] as unknown[][] };
  getDbMock.mockReturnValue({
    prepare: () => ({
      get: () => undefined,
      run: (...p: unknown[]) => {
        capture.params.push(p);
      },
    }),
  });
  return capture;
}

function mockGetReturningRow(row: Record<string, unknown>) {
  getDbMock.mockReturnValue({
    prepare: (sql: string) => ({
      get: () => (sql.includes('vector_search_configs') ? row : undefined),
      run: () => ({ changes: 1 }),
    }),
  });
}

const fullConfig = {
  enabled: true,
  storageBackend: 'cloudflare',
  embeddingProvider: 'external-api',
  builtinModelId: 'bge-small-en-v1.5',
  modelDownloadMirror: 'https://hf-mirror.com',
  rerankEnabled: true,
  rerankModelId: 'bge-reranker-base',
  workerUrl: 'https://example.com/vectorize',
  authToken: 'worker-secret-token',
  embeddingConfigId: 'emb_test1',
  indexMode: 'readme',
  readmeMaxChars: 8000,
  batchSize: 16,
  embedConcurrency: 4,
  searchThreshold: 0.42,
  searchTopK: 25,
  enableHyDE: false,
  enableReranking: true,
  embeddingFormatVersion: 2,
};

describe('vector search config route (GET/PUT /api/configs/vector-search)', () => {
  it('PUT persists all vector-search fields to the backend', async () => {
    const capture = capturePut();
    const res = await request(createTestApp()).put('/api/configs/vector-search').send(fullConfig);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ updated: true });
    expect(capture.params).toHaveLength(1);

    const p = capture.params[0];
    expect(p[0]).toBe('default');
    expect(p[1]).toBe(1); // enabled
    expect(p[2]).toBe(fullConfig.workerUrl);
    expect(p[3]).toBe(fullConfig.authToken); // encrypted (encrypt is identity in mock)
    expect(p[4]).toBe(fullConfig.embeddingConfigId);
    expect(p[5]).toBe(fullConfig.indexMode);
    expect(p[6]).toBe(fullConfig.readmeMaxChars);
    expect(p[7]).toBe(fullConfig.searchThreshold);
    expect(p[8]).toBe(fullConfig.searchTopK);
    expect(p[9]).toBe(0); // enableHyDE false → 0
    expect(p[10]).toBe(1); // enableReranking true → 1
    expect(p[11]).toBe(2); // embedding_format_version
    expect(p[12]).toBe(fullConfig.storageBackend);
    expect(p[13]).toBe(fullConfig.embeddingProvider);
    expect(p[14]).toBe(fullConfig.builtinModelId);
    expect(p[15]).toBe(fullConfig.modelDownloadMirror);
    expect(p[16]).toBe(1); // rerankEnabled true → 1
    expect(p[17]).toBe(fullConfig.rerankModelId);
    expect(p[18]).toBe(fullConfig.batchSize);
    expect(p[19]).toBe(fullConfig.embedConcurrency);
  });

  it('GET returns all persisted vector-search fields', async () => {
    const row = {
      id: 'default',
      enabled: 1,
      worker_url: fullConfig.workerUrl,
      auth_token_encrypted: fullConfig.authToken,
      embedding_config_id: fullConfig.embeddingConfigId,
      index_mode: fullConfig.indexMode,
      readme_max_chars: fullConfig.readmeMaxChars,
      search_threshold: fullConfig.searchThreshold,
      search_top_k: fullConfig.searchTopK,
      enable_hyde: 0,
      enable_reranking: 1,
      embedding_format_version: 2,
      storage_backend: fullConfig.storageBackend,
      embedding_provider: fullConfig.embeddingProvider,
      builtin_model_id: fullConfig.builtinModelId,
      model_download_mirror: fullConfig.modelDownloadMirror,
      rerank_enabled: 1,
      rerank_model_id: fullConfig.rerankModelId,
      batch_size: fullConfig.batchSize,
      embed_concurrency: fullConfig.embedConcurrency,
      status_json: null,
      last_sync_at: null,
    };
    mockGetReturningRow(row);

    const res = await request(createTestApp()).get('/api/configs/vector-search?decrypt=true');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      enabled: true,
      workerUrl: fullConfig.workerUrl,
      authToken: fullConfig.authToken,
      embeddingConfigId: fullConfig.embeddingConfigId,
      indexMode: fullConfig.indexMode,
      readmeMaxChars: fullConfig.readmeMaxChars,
      searchThreshold: fullConfig.searchThreshold,
      searchTopK: fullConfig.searchTopK,
      enableHyDE: false,
      enableReranking: true,
      embeddingFormatVersion: 2,
      storageBackend: fullConfig.storageBackend,
      embeddingProvider: fullConfig.embeddingProvider,
      builtinModelId: fullConfig.builtinModelId,
      modelDownloadMirror: fullConfig.modelDownloadMirror,
      rerankEnabled: true,
      rerankModelId: fullConfig.rerankModelId,
      batchSize: fullConfig.batchSize,
      embedConcurrency: fullConfig.embedConcurrency,
    });
  });

  it('GET returns defaults for newly added fields when no config exists', async () => {
    getDbMock.mockReturnValue({
      prepare: () => ({
        get: () => undefined,
        run: () => ({ changes: 0 }),
      }),
    });

    const res = await request(createTestApp()).get('/api/configs/vector-search');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      enabled: false,
      storageBackend: 'local',
      embeddingProvider: 'builtin-onnx',
      builtinModelId: 'bge-small-zh-v1.5',
      modelDownloadMirror: '',
      rerankEnabled: false,
      rerankModelId: 'ms-marco-MiniLM-L-6-v2',
      batchSize: 32,
      embedConcurrency: 3,
    });
  });

  it('PUT preserves persisted extended fields when omitted and rejects invalid values', async () => {
    const capture = { params: [] as unknown[][] };
    getDbMock.mockReturnValue({
      prepare: (sql: string) => ({
        get: () =>
          sql.includes('vector_search_configs')
            ? {
                id: 'default',
                storage_backend: 'cloudflare',
                embedding_provider: 'external-api',
                builtin_model_id: 'bge-small-en-v1.5',
                model_download_mirror: 'https://hf-mirror.com',
                rerank_enabled: 1,
                rerank_model_id: 'bge-reranker-base',
                batch_size: 16,
                embed_concurrency: 2,
                auth_token_encrypted: '',
              }
            : undefined,
        run: (...p: unknown[]) => {
          capture.params.push(p);
        },
      }),
    });

    await request(createTestApp()).put('/api/configs/vector-search').send({
      enabled: false,
      authToken: '',
      batchSize: 999,
      embedConcurrency: 0,
      storageBackend: 'invalid',
      embeddingProvider: 'invalid',
    });

    const p = capture.params[0];
    expect(p[12]).toBe('cloudflare');
    expect(p[13]).toBe('external-api');
    expect(p[14]).toBe('bge-small-en-v1.5');
    expect(p[15]).toBe('https://hf-mirror.com');
    expect(p[16]).toBe(1);
    expect(p[17]).toBe('bge-reranker-base');
    expect(p[18]).toBe(16);
    expect(p[19]).toBe(2);
  });

  it('PUT normalizes out-of-range search params and clears the format version when absent', async () => {
    const capture = capturePut();
    await request(createTestApp()).put('/api/configs/vector-search').send({
      enabled: false,
      authToken: '',
      searchThreshold: 5,
      searchTopK: 999,
      embeddingFormatVersion: 0,
    });

    const p = capture.params[0];
    expect(p[7]).toBe(0.35); // out-of-range threshold → default
    expect(p[8]).toBe(30); // out-of-range topK → default
    expect(p[9]).toBe(0); // enable_hyde absent → false
    expect(p[10]).toBe(0); // enable_reranking absent → false
    expect(p[11]).toBeNull(); // embeddingFormatVersion 0 (invalid) → null
  });
});
