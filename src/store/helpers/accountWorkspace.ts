import type {
  AccountWorkspace,
  AdoptionStatus,
  AiBatchDraftItem,
  Category,
  ForkRepo,
  Gist,
  GistCategoryId,
  GitHubUser,
  Release,
  ReleaseSourceSettings,
  Repository,
  SmartView,
  SyncMode,
} from '../../types';
import { ADOPTION_STATUSES, defaultReleaseSourceSettings } from '../../types';
import {
  DEFAULT_LOCAL_RULE_SETTINGS,
  type LocalAutoRule,
  type LocalRuleSettings,
} from '../../types/localRule';
import { initialSearchFilters } from '../schema';
import { normalizeReleaseSourceSettings } from '../../utils/releaseSources';

export const MAX_PERSISTED_AI_BATCH_DRAFTS = 500;

export const normalizeAiBatchDrafts = (value: unknown): AiBatchDraftItem[] => {
  if (!Array.isArray(value)) return [];
  let changed = value.length > MAX_PERSISTED_AI_BATCH_DRAFTS;
  const bounded = changed ? value.slice(0, MAX_PERSISTED_AI_BATCH_DRAFTS) : value;
  const result: AiBatchDraftItem[] = [];
  for (const item of bounded) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      changed = true;
      continue;
    }
    const record = item as Record<string, unknown>;
    if (typeof record.repoId !== 'number' || typeof record.repoFullName !== 'string') {
      changed = true;
      continue;
    }
    const rawSummary = typeof record.suggestedSummary === 'string' ? record.suggestedSummary : null;
    if (rawSummary && rawSummary.length > 600) {
      changed = true;
      result.push({
        ...(item as AiBatchDraftItem),
        suggestedSummary: rawSummary.slice(0, 600),
      });
    } else {
      result.push(item as AiBatchDraftItem);
    }
  }
  return changed ? result : (value as AiBatchDraftItem[]);
};

export const normalizeLocalAutoRules = (value: unknown): LocalAutoRule[] => {
  if (!Array.isArray(value)) return [];
  let changed = false;
  const result: LocalAutoRule[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      changed = true;
      continue;
    }
    const record = item as Record<string, unknown>;
    if (
      typeof record.id !== 'string' ||
      !record.id.trim() ||
      typeof record.name !== 'string' ||
      !Array.isArray(record.conditions) ||
      !record.actions ||
      typeof record.actions !== 'object'
    ) {
      changed = true;
      continue;
    }
    result.push(item as LocalAutoRule);
  }
  return changed ? result : (value as LocalAutoRule[]);
};

export const normalizeLocalRuleSettings = (value: unknown): LocalRuleSettings => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ...DEFAULT_LOCAL_RULE_SETTINGS };
  }
  const record = value as Record<string, unknown>;
  return {
    autoRunAfterSync: record.autoRunAfterSync === true,
    runBeforeAiAnalysis: record.runBeforeAiAnalysis === true,
  };
};

export type { AccountWorkspace };

export interface AccountWorkspaceRuntime {
  repositories: Repository[];
  lastSync: string | null;
  gists: Gist[];
  starredGists: Gist[];
  gistSearchResults: Gist[];
  selectedGistCategory: GistCategoryId;
  searchResults: Repository[];
  similarView: null;
  analyzingGistIds: Set<string>;
  analyzingRepositoryIds: Set<number>;
  releases: Release[];
  releaseSubscriptions: Set<number>;
  releaseSourceSettings: ReleaseSourceSettings;
  readReleases: Set<number>;
  forks: ForkRepo[];
  readForks: Set<number>;
  customCategories: Category[];
  hiddenDefaultCategoryIds: string[];
  categoryOrder: string[];
  defaultCategoryOverrides: Record<string, Partial<Category>>;
  smartViews: SmartView[];
  localAutoRules: LocalAutoRule[];
  localRuleSettings: LocalRuleSettings;
  aiBatchDrafts: AiBatchDraftItem[];
  categoryListIdMap: Record<string, string>;
  syncMode: SyncMode;
}

export interface AccountWorkspaceSource {
  repositories: Repository[];
  lastSync: string | null;
  gists: Gist[];
  starredGists: Gist[];
  selectedGistCategory: GistCategoryId;
  releases: Release[];
  releaseSubscriptions: Set<number>;
  releaseSourceSettings: ReleaseSourceSettings;
  readReleases: Set<number>;
  forks: ForkRepo[];
  readForks: Set<number>;
  customCategories: Category[];
  hiddenDefaultCategoryIds: string[];
  categoryOrder: string[];
  defaultCategoryOverrides: Record<string, Partial<Category>>;
  smartViews: SmartView[];
  localAutoRules?: LocalAutoRule[];
  localRuleSettings?: LocalRuleSettings;
  aiBatchDrafts?: AiBatchDraftItem[];
  categoryListIdMap: Record<string, string>;
  syncMode: SyncMode;
}

