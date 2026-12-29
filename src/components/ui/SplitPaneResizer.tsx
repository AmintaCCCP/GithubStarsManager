import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react';
import { cn } from '../../lib/utils';

export interface SplitPaneResizerProps {
  /** Current pane width in pixels. */
  value: number;
  /** Minimum allowed width in pixels. */
  min: number;
  /** Maximum allowed width in pixels. */
  max: number;
  /** Default width restored by Enter, 0, double-click, or Reset button. */
  defaultValue: number;
  /** Keyboard ArrowLeft/ArrowRight increment in pixels (default 16). */
  step?: number;
  /** Keyboard Shift+Arrow increment in pixels (default 32). */
  largeStep?: number;
  /** Single-pointer button step increment in pixels (default 24). */
  pointerStep?: number;
  /** Accessible name for `role="separator"` and its companion control group. */
  label: string;
  /** Accessible label for the single-pointer narrow/decrease button. */
  decreaseLabel: string;
  /** Accessible label for the single-pointer widen/increase button. */
  increaseLabel: string;
  /** Accessible label for the single-pointer reset button. */
  resetLabel: string;
  /** Called during pointer drag frames (rAF-throttled) for smooth DOM/CSS-var updates. */
  onChange?: (nextValue: number) => void;
  /** Called when a drag ends, a keyboard adjustment is made, or a single-pointer button is clicked. */
  onCommit: (nextValue: number) => void;
  /** Called when pointer dragging starts or stops. */
  onResizingChange?: (isResizing: boolean) => void;
  /** Wrapper class name (controls layout visibility, e.g. `hidden lg:flex`). */
  className?: string;
  /** Class name applied to the `role="separator"` handle element. */
  separatorClassName?: string;
  /** Class name applied to the visual hairline indicator inside the separator. */
  indicatorClassName?: string;
  /** Class name applied to the floating single-pointer control group. */
  controlsClassName?: string;
}

/**
 * Shared accessible vertical split-pane resizer primitive
 * (WCAG 2.2 SC 2.5.7 Dragging Movements, SC 2.1.1 Keyboard, SC 4.1.2 Name, Role, Value).
 *
 * Provides:
 * - `role="separator"` with `tabIndex={0}`, `aria-orientation="vertical"`,
 *   `aria-label`, and live `aria-valuenow`/`aria-valuemin`/`aria-valuemax`.
 * - PointerEvent + rAF dragging with `pointercancel` & unmount cleanup, RTL support,
 *   and double-click reset.
 * - Full keyboard resizing: ArrowLeft/ArrowRight (+ Shift), Home, End, Enter, 0.
 * - Non-dragging single-pointer narrow/widen/reset buttons rendered as a sibling group
 *   (never nested inside `role="separator"`).
 */
