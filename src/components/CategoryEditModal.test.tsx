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
});
