import type {
  AiBatchConfidenceLevel,
  AiBatchDraftItem,
  AiBatchUndoSnapshot,
  AiBatchUndoSnapshotEntry,
  Category,
  Repository,
} from '../../../types';
import { getAICategory, getDefaultCategory } from '../../../utils/categoryUtils';
import { applyAnalysisSuccess } from './repositoryPatches';

export type AiBatchReviewFilter =
  'all' | 'category-changed' | 'low-confidence' | 'failed' | 'locked';

export interface AiBatchRawResult {
  repo: Repository;
  success: boolean;
  summary?: string;
  tags?: string[];
  platforms?: string[];
  resolvedCategory?: string;
  errorMessage?: string;
  analyzedAt: string;
}

export interface AiBatchConfidenceAssessment {
  level: AiBatchConfidenceLevel;
  reasonKey?: string;
}

/**
 * Pure heuristic confidence evaluation for a batch AI analysis draft.
 * Avoids any extra LLM calls while surfacing ambiguous or low-signal items for human review.
 */
export function assessAiBatchConfidence(params: {
  repo: Repository;
  summary?: string;
  tags?: string[];
  oldCategory?: string;
  suggestedCategory?: string;
  failed?: boolean;
}): AiBatchConfidenceAssessment {
  const { repo, summary, tags = [], oldCategory, suggestedCategory, failed } = params;

  if (failed) {
    return { level: 'low', reasonKey: 'aiBatchReview.confidence-reason-failed' };
  }

  const trimmedSummary = (summary || '').trim();
  const hasRichSource = Boolean((repo.description || '').trim()) || (repo.topics?.length ?? 0) > 0;

  if (!trimmedSummary || trimmedSummary.length < 12) {
    return { level: 'low', reasonKey: 'aiBatchReview.confidence-reason-short-summary' };
  }

  if (tags.length === 0) {
    return { level: 'low', reasonKey: 'aiBatchReview.confidence-reason-no-tags' };
  }

  if (!suggestedCategory) {
    return { level: 'low', reasonKey: 'aiBatchReview.confidence-reason-no-category' };
  }

  if (!hasRichSource && tags.length <= 2) {
    return { level: 'medium', reasonKey: 'aiBatchReview.confidence-reason-sparse-metadata' };
  }

  if (oldCategory && oldCategory !== suggestedCategory) {
    return { level: 'medium', reasonKey: 'aiBatchReview.confidence-reason-category-changed' };
  }

  return { level: 'high' };
}

export function resolveCurrentRepositoryCategory(
  repo: Repository,
  allCategories: Category[],
): string | undefined {
  if (repo.custom_category !== undefined && repo.custom_category !== '') {
    return repo.custom_category;
  }
  return getAICategory(repo, allCategories) ?? getDefaultCategory(repo, allCategories) ?? undefined;
}

export function buildAiBatchDraftItem(
  raw: AiBatchRawResult,
  allCategories: Category[],
): AiBatchDraftItem {
  const oldCategory = resolveCurrentRepositoryCategory(raw.repo, allCategories);
  const categoryLocked = Boolean(raw.repo.category_locked);
  const suggestedTags = raw.tags ?? [];
  const suggestedPlatforms = raw.platforms ?? [];
  const suggestedCategory = categoryLocked ? oldCategory : raw.resolvedCategory;
  const categoryChanged =
    !raw.success || categoryLocked ? false : (suggestedCategory || '') !== (oldCategory || '');

  const confidence = assessAiBatchConfidence({
    repo: raw.repo,
    summary: raw.summary,
    tags: suggestedTags,
    oldCategory,
    suggestedCategory,
    failed: !raw.success,
  });

  return {
    repoId: raw.repo.id,
    repoFullName: raw.repo.full_name,
    repoName: raw.repo.name,
    oldSummary: raw.repo.ai_summary,
    oldTags: raw.repo.ai_tags ?? [],
    oldPlatforms: raw.repo.ai_platforms ?? [],
    oldCategory,
    categoryLocked,
    suggestedSummary: raw.summary,
    suggestedTags,
    suggestedPlatforms,
    suggestedCategory,
    selectedCategory: suggestedCategory ?? null,
    categoryChanged,
    confidence: confidence.level,
    confidenceReasonKey: confidence.reasonKey,
    selected: raw.success,
    analyzedAt: raw.analyzedAt,
    failed: !raw.success,
    errorMessage: raw.errorMessage,
  };
}

