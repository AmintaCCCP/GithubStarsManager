import { ACTIVE_PROFILE_ID, scopedKey } from './profileStorage';
import { trackIdbWrite } from './indexedDbStorage';
import type {
  VectorQueryResult,
  VectorStore,
  VectorizeStatus,
  VectorizeVector,
} from './vectorSearchService';

const LOCAL_VECTOR_DB_BASE = 'github-stars-local-vectors';
const LOCAL_VECTOR_STORE_NAME = 'vectors';
const LOCAL_VECTOR_DB_VERSION = 1;

interface IndexedDbVectorRecord {
  id: string;
  vector: Float32Array;
  dimensions: number;
  modelId?: string;
  metadata: VectorizeVector['metadata'];
  updatedAt: string;
}

interface ModelScopedVectorStoreBridge {
  upsert: (payload: {
    profileId: string;
    vectors: VectorizeVector[];
    modelId?: string;
  }) => Promise<{ upserted: number }>;
  query: (payload: {
    profileId: string;
    vector: number[];
    topK?: number;
    threshold?: number;
    modelId?: string;
  }) => Promise<{ matches: VectorQueryResult[] }>;
  delete: (payload: { profileId: string; ids: string[]; modelId?: string }) => Promise<{
    deleted: number;
  }>;
  cleanup: (payload: { profileId: string; keepIds: string[]; modelId?: string }) => Promise<{
    deleted: number;
  }>;
  getStatus: (payload: { profileId: string; modelId?: string }) => Promise<{
    vectorCount: number;
    dimensions: number;
    modelId?: string;
    storageBytes: number;
    dbPath: string;
    engine: 'sqlite';
  }>;
  clear: (payload: { profileId: string; modelId?: string }) => Promise<{ deleted: number }>;
}

function recordMatchesModel(record: IndexedDbVectorRecord, modelId: string): boolean {
  if (!modelId) return true;
  const recordModelId = typeof record.modelId === 'string' ? record.modelId : '';
  // Legacy records predating modelId remain visible to the active model.
  return !recordModelId || recordModelId === modelId;
}

function normalizeInto(
  values: ArrayLike<number>,
  target: Float32Array,
  offset: number,
  dims: number,
): void {
  let normSq = 0;
  for (let i = 0; i < dims; i += 1) {
    const v = Number(values[i]) || 0;
    normSq += v * v;
  }
  const inv = normSq > 0 ? 1 / Math.sqrt(normSq) : 0;
  for (let i = 0; i < dims; i += 1) {
    target[offset + i] = (Number(values[i]) || 0) * inv;
  }
}

function canUseIndexedDB(): boolean {
  return typeof window !== 'undefined' && typeof window.indexedDB !== 'undefined';
}

function openLocalVectorDb(profileId: string): Promise<IDBDatabase> {
  const dbName = scopedKey(LOCAL_VECTOR_DB_BASE, profileId);
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(dbName, LOCAL_VECTOR_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(LOCAL_VECTOR_STORE_NAME)) {
        db.createObjectStore(LOCAL_VECTOR_STORE_NAME, { keyPath: 'id' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('Failed to open local vector IndexedDB'));
  });
}

async function idbReadAll(profileId: string): Promise<IndexedDbVectorRecord[]> {
  if (!canUseIndexedDB()) return [];
  const db = await openLocalVectorDb(profileId);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(LOCAL_VECTOR_STORE_NAME, 'readonly');
    const req = tx.objectStore(LOCAL_VECTOR_STORE_NAME).getAll();
    req.onsuccess = () => resolve((req.result as IndexedDbVectorRecord[]) || []);
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => db.close();
    tx.onabort = () => {
      db.close();
      reject(tx.error ?? new Error('IndexedDB local vector read aborted'));
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error);
    };
  });
}

/**
 * LocalVectorStore:
 * - In Electron desktop runtime: persists to profile-isolated SQLite (`node:sqlite`)
 *   via `window.electronAPI.vectorStore` IPC with in-memory contiguous Float32Array search.
 * - In Web runtime (no Electron IPC): falls back to profile-scoped browser IndexedDB
 *   with in-memory Float32Array cosine similarity search.
 */
