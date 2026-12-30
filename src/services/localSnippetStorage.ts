import type { Gist } from '../types';
import { canUseIndexedDB, createIndexedDbClient } from './indexedDbClient';
import { trackIdbWrite } from './indexedDbStorage';
import { scopedKey } from './profileStorage';

const DB_NAME = scopedKey('github-stars-local-snippets');
const DB_VERSION = 1;
const SNIPPETS_STORE = 'snippets';
const FALLBACK_STORAGE_KEY = scopedKey('gsm:local-snippets:v1');

const dbClient = createIndexedDbClient({
  dbName: DB_NAME,
  version: DB_VERSION,
  stores: [SNIPPETS_STORE],
  timeoutLabel: 'localSnippetStorage',
});

const readFallbackSnippets = (): Gist[] => {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(FALLBACK_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Gist =>
        Boolean(item && typeof item === 'object' && typeof item.id === 'string'),
      )
      .map((item) => ({ ...item, storageScope: 'local' as const }));
  } catch {
    return [];
  }
};

const writeFallbackSnippets = (snippets: Gist[]): void => {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(FALLBACK_STORAGE_KEY, JSON.stringify(snippets));
  } catch {
    // Ignore storage quota errors
  }
};

const clearFallbackSnippets = (): void => {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(FALLBACK_STORAGE_KEY);
  } catch {
    // Ignore
  }
};

const normalizeLocalSnippet = (snippet: Gist): Gist => ({
  ...snippet,
  storageScope: 'local',
  public: false,
  html_url: snippet.html_url || '',
  localUpdatedAt: snippet.localUpdatedAt ?? snippet.updated_at,
});

export const localSnippetStorage = {
  async loadAll(): Promise<Gist[]> {
    if (!canUseIndexedDB()) {
      return readFallbackSnippets();
    }
    try {
      const result: Gist[] = [];
      await dbClient.runCursorTx(SNIPPETS_STORE, 10_000, (value) => {
        const item = value as Gist | null | undefined;
        if (item && typeof item.id === 'string') {
          result.push(normalizeLocalSnippet(item));
        }
      });
      if (result.length > 0) {
        return result.sort(
          (a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime(),
        );
      }
      const fallback = readFallbackSnippets();
      if (fallback.length > 0) {
        await this.replaceAll(fallback);
        clearFallbackSnippets();
        return fallback;
      }
      return [];
    } catch (error) {
      console.warn('[localSnippetStorage] loadAll failed, falling back to localStorage:', error);
      return readFallbackSnippets();
    }
  },

  async saveSnippet(snippet: Gist): Promise<void> {
    const normalized = normalizeLocalSnippet(snippet);
    if (!canUseIndexedDB()) {
      const existing = readFallbackSnippets().filter((item) => item.id !== normalized.id);
      writeFallbackSnippets([normalized, ...existing]);
      return;
    }
    await trackIdbWrite(
      (async () => {
        try {
          await dbClient.runWriteTx(SNIPPETS_STORE, 10_000, (store) => {
            store.put(normalized, normalized.id);
          });
        } catch (error) {
          console.warn(
            '[localSnippetStorage] saveSnippet failed, using localStorage fallback:',
            error,
          );
          const existing = readFallbackSnippets().filter((item) => item.id !== normalized.id);
          writeFallbackSnippets([normalized, ...existing]);
        }
      })(),
    );
  },

  async replaceAll(snippets: readonly Gist[]): Promise<void> {
    const normalized = snippets.map(normalizeLocalSnippet);
    if (!canUseIndexedDB()) {
      writeFallbackSnippets(normalized);
      return;
    }
    await trackIdbWrite(
      (async () => {
        try {
          await dbClient.runWriteTx(SNIPPETS_STORE, 10_000, (store) => {
            store.clear();
            for (const snippet of normalized) {
              store.put(snippet, snippet.id);
            }
          });
          clearFallbackSnippets();
        } catch (error) {
          console.warn(
            '[localSnippetStorage] replaceAll failed, using localStorage fallback:',
            error,
          );
          writeFallbackSnippets(normalized);
        }
      })(),
    );
  },

  async deleteSnippet(snippetId: string): Promise<void> {
    if (!canUseIndexedDB()) {
      const remaining = readFallbackSnippets().filter((item) => item.id !== snippetId);
      writeFallbackSnippets(remaining);
      return;
    }
    await trackIdbWrite(
      (async () => {
        try {
          await dbClient.runWriteTx(SNIPPETS_STORE, 10_000, (store) => {
            store.delete(snippetId);
          });
        } catch (error) {
          console.warn('[localSnippetStorage] deleteSnippet failed, updating fallback:', error);
          const remaining = readFallbackSnippets().filter((item) => item.id !== snippetId);
          writeFallbackSnippets(remaining);
        }
      })(),
    );
  },

  async clearAll(): Promise<void> {
    clearFallbackSnippets();
    if (!canUseIndexedDB()) return;
    await trackIdbWrite(
      dbClient.runWriteTx(SNIPPETS_STORE, 10_000, (store) => {
        store.clear();
      }),
    );
  },
};
