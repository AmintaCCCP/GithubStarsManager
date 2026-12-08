import type { AppLanguage } from '../i18n/languages';
import { scopedKey } from './profileStorage';

export interface ReleaseSummaryCacheEntry {
  key: string;
  releaseId: number;
  repoFullName: string;
  tagName: string;
  language: AppLanguage;
  bodyHash: string;
  content: string;
  model?: string;
  configName?: string;
  createdAt: number;
  updatedAt: number;
}

export type ReleaseSummaryCacheEvent = {
  type: 'set' | 'delete' | 'purge' | 'clear';
};

type ReleaseSummaryCacheListener = (event: ReleaseSummaryCacheEvent) => void;

const DB_NAME = scopedKey('github-stars-release-summary-cache');
const DB_VERSION = 1;
const STORE_NAME = 'summaries';
const MAX_ENTRIES = 1000;
const MS_PER_DAY = 86_400_000;
const DEFAULT_TX_TIMEOUT_MS = 5000;

const memoryCache = new Map<string, ReleaseSummaryCacheEntry>();
const listeners = new Set<ReleaseSummaryCacheListener>();
let hydrated = false;
let hydratePromise: Promise<void> | null = null;
let mutationEpoch = 0;
let hasPersistedBacking = false;

const isValidCacheEntry = (value: unknown): value is ReleaseSummaryCacheEntry => {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<ReleaseSummaryCacheEntry>;
  return (
    typeof entry.key === 'string' &&
    typeof entry.bodyHash === 'string' &&
    typeof entry.content === 'string' &&
    typeof entry.updatedAt === 'number' &&
    Number.isFinite(entry.updatedAt)
  );
};

const makeKey = (releaseId: number, language: AppLanguage): string => `${releaseId}:${language}`;

export const hashReleaseBody = (body: string): string => {
  const trimmed = body.trim();
  let hash = 0x811c9dc5;
  for (let i = 0; i < trimmed.length; i++) {
    hash ^= trimmed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const hex = (hash >>> 0).toString(16).padStart(8, '0');
  return `${trimmed.length}:${hex}`;
};

const canUseIndexedDB = (): boolean =>
  typeof window !== 'undefined' && typeof window.indexedDB !== 'undefined' && window.indexedDB !== null;

const openDb = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => {
      hasPersistedBacking = true;
      resolve(request.result);
    };
    request.onerror = () => reject(request.error ?? new Error('Failed to open releaseSummaryCacheStorage'));
  });

const withTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs: number,
  onLate?: (value: T) => void,
): Promise<T> => {
  let isSettled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const wrappedPromise = promise
    .then((value) => {
      if (isSettled && onLate) {
        onLate(value);
      }
      return value;
    })
    .catch((error) => {
      if (isSettled && onLate) {
        console.warn('[releaseSummaryCacheStorage] Late error after timeout:', error);
      }
      throw error;
    });

  try {
    const timeoutPromise = new Promise<T>((_, reject) => {
      timer = setTimeout(() => {
        isSettled = true;
        reject(new Error('releaseSummaryCacheStorage timeout'));
      }, timeoutMs);
    });
    return await Promise.race([wrappedPromise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

const guardTx = (
  tx: IDBTransaction,
  timeoutMs: number,
  reject: (reason: Error) => void,
): (() => boolean) => {
  let settled = false;
  const timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    try {
      tx.abort();
    } catch {
      // transaction may already be finished
    }
    reject(new Error('releaseSummaryCacheStorage timeout'));
  }, timeoutMs);

  return () => {
    if (settled) return false;
    settled = true;
    clearTimeout(timer);
    return true;
  };
};

const runWriteTx = async (
  timeoutMs: number,
  execute: (store: IDBObjectStore) => void,
): Promise<void> => {
  if (!canUseIndexedDB()) throw new Error('IndexedDB unavailable');
  const db = await withTimeout(openDb(), timeoutMs, (lateDb) => lateDb.close());
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const settle = guardTx(tx, timeoutMs, reject);
      try {
        execute(tx.objectStore(STORE_NAME));
      } catch (error) {
        if (settle()) reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      tx.oncomplete = () => {
        if (settle()) resolve();
      };
      tx.onerror = () => {
        if (settle()) reject(tx.error ?? new Error('transaction error'));
      };
      tx.onabort = () => {
        if (settle()) reject(tx.error ?? new Error('transaction aborted'));
      };
    });
  } finally {
    db.close();
  }
};

const runGetTx = async <T>(
  timeoutMs: number,
  key: IDBValidKey,
): Promise<T | undefined> => {
  if (!canUseIndexedDB()) throw new Error('IndexedDB unavailable');
  const db = await withTimeout(openDb(), timeoutMs, (lateDb) => lateDb.close());
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const settle = guardTx(tx, timeoutMs, reject);
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => {
        if (settle()) resolve(req.result as T | undefined);
      };
      req.onerror = () => {
        if (settle()) reject(req.error ?? new Error('request error'));
      };
      tx.onerror = () => {
        if (settle()) reject(tx.error ?? new Error('transaction error'));
      };
      tx.onabort = () => {
        if (settle()) reject(tx.error ?? new Error('transaction aborted'));
      };
    });
  } finally {
    db.close();
  }
};

