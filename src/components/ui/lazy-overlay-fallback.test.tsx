import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { KeepAliveViewActiveContext } from '../../hooks/useKeepAliveViewActive';
import { LazyOverlayFallback } from './lazy-overlay-fallback';

describe('LazyOverlayFallback', () => {
  it('renders dialog variant with accessible title, status region, and close handler', () => {
    const onClose = vi.fn();
    render(
      <LazyOverlayFallback
        variant="dialog"
        title="Loading repository editor…"
        closeLabel="Close"
        onClose={onClose}
      />,
    );

    expect(screen.getByRole('dialog', { name: 'Loading repository editor…' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Loading repository editor…');

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders sheet variant with accessible dialog role and dismiss support', () => {
    const onClose = vi.fn();
    render(
      <LazyOverlayFallback
        variant="sheet"
        contentVariant="list"
        title="Loading chat history…"
        closeLabel="Close"
        onClose={onClose}
      />,
    );

    expect(screen.getByRole('dialog', { name: 'Loading chat history…' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Loading chat history…');

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders toolbar variant with toolbar role, status text, close button, and Escape dismiss', () => {
    const onClose = vi.fn();
    render(
      <LazyOverlayFallback
        variant="toolbar"
        title="Loading bulk actions…"
        closeLabel="Close"
        onClose={onClose}
      />,
    );

    expect(screen.getByRole('toolbar', { name: 'Loading bulk actions…' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Loading bulk actions…');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('uses scoped desktop left-offset class and left border on toolbar variant to match BulkActionToolbar', () => {
    render(<LazyOverlayFallback variant="toolbar" title="Loading bulk actions…" />);

    const toolbar = screen.getByRole('toolbar', { name: 'Loading bulk actions…' });
    expect(toolbar).toHaveAttribute('data-bulk-action-toolbar', 'true');
    expect(toolbar).toHaveClass('bulk-action-toolbar-dock', 'lg:border-s', 'lg:border-subtle');
    expect(toolbar).not.toHaveClass('left-0');
    expect(toolbar).not.toHaveClass('right-0');
    expect(toolbar.style.left).toBe('');

    const statusContainer = screen.getByRole('status');
    expect(statusContainer).toHaveClass('w-full', 'lg:mx-0', 'lg:max-w-none');
  });

  it('does not dismiss toolbar with Escape while another overlay owns Escape', () => {
    const onClose = vi.fn();
    render(
      <LazyOverlayFallback
        variant="toolbar"
        title="Loading bulk actions…"
        closeLabel="Close"
        onClose={onClose}
      />,
    );
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.appendChild(dialog);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    dialog.remove();
  });

  it.each(['dialog', 'sheet'] as const)(
    'suspends %s variant when KeepAliveViewActiveContext becomes false without calling onClose and reopens on return',
    (variant) => {
      const onClose = vi.fn();

      const { rerender } = render(
        <KeepAliveViewActiveContext value={true}>
          <LazyOverlayFallback
            variant={variant}
            title={`Loading ${variant}…`}
            closeLabel="Close"
            onClose={onClose}
          />
        </KeepAliveViewActiveContext>,
      );

      expect(screen.getByRole('dialog', { name: `Loading ${variant}…` })).toBeInTheDocument();

      rerender(
        <KeepAliveViewActiveContext value={false}>
          <LazyOverlayFallback
            variant={variant}
            title={`Loading ${variant}…`}
            closeLabel="Close"
            onClose={onClose}
          />
        </KeepAliveViewActiveContext>,
      );

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();

      rerender(
        <KeepAliveViewActiveContext value={true}>
          <LazyOverlayFallback
            variant={variant}
            title={`Loading ${variant}…`}
            closeLabel="Close"
            onClose={onClose}
          />
        </KeepAliveViewActiveContext>,
      );

      expect(screen.getByRole('dialog', { name: `Loading ${variant}…` })).toBeInTheDocument();
    },
  );
});
