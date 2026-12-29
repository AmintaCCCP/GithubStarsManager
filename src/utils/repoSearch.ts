import type { Category, ReleaseSourceSettings, Repository, SearchFilters } from '../types';
import { isRepoCustomized } from './repoUtils';
import { normalizeLicense } from './licenseFilter';
import {
  getCachedActiveReleaseSourceIndex,
  isRepositoryTrackedInIndex,
  type ActiveReleaseSourceIndex,
} from './releaseSources';
import { hasDeclaredLicense, hasRecentActivity, isArchivedRepository } from './repositoryHealth';

/** Partial filters used by MCP and UI search (all fields optional except when provided). */
export type RepoSearchFilterInput = Partial<SearchFilters> & {
  category?: string;
  limit?: number;
  offset?: number;
};

export function buildRepoSearchableText(repo: Repository): string {
  return [
    repo.name,
    repo.full_name,
    repo.custom_alias || '',
    repo.custom_notes || '',
    repo.description || '',
    repo.custom_description || '',
    repo.language || '',
    ...(repo.topics || []),
    repo.ai_summary || '',
    ...(repo.ai_tags || []),
    ...(repo.ai_platforms || []),
    ...(repo.custom_tags || []),
    repo.custom_category || '',
    normalizeLicense(repo.license),
  ]
    .join(' ')
    .toLowerCase();
}

export function performBasicTextSearch<T extends Repository>(repos: T[], query: string): T[] {
  const normalizedQuery = query.toLowerCase().trim();
  if (!normalizedQuery) return repos;

  const queryWords = normalizedQuery.split(/\s+/).filter(Boolean);

  return repos.filter((repo) => {
    const searchableText = buildRepoSearchableText(repo);
    return queryWords.every((word) => searchableText.includes(word));
  });
}

const toSortableTimestamp = (value?: string): number => {
  const timestamp = value ? Date.parse(value) : Number.NaN;
  return Number.isFinite(timestamp) ? timestamp : 0;
};

/**
 * Resolve the sort key for "recently updated" ordering.
 *
 * Prefers `pushed_at` (last code push) and falls back to `updated_at` when
 * `pushed_at` is missing or unparsable, keeping list sorting consistent with
 * the card "Last pushed" label and stats (#45, #342).
 *
 * @param repo Repository to score.
 * @returns Milliseconds since epoch, or 0 when neither timestamp parses.
 */
const toUpdatedSortValue = (repo: Repository): number => {
  const pushed = toSortableTimestamp(repo.pushed_at);
  if (pushed > 0) return pushed;
  return toSortableTimestamp(repo.updated_at);
};

/**
 * Resolve the comparable sort value for a repository.
 *
 * @param repo Repository to score.
 * @param sortBy Active sort mode; `updated`/default prefer last push time.
 * @returns Numeric timestamp, star count, or lowercase name for comparison.
 */
function getSortValue(repo: Repository, sortBy: SearchFilters['sortBy']): number | string {
  switch (sortBy) {
    case 'stars': {
      const stars = Number(repo.stargazers_count);
      return Number.isFinite(stars) ? stars : 0;
    }
    case 'updated':
      // “按更新排序”按最近代码变更（push）排序，用 GitHub 的 pushed_at。
      return toUpdatedSortValue(repo);
    case 'name':
      return repo.name.toLocaleLowerCase();
    case 'starred':
      return toSortableTimestamp(repo.starred_at);
    case 'created':
      // “按创建时间排序”用于成熟度视角：越新创建的仓库排在越前（desc）。
      return toSortableTimestamp(repo.created_at);
    default:
      return toUpdatedSortValue(repo);
  }
}

export const REPO_SEARCH_MATCH_PRIORITY = {
  /** 精确匹配：名称类字段完全等于查询词 */
  EXACT_NAME: 0,
  /** 前缀匹配：名称类字段以查询词开头，或多词查询全部词命中名称且包含前缀命中 */
  PREFIX_NAME: 1,
  /** 名称包含匹配：查询词（或多词全部词）出现在名称类字段中 */
  CONTAINS_NAME: 2,
  /** 多词部分名称命中：多词查询时部分词命中名称类字段 */
  PARTIAL_NAME: 3,
  /** 其他字段命中：description / ai_summary / custom_notes / topics / tags / owner.login 等 */
  OTHER_FIELD: 4,
} as const;

export type RepoSearchMatchPriority =
  (typeof REPO_SEARCH_MATCH_PRIORITY)[keyof typeof REPO_SEARCH_MATCH_PRIORITY];

