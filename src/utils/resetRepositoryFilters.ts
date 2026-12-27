import type { SearchFilters, SimilarViewState } from '../types';
import {
  createResetSearchFilters,
  hasActiveQueryOrFilters,
  SEARCH_FILTERS_RESET_EVENT,
} from './repoSearch';

export interface RepositoryFilterSnapshot {
  searchFilters: SearchFilters;
  selectedCategory: string;
  activeSmartViewId: string | null;
  similarView: SimilarViewState | null;
}

export interface RepositoryViewFilterState {
  searchFilters?: Partial<SearchFilters> | null;
  selectedCategory?: string | null;
  activeSmartViewId?: string | null;
  similarView?: SimilarViewState | null;
}

export interface ResetRepositoryFiltersActions {
  cancelActiveAiSearch?: () => void;
  exitSimilarView?: () => void;
  restoreSimilarView?: (view: SimilarViewState | null) => void;
  setSelectedCategory?: (category: string) => void;
  setActiveSmartViewId?: (id: string | null) => void;
  setSearchFilters?: (filters: Partial<SearchFilters>) => void;
  dispatchResetEvent?: () => void;
}

export interface ResetRepositoryFiltersOverrides {
  selectedCategory?: string;
  searchFilters?: Partial<SearchFilters>;
}

function cloneSimilarView(view: SimilarViewState): SimilarViewState {
  return {
    ...view,
    anchorRepo: view.anchorRepo ? { ...view.anchorRepo } : undefined,
    similarResults: [...view.similarResults],
    originalSearchResults: [...view.originalSearchResults],
    originalSearchFilters: cloneRepositorySearchFilters(view.originalSearchFilters),
  };
}

export function cloneRepositorySearchFilters(
  filters?: Partial<SearchFilters> | null,
): SearchFilters {
  const base = createResetSearchFilters();
  if (!filters) {
    return base;
  }
  return {
    ...base,
    ...filters,
    tags: [...(filters.tags ?? [])],
    languages: [...(filters.languages ?? [])],
    platforms: [...(filters.platforms ?? [])],
    licenses: [...(filters.licenses ?? [])],
  };
}

export function captureRepositoryFilterSnapshot(
  state: RepositoryViewFilterState,
): RepositoryFilterSnapshot {
  return {
    searchFilters: cloneRepositorySearchFilters(state.searchFilters),
    selectedCategory: state.selectedCategory || 'all',
    activeSmartViewId: state.activeSmartViewId ?? null,
    similarView: state.similarView?.active ? cloneSimilarView(state.similarView) : null,
  };
}

export function hasActiveRepositoryViewFilters(snapshot: RepositoryFilterSnapshot): boolean {
  return (
    snapshot.selectedCategory !== 'all' ||
    Boolean(snapshot.activeSmartViewId) ||
    Boolean(snapshot.similarView?.active) ||
    snapshot.searchFilters.sortBy !== 'stars' ||
    snapshot.searchFilters.sortOrder !== 'desc' ||
    hasActiveQueryOrFilters(snapshot.searchFilters)
  );
}

function defaultDispatchResetEvent(): void {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(SEARCH_FILTERS_RESET_EVENT));
  }
}

/**
 * Reset all conflicting repository view filters in a single deterministic sequence:
 * 1. Cancel any active AI search
 * 2. Exit similar repository view
 * 3. Reset selected category (or apply target category)
 * 4. Clear active smart view
 * 5. Dispatch SEARCH_FILTERS_RESET_EVENT so SearchBar clears local input & AI search state
 * 6. Reset searchFilters (with optional drilldown overrides)
 */
export function resetRepositoryFilters(
  actions: ResetRepositoryFiltersActions,
  overrides?: ResetRepositoryFiltersOverrides,
): void {
  actions.cancelActiveAiSearch?.();
  actions.exitSimilarView?.();
  actions.setSelectedCategory?.(overrides?.selectedCategory ?? 'all');
  actions.setActiveSmartViewId?.(null);
  (actions.dispatchResetEvent ?? defaultDispatchResetEvent)();
  actions.setSearchFilters?.({
    ...createResetSearchFilters(),
    ...overrides?.searchFilters,
  });
}

/**
 * Restore a previously captured filter snapshot (used by one-click Undo after analytics drilldown).
 */
export function restoreRepositoryFilterSnapshot(
  snapshot: RepositoryFilterSnapshot,
  actions: ResetRepositoryFiltersActions,
): void {
  actions.cancelActiveAiSearch?.();
  actions.exitSimilarView?.();
  (actions.dispatchResetEvent ?? defaultDispatchResetEvent)();
  actions.setSelectedCategory?.(snapshot.selectedCategory || 'all');
  actions.setSearchFilters?.(cloneRepositorySearchFilters(snapshot.searchFilters));
  actions.setActiveSmartViewId?.(snapshot.activeSmartViewId);
  if (snapshot.similarView) {
    actions.restoreSimilarView?.(cloneSimilarView(snapshot.similarView));
  }
}
