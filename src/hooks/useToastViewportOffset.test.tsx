import { render, act } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  setAppHeaderOffset,
  setBulkToolbarOffset,
  useAppHeaderOffset,
  useBulkToolbarOffset,
} from './useToastViewportOffset';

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

describe('useBulkToolbarOffset', () => {
  afterEach(() => {
    setBulkToolbarOffset(null);
    document.documentElement.style.removeProperty('--app-bulk-toolbar-offset');
    vi.restoreAllMocks();
  });

  it('measures viewport-bottom to toolbar-top distance for bottom-4 floating toolbars', () => {
    const originalInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });

    try {
      function Harness() {
        const ref = useRef<HTMLDivElement | null>(null);
        useBulkToolbarOffset(true, ref, 72, 16);
        return (
          <div
            ref={(node) => {
              ref.current = node;
              if (node) {
                Object.defineProperty(node, 'offsetHeight', { configurable: true, value: 56 });
                node.getBoundingClientRect = () =>
                  ({
                    top: 728,
                    bottom: 784,
                    left: 320,
                    right: 960,
                    width: 640,
                    height: 56,
                    x: 320,
                    y: 728,
                    toJSON: () => ({}),
                  }) as DOMRect;
              }
            }}
          />
        );
      }

      const { unmount } = render(<Harness />);
      expect(document.documentElement.style.getPropertyValue('--app-bulk-toolbar-offset')).toBe(
        '72px',
      );
      unmount();
      expect(document.documentElement.style.getPropertyValue('--app-bulk-toolbar-offset')).toBe('');
    } finally {
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        value: originalInnerHeight,
      });
    }
  });

  it('keeps bottom-0 docked toolbar offset equal to element height without extra gap', () => {
    const originalInnerHeight = window.innerHeight;
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });

    try {
      function Harness() {
        const ref = useRef<HTMLDivElement | null>(null);
        useBulkToolbarOffset(true, ref, 72);
        return (
          <div
            ref={(node) => {
              ref.current = node;
              if (node) {
                Object.defineProperty(node, 'offsetHeight', { configurable: true, value: 64 });
                node.getBoundingClientRect = () =>
                  ({
                    top: 736,
                    bottom: 800,
                    left: 0,
                    right: 1280,
                    width: 1280,
                    height: 64,
                    x: 0,
                    y: 736,
                    toJSON: () => ({}),
                  }) as DOMRect;
              }
            }}
          />
        );
      }

      render(<Harness />);
      expect(document.documentElement.style.getPropertyValue('--app-bulk-toolbar-offset')).toBe(
        '64px',
      );
    } finally {
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        value: originalInnerHeight,
      });
    }
  });

  it('falls back to fallbackBottomInsetPx in non-layout environments', () => {
    function Harness() {
      const ref = useRef<HTMLDivElement | null>(null);
      useBulkToolbarOffset(true, ref, 72, 16);
      return (
        <div
          ref={(node) => {
            ref.current = node;
            if (node) {
              Object.defineProperty(node, 'offsetHeight', { configurable: true, value: 56 });
            }
          }}
        />
      );
    }

    render(<Harness />);
    expect(document.documentElement.style.getPropertyValue('--app-bulk-toolbar-offset')).toBe(
      '72px',
    );
  });

  it('re-measures on window resize and ResizeObserver notifications, and cleans up on unmount', () => {
    const originalInnerHeight = window.innerHeight;
    const originalResizeObserver = globalThis.ResizeObserver;
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });

    let resizeCallback: ResizeObserverCallback | null = null;
    let disconnected = false;
    class MockResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        resizeCallback = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {
        disconnected = true;
      }
    }
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

    try {
      let rectTop = 728;
      function Harness() {
        const ref = useRef<HTMLDivElement | null>(null);
        useBulkToolbarOffset(true, ref, 72, 16);
        return (
          <div
            ref={(node) => {
              ref.current = node;
              if (node) {
                Object.defineProperty(node, 'offsetHeight', { configurable: true, value: 56 });
                node.getBoundingClientRect = () =>
                  ({
                    top: rectTop,
                    bottom: rectTop + 56,
                    left: 320,
                    right: 960,
                    width: 640,
                    height: 56,
                    x: 320,
                    y: rectTop,
                    toJSON: () => ({}),
                  }) as DOMRect;
              }
            }}
          />
        );
      }

      const { unmount } = render(<Harness />);
      expect(document.documentElement.style.getPropertyValue('--app-bulk-toolbar-offset')).toBe(
        '72px',
      );

      rectTop = 700;
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });
      expect(document.documentElement.style.getPropertyValue('--app-bulk-toolbar-offset')).toBe(
        '100px',
      );

      rectTop = 720;
      act(() => {
        resizeCallback?.([], {} as ResizeObserver);
      });
      expect(document.documentElement.style.getPropertyValue('--app-bulk-toolbar-offset')).toBe(
        '80px',
      );

      unmount();
      expect(disconnected).toBe(true);
      expect(document.documentElement.style.getPropertyValue('--app-bulk-toolbar-offset')).toBe('');
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        value: originalInnerHeight,
      });
    }
  });
});
