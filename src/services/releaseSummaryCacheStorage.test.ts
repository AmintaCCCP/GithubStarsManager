import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashReleaseBody, releaseSummaryCacheStorage } from './releaseSummaryCacheStorage';

describe('releaseSummaryCacheStorage', () => {
  beforeEach(async () => {
    releaseSummaryCacheStorage.__resetForTests();
    await releaseSummaryCacheStorage.clearAll();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    releaseSummaryCacheStorage.__resetForTests();
  });

  it('produces deterministic body hashes sensitive to trimmed content', () => {
    const h1 = hashReleaseBody('  hello world  ');
    const h2 = hashReleaseBody('hello world');
    const h3 = hashReleaseBody('hello world!');

    expect(h1).toBe(h2);
    expect(h1).toMatch(/^11:[0-9a-f]{8}$/);
    expect(h3).not.toBe(h1);
  });

  it('stores and retrieves entries by releaseId and language with read-through from IndexedDB', async () => {
    const bodyHash = hashReleaseBody('Release v1.0 notes');
    const saved = await releaseSummaryCacheStorage.set({
      releaseId: 101,
      repoFullName: 'owner/repo',
      tagName: 'v1.0.0',
      language: 'zh',
      bodyHash,
      content: '中文总结',
      model: 'gpt-4o-mini',
      configName: 'default',
    });

    expect(saved.key).toBe('101:zh');
    await expect(releaseSummaryCacheStorage.get(101, 'zh', bodyHash, 30)).resolves.toMatchObject({
      content: '中文总结',
      language: 'zh',
      bodyHash,
    });

    // Clear in-memory map to verify read-through from IndexedDB
    releaseSummaryCacheStorage.__resetForTests();
    await expect(releaseSummaryCacheStorage.get(101, 'zh', bodyHash, 30)).resolves.toMatchObject({
      content: '中文总结',
      language: 'zh',
    });
  });

  it('isolates cached summaries by language', async () => {
    const bodyHash = hashReleaseBody('Release notes');
    await releaseSummaryCacheStorage.set({
      releaseId: 202,
      repoFullName: 'owner/repo',
      tagName: 'v2.0.0',
      language: 'zh',
      bodyHash,
      content: '中文内容',
    });
    await releaseSummaryCacheStorage.set({
      releaseId: 202,
      repoFullName: 'owner/repo',
      tagName: 'v2.0.0',
      language: 'en',
      bodyHash,
      content: 'English summary',
    });

    await expect(releaseSummaryCacheStorage.get(202, 'zh', bodyHash, 30)).resolves.toMatchObject({
      content: '中文内容',
    });
    await expect(releaseSummaryCacheStorage.get(202, 'en', bodyHash, 30)).resolves.toMatchObject({
      content: 'English summary',
    });
    await expect(releaseSummaryCacheStorage.get(202, 'ja', bodyHash, 30)).resolves.toBeNull();
  });

  it('invalidates and deletes entry when bodyHash mismatches', async () => {
    const oldHash = hashReleaseBody('old notes');
    const newHash = hashReleaseBody('updated notes');

    await releaseSummaryCacheStorage.set({
      releaseId: 303,
      repoFullName: 'owner/repo',
      tagName: 'v3.0.0',
      language: 'en',
      bodyHash: oldHash,
      content: 'Old summary',
    });

    await expect(releaseSummaryCacheStorage.get(303, 'en', newHash, 30)).resolves.toBeNull();
    await expect(releaseSummaryCacheStorage.count()).resolves.toBe(0);
    await expect(releaseSummaryCacheStorage.get(303, 'en', oldHash, 30)).resolves.toBeNull();
  });

  it('expires entries on read when exceeding retentionDays and never expires when retentionDays is 0', async () => {
    const bodyHash = hashReleaseBody('notes');
    const now = 1_700_000_000_000;
    vi.spyOn(Date, 'now').mockReturnValue(now);

    await releaseSummaryCacheStorage.set({
      releaseId: 404,
      repoFullName: 'owner/repo',
      tagName: 'v4.0.0',
      language: 'en',
      bodyHash,
      content: 'Aged summary',
      createdAt: now - 10 * 86_400_000,
      updatedAt: now - 10 * 86_400_000,
    });

    // retentionDays = 0 never expires
    await expect(releaseSummaryCacheStorage.get(404, 'en', bodyHash, 0)).resolves.toMatchObject({
      content: 'Aged summary',
    });

    // retentionDays = 7 expires and removes the 10-day-old entry
    await expect(releaseSummaryCacheStorage.get(404, 'en', bodyHash, 7)).resolves.toBeNull();
    await expect(releaseSummaryCacheStorage.count()).resolves.toBe(0);
  });

  it('purges expired entries via purgeExpired and skips when retentionDays <= 0', async () => {
    const now = 1_700_000_000_000;
    const bodyHash = hashReleaseBody('notes');

    await releaseSummaryCacheStorage.set({
      releaseId: 1,
      repoFullName: 'owner/repo',
      tagName: 'v1',
      language: 'en',
      bodyHash,
      content: 'expired',
      updatedAt: now - 40 * 86_400_000,
    });
    await releaseSummaryCacheStorage.set({
      releaseId: 2,
      repoFullName: 'owner/repo',
      tagName: 'v2',
      language: 'en',
      bodyHash,
      content: 'fresh',
      updatedAt: now - 5 * 86_400_000,
    });

    await expect(releaseSummaryCacheStorage.purgeExpired(0, now)).resolves.toBe(0);
    await expect(releaseSummaryCacheStorage.count()).resolves.toBe(2);

    await expect(releaseSummaryCacheStorage.purgeExpired(30, now)).resolves.toBe(1);
    await expect(releaseSummaryCacheStorage.count()).resolves.toBe(1);
    await expect(releaseSummaryCacheStorage.get(1, 'en', bodyHash, 0)).resolves.toBeNull();
    await expect(releaseSummaryCacheStorage.get(2, 'en', bodyHash, 0)).resolves.toMatchObject({
      content: 'fresh',
    });
  });

  it('enforces MAX_ENTRIES (1000) by evicting oldest updatedAt entries', async () => {
    const bodyHash = hashReleaseBody('notes');
    const baseTime = 1_700_000_000_000;

    for (let i = 1; i <= 1005; i++) {
      await releaseSummaryCacheStorage.set({
        releaseId: i,
        repoFullName: 'owner/repo',
        tagName: `v${i}`,
        language: 'en',
        bodyHash,
        content: `summary-${i}`,
        createdAt: baseTime + i,
        updatedAt: baseTime + i,
      });
    }

    await expect(releaseSummaryCacheStorage.count()).resolves.toBe(1000);
    // Oldest 5 (1..5) should be evicted
    for (let i = 1; i <= 5; i++) {
      await expect(releaseSummaryCacheStorage.get(i, 'en', bodyHash, 0)).resolves.toBeNull();
    }
    // Entry 6 and 1005 should remain
    await expect(releaseSummaryCacheStorage.get(6, 'en', bodyHash, 0)).resolves.toMatchObject({
      content: 'summary-6',
    });
    await expect(releaseSummaryCacheStorage.get(1005, 'en', bodyHash, 0)).resolves.toMatchObject({
      content: 'summary-1005',
    });
  });

  it('supports delete, clearAll, count, and subscribe notifications', async () => {
    const events: string[] = [];
    const unsubscribe = releaseSummaryCacheStorage.subscribe((event) => {
      events.push(event.type);
    });
    const bodyHash = hashReleaseBody('notes');
    const now = 1_700_000_000_000;

    await releaseSummaryCacheStorage.set({
      releaseId: 10,
      repoFullName: 'owner/repo',
      tagName: 'v10',
      language: 'zh',
      bodyHash,
      content: 'c10',
      updatedAt: now - 100 * 86_400_000,
    });
    await releaseSummaryCacheStorage.set({
      releaseId: 11,
      repoFullName: 'owner/repo',
      tagName: 'v11',
      language: 'zh',
      bodyHash,
      content: 'c11',
      updatedAt: now,
    });

    expect(await releaseSummaryCacheStorage.count()).toBe(2);

    await releaseSummaryCacheStorage.purgeExpired(30, now);
    expect(await releaseSummaryCacheStorage.count()).toBe(1);

    await releaseSummaryCacheStorage.delete(11, 'zh');
    expect(await releaseSummaryCacheStorage.count()).toBe(0);

    await releaseSummaryCacheStorage.set({
      releaseId: 12,
      repoFullName: 'owner/repo',
      tagName: 'v12',
      language: 'en',
      bodyHash,
      content: 'c12',
    });
    await releaseSummaryCacheStorage.clearAll();
    expect(await releaseSummaryCacheStorage.count()).toBe(0);

    unsubscribe();
    await releaseSummaryCacheStorage.set({
      releaseId: 13,
      repoFullName: 'owner/repo',
      tagName: 'v13',
      language: 'en',
      bodyHash,
      content: 'c13',
    });

    expect(events).toEqual(['set', 'set', 'purge', 'delete', 'set', 'clear']);
  });

  it('falls back gracefully to in-memory cache when IndexedDB is unavailable', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'indexedDB');
    Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined });

    try {
      releaseSummaryCacheStorage.__resetForTests();
      const bodyHash = hashReleaseBody('memory-only');

      await releaseSummaryCacheStorage.set({
        releaseId: 999,
        repoFullName: 'owner/repo',
        tagName: 'v999',
        language: 'en',
        bodyHash,
        content: 'in-memory summary',
      });

      await expect(releaseSummaryCacheStorage.count()).resolves.toBe(1);
      await expect(releaseSummaryCacheStorage.get(999, 'en', bodyHash, 30)).resolves.toMatchObject({
        content: 'in-memory summary',
      });

      await releaseSummaryCacheStorage.delete(999, 'en');
      await expect(releaseSummaryCacheStorage.count()).resolves.toBe(0);
    } finally {
      if (descriptor) {
        Object.defineProperty(window, 'indexedDB', descriptor);
      }
    }
  });

  it('propagates IndexedDB errors in clearAll without clearing memory or notifying subscribers', async () => {
    const bodyHash = hashReleaseBody('keep');
    await releaseSummaryCacheStorage.set({
      releaseId: 777,
      repoFullName: 'owner/repo',
      tagName: 'v7.7.7',
      language: 'en',
      bodyHash,
      content: 'kept entry',
    });

    const events: string[] = [];
    const unsubscribe = releaseSummaryCacheStorage.subscribe((e) => events.push(e.type));

    const openSpy = vi.spyOn(window.indexedDB, 'open').mockImplementation(() => {
      throw new Error('IDB open failed');
    });

    await expect(releaseSummaryCacheStorage.clearAll()).rejects.toThrow('IDB open failed');
    expect(events).toEqual([]);
    await expect(releaseSummaryCacheStorage.get(777, 'en', bodyHash, 30)).resolves.toMatchObject({
      content: 'kept entry',
    });

    openSpy.mockRestore();
    unsubscribe();
  });

  it('does not repopulate memoryCache when get races with delete or clearAll', async () => {
    const bodyHash = hashReleaseBody('race');
    await releaseSummaryCacheStorage.set({
      releaseId: 888,
      repoFullName: 'owner/repo',
      tagName: 'v8.8.8',
      language: 'en',
      bodyHash,
      content: 'cached before race',
    });

    // Simulate cold start so get() has to read from IndexedDB
    releaseSummaryCacheStorage.__resetForTests();

    const originalOpen = window.indexedDB.open.bind(window.indexedDB);
    let releaseOpen!: () => void;
    const openGate = new Promise<void>((resolve) => {
      releaseOpen = resolve;
    });

    const openSpy = vi.spyOn(window.indexedDB, 'open').mockImplementation((name, version) => {
      const fakeReq = {
        result: undefined as unknown as IDBDatabase,
        error: null as DOMException | null,
        onsuccess: null as ((ev: Event) => void) | null,
        onerror: null as ((ev: Event) => void) | null,
        onupgradeneeded: null as ((ev: IDBVersionChangeEvent) => void) | null,
      };
      const realReq = originalOpen(name, version);
      realReq.onupgradeneeded = (ev) => fakeReq.onupgradeneeded?.(ev);
      realReq.onerror = (ev) => {
        fakeReq.error = realReq.error;
        fakeReq.onerror?.(ev);
      };
      realReq.onsuccess = (ev) => {
        fakeReq.result = realReq.result;
        void openGate.then(() => {
          fakeReq.onsuccess?.(ev);
        });
      };
      return fakeReq as unknown as IDBOpenDBRequest;
    });

    const pendingGet = releaseSummaryCacheStorage.get(888, 'en', bodyHash, 30);
    // While get() is waiting on IDB, delete() increments mutationEpoch
    openSpy.mockRestore();
    await releaseSummaryCacheStorage.delete(888, 'en');
    releaseOpen();

    await expect(pendingGet).resolves.toBeNull();
    await expect(releaseSummaryCacheStorage.get(888, 'en', bodyHash, 30)).resolves.toBeNull();
  });

  it('rejects malformed records stored in IndexedDB', async () => {
    const bodyHash = hashReleaseBody('malformed');
    await new Promise<void>((resolve, reject) => {
      const openReq = window.indexedDB.open('github-stars-release-summary-cache', 1);
      openReq.onupgradeneeded = () => {
        if (!openReq.result.objectStoreNames.contains('summaries')) {
          openReq.result.createObjectStore('summaries');
        }
      };
      openReq.onerror = () => reject(openReq.error);
      openReq.onsuccess = () => {
        const db = openReq.result;
        const tx = db.transaction('summaries', 'readwrite');
        tx.objectStore('summaries').put(
          { key: '909:en', bodyHash, updatedAt: Number.NaN },
          '909:en',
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
    });

    await expect(releaseSummaryCacheStorage.get(909, 'en', bodyHash, 30)).resolves.toBeNull();
    await expect(releaseSummaryCacheStorage.count()).resolves.toBe(0);
  });

  it('retries hydration on subsequent operations after a transient IndexedDB failure', async () => {
    const bodyHash = hashReleaseBody('hydrated');
    await releaseSummaryCacheStorage.set({
      releaseId: 505,
      repoFullName: 'owner/repo',
      tagName: 'v5.0.5',
      language: 'en',
      bodyHash,
      content: 'persisted entry',
      updatedAt: 1_700_000_000_000 - 60 * 86_400_000,
    });

    releaseSummaryCacheStorage.__resetForTests();

    // First hydration fails transiently
    const openSpy = vi.spyOn(window.indexedDB, 'open').mockImplementationOnce(() => {
      throw new Error('transient open failure');
    });
    // Fallback set writes to memory even though hydration failed; hydrated must remain false
    await releaseSummaryCacheStorage.set({
      releaseId: 506,
      repoFullName: 'owner/repo',
      tagName: 'v5.0.6',
      language: 'en',
      bodyHash,
      content: 'fallback entry',
      updatedAt: 1_700_000_000_000,
    });
    openSpy.mockRestore();

    // Once IndexedDB recovers, purgeExpired retries hydration and removes the expired disk entry 505
    const purged = await releaseSummaryCacheStorage.purgeExpired(30, 1_700_000_000_000);
    expect(purged).toBe(1);
    await expect(releaseSummaryCacheStorage.get(505, 'en', bodyHash, 0)).resolves.toBeNull();
    await expect(releaseSummaryCacheStorage.get(506, 'en', bodyHash, 0)).resolves.toMatchObject({
      content: 'fallback entry',
    });
  });

  it('retains expired entries in memoryCache when IndexedDB deletion fails so purgeExpired retries later', async () => {
    const now = 1_700_000_000_000;
    const bodyHash = hashReleaseBody('retry-purge');

    await releaseSummaryCacheStorage.set({
      releaseId: 606,
      repoFullName: 'owner/repo',
      tagName: 'v6.0.6',
      language: 'en',
      bodyHash,
      content: 'expired entry',
      updatedAt: now - 45 * 86_400_000,
    });

    const events: string[] = [];
    const unsubscribe = releaseSummaryCacheStorage.subscribe((e) => events.push(e.type));

    const openSpy = vi.spyOn(window.indexedDB, 'open').mockImplementationOnce(() => {
      throw new Error('delete tx failed');
    });
    await expect(releaseSummaryCacheStorage.purgeExpired(30, now)).resolves.toBe(0);
    expect(events).toEqual([]);
    expect(await releaseSummaryCacheStorage.count()).toBe(1);
    openSpy.mockRestore();

    // Subsequent sweep succeeds after IDB recovers
    await expect(releaseSummaryCacheStorage.purgeExpired(30, now)).resolves.toBe(1);
    expect(events).toEqual(['purge']);
    expect(await releaseSummaryCacheStorage.count()).toBe(0);
    unsubscribe();
  });

  it('includes memory-fallback entries in count() when IndexedDB write failed on an empty DB', async () => {
    const bodyHash = hashReleaseBody('fallback-count');
    const openSpy = vi.spyOn(window.indexedDB, 'open').mockImplementation(() => {
      throw new Error('IDB unavailable temporarily');
    });
    await releaseSummaryCacheStorage.set({
      releaseId: 707,
      repoFullName: 'owner/repo',
      tagName: 'v7.0.7',
      language: 'en',
      bodyHash,
      content: 'memory fallback only',
    });
    openSpy.mockRestore();

    await expect(releaseSummaryCacheStorage.count()).resolves.toBe(1);
  });

  it('merges disk and memory keys in count() so distinct keys sum and shared keys deduplicate', async () => {
    const bodyHash = hashReleaseBody('merge-count');
    // Persist key A to disk
    await releaseSummaryCacheStorage.set({
      releaseId: 801,
      repoFullName: 'owner/repo',
      tagName: 'v8.0.1',
      language: 'en',
      bodyHash,
      content: 'disk entry A',
    });

    // Simulate cold start so memoryCache is empty while A remains on disk
    releaseSummaryCacheStorage.__resetForTests();

    // Shared key A loaded into memoryCache via get() must still count as 1, not 2
    await expect(releaseSummaryCacheStorage.get(801, 'en', bodyHash, 30)).resolves.toMatchObject({
      content: 'disk entry A',
    });
    await expect(releaseSummaryCacheStorage.count()).resolves.toBe(1);

    // Clear memory again, then fail IndexedDB during set(B) so B stays in memory while A is only on disk
    releaseSummaryCacheStorage.__resetForTests();
    const openSpy = vi.spyOn(window.indexedDB, 'open').mockImplementation(() => {
      throw new Error('IDB temporarily unavailable');
    });
    await releaseSummaryCacheStorage.set({
      releaseId: 802,
      repoFullName: 'owner/repo',
      tagName: 'v8.0.2',
      language: 'en',
      bodyHash,
      content: 'memory entry B',
    });
    openSpy.mockRestore();

    // Disk A + memory B = 2 distinct entries
    await expect(releaseSummaryCacheStorage.count()).resolves.toBe(2);
  });

  it('fails clearAll() when persistent IndexedDB becomes unavailable after prior persistence', async () => {
    const bodyHash = hashReleaseBody('clear-guard');
    await releaseSummaryCacheStorage.set({
      releaseId: 810,
      repoFullName: 'owner/repo',
      tagName: 'v8.1.0',
      language: 'en',
      bodyHash,
      content: 'persisted summary',
    });

    const events: string[] = [];
    const unsubscribe = releaseSummaryCacheStorage.subscribe((e) => events.push(e.type));

    const descriptor = Object.getOwnPropertyDescriptor(window, 'indexedDB');
    Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined });
    try {
      await expect(releaseSummaryCacheStorage.clearAll()).rejects.toThrow(
        'IndexedDB unavailable: cannot verify persistent cache clear',
      );
      expect(events).toEqual([]);
    } finally {
      if (descriptor) {
        Object.defineProperty(window, 'indexedDB', descriptor);
      }
    }

    // Old persisted entry must still be readable and clearAll() succeeds once IDB is back
    await expect(releaseSummaryCacheStorage.get(810, 'en', bodyHash, 30)).resolves.toMatchObject({
      content: 'persisted summary',
    });
    await releaseSummaryCacheStorage.clearAll();
    expect(events).toEqual(['clear']);
    unsubscribe();
  });
});
