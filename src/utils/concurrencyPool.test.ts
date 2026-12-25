import { describe, expect, it } from 'vitest';
import { mapPool } from './concurrencyPool';

const createDeferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe('mapPool', () => {
  it('preserves input order even when tasks resolve out of order and respects concurrency cap', async () => {
    const deferreds = Array.from({ length: 6 }, () => createDeferred<string>());
    const startedSignals = Array.from({ length: 6 }, () => createDeferred<void>());
    let inFlight = 0;
    let maxInFlight = 0;
    const started: number[] = [];

    const poolPromise = mapPool(
      deferreds,
      async (deferred, index) => {
        started.push(index);
        startedSignals[index].resolve();
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          return await deferred.promise;
        } finally {
          inFlight -= 1;
        }
      },
      2,
    );

    // 并发上限为 2：初始仅启动前 2 项
    expect(started).toEqual([0, 1]);
    deferreds[1].resolve('item-1');
    await startedSignals[2].promise;
    expect(started).toEqual([0, 1, 2]);

    deferreds[2].resolve('item-2');
    await startedSignals[3].promise;
    deferreds[0].resolve('item-0');
    await startedSignals[4].promise;
    deferreds[4].resolve('item-4');
    await startedSignals[5].promise;
    deferreds[3].resolve('item-3');
    deferreds[5].resolve('item-5');

    const results = await poolPromise;
    expect(results).toEqual(['item-0', 'item-1', 'item-2', 'item-3', 'item-4', 'item-5']);
    expect(maxInFlight).toBe(2);
  });

  it('aborts in-flight siblings and stops dispatching new items on failure, surfacing the real error', async () => {
    const failTask = createDeferred<number>();
    let dispatched = 0;
    let siblingAborted = false;

    const poolPromise = mapPool(
      [0, 1, 2, 3, 4],
      async (item, _index, signal) => {
        dispatched += 1;
        if (item === 0) {
          return await new Promise<number>((_, reject) => {
            signal.addEventListener(
              'abort',
              () => {
                siblingAborted = true;
                reject(new DOMException('Aborted', 'AbortError'));
              },
              { once: true },
            );
          });
        }
        if (item === 1) {
          return await failTask.promise;
        }
        return item;
      },
      2,
    );

    failTask.reject(new Error('boom'));
    await expect(poolPromise).rejects.toThrow('boom');

    expect(siblingAborted).toBe(true);
    expect(dispatched).toBe(2);
  });

  it('handles synchronous throws from mapper cleanly and aborts siblings', async () => {
    let siblingAborted = false;
    let dispatched = 0;

    await expect(
      mapPool(
        [0, 1, 2],
        (item, _index, signal) => {
          dispatched += 1;
          if (item === 0) {
            return new Promise<number>((_, reject) => {
              signal.addEventListener(
                'abort',
                () => {
                  siblingAborted = true;
                  reject(new DOMException('Aborted', 'AbortError'));
                },
                { once: true },
              );
            });
          }
          throw new Error('sync boom');
        },
        2,
      ),
    ).rejects.toThrow('sync boom');

    expect(siblingAborted).toBe(true);
    expect(dispatched).toBe(2);
  });

  it('aborts immediately when caller signal is aborted and does not dispatch remaining items', async () => {
    const controller = new AbortController();
    let dispatched = 0;

    const promise = mapPool(
      [0, 1, 2, 3, 4],
      async (_item, _index, signal) => {
        dispatched += 1;
        return await new Promise<number>((_, reject) => {
          signal.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          );
        });
      },
      2,
      controller.signal,
    );

    expect(dispatched).toBe(2);
    controller.abort();

    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    expect(dispatched).toBe(2);
  });

  it('surfaces AbortError when external signal aborts even if an in-flight worker throws a non-abort error during cleanup', async () => {
    const controller = new AbortController();
    const cleanupError = createDeferred<number>();

    const promise = mapPool(
      [0, 1],
      async (item, _index, signal) => {
        if (item === 0) {
          return await new Promise<number>((_, reject) => {
            signal.addEventListener(
              'abort',
              () => reject(new DOMException('Aborted', 'AbortError')),
              { once: true },
            );
          });
        }
        return await cleanupError.promise;
      },
      2,
      controller.signal,
    );

    controller.abort();
    cleanupError.reject(new TypeError('network reset during abort'));

    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('normalizes edge-case concurrency values (0, negative, NaN, Infinity, > length)', async () => {
    for (const cap of [0, -1, Number.NaN]) {
      let inFlight = 0;
      let maxInFlight = 0;
      const out = await mapPool(
        [1, 2, 3],
        async (n) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await Promise.resolve();
          inFlight -= 1;
          return n * 2;
        },
        cap,
      );
      expect(out).toEqual([2, 4, 6]);
      expect(maxInFlight).toBe(1);
    }

    for (const cap of [Number.POSITIVE_INFINITY, 10]) {
      const gate = createDeferred<void>();
      let inFlight = 0;
      let maxInFlight = 0;
      const promise = mapPool(
        [1, 2, 3],
        async (n) => {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await gate.promise;
          inFlight -= 1;
          return n * 2;
        },
        cap,
      );
      expect(maxInFlight).toBe(3);
      gate.resolve();
      expect(await promise).toEqual([2, 4, 6]);
    }
  });

  it('returns empty array for empty input unless signal is already aborted', async () => {
    expect(await mapPool([], async (x: number) => x, 3)).toEqual([]);

    const controller = new AbortController();
    controller.abort();
    await expect(mapPool([], async (x: number) => x, 3, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});
