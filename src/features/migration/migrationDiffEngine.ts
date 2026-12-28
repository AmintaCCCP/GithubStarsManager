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
  const newCategoryNameSet = new Set<string>();

  const matchedWithChanges: MatchedRepoDiff[] = [];
  const matchedUnchanged: MatchedRepoDiff[] = [];
  const newItems: MigrationImportItem[] = [];

  for (const item of items) {
    if (item.category) {
      const normalized = item.category.trim();
      if (normalized && !existingCategoryNames.has(normalized.toLowerCase())) {
        newCategoryNameSet.add(normalized);
      }
    }

    const existing = repoByFullName.get(item.fullName.toLowerCase());
    if (!existing) {
      newItems.push(item);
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
    newCategoryNames: Array.from(newCategoryNameSet),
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
  const diffByRepoId = new Map<number, MatchedRepoDiff>();
  for (const diff of plan.matchedWithChanges) {
    diffByRepoId.set(diff.repoId, diff);
  }

  const updatedRepoSnapshots: Record<number, PreviousRepoSnapshot> = {};
  const affectedFullNames: string[] = [];

  const nextRepositories: Repository[] = existingRepos.map((repo) => {
    const diff = diffByRepoId.get(repo.id);
    if (!diff) return repo;

    const shouldAddTags = options.mergeTags && diff.addedTags.length > 0;
    const shouldSetCategory = options.mergeCategories && Boolean(diff.nextCategory);
    const shouldAppendNote = options.mergeNotes && Boolean(diff.appendedNote);

    if (!shouldAddTags && !shouldSetCategory && !shouldAppendNote) {
      return repo;
    }

    updatedRepoSnapshots[repo.id] = {
      ai_tags: repo.ai_tags ? [...repo.ai_tags] : undefined,
      custom_category: repo.custom_category,
      custom_description: repo.custom_description,
    };
    affectedFullNames.push(repo.full_name.toLowerCase());

    const nextAiTags = shouldAddTags ? [...(repo.ai_tags ?? []), ...diff.addedTags] : repo.ai_tags;
    const nextCustomCategory = shouldSetCategory ? diff.nextCategory : repo.custom_category;
    const existingNote = (repo.custom_description ?? '').trim();
    const nextCustomDescription = shouldAppendNote
      ? existingNote
        ? `${existingNote}\n\n${diff.appendedNote}`
        : diff.appendedNote
      : repo.custom_description;

    return {
      ...repo,
      ai_tags: nextAiTags,
      custom_category: nextCustomCategory,
      custom_description: nextCustomDescription,
    };
  });

  const addedRepoIds: number[] = [];
  if (options.addNewRepositories && plan.newItems.length > 0) {
    const usedIds = new Set(existingRepos.map((r) => r.id));
    for (const item of plan.newItems) {
      const id = stableSyntheticRepoId(item.fullName, usedIds);
      const stub = buildStubRepository(
        {
          ...item,
          tags: options.mergeTags ? item.tags : [],
          category: options.mergeCategories ? item.category : undefined,
          note: options.mergeNotes ? item.note : undefined,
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
  if (options.mergeCategories && plan.newCategoryNames.length > 0) {
    const existingIds = new Set(existingCategories.map((c) => c.id));
    for (const name of plan.newCategoryNames) {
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