export class LocalVectorStore implements VectorStore {
  private readonly profileId: string;
  private readonly modelId: string;

  constructor(options?: { profileId?: string; modelId?: string }) {
    this.profileId = options?.profileId || ACTIVE_PROFILE_ID;
    this.modelId = options?.modelId || '';
  }

  private getElectronBridge(): ModelScopedVectorStoreBridge | null {
    if (typeof window === 'undefined') return null;
    return (window.electronAPI?.vectorStore as ModelScopedVectorStoreBridge | undefined) ?? null;
  }

  async upsert(vectors: VectorizeVector[], signal?: AbortSignal): Promise<{ upserted: number }> {
    if (signal?.aborted) throw new Error('Aborted');
    if (!vectors.length) return { upserted: 0 };

    const bridge = this.getElectronBridge();
    if (bridge) {
      return bridge.upsert({
        profileId: this.profileId,
        vectors,
        modelId: this.modelId,
      });
    }

    if (!canUseIndexedDB()) {
      throw new Error('Local vector storage is unavailable in this environment');
    }

    const now = new Date().toISOString();
    let upserted = 0;
    await trackIdbWrite(
      (async () => {
        const db = await openLocalVectorDb(this.profileId);
        return new Promise<void>((resolve, reject) => {
          const tx = db.transaction(LOCAL_VECTOR_STORE_NAME, 'readwrite');
          const store = tx.objectStore(LOCAL_VECTOR_STORE_NAME);
          for (const item of vectors) {
            if (!item.id || !Array.isArray(item.values) || item.values.length === 0) continue;
            const record: IndexedDbVectorRecord = {
              id: item.id,
              vector: Float32Array.from(item.values),
              dimensions: item.values.length,
              modelId: this.modelId,
              metadata: item.metadata,
              updatedAt: now,
            };
            store.put(record);
            upserted += 1;
          }
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onabort = () => {
            db.close();
            reject(tx.error ?? new Error('IndexedDB local vector upsert aborted'));
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error);
          };
        });
      })(),
    );
    return { upserted };
  }

  async query(
    vector: number[],
    options: { topK?: number; threshold?: number } = {},
    signal?: AbortSignal,
  ): Promise<VectorQueryResult[]> {
    if (signal?.aborted) throw new Error('Aborted');
    if (!vector.length) return [];

    const { topK = 20, threshold = 0.35 } = options;
    const bridge = this.getElectronBridge();
    if (bridge) {
      const result = await bridge.query({
        profileId: this.profileId,
        vector,
        topK,
        threshold,
        modelId: this.modelId,
      });
      return result.matches || [];
    }

    const records = await idbReadAll(this.profileId);
    if (signal?.aborted) throw new Error('Aborted');
    if (records.length === 0) return [];

    const dims = vector.length;
    const matchingRecords = records.filter(
      (rec) => rec.dimensions === dims && recordMatchesModel(rec, this.modelId),
    );
    if (matchingRecords.length === 0) return [];

    const queryUnit = new Float32Array(dims);
    normalizeInto(vector, queryUnit, 0, dims);

    const matrix = new Float32Array(matchingRecords.length * dims);
    for (let i = 0; i < matchingRecords.length; i += 1) {
      const recVec = matchingRecords[i].vector;
      normalizeInto(recVec, matrix, i * dims, dims);
    }

    const scored: Array<{ index: number; score: number }> = [];
    for (let i = 0; i < matchingRecords.length; i += 1) {
      const offset = i * dims;
      let dot = 0;
      for (let d = 0; d < dims; d += 1) {
        dot += matrix[offset + d] * queryUnit[d];
      }
      if (dot >= threshold) {
        scored.push({ index: i, score: dot });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, topK).map((entry) => ({
      id: matchingRecords[entry.index].id,
      score: entry.score,
      metadata: matchingRecords[entry.index].metadata,
    }));
  }

  async delete(ids: string[], signal?: AbortSignal): Promise<{ deleted: number }> {
    if (signal?.aborted) throw new Error('Aborted');
    if (!ids.length) return { deleted: 0 };

    const bridge = this.getElectronBridge();
    if (bridge) {
      return bridge.delete({ profileId: this.profileId, ids, modelId: this.modelId });
    }

    if (!canUseIndexedDB()) return { deleted: 0 };
    let targetIds = ids;
    if (this.modelId) {
      const records = await idbReadAll(this.profileId);
      const allowedIds = new Set(
        records.filter((rec) => recordMatchesModel(rec, this.modelId)).map((rec) => rec.id),
      );
      targetIds = ids.filter((id) => allowedIds.has(id));
      if (targetIds.length === 0) return { deleted: 0 };
    }
    await trackIdbWrite(
      (async () => {
        const db = await openLocalVectorDb(this.profileId);
        return new Promise<void>((resolve, reject) => {
          const tx = db.transaction(LOCAL_VECTOR_STORE_NAME, 'readwrite');
          const store = tx.objectStore(LOCAL_VECTOR_STORE_NAME);
          for (const id of targetIds) {
            store.delete(id);
          }
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onabort = () => {
            db.close();
            reject(tx.error ?? new Error('IndexedDB local vector delete aborted'));
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error);
          };
        });
      })(),
    );
    return { deleted: targetIds.length };
  }

  async cleanup(keepIds: string[], signal?: AbortSignal): Promise<{ deleted: number }> {
    if (signal?.aborted) throw new Error('Aborted');
    const bridge = this.getElectronBridge();
    if (bridge) {
      return bridge.cleanup({ profileId: this.profileId, keepIds, modelId: this.modelId });
    }

    const keepSet = new Set(keepIds);
    const records = await idbReadAll(this.profileId);
    const toDelete = records
      .filter((rec) => recordMatchesModel(rec, this.modelId))
      .map((r) => r.id)
      .filter((id) => !keepSet.has(id));
    if (toDelete.length === 0) return { deleted: 0 };
    return this.delete(toDelete, signal);
  }

  async clear(signal?: AbortSignal): Promise<{ deleted: number }> {
    if (signal?.aborted) throw new Error('Aborted');
    const bridge = this.getElectronBridge();
    if (bridge) {
      return bridge.clear({ profileId: this.profileId, modelId: this.modelId });
    }

    if (!canUseIndexedDB()) return { deleted: 0 };
    const existing = await idbReadAll(this.profileId);
    if (this.modelId) {
      const toDelete = existing
        .filter((rec) => recordMatchesModel(rec, this.modelId))
        .map((rec) => rec.id);
      if (toDelete.length === 0) return { deleted: 0 };
      return this.delete(toDelete, signal);
    }
    await trackIdbWrite(
      (async () => {
        const db = await openLocalVectorDb(this.profileId);
        return new Promise<void>((resolve, reject) => {
          const tx = db.transaction(LOCAL_VECTOR_STORE_NAME, 'readwrite');
          tx.objectStore(LOCAL_VECTOR_STORE_NAME).clear();
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onabort = () => {
            db.close();
            reject(tx.error ?? new Error('IndexedDB local vector clear aborted'));
          };
          tx.onerror = () => {
            db.close();
            reject(tx.error);
          };
        });
      })(),
    );
    return { deleted: existing.length };
  }

  async getStatus(): Promise<VectorizeStatus> {
    const bridge = this.getElectronBridge();
    if (bridge) {
      const status = await bridge.getStatus({ profileId: this.profileId, modelId: this.modelId });
      return {
        vectorCount: status.vectorCount,
        dimensions: status.dimensions,
        modelId: status.modelId,
        storageBytes: status.storageBytes,
        dbPath: status.dbPath,
        engine: 'sqlite',
      };
    }

    const records = (await idbReadAll(this.profileId)).filter((rec) =>
      recordMatchesModel(rec, this.modelId),
    );
    let latest: IndexedDbVectorRecord | undefined;
    for (const rec of records) {
      if (!latest || String(rec.updatedAt || '') > String(latest.updatedAt || '')) {
        latest = rec;
      }
    }
    let approxBytes = 0;
    for (const rec of records) {
      approxBytes += rec.dimensions * 4 + JSON.stringify(rec.metadata).length;
    }
    return {
      vectorCount: records.length,
      dimensions: latest?.dimensions ?? 0,
      modelId: latest?.modelId || this.modelId || '',
      storageBytes: approxBytes,
      engine: 'indexeddb',
    };
  }
}