const runGetAllKeysTx = async (timeoutMs: number): Promise<string[]> => {
  if (!canUseIndexedDB()) throw new Error('IndexedDB unavailable');
  const db = await withTimeout(openDb(), timeoutMs, (lateDb) => lateDb.close());
  try {
    return await new Promise<string[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const settle = guardTx(tx, timeoutMs, reject);
      const req = tx.objectStore(STORE_NAME).getAllKeys();
      req.onsuccess = () => {
        if (settle()) resolve(req.result.map((key) => String(key)));
      };
      req.onerror = () => {
        if (settle()) reject(req.error ?? new Error('request error'));
      };
      tx.onerror = () => {
        if (settle()) reject(tx.error ?? new Error('transaction error'));
      };
      tx.onabort = () => {
        if (settle()) reject(tx.error ?? new Error('transaction aborted'));
      };
    });
  } finally {
    db.close();
  }
};

const runCursorTx = async (
  timeoutMs: number,
  visit: (value: unknown, key: IDBValidKey) => void,
): Promise<void> => {
  if (!canUseIndexedDB()) throw new Error('IndexedDB unavailable');
  const db = await withTimeout(openDb(), timeoutMs, (lateDb) => lateDb.close());
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const settle = guardTx(tx, timeoutMs, reject);
      const req = tx.objectStore(STORE_NAME).openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          if (settle()) resolve();
          return;
        }
        try {
          visit(cursor.value, cursor.key);
        } catch (error) {
          if (settle()) reject(error instanceof Error ? error : new Error(String(error)));
          return;
        }
        cursor.continue();
      };
      req.onerror = () => {
        if (settle()) reject(req.error ?? new Error('request error'));
      };
      tx.onerror = () => {
        if (settle()) reject(tx.error ?? new Error('transaction error'));
      };
      tx.onabort = () => {
        if (settle()) reject(tx.error ?? new Error('transaction aborted'));
      };
    });
  } finally {
    db.close();
  }
};

const ensureHydrated = async (): Promise<void> => {
  if (hydrated || !canUseIndexedDB()) return;
  if (!hydratePromise) {
    hydratePromise = (async () => {
      try {
        await runCursorTx(10_000, (value, key) => {
          if (isValidCacheEntry(value)) {
            const entryKey = String(key);
            const existing = memoryCache.get(entryKey);
            if (!existing || value.updatedAt > existing.updatedAt) {
              memoryCache.set(entryKey, value);
            }
          }
        });
        hydrated = true;
      } catch (error) {
        console.warn('[releaseSummaryCacheStorage] hydration failed:', error);
      } finally {
        hydratePromise = null;
      }
    })();
  }
  await hydratePromise;
};

const notify = (event: ReleaseSummaryCacheEvent): void => {
  for (const listener of Array.from(listeners)) {
    try {
      listener(event);
    } catch (error) {
      console.warn('[releaseSummaryCacheStorage] subscriber error:', error);
    }
  }
};