export function filterAiBatchDrafts(
  drafts: readonly AiBatchDraftItem[],
  filter: AiBatchReviewFilter,
): AiBatchDraftItem[] {
  switch (filter) {
    case 'category-changed':
      return drafts.filter((item) => !item.failed && item.categoryChanged);
    case 'low-confidence':
      return drafts.filter((item) => !item.failed && item.confidence === 'low');
    case 'failed':
      return drafts.filter((item) => Boolean(item.failed));
    case 'locked':
      return drafts.filter((item) => item.categoryLocked);
    case 'all':
    default:
      return [...drafts];
  }
}

export function countAiBatchDraftBuckets(drafts: readonly AiBatchDraftItem[]): {
  all: number;
  categoryChanged: number;
  lowConfidence: number;
  failed: number;
  locked: number;
  selected: number;
} {
  let categoryChanged = 0;
  let lowConfidence = 0;
  let failed = 0;
  let locked = 0;
  let selected = 0;

  for (const item of drafts) {
    if (!item.failed && item.categoryChanged) categoryChanged += 1;
    if (!item.failed && item.confidence === 'low') lowConfidence += 1;
    if (item.failed) failed += 1;
    if (item.categoryLocked) locked += 1;
    if (item.selected && !item.failed) selected += 1;
  }

  return {
    all: drafts.length,
    categoryChanged,
    lowConfidence,
    failed,
    locked,
    selected,
  };
}

export interface AiBatchCommitPlan {
  patches: Array<{ id: number; patch: Partial<Repository> }>;
  snapshot: AiBatchUndoSnapshot;
}

/**
 * Builds a single-transaction commit plan + undo snapshot for all selected draft items.
 * Repositories with `category_locked` never have their `custom_category` overwritten.
 */
export function buildAiBatchCommitPlan(
  drafts: readonly AiBatchDraftItem[],
  repositories: readonly Repository[],
  nowIso: string = new Date().toISOString(),
): AiBatchCommitPlan {
  const repoById = new Map(repositories.map((repo) => [repo.id, repo]));
  const patches: Array<{ id: number; patch: Partial<Repository> }> = [];
  const entries: AiBatchUndoSnapshotEntry[] = [];

  for (const draft of drafts) {
    if (!draft.selected || draft.failed) continue;
    const currentRepo = repoById.get(draft.repoId);
    if (!currentRepo) continue;

    entries.push({
      repoId: currentRepo.id,
      before: {
        ai_summary: currentRepo.ai_summary,
        ai_tags: currentRepo.ai_tags ? [...currentRepo.ai_tags] : undefined,
        ai_platforms: currentRepo.ai_platforms ? [...currentRepo.ai_platforms] : undefined,
        custom_category: currentRepo.custom_category,
        category_locked: currentRepo.category_locked,
        analyzed_at: currentRepo.analyzed_at,
        analysis_failed: currentRepo.analysis_failed,
        analysis_error: currentRepo.analysis_error,
      },
    });

    const isLocked = Boolean(currentRepo.category_locked);
    const updated = applyAnalysisSuccess(currentRepo, {
      summary: draft.suggestedSummary,
      tags: draft.suggestedTags,
      platforms: draft.suggestedPlatforms,
      category: isLocked ? undefined : (draft.selectedCategory ?? undefined),
      categoryLocked: isLocked,
      analyzedAt: draft.analyzedAt,
    });

    patches.push({
      id: currentRepo.id,
      patch: {
        ai_summary: updated.ai_summary,
        ai_tags: updated.ai_tags,
        ai_platforms: updated.ai_platforms,
        custom_category: isLocked ? currentRepo.custom_category : updated.custom_category,
        category_locked: currentRepo.category_locked,
        analyzed_at: updated.analyzed_at,
        analysis_failed: updated.analysis_failed,
        analysis_error: updated.analysis_error,
      },
    });
  }

  return {
    patches,
    snapshot: {
      id: `ai-batch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      createdAt: nowIso,
      affectedCount: entries.length,
      entries,
    },
  };
}
