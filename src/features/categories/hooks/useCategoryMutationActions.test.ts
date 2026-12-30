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

  it('preserves concurrent smartViews mutations when rolling back a failed custom category delete', async () => {
    const baseFilters = {
      query: '',
      tags: [],
      languages: [],
      platforms: [],
      licenses: [],
      sortBy: 'stars' as const,
      sortOrder: 'desc' as const,
    };
    const affectedStillAll = {
      id: 'sv-affected-1',
      name: 'Affected 1',
      icon: 'filter',
      categoryId: customCategory.id,
      filters: baseFilters,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };
    const affectedRetargeted = {
      id: 'sv-affected-2',
      name: 'Affected 2',
      icon: 'filter',
      categoryId: customCategory.id,
      filters: baseFilters,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };
    const unrelatedKeep = {
      id: 'sv-unrelated-1',
      name: 'Unrelated Old Name',
      icon: 'filter',
      categoryId: 'ai',
      filters: baseFilters,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };
    const unrelatedDelete = {
      id: 'sv-unrelated-2',
      name: 'To Delete',
      icon: 'filter',
      categoryId: 'backend',
      filters: baseFilters,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };
    const concurrentCreated = {
      id: 'sv-new',
      name: 'Created While Syncing',
      icon: 'filter',
      categoryId: 'ai',
      filters: baseFilters,
      createdAt: '2026-01-02T00:00:00Z',
      updatedAt: '2026-01-02T00:00:00Z',
    };

    useAppStore.setState({
      smartViews: [affectedStillAll, affectedRetargeted, unrelatedKeep, unrelatedDelete],
    });

    let rejectSync!: (err: Error) => void;
    mocks.forceSyncToBackend.mockReturnValueOnce(
      new Promise<void>((_, reject) => {
        rejectSync = reject;
      }),
    );

    const { result } = renderHook(() => useCategoryMutationActions());

    let deletePromise!: Promise<boolean>;
    act(() => {
      deletePromise = result.current.deleteCustomCategoryWithConfirm(customCategory);
    });

    // Wait until optimistic delete has applied and syncCategories is pending
    await act(async () => {
      await Promise.resolve();
    });

    // Concurrent smart view mutations while syncCategories is pending
    act(() => {
      useAppStore.setState((state) => ({
        smartViews: [
          ...state.smartViews
            .filter((v) => v.id !== unrelatedDelete.id)
            .map((v) => {
              if (v.id === unrelatedKeep.id) {
                return { ...v, name: 'Unrelated Renamed', updatedAt: '2026-01-02T01:00:00Z' };
              }
              if (v.id === affectedStillAll.id) {
                return { ...v, name: 'Affected 1 Renamed', updatedAt: '2026-01-02T01:00:00Z' };
              }
              if (v.id === affectedRetargeted.id) {
                return { ...v, categoryId: 'ai', updatedAt: '2026-01-02T01:00:00Z' };
              }
              return v;
            }),
          concurrentCreated,
        ],
      }));
    });

    let deleted = true;
    await act(async () => {
      rejectSync(new Error('sync failed'));
      deleted = await deletePromise;
    });

    expect(deleted).toBe(false);
    const finalViews = useAppStore.getState().smartViews;
    // Affected view still at 'all' restores categoryId while preserving concurrent rename/updatedAt
    expect(finalViews.find((v) => v.id === affectedStillAll.id)).toMatchObject({
      name: 'Affected 1 Renamed',
      categoryId: customCategory.id,
      updatedAt: '2026-01-02T01:00:00Z',
    });
    // Affected view concurrently moved to another category keeps its new categoryId
    expect(finalViews.find((v) => v.id === affectedRetargeted.id)).toMatchObject({
      categoryId: 'ai',
    });
    // Unrelated rename, create, and delete are preserved
    expect(finalViews.find((v) => v.id === unrelatedKeep.id)?.name).toBe('Unrelated Renamed');
    expect(finalViews.find((v) => v.id === unrelatedDelete.id)).toBeUndefined();
    expect(finalViews.find((v) => v.id === concurrentCreated.id)).toEqual(concurrentCreated);
  });

  it('preserves concurrent smartViews mutations when rolling back a failed default category hide', async () => {
    const baseFilters = {
      query: '',
      tags: [],
      languages: [],
      platforms: [],
      licenses: [],
      sortBy: 'stars' as const,
      sortOrder: 'desc' as const,
    };
    const affectedView = {
      id: 'sv-ai',
      name: 'AI View',
      icon: 'filter',
      categoryId: 'ai',
      filters: baseFilters,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };
    const createdView = {
      id: 'sv-created',
      name: 'Created View',
      icon: 'filter',
      categoryId: 'all',
      filters: baseFilters,
      createdAt: '2026-01-02T00:00:00Z',
      updatedAt: '2026-01-02T00:00:00Z',
    };

    useAppStore.setState({ smartViews: [affectedView] });

    let rejectSync!: (err: Error) => void;
    mocks.forceSyncToBackend.mockReturnValueOnce(
      new Promise<void>((_, reject) => {
        rejectSync = reject;
      }),
    );

    const { result } = renderHook(() => useCategoryMutationActions());
    let hidePromise!: Promise<boolean>;
    act(() => {
      hidePromise = result.current.hideDefaultCategoryWithConfirm({
        id: 'ai',
        name: 'AI & ML',
        icon: 'lucide:cpu',
        keywords: [],
      });
    });

    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      useAppStore.setState((state) => ({
        smartViews: [...state.smartViews, createdView],
      }));
    });

    let hidden = true;
    await act(async () => {
      rejectSync(new Error('sync failed'));
      hidden = await hidePromise;
    });

    expect(hidden).toBe(false);
    const finalViews = useAppStore.getState().smartViews;
    expect(finalViews.find((v) => v.id === affectedView.id)).toMatchObject({
      categoryId: 'ai',
      updatedAt: '2026-01-01T00:00:00Z',
    });
    expect(finalViews.find((v) => v.id === createdView.id)).toEqual(createdView);
  });
});
