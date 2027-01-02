import { afterEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { LocalVectorStore } from './localVectorStore';
import { scopedKey } from './profileStorage';

const metadata = (name: string) => ({
  full_name: `org/${name}`,
  description: '',
  language: 'TypeScript',
  stars: 1,
  tags: [],
});

async function seedRawRecord(profileId: string, record: Record<string, unknown>): Promise<void> {
  const dbName = scopedKey('github-stars-local-vectors', profileId);
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(dbName, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('vectors')) {
        db.createObjectStore('vectors', { keyPath: 'id' });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction('vectors', 'readwrite');
      tx.objectStore('vectors').put(record);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    };
    request.onerror = () => reject(request.error);
  });
}

describe('LocalVectorStore', () => {
  afterEach(() => {
    delete (window as { electronAPI?: unknown }).electronAPI;
    vi.restoreAllMocks();
  });

  it('falls back to browser IndexedDB when Electron IPC is absent and runs cosine similarity search', async () => {
    const store = new LocalVectorStore({
      profileId: `test-web-${Date.now()}`,
      modelId: 'bge-small-zh-v1.5',
    });

    const up = await store.upsert([
      {
        id: '1',
        values: [1, 0, 0],
        metadata: {
          full_name: 'vercel/next.js',
          description: 'The React Framework',
          language: 'TypeScript',
          stars: 120000,
          tags: ['react'],
        },
      },
      {
        id: '2',
        values: [0, 1, 0],
        metadata: {
          full_name: 'rust-lang/rust',
          description: 'Systems programming language',
          language: 'Rust',
          stars: 95000,
          tags: ['systems'],
        },
      },
    ]);
    expect(up.upserted).toBe(2);

    const status = await store.getStatus();
    expect(status.vectorCount).toBe(2);
    expect(status.dimensions).toBe(3);
    expect(status.engine).toBe('indexeddb');

    const results = await store.query([0.98, 0.02, 0], { topK: 5, threshold: 0.5 });
    expect(results).toHaveLength(1);
    expect(results[0].id).toBe('1');
    expect(results[0].score).toBeGreaterThan(0.99);

    const cleaned = await store.cleanup(['1']);
    expect(cleaned.deleted).toBe(1);
    expect((await store.getStatus()).vectorCount).toBe(1);

    const cleared = await store.clear();
    expect(cleared.deleted).toBe(1);
    expect((await store.getStatus()).vectorCount).toBe(0);
  });

  it('delegates to window.electronAPI.vectorStore when Electron IPC is available', async () => {
    const mockBridge = {
      upsert: vi.fn().mockResolvedValue({ upserted: 1 }),
      query: vi.fn().mockResolvedValue({
        matches: [
          {
            id: '42',
            score: 0.91,
            metadata: {
              full_name: 'owner/repo',
              description: 'desc',
              language: 'Go',
              stars: 10,
              tags: [],
            },
          },
        ],
      }),
      delete: vi.fn().mockResolvedValue({ deleted: 1 }),
      cleanup: vi.fn().mockResolvedValue({ deleted: 0 }),
      getStatus: vi.fn().mockResolvedValue({
        vectorCount: 1,
        dimensions: 512,
        modelId: 'bge-small-zh-v1.5',
        storageBytes: 4096,
        dbPath: '/tmp/default.sqlite',
        engine: 'sqlite',
      }),
      clear: vi.fn().mockResolvedValue({ deleted: 1 }),
    };
    window.electronAPI = { vectorStore: mockBridge } as unknown as typeof window.electronAPI;

    const store = new LocalVectorStore({ profileId: 'p-electron', modelId: 'bge-small-zh-v1.5' });
    await store.upsert([
      {
        id: '42',
        values: [1, 0],
        metadata: {
          full_name: 'owner/repo',
          description: 'desc',
          language: 'Go',
          stars: 10,
          tags: [],
        },
      },
    ]);
    expect(mockBridge.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ profileId: 'p-electron', modelId: 'bge-small-zh-v1.5' }),
    );

    const matches = await store.query([1, 0], { topK: 10, threshold: 0.4 });
    expect(matches).toHaveLength(1);
    expect(matches[0].id).toBe('42');
    expect(mockBridge.query).toHaveBeenCalledWith(
      expect.objectContaining({ profileId: 'p-electron', modelId: 'bge-small-zh-v1.5' }),
    );

    const status = await store.getStatus();
    expect(status.engine).toBe('sqlite');
    expect(status.dbPath).toBe('/tmp/default.sqlite');
    expect(status.storageBytes).toBe(4096);
    expect(mockBridge.getStatus).toHaveBeenCalledWith({
      profileId: 'p-electron',
      modelId: 'bge-small-zh-v1.5',
    });
  });

  it('isolates models within the same profile for query, status, cleanup, and clear', async () => {
    const profileId = `test-model-iso-${Date.now()}`;
    const storeA = new LocalVectorStore({ profileId, modelId: 'model-a' });
    const storeB = new LocalVectorStore({ profileId, modelId: 'model-b' });

    await storeA.upsert([
      { id: 'a1', values: [1, 0, 0], metadata: metadata('a1') },
      { id: 'a2', values: [0, 1, 0], metadata: metadata('a2') },
    ]);
    await storeB.upsert([
      { id: 'b1', values: [1, 0, 0], metadata: metadata('b1') },
      { id: 'b2', values: [0, 1, 0], metadata: metadata('b2') },
    ]);

    const matchesA = await storeA.query([1, 0, 0], { topK: 10, threshold: 0 });
    expect(matchesA.map((match) => match.id).sort()).toEqual(['a1', 'a2']);
    const matchesB = await storeB.query([1, 0, 0], { topK: 10, threshold: 0 });
    expect(matchesB.map((match) => match.id).sort()).toEqual(['b1', 'b2']);

    expect((await storeA.getStatus()).vectorCount).toBe(2);
    expect((await storeB.getStatus()).vectorCount).toBe(2);

    expect((await storeA.cleanup(['a1'])).deleted).toBe(1);
    expect((await storeA.getStatus()).vectorCount).toBe(1);
    expect((await storeB.getStatus()).vectorCount).toBe(2);

    expect((await storeA.clear()).deleted).toBe(1);
    expect((await storeA.getStatus()).vectorCount).toBe(0);
    expect((await storeB.getStatus()).vectorCount).toBe(2);
    expect((await storeB.clear()).deleted).toBe(2);
    expect((await storeB.getStatus()).vectorCount).toBe(0);
  });

  it('keeps legacy records without modelId readable for a model-scoped store', async () => {
    const profileId = `test-legacy-${Date.now()}`;
    await seedRawRecord(profileId, {
      id: 'legacy-1',
      vector: new Float32Array([1, 0, 0]),
      dimensions: 3,
      metadata: metadata('legacy'),
      updatedAt: '2025-01-01T00:00:00.000Z',
    });

    const store = new LocalVectorStore({ profileId, modelId: 'model-a' });
    await store.upsert([{ id: 'a1', values: [0, 1, 0], metadata: metadata('a1') }]);

    const matches = await store.query([1, 0, 0], { topK: 10, threshold: 0 });
    expect(matches.map((match) => match.id).sort()).toEqual(['a1', 'legacy-1']);
    const status = await store.getStatus();
    expect(status.vectorCount).toBe(2);
    expect(status.modelId).toBe('model-a');

    expect((await store.cleanup(['legacy-1', 'a1'])).deleted).toBe(0);
    expect((await store.cleanup(['legacy-1'])).deleted).toBe(1);
    expect((await store.getStatus()).vectorCount).toBe(1);
  });

  it('getStatus uses the record with the latest updatedAt', async () => {
    const profileId = `test-latest-${Date.now()}`;
    await seedRawRecord(profileId, {
      id: 'a-new',
      vector: new Float32Array([1, 0, 0]),
      dimensions: 3,
      modelId: 'new-model',
      metadata: metadata('new'),
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    await seedRawRecord(profileId, {
      id: 'z-old',
      vector: new Float32Array([1, 0, 0, 0, 0]),
      dimensions: 5,
      modelId: 'old-model',
      metadata: metadata('old'),
      updatedAt: '2024-01-01T00:00:00.000Z',
    });

    const store = new LocalVectorStore({ profileId });
    const status = await store.getStatus();
    expect(status.vectorCount).toBe(2);
    expect(status.dimensions).toBe(3);
    expect(status.modelId).toBe('new-model');
  });

  it('isolates same repo IDs across multiple models in IndexedDB v2 and reports totalVectorCount & modelBreakdown', async () => {
    const profileId = `test-same-repo-multi-${Date.now()}`;
    const storeA = new LocalVectorStore({ profileId, modelId: 'builtin:bge-small-zh-v1.5' });
    const storeB = new LocalVectorStore({ profileId, modelId: 'builtin:bge-small-en-v1.5' });
    const storeC = new LocalVectorStore({ profileId, modelId: 'builtin:multilingual-e5-small' });

    await storeA.upsert([
      { id: 'repo-1', values: [1, 0, 0, 0], metadata: metadata('repo-1') },
      { id: 'repo-2', values: [0, 1, 0, 0], metadata: metadata('repo-2') },
    ]);
    await storeB.upsert([
      { id: 'repo-1', values: [0, 1, 0], metadata: metadata('repo-1') },
      { id: 'repo-2', values: [1, 0, 0], metadata: metadata('repo-2') },
    ]);

    const statusA = await storeA.getStatus();
    expect(statusA.vectorCount).toBe(2);
    expect(statusA.totalVectorCount).toBe(4);
    expect(statusA.dimensions).toBe(4);
    expect(statusA.modelBreakdown).toHaveLength(2);

    const statusC = await storeC.getStatus();
    expect(statusC.vectorCount).toBe(0);
    expect(statusC.totalVectorCount).toBe(4);
    expect(statusC.modelId).toBe('builtin:multilingual-e5-small');

    const matchesA = await storeA.query([1, 0, 0, 0], { topK: 5, threshold: 0.9 });
    expect(matchesA.map((m) => m.id)).toEqual(['repo-1']);

    const matchesB = await storeB.query([1, 0, 0], { topK: 5, threshold: 0.9 });
    expect(matchesB.map((m) => m.id)).toEqual(['repo-2']);

    // Clearing model A leaves model B intact
    await storeA.clear();
    expect((await storeA.getStatus()).vectorCount).toBe(0);
    expect((await storeB.getStatus()).vectorCount).toBe(2);
    expect((await storeB.getStatus()).totalVectorCount).toBe(2);
  });

  it('migrates v1 IndexedDB single-key records to v2 composite key without losing data', async () => {
    const profileId = `test-v1-upgrade-${Date.now()}`;
    await seedRawRecord(profileId, {
      id: 'repo-1',
      vector: new Float32Array([1, 0, 0]),
      dimensions: 3,
      modelId: 'model-a',
      metadata: metadata('repo-1'),
      updatedAt: '2025-06-01T00:00:00.000Z',
    });

    const storeA = new LocalVectorStore({ profileId, modelId: 'model-a' });
    const storeB = new LocalVectorStore({ profileId, modelId: 'model-b' });

    expect((await storeA.getStatus()).vectorCount).toBe(1);

    // Upserting same repo-1 under model-b does not overwrite migrated model-a record
    await storeB.upsert([{ id: 'repo-1', values: [0, 1, 0, 0], metadata: metadata('repo-1') }]);
    expect((await storeA.getStatus()).vectorCount).toBe(1);
    expect((await storeB.getStatus()).vectorCount).toBe(1);
    expect((await storeA.getStatus()).totalVectorCount).toBe(2);
  });

  it('maps v1 IndexedDB records without modelId to the legacy scope and preserves model-tagged rows', async () => {
    const profileId = `test-v1-upgrade-mixed-${Date.now()}`;
    await seedRawRecord(profileId, {
      id: 'legacy-1',
      vector: new Float32Array([1, 0, 0]),
      dimensions: 3,
      metadata: metadata('legacy-1'),
      updatedAt: '2025-01-01T00:00:00.000Z',
    });
    await seedRawRecord(profileId, {
      id: 'a-1',
      vector: new Float32Array([0, 1, 0]),
      dimensions: 3,
      modelId: 'model-a',
      metadata: metadata('a-1'),
      updatedAt: '2025-06-01T00:00:00.000Z',
    });

    const storeA = new LocalVectorStore({ profileId, modelId: 'model-a' });
    const storeB = new LocalVectorStore({ profileId, modelId: 'model-b' });

    expect((await storeA.getStatus()).vectorCount).toBe(2);
    expect((await storeB.getStatus()).vectorCount).toBe(1);
    expect((await storeB.getStatus()).totalVectorCount).toBe(2);
    expect(
      (await storeA.query([1, 0, 0], { topK: 10, threshold: 0 })).map((m) => m.id).sort(),
    ).toEqual(['a-1', 'legacy-1']);
    expect((await storeB.query([1, 0, 0], { topK: 10, threshold: 0 })).map((m) => m.id)).toEqual([
      'legacy-1',
    ]);
  });
});