const numberSetToArray = (value: Set<number> | unknown): number[] =>
  value instanceof Set
    ? Array.from(value)
    : Array.isArray(value)
      ? value.filter((item): item is number => typeof item === 'number')
      : [];

export const shouldPreserveExisting = <T>(
  incoming: T[] | undefined,
  existing: T[],
  allowEmpty = false,
): boolean => incoming !== undefined && incoming.length === 0 && existing.length > 0 && !allowEmpty;

export const accountIdKey = (
  user: Pick<GitHubUser, 'id'> | number | null | undefined,
): string | null => {
  const id = typeof user === 'number' ? user : user?.id;
  return typeof id === 'number' && Number.isFinite(id) ? String(id) : null;
};

/**
 * 带引用保留的类型过滤：过滤后长度不变说明所有元素都通过校验且顺序一致
 * （filter 只会按序保留子集），此时直接返回原数组引用。
 * 分片持久化按字段引用判脏——规整化若总是重建数组，每次启动都会把
 * accountWorkspaces 分片误判为已变更而全量重写。
 */
const filterPreservingRef = <T>(value: unknown, predicate: (item: unknown) => item is T): T[] => {
  if (!Array.isArray(value)) return [];
  const filtered = value.filter(predicate);
  return filtered.length === value.length ? (value as T[]) : filtered;
};

const ADOPTION_STATUS_VALUE_SET: ReadonlySet<string> = new Set(ADOPTION_STATUSES);

const isAdoptionStatus = (value: unknown): value is AdoptionStatus =>
  typeof value === 'string' && ADOPTION_STATUS_VALUE_SET.has(value);

const isValidSmartView = (item: unknown): item is SmartView => {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
  const record = item as Record<string, unknown>;
  if (typeof record.id !== 'string' || !record.id.trim()) return false;
  if (typeof record.name !== 'string' || !record.name.trim()) return false;
  if (!record.filters || typeof record.filters !== 'object' || Array.isArray(record.filters)) {
    return false;
  }
  return true;
};

/**
 * Ref-preserving SmartView array normalizer so clean persisted arrays keep
 * their identity across hydration (avoiding spurious shard dirty flags).
 */
export const normalizeSmartViews = (value: unknown): SmartView[] => {
  if (!Array.isArray(value)) return [];
  let changed = false;
  const result: SmartView[] = [];
  for (const item of value) {
    if (!isValidSmartView(item)) {
      changed = true;
      continue;
    }
    const rawFilters = item.filters as unknown as Record<string, unknown>;
    const needsFilterFix =
      typeof rawFilters.query !== 'string' ||
      !Array.isArray(rawFilters.tags) ||
      !Array.isArray(rawFilters.languages) ||
      !Array.isArray(rawFilters.platforms) ||
      (rawFilters.licenses !== undefined && !Array.isArray(rawFilters.licenses)) ||
      (rawFilters.adoptionStatuses !== undefined &&
        (!Array.isArray(rawFilters.adoptionStatuses) ||
          rawFilters.adoptionStatuses.some((status) => !isAdoptionStatus(status)))) ||
      typeof item.icon !== 'string' ||
      typeof item.categoryId !== 'string';
    if (!needsFilterFix) {
      result.push(item);
      continue;
    }
    changed = true;
    result.push({
      ...item,
      icon: typeof item.icon === 'string' && item.icon ? item.icon : 'sparkles',
      categoryId: typeof item.categoryId === 'string' && item.categoryId ? item.categoryId : 'all',
      createdAt: typeof item.createdAt === 'string' ? item.createdAt : '',
      updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : '',
      filters: {
        ...initialSearchFilters,
        ...(rawFilters as Partial<SmartView['filters']>),
        query: typeof rawFilters.query === 'string' ? rawFilters.query : '',
        tags: Array.isArray(rawFilters.tags)
          ? rawFilters.tags.filter((t): t is string => typeof t === 'string')
          : [],
        languages: Array.isArray(rawFilters.languages)
          ? rawFilters.languages.filter((l): l is string => typeof l === 'string')
          : [],
        platforms: Array.isArray(rawFilters.platforms)
          ? rawFilters.platforms.filter((p): p is string => typeof p === 'string')
          : [],
        licenses: Array.isArray(rawFilters.licenses)
          ? rawFilters.licenses.filter((l): l is string => typeof l === 'string')
          : [],
        adoptionStatuses: Array.isArray(rawFilters.adoptionStatuses)
          ? rawFilters.adoptionStatuses.filter(isAdoptionStatus)
          : [],
        sortBy: (rawFilters.sortBy as SmartView['filters']['sortBy']) || 'stars',
        sortOrder: rawFilters.sortOrder === 'asc' ? 'asc' : 'desc',
      },
    });
  }
  return changed ? result : (value as SmartView[]);
};

