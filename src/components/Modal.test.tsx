import { fireEvent, render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Modal } from './Modal';
import { KeepAliveViewActiveContext } from '../hooks/useKeepAliveViewActive';
import * as dialogHook from '../hooks/useDialog';
import { DialogProvider } from '../hooks/useDialog';
import { useAppStore } from '../store/useAppStore';
import { changeAppLanguage } from '../i18n';

vi.mock('../store/useAppStore', async (importOriginal) => importOriginal());

describe('Modal unsaved-changes guard', () => {
  beforeEach(async () => {
    useAppStore.setState({ language: 'en' });
    await changeAppLanguage('en');
  });

  it('closes immediately without ConfirmDialog when hasUnsavedChanges is false', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <DialogProvider>
        <Modal
          isOpen
          onClose={onClose}
          title="Clean Modal"
          hasUnsavedChanges={false}
          scrollable
          footer={({ requestClose }) => (
            <button type="button" onClick={requestClose}>
              Cancel
            </button>
          )}
        >
          <div>Body</div>
        </Modal>
      </DialogProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('intercepts Escape, header close button, and footer Cancel when dirty, and supports keep-editing vs discard', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <DialogProvider>
        <Modal
          isOpen
          onClose={onClose}
          title="Dirty Modal"
          hasUnsavedChanges
          scrollable
          footer={({ requestClose }) => (
            <button type="button" onClick={requestClose}>
              Cancel
            </button>
          )}
        >
          <input aria-label="Draft" defaultValue="unsaved text" />
        </Modal>
      </DialogProvider>,
    );

    // 1. Footer Cancel -> Keep editing
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText('Discard unsaved changes?')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Draft')).toHaveValue('unsaved text');

    // 2. Escape -> Keep editing
    await user.keyboard('{Escape}');
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(onClose).not.toHaveBeenCalled();

    // 3. Header Close -> Discard changes
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    const discardBtn = screen.getByRole('button', { name: 'Discard changes' });
    expect(discardBtn).toHaveClass('bg-destructive');

    await user.click(discardBtn);
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('supports custom confirmation copy overrides', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <DialogProvider>
        <Modal
          isOpen
          onClose={onClose}
          title="Custom Copy Modal"
          hasUnsavedChanges
          unsavedChangesConfirm={{
            title: 'Custom discard title',
            message: 'Custom discard body',
            confirmText: 'Drop edits',
            cancelText: 'Stay here',
          }}
        >
          {({ requestClose }) => (
            <button type="button" onClick={requestClose}>
              Cancel
            </button>
          )}
        </Modal>
      </DialogProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('Custom discard title')).toBeInTheDocument();
    expect(screen.getByText('Custom discard body')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stay here' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Drop edits' }));

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('falls back to direct close when rendered outside DialogProvider', () => {
    const onClose = vi.fn();

    render(
      <Modal isOpen onClose={onClose} title="Standalone Modal" hasUnsavedChanges>
        {({ requestClose }) => (
          <button type="button" onClick={requestClose}>
            Cancel
          </button>
        )}
      </Modal>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('dismisses pending ConfirmDialog and does not call onClose when isOpen becomes false externally', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    const { rerender } = render(
      <DialogProvider>
        <Modal isOpen onClose={onClose} title="External Close Modal" hasUnsavedChanges>
          {({ requestClose }) => (
            <button type="button" onClick={requestClose}>
              Cancel
            </button>
          )}
        </Modal>
      </DialogProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();

    rerender(
      <DialogProvider>
        <Modal isOpen={false} onClose={onClose} title="External Close Modal" hasUnsavedChanges>
          {({ requestClose }) => (
            <button type="button" onClick={requestClose}>
              Cancel
            </button>
          )}
        </Modal>
      </DialogProvider>,
    );

    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('dismisses pending ConfirmDialog and does not call onClose when Modal unmounts', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    const { rerender } = render(
      <DialogProvider>
        <Modal isOpen onClose={onClose} title="Unmounting Modal" hasUnsavedChanges>
          {({ requestClose }) => (
            <button type="button" onClick={requestClose}>
              Cancel
            </button>
          )}
        </Modal>
      </DialogProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();

    rerender(<DialogProvider>{null}</DialogProvider>);

    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('ignores stale confirm resolution of true after isOpen becomes false or Modal unmounts', async () => {
    let resolveConfirm: ((value: boolean) => void) | null = null;
    const confirmSpy = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveConfirm = resolve;
        }),
    );
    const optionalDialogSpy = vi.spyOn(dialogHook, 'useOptionalDialog').mockReturnValue({
      toast: vi.fn(),
      toastUndo: vi.fn(),
      confirm: confirmSpy,
    });

    try {
      const onClose = vi.fn();
      const { rerender, unmount } = render(
        <Modal isOpen onClose={onClose} title="Stale Confirm Modal" hasUnsavedChanges>
          {({ requestClose }) => (
            <button type="button" onClick={requestClose}>
              Cancel
            </button>
          )}
        </Modal>,
      );

      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(confirmSpy).toHaveBeenCalledTimes(1);

      rerender(
        <Modal isOpen={false} onClose={onClose} title="Stale Confirm Modal" hasUnsavedChanges>
          {({ requestClose }) => (
            <button type="button" onClick={requestClose}>
              Cancel
            </button>
          )}
        </Modal>,
      );

      await act(async () => {
        resolveConfirm?.(true);
        await Promise.resolve();
      });
      expect(onClose).not.toHaveBeenCalled();

      // Reopen and unmount while pending
      rerender(
        <Modal isOpen onClose={onClose} title="Stale Confirm Modal" hasUnsavedChanges>
          {({ requestClose }) => (
            <button type="button" onClick={requestClose}>
              Cancel
            </button>
          )}
        </Modal>,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(confirmSpy).toHaveBeenCalledTimes(2);

      unmount();

      await act(async () => {
        resolveConfirm?.(true);
        await Promise.resolve();
      });
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      optionalDialogSpy.mockRestore();
    }
  });

  it('prevents dismissing and hides close button when closeDisabled is true', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <DialogProvider>
        <Modal isOpen onClose={onClose} title="Saving Modal" hasUnsavedChanges closeDisabled>
          {({ requestClose }) => (
            <button type="button" onClick={requestClose}>
              Cancel
            </button>
          )}
        </Modal>
      </DialogProvider>,
    );

    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();

    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('suspends a dirty Modal when KeepAliveViewActiveContext becomes false without spawning a confirm dialog and restores it on return', () => {
    const onClose = vi.fn();

    const { rerender } = render(
      <DialogProvider>
        <KeepAliveViewActiveContext value={true}>
          <Modal isOpen onClose={onClose} title="Dirty Keep-Alive Modal" hasUnsavedChanges>
            <div>Unsaved draft body</div>
          </Modal>
        </KeepAliveViewActiveContext>
      </DialogProvider>,
    );

    expect(screen.getByRole('dialog', { name: 'Dirty Keep-Alive Modal' })).toBeInTheDocument();

    rerender(
      <DialogProvider>
        <KeepAliveViewActiveContext value={false}>
          <Modal isOpen onClose={onClose} title="Dirty Keep-Alive Modal" hasUnsavedChanges>
            <div>Unsaved draft body</div>
          </Modal>
        </KeepAliveViewActiveContext>
      </DialogProvider>,
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    rerender(
      <DialogProvider>
        <KeepAliveViewActiveContext value={true}>
          <Modal isOpen onClose={onClose} title="Dirty Keep-Alive Modal" hasUnsavedChanges>
            <div>Unsaved draft body</div>
          </Modal>
        </KeepAliveViewActiveContext>
      </DialogProvider>,
    );

    expect(screen.getByRole('dialog', { name: 'Dirty Keep-Alive Modal' })).toBeInTheDocument();
    expect(screen.getByText('Unsaved draft body')).toBeInTheDocument();
  });

  it('supports ReactNode title, description, headerClassName, footerClassName, and dialogTestId', () => {
    render(
      <DialogProvider>
        <Modal
          isOpen
          onClose={vi.fn()}
          title={
            <span data-testid="custom-modal-title">
              <span>Icon</span>
              <span>Rich Title</span>
            </span>
          }
          description="Detailed subtitle for the modal"
          headerClassName="custom-header-class"
          footerClassName="custom-footer-class"
          dialogTestId="custom-dialog-testid"
          scrollable
          footer={<div>Custom Footer</div>}
        >
          <div>Body Content</div>
        </Modal>
      </DialogProvider>,
    );

    const dialog = screen.getByTestId('custom-dialog-testid');
    expect(dialog).toBeInTheDocument();
    expect(screen.getByTestId('custom-modal-title')).toHaveTextContent('Rich Title');
    const description = screen.getByText('Detailed subtitle for the modal');
    expect(description).toBeInTheDocument();
    expect(dialog).toHaveAttribute('aria-describedby', description.id);
    expect(description.closest('.app-dialog-header')).toHaveClass('custom-header-class');
    expect(screen.getByTestId('modal-footer')).toHaveClass('custom-footer-class');
  });
});