function normalizeNameToken(value?: string | null): string {
  return value ? value.trim().toLowerCase().replace(/\s+/g, ' ') : '';
}

function getRepoNameCandidates(repo: Repository): {
  primary: string[];
  fullName: string;
} {
  const name = normalizeNameToken(repo.name);
  const fullName = normalizeNameToken(repo.full_name);
  const slashIndex = fullName.lastIndexOf('/');
  const shortName = slashIndex >= 0 ? fullName.slice(slashIndex + 1).trim() : fullName;
  const customAlias = normalizeNameToken(repo.custom_alias);

  const primary: string[] = [];
  for (const candidate of [name, shortName, customAlias]) {
    if (candidate && !primary.includes(candidate)) {
      primary.push(candidate);
    }
  }
  return { primary, fullName };
}

function getCandidatesForTerm(
  candidates: { primary: string[]; fullName: string },
  term: string,
): string[] {
  if (
    term.includes('/') &&
    candidates.fullName &&
    !candidates.primary.includes(candidates.fullName)
  ) {
    return [...candidates.primary, candidates.fullName];
  }
  return candidates.primary;
}

/**
 * Compute deterministic name-match priority tier for non-AI repository text search.
 * Lower number means higher priority.
 *
 * Name fields (`name`, short name after `/` in `full_name`, `custom_alias`, plus
 * `full_name` when the query/term contains `/`) strictly outrank non-name fields
 * (`description`, `custom_description`, `ai_summary`, `custom_notes`, `language`,
 * `topics`, `ai_tags`, `custom_tags`, `owner.login`, etc.).
 */
export function getRepoNameMatchPriority(repo: Repository, query: string): RepoSearchMatchPriority {
  const normalizedQuery = query.toLowerCase().trim();
  if (!normalizedQuery) return REPO_SEARCH_MATCH_PRIORITY.OTHER_FIELD;

  const queryWords = normalizedQuery.split(/\s+/).filter(Boolean);
  if (queryWords.length === 0) return REPO_SEARCH_MATCH_PRIORITY.OTHER_FIELD;

  const repoNames = getRepoNameCandidates(repo);
  const collapsedQuery = queryWords.join(' ');
  const fullQueryCandidates = getCandidatesForTerm(repoNames, collapsedQuery);

  // 1. 精确匹配（单词或多词完整匹配 name / shortName / custom_alias / full_name）
  if (fullQueryCandidates.some((candidate) => candidate === collapsedQuery)) {
    return REPO_SEARCH_MATCH_PRIORITY.EXACT_NAME;
  }

  // 2. 前缀匹配（完整查询词前缀命中）
  if (fullQueryCandidates.some((candidate) => candidate.startsWith(collapsedQuery))) {
    return REPO_SEARCH_MATCH_PRIORITY.PREFIX_NAME;
  }

  // 单词查询：包含匹配 → 名称包含，否则归入其他字段命中
  if (queryWords.length === 1) {
    if (fullQueryCandidates.some((candidate) => candidate.includes(collapsedQuery))) {
      return REPO_SEARCH_MATCH_PRIORITY.CONTAINS_NAME;
    }
    return REPO_SEARCH_MATCH_PRIORITY.OTHER_FIELD;
  }

  // 多词查询：按分词评估名称类字段命中情况
  let matchedWordCount = 0;
  let hasPrefixMatch = false;
  for (const word of queryWords) {
    const wordCandidates = getCandidatesForTerm(repoNames, word);
    if (wordCandidates.some((candidate) => candidate.includes(word))) {
      matchedWordCount += 1;
      if (!hasPrefixMatch && wordCandidates.some((candidate) => candidate.startsWith(word))) {
        hasPrefixMatch = true;
      }
    }
  }

  if (matchedWordCount === queryWords.length) {
    return hasPrefixMatch
      ? REPO_SEARCH_MATCH_PRIORITY.PREFIX_NAME
      : REPO_SEARCH_MATCH_PRIORITY.CONTAINS_NAME;
  }
  if (matchedWordCount > 0) {
    return REPO_SEARCH_MATCH_PRIORITY.PARTIAL_NAME;
  }
  return REPO_SEARCH_MATCH_PRIORITY.OTHER_FIELD;
}

