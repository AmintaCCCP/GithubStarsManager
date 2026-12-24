import { describe, expect, it, vi } from 'vitest';
import { isTransientAgentError, withTimeoutSignal } from './timeoutSignal';

describe('withTimeoutSignal', () => {
  it('resolves action result and detaches caller abort listener', async () => {
    const caller = new AbortController();
    const removeSpy = vi.spyOn(caller.signal, 'removeEventListener');

    const result = await withTimeoutSignal(caller.signal, 5_000, 'timed out', async (signal) => {
      expect(signal.aborted).toBe(false);
      return 'ok';
    });

    expect(result).toBe('ok');
    expect(removeSpy).toHaveBeenCalledTimes(1);
  });

  it('aborts the inner signal with TimeoutError when the timeout elapses', async () => {
    vi.useFakeTimers();
    try {
      let capturedSignal: AbortSignal | null = null;
      const promise = withTimeoutSignal(undefined, 100, 'Step timed out.', async (signal) => {
        capturedSignal = signal;
        return await new Promise<string>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      });

      const rejection = expect(promise).rejects.toMatchObject({
        name: 'TimeoutError',
        message: 'Step timed out.',
      });
      await vi.advanceTimersByTimeAsync(100);
      await rejection;
      expect(capturedSignal!.aborted).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('forwards already-aborted and mid-flight caller aborts with the caller reason', async () => {
    const preAborted = new AbortController();
    preAborted.abort(new Error('already cancelled'));

    await withTimeoutSignal(preAborted.signal, 5_000, 'timed out', async (signal) => {
      expect(signal.aborted).toBe(true);
      expect((signal.reason as Error).message).toBe('already cancelled');
    });

    const liveCaller = new AbortController();
    const reason = new Error('cancelled mid-flight');
    const promise = withTimeoutSignal(
      liveCaller.signal,
      5_000,
      'timed out',
      async (signal) =>
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
    );
    liveCaller.abort(reason);
    await expect(promise).rejects.toBe(reason);
  });

  it('cleans up timer and listener when action rejects', async () => {
    const caller = new AbortController();
    const removeSpy = vi.spyOn(caller.signal, 'removeEventListener');
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');

    await expect(
      withTimeoutSignal(caller.signal, 5_000, 'timed out', async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');

    expect(removeSpy).toHaveBeenCalledTimes(1);
    expect(clearSpy).toHaveBeenCalled();
  });
});

describe('isTransientAgentError', () => {
  it('classifies transient HTTP/network/timeout errors and ignores non-transient errors', () => {
    expect(isTransientAgentError(new Error('HTTP 429 rate limit'))).toBe(true);
    expect(isTransientAgentError(new Error('503 upstream unavailable'))).toBe(true);
    expect(isTransientAgentError(new Error('Request timed out'))).toBe(true);
    expect(isTransientAgentError(new Error('Network fetch failed'))).toBe(true);
    expect(isTransientAgentError(new Error('404 Not Found'))).toBe(false);
    expect(isTransientAgentError(new Error('Invalid JSON syntax'))).toBe(false);
  });
});