export const releaseSummaryCacheStorage = {
  async get(
    releaseId: number,
    language: AppLanguage,
    bodyHash: string,
    retentionDays: number,
  ): Promise<ReleaseSummaryCacheEntry | null> {
    const key = makeKey(releaseId, language);
    let entry = memoryCache.get(key);

    if (!entry && canUseIndexedDB()) {
      const epoch = mutationEpoch;
      try {
        const stored = await runGetTx<unknown>(DEFAULT_TX_TIMEOUT_MS, key);
        if (epoch !== mutationEpoch) {
          return null;
        }
        if (isValidCacheEntry(stored)) {
          entry = stored;
          memoryCache.set(key, stored);
        } else if (stored !== undefined) {
          try {
            await runWriteTx(DEFAULT_TX_TIMEOUT_MS, (store) => {
              store.delete(key);
            });
          } catch (error) {
            console.warn('[releaseSummaryCacheStorage] failed to delete malformed entry:', error);
          }
          return null;
        }
      } catch (error) {
        console.warn('[releaseSummaryCacheStorage] get failed:', error);
      }
    }

    if (!entry) return null;
    if (!isValidCacheEntry(entry)) {
      memoryCache.delete(key);
      return null;
    }

    const isBodyMatch = entry.bodyHash === bodyHash;
    const isExpired = retentionDays > 0 && Date.now() - entry.updatedAt > retentionDays * MS_PER_DAY;
    if (!isBodyMatch || isExpired) {
      memoryCache.delete(key);
      if (canUseIndexedDB()) {
        try {
          await runWriteTx(DEFAULT_TX_TIMEOUT_MS, (store) => {
            store.delete(key);
          });
        } catch (error) {
          console.warn('[releaseSummaryCacheStorage] failed to delete stale entry:', error);
        }
      }
      return null;
    }

    return entry;
  },

  async set(
    input: Omit<ReleaseSummaryCacheEntry, 'key' | 'createdAt' | 'updatedAt'> & {
      createdAt?: number;
      updatedAt?: number;
    },
  ): Promise<ReleaseSummaryCacheEntry> {
    await ensureHydrated();

    const key = makeKey(input.releaseId, input.language);
    const now = Date.now();
    const existing = memoryCache.get(key);
    const entry: ReleaseSummaryCacheEntry = {
      ...input,
      key,
      createdAt: input.createdAt ?? existing?.createdAt ?? now,
      updatedAt: input.updatedAt ?? now,
    };

    mutationEpoch++;
    if (memoryCache.has(key)) {
      memoryCache.delete(key);
    }
    memoryCache.set(key, entry);

    const evictedKeys: string[] = [];
    if (memoryCache.size > MAX_ENTRIES) {
      const excess = memoryCache.size - MAX_ENTRIES;
      const sortedByOldest = Array.from(memoryCache.values()).sort(
        (a, b) => a.updatedAt - b.updatedAt,
      );
      for (let i = 0; i < excess; i++) {
        const victim = sortedByOldest[i];
        if (!victim) break;
        memoryCache.delete(victim.key);
        evictedKeys.push(victim.key);
      }
    }

    if (canUseIndexedDB()) {
      try {
        await runWriteTx(DEFAULT_TX_TIMEOUT_MS, (store) => {
          store.put(entry, key);
          for (const evictedKey of evictedKeys) {
            store.delete(evictedKey);
          }
        });
      } catch (error) {
        console.warn('[releaseSummaryCacheStorage] set failed:', error);
      }
    }

    notify({ type: 'set' });
    return entry;
  },

  async delete(releaseId: number, language: AppLanguage): Promise<void> {
    const key = makeKey(releaseId, language);
    mutationEpoch++;
    memoryCache.delete(key);

    if (canUseIndexedDB()) {
      try {
        await runWriteTx(DEFAULT_TX_TIMEOUT_MS, (store) => {
          store.delete(key);
        });
      } catch (error) {
        console.warn('[releaseSummaryCacheStorage] delete failed:', error);
      }
    }

    notify({ type: 'delete' });
  },

  async purgeExpired(retentionDays: number, now?: number): Promise<number> {
    if (!Number.isFinite(retentionDays) || retentionDays <= 0) return 0;

    await ensureHydrated();

    const currentNow = now ?? Date.now();
    const ttlMs = retentionDays * MS_PER_DAY;
    const expiredEntries: Array<[string, number]> = [];

    for (const [key, entry] of memoryCache.entries()) {
      if (currentNow - entry.updatedAt > ttlMs) {
        expiredEntries.push([key, entry.updatedAt]);
      }
    }

    if (expiredEntries.length === 0) return 0;

    if (canUseIndexedDB()) {
      try {
        await runWriteTx(DEFAULT_TX_TIMEOUT_MS, (store) => {
          for (const [key] of expiredEntries) {
            store.delete(key);
          }
        });
      } catch (error) {
        console.warn('[releaseSummaryCacheStorage] purgeExpired failed:', error);
        return 0;
      }
    }

    mutationEpoch++;
    let removed = 0;
    for (const [key, updatedAt] of expiredEntries) {
      const current = memoryCache.get(key);
      if (current && current.updatedAt === updatedAt) {
        memoryCache.delete(key);
        removed++;
      }
    }

    if (removed > 0) {
      notify({ type: 'purge' });
    }
    return removed;
  },

  async count(): Promise<number> {
    if (!canUseIndexedDB()) return memoryCache.size;
    try {
      const diskKeys = await runGetAllKeysTx(DEFAULT_TX_TIMEOUT_MS);
      const mergedKeys = new Set<string>(diskKeys);
      for (const key of memoryCache.keys()) {
        mergedKeys.add(key);
      }
      return mergedKeys.size;
    } catch (error) {
      console.warn('[releaseSummaryCacheStorage] count failed:', error);
      return memoryCache.size;
    }
  },

  async clearAll(): Promise<void> {
    if (hydratePromise) {
      await hydratePromise.catch(() => undefined);
    }

    if (canUseIndexedDB()) {
      await runWriteTx(DEFAULT_TX_TIMEOUT_MS, (store) => {
        store.clear();
      });
      mutationEpoch++;
      memoryCache.clear();
      hydrated = true;
      notify({ type: 'clear' });
      return;
    }

    if (hasPersistedBacking) {
      throw new Error('IndexedDB unavailable: cannot verify persistent cache clear');
    }

    mutationEpoch++;
    memoryCache.clear();
    notify({ type: 'clear' });
  },

  subscribe(listener: ReleaseSummaryCacheListener): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },

  __resetForTests(): void {
    memoryCache.clear();
    listeners.clear();
    hydrated = false;
    hydratePromise = null;
    mutationEpoch = 0;
    hasPersistedBacking = false;
  },
};
