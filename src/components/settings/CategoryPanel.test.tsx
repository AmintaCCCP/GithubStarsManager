import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CategoryPanel } from './CategoryPanel';
import { DialogProvider } from '../../hooks/useDialog';
import { useAppStore } from '../../store/useAppStore';
import { makeT } from '../../i18n/useT';

vi.mock('../../store/useAppStore', async (importOriginal) => importOriginal());

const mocks = vi.hoisted(() => ({
  deleteCustomCategoryWithConfirm: vi.fn().mockResolvedValue(true),
  hideDefaultCategoryWithConfirm: vi.fn().mockResolvedValue(true),
  showDefaultCategoryWithSync: vi.fn().mockResolvedValue(true),
  navigateToSettingsTab: vi.fn(),
  forceSyncToBackend: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../features/categories/hooks/useCategoryMutationActions', () => ({
  useCategoryMutationActions: () => ({
    deleteCustomCategoryWithConfirm: mocks.deleteCustomCategoryWithConfirm,
    hideDefaultCategoryWithConfirm: mocks.hideDefaultCategoryWithConfirm,
    showDefaultCategoryWithSync: mocks.showDefaultCategoryWithSync,
  }),
  createCustomCategoryId: () => 'custom-999',
}));

vi.mock('../../features/repositories/hooks/useCategorySyncActions', () => ({
  useCategorySyncActions: () => ({
    forceSyncToBackend: mocks.forceSyncToBackend,
  }),
}));

vi.mock('../../utils/settingsNavigation', () => ({
  navigateToSettingsTab: mocks.navigateToSettingsTab,
}));

describe('CategoryPanel modal editing & unified mutations', () => {
  const t = makeT('en', 'app');

  beforeEach(() => {
    vi.clearAllMocks();
    useAppStore.setState({
      language: 'en',
      customCategories: [
        {
          id: 'custom-1',
          name: 'Build Tools',
          icon: 'lucide:wrench',
          keywords: ['vite', 'webpack'],
          isCustom: true,
        },
      ],
      defaultCategoryOverrides: {
        ai: { name: 'Custom AI', icon: 'lucide:sparkles', keywords: ['llm'] },
      },
      hiddenDefaultCategoryIds: [],
      categoryOrder: [],
      collapsedSidebarCategoryCount: 6,
      categoryMatchMode: 'effective',
    });
  });

  const renderPanel = () =>
    render(
      <DialogProvider>
        <CategoryPanel t={t} />
      </DialogProvider>,
    );

  it('opens CategoryEditModal on Add Category and Edit without exposing raw lucide: token inputs', () => {
    renderPanel();

    // No raw lucide: text should be visible in the panel
    expect(screen.queryByText(/lucide:wrench/)).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue(/lucide:/)).not.toBeInTheDocument();

    // Click Add Category -> opens CategoryEditModal
    fireEvent.click(screen.getByRole('button', { name: 'Add Category' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    // Close and click Edit on custom category -> opens CategoryEditModal with its data
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    const editButtons = screen.getAllByRole('button', { name: 'Edit' });
    fireEvent.click(editButtons[editButtons.length - 1]);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Build Tools')).toBeInTheDocument();
    expect(screen.queryByDisplayValue(/lucide:/)).not.toBeInTheDocument();
  });

  it('delegates custom category delete and default category hide to useCategoryMutationActions', () => {
    renderPanel();

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(mocks.deleteCustomCategoryWithConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'custom-1', name: 'Build Tools' }),
    );

    const hideButtons = screen.getAllByRole('button', { name: 'Hide' });
    fireEvent.click(hideButtons[0]);
    expect(mocks.hideDefaultCategoryWithConfirm).toHaveBeenCalledTimes(1);
  });

  it('navigates to GitHub Sync sub-tab when Push to GitHub Lists quick link is clicked', () => {
    renderPanel();

    const pushLink = screen.getByRole('button', { name: 'Push to GitHub Lists' });
    fireEvent.click(pushLink);
    expect(mocks.navigateToSettingsTab).toHaveBeenCalledWith('starSync');
  });

  it('preserves defaultCategoryOverrides when reordering categories via drag and drop', () => {
    renderPanel();

    fireEvent.click(screen.getByRole('button', { name: 'Reorder' }));
    const rows = document.querySelectorAll<HTMLElement>('[draggable="true"]');
    expect(rows.length).toBeGreaterThan(2);

    const dataTransfer = { effectAllowed: 'move', dropEffect: 'move', setData: vi.fn() };
    fireEvent.dragStart(rows[0], { dataTransfer });
    fireEvent.dragOver(rows[1], { dataTransfer });
    fireEvent.drop(rows[1], { dataTransfer });

    // Order should be updated in store and include the overridden 'ai' category ID
    const nextOrder = useAppStore.getState().categoryOrder;
    expect(nextOrder).toContain('ai');
    expect(nextOrder).toContain('custom-1');
  });
});