export const normalizeAccountWorkspaces = (value: unknown): Record<string, AccountWorkspace> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const empty = emptyAccountWorkspace();
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).flatMap(([key, workspace]) => {
      if (!key || !workspace || typeof workspace !== 'object' || Array.isArray(workspace))
        return [];
      const record = workspace as Record<string, unknown>;
      return [
        [
          key,
          {
            ...empty,
            repositories: Array.isArray(record.repositories) ? record.repositories : [],
            lastSync: typeof record.lastSync === 'string' ? record.lastSync : null,
            gists: Array.isArray(record.gists) ? record.gists : [],
            starredGists: Array.isArray(record.starredGists) ? record.starredGists : [],
            selectedGistCategory:
              record.selectedGistCategory === 'starred' || record.selectedGistCategory === 'mine'
                ? record.selectedGistCategory
                : 'all',
            releases: Array.isArray(record.releases) ? record.releases : [],
            releaseSubscriptions: filterPreservingRef(
              record.releaseSubscriptions,
              (item): item is number => typeof item === 'number',
            ),
            releaseSourceSettings: normalizeReleaseSourceSettings(record.releaseSourceSettings),
            readReleases: filterPreservingRef(
              record.readReleases,
              (item): item is number => typeof item === 'number',
            ),
            forks: Array.isArray(record.forks) ? record.forks : [],
            readForks: filterPreservingRef(
              record.readForks,
              (item): item is number => typeof item === 'number',
            ),
            customCategories: Array.isArray(record.customCategories) ? record.customCategories : [],
            hiddenDefaultCategoryIds: filterPreservingRef(
              record.hiddenDefaultCategoryIds,
              (item): item is string => typeof item === 'string',
            ),
            categoryOrder: filterPreservingRef(
              record.categoryOrder,
              (item): item is string => typeof item === 'string',
            ),
            defaultCategoryOverrides:
              record.defaultCategoryOverrides &&
              typeof record.defaultCategoryOverrides === 'object' &&
              !Array.isArray(record.defaultCategoryOverrides)
                ? (record.defaultCategoryOverrides as AccountWorkspace['defaultCategoryOverrides'])
                : {},
            smartViews: normalizeSmartViews(record.smartViews),
            localAutoRules: normalizeLocalAutoRules(record.localAutoRules),
            localRuleSettings: normalizeLocalRuleSettings(record.localRuleSettings),
            aiBatchDrafts: normalizeAiBatchDrafts(record.aiBatchDrafts),
            categoryListIdMap:
              record.categoryListIdMap &&
              typeof record.categoryListIdMap === 'object' &&
              !Array.isArray(record.categoryListIdMap)
                ? Object.fromEntries(
                    Object.entries(record.categoryListIdMap).filter(
                      ([mapKey, mapValue]) =>
                        typeof mapKey === 'string' && typeof mapValue === 'string',
                    ),
                  )
                : {},
            syncMode: record.syncMode === 'stars-and-lists' ? 'stars-and-lists' : 'stars',
          },
        ],
      ];
    }),
  );
};

export const emptyAccountWorkspace = (): AccountWorkspace => ({
  repositories: [],
  lastSync: null,
  gists: [],
  starredGists: [],
  selectedGistCategory: 'all',
  releases: [],
  releaseSubscriptions: [],
  releaseSourceSettings: defaultReleaseSourceSettings,
  readReleases: [],
  forks: [],
  readForks: [],
  customCategories: [],
  hiddenDefaultCategoryIds: [],
  categoryOrder: [],
  defaultCategoryOverrides: {},
  smartViews: [],
  localAutoRules: [],
  localRuleSettings: { ...DEFAULT_LOCAL_RULE_SETTINGS },
  aiBatchDrafts: [],
  categoryListIdMap: {},
  syncMode: 'stars',
});

