import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { discoveryAnalysisStorage } from './discoveryAnalysisStorage';

describe('discoveryAnalysisStorage', () => {
  beforeEach(async () => {
    await discoveryAnalysisStorage.clearAll();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('saves, loads, counts, deletes, and clears entries', async () => {
    await expect(discoveryAnalysisStorage.count()).resolves.toBe(0);

    await discoveryAnalysisStorage.saveAnalysis(1, {
      ai_summary: 'First repo',
      ai_tags: ['cli'],
      analyzed_at: '2026-01-10T00:00:00.000Z',
    });
    await discoveryAnalysisStorage.saveAnalysis(2, {
      ai_summary: 'Second repo',
      ai_tags: ['web'],
      analyzed_at: '2026-01-20T00:00:00.000Z',
    });

    await expect(discoveryAnalysisStorage.count()).resolves.toBe(2);
    await expect(discoveryAnalysisStorage.loadAnalysis(1)).resolves.toMatchObject({
      ai_summary: 'First repo',
      ai_tags: ['cli'],
    });

    await discoveryAnalysisStorage.deleteAnalysis(1);
    await expect(discoveryAnalysisStorage.count()).resolves.toBe(1);
    await expect(discoveryAnalysisStorage.loadAnalysis(1)).resolves.toBeNull();

    await discoveryAnalysisStorage.clearAll();
    await expect(discoveryAnalysisStorage.count()).resolves.toBe(0);
  });

  it('purges only expired entries with valid analyzed_at timestamps', async () => {
    const now = Date.parse('2026-03-01T00:00:00.000Z');

    await discoveryAnalysisStorage.saveAnalysis(10, {
      ai_summary: 'Expired',
      analyzed_at: '2026-01-01T00:00:00.000Z',
    });
    await discoveryAnalysisStorage.saveAnalysis(11, {
      ai_summary: 'Recent',
      analyzed_at: '2026-02-20T00:00:00.000Z',
    });
    await discoveryAnalysisStorage.saveAnalysis(12, {
      ai_summary: 'Missing analyzed_at',
    });
    await discoveryAnalysisStorage.saveAnalysis(13, {
      ai_summary: 'Invalid analyzed_at',
      analyzed_at: 'not-a-date',
    });

    await expect(discoveryAnalysisStorage.purgeExpired(0, now)).resolves.toBe(0);
    await expect(discoveryAnalysisStorage.count()).resolves.toBe(4);

    await expect(discoveryAnalysisStorage.purgeExpired(30, now)).resolves.toBe(1);
    await expect(discoveryAnalysisStorage.count()).resolves.toBe(3);
    await expect(discoveryAnalysisStorage.loadAnalysis(10)).resolves.toBeNull();
    await expect(discoveryAnalysisStorage.loadAnalysis(11)).resolves.toMatchObject({
      ai_summary: 'Recent',
    });
    await expect(discoveryAnalysisStorage.loadAnalysis(12)).resolves.toMatchObject({
      ai_summary: 'Missing analyzed_at',
    });
    await expect(discoveryAnalysisStorage.loadAnalysis(13)).resolves.toMatchObject({
      ai_summary: 'Invalid analyzed_at',
    });
  });

  it('notifies subscribers on save, delete, purge, and clear', async () => {
    const events: string[] = [];
    const unsubscribe = discoveryAnalysisStorage.subscribe((event) => {
      events.push(event.type);
    });

    const now = Date.parse('2026-03-01T00:00:00.000Z');

    await discoveryAnalysisStorage.saveAnalysis(100, {
      ai_summary: 'Old',
      analyzed_at: '2025-12-01T00:00:00.000Z',
    });
    await discoveryAnalysisStorage.saveAnalysis(101, {
      ai_summary: 'Fresh',
      analyzed_at: '2026-02-28T00:00:00.000Z',
    });

    // No-op purge does not emit
    await expect(
      discoveryAnalysisStorage.purgeExpired(30, Date.parse('2025-12-02T00:00:00.000Z')),
    ).resolves.toBe(0);

    await discoveryAnalysisStorage.purgeExpired(30, now);
    await discoveryAnalysisStorage.deleteAnalysis(101);
    await discoveryAnalysisStorage.saveAnalysis(102, {
      ai_summary: 'Another',
      analyzed_at: '2026-02-28T00:00:00.000Z',
    });
    await discoveryAnalysisStorage.clearAll();

    unsubscribe();
    await discoveryAnalysisStorage.saveAnalysis(103, {
      ai_summary: 'After unsubscribe',
    });

    expect(events).toEqual(['save', 'save', 'purge', 'delete', 'save', 'clear']);
  });

  it('propagates IndexedDB errors in clearAll without notifying subscribers and handles null indexedDB', async () => {
    const events: string[] = [];
    const unsubscribe = discoveryAnalysisStorage.subscribe((event) => {
      events.push(event.type);
    });

    const openSpy = vi.spyOn(window.indexedDB, 'open').mockImplementation(() => {
      throw new Error('IDB clear failed');
    });

    await expect(discoveryAnalysisStorage.clearAll()).rejects.toThrow('IDB clear failed');
    expect(events).toEqual([]);
    openSpy.mockRestore();

    const descriptor = Object.getOwnPropertyDescriptor(window, 'indexedDB');
    Object.defineProperty(window, 'indexedDB', { configurable: true, value: null });
    try {
      await expect(discoveryAnalysisStorage.clearAll()).resolves.toBeUndefined();
      await expect(discoveryAnalysisStorage.count()).resolves.toBe(0);
    } finally {
      if (descriptor) {
        Object.defineProperty(window, 'indexedDB', descriptor);
      }
    }
    unsubscribe();
  });

  it('skips numeric 0 and invalid repoId cache keys across save, load, loadAll, and delete', async () => {
    await discoveryAnalysisStorage.saveAnalysis(0, {
      ai_summary: 'Should never be saved',
      analyzed_at: '2026-03-01T00:00:00.000Z',
    });
    await discoveryAnalysisStorage.saveAnalysis(-5, {
      ai_summary: 'Negative id',
      analyzed_at: '2026-03-01T00:00:00.000Z',
    });
    await discoveryAnalysisStorage.saveAnalysis(42, {
      ai_summary: 'Valid repo',
      analyzed_at: '2026-03-01T00:00:00.000Z',
    });

    await expect(discoveryAnalysisStorage.loadAnalysis(0)).resolves.toBeNull();
    await expect(discoveryAnalysisStorage.loadAnalysis(-5)).resolves.toBeNull();
    await expect(discoveryAnalysisStorage.count()).resolves.toBe(1);

    // Simulate a pre-existing legacy key 0 directly in IndexedDB
    await new Promise<void>((resolve, reject) => {
      const req = window.indexedDB.open('github-stars-discovery-analysis', 1);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('analysis', 'readwrite');
        tx.objectStore('analysis').put(
          JSON.stringify({ ai_summary: 'Legacy zero', analyzed_at: '2026-03-01T00:00:00.000Z' }),
          0,
        );
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = () => {
          db.close();
          reject(tx.error);
        };
      };
      req.onerror = () => reject(req.error);
    });

    const all = await discoveryAnalysisStorage.loadAllAnalyses();
    expect(all.has(0)).toBe(false);
    expect(all.get(42)?.ai_summary).toBe('Valid repo');
    // count() 也必须忽略遗留的非法 key，否则设置页会显示一条永远读不到的“幽灵缓存”
    await expect(discoveryAnalysisStorage.count()).resolves.toBe(1);

    await expect(discoveryAnalysisStorage.deleteAnalysis(0)).resolves.toBeUndefined();
  });

  it('aborts hanging transactions on timeout, closes the db, and propagates clearAll timeout without notifying', async () => {
    vi.useFakeTimers();

    const setupHangingTransaction = () => {
      const abortSpy = vi.fn();
      const closeSpy = vi.fn();

      const makeHangingReq = () =>
        ({
          result: undefined,
          error: null,
          onsuccess: null,
          onerror: null,
        }) as unknown as IDBRequest;

      const fakeStore = {
        put: vi.fn(() => makeHangingReq()),
        get: vi.fn(() => makeHangingReq()),
        delete: vi.fn(() => makeHangingReq()),
        clear: vi.fn(() => makeHangingReq()),
        openCursor: vi.fn(() => makeHangingReq()),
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

      return { abortSpy, closeSpy };
    };

    const events: string[] = [];
    const unsubscribe = discoveryAnalysisStorage.subscribe((event) => {
      events.push(event.type);
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      const clearEnv = setupHangingTransaction();
      const clearPromise = discoveryAnalysisStorage.clearAll();
      const clearAssertion = expect(clearPromise).rejects.toThrow(
        'DiscoveryAnalysisStorage timeout',
      );
      await vi.advanceTimersByTimeAsync(3000);
      await clearAssertion;
      expect(clearEnv.abortSpy).toHaveBeenCalledTimes(1);
      expect(clearEnv.closeSpy).toHaveBeenCalledTimes(1);

      const saveEnv = setupHangingTransaction();
      const savePromise = discoveryAnalysisStorage.saveAnalysis(42, { ai_summary: 'Hung' });
      await vi.advanceTimersByTimeAsync(3000);
      await expect(savePromise).resolves.toBeUndefined();
      expect(saveEnv.abortSpy).toHaveBeenCalledTimes(1);
      expect(saveEnv.closeSpy).toHaveBeenCalledTimes(1);

      const loadEnv = setupHangingTransaction();
      const loadPromise = discoveryAnalysisStorage.loadAnalysis(42);
      await vi.advanceTimersByTimeAsync(3000);
      await expect(loadPromise).resolves.toBeNull();
      expect(loadEnv.abortSpy).toHaveBeenCalledTimes(1);
      expect(loadEnv.closeSpy).toHaveBeenCalledTimes(1);

      const countEnv = setupHangingTransaction();
      const countPromise = discoveryAnalysisStorage.count();
      await vi.advanceTimersByTimeAsync(3000);
      await expect(countPromise).resolves.toBe(0);
      expect(countEnv.abortSpy).toHaveBeenCalledTimes(1);
      expect(countEnv.closeSpy).toHaveBeenCalledTimes(1);

      const purgeEnv = setupHangingTransaction();
      const purgePromise = discoveryAnalysisStorage.purgeExpired(
        30,
        Date.parse('2026-03-01T00:00:00.000Z'),
      );
      await vi.advanceTimersByTimeAsync(3000);
      await expect(purgePromise).resolves.toBe(0);
      expect(purgeEnv.abortSpy).toHaveBeenCalledTimes(1);
      expect(purgeEnv.closeSpy).toHaveBeenCalledTimes(1);

      expect(events).toEqual([]);
      expect(warnSpy).toHaveBeenCalledTimes(4);
    } finally {
      unsubscribe();
    }
  });
});
