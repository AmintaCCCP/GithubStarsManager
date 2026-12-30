import { describe, expect, it, beforeAll, beforeEach, vi } from 'vitest';
import type { Category, Repository, SmartView } from '../../types';
import {
  cloneSearchFilters,
  countAllSmartViewMatches,
  normalizeSearchFilters,
  resolveSmartViewCategoryId,
} from './application/smartViews';

let useAppStore: typeof import('../../store/useAppStore').useAppStore;

beforeAll(async () => {
  ({ useAppStore } =
    await vi.importActual<typeof import('../../store/useAppStore')>('../../store/useAppStore'));
});

const makeRepo = (overrides: Partial<Repository> = {}): Repository => ({
  id: 1,
  name: 'repo-1',
  full_name: 'octo/repo-1',
  description: 'Demo repo',
  html_url: 'https://github.com/octo/repo-1',
  stargazers_count: 42,
  forks: 5,
  forks_count: 5,
  open_issues_count: 1,
  language: 'TypeScript',
  topics: ['react'],
  created_at: '2024-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  pushed_at: '2026-01-01T00:00:00Z',
  default_branch: 'main',
  archived: false,
  disabled: false,
  license: 'MIT',
  owner: { login: 'octo', avatar_url: 'https://example.com/a.png' },
  ...overrides,
});

const allCategories: Category[] = [
  { id: 'all', name: 'All', icon: 'Folder', keywords: [], isCustom: false },
  { id: 'web', name: 'Web', icon: 'Globe', keywords: ['react'], isCustom: false },
];

describe('smartViews full-replace and stale category fallback', () => {
  beforeEach(() => {
    useAppStore.getState().resetSearchFiltersAndSmartView();
    useAppStore.setState({
      smartViews: [],
      customCategories: [],
      hiddenDefaultCategoryIds: [],
      selectedCategory: 'all',
      activeSmartViewId: null,
    });
  });

  it('normalizes partial search filters and preserves adoptionStatuses on clone', () => {
    const normalized = normalizeSearchFilters({
      languages: ['TypeScript'],
      adoptionStatuses: ['in_use'],
    });
    expect(normalized.query).toBe('');
    expect(normalized.languages).toEqual(['TypeScript']);
    expect(normalized.adoptionStatuses).toEqual(['in_use']);
    expect(normalized.tags).toEqual([]);
    expect(normalized.isAnalyzed).toBeUndefined();

    const cloned = cloneSearchFilters(normalized);
    expect(cloned).toEqual(normalized);
    expect(cloned.adoptionStatuses).not.toBe(normalized.adoptionStatuses);
  });

  it('resolves stale smart view categoryId to all with isFallback=true', () => {
    expect(resolveSmartViewCategoryId('all', allCategories)).toEqual({
      effectiveCategoryId: 'all',
      isFallback: false,
    });
    expect(resolveSmartViewCategoryId('web', allCategories)).toEqual({
      effectiveCategoryId: 'web',
      isFallback: false,
    });
    expect(resolveSmartViewCategoryId('deleted-custom-cat', allCategories)).toEqual({
      effectiveCategoryId: 'all',
      isFallback: true,
    });
  });

  it('counts smart view matches across all repositories when bound category no longer exists', () => {
    const repos = [
      makeRepo({ id: 1, language: 'TypeScript', custom_category: 'web' }),
      makeRepo({ id: 2, language: 'Rust', custom_category: 'other' }),
    ];
    const staleView: SmartView = {
      id: 'sv-stale',
      name: 'TS in deleted cat',
      icon: 'filter',
      categoryId: 'deleted-cat',
      filters: normalizeSearchFilters({ languages: ['TypeScript'] }),
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };

    const counts = countAllSmartViewMatches([staleView], {
      repositories: repos,
      allCategories,
    });
    expect(counts.get('sv-stale')).toBe(1);
  });

  it('fully replaces searchFilters when switching smart views via applySmartView without leaking prior fields', () => {
    const store = useAppStore.getState();
    const viewA: SmartView = {
      id: 'sv-a',
      name: 'View A',
      icon: 'filter',
      categoryId: 'all',
      filters: normalizeSearchFilters({
        languages: ['TypeScript'],
        isAnalyzed: true,
        adoptionStatuses: ['in_use'],
      }),
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };
    const viewB: SmartView = {
      id: 'sv-b',
      name: 'View B',
      icon: 'filter',
      categoryId: 'web',
      filters: normalizeSearchFilters({
        languages: ['Rust'],
      }),
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };

    store.applySmartView(viewA, 'all');

    expect(useAppStore.getState().searchFilters.languages).toEqual(['TypeScript']);
    expect(useAppStore.getState().searchFilters.isAnalyzed).toBe(true);
    expect(useAppStore.getState().searchFilters.adoptionStatuses).toEqual(['in_use']);

    store.applySmartView(viewB, 'web');

    const next = useAppStore.getState();
    expect(next.activeSmartViewId).toBe('sv-b');
    expect(next.selectedCategory).toBe('web');
    expect(next.searchFilters.languages).toEqual(['Rust']);
    expect(next.searchFilters.isAnalyzed).toBeUndefined();
    expect(next.searchFilters.adoptionStatuses).toEqual([]);
  });

  it('downgrades bound smart views to all when deleting a custom category or hiding a default category', () => {
    useAppStore.setState({
      customCategories: [
        { id: 'custom-1', name: 'Custom 1', icon: 'Tag', keywords: [], isCustom: true },
      ],
      smartViews: [
        {
          id: 'sv-custom',
          name: 'Bound to custom',
          icon: 'filter',
          categoryId: 'custom-1',
          filters: normalizeSearchFilters({}),
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
        {
          id: 'sv-default',
          name: 'Bound to default',
          icon: 'filter',
          categoryId: 'frontend',
          filters: normalizeSearchFilters({}),
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      ],
    });

    useAppStore.getState().deleteCustomCategory('custom-1');
    expect(useAppStore.getState().smartViews.find((v) => v.id === 'sv-custom')?.categoryId).toBe(
      'all',
    );
    expect(useAppStore.getState().smartViews.find((v) => v.id === 'sv-default')?.categoryId).toBe(
      'frontend',
    );

    useAppStore.getState().hideDefaultCategory('frontend');
    expect(useAppStore.getState().smartViews.find((v) => v.id === 'sv-default')?.categoryId).toBe(
      'all',
    );
  });
});
