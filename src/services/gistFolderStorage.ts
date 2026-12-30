import type { GistFolder } from '../types';
import { sanitizeFolders } from '../utils/gistFolderUtils';
import { canUseIndexedDB, createIndexedDbClient } from './indexedDbClient';
import { trackIdbWrite } from './indexedDbStorage';
import { scopedKey } from './profileStorage';

export interface GistFolderSnapshot {
  folders: GistFolder[];
  snippetFolderMap: Record<string, string>;
}

const DB_NAME = scopedKey('github-stars-gist-folders');
const DB_VERSION = 1;
const SNAPSHOT_STORE = 'folders_snapshot';
const SNAPSHOT_KEY = 'default';
const FALLBACK_STORAGE_KEY = scopedKey('gsm:gist-folders:v1');

const dbClient = createIndexedDbClient({
  dbName: DB_NAME,
  version: DB_VERSION,
  stores: [SNAPSHOT_STORE],
  timeoutLabel: 'gistFolderStorage',
});

const EMPTY_SNAPSHOT: GistFolderSnapshot = {
  folders: [],
  snippetFolderMap: {},
};

const normalizeSnapshot = (
  raw: Partial<GistFolderSnapshot> | null | undefined,
): GistFolderSnapshot => {
  if (!raw || typeof raw !== 'object') {
    return { folders: [], snippetFolderMap: {} };
  }
  const folders = Array.isArray(raw.folders) ? sanitizeFolders(raw.folders) : [];
  const validFolderIds = new Set(folders.map((folder) => folder.id));
  const snippetFolderMap: Record<string, string> = {};
  if (
    raw.snippetFolderMap &&
    typeof raw.snippetFolderMap === 'object' &&
    !Array.isArray(raw.snippetFolderMap)
  ) {
    for (const [snippetId, folderId] of Object.entries(raw.snippetFolderMap)) {
      if (
        typeof snippetId === 'string' &&
        typeof folderId === 'string' &&
        validFolderIds.has(folderId)
      ) {
        snippetFolderMap[snippetId] = folderId;
      }
    }
  }
  return { folders, snippetFolderMap };
};

const readFallbackSnapshot = (): GistFolderSnapshot => {
  try {
    if (typeof localStorage === 'undefined') return { ...EMPTY_SNAPSHOT };
    const raw = localStorage.getItem(FALLBACK_STORAGE_KEY);
    if (!raw) return { ...EMPTY_SNAPSHOT };
    return normalizeSnapshot(JSON.parse(raw) as Partial<GistFolderSnapshot>);
  } catch {
    return { ...EMPTY_SNAPSHOT };
  }
};

const writeFallbackSnapshot = (snapshot: GistFolderSnapshot): void => {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(FALLBACK_STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // Ignore quota errors
  }
};

const clearFallbackSnapshot = (): void => {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(FALLBACK_STORAGE_KEY);
  } catch {
    // Ignore
  }
};

export const gistFolderStorage = {
  async loadSnapshot(): Promise<GistFolderSnapshot> {
    if (!canUseIndexedDB()) {
      return readFallbackSnapshot();
    }
    try {
      const stored = await dbClient.runGetTx<GistFolderSnapshot>(
        SNAPSHOT_STORE,
        10_000,
        SNAPSHOT_KEY,
      );
      if (stored) {
        return normalizeSnapshot(stored);
      }
      const fallback = readFallbackSnapshot();
      if (fallback.folders.length > 0 || Object.keys(fallback.snippetFolderMap).length > 0) {
        await this.saveSnapshot(fallback);
        clearFallbackSnapshot();
        return fallback;
      }
      return { folders: [], snippetFolderMap: {} };
    } catch (error) {
      console.warn('[gistFolderStorage] loadSnapshot failed, falling back to localStorage:', error);
      return readFallbackSnapshot();
    }
  },

  async saveSnapshot(snapshot: GistFolderSnapshot): Promise<void> {
    const normalized = normalizeSnapshot(snapshot);
    if (!canUseIndexedDB()) {
      writeFallbackSnapshot(normalized);
      return;
    }
    await trackIdbWrite(
      (async () => {
        try {
          await dbClient.runWriteTx(SNAPSHOT_STORE, 10_000, (store) => {
            store.put(normalized, SNAPSHOT_KEY);
          });
          clearFallbackSnapshot();
        } catch (error) {
          console.warn(
            '[gistFolderStorage] saveSnapshot failed, using localStorage fallback:',
            error,
          );
          writeFallbackSnapshot(normalized);
        }
      })(),
    );
  },

  async clearAll(): Promise<void> {
    clearFallbackSnapshot();
    if (!canUseIndexedDB()) return;
    await trackIdbWrite(
      dbClient.runWriteTx(SNAPSHOT_STORE, 10_000, (store) => {
        store.clear();
      }),
    );
  },
};
