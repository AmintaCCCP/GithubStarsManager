import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useForegroundTaskGuard } from './useForegroundTaskGuard';

interface MockWakeLockSentinel {
  released: boolean;
  release: ReturnType<typeof vi.fn>;
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
  emitRelease: () => void;
}

function createMockSentinel(): MockWakeLockSentinel {
  const listeners = new Set<() => void>();
  const sentinel: MockWakeLockSentinel = {
    released: false,
    release: vi.fn(async () => {
      sentinel.released = true;
      for (const listener of listeners) listener();
    }),
    addEventListener: vi.fn((type: string, listener: () => void) => {
      if (type === 'release') listeners.add(listener);
    }),
    removeEventListener: vi.fn((type: string, listener: () => void) => {
      if (type === 'release') listeners.delete(listener);
    }),
    emitRelease: () => {
      sentinel.released = true;
      for (const listener of listeners) listener();
    },
  };
  return sentinel;
}

function setVisibilityState(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
}

describe('useForegroundTaskGuard', () => {
  let originalWakeLockDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    originalWakeLockDescriptor = Object.getOwnPropertyDescriptor(navigator, 'wakeLock');
    setVisibilityState('visible');
  });

  afterEach(() => {
    if (originalWakeLockDescriptor) {
      Object.defineProperty(navigator, 'wakeLock', originalWakeLockDescriptor);
    } else {
      delete (navigator as unknown as { wakeLock?: unknown }).wakeLock;
    }
    setVisibilityState('visible');
    vi.restoreAllMocks();
  });

  it('attaches beforeunload and requests Screen Wake Lock while active, then cleans up when deactivated', async () => {
    const sentinel = createMockSentinel();
    const request = vi.fn().mockResolvedValue(sentinel);
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request },
    });

    const { rerender } = renderHook(({ active }) => useForegroundTaskGuard(active), {
      initialProps: { active: true },
    });

    await waitFor(() => expect(request).toHaveBeenCalledWith('screen'));

    const activeEvent = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(activeEvent);
    expect(activeEvent.defaultPrevented).toBe(true);

    rerender({ active: false });

    expect(sentinel.release).toHaveBeenCalledTimes(1);
    const inactiveEvent = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(inactiveEvent);
    expect(inactiveEvent.defaultPrevented).toBe(false);
  });

  it('re-acquires Screen Wake Lock on visibilitychange back to visible while still active', async () => {
    const firstSentinel = createMockSentinel();
    const secondSentinel = createMockSentinel();
    const request = vi
      .fn()
      .mockResolvedValueOnce(firstSentinel)
      .mockResolvedValueOnce(secondSentinel);
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request },
    });

    const { unmount } = renderHook(() => useForegroundTaskGuard(true));

    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));

    act(() => {
      setVisibilityState('hidden');
      firstSentinel.emitRelease();
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(request).toHaveBeenCalledTimes(1);

    act(() => {
      setVisibilityState('visible');
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));

    unmount();
    expect(secondSentinel.release).toHaveBeenCalledTimes(1);
  });

  it('releases sentinel immediately if unmounted while wakeLock.request is still pending', async () => {
    let resolveRequest!: (value: MockWakeLockSentinel) => void;
    const sentinel = createMockSentinel();
    const request = vi.fn(
      () =>
        new Promise<MockWakeLockSentinel>((resolve) => {
          resolveRequest = resolve;
        }),
    );
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request },
    });

    const { unmount } = renderHook(() => useForegroundTaskGuard(true));
    expect(request).toHaveBeenCalledTimes(1);

    unmount();

    await act(async () => {
      resolveRequest(sentinel);
      await Promise.resolve();
    });

    expect(sentinel.release).toHaveBeenCalledTimes(1);
  });

  it('degrades silently when navigator.wakeLock is unavailable or rejects', async () => {
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: undefined,
    });

    const { unmount } = renderHook(() => useForegroundTaskGuard(true));
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    unmount();

    const failingSentinel = createMockSentinel();
    failingSentinel.release.mockRejectedValue(new Error('release failed'));
    const rejectingRequest = vi
      .fn()
      .mockRejectedValueOnce(new Error('NotAllowedError'))
      .mockResolvedValueOnce(failingSentinel);
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request: rejectingRequest },
    });

    const { unmount: unmountSecond } = renderHook(() => useForegroundTaskGuard(true));
    await waitFor(() => expect(rejectingRequest).toHaveBeenCalledTimes(1));

    act(() => {
      setVisibilityState('visible');
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => expect(rejectingRequest).toHaveBeenCalledTimes(2));

    expect(() => unmountSecond()).not.toThrow();
    await waitFor(() => expect(failingSentinel.release).toHaveBeenCalledTimes(1));
  });

  it('ref-counts overlapping callers so Wake Lock and beforeunload stay active until the last caller stops', async () => {
    const sentinel = createMockSentinel();
    const request = vi.fn().mockResolvedValue(sentinel);
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request },
    });

    const first = renderHook(({ active }) => useForegroundTaskGuard(active), {
      initialProps: { active: true },
    });
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));

    const second = renderHook(({ active }) => useForegroundTaskGuard(active), {
      initialProps: { active: true },
    });
    expect(request).toHaveBeenCalledTimes(1);

    first.rerender({ active: false });
    expect(sentinel.release).not.toHaveBeenCalled();

    const stillActiveEvent = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(stillActiveEvent);
    expect(stillActiveEvent.defaultPrevented).toBe(true);

    second.unmount();
    expect(sentinel.release).toHaveBeenCalledTimes(1);

    const releasedEvent = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(releasedEvent);
    expect(releasedEvent.defaultPrevented).toBe(false);
  });
});
