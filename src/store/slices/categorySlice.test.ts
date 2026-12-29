import { describe, expect, it } from 'vitest';
import { createCategorySlice } from './categorySlice';
import { defaultCategories } from '../schema';
import type { Category } from '../../types';
import type { AppStoreState } from '../types';

function createSliceHarness(initialOverrides: Partial<AppStoreState> = {}) {
  let state = {
    customCategories: [] as Category[],
    hiddenDefaultCategoryIds: [] as string[],
    defaultCategoryOverrides: {} as AppStoreState['defaultCategoryOverrides'],
    categoryOrder: [] as string[],
    selectedCategory: 'all',
    smartViews: [],
    activeSmartViewId: null,
    repositories: [],
    searchResults: [],
    ...initialOverrides,
  } as AppStoreState;

  const set = (
    updater:
      Partial<AppStoreState> | ((prev: AppStoreState) => Partial<AppStoreState> | AppStoreState),
  ) => {
    const patch = typeof updater === 'function' ? updater(state) : updater;
    state = { ...state, ...patch };
  };

  const get = () => state;
  const slice = createCategorySlice(set as never, get as never);
  state = { ...state, ...slice };

  return {
    getState: () => state,
  };
}

describe('categorySlice resetDefaultCategory helpers', () => {
  const targetDefault = defaultCategories.find((c) => c.id !== 'all')!;

  it('resetDefaultCategory removes override entirely and restores category name/icon', () => {
    const harness = createSliceHarness({
      defaultCategoryOverrides: {
        [targetDefault.id]: {
          name: 'Custom Name',
          icon: 'Flame',
          keywords: ['custom-kw'],
        },
      },
      repositories: [
        {
          id: 1,
          custom_category: 'Custom Name',
        } as never,
      ],
    });

    harness.getState().resetDefaultCategory(targetDefault.id);

    expect(harness.getState().defaultCategoryOverrides[targetDefault.id]).toBeUndefined();
    expect(harness.getState().repositories[0].custom_category).toBe(targetDefault.name);
  });

  it('resetDefaultCategoryNameIcon preserves custom keywords while resetting name and icon', () => {
    const harness = createSliceHarness({
      defaultCategoryOverrides: {
        [targetDefault.id]: {
          name: 'Renamed Category',
          icon: 'Rocket',
          keywords: ['my-keyword'],
        },
      },
      repositories: [
        {
          id: 1,
          custom_category: 'Renamed Category',
        } as never,
      ],
    });

    harness.getState().resetDefaultCategoryNameIcon(targetDefault.id);

    expect(harness.getState().defaultCategoryOverrides[targetDefault.id]).toEqual({
      keywords: ['my-keyword'],
    });
    expect(harness.getState().repositories[0].custom_category).toBe(targetDefault.name);
  });
});
