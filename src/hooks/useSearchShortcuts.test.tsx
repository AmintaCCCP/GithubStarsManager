import React, { useRef } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSearchShortcuts } from './useSearchShortcuts';
import { KeepAliveViewActiveContext } from './useKeepAliveViewActive';

interface HarnessProps {
  onFocusSearch: () => void;
  onClearSearch: () => void;
  onToggleFilters?: () => void;
  enabled?: boolean;
  initialValue?: string;
  withInputRef?: boolean;
  openDialogType?: 'dialog' | 'alertdialog' | 'aria-modal' | 'closed-dialog' | null;
  inputInsideDialog?: boolean;
}

const ShortcutHarness: React.FC<HarnessProps> = ({
  onFocusSearch,
  onClearSearch,
  onToggleFilters,
  enabled = true,
  initialValue = '',
  withInputRef = true,
  openDialogType = null,
  inputInsideDialog = false,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);

  useSearchShortcuts({
    inputRef: withInputRef ? inputRef : undefined,
    onFocusSearch,
    onClearSearch,
    onToggleFilters,
    enabled,
  });

  const primaryInput = (
    <input ref={inputRef} aria-label="Primary search" defaultValue={initialValue} />
  );

  return (
    <div>
      {inputInsideDialog ? (
        <div role="dialog" data-state="open" aria-modal="true">
          {primaryInput}
        </div>
      ) : (
        primaryInput
      )}
      <input aria-label="Other input" defaultValue="other" />
      <textarea aria-label="Other textarea" defaultValue="notes" />
      <div aria-label="Editable box" contentEditable="true" suppressContentEditableWarning>
        editable
      </div>
      <button type="button">Outside button</button>

      {openDialogType === 'dialog' && (
        <div role="dialog" data-state="open">
          <input aria-label="Dialog input" defaultValue="modal value" />
        </div>
      )}
      {openDialogType === 'alertdialog' && (
        <div role="alertdialog" data-state="open">
          <input aria-label="Alert dialog input" defaultValue="alert value" />
        </div>
      )}
      {openDialogType === 'aria-modal' && (
        <div aria-modal="true">
          <input aria-label="Aria modal input" defaultValue="aria modal value" />
        </div>
      )}
      {openDialogType === 'closed-dialog' && (
        <div role="dialog" data-state="closed">
          <input aria-label="Closed dialog input" defaultValue="closed" />
        </div>
      )}
    </div>
  );
};

