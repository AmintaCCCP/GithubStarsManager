import type { Repository } from '../types';

const LOCAL_REPOSITORY_FIELDS: Array<keyof Repository> = [
  'analysis_error',
  'has_fetched_releases',
  'last_release_fetch_time',
  'ai_summary',
  'ai_tags',
  'ai_platforms',
  'analyzed_at',
  'analysis_failed',
  'analysis_reset_at',
  'subscribed_to_releases',
  'custom_description',
  'custom_tags',
  'custom_category',
  'category_locked',
  'category_edited_at',
  'description_display',
  'tags_display',
  'last_edited',
  'vector_indexed_at',
  // GitHub 原生状态字段：后端不存储，但 Repository Health / 筛选依赖它们。
  // 必须同时出现在 CLIENT_ONLY_REPOSITORY_FIELDS（不参与后端同步指纹），
  // 否则每次拉取都会把它们清空并触发一次多余的「已变化」判定。
  'archived',
  'disabled',
  'fork',
  'is_template',
  'open_issues_count',
  'default_branch',
];

/**
 * Fields the repository endpoint never stores or returns (client-only state).
 * This is the projection both sync fingerprints must agree on: the pull side
 * hashes the backend payload through it, the successful-push side hashes the
 * store through it, so the next pull sees no change (Issue #304 loop-breaker).
 */
export const CLIENT_ONLY_REPOSITORY_FIELDS: ReadonlySet<keyof Repository> = new Set([
  'forks_count',
  'forks',
  'analysis_error',
  'analysis_reset_at',
  'has_fetched_releases',
  'last_release_fetch_time',
  // 见 LOCAL_REPOSITORY_FIELDS 中的同名字段：成对出现，缺一不可。
  'archived',
  'disabled',
  'fork',
  'is_template',
  'open_issues_count',
  'default_branch',
]);

/** Drop client-only fields from a repo list, projecting the shape the backend
 * actually stores/returns. Shared by the pull and push fingerprint paths so
 * the two hashes always use the same field set.
 */
export function stripLocalRepositoryFields(repos: Repository[]): Repository[] {
  return repos.map(repo => {
    const stripped: Repository = { ...repo };
    for (const field of CLIENT_ONLY_REPOSITORY_FIELDS) {
      delete (stripped as Record<keyof Repository, unknown>)[field];
    }
    return stripped;
  });
}

export function mergeRepositoriesPreservingLocalMetadata(
  incomingRepositories: Repository[],
  localRepositories: Repository[]
): Repository[] {
  const localRepositoryMap = new Map(localRepositories.map(repo => [repo.id, repo]));

  return incomingRepositories.map(incomingRepository => {
    const localRepository = localRepositoryMap.get(incomingRepository.id);
    if (!localRepository) {
      return incomingRepository;
    }

    const mergedRepository: Repository = { ...incomingRepository };

    for (const field of LOCAL_REPOSITORY_FIELDS) {
      const localValue = localRepository[field];
      if (localValue !== undefined) {
        (mergedRepository as Record<keyof Repository, unknown>)[field] = localValue;
      }
    }

    // 显示偏好以同步源提供的新值为准，保证其他设备修改的偏好能传播；
    // 同步源未提供（GitHub 拉取 / 旧后端）时保留上面合并的本地值。
    if (incomingRepository.description_display !== undefined) {
      mergedRepository.description_display = incomingRepository.description_display;
    }
    if (incomingRepository.tags_display !== undefined) {
      mergedRepository.tags_display = incomingRepository.tags_display;
    }
    const localCategoryEdit = Date.parse(localRepository.category_edited_at ?? '') || 0;
    const incomingCategoryEdit = Date.parse(incomingRepository.category_edited_at ?? '') || 0;
    const incomingAnalysis = Date.parse(incomingRepository.analyzed_at ?? '') || 0;
    const localAnalysis = Date.parse(localRepository.analyzed_at ?? '') || 0;
    const localAnalysisReset = Date.parse(localRepository.analysis_reset_at ?? '') || 0;
    if (localAnalysisReset && incomingAnalysis > localAnalysisReset) {
      mergedRepository.analysis_reset_at = undefined;
    }

    if (localCategoryEdit || incomingCategoryEdit) {
      let categorySource: Repository;
      if (incomingCategoryEdit > localCategoryEdit) {
        categorySource = incomingRepository;
      } else if (localCategoryEdit > incomingCategoryEdit) {
        categorySource = localRepository;
      } else if (localAnalysis > incomingAnalysis) {
        categorySource = localRepository;
      } else if (incomingAnalysis > localAnalysis) {
        categorySource = localRepository.category_locked ? localRepository : incomingRepository;
      } else {
        categorySource = localRepository.category_locked && !incomingRepository.category_locked
          ? localRepository
          : incomingRepository;
      }
      mergedRepository.custom_category = categorySource.custom_category;
      mergedRepository.category_locked = categorySource.category_locked;
      mergedRepository.category_edited_at = categorySource.category_edited_at;
    } else if (localRepository.category_locked === true || localRepository.custom_category === '') {
      // Both sides lack category_edited_at: preserve local locked categories (#17)
      // and explicit legacy clears (#18) unconditionally.
      mergedRepository.custom_category = localRepository.custom_category;
      mergedRepository.category_locked = localRepository.category_locked;
    } else if (
      incomingRepository.category_edited_at == null
      && incomingAnalysis > localAnalysis
    ) {
      // Both sides lack category_edited_at, local is unlocked and not explicitly cleared:
      // adopt incoming auto-category when incoming analysis is strictly newer (#16).
      mergedRepository.custom_category = incomingRepository.custom_category;
      mergedRepository.category_locked = incomingRepository.category_locked;
      mergedRepository.category_edited_at = incomingRepository.category_edited_at;
    } else if (
      localRepository.custom_category !== undefined
      || localRepository.category_locked !== undefined
      || localAnalysis > incomingAnalysis
    ) {
      // Preserve legacy local category and lock atomically without splitting fields.
      mergedRepository.custom_category = localRepository.custom_category;
      mergedRepository.category_locked = localRepository.category_locked;
    }

    return mergedRepository;
  });
}
