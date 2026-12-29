import type { Category, Repository } from '../../types';
import type { MigrationImportItem } from '../../plugins/migrationProviders';

export interface MatchedRepoDiff {
  repoId: number;
  fullName: string;
  item: MigrationImportItem;
  addedTags: string[];
  nextCategory?: string;
  appendedNote?: string;
  hasChanges: boolean;
}

export interface MigrationDiffPlan {
  matchedWithChanges: MatchedRepoDiff[];
  matchedUnchanged: MatchedRepoDiff[];
  newItems: MigrationImportItem[];
  newCategoryNames: string[];
}

export interface ApplyMigrationOptions {
  addNewRepositories: boolean;
  mergeTags: boolean;
  mergeCategories: boolean;
  mergeNotes: boolean;
}

export interface EffectiveMatchedRepoUpdate {
  repoId: number;
  fullName: string;
  item: MigrationImportItem;
  addedTags: string[];
  nextCategory?: string;
  appendedNote?: string;
}

export interface EffectiveNewRepoItem {
  item: MigrationImportItem;
  effectiveTags: string[];
  effectiveCategory?: string;
  effectiveNote?: string;
}

export interface EffectiveMigrationPlan {
  effectiveUpdates: EffectiveMatchedRepoUpdate[];
  effectiveNewItems: EffectiveNewRepoItem[];
  newCategoryNames: string[];
  skippedMatchedCount: number;
  skippedNewCount: number;
  hasEffectiveChanges: boolean;
}

export interface PreviousRepoSnapshot {
  ai_tags?: string[];
  custom_category?: string;
  custom_description?: string;
}

export interface AppliedMigrationResult {
  nextRepositories: Repository[];
  nextCategories: Category[];
  addedRepoIds: number[];
  updatedRepoSnapshots: Record<number, PreviousRepoSnapshot>;
  createdCategoryIds: string[];
  affectedFullNames: string[];
}

function stableSyntheticRepoId(fullName: string, usedIds: Set<number>): number {
  let hash = 0;
  const lower = fullName.toLowerCase();
  for (let i = 0; i < lower.length; i += 1) {
    hash = (hash * 31 + lower.charCodeAt(i)) | 0;
  }
  let candidate = -Math.max(1, Math.abs(hash));
  while (usedIds.has(candidate)) {
    candidate -= 1;
  }
  usedIds.add(candidate);
  return candidate;
}

function buildStubRepository(item: MigrationImportItem, id: number): Repository {
  const [ownerLogin, repoName] = item.fullName.split('/');
  const nowIso = new Date().toISOString();
  return {
    id,
    name: repoName || item.fullName,
    full_name: item.fullName,
    owner: {
      login: ownerLogin || 'unknown',
      avatar_url: `https://github.com/${ownerLogin || 'ghost'}.png`,
    },
    description: item.description ?? null,
    html_url: item.url,
    stargazers_count: item.stargazersCount ?? 0,
    forks_count: 0,
    forks: 0,
    language: item.language ?? null,
    created_at: item.starredAt ?? nowIso,
    updated_at: nowIso,
    pushed_at: nowIso,
    topics: item.tags,
    starred_at: item.starredAt ?? nowIso,
    ai_tags: item.tags.length > 0 ? [...item.tags] : undefined,
    custom_category: item.category,
    custom_description: item.note,
  };
}

/**
 * Pure diff planner comparing parsed third-party import items against the current
 * workspace repositories and custom categories. Strictly add-only: never removes
 * existing tags, never overwrites locked or existing categories, and appends notes.
 */
