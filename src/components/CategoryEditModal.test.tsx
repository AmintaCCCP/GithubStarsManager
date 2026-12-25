import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CategoryEditModal } from './CategoryEditModal';
import { DialogProvider } from '../hooks/useDialog';
import { useAppStore } from '../store/useAppStore';
import { changeAppLanguage } from '../i18n';
import type { Category } from '../types';

vi.mock('../store/useAppStore', async (importOriginal) => importOriginal());

vi.mock('../features/settings/hooks/useStarSyncActions', () => ({
  useStarSyncActions: () => ({ pushCategoriesToLists: vi.fn().mockResolvedValue(undefined) }),
}));

const category: Category = {
  id: 'cat-1',
  name: 'Tools',
  icon: 'lucide:wrench',
  keywords: ['cli', 'dev'],
  isCustom: true,
};

describe('CategoryEditModal unsaved-changes guard', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    useAppStore.setState({
      language: 'en',
      customCategories: [category],
      defaultCategoryOverrides: {},
      listsPush: { ...useAppStore.getState().listsPush, isRunning: false },
    });
    await changeAppLanguage('en');
  });

  it('closes immediately when unmodified', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <DialogProvider>
        <CategoryEditModal isOpen onClose={onClose} category={category} />
      </DialogProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('prompts on dirty close, preserves edits on Keep editing, and closes on Discard changes', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <DialogProvider>
        <CategoryEditModal isOpen onClose={onClose} category={category} />
      </DialogProvider>,
    );

    const nameInput = screen.getByLabelText(/Category Name/i);
    fireEvent.change(nameInput, { target: { value: 'Developer Tools' } });

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText('Discard unsaved changes?')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(screen.getByLabelText(/Category Name/i)).toHaveValue('Developer Tools');
    expect(onClose).not.toHaveBeenCalled();

    await user.keyboard('{Escape}');
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('saves dirty changes directly without showing ConfirmDialog', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <DialogProvider>
        <CategoryEditModal isOpen onClose={onClose} category={category} />
      </DialogProvider>,
    );

    fireEvent.change(screen.getByLabelText(/Category Name/i), {
      target: { value: 'Renamed Tools' },
    });
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(useAppStore.getState().customCategories[0].name).toBe('Renamed Tools');
  });

  it('shows an inline error and focuses the name input when saving an empty category name', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <DialogProvider>
        <CategoryEditModal isOpen onClose={onClose} category={category} />
      </DialogProvider>,
    );

    const nameInput = screen.getByLabelText(/Category Name/i);
    fireEvent.change(nameInput, { target: { value: '   ' } });
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    expect(document.activeElement).toBe(nameInput);

    fireEvent.change(nameInput, { target: { value: 'Valid Name' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(nameInput).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('keeps footer Save as the sole primary button even when custom icon input is open', async () => {
    const user = userEvent.setup();

    render(
      <DialogProvider>
        <CategoryEditModal isOpen onClose={vi.fn()} category={category} />
      </DialogProvider>,
    );

    await user.click(screen.getByRole('button', { name: /Custom Emoji/i }));

    const dialog = screen.getByRole('dialog');
    const primaryButtons = dialog.querySelectorAll('button[data-ui-variant="primary"]');
    expect(primaryButtons).toHaveLength(1);
    expect(primaryButtons[0]).toBe(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('button', { name: 'OK' })).toHaveAttribute(
      'data-ui-variant',
      'secondary',
    );
  });

  it('guards unsubmitted custom icon draft, ignores whitespace, and resets it on reopen', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    const { rerender } = render(
      <DialogProvider>
        <CategoryEditModal isOpen onClose={onClose} category={category} />
      </DialogProvider>,
    );

    await user.click(screen.getByRole('button', { name: /Custom Emoji/i }));
    const customIconInput = screen.getByLabelText(/Custom Icon/i);

    const getFooterCancelButton = () => {
      const cancelButtons = screen.getAllByRole('button', { name: 'Cancel' });
      return cancelButtons[cancelButtons.length - 1];
    };

    // Whitespace-only custom icon draft closes without prompting
    fireEvent.change(customIconInput, { target: { value: '   ' } });
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.click(getFooterCancelButton());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    // Non-empty custom icon draft prompts on close while keeping Save disabled
    rerender(
      <DialogProvider>
        <CategoryEditModal isOpen={false} onClose={onClose} category={category} />
      </DialogProvider>,
    );
    rerender(
      <DialogProvider>
        <CategoryEditModal isOpen onClose={onClose} category={category} />
      </DialogProvider>,
    );

    await user.click(screen.getByRole('button', { name: /Custom Emoji/i }));
    fireEvent.change(screen.getByLabelText(/Custom Icon/i), { target: { value: '🚀' } });
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.click(getFooterCancelButton());
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(onClose).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(2);
    });

    // Reopening resets custom icon state cleanly
    rerender(
      <DialogProvider>
        <CategoryEditModal isOpen={false} onClose={onClose} category={category} />
      </DialogProvider>,
    );
    rerender(
      <DialogProvider>
        <CategoryEditModal isOpen onClose={onClose} category={category} />
      </DialogProvider>,
    );

    expect(screen.queryByLabelText(/Custom Icon/i)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});
