import type {
  Category,
  CategoryMatchMode,
  ReleaseSourceSettings,
  Repository,
  SearchFilters,
  SmartView,
} from '../../../types';
import { matchesCategory } from '../../../utils/categoryUtils';
import { buildRepoSearchableText, createRepoFilterPredicate } from '../../../utils/repoSearch';
import { getCachedActiveReleaseSourceIndex } from '../../../utils/releaseSources';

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

export const SMART_VIEW_ICONS = SMART_VIEW_ICON_OPTIONS;

export interface SmartViewCountContext {
  repositories: readonly Repository[];
  allCategories: Category[];
  categoryMatchMode?: CategoryMatchMode;
  releaseSubscriptions?: Set<number> | number[];
  releaseSourceSettings?: ReleaseSourceSettings;
}

const DEFAULT_SMART_VIEW_FILTERS: SearchFilters = {
  query: '',
  tags: [],
  languages: [],
  platforms: [],
  licenses: [],
  adoptionStatuses: [],
  minStars: undefined,
  maxStars: undefined,
  sortBy: 'stars',
  sortOrder: 'desc',
  isAnalyzed: undefined,
  isSubscribed: undefined,
  isEdited: undefined,
  isCategoryLocked: undefined,
  analysisFailed: undefined,
  healthArchived: undefined,
  healthRecentActivity: undefined,
  healthHasLicense: undefined,
};

export function normalizeSearchFilters(filters?: Partial<SearchFilters> | null): SearchFilters {
  const source = filters ?? {};
  return {
    ...DEFAULT_SMART_VIEW_FILTERS,
    ...source,
    query: source.query ?? DEFAULT_SMART_VIEW_FILTERS.query,
    sortBy: source.sortBy ?? DEFAULT_SMART_VIEW_FILTERS.sortBy,
    sortOrder: source.sortOrder ?? DEFAULT_SMART_VIEW_FILTERS.sortOrder,
    tags: [...(source.tags ?? [])],
    languages: [...(source.languages ?? [])],
    platforms: [...(source.platforms ?? [])],
    licenses: [...(source.licenses ?? [])],
    adoptionStatuses: [...(source.adoptionStatuses ?? [])],
  };
}

export function cloneSearchFilters(filters: Partial<SearchFilters>): SearchFilters {
  return normalizeSearchFilters(filters);
}

export function resolveSmartViewCategoryId(
  categoryId: string | undefined,
  allCategories: readonly Category[],
): { effectiveCategoryId: string; isFallback: boolean } {
  if (!categoryId || categoryId === 'all') {
    return { effectiveCategoryId: 'all', isFallback: false };
  }
  const exists = allCategories.some((category) => category.id === categoryId);
  if (!exists) {
    return { effectiveCategoryId: 'all', isFallback: true };
  }
  return { effectiveCategoryId: categoryId, isFallback: false };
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
  if (
    !arraysEqual(
      normalizeStringArray(saved.adoptionStatuses),
      normalizeStringArray(currentFilters.adoptionStatuses),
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

interface CompiledSmartViewMatcher {
  id: string;
  matchedCategory: Category | undefined;
  queryWords: string[];
  predicate: (repo: Repository) => boolean;
}

function compileSmartViewMatcher(
  view: SmartView,
  context: SmartViewCountContext,
  sharedReleaseSourceIndex: ReturnType<typeof getCachedActiveReleaseSourceIndex> | undefined,
): CompiledSmartViewMatcher {
  const matchedCategory =
    view.categoryId && view.categoryId !== 'all'
      ? context.allCategories.find((category) => category.id === view.categoryId)
      : undefined;
  const normalizedQuery = view.filters.query?.toLowerCase().trim() ?? '';
  const queryWords = normalizedQuery ? normalizedQuery.split(/\s+/).filter(Boolean) : [];
  const predicate = createRepoFilterPredicate(view.filters, {
    allCategories: context.allCategories,
    releaseSubscriptions: context.releaseSubscriptions,
    releaseSourceSettings: context.releaseSourceSettings,
    activeReleaseSourceIndex: sharedReleaseSourceIndex,
  });
  return {
    id: view.id,
    matchedCategory,
    queryWords,
    predicate,
  };
}

/**
 * Computes live matching repository counts for all smart views in a single pass over repositories
 * without copying or sorting arrays, sharing release source index and lazily building searchable text.
 */
export function countAllSmartViewMatches(
  views: readonly SmartView[],
  context: SmartViewCountContext,
): Map<string, number> {
  const counts = new Map<string, number>();
  if (views.length === 0) return counts;

  const sharedReleaseSourceIndex = context.releaseSourceSettings
    ? getCachedActiveReleaseSourceIndex({
        releaseSubscriptions: context.releaseSubscriptions ?? new Set<number>(),
        releaseSourceSettings: context.releaseSourceSettings,
      })
    : undefined;

  const categoryMatchMode = context.categoryMatchMode ?? 'effective';
  const matchers = views.map((view) => {
    counts.set(view.id, 0);
    return compileSmartViewMatcher(view, context, sharedReleaseSourceIndex);
  });

  for (const repo of context.repositories) {
    let searchableText: string | null = null;
    for (const matcher of matchers) {
      if (
        matcher.matchedCategory &&
        !matchesCategory(repo, matcher.matchedCategory, categoryMatchMode)
      ) {
        continue;
      }
      if (!matcher.predicate(repo)) {
        continue;
      }
      if (matcher.queryWords.length > 0) {
        if (searchableText === null) {
          searchableText = buildRepoSearchableText(repo);
        }
        let allWordsMatch = true;
        for (const word of matcher.queryWords) {
          if (!searchableText.includes(word)) {
            allWordsMatch = false;
            break;
          }
        }
        if (!allWordsMatch) continue;
      }
      counts.set(matcher.id, (counts.get(matcher.id) ?? 0) + 1);
    }
  }

  return counts;
}

/**
 * Computes the live matching repository count for a saved smart view without copying or sorting.
 */
export function countSmartViewMatches(view: SmartView, context: SmartViewCountContext): number {
  return countAllSmartViewMatches([view], context).get(view.id) ?? 0;
}
