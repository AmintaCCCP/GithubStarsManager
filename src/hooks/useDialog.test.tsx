import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DialogProvider, useDialog } from './useDialog';
import {
  enqueueToast,
  MAX_VISIBLE_TOASTS,
  TOAST_DURATIONS,
  type ToastItem,
} from '../components/ui/toast-queue';
import {
  clearToastBottomObstacles,
  setToastBottomObstacle,
  useToastBottomObstacle,
} from './useToastViewportOffset';

const ToastHarness: React.FC<{
  onReady: (api: ReturnType<typeof useDialog>) => void;
}> = ({ onReady }) => {
  const api = useDialog();
  React.useEffect(() => {
    onReady(api);
  }, [api, onReady]);
  return null;
};

const renderProvider = () => {
  let dialogApi: ReturnType<typeof useDialog> | null = null;
  const result = render(
    <DialogProvider>
      <ToastHarness
        onReady={(api) => {
          dialogApi = api;
        }}
      />
    </DialogProvider>,
  );
  if (!dialogApi) {
    throw new Error('DialogProvider did not initialize');
  }
  return { ...result, api: dialogApi as ReturnType<typeof useDialog> };
};

describe('enqueueToast', () => {
  const makeItem = (id: number, type: ToastItem['type']): ToastItem => ({
    id,
    message: `msg-${id}`,
    type,
    duration: TOAST_DURATIONS[type],
  });

  it('keeps up to MAX_VISIBLE_TOASTS items and evicts the oldest non-error toast first', () => {
    let queue: ToastItem[] = [];
    queue = enqueueToast(queue, makeItem(1, 'error'));
    queue = enqueueToast(queue, makeItem(2, 'info'));
    queue = enqueueToast(queue, makeItem(3, 'success'));
    queue = enqueueToast(queue, makeItem(4, 'warning'));

    expect(queue).toHaveLength(MAX_VISIBLE_TOASTS);
    expect(queue.map((item) => item.id)).toEqual([1, 3, 4]);
  });

  it('evicts the oldest error toast when all queued toasts are errors', () => {
    let queue: ToastItem[] = [];
    queue = enqueueToast(queue, makeItem(1, 'error'));
    queue = enqueueToast(queue, makeItem(2, 'error'));
    queue = enqueueToast(queue, makeItem(3, 'error'));
    queue = enqueueToast(queue, makeItem(4, 'info'));

    expect(queue.map((item) => item.id)).toEqual([2, 3, 4]);
  });
});

