import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { KeepAliveViewActiveContext } from '../../hooks/useKeepAliveViewActive';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './dialog';

describe('Dialog keep-alive view suspension', () => {
  it('suspends portal when KeepAliveViewActiveContext becomes false without calling onOpenChange and reopens on return', () => {
    const onOpenChange = vi.fn();

    const { rerender } = render(
      <KeepAliveViewActiveContext.Provider value={true}>
        <Dialog open onOpenChange={onOpenChange}>
          <DialogContent>
            <DialogTitle>Edit Dialog</DialogTitle>
            <DialogDescription>Dialog description</DialogDescription>
            <div>Dialog body</div>
          </DialogContent>
        </Dialog>
      </KeepAliveViewActiveContext.Provider>,
    );

    expect(screen.getByRole('dialog', { name: 'Edit Dialog' })).toBeInTheDocument();

    rerender(
      <KeepAliveViewActiveContext.Provider value={false}>
        <Dialog open onOpenChange={onOpenChange}>
          <DialogContent>
            <DialogTitle>Edit Dialog</DialogTitle>
            <DialogDescription>Dialog description</DialogDescription>
            <div>Dialog body</div>
          </DialogContent>
        </Dialog>
      </KeepAliveViewActiveContext.Provider>,
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();

    rerender(
      <KeepAliveViewActiveContext.Provider value={true}>
        <Dialog open onOpenChange={onOpenChange}>
          <DialogContent>
            <DialogTitle>Edit Dialog</DialogTitle>
            <DialogDescription>Dialog description</DialogDescription>
            <div>Dialog body</div>
          </DialogContent>
        </Dialog>
      </KeepAliveViewActiveContext.Provider>,
    );

    expect(screen.getByRole('dialog', { name: 'Edit Dialog' })).toBeInTheDocument();
  });

  it('suppresses onCloseAutoFocus when closing due to view deactivation but preserves it on normal close', async () => {
    const onCloseAutoFocus = vi.fn();

    const { rerender } = render(
      <KeepAliveViewActiveContext.Provider value={true}>
        <button type="button">Trigger</button>
        <Dialog open={false}>
          <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
            <DialogTitle>Focus Guard Dialog</DialogTitle>
            <DialogDescription>Description</DialogDescription>
          </DialogContent>
        </Dialog>
      </KeepAliveViewActiveContext.Provider>,
    );

    const trigger = screen.getByRole('button', { name: 'Trigger' });
    trigger.focus();

    // Open dialog while view is active
    rerender(
      <KeepAliveViewActiveContext.Provider value={true}>
        <button type="button">Trigger</button>
        <Dialog open>
          <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
            <DialogTitle>Focus Guard Dialog</DialogTitle>
            <DialogDescription>Description</DialogDescription>
          </DialogContent>
        </Dialog>
      </KeepAliveViewActiveContext.Provider>,
    );
    expect(screen.getByRole('dialog', { name: 'Focus Guard Dialog' })).toBeInTheDocument();

    // Suspend via view deactivation: should not call onCloseAutoFocus or return focus to hidden trigger
    rerender(
      <KeepAliveViewActiveContext.Provider value={false}>
        <button type="button">Trigger</button>
        <Dialog open>
          <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
            <DialogTitle>Focus Guard Dialog</DialogTitle>
            <DialogDescription>Description</DialogDescription>
          </DialogContent>
        </Dialog>
      </KeepAliveViewActiveContext.Provider>,
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(onCloseAutoFocus).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(trigger);

    // Reopen while active, then close normally
    rerender(
      <KeepAliveViewActiveContext.Provider value={true}>
        <button type="button">Trigger</button>
        <Dialog open>
          <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
            <DialogTitle>Focus Guard Dialog</DialogTitle>
            <DialogDescription>Description</DialogDescription>
          </DialogContent>
        </Dialog>
      </KeepAliveViewActiveContext.Provider>,
    );
    expect(screen.getByRole('dialog', { name: 'Focus Guard Dialog' })).toBeInTheDocument();

    rerender(
      <KeepAliveViewActiveContext.Provider value={true}>
        <button type="button">Trigger</button>
        <Dialog open={false}>
          <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
            <DialogTitle>Focus Guard Dialog</DialogTitle>
            <DialogDescription>Description</DialogDescription>
          </DialogContent>
        </Dialog>
      </KeepAliveViewActiveContext.Provider>,
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(onCloseAutoFocus).toHaveBeenCalledTimes(1);
    });
  });

  it('stays open when rendered outside KeepAliveViewActiveContext.Provider', () => {
    const onOpenChange = vi.fn();

    render(
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogTitle>Global Dialog</DialogTitle>
          <DialogDescription>Global description</DialogDescription>
        </DialogContent>
      </Dialog>,
    );

    expect(screen.getByRole('dialog', { name: 'Global Dialog' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
