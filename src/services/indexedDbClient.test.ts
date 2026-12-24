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

    vi.spyOn(window.indexedDB, 'open').mockImplementation(
      () => fakeRequest as unknown as IDBOpenDBRequest,
    );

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

  it('rejects with IndexedDB unavailable across all transaction helpers when indexedDB is missing', async () => {
    Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined });

    const client = createIndexedDbClient({
      dbName: 'test-unavailable',
      version: 1,
      stores: ['items'],
      timeoutLabel: 'unavailableStorage',
    });

    await expect(client.runWriteTx('items', 5000, vi.fn())).rejects.toThrow(
      'IndexedDB unavailable',
    );
    await expect(client.runGetTx('items', 5000, 'k1')).rejects.toThrow('IndexedDB unavailable');
    await expect(client.runGetAllKeysTx('items', 5000)).rejects.toThrow('IndexedDB unavailable');
    await expect(client.runCursorTx('items', 5000, vi.fn())).rejects.toThrow(
      'IndexedDB unavailable',
    );
  });

  const setupFakeReadonlyEnv = () => {
    const abortSpy = vi.fn();
    const closeSpy = vi.fn();

    const makeFakeReq = () => ({
      result: undefined as unknown,
      error: null as DOMException | null,
      onsuccess: null as ((ev: Event) => void) | null,
      onerror: null as ((ev: Event) => void) | null,
    });

    const lastReq = { current: makeFakeReq() };

    const fakeStore = {
      get: vi.fn(() => {
        lastReq.current = makeFakeReq();
        return lastReq.current as unknown as IDBRequest;
      }),
      getAllKeys: vi.fn(() => {
        lastReq.current = makeFakeReq();
        return lastReq.current as unknown as IDBRequest;
      }),
      openCursor: vi.fn(() => {
        lastReq.current = makeFakeReq();
        return lastReq.current as unknown as IDBRequest;
      }),
    } as unknown as IDBObjectStore;

    const fakeTx = {
      objectStore: vi.fn(() => fakeStore),
      abort: abortSpy,
      oncomplete: null as ((this: IDBTransaction, ev: Event) => unknown) | null,
      onerror: null as ((this: IDBTransaction, ev: Event) => unknown) | null,
      onabort: null as ((this: IDBTransaction, ev: Event) => unknown) | null,
      error: null as DOMException | null,
    };

    const fakeDb = {
      objectStoreNames: { contains: () => true },
      transaction: vi.fn(() => fakeTx as unknown as IDBTransaction),
      close: closeSpy,
    } as unknown as IDBDatabase;

    const fakeOpenReq = {
      result: fakeDb,
      error: null,
      onupgradeneeded: null as ((ev: IDBVersionChangeEvent) => void) | null,
      onsuccess: null as ((ev: Event) => void) | null,
      onerror: null as ((ev: Event) => void) | null,
    };

    vi.spyOn(window.indexedDB, 'open').mockImplementation(() => {
      queueMicrotask(() => {
        fakeOpenReq.onsuccess?.(new Event('success'));
      });
      return fakeOpenReq as unknown as IDBOpenDBRequest;
    });

    return { abortSpy, closeSpy, fakeTx, fakeDb, lastReq };
  };

  it('aborts hanging readonly transactions on timeout across runGetTx, runGetAllKeysTx, and runCursorTx', async () => {
    vi.useFakeTimers();

    const client = createIndexedDbClient({
      dbName: 'test-readonly-timeout',
      version: 1,
      stores: ['items'],
      timeoutLabel: 'readonlyStorage',
    });

    const cases: Array<() => Promise<unknown>> = [
      () => client.runGetTx('items', 200, 'k1'),
      () => client.runGetAllKeysTx('items', 200),
      () => client.runCursorTx('items', 200, vi.fn()),
    ];

    for (const run of cases) {
      const { abortSpy, closeSpy } = setupFakeReadonlyEnv();
      const promise = run();
      const assertion = expect(promise).rejects.toThrow('readonlyStorage timeout');

      await vi.advanceTimersByTimeAsync(200);
      await assertion;

      expect(abortSpy).toHaveBeenCalledTimes(1);
      expect(closeSpy).toHaveBeenCalledTimes(1);
    }
  });

  it('rejects and closes db on tx.onerror and tx.onabort across readonly transaction helpers', async () => {
    const client = createIndexedDbClient({
      dbName: 'test-readonly-tx-events',
      version: 1,
      stores: ['items'],
      timeoutLabel: 'readonlyEvents',
    });

    const invokeCases: Array<() => Promise<unknown>> = [
      () => client.runGetTx('items', 5000, 'k1'),
      () => client.runGetAllKeysTx('items', 5000),
      () => client.runCursorTx('items', 5000, vi.fn()),
    ];

    const flushMicrotasks = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

    for (const run of invokeCases) {
      const envErr = setupFakeReadonlyEnv();
      const errPromise = run();
      await flushMicrotasks();
      envErr.fakeTx.onerror?.call(envErr.fakeTx as unknown as IDBTransaction, new Event('error'));
      await expect(errPromise).rejects.toThrow('transaction error');
      expect(envErr.closeSpy).toHaveBeenCalledTimes(1);

      const envAbort = setupFakeReadonlyEnv();
      const abortPromise = run();
      await flushMicrotasks();
      envAbort.fakeTx.onabort?.call(
        envAbort.fakeTx as unknown as IDBTransaction,
        new Event('abort'),
      );
      await expect(abortPromise).rejects.toThrow('transaction aborted');
      expect(envAbort.closeSpy).toHaveBeenCalledTimes(1);

      const envReqErr = setupFakeReadonlyEnv();
      const reqErrPromise = run();
      await flushMicrotasks();
      envReqErr.lastReq.current.onerror?.(new Event('error'));
      await expect(reqErrPromise).rejects.toThrow('request error');
      expect(envReqErr.closeSpy).toHaveBeenCalledTimes(1);
    }
  });

  it('settles before tx.abort so synchronous tx.onabort does not override callback errors', async () => {
    const flushMicrotasks = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
    const env = setupFakeReadonlyEnv();
    env.fakeTx.abort = vi.fn(() => {
      env.fakeTx.onabort?.call(env.fakeTx as unknown as IDBTransaction, new Event('abort'));
    });

    const client = createIndexedDbClient({
      dbName: 'test-sync-abort',
      version: 1,
      stores: ['items'],
      timeoutLabel: 'syncAbort',
    });

    await expect(
      client.runWriteTx('items', 5000, () => {
        throw new Error('execute boom');
      }),
    ).rejects.toThrow('execute boom');
    expect(env.fakeTx.abort).toHaveBeenCalledTimes(1);
    expect(env.closeSpy).toHaveBeenCalledTimes(1);

    const cursorEnv = setupFakeReadonlyEnv();
    cursorEnv.fakeTx.abort = vi.fn(() => {
      cursorEnv.fakeTx.onabort?.call(
        cursorEnv.fakeTx as unknown as IDBTransaction,
        new Event('abort'),
      );
    });

    const cursorPromise = client.runCursorTx('items', 5000, () => {
      throw new Error('visit boom');
    });
    await flushMicrotasks();
    cursorEnv.lastReq.current.result = {
      value: { id: 1 },
      key: 'k1',
      continue: vi.fn(),
    };
    cursorEnv.lastReq.current.onsuccess?.(new Event('success'));

    await expect(cursorPromise).rejects.toThrow('visit boom');
    expect(cursorEnv.fakeTx.abort).toHaveBeenCalledTimes(1);
    expect(cursorEnv.closeSpy).toHaveBeenCalledTimes(1);
  });
});
