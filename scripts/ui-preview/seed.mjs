/**
 * Browser-side seeding of the app's persisted state.
 *
 * GithubStarsManager persists through zustand's `persist` middleware on top of
 * a sharded IndexedDB storage (`src/store/persistence/storage.ts`). The hydrate
 * path has an explicit legacy fallback: when no shard meta exists, it reads the
 * old single-key snapshot (the v16 format) — exactly what an upgrade launch
 * sees. Seeding that legacy snapshot is the supported way to hand the app a
 * full state without replicating the shard layout.
 *
 * This module runs INSIDE the page (page.evaluate), so it must stay
 * self-contained: no imports, no references to module scope.
 */

/** Must match `version` in src/store/persistence/options.ts. Bumping the app's
 *  persist version is safe as long as the migrate chain covers 16 → latest. */
export const PERSIST_VERSION = 16;

/**
 * Seeded via page.evaluate. Writes the legacy zustand StorageValue
 * (`{ state, version }`) to IndexedDB, with a localStorage copy as the
 * fallback channel the storage layer reads when IndexedDB is unavailable.
 * Also seeds standalone v0.9.7 offline IndexedDB stores
 * (`github-stars-local-snippets`, `github-stars-gist-folders`) and
 * release monitor / periodic digest localStorage entries when `aux` is given.
 */
export function seedPersistedState(payload) {
  // Must stay self-contained: page.evaluate serializes this function alone,
  // so every constant it needs lives right here.
  const DB_NAME = 'github-stars-manager-db';
  const STORE_NAME = 'app_state';
  const LEGACY_KEY = 'github-stars-manager';
  const LOCAL_SNIPPETS_DB = 'github-stars-local-snippets';
  const LOCAL_SNIPPETS_STORE = 'snippets';
  const LOCAL_SNIPPETS_FALLBACK_KEY = 'gsm:local-snippets:v1';
  const GIST_FOLDERS_DB = 'github-stars-gist-folders';
  const GIST_FOLDERS_STORE = 'folders_snapshot';
  const GIST_FOLDERS_KEY = 'default';
  const GIST_FOLDERS_FALLBACK_KEY = 'gsm:gist-folders:v1';

  const { state, version, aux } = payload;
  const serialized = JSON.stringify({ state, version });

  const writeLocalStorage = () => {
    try {
      window.localStorage.setItem(LEGACY_KEY, serialized);
      return true;
    } catch {
      return false;
    }
  };

  const writeAuxLocalStorage = () => {
    if (!aux || typeof window.localStorage === 'undefined') return;
    try {
      if (aux.releaseMonitorKey && aux.releaseMonitorSnapshot) {
        window.localStorage.setItem(
          aux.releaseMonitorKey,
          JSON.stringify(aux.releaseMonitorSnapshot),
        );
      }
      if (aux.periodicDigestConfigKey && aux.periodicDigestConfig) {
        window.localStorage.setItem(
          aux.periodicDigestConfigKey,
          JSON.stringify(aux.periodicDigestConfig),
        );
      }
      if (aux.periodicDigestLatestKey && aux.periodicDigestLatest) {
        window.localStorage.setItem(
          aux.periodicDigestLatestKey,
          JSON.stringify(aux.periodicDigestLatest),
        );
      }
    } catch {
      // Ignore storage quota errors in preview
    }
  };

  const putIdbRecords = (dbName, storeName, entries) =>
    new Promise((resolve) => {
      if (typeof indexedDB === 'undefined' || !entries || entries.length === 0) {
        resolve(false);
        return;
      }
      try {
        const req = indexedDB.open(dbName);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(storeName)) {
            db.createObjectStore(storeName);
          }
        };
        req.onerror = () => resolve(false);
        req.onblocked = () => resolve(false);
        req.onsuccess = () => {
          const db = req.result;
          try {
            const tx = db.transaction(storeName, 'readwrite');
            const store = tx.objectStore(storeName);
            for (const [key, value] of entries) {
              store.put(value, key);
            }
            tx.oncomplete = () => {
              db.close();
              resolve(true);
            };
            tx.onerror = () => {
              db.close();
              resolve(false);
            };
            tx.onabort = () => {
              db.close();
              resolve(false);
            };
          } catch {
            db.close();
            resolve(false);
          }
        };
      } catch {
        resolve(false);
      }
    });

  const seedAuxIdb = async () => {
    if (!aux) return;
    if (Array.isArray(aux.localSnippets) && aux.localSnippets.length > 0) {
      const ok = await putIdbRecords(
        LOCAL_SNIPPETS_DB,
        LOCAL_SNIPPETS_STORE,
        aux.localSnippets.map((item) => [item.id, item]),
      );
      if (!ok) {
        try {
          window.localStorage.setItem(
            LOCAL_SNIPPETS_FALLBACK_KEY,
            JSON.stringify(aux.localSnippets),
          );
        } catch {
          // Ignore
        }
      }
    }
    if (aux.gistFolderSnapshot) {
      const ok = await putIdbRecords(GIST_FOLDERS_DB, GIST_FOLDERS_STORE, [
        [GIST_FOLDERS_KEY, aux.gistFolderSnapshot],
      ]);
      if (!ok) {
        try {
          window.localStorage.setItem(
            GIST_FOLDERS_FALLBACK_KEY,
            JSON.stringify(aux.gistFolderSnapshot),
          );
        } catch {
          // Ignore
        }
      }
    }
  };

  writeAuxLocalStorage();

  return new Promise((resolve, reject) => {
    const finish = (result) => {
      seedAuxIdb().then(
        () => resolve(result),
        () => resolve(result),
      );
    };
    const fail = (error) => {
      if (writeLocalStorage()) {
        finish({ indexedDB: false, localStorage: true });
      } else {
        reject(new Error(`seed failed: ${error}`));
      }
    };
    try {
      if (typeof indexedDB === 'undefined') {
        if (writeLocalStorage()) finish({ indexedDB: false, localStorage: true });
        else reject(new Error('seed failed: no indexedDB and no localStorage'));
        return;
      }
      // DB_VERSION is 1 in src/services/indexedDbStorage.ts; omitting the
      // version argument opens whatever already exists, which also keeps the
      // call compatible if the app bumps its DB version.
      const request = indexedDB.open(DB_NAME);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      request.onerror = () => fail(`indexedDB open error: ${request.error?.message ?? 'unknown'}`);
      request.onblocked = () => fail('indexedDB open blocked');
      request.onsuccess = () => {
        const db = request.result;
        try {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).put(serialized, LEGACY_KEY);
          tx.oncomplete = () => {
            db.close();
            finish({ indexedDB: true, localStorage: false });
          };
          tx.onerror = () => fail(`indexedDB transaction error: ${tx.error?.message ?? 'unknown'}`);
          tx.onabort = () => fail('indexedDB transaction aborted');
        } catch (error) {
          db.close();
          fail(error instanceof Error ? error.message : String(error));
        }
      };
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
  });
}
