import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SplitPaneResizer } from './SplitPaneResizer';

function ControlledResizer({
  initial = 256,
  min = 196,
  max = 340,
  defaultValue = 256,
  onChange,
  onCommit,
  onResizingChange,
}: {
  initial?: number;
  min?: number;
  max?: number;
  defaultValue?: number;
  onChange?: (val: number) => void;
  onCommit?: (val: number) => void;
  onResizingChange?: (resizing: boolean) => void;
}) {
  const [width, setWidth] = useState(initial);
  return (
    <SplitPaneResizer
      value={width}
      min={min}
      max={max}
      defaultValue={defaultValue}
      label="Resize sidebar"
      decreaseLabel="Narrow sidebar"
      increaseLabel="Widen sidebar"
      resetLabel="Reset sidebar width"
      onChange={(next) => {
        onChange?.(next);
      }}
      onCommit={(next) => {
        setWidth(next);
        onCommit?.(next);
      }}
      onResizingChange={onResizingChange}
    />
  );
}

describe('SplitPaneResizer', () => {
  it('exposes separator semantics and sibling single-pointer buttons (not nested inside separator)', () => {
    render(<ControlledResizer />);

    const separator = screen.getByRole('separator', { name: 'Resize sidebar' });
    expect(separator).toHaveAttribute('tabindex', '0');
    expect(separator).toHaveAttribute('aria-orientation', 'vertical');
    expect(separator).toHaveAttribute('aria-valuenow', '256');
    expect(separator).toHaveAttribute('aria-valuemin', '196');
    expect(separator).toHaveAttribute('aria-valuemax', '340');

    const narrowBtn = screen.getByRole('button', { name: 'Narrow sidebar' });
    const widenBtn = screen.getByRole('button', { name: 'Widen sidebar' });
    const resetBtn = screen.getByRole('button', { name: 'Reset sidebar width' });

    // Single-pointer buttons MUST be siblings, never nested inside role="separator"
    expect(separator.contains(narrowBtn)).toBe(false);
    expect(separator.contains(widenBtn)).toBe(false);
    expect(separator.contains(resetBtn)).toBe(false);
    // At default value, reset button is disabled
    expect(resetBtn).toBeDisabled();
  });

  it('supports keyboard ArrowLeft, ArrowRight, Shift+Arrow, Home, End, Enter, and 0', () => {
    const onCommit = vi.fn();
    render(<ControlledResizer onCommit={onCommit} />);

    const separator = screen.getByRole('separator', { name: 'Resize sidebar' });

    fireEvent.keyDown(separator, { key: 'ArrowRight' });
    expect(onCommit).toHaveBeenLastCalledWith(272);
    expect(separator).toHaveAttribute('aria-valuenow', '272');

    fireEvent.keyDown(separator, { key: 'ArrowLeft', shiftKey: true });
    expect(onCommit).toHaveBeenLastCalledWith(240);

    fireEvent.keyDown(separator, { key: 'End' });
    expect(onCommit).toHaveBeenLastCalledWith(340);

    fireEvent.keyDown(separator, { key: 'Home' });
    expect(onCommit).toHaveBeenLastCalledWith(196);

    fireEvent.keyDown(separator, { key: 'Enter' });
    expect(onCommit).toHaveBeenLastCalledWith(256);

    fireEvent.keyDown(separator, { key: 'ArrowRight' });
    fireEvent.keyDown(separator, { key: '0' });
    expect(onCommit).toHaveBeenLastCalledWith(256);
  });

  it('inverts ArrowLeft/ArrowRight direction in RTL layout', () => {
    const onCommit = vi.fn();
    const originalGetComputedStyle = window.getComputedStyle;
    window.getComputedStyle = vi.fn((element: Element, pseudo?: string | null) => {
      const style = originalGetComputedStyle(element, pseudo);
      return new Proxy(style, {
        get(target, prop) {
          if (prop === 'direction') return 'rtl';
          const value = Reflect.get(target, prop);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    }) as unknown as typeof window.getComputedStyle;

    try {
      render(<ControlledResizer onCommit={onCommit} />);
      const separator = screen.getByRole('separator', { name: 'Resize sidebar' });

      fireEvent.keyDown(separator, { key: 'ArrowLeft' });
      expect(onCommit).toHaveBeenLastCalledWith(272);

      fireEvent.keyDown(separator, { key: 'ArrowRight' });
      expect(onCommit).toHaveBeenLastCalledWith(256);
    } finally {
      window.getComputedStyle = originalGetComputedStyle;
    }
  });

  it('supports non-dragging single-pointer narrow/widen/reset buttons and Escape dismissal', () => {
    const onCommit = vi.fn();
    render(<ControlledResizer onCommit={onCommit} />);

    const separator = screen.getByRole('separator', { name: 'Resize sidebar' });
    fireEvent.focus(separator);

    const narrowBtn = screen.getByRole('button', { name: 'Narrow sidebar' });
    const widenBtn = screen.getByRole('button', { name: 'Widen sidebar' });
    const resetBtn = screen.getByRole('button', { name: 'Reset sidebar width' });

    fireEvent.click(widenBtn);
    expect(onCommit).toHaveBeenLastCalledWith(280);
    expect(resetBtn).not.toBeDisabled();

    fireEvent.click(narrowBtn);
    expect(onCommit).toHaveBeenLastCalledWith(256);

    fireEvent.click(widenBtn);
    fireEvent.click(resetBtn);
    expect(onCommit).toHaveBeenLastCalledWith(256);

    // Escape from controls collapses controls and returns focus to separator
    widenBtn.focus();
    fireEvent.keyDown(widenBtn, { key: 'Escape' });
    expect(document.activeElement).toBe(separator);
  });

  it('disables boundary buttons at min and max', () => {
    const { rerender } = render(
      <SplitPaneResizer
        value={196}
        min={196}
        max={340}
        defaultValue={256}
        label="Resize sidebar"
        decreaseLabel="Narrow sidebar"
        increaseLabel="Widen sidebar"
        resetLabel="Reset sidebar width"
        onCommit={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Narrow sidebar' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Widen sidebar' })).not.toBeDisabled();

    rerender(
      <SplitPaneResizer
        value={340}
        min={196}
        max={340}
        defaultValue={256}
        label="Resize sidebar"
        decreaseLabel="Narrow sidebar"
        increaseLabel="Widen sidebar"
        resetLabel="Reset sidebar width"
        onCommit={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Widen sidebar' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Narrow sidebar' })).not.toBeDisabled();
  });

  it('supports pointer dragging, pointercancel cleanup, and double-click reset', () => {
    const onCommit = vi.fn();
    const onResizingChange = vi.fn();
    render(<ControlledResizer onCommit={onCommit} onResizingChange={onResizingChange} />);

    const separator = screen.getByRole('separator', { name: 'Resize sidebar' });

    fireEvent.pointerDown(separator, { button: 0, clientX: 256 });
    expect(onResizingChange).toHaveBeenCalledWith(true);
    expect(separator.dataset.resizing).toBe('true');

    fireEvent.pointerMove(window, { clientX: 296 });
    fireEvent.pointerCancel(window);

    expect(onResizingChange).toHaveBeenLastCalledWith(false);
    expect(separator.dataset.resizing).toBeUndefined();
    expect(onCommit).toHaveBeenLastCalledWith(296);

    fireEvent.doubleClick(separator);
    expect(onCommit).toHaveBeenLastCalledWith(256);
  });
});
