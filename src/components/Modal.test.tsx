import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Modal } from './Modal';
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
});
