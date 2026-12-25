import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { KeepAliveViewActiveContext } from '../../hooks/useKeepAliveViewActive';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './dialog';

describe('Dialog keep-alive view suspension', () => {
  it('suspends portal when KeepAliveViewActiveContext becomes false without calling onOpenChange and reopens on return', () => {
    const onOpenChange = vi.fn();

    const { rerender } = render(
      <KeepAliveViewActiveContext value={true}>
        <Dialog open onOpenChange={onOpenChange}>
          <DialogContent>
            <DialogTitle>Edit Dialog</DialogTitle>
            <DialogDescription>Dialog description</DialogDescription>
            <div>Dialog body</div>
          </DialogContent>
        </Dialog>
      </KeepAliveViewActiveContext>,
    );

    expect(screen.getByRole('dialog', { name: 'Edit Dialog' })).toBeInTheDocument();

    rerender(
      <KeepAliveViewActiveContext value={false}>
        <Dialog open onOpenChange={onOpenChange}>
          <DialogContent>
            <DialogTitle>Edit Dialog</DialogTitle>
            <DialogDescription>Dialog description</DialogDescription>
            <div>Dialog body</div>
          </DialogContent>
        </Dialog>
      </KeepAliveViewActiveContext>,
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();

    rerender(
      <KeepAliveViewActiveContext value={true}>
        <Dialog open onOpenChange={onOpenChange}>
          <DialogContent>
            <DialogTitle>Edit Dialog</DialogTitle>
            <DialogDescription>Dialog description</DialogDescription>
            <div>Dialog body</div>
          </DialogContent>
        </Dialog>
      </KeepAliveViewActiveContext>,
    );

    expect(screen.getByRole('dialog', { name: 'Edit Dialog' })).toBeInTheDocument();
  });

  it('suppresses onCloseAutoFocus when closing due to view deactivation but preserves it on normal close', async () => {
    const onCloseAutoFocus = vi.fn();

    const { rerender } = render(
      <KeepAliveViewActiveContext value={true}>
        <button type="button">Trigger</button>
        <Dialog open={false}>
          <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
            <DialogTitle>Focus Guard Dialog</DialogTitle>
            <DialogDescription>Description</DialogDescription>
          </DialogContent>
        </Dialog>
      </KeepAliveViewActiveContext>,
    );

    const trigger = screen.getByRole('button', { name: 'Trigger' });
    trigger.focus();

    // Open dialog while view is active
    rerender(
      <KeepAliveViewActiveContext value={true}>
        <button type="button">Trigger</button>
        <Dialog open>
          <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
            <DialogTitle>Focus Guard Dialog</DialogTitle>
            <DialogDescription>Description</DialogDescription>
          </DialogContent>
        </Dialog>
      </KeepAliveViewActiveContext>,
    );
    expect(screen.getByRole('dialog', { name: 'Focus Guard Dialog' })).toBeInTheDocument();

    // Suspend via view deactivation: should not call onCloseAutoFocus or return focus to hidden trigger
    rerender(
      <KeepAliveViewActiveContext value={false}>
        <button type="button">Trigger</button>
        <Dialog open>
          <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
            <DialogTitle>Focus Guard Dialog</DialogTitle>
            <DialogDescription>Description</DialogDescription>
          </DialogContent>
        </Dialog>
      </KeepAliveViewActiveContext>,
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(onCloseAutoFocus).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(trigger);

    // Reopen while active, then close normally
    rerender(
      <KeepAliveViewActiveContext value={true}>
        <button type="button">Trigger</button>
        <Dialog open>
          <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
            <DialogTitle>Focus Guard Dialog</DialogTitle>
            <DialogDescription>Description</DialogDescription>
          </DialogContent>
        </Dialog>
      </KeepAliveViewActiveContext>,
    );
    expect(screen.getByRole('dialog', { name: 'Focus Guard Dialog' })).toBeInTheDocument();

    rerender(
      <KeepAliveViewActiveContext value={true}>
        <button type="button">Trigger</button>
        <Dialog open={false}>
          <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
            <DialogTitle>Focus Guard Dialog</DialogTitle>
            <DialogDescription>Description</DialogDescription>
          </DialogContent>
        </Dialog>
      </KeepAliveViewActiveContext>,
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(onCloseAutoFocus).toHaveBeenCalledTimes(1);
    });
  });

  it('stays open when rendered outside KeepAliveViewActiveContext', () => {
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
    const closeButton = screen.getByRole('button', { name: '关闭' });
    expect(closeButton.className).toContain('focus-visible:ring-ring');
    expect(closeButton.className).not.toContain('focus-visible:ring-ring/50');
    fireEvent.click(closeButton);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('allows explicit closeLabel prop to override the localized default', () => {
    render(
      <Dialog open>
        <DialogContent closeLabel="Custom close">
          <DialogTitle>Override Dialog</DialogTitle>
          <DialogDescription>Override description</DialogDescription>
        </DialogContent>
      </Dialog>,
    );

    expect(screen.getByRole('button', { name: 'Custom close' })).toBeInTheDocument();
  });
});
