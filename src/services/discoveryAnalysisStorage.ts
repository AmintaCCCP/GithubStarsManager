import { isValidGitHubRepositoryId } from '../utils/repositoryIdentity';
import { canUseIndexedDB, createIndexedDbClient } from './indexedDbClient';

export interface DiscoveryAnalysisData {
  ai_summary?: string;
  ai_tags?: string[];
  ai_platforms?: string[];
  analyzed_at?: string;
  analysis_failed?: boolean;
  analysis_error?: string;
}

export type DiscoveryAnalysisStorageEvent = {
  type: 'save' | 'delete' | 'purge' | 'clear';
};

type DiscoveryAnalysisListener = (event: DiscoveryAnalysisStorageEvent) => void;

const DB_NAME = 'github-stars-discovery-analysis';
const STORE_NAME = 'analysis';
const DB_VERSION = 1;
const MS_PER_DAY = 86_400_000;
const TX_TIMEOUT_MS = 3000;

const listeners = new Set<DiscoveryAnalysisListener>();

const notify = (event: DiscoveryAnalysisStorageEvent): void => {
  for (const listener of Array.from(listeners)) {
    try {
      listener(event);
    } catch (error) {
      console.warn('[discoveryAnalysisStorage] subscriber error:', error);
    }
  }
};

const dbClient = createIndexedDbClient({
  dbName: DB_NAME,
  version: DB_VERSION,
  stores: [STORE_NAME],
  timeoutLabel: 'DiscoveryAnalysisStorage',
});

export const discoveryAnalysisStorage = {
  async saveAnalysis(repoId: number, data: DiscoveryAnalysisData): Promise<void> {
    if (!isValidGitHubRepositoryId(repoId) || !canUseIndexedDB()) return;
    try {
      await dbClient.runWriteTx(STORE_NAME, TX_TIMEOUT_MS, (store) => {
        store.put(JSON.stringify(data), repoId);
      });
      notify({ type: 'save' });
    } catch (e) {
      console.warn('[discoveryAnalysisStorage] saveAnalysis failed:', e);
    }
  },

  async loadAnalysis(repoId: number): Promise<DiscoveryAnalysisData | null> {
    if (!isValidGitHubRepositoryId(repoId) || !canUseIndexedDB()) return null;
    try {
      const raw = await dbClient.runGetTx<string>(STORE_NAME, TX_TIMEOUT_MS, repoId);
      if (!raw) return null;
      try {
        return JSON.parse(raw) as DiscoveryAnalysisData;
      } catch {
        return null;
      }
    } catch (e) {
      console.warn('[discoveryAnalysisStorage] loadAnalysis failed:', e);
      return null;
    }
  },

  async loadAllAnalyses(): Promise<Map<number, DiscoveryAnalysisData>> {
    const result = new Map<number, DiscoveryAnalysisData>();
    if (!canUseIndexedDB()) return result;

    try {
      await dbClient.runCursorTx(STORE_NAME, TX_TIMEOUT_MS, (value, key) => {
        if (!isValidGitHubRepositoryId(key) || typeof value !== 'string') return;
        try {
          result.set(key, JSON.parse(value) as DiscoveryAnalysisData);
        } catch {
          // skip corrupted entries
        }
      });
    } catch (e) {
      console.warn('[discoveryAnalysisStorage] loadAllAnalyses failed:', e);
    }

    return result;
  },

  async deleteAnalysis(repoId: number): Promise<void> {
    if (!isValidGitHubRepositoryId(repoId) || !canUseIndexedDB()) return;
    try {
      await dbClient.runWriteTx(STORE_NAME, TX_TIMEOUT_MS, (store) => {
        store.delete(repoId);
      });
      notify({ type: 'delete' });
    } catch (e) {
      console.warn('[discoveryAnalysisStorage] deleteAnalysis failed:', e);
    }
  },

  async count(): Promise<number> {
    if (!canUseIndexedDB()) return 0;
    try {
      let validCount = 0;
      await dbClient.runCursorTx(STORE_NAME, TX_TIMEOUT_MS, (_value, key) => {
        if (isValidGitHubRepositoryId(key)) validCount++;
      });
      return validCount;
    } catch (e) {
      console.warn('[discoveryAnalysisStorage] count failed:', e);
      return 0;
    }
  },

  async clearAll(): Promise<void> {
    if (!canUseIndexedDB()) return;
    await dbClient.runWriteTx(STORE_NAME, TX_TIMEOUT_MS, (store) => {
      store.clear();
    });
    notify({ type: 'clear' });
  },

  async purgeExpired(retentionDays: number, now?: number): Promise<number> {
    if (!Number.isFinite(retentionDays) || retentionDays <= 0) return 0;
    if (!canUseIndexedDB()) return 0;

    const currentNow = now ?? Date.now();
    const ttlMs = retentionDays * MS_PER_DAY;
    let deletedCount = 0;

    try {
      await dbClient.runWriteTx(STORE_NAME, TX_TIMEOUT_MS, (store) => {
        const req = store.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) return;

          const raw = cursor.value;
          if (typeof raw === 'string') {
            try {
              const entry = JSON.parse(raw) as DiscoveryAnalysisData;
              if (typeof entry?.analyzed_at === 'string') {
                const analyzedAtMs = Date.parse(entry.analyzed_at);
                if (Number.isFinite(analyzedAtMs) && currentNow - analyzedAtMs > ttlMs) {
                  cursor.delete();
                  deletedCount++;
                }
              }
            } catch {
              // skip corrupted entries
            }
          }

          cursor.continue();
        };
      });

      if (deletedCount > 0) {
        notify({ type: 'purge' });
      }
    } catch (e) {
      console.warn('[discoveryAnalysisStorage] purgeExpired failed:', e);
      return 0;
    }

    return deletedCount;
  },

  subscribe(listener: DiscoveryAnalysisListener): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};
