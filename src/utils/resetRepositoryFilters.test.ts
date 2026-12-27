import { describe, expect, it, vi } from 'vitest';
import {
  captureRepositoryFilterSnapshot,
  cloneRepositorySearchFilters,
  hasActiveRepositoryViewFilters,
  resetRepositoryFilters,
  restoreRepositoryFilterSnapshot,
} from './resetRepositoryFilters';
import { createResetSearchFilters, SEARCH_FILTERS_RESET_EVENT } from './repoSearch';
import type { SimilarViewState } from '../types';

const makeSimilarView = (overrides: Partial<SimilarViewState> = {}): SimilarViewState => ({
  active: true,
  status: 'ready',
  anchorRepoFullName: 'org/anchor',
  anchorRepoName: 'anchor',
  similarResults: [],
  originalSearchResults: [],
  originalSearchFilters: createResetSearchFilters(),
  ...overrides,
});

describe('resetRepositoryFilters', () => {
  it('runs reset actions in the deterministic order and applies drilldown overrides', () => {
    const callOrder: string[] = [];
    const dispatchSpy = vi.spyOn(window, 'dispatchEvent');
    const listener = vi.fn(() => callOrder.push('dispatchResetEvent'));
    window.addEventListener(SEARCH_FILTERS_RESET_EVENT, listener);

    const actions = {
      cancelActiveAiSearch: vi.fn(() => callOrder.push('cancelActiveAiSearch')),
      exitSimilarView: vi.fn(() => callOrder.push('exitSimilarView')),
      setSelectedCategory: vi.fn(() => callOrder.push('setSelectedCategory')),
      setActiveSmartViewId: vi.fn(() => callOrder.push('setActiveSmartViewId')),
      setSearchFilters: vi.fn(() => callOrder.push('setSearchFilters')),
    };

    try {
      resetRepositoryFilters(actions, {
        searchFilters: { languages: ['TypeScript'] },
      });

      expect(callOrder).toEqual([
        'cancelActiveAiSearch',
        'exitSimilarView',
        'setSelectedCategory',
        'setActiveSmartViewId',
        'dispatchResetEvent',
        'setSearchFilters',
      ]);
      expect(actions.setSelectedCategory).toHaveBeenCalledWith('all');
      expect(actions.setActiveSmartViewId).toHaveBeenCalledWith(null);
      expect(actions.setSearchFilters).toHaveBeenCalledWith({
        ...createResetSearchFilters(),
        languages: ['TypeScript'],
      });
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(SEARCH_FILTERS_RESET_EVENT, listener);
      dispatchSpy.mockRestore();
    }
  });

  it('supports category drilldown override while clearing all other search filters', () => {
    const setSelectedCategory = vi.fn();
    const setSearchFilters = vi.fn();

    resetRepositoryFilters(
      {
        setSelectedCategory,
        setSearchFilters,
        dispatchResetEvent: vi.fn(),
      },
      { selectedCategory: 'ai-tools' },
    );

    expect(setSelectedCategory).toHaveBeenCalledWith('ai-tools');
    expect(setSearchFilters).toHaveBeenCalledWith(createResetSearchFilters());
  });

  it('detects active filters across category, query, facets, smart view, and similar view', () => {
    const clean = captureRepositoryFilterSnapshot({
      searchFilters: createResetSearchFilters(),
      selectedCategory: 'all',
      activeSmartViewId: null,
      similarView: null,
    });
    expect(hasActiveRepositoryViewFilters(clean)).toBe(false);

    expect(
      hasActiveRepositoryViewFilters(
        captureRepositoryFilterSnapshot({
          searchFilters: createResetSearchFilters(),
          selectedCategory: 'dev',
        }),
      ),
    ).toBe(true);

    expect(
      hasActiveRepositoryViewFilters(
        captureRepositoryFilterSnapshot({
          searchFilters: { ...createResetSearchFilters(), query: 'vite' },
          selectedCategory: 'all',
        }),
      ),
    ).toBe(true);

    expect(
      hasActiveRepositoryViewFilters(
        captureRepositoryFilterSnapshot({
          searchFilters: createResetSearchFilters(),
          selectedCategory: 'all',
          activeSmartViewId: 'view-1',
        }),
      ),
    ).toBe(true);

    expect(
      hasActiveRepositoryViewFilters(
        captureRepositoryFilterSnapshot({
          searchFilters: createResetSearchFilters(),
          selectedCategory: 'all',
          similarView: makeSimilarView(),
        }),
      ),
    ).toBe(true);

    expect(
      hasActiveRepositoryViewFilters(
        captureRepositoryFilterSnapshot({
          searchFilters: { ...createResetSearchFilters(), sortBy: 'updated' },
          selectedCategory: 'all',
        }),
      ),
    ).toBe(true);
  });

  it('clones snapshot arrays immutably and restores snapshot cleanly after reset event', () => {
    const originalFilters = {
      ...createResetSearchFilters(),
      query: 'router',
      languages: ['Rust'],
      licenses: ['MIT'],
      tags: ['cli'],
      platforms: ['linux'],
    };
    const similarOriginalFilters = {
      ...createResetSearchFilters(),
      languages: ['Go'],
    };
    const similarView = makeSimilarView({
      similarResults: [],
      originalSearchFilters: similarOriginalFilters,
    });
    const snapshot = captureRepositoryFilterSnapshot({
      searchFilters: originalFilters,
      selectedCategory: 'systems',
      activeSmartViewId: 'sv-rust',
      similarView,
    });

    // Mutate source arrays to ensure snapshot isolation
    originalFilters.languages.push('Go');
    expect(snapshot.searchFilters.languages).toEqual(['Rust']);
    similarOriginalFilters.languages.push('Rust');
    expect(snapshot.similarView?.originalSearchFilters.languages).toEqual(['Go']);

    const callOrder: string[] = [];
    const actions = {
      cancelActiveAiSearch: vi.fn(() => callOrder.push('cancelActiveAiSearch')),
      exitSimilarView: vi.fn(() => callOrder.push('exitSimilarView')),
      dispatchResetEvent: vi.fn(() => callOrder.push('dispatchResetEvent')),
      setSelectedCategory: vi.fn(() => callOrder.push('setSelectedCategory')),
      setSearchFilters: vi.fn(() => callOrder.push('setSearchFilters')),
      setActiveSmartViewId: vi.fn(() => callOrder.push('setActiveSmartViewId')),
      restoreSimilarView: vi.fn(() => callOrder.push('restoreSimilarView')),
    };

    restoreRepositoryFilterSnapshot(snapshot, actions);

    expect(callOrder).toEqual([
      'cancelActiveAiSearch',
      'exitSimilarView',
      'dispatchResetEvent',
      'setSelectedCategory',
      'setSearchFilters',
      'setActiveSmartViewId',
      'restoreSimilarView',
    ]);
    expect(actions.setSelectedCategory).toHaveBeenCalledWith('systems');
    expect(actions.setActiveSmartViewId).toHaveBeenCalledWith('sv-rust');
    expect(actions.setSearchFilters).toHaveBeenCalledWith(
      cloneRepositorySearchFilters(snapshot.searchFilters),
    );
    expect(actions.restoreSimilarView).toHaveBeenCalledWith(
      expect.objectContaining({
        active: true,
        originalSearchFilters: expect.objectContaining({ languages: ['Go'] }),
      }),
    );
  });

  it('does not invoke restoreSimilarView when no similar view was active before drilldown', () => {
    const restoreSimilarView = vi.fn();
    const snapshot = captureRepositoryFilterSnapshot({
      searchFilters: createResetSearchFilters(),
      selectedCategory: 'all',
      similarView: null,
    });

    restoreRepositoryFilterSnapshot(snapshot, {
      dispatchResetEvent: vi.fn(),
      restoreSimilarView,
    });

    expect(restoreSimilarView).not.toHaveBeenCalled();
  });
});
