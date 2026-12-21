import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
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
});