export const captureAccountWorkspace = (state: AccountWorkspaceSource): AccountWorkspace => ({
  repositories: state.repositories,
  lastSync: state.lastSync,
  gists: state.gists,
  starredGists: state.starredGists,
  selectedGistCategory: state.selectedGistCategory,
  releases: state.releases,
  releaseSubscriptions: numberSetToArray(state.releaseSubscriptions),
  releaseSourceSettings: state.releaseSourceSettings,
  readReleases: numberSetToArray(state.readReleases),
  forks: state.forks,
  readForks: numberSetToArray(state.readForks),
  customCategories: state.customCategories,
  hiddenDefaultCategoryIds: state.hiddenDefaultCategoryIds,
  categoryOrder: state.categoryOrder,
  defaultCategoryOverrides: state.defaultCategoryOverrides,
  smartViews: state.smartViews,
  localAutoRules: state.localAutoRules ?? [],
  localRuleSettings: state.localRuleSettings ?? { ...DEFAULT_LOCAL_RULE_SETTINGS },
  aiBatchDrafts: normalizeAiBatchDrafts(state.aiBatchDrafts ?? []),
  categoryListIdMap: state.categoryListIdMap,
  syncMode: state.syncMode,
});

export const applyAccountWorkspace = (
  workspace: AccountWorkspace | undefined,
): AccountWorkspaceRuntime => {
  const snapshot = workspace ?? emptyAccountWorkspace();
  return {
    repositories: snapshot.repositories,
    lastSync: snapshot.lastSync,
    gists: snapshot.gists,
    starredGists: snapshot.starredGists,
    gistSearchResults: snapshot.gists,
    selectedGistCategory: snapshot.selectedGistCategory,
    searchResults: snapshot.repositories,
    similarView: null,
    analyzingGistIds: new Set<string>(),
    analyzingRepositoryIds: new Set<number>(),
    releases: snapshot.releases,
    releaseSubscriptions: new Set(snapshot.releaseSubscriptions),
    releaseSourceSettings: snapshot.releaseSourceSettings,
    readReleases: new Set(snapshot.readReleases),
    forks: snapshot.forks,
    readForks: new Set(snapshot.readForks),
    customCategories: snapshot.customCategories,
    hiddenDefaultCategoryIds: snapshot.hiddenDefaultCategoryIds,
    categoryOrder: snapshot.categoryOrder,
    defaultCategoryOverrides: snapshot.defaultCategoryOverrides,
    smartViews: snapshot.smartViews,
    localAutoRules: snapshot.localAutoRules ?? [],
    localRuleSettings: snapshot.localRuleSettings ?? { ...DEFAULT_LOCAL_RULE_SETTINGS },
    aiBatchDrafts: snapshot.aiBatchDrafts ?? [],
    categoryListIdMap: snapshot.categoryListIdMap,
    syncMode: snapshot.syncMode,
  };
};

export type WorkspaceDataCandidate = Partial<AccountWorkspaceSource | AccountWorkspace>;

/**
 * Predicate checking whether a workspace (live or parked snapshot) holds any
 * persisted user content or user-defined category configuration.
 * Excludes syncMode alone, adhering to the account-switching contract.
 */
export const workspaceHasData = (workspace: WorkspaceDataCandidate | null | undefined): boolean => {
  if (!workspace) return false;
  return (
    (workspace.repositories?.length ?? 0) > 0 ||
    (workspace.gists?.length ?? 0) > 0 ||
    (workspace.starredGists?.length ?? 0) > 0 ||
    (workspace.releases?.length ?? 0) > 0 ||
    (workspace.forks?.length ?? 0) > 0 ||
    (workspace.customCategories?.length ?? 0) > 0 ||
    (workspace.categoryOrder?.length ?? 0) > 0 ||
    (workspace.hiddenDefaultCategoryIds?.length ?? 0) > 0 ||
    (workspace.smartViews?.length ?? 0) > 0 ||
    Object.keys(workspace.defaultCategoryOverrides ?? {}).length > 0 ||
    Object.keys(workspace.categoryListIdMap ?? {}).length > 0
  );
};

export const switchAccountWorkspace = (
  current: AccountWorkspaceSource & { accountWorkspaces: Record<string, AccountWorkspace> },
  previousAccountId: string | null,
  nextAccountId: string,
): {
  accountWorkspaces: Record<string, AccountWorkspace>;
  workspace: AccountWorkspaceRuntime | null;
} => {
  const accountWorkspaces = { ...current.accountWorkspaces };
  if (previousAccountId && previousAccountId !== nextAccountId) {
    accountWorkspaces[previousAccountId] = captureAccountWorkspace(current);
  }
  if (previousAccountId === nextAccountId) {
    return { accountWorkspaces, workspace: null };
  }
  // Logged-out login: keep live lists if they already hold data (backend
  // restore wrote first). Otherwise restore a parked snapshot for this id.
  if (!previousAccountId && workspaceHasData(current)) {
    return { accountWorkspaces, workspace: null };
  }
  return {
    accountWorkspaces,
    workspace: applyAccountWorkspace(accountWorkspaces[nextAccountId]),
  };
};