describe('useSearchShortcuts', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('target-ref Escape scoping', () => {
    it('clears search when Escape is pressed inside the target input with non-empty value', () => {
      const onFocusSearch = vi.fn();
      const onClearSearch = vi.fn();

      render(
        <ShortcutHarness
          onFocusSearch={onFocusSearch}
          onClearSearch={onClearSearch}
          initialValue="react"
        />,
      );

      const primaryInput = screen.getByLabelText('Primary search') as HTMLInputElement;
      primaryInput.focus();

      fireEvent.keyDown(primaryInput, { key: 'Escape' });

      expect(onClearSearch).toHaveBeenCalledTimes(1);
    });

    it('blurs the target input instead of calling onClearSearch when the input is already empty', () => {
      const onFocusSearch = vi.fn();
      const onClearSearch = vi.fn();

      render(
        <ShortcutHarness
          onFocusSearch={onFocusSearch}
          onClearSearch={onClearSearch}
          initialValue=""
        />,
      );

      const primaryInput = screen.getByLabelText('Primary search') as HTMLInputElement;
      primaryInput.focus();
      expect(document.activeElement).toBe(primaryInput);

      fireEvent.keyDown(primaryInput, { key: 'Escape' });

      expect(onClearSearch).not.toHaveBeenCalled();
      expect(document.activeElement).not.toBe(primaryInput);
    });

    it('handles Escape dispatched on document when activeElement is the target input', () => {
      const onFocusSearch = vi.fn();
      const onClearSearch = vi.fn();

      render(
        <ShortcutHarness
          onFocusSearch={onFocusSearch}
          onClearSearch={onClearSearch}
          initialValue="zustand"
        />,
      );

      const primaryInput = screen.getByLabelText('Primary search') as HTMLInputElement;
      primaryInput.focus();

      fireEvent.keyDown(document, { key: 'Escape' });

      expect(onClearSearch).toHaveBeenCalledTimes(1);
    });

    it('does not clear search when Escape is pressed inside another input, textarea, or modal input', () => {
      const onFocusSearch = vi.fn();
      const onClearSearch = vi.fn();

      render(
        <ShortcutHarness
          onFocusSearch={onFocusSearch}
          onClearSearch={onClearSearch}
          initialValue="keep-me"
          openDialogType="dialog"
        />,
      );

      const otherInput = screen.getByLabelText('Other input');
      const otherTextarea = screen.getByLabelText('Other textarea');
      const dialogInput = screen.getByLabelText('Dialog input');

      otherInput.focus();
      fireEvent.keyDown(otherInput, { key: 'Escape' });

      otherTextarea.focus();
      fireEvent.keyDown(otherTextarea, { key: 'Escape' });

      dialogInput.focus();
      fireEvent.keyDown(dialogInput, { key: 'Escape' });

      expect(onClearSearch).not.toHaveBeenCalled();
    });
  });

  describe('open-dialog suppression', () => {
    it.each(['dialog', 'alertdialog', 'aria-modal'] as const)(
      'suppresses Ctrl/Cmd+K, Ctrl/Cmd+Shift+F, and / while %s is open',
      (openDialogType) => {
        const onFocusSearch = vi.fn();
        const onClearSearch = vi.fn();
        const onToggleFilters = vi.fn();

        render(
          <ShortcutHarness
            onFocusSearch={onFocusSearch}
            onClearSearch={onClearSearch}
            onToggleFilters={onToggleFilters}
            openDialogType={openDialogType}
          />,
        );

        const outsideButton = screen.getByRole('button', { name: 'Outside button' });
        outsideButton.focus();

        fireEvent.keyDown(outsideButton, { key: 'k', ctrlKey: true });
        fireEvent.keyDown(outsideButton, { key: 'k', metaKey: true });
        fireEvent.keyDown(outsideButton, { key: 'F', ctrlKey: true, shiftKey: true });
        fireEvent.keyDown(outsideButton, { key: '/' });

        expect(onFocusSearch).not.toHaveBeenCalled();
        expect(onToggleFilters).not.toHaveBeenCalled();
      },
    );

    it('allows Ctrl/Cmd+K, /, and Escape search clearing when the target input lives inside the open dialog', () => {
      const onFocusSearch = vi.fn();
      const onClearSearch = vi.fn();

      render(
        <ShortcutHarness
          onFocusSearch={onFocusSearch}
          onClearSearch={onClearSearch}
          initialValue="settings"
          inputInsideDialog
        />,
      );

      const primaryInput = screen.getByLabelText('Primary search') as HTMLInputElement;
      primaryInput.blur();

      fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
      expect(onFocusSearch).not.toHaveBeenCalled();
      fireEvent.keyDown(document, { key: '/' });
      expect(onFocusSearch).toHaveBeenCalledTimes(1);

      primaryInput.focus();
      fireEvent.keyDown(primaryInput, { key: 'Escape' });
      expect(onClearSearch).toHaveBeenCalledTimes(1);
    });

    it('allows shortcuts when only a closed dialog exists in the document', () => {
      const onFocusSearch = vi.fn();
      const onClearSearch = vi.fn();

      render(
        <ShortcutHarness
          onFocusSearch={onFocusSearch}
          onClearSearch={onClearSearch}
          openDialogType="closed-dialog"
        />,
      );

      const outsideButton = screen.getByRole('button', { name: 'Outside button' });
      outsideButton.focus();

      fireEvent.keyDown(outsideButton, { key: 'k', ctrlKey: true });
      expect(onFocusSearch).not.toHaveBeenCalled();
      fireEvent.keyDown(outsideButton, { key: '/' });

      expect(onFocusSearch).toHaveBeenCalledTimes(1);
    });
  });

  describe('IME composition and defaultPrevented suppression', () => {
    it('ignores shortcuts while IME composition is active', () => {
      const onFocusSearch = vi.fn();
      const onClearSearch = vi.fn();
      const onToggleFilters = vi.fn();

      render(
        <ShortcutHarness
          onFocusSearch={onFocusSearch}
          onClearSearch={onClearSearch}
          onToggleFilters={onToggleFilters}
          initialValue="nihongo"
        />,
      );

      const primaryInput = screen.getByLabelText('Primary search');
      const outsideButton = screen.getByRole('button', { name: 'Outside button' });

      fireEvent.keyDown(outsideButton, { key: 'k', ctrlKey: true, isComposing: true });
      fireEvent.keyDown(outsideButton, {
        key: 'f',
        ctrlKey: true,
        shiftKey: true,
        isComposing: true,
      });
      fireEvent.keyDown(outsideButton, { key: '/', isComposing: true });
      fireEvent.keyDown(primaryInput, { key: 'Escape', isComposing: true });

      expect(onFocusSearch).not.toHaveBeenCalled();
      expect(onToggleFilters).not.toHaveBeenCalled();
      expect(onClearSearch).not.toHaveBeenCalled();
    });

    it('ignores events whose default action was already prevented', () => {
      const onFocusSearch = vi.fn();
      const onClearSearch = vi.fn();
      const onToggleFilters = vi.fn();

      render(
        <ShortcutHarness
          onFocusSearch={onFocusSearch}
          onClearSearch={onClearSearch}
          onToggleFilters={onToggleFilters}
          initialValue="query"
        />,
      );

      const primaryInput = screen.getByLabelText('Primary search');
      const escapeEvent = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      escapeEvent.preventDefault();
      primaryInput.dispatchEvent(escapeEvent);

      const ctrlKEvent = new KeyboardEvent('keydown', {
        key: 'k',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      ctrlKEvent.preventDefault();
      document.dispatchEvent(ctrlKEvent);

      expect(onClearSearch).not.toHaveBeenCalled();
      expect(onFocusSearch).not.toHaveBeenCalled();
    });
  });

  describe('case-insensitive key matching and editable guards', () => {
    it('matches uppercase and lowercase K and F (Caps Lock resilience)', () => {
      const onFocusSearch = vi.fn();
      const onClearSearch = vi.fn();
      const onToggleFilters = vi.fn();

      render(
        <ShortcutHarness
          onFocusSearch={onFocusSearch}
          onClearSearch={onClearSearch}
          onToggleFilters={onToggleFilters}
        />,
      );

      fireEvent.keyDown(document, { key: 'K', ctrlKey: true });
      fireEvent.keyDown(document, { key: 'k', metaKey: true });
      fireEvent.keyDown(document, { key: 'f', ctrlKey: true, shiftKey: true });
      fireEvent.keyDown(document, { key: 'F', metaKey: true, shiftKey: true });

      expect(onFocusSearch).not.toHaveBeenCalled();
      expect(onToggleFilters).toHaveBeenCalledTimes(2);
    });

    it('ignores / inside inputs, textareas, and contentEditable elements', () => {
      const onFocusSearch = vi.fn();
      const onClearSearch = vi.fn();

      render(<ShortcutHarness onFocusSearch={onFocusSearch} onClearSearch={onClearSearch} />);

      fireEvent.keyDown(screen.getByLabelText('Other input'), { key: '/' });
      fireEvent.keyDown(screen.getByLabelText('Other textarea'), { key: '/' });
      fireEvent.keyDown(screen.getByLabelText('Editable box'), { key: '/' });

      expect(onFocusSearch).not.toHaveBeenCalled();

      fireEvent.keyDown(screen.getByRole('button', { name: 'Outside button' }), { key: '/' });
      expect(onFocusSearch).toHaveBeenCalledTimes(1);
    });

    it('does not attach shortcuts when enabled is false and does not preventDefault for Ctrl+Shift+F without onToggleFilters', () => {
      const onFocusSearch = vi.fn();
      const onClearSearch = vi.fn();

      const { rerender } = render(
        <ShortcutHarness
          onFocusSearch={onFocusSearch}
          onClearSearch={onClearSearch}
          enabled={false}
        />,
      );

      fireEvent.keyDown(document, { key: 'k', ctrlKey: true });
      fireEvent.keyDown(document, { key: '/' });
      expect(onFocusSearch).not.toHaveBeenCalled();

      rerender(
        <ShortcutHarness
          onFocusSearch={onFocusSearch}
          onClearSearch={onClearSearch}
          enabled={true}
        />,
      );

      const filterEvent = new KeyboardEvent('keydown', {
        key: 'F',
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      document.dispatchEvent(filterEvent);
      expect(filterEvent.defaultPrevented).toBe(false);
    });
  });

  describe('keep-alive view visibility', () => {
    it('ignores shortcuts while the view is inactive and resumes once active', () => {
      const onFocusSearch = vi.fn();
      const onClearSearch = vi.fn();

      const { rerender } = render(
        <KeepAliveViewActiveContext value={false}>
          <ShortcutHarness onFocusSearch={onFocusSearch} onClearSearch={onClearSearch} />
        </KeepAliveViewActiveContext>,
      );

      fireEvent.keyDown(document, { key: '/' });
      expect(onFocusSearch).not.toHaveBeenCalled();

      rerender(
        <KeepAliveViewActiveContext value>
          <ShortcutHarness onFocusSearch={onFocusSearch} onClearSearch={onClearSearch} />
        </KeepAliveViewActiveContext>,
      );

      fireEvent.keyDown(document, { key: '/' });
      expect(onFocusSearch).toHaveBeenCalledTimes(1);
    });
  });
});
