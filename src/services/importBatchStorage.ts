import { scopedKey } from './profileStorage';
import type { PreviousRepoSnapshot } from '../features/migration/migrationDiffEngine';

const BATCHES_STORAGE_BASE_KEY = 'gsm_migration_import_batches_v1';
const REPO_META_STORAGE_BASE_KEY = 'gsm_migration_repo_meta_v1';
const MAX_STORED_BATCHES = 20;

export interface RepoImportMetadata {
  import_source: string;
  import_batch_id: string;
  imported_at: string;
}

export interface ImportBatchRecord {
  id: string;
  sourceId: string;
  sourceName: string;
  fileName: string;
  importedAt: string;
  addedCount: number;
  updatedCount: number;
  addedRepoIds: number[];
  updatedRepoSnapshots: Record<number, PreviousRepoSnapshot>;
  createdCategoryIds: string[];
  affectedFullNames: string[];
  undone?: boolean;
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors gracefully
  }
}

export const importBatchStorage = {
  listBatches(): ImportBatchRecord[] {
    const list = readJson<ImportBatchRecord[]>(scopedKey(BATCHES_STORAGE_BASE_KEY), []);
    return Array.isArray(list) ? list : [];
  },

  recordBatch(batch: ImportBatchRecord): ImportBatchRecord[] {
    const existing = this.listBatches();
    const next = [batch, ...existing.filter((item) => item.id !== batch.id)].slice(
      0,
      MAX_STORED_BATCHES,
    );
    writeJson(scopedKey(BATCHES_STORAGE_BASE_KEY), next);

    const metaMap = this.getRepoMetadataMap();
    for (const fullName of batch.affectedFullNames) {
      metaMap[fullName.toLowerCase()] = {
        import_source: batch.sourceId,
        import_batch_id: batch.id,
        imported_at: batch.importedAt,
      };
    }
    writeJson(scopedKey(REPO_META_STORAGE_BASE_KEY), metaMap);
    return next;
  },

  markBatchUndone(batchId: string): ImportBatchRecord[] {
    const existing = this.listBatches();
    const target = existing.find((item) => item.id === batchId);
    const next = existing.map((item) => (item.id === batchId ? { ...item, undone: true } : item));
    writeJson(scopedKey(BATCHES_STORAGE_BASE_KEY), next);

    if (target) {
      const metaMap = this.getRepoMetadataMap();
      for (const fullName of target.affectedFullNames) {
        const key = fullName.toLowerCase();
        if (metaMap[key]?.import_batch_id === batchId) {
          delete metaMap[key];
        }
      }
      writeJson(scopedKey(REPO_META_STORAGE_BASE_KEY), metaMap);
    }

    return next;
  },

  getRepoMetadataMap(): Record<string, RepoImportMetadata> {
    const map = readJson<Record<string, RepoImportMetadata>>(
      scopedKey(REPO_META_STORAGE_BASE_KEY),
      {},
    );
    return map && typeof map === 'object' ? map : {};
  },
};