describe('DialogProvider top-center toast stack', () => {
  beforeEach(() => {
    clearToastBottomObstacles();
  });

  afterEach(() => {
    clearToastBottomObstacles();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('anchors the viewport at top-center below header with vertical stacking and pointer-events-none so bottom card actions are never obstructed', () => {
    const { api } = renderProvider();

    act(() => {
      api.toast('First toast', 'info');
      api.toast('Second toast', 'success');
    });

    const viewport = document.querySelector('ol');
    expect(viewport).not.toBeNull();
    expect(viewport?.className).toContain('fixed');
    expect(viewport?.className).toContain('left-1/2');
    expect(viewport?.className).toContain('-translate-x-1/2');
    expect(viewport?.className).toContain('top-[calc(var(--app-header-offset)_+_0.75rem)]');
    expect(viewport?.className).toContain('flex-col');
    expect(viewport?.className).toContain('items-center');
    expect(viewport?.className).toContain('pointer-events-none');
    expect(viewport?.className).not.toContain('bottom-4');
    expect(viewport?.className).not.toContain('inset-0');

    // Newest toast has a lower CSS flex order so flex-col anchors it at the top edge,
    // even when toasts mount asynchronously via Radix portals.
    const items = Array.from(
      viewport?.querySelectorAll('li[data-toast-type]') ?? [],
    ) as HTMLElement[];
    expect(items).toHaveLength(2);
    const firstToastEl = items.find((el) => el.textContent?.includes('First toast'))!;
    const secondToastEl = items.find((el) => el.textContent?.includes('Second toast'))!;
    expect(Number(secondToastEl.style.order)).toBeLessThan(Number(firstToastEl.style.order));
    expect(secondToastEl.className).toContain('pointer-events-auto');
  });

  it('assigns monotonic IDs so two same-millisecond toast() calls both render without collision', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    const { api } = renderProvider();

    act(() => {
      api.toast('List sync completed', 'info');
      api.toast('Stars sync completed', 'success');
    });

    expect(screen.getByText('List sync completed')).toBeInTheDocument();
    expect(screen.getByText('Stars sync completed')).toBeInTheDocument();
  });

  it('caps visible toasts at 3 and evicts the oldest non-error toast first', () => {
    const { api } = renderProvider();

    act(() => {
      api.toast('Error alert', 'error');
      api.toast('Oldest info', 'info');
      api.toast('Success alert', 'success');
      api.toast('Newest warning', 'warning');
    });

    expect(screen.queryByText('Oldest info')).not.toBeInTheDocument();
    expect(screen.getByText('Error alert')).toBeInTheDocument();
    expect(screen.getByText('Success alert')).toBeInTheDocument();
    expect(screen.getByText('Newest warning')).toBeInTheDocument();
  });

  it('applies severity-tiered auto-dismiss durations (4s info/success, 6s warning, 8s error)', () => {
    vi.useFakeTimers();
    const { api } = renderProvider();

    act(() => {
      api.toast('Info msg', 'info');
      api.toast('Warning msg', 'warning');
      api.toast('Error msg', 'error');
    });

    // At 3900ms all 3 are still open
    act(() => {
      vi.advanceTimersByTime(3900);
    });
    expect(screen.getByText('Info msg')).toBeInTheDocument();
    expect(screen.getByText('Warning msg')).toBeInTheDocument();
    expect(screen.getByText('Error msg')).toBeInTheDocument();

    // Past 4000ms + 150ms exit animation -> info dismissed, warning & error remain
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.queryByText('Info msg')).not.toBeInTheDocument();
    expect(screen.getByText('Warning msg')).toBeInTheDocument();
    expect(screen.getByText('Error msg')).toBeInTheDocument();

    // Past 6000ms + 150ms exit animation -> warning dismissed, error remains
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.queryByText('Warning msg')).not.toBeInTheDocument();
    expect(screen.getByText('Error msg')).toBeInTheDocument();

    // Past 8000ms + 150ms exit animation -> error dismissed
    act(() => {
      vi.advanceTimersByTime(2100);
    });
    expect(screen.queryByText('Error msg')).not.toBeInTheDocument();
  });

  it('pauses auto-dismiss on pointer hover and resumes on pointer leave', () => {
    vi.useFakeTimers();
    const { api } = renderProvider();

    act(() => {
      api.toast('Hoverable toast', 'success');
    });

    const toastEl = screen.getByText('Hoverable toast').closest('li') as HTMLElement;
    const region = document.querySelector('[role="region"]') as HTMLElement;

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByText('Hoverable toast')).toBeInTheDocument();

    // Hovering pauses the countdown even well past 4000ms
    act(() => {
      fireEvent.pointerMove(toastEl);
    });
    act(() => {
      vi.advanceTimersByTime(10000);
    });
    expect(screen.getByText('Hoverable toast')).toBeInTheDocument();

    // Leaving resumes remaining ~2000ms countdown
    act(() => {
      fireEvent.pointerLeave(region);
    });
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(screen.getByText('Hoverable toast')).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(700);
    });
    expect(screen.queryByText('Hoverable toast')).not.toBeInTheDocument();
  });

  it('pauses auto-dismiss on keyboard focus and resumes on blur', () => {
    vi.useFakeTimers();
    const { api } = renderProvider();

    act(() => {
      api.toast('Focusable toast', 'info');
    });

    const toastEl = screen.getByText('Focusable toast').closest('li') as HTMLElement;

    act(() => {
      vi.advanceTimersByTime(2000);
    });

    act(() => {
      fireEvent.focusIn(toastEl);
    });
    act(() => {
      vi.advanceTimersByTime(10000);
    });
    expect(screen.getByText('Focusable toast')).toBeInTheDocument();

    act(() => {
      fireEvent.focusOut(toastEl, { relatedTarget: document.body });
    });
    act(() => {
      vi.advanceTimersByTime(2300);
    });
    expect(screen.queryByText('Focusable toast')).not.toBeInTheDocument();
  });

  it('renders an optional accessible action button and invokes its callback on click', () => {
    const onRetry = vi.fn();
    const { api } = renderProvider();

    act(() => {
      api.toast('Sync failed', 'error', {
        action: { label: 'Retry', onClick: onRetry },
      });
    });

    const retryButton = screen.getByRole('button', { name: 'Retry' });
    expect(retryButton).toBeInTheDocument();

    fireEvent.click(retryButton);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('uses assertive live-region announcements for errors and polite announcements for info/success', async () => {
    const { api } = renderProvider();

    act(() => {
      api.toast('Error live message', 'error');
      api.toast('Success live message', 'success');
    });

    await waitFor(() => {
      const assertiveRegions = Array.from(document.querySelectorAll('[aria-live="assertive"]'));
      const politeRegions = Array.from(document.querySelectorAll('[aria-live="polite"]'));

      expect(assertiveRegions.some((el) => el.textContent?.includes('Error live message'))).toBe(
        true,
      );
      expect(politeRegions.some((el) => el.textContent?.includes('Success live message'))).toBe(
        true,
      );
    });
  });

  it('keeps top-center toast viewport unaffected by bottom-right obstacles', () => {
    renderProvider();
    const viewport = document.querySelector('ol') as HTMLElement;
    expect(viewport.style.bottom).toBe('');

    act(() => {
      setToastBottomObstacle('bulk-toolbar', 72);
      setToastBottomObstacle('back-to-top', 128);
    });
    expect(viewport.style.bottom).toBe('');

    act(() => {
      setToastBottomObstacle('back-to-top', null);
      setToastBottomObstacle('bulk-toolbar', null);
    });
    expect(viewport.style.bottom).toBe('');
  });

  it('useToastBottomObstacle still tracks untransformed obstacle clearance without shifting top-center toast viewport', () => {
    const AnimatedToolbar: React.FC = () => {
      const ref = React.useRef<HTMLDivElement | null>(null);
      useToastBottomObstacle('animated-toolbar', true, ref, 72, 16);
      return (
        <div
          ref={(node) => {
            ref.current = node;
            if (node) {
              Object.defineProperty(node, 'offsetHeight', { configurable: true, value: 49 });
              node.getBoundingClientRect = () => ({
                top: window.innerHeight,
                bottom: window.innerHeight + 49,
                left: 0,
                right: 1280,
                width: 1280,
                height: 49,
                x: 0,
                y: window.innerHeight,
                toJSON: () => ({}),
              });
            }
          }}
          style={{ position: 'fixed', bottom: '0px' }}
        />
      );
    };

    render(
      <DialogProvider>
        <AnimatedToolbar />
      </DialogProvider>,
    );

    const viewport = document.querySelector('ol') as HTMLElement;
    expect(viewport.style.bottom).toBe('');
  });

  it('toastUndo defaults to a 6000ms undo window and guards against duplicate Undo clicks', () => {
    vi.useFakeTimers();
    const onUndo = vi.fn();
    const { api } = renderProvider();

    act(() => {
      api.toastUndo('Conversation deleted', onUndo);
    });

    // Still open at 5800ms (6000ms default window)
    act(() => {
      vi.advanceTimersByTime(5800);
    });
    const undoButton = screen.getByRole('button', { name: /undo|撤销/i });
    expect(undoButton).toBeInTheDocument();

    // Rapid double-click executes rollback only once
    fireEvent.click(undoButton);
    fireEvent.click(undoButton);
    expect(onUndo).toHaveBeenCalledTimes(1);
  });

  it('toastUndo auto-dismisses after the 6000ms grace period and invokes onDismiss once', () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const { api } = renderProvider();

    act(() => {
      api.toastUndo('Feed removed', vi.fn(), { onDismiss });
    });

    act(() => {
      vi.advanceTimersByTime(5800);
    });
    expect(screen.getByText('Feed removed')).toBeInTheDocument();
    expect(onDismiss).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.queryByText('Feed removed')).not.toBeInTheDocument();
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('toastUndo defers onDismiss while hovered and suppresses onDismiss when Undo is clicked', () => {
    vi.useFakeTimers();
    const onUndo = vi.fn();
    const onDismiss = vi.fn();
    const { api } = renderProvider();

    act(() => {
      api.toastUndo('Conversation deleted', onUndo, { onDismiss });
    });

    const toastEl = screen.getByText('Conversation deleted').closest('li') as HTMLElement;

    // Hovering pauses Radix Toast well past 6500ms without invoking onDismiss
    act(() => {
      vi.advanceTimersByTime(2000);
      fireEvent.pointerMove(toastEl);
      vi.advanceTimersByTime(10000);
    });
    expect(screen.getByText('Conversation deleted')).toBeInTheDocument();
    expect(onDismiss).not.toHaveBeenCalled();

    // Clicking Undo after the long hover still restores and never calls onDismiss
    fireEvent.click(screen.getByRole('button', { name: /undo|撤销/i }));
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it('toastUndo invokes onDismiss when evicted from the visible toast queue', () => {
    const onDismiss = vi.fn();
    const { api } = renderProvider();

    act(() => {
      api.toastUndo('Evicted item', vi.fn(), { onDismiss });
      api.toast('Toast 2', 'info');
      api.toast('Toast 3', 'info');
      api.toast('Toast 4', 'info');
    });

    expect(screen.queryByText('Evicted item')).not.toBeInTheDocument();
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('toastUndo catches async onUndo rejections cleanly', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const onUndo = vi.fn().mockRejectedValue(new Error('restore failed'));
    const { api } = renderProvider();

    act(() => {
      api.toastUndo('Async item', onUndo);
    });

    fireEvent.click(screen.getByRole('button', { name: /undo|撤销/i }));

    await waitFor(() => {
      expect(onUndo).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledWith(
        '[useDialog] toastUndo rollback failed',
        expect.any(Error),
      );
    });
  });
});
