import { describe, expect, it } from 'vitest';
import type { Repository } from '../types';
import {
  buildRemoveVectorIndexPatch,
  buildUpsertVectorIndexPatch,
  isLocalVectorIndexIdentity,
  isRepoIndexedForIdentity,
  normalizeRepositoryVectorIndexStates,
  resolveRepoVectorIndexState,
} from './vectorIndexState';

const CLOUDFLARE_IDENTITY = JSON.stringify({
  v: 1,
  storageBackend: 'cloudflare',
  workerUrl: 'https://worker.example.com',
  embeddingProvider: 'external-api',
  modelId: 'external:openai:https://api.openai.com:text-embedding-3-small',
  dimensions: 1536,
  externalEndpoint: 'https://api.openai.com',
});

const LOCAL_IDENTITY = JSON.stringify({
  v: 1,
  storageBackend: 'local',
  workerUrl: '',
  embeddingProvider: 'builtin-onnx',
  modelId: 'builtin:bge-small-zh-v1.5',
  dimensions: 512,
  externalEndpoint: '',
});

describe('vectorIndexState utilities', () => {
  it('identifies local vs cloudflare vector index identities', () => {
    expect(isLocalVectorIndexIdentity(LOCAL_IDENTITY)).toBe(true);
    expect(isLocalVectorIndexIdentity(CLOUDFLARE_IDENTITY)).toBe(false);
    expect(isLocalVectorIndexIdentity('local|bge-small-zh-v1.5')).toBe(true);
    expect(isLocalVectorIndexIdentity('cloudflare|openai')).toBe(false);
    expect(isLocalVectorIndexIdentity('')).toBe(false);
  });

  it('normalizes persisted vector_index_states and drops invalid entries', () => {
    expect(normalizeRepositoryVectorIndexStates(null)).toBeUndefined();
    expect(normalizeRepositoryVectorIndexStates([])).toBeUndefined();
    expect(
      normalizeRepositoryVectorIndexStates({
        [CLOUDFLARE_IDENTITY]: {
          indexedAt: '2026-08-01T00:00:00.000Z',
          license: 'MIT',
          formatVersion: 3,
        },
        badEntry: { indexedAt: '' },
        nonObject: 'invalid',
      }),
    ).toEqual({
      [CLOUDFLARE_IDENTITY]: {
        indexedAt: '2026-08-01T00:00:00.000Z',
        license: 'MIT',
        formatVersion: 3,
      },
    });
  });

  it('isolates per-identity records and preserves other identities on upsert', () => {
    const legacyRepo: Partial<Repository> = {
      vector_indexed_at: '2026-08-01T00:00:00.000Z',
      vector_indexed_identity: CLOUDFLARE_IDENTITY,
      vector_indexed_license: 'MIT',
    };

    const patchB = buildUpsertVectorIndexPatch(legacyRepo, LOCAL_IDENTITY, {
      indexedAt: '2026-08-05T00:00:00.000Z',
      license: 'MIT',
      formatVersion: 3,
    });
    const mergedRepo = { ...legacyRepo, ...patchB };

    expect(isRepoIndexedForIdentity(mergedRepo, CLOUDFLARE_IDENTITY)).toBe(true);
    expect(isRepoIndexedForIdentity(mergedRepo, LOCAL_IDENTITY)).toBe(true);
    expect(resolveRepoVectorIndexState(mergedRepo, CLOUDFLARE_IDENTITY)).toEqual({
      indexedAt: '2026-08-01T00:00:00.000Z',
      license: 'MIT',
    });
    expect(resolveRepoVectorIndexState(mergedRepo, LOCAL_IDENTITY)).toEqual({
      indexedAt: '2026-08-05T00:00:00.000Z',
      license: 'MIT',
      formatVersion: 3,
    });
  });

  it('removes only matching identities while preserving surviving identities and updating mirror fields', () => {
    const repo: Partial<Repository> = {
      vector_indexed_at: '2026-08-05T00:00:00.000Z',
      vector_indexed_identity: LOCAL_IDENTITY,
      vector_indexed_license: 'MIT',
      vector_index_states: {
        [CLOUDFLARE_IDENTITY]: {
          indexedAt: '2026-08-01T00:00:00.000Z',
          license: 'Apache-2.0',
          formatVersion: 3,
        },
        [LOCAL_IDENTITY]: {
          indexedAt: '2026-08-05T00:00:00.000Z',
          license: 'MIT',
          formatVersion: 3,
        },
      },
    };

    const patch = buildRemoveVectorIndexPatch(repo, isLocalVectorIndexIdentity, true);
    expect(patch).toEqual({
      vector_indexed_at: '2026-08-01T00:00:00.000Z',
      vector_indexed_license: 'Apache-2.0',
      vector_indexed_identity: CLOUDFLARE_IDENTITY,
      vector_index_states: {
        [CLOUDFLARE_IDENTITY]: {
          indexedAt: '2026-08-01T00:00:00.000Z',
          license: 'Apache-2.0',
          formatVersion: 3,
        },
      },
    });
  });

  it('returns null when removing local identities from a cloudflare-only repository', () => {
    const cloudflareOnlyRepo: Partial<Repository> = {
      vector_indexed_at: '2026-08-01T00:00:00.000Z',
      vector_indexed_identity: CLOUDFLARE_IDENTITY,
      vector_indexed_license: 'MIT',
      vector_index_states: {
        [CLOUDFLARE_IDENTITY]: {
          indexedAt: '2026-08-01T00:00:00.000Z',
          license: 'MIT',
          formatVersion: 3,
        },
      },
    };

    expect(
      buildRemoveVectorIndexPatch(cloudflareOnlyRepo, isLocalVectorIndexIdentity, true),
    ).toBeNull();
  });
});
