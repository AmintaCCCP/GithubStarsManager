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
const LOCAL_VECTOR_DB_VERSION = 2;

export interface LocalVectorModelBreakdownItem {
  modelId: string;
  vectorCount: number;
  dimensions: number;
}

export interface LocalVectorStoreStatus extends VectorizeStatus {
  totalVectorCount?: number;
  modelBreakdown?: LocalVectorModelBreakdownItem[];
}

interface IndexedDbVectorRecord {
  id: string;
  vector: Float32Array;
  dimensions: number;
  modelId: string;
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
    totalVectorCount?: number;
    dimensions: number;
    modelId?: string;
    modelBreakdown?: LocalVectorModelBreakdownItem[];
    storageBytes: number;
    dbPath: string;
    engine: 'sqlite';
  }>;
  clear: (payload: { profileId: string; modelId?: string }) => Promise<{ deleted: number }>;
}

function normalizeRecordModelId(modelId: unknown): string {
  return typeof modelId === 'string' ? modelId : '';
}

function recordMatchesModel(record: IndexedDbVectorRecord, modelId: string): boolean {
  if (!modelId) return true;
  const recordModelId = normalizeRecordModelId(record.modelId);
  // Legacy records predating modelId remain visible to the active model.
  return !recordModelId || recordModelId === modelId;
}

function deduplicateModelRecords(
  records: IndexedDbVectorRecord[],
  modelId: string,
): IndexedDbVectorRecord[] {
  if (!modelId) return records;
  const byId = new Map<string, IndexedDbVectorRecord>();
  for (const record of records) {
    const existing = byId.get(record.id);
    if (!existing) {
      byId.set(record.id, record);
      continue;
    }
    const existingExact = normalizeRecordModelId(existing.modelId) === modelId;
    const candidateExact = normalizeRecordModelId(record.modelId) === modelId;
    if (
      (candidateExact && !existingExact) ||
      (candidateExact === existingExact &&
        String(record.updatedAt || '') > String(existing.updatedAt || ''))
    ) {
      byId.set(record.id, record);
    }
  }
  return Array.from(byId.values());
}

