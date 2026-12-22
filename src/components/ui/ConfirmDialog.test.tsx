import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConfirmDialog } from './ConfirmDialog';

describe('ConfirmDialog', () => {
  it('renders danger severity with red icon badge, solid destructive confirm button, and wrap-break-word typography', () => {
    render(
      <ConfirmDialog
        isOpen
        type="danger"
        title="Delete repository"
        message="This will permanently delete owner/repository-name."
        confirmText="Delete permanently"
        cancelText="Cancel"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveAttribute('data-confirm-type', 'danger');

    const icon = dialog.querySelector('svg');
    expect(icon).toHaveClass('text-destructive');
    expect(icon?.parentElement).toHaveClass('bg-destructive-tint');

    const description = screen.getByText('This will permanently delete owner/repository-name.');
    expect(description).toHaveClass('wrap-break-word');
    expect(description).not.toHaveClass('break-all');

    const confirmButton = screen.getByRole('button', { name: 'Delete permanently' });
    expect(confirmButton).toHaveClass('bg-destructive', 'text-destructive-foreground');
  });

  it('renders warning severity with amber icon badge and non-destructive confirm button', () => {
    render(
      <ConfirmDialog
        isOpen
        type="warning"
        title="Discard changes"
        message="You have unsaved edits."
        confirmText="Continue"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveAttribute('data-confirm-type', 'warning');

    const icon = dialog.querySelector('svg');
    expect(icon).toHaveClass('text-warning');
    expect(icon?.parentElement).toHaveClass('bg-warning-tint');

    const confirmButton = screen.getByRole('button', { name: 'Continue' });
    expect(confirmButton).not.toHaveClass('bg-destructive');
  });

  it('renders info severity with blue icon badge', () => {
    render(
      <ConfirmDialog
        isOpen
        type="info"
        title="Sync repositories"
        message="Fetch the latest repository metadata."
        confirmText="Sync now"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );

    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveAttribute('data-confirm-type', 'info');

    const icon = dialog.querySelector('svg');
    expect(icon).toHaveClass('text-primary');
    expect(icon?.parentElement).toHaveClass('bg-accent-tint');
  });

  it('supports composed children and secondaryAction without firing onCancel', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const onSecondary = vi.fn();

    render(
      <ConfirmDialog
        isOpen
        type="danger"
        title="Uninstall plugin"
        message="Choose whether to keep or remove plugin data."
        confirmText="Uninstall & Delete Data"
        cancelText="Cancel"
        secondaryAction={{
          label: 'Uninstall & Keep Data',
          onClick: onSecondary,
        }}
        onConfirm={onConfirm}
        onCancel={onCancel}
      >
        <input aria-label="Confirm username" />
      </ConfirmDialog>,
    );

    expect(screen.getByLabelText('Confirm username')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Uninstall & Keep Data' }));
    expect(onSecondary).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