export function buildMigrationDiffPlan(
  existingRepos: readonly Repository[],
  existingCategories: readonly Category[],
  items: readonly MigrationImportItem[],
): MigrationDiffPlan {
  const repoByFullName = new Map<string, Repository>();
  for (const repo of existingRepos) {
    repoByFullName.set(repo.full_name.toLowerCase(), repo);
  }

  const existingCategoryNames = new Set(
    existingCategories.map((cat) => cat.name.trim().toLowerCase()),
  );
  const newCategoryNamesByLower = new Map<string, string>();
  const registerCategoryIfNew = (category: string | undefined) => {
    const normalized = category?.trim();
    if (!normalized) return;
    const lower = normalized.toLowerCase();
    if (!existingCategoryNames.has(lower) && !newCategoryNamesByLower.has(lower)) {
      newCategoryNamesByLower.set(lower, normalized);
    }
  };

  const matchedWithChanges: MatchedRepoDiff[] = [];
  const matchedUnchanged: MatchedRepoDiff[] = [];
  const newItems: MigrationImportItem[] = [];

  for (const item of items) {
    const existing = repoByFullName.get(item.fullName.toLowerCase());
    if (!existing) {
      newItems.push(item);
      registerCategoryIfNew(item.category);
      continue;
    }

    const existingTagsLower = new Set((existing.ai_tags ?? []).map((t) => t.trim().toLowerCase()));
    const addedTags = item.tags.filter(
      (tag) => tag.trim() && !existingTagsLower.has(tag.trim().toLowerCase()),
    );

    const canAssignCategory =
      Boolean(item.category?.trim()) &&
      !existing.category_locked &&
      !(existing.custom_category && existing.custom_category.trim());
    const nextCategory = canAssignCategory ? item.category?.trim() : undefined;
    if (nextCategory) {
      registerCategoryIfNew(nextCategory);
    }

    const existingNote = (existing.custom_description ?? '').trim();
    const incomingNote = (item.note ?? '').trim();
    const appendedNote =
      incomingNote && !existingNote.includes(incomingNote) ? incomingNote : undefined;

    const diff: MatchedRepoDiff = {
      repoId: existing.id,
      fullName: existing.full_name,
      item,
      addedTags,
      nextCategory,
      appendedNote,
      hasChanges: addedTags.length > 0 || Boolean(nextCategory) || Boolean(appendedNote),
    };

    if (diff.hasChanges) {
      matchedWithChanges.push(diff);
    } else {
      matchedUnchanged.push(diff);
    }
  }

  return {
    matchedWithChanges,
    matchedUnchanged,
    newItems,
    newCategoryNames: Array.from(newCategoryNamesByLower.values()),
  };
}

/**
 * Projects a raw MigrationDiffPlan through the user's currently selected merge options
 * so both the wizard preview and applyMigrationPlan share a single source of truth.
 * Guarantees that `newCategoryNames` only contains categories actually referenced by
 * at least one effective repository update or addition.
 */
export function resolveEffectiveMigrationPlan(
  plan: MigrationDiffPlan,
  options: ApplyMigrationOptions,
  existingCategories: readonly Category[],
): EffectiveMigrationPlan {
  const existingCategoryNamesLower = new Set(
    existingCategories.map((cat) => cat.name.trim().toLowerCase()),
  );
  const effectiveCategoryNamesByLower = new Map<string, string>();
  const recordEffectiveCategory = (category: string | undefined) => {
    if (!options.mergeCategories) return;
    const normalized = category?.trim();
    if (!normalized) return;
    const lower = normalized.toLowerCase();
    if (!existingCategoryNamesLower.has(lower) && !effectiveCategoryNamesByLower.has(lower)) {
      effectiveCategoryNamesByLower.set(lower, normalized);
    }
  };

  const effectiveUpdates: EffectiveMatchedRepoUpdate[] = [];
  let skippedMatchedByOptions = 0;

  for (const diff of plan.matchedWithChanges) {
    const addedTags = options.mergeTags ? diff.addedTags : [];
    const nextCategory = options.mergeCategories ? diff.nextCategory : undefined;
    const appendedNote = options.mergeNotes ? diff.appendedNote : undefined;

    if (addedTags.length === 0 && !nextCategory && !appendedNote) {
      skippedMatchedByOptions += 1;
      continue;
    }

    if (nextCategory) {
      recordEffectiveCategory(nextCategory);
    }

    effectiveUpdates.push({
      repoId: diff.repoId,
      fullName: diff.fullName,
      item: diff.item,
      addedTags,
      nextCategory,
      appendedNote,
    });
  }

  const effectiveNewItems: EffectiveNewRepoItem[] = [];
  let skippedNewCount = 0;

  if (options.addNewRepositories) {
    for (const item of plan.newItems) {
      const effectiveTags = options.mergeTags ? item.tags.filter((tag) => tag.trim()) : [];
      const effectiveCategory =
        options.mergeCategories && item.category?.trim() ? item.category.trim() : undefined;
      const effectiveNote = options.mergeNotes && item.note?.trim() ? item.note.trim() : undefined;

      if (effectiveCategory) {
        recordEffectiveCategory(effectiveCategory);
      }

      effectiveNewItems.push({
        item,
        effectiveTags,
        effectiveCategory,
        effectiveNote,
      });
    }
  } else {
    skippedNewCount = plan.newItems.length;
  }

  const newCategoryNames = Array.from(effectiveCategoryNamesByLower.values());
  const skippedMatchedCount = plan.matchedUnchanged.length + skippedMatchedByOptions;
  const hasEffectiveChanges = effectiveUpdates.length > 0 || effectiveNewItems.length > 0;

  return {
    effectiveUpdates,
    effectiveNewItems,
    newCategoryNames,
    skippedMatchedCount,
    skippedNewCount,
    hasEffectiveChanges,
  };
}

