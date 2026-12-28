import { render, act } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setAppHeaderOffset, useAppHeaderOffset } from './useToastViewportOffset';

describe('useAppHeaderOffset & setAppHeaderOffset', () => {
  afterEach(() => {
    setAppHeaderOffset(null);
    document.documentElement.style.removeProperty('--app-header-offset');
    vi.restoreAllMocks();
  });

  it('sets and clears --app-header-offset CSS variable via setAppHeaderOffset', () => {
    setAppHeaderOffset(92.2);
    expect(document.documentElement.style.getPropertyValue('--app-header-offset')).toBe('93px');

    setAppHeaderOffset(null);
    expect(document.documentElement.style.getPropertyValue('--app-header-offset')).toBe('');
  });

  it('observes top shell height via ResizeObserver and cleans up on unmount', () => {
    let observerCallback: ResizeObserverCallback | null = null;
    const disconnect = vi.fn();
    const observe = vi.fn();

    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        observerCallback = cb;
      }
      observe = observe;
      unobserve = vi.fn();
      disconnect = disconnect;
    }

    const originalResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

    try {
      let currentHeight = 84;
      function Harness() {
        const ref = useRef<HTMLDivElement | null>(null);
        useAppHeaderOffset(ref);
        return (
          <div
            ref={(node) => {
              ref.current = node;
              if (node) {
                Object.defineProperty(node, 'offsetHeight', {
                  configurable: true,
                  get: () => currentHeight,
                });
              }
            }}
          />
        );
      }

      const { unmount } = render(<Harness />);
      expect(observe).toHaveBeenCalledOnce();
      expect(document.documentElement.style.getPropertyValue('--app-header-offset')).toBe('84px');

      act(() => {
        currentHeight = 128;
        observerCallback?.([], {} as ResizeObserver);
      });
      expect(document.documentElement.style.getPropertyValue('--app-header-offset')).toBe('128px');

      unmount();
      expect(disconnect).toHaveBeenCalledOnce();
      expect(document.documentElement.style.getPropertyValue('--app-header-offset')).toBe('');
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
    }
  });
});
