import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createCustomCategoryId, useCategoryMutationActions } from './useCategoryMutationActions';
import { useAppStore } from '../../../store/useAppStore';

vi.mock('../../../store/useAppStore', async (importOriginal) => importOriginal());

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  toast: vi.fn(),
  forceSyncToBackend: vi.fn(),
}));

vi.mock('../../../hooks/useDialog', () => ({
  useDialog: () => ({
    confirm: mocks.confirm,
    toast: mocks.toast,
  }),
}));

vi.mock('../../repositories/hooks/useCategorySyncActions', () => ({
  useCategorySyncActions: () => ({
    forceSyncToBackend: mocks.forceSyncToBackend,
  }),
}));

describe('createCustomCategoryId', () => {
  it('generates custom-<timestamp> IDs matching the unified convention', () => {
    const id = createCustomCategoryId();
    expect(id).toMatch(/^custom-\d+$/);
  });
});

describe('useCategoryMutationActions', () => {
  const customCategory = {
    id: 'custom-123',
    name: 'My Tools',
    icon: 'lucide:wrench',
    keywords: ['tool'],
    isCustom: true,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.confirm.mockResolvedValue(true);
    mocks.forceSyncToBackend.mockResolvedValue(undefined);
    useAppStore.setState({
      language: 'en',
      customCategories: [customCategory],
      hiddenDefaultCategoryIds: [],
      defaultCategoryOverrides: {},
      categoryOrder: ['all', 'ai', 'custom-123'],
    });
  });

  it('deletes a custom category after confirm and syncs to backend', async () => {
    const { result } = renderHook(() => useCategoryMutationActions());

    let deleted = false;
    await act(async () => {
      deleted = await result.current.deleteCustomCategoryWithConfirm(customCategory);
    });

    expect(deleted).toBe(true);
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(mocks.forceSyncToBackend).toHaveBeenCalledWith({ reportFailures: true });
    expect(useAppStore.getState().customCategories).toHaveLength(0);
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('aborts delete when user cancels confirmation dialog', async () => {
    mocks.confirm.mockResolvedValue(false);
    const { result } = renderHook(() => useCategoryMutationActions());

    let deleted = true;
    await act(async () => {
      deleted = await result.current.deleteCustomCategoryWithConfirm(customCategory);
    });

    expect(deleted).toBe(false);
    expect(mocks.forceSyncToBackend).not.toHaveBeenCalled();
    expect(useAppStore.getState().customCategories).toHaveLength(1);
  });

  it('rolls back custom category deletion and shows an error toast when backend sync fails', async () => {
    const affectedRepo = {
      id: 1,
      name: 'alpha',
      full_name: 'octocat/alpha',
      html_url: 'https://github.com/octocat/alpha',
      description: null,
      language: 'TypeScript',
      stargazers_count: 10,
      forks: 1,
      forks_count: 1,
      open_issues_count: 0,
      topics: [],
      created_at: '2025-01-01T00:00:00Z',
      updated_at: '2025-01-02T00:00:00Z',
      pushed_at: '2025-01-02T00:00:00Z',
      owner: { login: 'octocat', avatar_url: 'https://example.com/a.png' },
      custom_category: customCategory.name,
      category_locked: true,
      last_edited: '2025-01-03T00:00:00Z',
    };
    const unrelatedRepo = {
      ...affectedRepo,
      id: 2,
      name: 'beta',
      full_name: 'octocat/beta',
      html_url: 'https://github.com/octocat/beta',
      custom_category: 'Other',
      category_locked: false,
    };
    const secondCustomCategory = {
      id: 'custom-456',
      name: 'Second',
      icon: 'lucide:star',
      keywords: [],
      isCustom: true,
    };
    useAppStore.setState({
      customCategories: [customCategory, secondCustomCategory],
      repositories: [affectedRepo, unrelatedRepo],
      searchResults: [affectedRepo],
      selectedCategory: customCategory.id,
    });
    mocks.forceSyncToBackend.mockRejectedValue(new Error('network error'));
    const { result } = renderHook(() => useCategoryMutationActions());

    let deleted = true;
    await act(async () => {
      deleted = await result.current.deleteCustomCategoryWithConfirm(customCategory);
    });

    expect(deleted).toBe(false);
    expect(useAppStore.getState().customCategories).toEqual([customCategory, secondCustomCategory]);
    expect(useAppStore.getState().categoryOrder).toEqual(['all', 'ai', 'custom-123']);
    expect(useAppStore.getState().repositories[0]).toMatchObject({
      id: 1,
      custom_category: customCategory.name,
      category_locked: true,
      last_edited: '2025-01-03T00:00:00Z',
    });
    expect(useAppStore.getState().repositories[1]).toEqual(unrelatedRepo);
    expect(useAppStore.getState().searchResults[0]).toMatchObject({
      id: 1,
      custom_category: customCategory.name,
      category_locked: true,
      last_edited: '2025-01-03T00:00:00Z',
    });
    expect(useAppStore.getState().selectedCategory).toBe(customCategory.id);
    expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'error');
  });

  it('hides a default category after confirm and rolls back on sync failure', async () => {
    useAppStore.setState({ selectedCategory: 'ai' });
    mocks.forceSyncToBackend.mockRejectedValue(new Error('sync failed'));
    const { result } = renderHook(() => useCategoryMutationActions());

    let hidden = true;
    await act(async () => {
      hidden = await result.current.hideDefaultCategoryWithConfirm({
        id: 'ai',
        name: 'AI & ML',
        icon: 'lucide:cpu',
        keywords: [],
      });
    });

    expect(hidden).toBe(false);
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(mocks.forceSyncToBackend).toHaveBeenCalledWith({ reportFailures: true });
    expect(useAppStore.getState().hiddenDefaultCategoryIds).toEqual([]);
    expect(useAppStore.getState().selectedCategory).toBe('ai');
    expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'error');
  });

  it('restores a hidden default category and rolls back on sync failure', async () => {
    useAppStore.setState({ hiddenDefaultCategoryIds: ['ai'] });
    mocks.forceSyncToBackend.mockRejectedValue(new Error('sync failed'));
    const { result } = renderHook(() => useCategoryMutationActions());

    let restored = true;
    await act(async () => {
      restored = await result.current.showDefaultCategoryWithSync('ai');
    });

    expect(restored).toBe(false);
    expect(mocks.forceSyncToBackend).toHaveBeenCalledWith({ reportFailures: true });
    expect(useAppStore.getState().hiddenDefaultCategoryIds).toEqual(['ai']);
    expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'error');
  });
});
