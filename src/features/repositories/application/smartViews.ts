import type {
  Category,
  CategoryMatchMode,
  ReleaseSourceSettings,
  Repository,
  SearchFilters,
  SmartView,
} from '../../../types';
import { filterRepositoriesByCategory } from '../../../utils/categoryUtils';
import { applyRepoFilters, performBasicTextSearch } from '../../../utils/repoSearch';

export const SMART_VIEW_ICON_OPTIONS = [
  'sparkles',
  'filter',
  'star',
  'code',
  'flame',
  'bookmark',
  'layers',
  'shield',
  'clock',
  'tag',
] as const;

export type SmartViewIconId = (typeof SMART_VIEW_ICON_OPTIONS)[number];
export const SMART_VIEW_ICONS = SMART_VIEW_ICON_OPTIONS;

export interface SmartViewCountContext {
  repositories: readonly Repository[];
  allCategories: Category[];
  categoryMatchMode?: CategoryMatchMode;
  releaseSubscriptions?: Set<number> | number[];
  releaseSourceSettings?: ReleaseSourceSettings;
}

export function cloneSearchFilters(filters: SearchFilters): SearchFilters {
  return {
    ...filters,
    tags: [...(filters.tags ?? [])],
    languages: [...(filters.languages ?? [])],
    platforms: [...(filters.platforms ?? [])],
    licenses: [...(filters.licenses ?? [])],
  };
}

export function createSmartViewRecord(params: {
  name: string;
  icon: string;
  categoryId: string;
  filters: SearchFilters;
  nowIso?: string;
}): SmartView {
  const now = params.nowIso ?? new Date().toISOString();
  return {
    id: `sv-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: params.name.trim(),
    icon: params.icon || 'sparkles',
    categoryId: params.categoryId || 'all',
    filters: cloneSearchFilters(params.filters),
    createdAt: now,
    updatedAt: now,
  };
}

function normalizeStringArray(values?: readonly string[]): string[] {
  return [...(values ?? [])].sort();
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Returns true if the current workspace filters or category diverge from the active smart view.
 */
export function isSmartViewModified(
  view: SmartView,
  currentFilters: SearchFilters,
  currentCategoryId: string,
): boolean {
  if ((view.categoryId || 'all') !== (currentCategoryId || 'all')) return true;
  const saved = view.filters;

  if ((saved.query || '').trim() !== (currentFilters.query || '').trim()) return true;
  if (!arraysEqual(normalizeStringArray(saved.tags), normalizeStringArray(currentFilters.tags)))
    return true;
  if (
    !arraysEqual(
      normalizeStringArray(saved.languages),
      normalizeStringArray(currentFilters.languages),
    )
  ) {
    return true;
  }
  if (
    !arraysEqual(
      normalizeStringArray(saved.platforms),
      normalizeStringArray(currentFilters.platforms),
    )
  ) {
    return true;
  }
  if (
    !arraysEqual(
      normalizeStringArray(saved.licenses),
      normalizeStringArray(currentFilters.licenses),
    )
  ) {
    return true;
  }

  return (
    saved.minStars !== currentFilters.minStars ||
    saved.maxStars !== currentFilters.maxStars ||
    saved.sortBy !== currentFilters.sortBy ||
    saved.sortOrder !== currentFilters.sortOrder ||
    saved.isAnalyzed !== currentFilters.isAnalyzed ||
    saved.isSubscribed !== currentFilters.isSubscribed ||
    saved.isEdited !== currentFilters.isEdited ||
    saved.isCategoryLocked !== currentFilters.isCategoryLocked ||
    saved.analysisFailed !== currentFilters.analysisFailed ||
    saved.healthArchived !== currentFilters.healthArchived ||
    saved.healthRecentActivity !== currentFilters.healthRecentActivity ||
    saved.healthHasLicense !== currentFilters.healthHasLicense
  );
}

/**
 * Computes the live matching repository count for a saved smart view using the canonical repoSearch engine.
 */
export function countSmartViewMatches(view: SmartView, context: SmartViewCountContext): number {
  const matchedCategory =
    view.categoryId && view.categoryId !== 'all'
      ? context.allCategories.find((category) => category.id === view.categoryId)
      : undefined;
  const baseRepos = matchedCategory
    ? filterRepositoriesByCategory(
        [...context.repositories],
        matchedCategory,
        context.categoryMatchMode ?? 'effective',
      )
    : [...context.repositories];

  const afterQuery = view.filters.query?.trim()
    ? performBasicTextSearch(baseRepos, view.filters.query)
    : baseRepos;

  const filtered = applyRepoFilters(afterQuery, view.filters, {
    allCategories: context.allCategories,
    releaseSubscriptions: context.releaseSubscriptions,
    releaseSourceSettings: context.releaseSourceSettings,
  });

  return filtered.length;
}