export const SplitPaneResizer: React.FC<SplitPaneResizerProps> = ({
  value,
  min,
  max,
  defaultValue,
  step = 16,
  largeStep = 32,
  pointerStep = 24,
  label,
  decreaseLabel,
  increaseLabel,
  resetLabel,
  onChange,
  onCommit,
  onResizingChange,
  className,
  separatorClassName,
  indicatorClassName,
  controlsClassName,
}) => {
  const separatorRef = useRef<HTMLDivElement>(null);
  const valueRef = useRef(value);
  valueRef.current = value;

  const cleanupDragRef = useRef<(() => void) | null>(null);
  const didDragRef = useRef(false);

  const [hovered, setHovered] = useState(false);
  const [focusWithin, setFocusWithin] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const clamp = useCallback(
    (next: number) => Math.min(max, Math.max(min, Math.round(next))),
    [min, max],
  );

  const syncDomValue = useCallback((next: number) => {
    valueRef.current = next;
    separatorRef.current?.setAttribute('aria-valuenow', String(next));
  }, []);

  const commitValue = useCallback(
    (next: number) => {
      cleanupDragRef.current?.();
      const clamped = clamp(next);
      syncDomValue(clamped);
      onChange?.(clamped);
      onCommit(clamped);
    },
    [clamp, onChange, onCommit, syncDomValue],
  );

  useEffect(
    () => () => {
      cleanupDragRef.current?.();
    },
    [],
  );

  const getDirectionSign = useCallback((element: HTMLElement | null): 1 | -1 => {
    if (!element || typeof window === 'undefined') return 1;
    return window.getComputedStyle(element).direction === 'rtl' ? -1 : 1;
  }, []);

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      cleanupDragRef.current?.();

      const startX = event.clientX;
      const directionSign = getDirectionSign(event.currentTarget);
      const startWidth = valueRef.current;
      let latestWidth = startWidth;
      let rafId: number | null = null;
      let cleanedUp = false;
      didDragRef.current = false;

      if (separatorRef.current) {
        separatorRef.current.dataset.resizing = 'true';
      }
      setIsDragging(true);
      onResizingChange?.(true);

      const flushWidth = () => {
        rafId = null;
        syncDomValue(latestWidth);
        onChange?.(latestWidth);
      };

      const handlePointerMove = (moveEvent: PointerEvent) => {
        if (Math.abs(moveEvent.clientX - startX) > 2) {
          didDragRef.current = true;
        }
        const next = clamp(startWidth + directionSign * (moveEvent.clientX - startX));
        if (next === latestWidth) return;
        latestWidth = next;
        if (rafId === null) {
          rafId = window.requestAnimationFrame(flushWidth);
        }
      };

      const stopResizing = () => {
        if (cleanedUp) return;
        cleanedUp = true;
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        syncDomValue(latestWidth);
        onChange?.(latestWidth);
        if (separatorRef.current) {
          delete separatorRef.current.dataset.resizing;
        }
        setIsDragging(false);
        onResizingChange?.(false);
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', stopResizing);
        window.removeEventListener('pointercancel', stopResizing);
        cleanupDragRef.current = null;
        if (didDragRef.current || latestWidth !== startWidth) {
          onCommit(latestWidth);
        }
      };

      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', stopResizing);
      window.addEventListener('pointercancel', stopResizing);
      cleanupDragRef.current = stopResizing;
    },
    [clamp, getDirectionSign, onChange, onCommit, onResizingChange, syncDomValue],
  );

  const handleSeparatorClick = useCallback(() => {
    if (didDragRef.current) {
      didDragRef.current = false;
      return;
    }
    setDismissed(false);
    setPinned((prev) => !prev);
  }, []);

  const handleReset = useCallback(() => {
    commitValue(defaultValue);
  }, [commitValue, defaultValue]);

  const handleDecrease = useCallback(() => {
    commitValue(valueRef.current - pointerStep);
  }, [commitValue, pointerStep]);

  const handleIncrease = useCallback(() => {
    commitValue(valueRef.current + pointerStep);
  }, [commitValue, pointerStep]);

  const handleSeparatorKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const directionSign = getDirectionSign(event.currentTarget);
      const delta = (event.shiftKey ? largeStep : step) * directionSign;

      switch (event.key) {
        case 'ArrowLeft':
          event.preventDefault();
          commitValue(valueRef.current - delta);
          break;
        case 'ArrowRight':
          event.preventDefault();
          commitValue(valueRef.current + delta);
          break;
        case 'Home':
          event.preventDefault();
          commitValue(min);
          break;
        case 'End':
          event.preventDefault();
          commitValue(max);
          break;
        case 'Enter':
        case '0':
          event.preventDefault();
          commitValue(defaultValue);
          break;
        case 'Escape':
          if (pinned || hovered || focusWithin) {
            event.preventDefault();
            setPinned(false);
            setHovered(false);
            setDismissed(true);
          }
          break;
        default:
          break;
      }
    },
    [
      commitValue,
      defaultValue,
      focusWithin,
      getDirectionSign,
      hovered,
      largeStep,
      max,
      min,
      pinned,
      step,
    ],
  );

  const handleControlsKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setPinned(false);
      setHovered(false);
      setDismissed(true);
      separatorRef.current?.focus();
    }
  }, []);

  const controlsVisible = !isDragging && !dismissed && (hovered || focusWithin || pinned);
  const atMin = value <= min;
  const atMax = value >= max;
  const atDefault = value === defaultValue;

  return (
    <div
      className={cn('relative flex shrink-0 items-stretch select-none', className)}
      onMouseEnter={() => {
        setDismissed(false);
        setHovered(true);
      }}
      onMouseLeave={() => {
        setHovered(false);
      }}
      onFocusCapture={() => {
        setDismissed(false);
        setFocusWithin(true);
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setFocusWithin(false);
          setPinned(false);
          setDismissed(false);
        }
      }}
    >
      <div
        ref={separatorRef}
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label={label}
        aria-valuenow={value}
        aria-valuemin={min}
        aria-valuemax={max}
        onPointerDown={handlePointerDown}
        onClick={handleSeparatorClick}
        onDoubleClick={handleReset}
        onKeyDown={handleSeparatorKeyDown}
        className={cn(
          'group flex w-2 shrink-0 cursor-col-resize items-stretch justify-center self-stretch rounded-sm select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          separatorClassName,
        )}
      >
        <div
          aria-hidden="true"
          className={cn(
            'w-px bg-border transition-[width,background-color] duration-micro ease-out-subtle group-hover:w-[2px] group-hover:bg-accent-solid/70 group-focus-visible:w-[2px] group-focus-visible:bg-accent-solid/70 group-data-[resizing=true]:w-[2px] group-data-[resizing=true]:bg-accent-solid/70',
            indicatorClassName,
          )}
        />
      </div>

      <div
        role="group"
        aria-label={label}
        data-resizer-controls="true"
        data-visible={controlsVisible ? 'true' : 'false'}
        onKeyDown={handleControlsKeyDown}
        className={cn(
          'pointer-events-none absolute inset-y-0 left-1/2 z-30 -translate-x-1/2',
          controlsClassName,
        )}
      >
        <div
          className={cn(
            'sticky top-[45vh] flex -translate-y-1/2 flex-col items-center gap-0.5 rounded-md border border-control bg-floating p-0.5 shadow-elev-2 transition-opacity duration-micro',
            controlsVisible ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0',
          )}
        >
          <button
            type="button"
            tabIndex={controlsVisible ? 0 : -1}
            disabled={atMin}
            aria-label={decreaseLabel}
            title={decreaseLabel}
            onClick={handleDecrease}
            className="motion-press inline-grid size-6 place-items-center rounded-xs text-foreground hover:bg-fill-hover active:bg-fill-pressed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
          >
            <ChevronLeft className="size-3.5 rtl:rotate-180" aria-hidden="true" />
          </button>
          <button
            type="button"
            tabIndex={controlsVisible ? 0 : -1}
            disabled={atMax}
            aria-label={increaseLabel}
            title={increaseLabel}
            onClick={handleIncrease}
            className="motion-press inline-grid size-6 place-items-center rounded-xs text-foreground hover:bg-fill-hover active:bg-fill-pressed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
          >
            <ChevronRight className="size-3.5 rtl:rotate-180" aria-hidden="true" />
          </button>
          <button
            type="button"
            tabIndex={controlsVisible ? 0 : -1}
            disabled={atDefault}
            aria-label={resetLabel}
            title={resetLabel}
            onClick={handleReset}
            className="motion-press inline-grid size-6 place-items-center rounded-xs text-foreground hover:bg-fill-hover active:bg-fill-pressed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40"
          >
            <RotateCcw className="size-3" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
};
SplitPaneResizer.displayName = 'SplitPaneResizer';