/**
 * Applies a migration diff plan losslessly and produces undo metadata so the
 * entire batch can be rolled back in one click.
 */
export function applyMigrationPlan(
  existingRepos: readonly Repository[],
  existingCategories: readonly Category[],
  plan: MigrationDiffPlan,
  options: ApplyMigrationOptions,
): AppliedMigrationResult {
  const effectivePlan = resolveEffectiveMigrationPlan(plan, options, existingCategories);

  const updateByRepoId = new Map<number, EffectiveMatchedRepoUpdate>();
  for (const update of effectivePlan.effectiveUpdates) {
    updateByRepoId.set(update.repoId, update);
  }

  const updatedRepoSnapshots: Record<number, PreviousRepoSnapshot> = {};
  const affectedFullNames: string[] = [];

  const nextRepositories: Repository[] = existingRepos.map((repo) => {
    const update = updateByRepoId.get(repo.id);
    if (!update) return repo;

    updatedRepoSnapshots[repo.id] = {
      ai_tags: repo.ai_tags ? [...repo.ai_tags] : undefined,
      custom_category: repo.custom_category,
      custom_description: repo.custom_description,
    };
    affectedFullNames.push(repo.full_name.toLowerCase());

    const nextAiTags =
      update.addedTags.length > 0 ? [...(repo.ai_tags ?? []), ...update.addedTags] : repo.ai_tags;
    const nextCustomCategory = update.nextCategory ?? repo.custom_category;
    const existingNote = (repo.custom_description ?? '').trim();
    const nextCustomDescription = update.appendedNote
      ? existingNote
        ? `${existingNote}\n\n${update.appendedNote}`
        : update.appendedNote
      : repo.custom_description;

    return {
      ...repo,
      ai_tags: nextAiTags,
      custom_category: nextCustomCategory,
      custom_description: nextCustomDescription,
    };
  });

  const addedRepoIds: number[] = [];
  if (effectivePlan.effectiveNewItems.length > 0) {
    const usedIds = new Set(existingRepos.map((r) => r.id));
    for (const entry of effectivePlan.effectiveNewItems) {
      const id = stableSyntheticRepoId(entry.item.fullName, usedIds);
      const stub = buildStubRepository(
        {
          ...entry.item,
          tags: entry.effectiveTags,
          category: entry.effectiveCategory,
          note: entry.effectiveNote,
        },
        id,
      );
      nextRepositories.push(stub);
      addedRepoIds.push(id);
      affectedFullNames.push(stub.full_name.toLowerCase());
    }
  }

  const nextCategories = [...existingCategories];
  const createdCategoryIds: string[] = [];
  if (effectivePlan.newCategoryNames.length > 0) {
    const existingIds = new Set(existingCategories.map((c) => c.id));
    for (const name of effectivePlan.newCategoryNames) {
      const slug = name
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
        .replace(/^-|-$/g, '');
      let id = `imported-${slug || 'category'}`;
      let suffix = 1;
      while (existingIds.has(id)) {
        id = `imported-${slug || 'category'}-${suffix}`;
        suffix += 1;
      }
      existingIds.add(id);
      createdCategoryIds.push(id);
      nextCategories.push({
        id,
        name,
        icon: 'Folder',
        keywords: [],
        isCustom: true,
      });
    }
  }

  return {
    nextRepositories,
    nextCategories,
    addedRepoIds,
    updatedRepoSnapshots,
    createdCategoryIds,
    affectedFullNames,
  };
}