export function sortRepositories<T extends Repository>(
  repos: T[],
  sortBy: SearchFilters['sortBy'] = 'stars',
  sortOrder: SearchFilters['sortOrder'] = 'desc',
  query?: string,
): T[] {
  if (repos.length <= 1) return [...repos];
  const direction = sortOrder === 'desc' ? -1 : 1;
  const trimmedQuery = query?.trim() ?? '';
  const useNamePriority = trimmedQuery.length > 0;
  const decorated = repos.map((repo) => ({
    repo,
    priority: useNamePriority ? getRepoNameMatchPriority(repo, trimmedQuery) : 0,
    key: getSortValue(repo, sortBy),
  }));
  decorated.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (a.key < b.key) return -direction;
    if (a.key > b.key) return direction;
    return a.repo.full_name.localeCompare(b.repo.full_name);
  });
  return decorated.map((item) => item.repo);
}

export interface ApplyFiltersOptions {
  releaseSubscriptions?: Set<number> | number[];
  releaseSourceSettings?: ReleaseSourceSettings;
  activeReleaseSourceIndex?: ActiveReleaseSourceIndex;
  allCategories?: Category[];
  /** When true, skip isEdited filter that needs categories */
  skipEditedFilter?: boolean;
}

/**
 * Compile a single-pass predicate for facet filters without allocating intermediate arrays or sorting.
 */
export function createRepoFilterPredicate(
  searchFilters: Partial<SearchFilters>,
  options: ApplyFiltersOptions = {},
): (repo: Repository) => boolean {
  const rawReleaseSubscriptions = options.releaseSubscriptions;
  const releaseSubscriptions = rawReleaseSubscriptions
    ? rawReleaseSubscriptions instanceof Set
      ? rawReleaseSubscriptions
      : new Set(rawReleaseSubscriptions)
    : new Set<number>();
  const allCategories = options.allCategories ?? [];

  const languages = searchFilters.languages ?? [];
  const languageSet = languages.length > 0 ? new Set(languages) : null;

  const tags = searchFilters.tags ?? [];
  const tagSet = tags.length > 0 ? new Set(tags) : null;

  const platforms = searchFilters.platforms ?? [];
  const platformSet = platforms.length > 0 ? new Set(platforms) : null;

  const licenses = searchFilters.licenses ?? [];
  const licenseSet = licenses.length > 0 ? new Set(licenses) : null;

  const adoptionStatuses = searchFilters.adoptionStatuses ?? [];
  const adoptionStatusSet = adoptionStatuses.length > 0 ? new Set(adoptionStatuses) : null;

  const checkAnalyzed =
    searchFilters.isAnalyzed !== undefined && searchFilters.analysisFailed === undefined;
  const isAnalyzedFlag = searchFilters.isAnalyzed;

  const checkSubscribed = searchFilters.isSubscribed !== undefined;
  const isSubscribedFlag = searchFilters.isSubscribed;
  const releaseSourceIndex =
    checkSubscribed && (options.activeReleaseSourceIndex || options.releaseSourceSettings)
      ? (options.activeReleaseSourceIndex ??
        getCachedActiveReleaseSourceIndex({
          releaseSubscriptions: rawReleaseSubscriptions ?? releaseSubscriptions,
          releaseSourceSettings: options.releaseSourceSettings,
        }))
      : null;

  const checkEdited = searchFilters.isEdited !== undefined && !options.skipEditedFilter;
  const isEditedFlag = searchFilters.isEdited;

  const checkCategoryLocked = searchFilters.isCategoryLocked !== undefined;
  const isCategoryLockedFlag = searchFilters.isCategoryLocked;

  const checkAnalysisFailed =
    searchFilters.analysisFailed !== undefined && searchFilters.isAnalyzed === undefined;
  const analysisFailedFlag = searchFilters.analysisFailed;

  const minStars = searchFilters.minStars;
  const maxStars = searchFilters.maxStars;
  const healthArchived = searchFilters.healthArchived;
  const healthRecentActivity = searchFilters.healthRecentActivity;
  const healthHasLicense = searchFilters.healthHasLicense;

  return (repo: Repository): boolean => {
    if (languageSet && !(repo.language && languageSet.has(repo.language))) {
      return false;
    }

    if (
      tagSet &&
      !(
        (repo.ai_tags?.some((tag) => tagSet.has(tag)) ?? false) ||
        (repo.topics?.some((tag) => tagSet.has(tag)) ?? false) ||
        (repo.custom_tags?.some((tag) => tagSet.has(tag)) ?? false)
      )
    ) {
      return false;
    }

    if (
      platformSet &&
      !(repo.ai_platforms?.some((platform) => platformSet.has(platform)) ?? false)
    ) {
      return false;
    }

    if (licenseSet && !licenseSet.has(normalizeLicense(repo.license))) {
      return false;
    }

    if (adoptionStatusSet && !adoptionStatusSet.has(repo.adoption_status ?? 'inbox')) {
      return false;
    }

    if (checkAnalyzed) {
      const analyzedMatch = isAnalyzedFlag
        ? !!repo.analyzed_at && !repo.analysis_failed
        : !repo.analyzed_at;
      if (!analyzedMatch) return false;
    }

    if (checkSubscribed) {
      const isTracked = releaseSourceIndex
        ? isRepositoryTrackedInIndex(repo, releaseSourceIndex)
        : releaseSubscriptions.has(repo.id);
      if (isSubscribedFlag ? !isTracked : isTracked) return false;
    }

    if (checkEdited) {
      const customized = isRepoCustomized(repo, allCategories);
      if (isEditedFlag ? !customized : customized) return false;
    }

    if (checkCategoryLocked) {
      const isLocked = !!repo.category_locked;
      if (isCategoryLockedFlag ? !isLocked : isLocked) return false;
    }

    if (checkAnalysisFailed) {
      const hasFailed = !!(repo.analyzed_at && repo.analysis_failed);
      if (analysisFailedFlag ? !hasFailed : hasFailed) return false;
    }

    if (minStars !== undefined && repo.stargazers_count < minStars) {
      return false;
    }
    if (maxStars !== undefined && repo.stargazers_count > maxStars) {
      return false;
    }

    // Repository Health 客观事实筛选。三态：undefined = 不筛选，true/false = 要求成立/不成立。
    // 判定逻辑集中在 src/utils/repositoryHealth.ts，避免与 Health 面板的口径分裂。
    if (healthArchived !== undefined && isArchivedRepository(repo) !== healthArchived) {
      return false;
    }
    if (healthRecentActivity !== undefined && hasRecentActivity(repo) !== healthRecentActivity) {
      return false;
    }
    if (healthHasLicense !== undefined && hasDeclaredLicense(repo) !== healthHasLicense) {
      return false;
    }

    return true;
  };
}

