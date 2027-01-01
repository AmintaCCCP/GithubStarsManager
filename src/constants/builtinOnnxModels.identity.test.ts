import { describe, expect, it } from 'vitest';
import type { EmbeddingConfig, VectorSearchConfig } from '../types';
import { resolveEmbeddingModelId, resolveVectorIndexIdentity } from './builtinOnnxModels';

const baseConfig: VectorSearchConfig = {
  enabled: true,
  storageBackend: 'local',
  embeddingProvider: 'builtin-onnx',
  builtinModelId: 'bge-small-zh-v1.5',
  workerUrl: '',
  authToken: '',
  embeddingConfigId: '',
  indexMode: 'readme',
  readmeMaxChars: 6000,
};

const externalConfig: EmbeddingConfig = {
  id: 'emb_1',
  name: 'External',
  apiType: 'openai',
  baseUrl: 'https://api.example.com/v1/',
  apiKey: 'secret',
  model: 'text-embedding-3-small',
  dimensions: 1536,
  isActive: true,
};

describe('vector index identity helpers', () => {
  it('distinguishes builtin embedding models and storage backends', () => {
    const baseIdentity = resolveVectorIndexIdentity(baseConfig);
    expect(
      resolveVectorIndexIdentity({ ...baseConfig, builtinModelId: 'bge-small-en-v1.5' }),
    ).not.toBe(baseIdentity);
    expect(resolveVectorIndexIdentity({ ...baseConfig, storageBackend: 'cloudflare' })).not.toBe(
      baseIdentity,
    );
    expect(resolveVectorIndexIdentity(baseConfig)).toBe(baseIdentity);
  });

  it('normalizes the worker URL in the index identity', () => {
    const a = resolveVectorIndexIdentity({
      ...baseConfig,
      storageBackend: 'cloudflare',
      workerUrl: 'https://Example.com/vectorize/',
    });
    const b = resolveVectorIndexIdentity({
      ...baseConfig,
      storageBackend: 'cloudflare',
      workerUrl: 'https://example.com//vectorize/?token=ignored',
    });
    expect(a).toBe(b);
  });

  it('includes external API endpoint and model in the model id and identity', () => {
    const config: VectorSearchConfig = {
      ...baseConfig,
      embeddingProvider: 'external-api',
      embeddingConfigId: 'emb_1',
      workerUrl: 'https://worker.example.com',
      storageBackend: 'cloudflare',
    };
    const modelId = resolveEmbeddingModelId(config, externalConfig);
    expect(modelId).toContain('openai');
    expect(modelId).toContain('text-embedding-3-small');
    expect(modelId).not.toContain('secret');
    expect(resolveVectorIndexIdentity(config, externalConfig)).not.toBe(
      resolveVectorIndexIdentity(config, { ...externalConfig, model: 'other-model' }),
    );
    expect(resolveVectorIndexIdentity(config, externalConfig)).not.toBe(
      resolveVectorIndexIdentity(config, {
        ...externalConfig,
        baseUrl: 'https://other.example.com/v1',
      }),
    );
  });
});