function buildModelBreakdown(records: IndexedDbVectorRecord[]): LocalVectorModelBreakdownItem[] {
  const byModel = new Map<string, { vectorCount: number; dimensions: number }>();
  for (const rec of records) {
    const key = normalizeRecordModelId(rec.modelId);
    const current = byModel.get(key);
    if (!current) {
      byModel.set(key, { vectorCount: 1, dimensions: rec.dimensions });
    } else {
      current.vectorCount += 1;
      if (rec.dimensions > current.dimensions) {
        current.dimensions = rec.dimensions;
      }
    }
  }
  return Array.from(byModel.entries())
    .map(([modelId, info]) => ({
      modelId,
      vectorCount: info.vectorCount,
      dimensions: info.dimensions,
    }))
    .sort((a, b) => b.vectorCount - a.vectorCount || a.modelId.localeCompare(b.modelId));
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
    request.onupgradeneeded = (event) => {
      const db = request.result;
      const oldVersion = event.oldVersion;
      if (!db.objectStoreNames.contains(LOCAL_VECTOR_STORE_NAME)) {
        const store = db.createObjectStore(LOCAL_VECTOR_STORE_NAME, {
          keyPath: ['id', 'modelId'],
        });
        store.createIndex('by_model', 'modelId', { unique: false });
        return;
      }

      if (oldVersion < 2 && request.transaction) {
        const oldStore = request.transaction.objectStore(LOCAL_VECTOR_STORE_NAME);
        const getAllReq = oldStore.getAll();
        getAllReq.onsuccess = () => {
          const legacyRecords = (getAllReq.result as Array<Partial<IndexedDbVectorRecord>>) || [];
          db.deleteObjectStore(LOCAL_VECTOR_STORE_NAME);
          const nextStore = db.createObjectStore(LOCAL_VECTOR_STORE_NAME, {
            keyPath: ['id', 'modelId'],
          });
          nextStore.createIndex('by_model', 'modelId', { unique: false });
          for (const rec of legacyRecords) {
            if (!rec || typeof rec.id !== 'string' || !rec.id) continue;
            nextStore.put({
              ...rec,
              modelId: normalizeRecordModelId(rec.modelId),
            });
          }
        };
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
    const matchingRecords = deduplicateModelRecords(
      records.filter((rec) => rec.dimensions === dims && recordMatchesModel(rec, this.modelId)),
      this.modelId,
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

  private async deleteCompositeKeys(keys: Array<[string, string]>): Promise<number> {
    if (keys.length === 0 || !canUseIndexedDB()) return 0;
    await trackIdbWrite(
      (async () => {
        const db = await openLocalVectorDb(this.profileId);
        return new Promise<void>((resolve, reject) => {
          const tx = db.transaction(LOCAL_VECTOR_STORE_NAME, 'readwrite');
          const store = tx.objectStore(LOCAL_VECTOR_STORE_NAME);
          for (const key of keys) {
            store.delete(key);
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
    return keys.length;
  }

  async delete(ids: string[], signal?: AbortSignal): Promise<{ deleted: number }> {
    if (signal?.aborted) throw new Error('Aborted');
    if (!ids.length) return { deleted: 0 };

    const bridge = this.getElectronBridge();
    if (bridge) {
      return bridge.delete({ profileId: this.profileId, ids, modelId: this.modelId });
    }

    if (!canUseIndexedDB()) return { deleted: 0 };
    const idSet = new Set(ids);
    const records = await idbReadAll(this.profileId);
    const keysToDelete: Array<[string, string]> = records
      .filter((rec) => idSet.has(rec.id) && recordMatchesModel(rec, this.modelId))
      .map((rec) => [rec.id, normalizeRecordModelId(rec.modelId)]);
    if (keysToDelete.length === 0) return { deleted: 0 };
    const deleted = await this.deleteCompositeKeys(keysToDelete);
    return { deleted };
  }

  async cleanup(keepIds: string[], signal?: AbortSignal): Promise<{ deleted: number }> {
    if (signal?.aborted) throw new Error('Aborted');
    const bridge = this.getElectronBridge();
    if (bridge) {
      return bridge.cleanup({ profileId: this.profileId, keepIds, modelId: this.modelId });
    }

    const keepSet = new Set(keepIds);
    const records = await idbReadAll(this.profileId);
    const keysToDelete: Array<[string, string]> = records
      .filter((rec) => recordMatchesModel(rec, this.modelId) && !keepSet.has(rec.id))
      .map((rec) => [rec.id, normalizeRecordModelId(rec.modelId)]);
    if (keysToDelete.length === 0) return { deleted: 0 };
    const deleted = await this.deleteCompositeKeys(keysToDelete);
    return { deleted };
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
      const keysToDelete: Array<[string, string]> = existing
        .filter((rec) => recordMatchesModel(rec, this.modelId))
        .map((rec) => [rec.id, normalizeRecordModelId(rec.modelId)]);
      if (keysToDelete.length === 0) return { deleted: 0 };
      const deleted = await this.deleteCompositeKeys(keysToDelete);
      return { deleted };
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

  async getStatus(): Promise<LocalVectorStoreStatus> {
    const bridge = this.getElectronBridge();
    if (bridge) {
      const status = await bridge.getStatus({ profileId: this.profileId, modelId: this.modelId });
      return {
        vectorCount: status.vectorCount,
        totalVectorCount: status.totalVectorCount ?? status.vectorCount,
        dimensions: status.dimensions,
        modelId: status.modelId || this.modelId || '',
        modelBreakdown: status.modelBreakdown,
        storageBytes: status.storageBytes,
        dbPath: status.dbPath,
        engine: 'sqlite',
      };
    }

    const allRecords = await idbReadAll(this.profileId);
    const records = deduplicateModelRecords(
      allRecords.filter((rec) => recordMatchesModel(rec, this.modelId)),
      this.modelId,
    );
    let latest: IndexedDbVectorRecord | undefined;
    for (const rec of records) {
      if (!latest || String(rec.updatedAt || '') > String(latest.updatedAt || '')) {
        latest = rec;
      }
    }
    let approxBytes = 0;
    for (const rec of allRecords) {
      approxBytes += rec.dimensions * 4 + JSON.stringify(rec.metadata).length;
    }
    return {
      vectorCount: records.length,
      totalVectorCount: allRecords.length,
      dimensions: latest?.dimensions ?? 0,
      modelId: latest?.modelId || this.modelId || '',
      modelBreakdown: buildModelBreakdown(allRecords),
      storageBytes: approxBytes,
      engine: 'indexeddb',
    };
  }
}
