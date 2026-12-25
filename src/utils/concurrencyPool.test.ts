import { describe, expect, it } from 'vitest';
import { mapPool } from './concurrencyPool';

describe('mapPool', () => {
  it('preserves input order even when tasks resolve out of order and respects concurrency cap', async () => {
    const delays = [40, 10, 30, 5, 25, 15];
    let inFlight = 0;
    let maxInFlight = 0;

    const results = await mapPool(
      delays,
      async (delay, index) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, delay));
        inFlight -= 1;
        return `item-${index}`;
      },
      2,
    );

    expect(results).toEqual(['item-0', 'item-1', 'item-2', 'item-3', 'item-4', 'item-5']);
    expect(maxInFlight).toBe(2);
  });

  it('aborts in-flight siblings and stops dispatching new items on failure, surfacing the real error', async () => {
    let dispatched = 0;
    let siblingAborted = false;

    await expect(
      mapPool(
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
            await new Promise((resolve) => setTimeout(resolve, 10));
            throw new Error('boom');
          }
          return item;
        },
        2,
      ),
    ).rejects.toThrow('boom');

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

    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort();

    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    expect(dispatched).toBe(2);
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
