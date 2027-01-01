import { afterEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { LocalVectorStore } from './localVectorStore';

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

    const status = await store.getStatus();
    expect(status.engine).toBe('sqlite');
    expect(status.dbPath).toBe('/tmp/default.sqlite');
    expect(status.storageBytes).toBe(4096);
  });
});
