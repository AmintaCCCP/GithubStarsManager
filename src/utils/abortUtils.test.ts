import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createAbortError, createCombinedAbortController, isAbortError } from './abortUtils';

describe('isAbortError', () => {
  it('returns true for DOMException AbortError', () => {
    expect(isAbortError(new DOMException('The operation was aborted', 'AbortError'))).toBe(true);
  });

  it('returns true for Error with name AbortError or message Aborted', () => {
    const namedError = Object.assign(new Error('anything'), { name: 'AbortError' });
    expect(isAbortError(namedError)).toBe(true);
    expect(isAbortError(new Error('Aborted'))).toBe(true);
  });

  it('returns true for plain objects with name AbortError', () => {
    expect(isAbortError({ name: 'AbortError' })).toBe(true);
    expect(isAbortError({ name: 'AbortError', message: 'custom' })).toBe(true);
  });

  it('returns true when the provided AbortSignal is aborted', () => {
    const controller = new AbortController();
    controller.abort();
    expect(isAbortError(new Error('network failed'), controller.signal)).toBe(true);
    expect(isAbortError(undefined, controller.signal)).toBe(true);
  });

  it('returns false when AbortSignal is not aborted and error is not an abort', () => {
    const controller = new AbortController();
    expect(isAbortError(new Error('network failed'), controller.signal)).toBe(false);
  });

  it('returns false for primitives and nullish values', () => {
    expect(isAbortError('Aborted')).toBe(false);
    expect(isAbortError('AbortError')).toBe(false);
    expect(isAbortError(null)).toBe(false);
    expect(isAbortError(undefined)).toBe(false);
    expect(isAbortError(42)).toBe(false);
    expect(isAbortError(true)).toBe(false);
  });

  it('returns false for non-abort errors including TimeoutError', () => {
    expect(isAbortError(new Error('network failed'))).toBe(false);
    expect(isAbortError(new DOMException('The operation timed out', 'TimeoutError'))).toBe(false);
    expect(isAbortError({ name: 'TimeoutError' })).toBe(false);
    expect(isAbortError({})).toBe(false);
  });
});

describe('createAbortError', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('creates a DOMException AbortError with default message when DOMException is available', () => {
    const err = createAbortError();
    expect(err).toBeInstanceOf(DOMException);
    expect(err.name).toBe('AbortError');
    expect(err.message).toBe('Aborted');
    expect(isAbortError(err)).toBe(true);
  });

  it('preserves a custom message', () => {
    const err = createAbortError('Search aborted');
    expect(err).toBeInstanceOf(DOMException);
    expect(err.name).toBe('AbortError');
    expect(err.message).toBe('Search aborted');
    expect(isAbortError(err)).toBe(true);
  });

  it('falls back to Error with name AbortError when DOMException is undefined', () => {
    vi.stubGlobal('DOMException', undefined);
    const err = createAbortError('Fallback abort');
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('AbortError');
    expect(err.message).toBe('Fallback abort');
    expect(isAbortError(err)).toBe(true);
  });
});

describe('createCombinedAbortController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('aborts immediately when the parent signal is already aborted', () => {
    const parent = new AbortController();
    parent.abort();

    const controller = createCombinedAbortController(parent.signal, 5_000);

    expect(controller.signal.aborted).toBe(true);
  });

  it('aborts when the parent signal aborts later', () => {
    const parent = new AbortController();
    const controller = createCombinedAbortController(parent.signal, 5_000);

    expect(controller.signal.aborted).toBe(false);
    parent.abort();
    expect(controller.signal.aborted).toBe(true);
  });

  it('aborts after the timeout elapses', () => {
    const controller = createCombinedAbortController(undefined, 5_000);

    expect(controller.signal.aborted).toBe(false);
    vi.advanceTimersByTime(5_000);
    expect(controller.signal.aborted).toBe(true);
  });

  it('does not start a timer when timeoutMs is 0', () => {
    const controller = createCombinedAbortController(undefined, 0);

    vi.advanceTimersByTime(60_000);
    expect(controller.signal.aborted).toBe(false);
  });

  it('clears the timeout once the controller aborts (no stray timer)', () => {
    const controller = createCombinedAbortController(undefined, 5_000);
    controller.abort();

    // 定时器已被清理：挂起定时器计数归零，推进时间也不应再触发任何 abort 副作用
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(10_000);
    expect(controller.signal.aborted).toBe(true);
  });

  it('removes the parent abort listener after the controller aborts (no leak)', () => {
    const parent = new AbortController();
    const removeSpy = vi.spyOn(parent.signal, 'removeEventListener');
    const controller = createCombinedAbortController(parent.signal, 5_000);

    controller.abort();

    expect(removeSpy).toHaveBeenCalled();
    removeSpy.mockRestore();
  });
});
