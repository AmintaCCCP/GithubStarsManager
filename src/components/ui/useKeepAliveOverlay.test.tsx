import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { KeepAliveViewActiveContext } from '../../hooks/useKeepAliveViewActive';
import {
  useKeepAliveCloseAutoFocus,
  useKeepAliveDismissibleOverlay,
  useKeepAliveOverlayOpen,
} from './useKeepAliveOverlay';

const createWrapper = (isActive: boolean) => {
  return ({ children }: { children: ReactNode }) => (
    <KeepAliveViewActiveContext value={isActive}>{children}</KeepAliveViewActiveContext>
  );
};

describe('useKeepAliveOverlayOpen', () => {
  it('returns undefined for uncontrolled overlays regardless of view active state', () => {
    const { result, rerender } = renderHook(
      ({ open }: { open: boolean | undefined }) => useKeepAliveOverlayOpen(open),
      {
        initialProps: { open: undefined },
        wrapper: createWrapper(true),
      },
    );
    expect(result.current).toBeUndefined();

    const { result: inactiveResult } = renderHook(() => useKeepAliveOverlayOpen(undefined), {
      wrapper: createWrapper(false),
    });
    expect(inactiveResult.current).toBeUndefined();

    rerender({ open: undefined });
    expect(result.current).toBeUndefined();
  });

  it('suspends controlled open state when view becomes inactive and restores when active', () => {
    let isActive = true;
    const wrapper = ({ children }: { children: ReactNode }) => (
      <KeepAliveViewActiveContext value={isActive}>{children}</KeepAliveViewActiveContext>
    );

    const { result, rerender } = renderHook(
      ({ open }: { open: boolean | undefined }) => useKeepAliveOverlayOpen(open),
      {
        initialProps: { open: true },
        wrapper,
      },
    );

    expect(result.current).toBe(true);

    isActive = false;
    rerender({ open: true });
    expect(result.current).toBe(false);

    isActive = true;
    rerender({ open: true });
    expect(result.current).toBe(true);

    rerender({ open: false });
    expect(result.current).toBe(false);
  });

  it('defaults to active when rendered outside KeepAliveViewActiveContext', () => {
    const { result } = renderHook(() => useKeepAliveOverlayOpen(true));
    expect(result.current).toBe(true);
  });
});

describe('useKeepAliveCloseAutoFocus', () => {
  it('prevents default and skips caller callback when view is inactive', () => {
    const onCloseAutoFocus = vi.fn();
    const { result } = renderHook(() => useKeepAliveCloseAutoFocus(onCloseAutoFocus), {
      wrapper: createWrapper(false),
    });

    const event = new Event('focus', { cancelable: true });
    result.current(event);

    expect(event.defaultPrevented).toBe(true);
    expect(onCloseAutoFocus).not.toHaveBeenCalled();
  });

  it('forwards event to caller callback without preventing default when view is active', () => {
    const onCloseAutoFocus = vi.fn();
    const { result } = renderHook(() => useKeepAliveCloseAutoFocus(onCloseAutoFocus), {
      wrapper: createWrapper(true),
    });

    const event = new Event('focus', { cancelable: true });
    result.current(event);

    expect(event.defaultPrevented).toBe(false);
    expect(onCloseAutoFocus).toHaveBeenCalledTimes(1);
    expect(onCloseAutoFocus).toHaveBeenCalledWith(event);
  });

  it('reflects view active transitions immediately via layout-synced ref', () => {
    const onCloseAutoFocus = vi.fn();
    let isActive = true;
    const wrapper = ({ children }: { children: ReactNode }) => (
      <KeepAliveViewActiveContext value={isActive}>{children}</KeepAliveViewActiveContext>
    );

    const { result, rerender } = renderHook(() => useKeepAliveCloseAutoFocus(onCloseAutoFocus), {
      wrapper,
    });

    const activeEvent = new Event('focus', { cancelable: true });
    result.current(activeEvent);
    expect(activeEvent.defaultPrevented).toBe(false);
    expect(onCloseAutoFocus).toHaveBeenCalledTimes(1);

    isActive = false;
    rerender();

    const inactiveEvent = new Event('focus', { cancelable: true });
    result.current(inactiveEvent);
    expect(inactiveEvent.defaultPrevented).toBe(true);
    expect(onCloseAutoFocus).toHaveBeenCalledTimes(1);
  });
});

describe('useKeepAliveDismissibleOverlay', () => {
  it('initializes uncontrolled open state from defaultOpen and updates via onOpenChange when active', () => {
    const onOpenChange = vi.fn();
    const { result } = renderHook(
      () => useKeepAliveDismissibleOverlay({ defaultOpen: true, onOpenChange }),
      { wrapper: createWrapper(true) },
    );

    expect(result.current.open).toBe(true);

    act(() => {
      result.current.onOpenChange(false);
    });
    expect(result.current.open).toBe(false);
    expect(onOpenChange).toHaveBeenCalledWith(false);

    act(() => {
      result.current.onOpenChange(true);
    });
    expect(result.current.open).toBe(true);
    expect(onOpenChange).toHaveBeenCalledWith(true);
  });

  it('defaults uncontrolled open state to false when defaultOpen is omitted', () => {
    const { result } = renderHook(() => useKeepAliveDismissibleOverlay({}), {
      wrapper: createWrapper(true),
    });
    expect(result.current.open).toBe(false);
  });

  it('resets uncontrolled open state when view becomes inactive and stays closed on reactivation', () => {
    let isActive = true;
    const wrapper = ({ children }: { children: ReactNode }) => (
      <KeepAliveViewActiveContext value={isActive}>{children}</KeepAliveViewActiveContext>
    );

    const { result, rerender } = renderHook(
      () => useKeepAliveDismissibleOverlay({ defaultOpen: true }),
      { wrapper },
    );

    expect(result.current.open).toBe(true);

    isActive = false;
    rerender();
    expect(result.current.open).toBe(false);

    isActive = true;
    rerender();
    expect(result.current.open).toBe(false);
  });

  it('suspends controlled open state while inactive and restores it when reactivated', () => {
    let isActive = true;
    const onOpenChange = vi.fn();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <KeepAliveViewActiveContext value={isActive}>{children}</KeepAliveViewActiveContext>
    );

    const { result, rerender } = renderHook(
      ({ open }: { open: boolean }) => useKeepAliveDismissibleOverlay({ open, onOpenChange }),
      {
        initialProps: { open: true },
        wrapper,
      },
    );

    expect(result.current.open).toBe(true);

    isActive = false;
    rerender({ open: true });
    expect(result.current.open).toBe(false);
    expect(onOpenChange).not.toHaveBeenCalled();

    isActive = true;
    rerender({ open: true });
    expect(result.current.open).toBe(true);

    rerender({ open: false });
    expect(result.current.open).toBe(false);
  });

  it('blocks opening while inactive but still allows closing callbacks', () => {
    const onOpenChange = vi.fn();
    const { result } = renderHook(() => useKeepAliveDismissibleOverlay({ onOpenChange }), {
      wrapper: createWrapper(false),
    });

    act(() => {
      result.current.onOpenChange(true);
    });
    expect(result.current.open).toBe(false);
    expect(onOpenChange).not.toHaveBeenCalled();

    act(() => {
      result.current.onOpenChange(false);
    });
    expect(result.current.open).toBe(false);
    expect(onOpenChange).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
