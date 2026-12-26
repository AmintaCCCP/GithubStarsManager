import { describe, expect, it } from 'vitest';
import type { Category } from '../../types';
import { getOrderedCategories, sortCategoriesByName } from './categoryHelpers';

describe('categoryHelpers ordering', () => {
  it('sortCategoriesByName keeps "all" pinned first and sorts remaining categories by localized name', () => {
    const categories: Category[] = [
      { id: 'cat-z', name: 'Zeta', icon: 'folder', keywords: [] },
      { id: 'all', name: 'All', icon: 'folder', keywords: [] },
      { id: 'cat-a', name: 'Alpha', icon: 'folder', keywords: [] },
      { id: 'cat-m', name: 'Middle', icon: 'folder', keywords: [] },
    ];

    const sortedIds = sortCategoriesByName(categories, 'en').map((c) => c.id);
    expect(sortedIds).toEqual(['all', 'cat-a', 'cat-m', 'cat-z']);
  });

  it('sortCategoriesByName sorts Chinese category names deterministically with zh locale', () => {
    const categories: Category[] = [
      { id: 'all', name: '全部', icon: 'folder', keywords: [] },
      { id: 'cat-z', name: '自动化', icon: 'folder', keywords: [] },
      { id: 'cat-a', name: '安全工具', icon: 'folder', keywords: [] },
    ];

    const sortedIds = sortCategoriesByName(categories, 'zh').map((c) => c.id);
    expect(sortedIds[0]).toBe('all');
    expect(sortedIds.slice(1)).toEqual(['cat-a', 'cat-z']);
  });

  it('getOrderedCategories applies categoryOrder across default and custom categories', () => {
    const customCategories: Category[] = [
      { id: 'custom-1', name: 'Custom One', icon: 'folder', keywords: [], isCustom: true },
      { id: 'custom-2', name: 'Custom Two', icon: 'folder', keywords: [], isCustom: true },
    ];

    const ordered = getOrderedCategories(customCategories, ['all', 'custom-2', 'custom-1'], 'en');
    expect(ordered[0].id).toBe('all');
    expect(ordered[1].id).toBe('custom-2');
    expect(ordered[2].id).toBe('custom-1');
  });
});
