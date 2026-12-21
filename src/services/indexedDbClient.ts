/**
 * Shared IndexedDB client factory for local persistence services.
 *
 * Pure local persistence infrastructure (no remote calls, no Store imports).
 * Enforces uniform database opening, timeout timer cleanup, late-open handle
 * closing, and transaction abort-on-timeout across browser storage modules.
 */

export interface IndexedDbClientConfig {
  dbName: string;
  version: number;
  stores: readonly string[];
  timeoutLabel: string;
  onOpenSuccess?: (db: IDBDatabase) => void;
  openErrorMessage?: string;
}

export interface IndexedDbClient {
  withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
    onLate?: (value: T) => void,
  ): Promise<T>;
  runWriteTx(
    storeName: string,
    timeoutMs: number,
    execute: (store: IDBObjectStore) => void,
  ): Promise<void>;
  runWriteTx(
    storeNames: readonly string[],
    timeoutMs: number,
    execute: (tx: IDBTransaction) => void,
  ): Promise<void>;
  runGetTx<T>(
    storeName: string,
    timeoutMs: number,
    key: IDBValidKey,
  ): Promise<T | undefined>;
  runGetAllKeysTx(
    storeName: string,
    timeoutMs: number,
  ): Promise<string[]>;
  runCursorTx(
    storeName: string,
    timeoutMs: number,
    visit: (value: unknown, key: IDBValidKey) => void,
  ): Promise<void>;
}

export const canUseIndexedDB = (): boolean =>
  typeof window !== 'undefined' && typeof window.indexedDB !== 'undefined' && window.indexedDB !== null;

export const createIndexedDbClient = (config: IndexedDbClientConfig): IndexedDbClient => {
  const { dbName, version, stores, timeoutLabel, onOpenSuccess, openErrorMessage } = config;

  const openDb = (): Promise<IDBDatabase> =>
    new Promise((resolve, reject) => {
      const request = window.indexedDB.open(dbName, version);
      request.onupgradeneeded = () => {
        const db = request.result;
        for (const storeName of stores) {
          if (!db.objectStoreNames.contains(storeName)) {
            db.createObjectStore(storeName);
          }
        }
      };
      request.onsuccess = () => {
        onOpenSuccess?.(request.result);
        resolve(request.result);
      };
      request.onerror = () =>
        reject(request.error ?? new Error(openErrorMessage ?? `Failed to open ${timeoutLabel}`));
    });

  const withTimeout = async <T>(
    promise: Promise<T>,
    timeoutMs: number,
    onLate?: (value: T) => void,
  ): Promise<T> => {
    let isTimedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const wrappedPromise = promise
      .then((value) => {
        if (isTimedOut && onLate) {
          onLate(value);
        }
        return value;
      })
      .catch((error) => {
        if (isTimedOut) {
          if (onLate) {
            console.warn(`[${timeoutLabel}] Late error after timeout:`, error);
          }
          return undefined as T;
        }
        throw error;
      });

    try {
      const timeoutPromise = new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          isTimedOut = true;
          reject(new Error(`${timeoutLabel} timeout`));
        }, timeoutMs);
      });
      return await Promise.race([wrappedPromise, timeoutPromise]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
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
        // Transaction may already have finished
      }
      reject(new Error(`${timeoutLabel} timeout`));
    }, timeoutMs);

    return () => {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      return true;
    };
  };

  const abortAndReject = (
    tx: IDBTransaction,
    settle: () => boolean,
    reject: (reason: Error) => void,
    error: unknown,
  ): void => {
    if (!settle()) return;
    try {
      tx.abort();
    } catch {
      // Transaction may already have finished
    }
    reject(error instanceof Error ? error : new Error(String(error)));
  };

  const runTx = async <T>(
    storeNames: string | readonly string[],
    mode: IDBTransactionMode,
    timeoutMs: number,
    setup: (
      tx: IDBTransaction,
      settle: () => boolean,
      resolve: (value: T) => void,
      reject: (reason: Error) => void,
    ) => void,
  ): Promise<T> => {
    if (!canUseIndexedDB()) throw new Error('IndexedDB unavailable');
    const db = await withTimeout(openDb(), timeoutMs, (lateDb) => lateDb.close());
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction(
          typeof storeNames === 'string' ? storeNames : [...storeNames],
          mode,
        );
        const settle = guardTx(tx, timeoutMs, reject);
        tx.onerror = () => {
          if (settle()) reject(tx.error ?? new Error('transaction error'));
        };
        tx.onabort = () => {
          if (settle()) reject(tx.error ?? new Error('transaction aborted'));
        };
        try {
          setup(tx, settle, resolve, reject);
        } catch (error) {
          abortAndReject(tx, settle, reject, error);
        }
      });
    } finally {
      db.close();
    }
  };

  function runWriteTx(
    storeName: string,
    timeoutMs: number,
    execute: (store: IDBObjectStore) => void,
  ): Promise<void>;
  function runWriteTx(
    storeNames: readonly string[],
    timeoutMs: number,
    execute: (tx: IDBTransaction) => void,
  ): Promise<void>;
  function runWriteTx(
    storeNames: string | readonly string[],
    timeoutMs: number,
    execute: ((store: IDBObjectStore) => void) | ((tx: IDBTransaction) => void),
  ): Promise<void> {
    return runTx<void>(storeNames, 'readwrite', timeoutMs, (tx, settle, resolve) => {
      if (typeof storeNames === 'string') {
        (execute as (store: IDBObjectStore) => void)(tx.objectStore(storeNames));
      } else {
        (execute as (tx: IDBTransaction) => void)(tx);
      }
      tx.oncomplete = () => {
        if (settle()) resolve();
      };
    });
  }

  const runGetTx = <T>(
    storeName: string,
    timeoutMs: number,
    key: IDBValidKey,
  ): Promise<T | undefined> =>
    runTx<T | undefined>(storeName, 'readonly', timeoutMs, (tx, settle, resolve, reject) => {
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => {
        if (settle()) resolve(req.result as T | undefined);
      };
      req.onerror = () => {
        if (settle()) reject(req.error ?? new Error('request error'));
      };
    });

  const runGetAllKeysTx = (
    storeName: string,
    timeoutMs: number,
  ): Promise<string[]> =>
    runTx<string[]>(storeName, 'readonly', timeoutMs, (tx, settle, resolve, reject) => {
      const req = tx.objectStore(storeName).getAllKeys();
      req.onsuccess = () => {
        if (settle()) resolve(req.result.map((key) => String(key)));
      };
      req.onerror = () => {
        if (settle()) reject(req.error ?? new Error('request error'));
      };
    });

  const runCursorTx = (
    storeName: string,
    timeoutMs: number,
    visit: (value: unknown, key: IDBValidKey) => void,
  ): Promise<void> =>
    runTx<void>(storeName, 'readonly', timeoutMs, (tx, settle, resolve, reject) => {
      const req = tx.objectStore(storeName).openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          if (settle()) resolve();
          return;
        }
        try {
          visit(cursor.value, cursor.key);
        } catch (error) {
          abortAndReject(tx, settle, reject, error);
          return;
        }
        cursor.continue();
      };
      req.onerror = () => {
        if (settle()) reject(req.error ?? new Error('request error'));
      };
    });

  return {
    withTimeout,
    runWriteTx,
    runGetTx,
    runGetAllKeysTx,
    runCursorTx,
  };
};
