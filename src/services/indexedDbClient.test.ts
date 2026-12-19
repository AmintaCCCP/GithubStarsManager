import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { canUseIndexedDB, createIndexedDbClient } from './indexedDbClient';

describe('indexedDbClient', () => {
  const originalIndexedDBDescriptor = Object.getOwnPropertyDescriptor(window, 'indexedDB');

  beforeEach(() => {
    Object.defineProperty(window, 'indexedDB', {
      configurable: true,
      writable: true,
      value: new IDBFactory(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (originalIndexedDBDescriptor) {
      Object.defineProperty(window, 'indexedDB', originalIndexedDBDescriptor);
    } else {
      Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined });
    }
  });

  it('detects IndexedDB availability via canUseIndexedDB', () => {
    expect(canUseIndexedDB()).toBe(true);

    Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined });
    expect(canUseIndexedDB()).toBe(false);

    Object.defineProperty(window, 'indexedDB', { configurable: true, value: null });
    expect(canUseIndexedDB()).toBe(false);
  });

  it('performs single-store writes and reads via runWriteTx and runGetTx', async () => {
    const onOpenSuccess = vi.fn();
    const client = createIndexedDbClient({
      dbName: 'test-single-store',
      version: 1,
      stores: ['items'],
      timeoutLabel: 'testClient',
      onOpenSuccess,
    });

    await client.runWriteTx('items', 5000, (store) => {
      store.put({ id: 1, name: 'alpha' }, 'a');
    });

    const found = await client.runGetTx<{ id: number; name: string }>('items', 5000, 'a');
    const missing = await client.runGetTx<{ id: number; name: string }>('items', 5000, 'missing');

    expect(found).toEqual({ id: 1, name: 'alpha' });
    expect(missing).toBeUndefined();
    expect(onOpenSuccess).toHaveBeenCalledTimes(3);
  });

  it('commits multi-store writes atomically and rolls back when execute throws', async () => {
    const client = createIndexedDbClient({
      dbName: 'test-multi-store',
      version: 1,
      stores: ['messages', 'repos', 'meta'],
      timeoutLabel: 'testClient',
    });

    await client.runWriteTx(['messages', 'repos', 'meta'], 5000, (tx) => {
      tx.objectStore('messages').put({ text: 'hello' }, 'm1');
      tx.objectStore('repos').put({ fullName: 'a/b' }, 'a/b');
      tx.objectStore('meta').put({ cursor: 'c1' }, 'sync');
    });

    expect(await client.runGetTx('messages', 5000, 'm1')).toEqual({ text: 'hello' });
    expect(await client.runGetTx('repos', 5000, 'a/b')).toEqual({ fullName: 'a/b' });
    expect(await client.runGetTx('meta', 5000, 'sync')).toEqual({ cursor: 'c1' });

    await expect(
      client.runWriteTx(['messages', 'repos', 'meta'], 5000, (tx) => {
        tx.objectStore('messages').put({ text: 'should-rollback' }, 'm2');
        throw new Error('simulated batch failure');
      }),
    ).rejects.toThrow('simulated batch failure');

    expect(await client.runGetTx('messages', 5000, 'm2')).toBeUndefined();
  });

  it('iterates records with runCursorTx and lists keys with runGetAllKeysTx', async () => {
    const client = createIndexedDbClient({
      dbName: 'test-cursor-and-keys',
      version: 1,
      stores: ['entries'],
      timeoutLabel: 'testClient',
    });

    await client.runWriteTx('entries', 5000, (store) => {
      store.put({ score: 10 }, 'k1');
      store.put({ score: 20 }, 'k2');
      store.put({ score: 30 }, 3);
    });

    const visited: Array<[string, number]> = [];
    await client.runCursorTx('entries', 5000, (value, key) => {
      visited.push([String(key), (value as { score: number }).score]);
    });

    expect(visited).toEqual([
      ['3', 30],
      ['k1', 10],
      ['k2', 20],
    ]);

    const keys = await client.runGetAllKeysTx('entries', 5000);
    expect(keys).toEqual(['3', 'k1', 'k2']);

    await expect(
      client.runCursorTx('entries', 5000, () => {
        throw new Error('visitor failed');
      }),
    ).rejects.toThrow('visitor failed');
  });

  it('aborts hanging transactions on timeout and rejects with the configured timeout label', async () => {
    vi.useFakeTimers();

    const abortSpy = vi.fn();
    const closeSpy = vi.fn();
    const fakeStore = {
      put: vi.fn(),
    } as unknown as IDBObjectStore;

    const fakeTx = {
      objectStore: vi.fn(() => fakeStore),
      abort: abortSpy,
      oncomplete: null as ((this: IDBTransaction, ev: Event) => unknown) | null,
      onerror: null as ((this: IDBTransaction, ev: Event) => unknown) | null,
      onabort: null as ((this: IDBTransaction, ev: Event) => unknown) | null,
      error: null,
    } as unknown as IDBTransaction;

    const fakeDb = {
      objectStoreNames: { contains: () => true },
      transaction: vi.fn(() => fakeTx),
      close: closeSpy,
    } as unknown as IDBDatabase;

    const fakeRequest = {
      result: fakeDb,
      error: null,
      onupgradeneeded: null as ((ev: IDBVersionChangeEvent) => void) | null,
      onsuccess: null as ((ev: Event) => void) | null,
      onerror: null as ((ev: Event) => void) | null,
    };

    vi.spyOn(window.indexedDB, 'open').mockImplementation(() => {
      queueMicrotask(() => {
        fakeRequest.onsuccess?.(new Event('success'));
      });
      return fakeRequest as unknown as IDBOpenDBRequest;
    });

    const client = createIndexedDbClient({
      dbName: 'test-tx-timeout',
      version: 1,
      stores: ['items'],
      timeoutLabel: 'customStorage',
    });

    const writePromise = client.runWriteTx('items', 250, (store) => {
      store.put({ id: 1 }, '1');
    });
    const assertion = expect(writePromise).rejects.toThrow('customStorage timeout');

    await vi.advanceTimersByTimeAsync(250);
    await assertion;

    expect(abortSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('closes late-opening database handles after open timeout', async () => {
    vi.useFakeTimers();

    const lateCloseSpy = vi.fn();
    const lateDb = {
      close: lateCloseSpy,
    } as unknown as IDBDatabase;

    const fakeRequest = {
      result: lateDb,
      error: null,
      onupgradeneeded: null as ((ev: IDBVersionChangeEvent) => void) | null,
      onsuccess: null as ((ev: Event) => void) | null,
      onerror: null as ((ev: Event) => void) | null,
    };

    vi.spyOn(window.indexedDB, 'open').mockImplementation(() => fakeRequest as unknown as IDBOpenDBRequest);

    const client = createIndexedDbClient({
      dbName: 'test-late-open',
      version: 1,
      stores: ['items'],
      timeoutLabel: 'lateOpenStorage',
    });

    const getPromise = client.runGetTx('items', 100, 'k1');
    const assertion = expect(getPromise).rejects.toThrow('lateOpenStorage timeout');

    await vi.advanceTimersByTimeAsync(100);
    await assertion;

    expect(lateCloseSpy).not.toHaveBeenCalled();

    // Simulate IndexedDB open resolving after the timeout has already fired.
    fakeRequest.onsuccess?.(new Event('success'));
    await Promise.resolve();
    await Promise.resolve();

    expect(lateCloseSpy).toHaveBeenCalledTimes(1);
  });

  it('uses openErrorMessage when open fails without request.error', async () => {
    const fakeRequest = {
      result: null,
      error: null,
      onupgradeneeded: null as ((ev: IDBVersionChangeEvent) => void) | null,
      onsuccess: null as ((ev: Event) => void) | null,
      onerror: null as ((ev: Event) => void) | null,
    };

    vi.spyOn(window.indexedDB, 'open').mockImplementation(() => {
      queueMicrotask(() => {
        fakeRequest.onerror?.(new Event('error'));
      });
      return fakeRequest as unknown as IDBOpenDBRequest;
    });

    const client = createIndexedDbClient({
      dbName: 'test-open-error',
      version: 1,
      stores: ['items'],
      timeoutLabel: 'openErrorStorage',
      openErrorMessage: 'Failed to open openErrorStorage',
    });

    await expect(client.runGetTx('items', 5000, 'k1')).rejects.toThrow(
      'Failed to open openErrorStorage',
    );
  });
});