/**
 * Apply facet filters and sort. Does NOT auto-clear category-lock UI state
 * (that side effect stays in SearchBar).
 */
export function applyRepoFilters<T extends Repository>(
  repos: T[],
  searchFilters: Partial<SearchFilters>,
  options: ApplyFiltersOptions = {},
): T[] {
  const predicate = createRepoFilterPredicate(searchFilters, options);
  const filtered = repos.filter(predicate);
  const sortBy = searchFilters.sortBy ?? 'stars';
  const sortOrder = searchFilters.sortOrder ?? 'desc';
  return sortRepositories(filtered, sortBy, sortOrder, searchFilters.query);
}

/** Frequency-sorted facet item with repository count. */
export interface FacetBucket {
  value: string;
  count: number;
}

/** Custom event dispatched when an external reset clears search filters and query. */
export const SEARCH_FILTERS_RESET_EVENT = 'gsm:reset-search-filters';

function sortFacetCounts(counts: Map<string, number>): FacetBucket[] {
  return Array.from(counts.entries())
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/**
 * Count repositories per programming language and sort by count descending
 * with alphabetical tie-breaking.
 */
export function buildLanguageFacets(repositories: readonly Repository[]): FacetBucket[] {
  const counts = new Map<string, number>();
  for (const repo of repositories) {
    if (!repo.language) continue;
    counts.set(repo.language, (counts.get(repo.language) ?? 0) + 1);
  }
  return sortFacetCounts(counts);
}

/**
 * Count distinct repositories per tag (across AI tags, GitHub topics, and custom tags)
 * and sort by count descending with alphabetical tie-breaking.
 */
export function buildTagFacets(repositories: readonly Repository[]): FacetBucket[] {
  const counts = new Map<string, number>();
  for (const repo of repositories) {
    const repoTags = new Set<string>();
    for (const tag of repo.ai_tags ?? []) {
      if (tag) repoTags.add(tag);
    }
    for (const tag of repo.topics ?? []) {
      if (tag) repoTags.add(tag);
    }
    for (const tag of repo.custom_tags ?? []) {
      if (tag) repoTags.add(tag);
    }
    for (const tag of repoTags) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return sortFacetCounts(counts);
}

/**
 * Create the complete reset payload for clearing all search filters and query.
 * Shared by SearchBar and RepositoryList so both reset identical state.
 */
export function createResetSearchFilters(): SearchFilters {
  return {
    query: '',
    tags: [],
    languages: [],
    platforms: [],
    licenses: [],
    adoptionStatuses: [],
    sortBy: 'stars',
    sortOrder: 'desc',
    minStars: undefined,
    maxStars: undefined,
    isAnalyzed: undefined,
    isSubscribed: undefined,
    isEdited: undefined,
    isCategoryLocked: undefined,
    analysisFailed: undefined,
    healthArchived: undefined,
    healthRecentActivity: undefined,
    healthHasLicense: undefined,
  };
}

/**
 * Count active non-query filter facets (including health flags).
 * Safe when called with partial filter objects (e.g., minimal test mocks).
 */
export function countActiveFilters(filters?: Partial<SearchFilters> | null): number {
  if (!filters) return 0;
  return (
    (filters.languages?.length ?? 0) +
    (filters.tags?.length ?? 0) +
    (filters.platforms?.length ?? 0) +
    (filters.licenses?.length ?? 0) +
    (filters.adoptionStatuses?.length ?? 0) +
    (filters.minStars !== undefined ? 1 : 0) +
    (filters.maxStars !== undefined ? 1 : 0) +
    (filters.isAnalyzed !== undefined ? 1 : 0) +
    (filters.isSubscribed !== undefined ? 1 : 0) +
    (filters.isEdited !== undefined ? 1 : 0) +
    (filters.isCategoryLocked !== undefined ? 1 : 0) +
    (filters.analysisFailed !== undefined ? 1 : 0) +
    (filters.healthArchived !== undefined ? 1 : 0) +
    (filters.healthRecentActivity !== undefined ? 1 : 0) +
    (filters.healthHasLicense !== undefined ? 1 : 0)
  );
}

/**
 * Check if any filter facet (including health flags) or a non-empty search query is active.
 * Shared between SearchBar and RepositoryList empty-state reset controls.
 */
export function hasActiveQueryOrFilters(filters?: Partial<SearchFilters> | null): boolean {
  if (!filters) return false;
  return Boolean(filters.query?.trim()) || countActiveFilters(filters) > 0;
}

/**
 * Check if any search/filter/sort condition is active (non-default).
 * Used to decide whether to display searchResults or the full repository list.
 */
export function hasActiveSearchFilters(filters: SearchFilters): boolean {
  return (
    hasActiveQueryOrFilters(filters) || filters.sortBy !== 'stars' || filters.sortOrder !== 'desc'
  );
}

/** Full text search + filters + optional category + pagination for MCP/API use. */
export function searchRepositories<T extends Repository>(
  repos: T[],
  input: RepoSearchFilterInput,
  options: ApplyFiltersOptions = {},
): { items: T[]; total: number } {
  let result = repos;

  if (input.query?.trim()) {
    result = performBasicTextSearch(result, input.query);
  }

  if (input.category && input.category !== 'all') {
    const cat = input.category;
    result = result.filter((repo) => {
      const custom = repo.custom_category;
      if (custom) return custom === cat;
      // loose match on custom_category only when no AI category resolution available
      return false;
    });
  }

  result = applyRepoFilters(result, input, options);

  const total = result.length;
  const offset = Math.max(0, input.offset ?? 0);
  const limit = Math.min(100, Math.max(1, input.limit ?? 20));
  const items = result.slice(offset, offset + limit);
  return { items, total };
}

/** Compact projection for agent context economy. */
export function projectRepoForAgent(
  repo: Repository,
  opts: { summaryMaxChars?: number } = {},
): Record<string, unknown> {
  const max = opts.summaryMaxChars ?? 400;
  const summary = repo.ai_summary || repo.custom_description || repo.description || null;
  const truncated =
    typeof summary === 'string' && summary.length > max ? `${summary.slice(0, max)}…` : summary;

  return {
    id: repo.id,
    full_name: repo.full_name,
    name: repo.name,
    html_url: repo.html_url,
    description: repo.description,
    language: repo.language,
    stargazers_count: repo.stargazers_count,
    topics: repo.topics ?? [],
    ai_summary: truncated,
    ai_tags: repo.ai_tags ?? [],
    ai_platforms: repo.ai_platforms ?? [],
    custom_description: repo.custom_description,
    custom_tags: repo.custom_tags,
    custom_category: repo.custom_category,
    analyzed_at: repo.analyzed_at,
    subscribed_to_releases: !!repo.subscribed_to_releases,
    starred_at: repo.starred_at,
    updated_at: repo.updated_at,
    pushed_at: repo.pushed_at,
  };
}
