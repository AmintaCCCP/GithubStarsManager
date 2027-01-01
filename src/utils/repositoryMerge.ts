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
  'subscribed_to_releases',
  'custom_description',
  'custom_alias',
  'custom_notes',
  'custom_tags',
  'custom_category',
  'category_locked',
  'description_display',
  'tags_display',
  'last_edited',
  'vector_indexed_at',
  'vector_indexed_identity',
  'vector_index_states',
  // GitHub 原生状态字段：后端不存储，但 Repository Health / 筛选依赖它们。
  // 必须同时出现在 CLIENT_ONLY_REPOSITORY_FIELDS（不参与后端同步指纹），
  // 否则每次拉取都会把它们清空并触发一次多余的「已变化」判定。
  'archived',
  'disabled',
  'fork',
  'is_template',
  'open_issues_count',
  'default_branch',
  'star_status',
  'tombstoned_at',
  'tombstone_reason',
  'adoption_status',
  'adoption_updated_at',
  'starred_version',
  'adoption_note_version',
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
  'has_fetched_releases',
  'last_release_fetch_time',
  // 见 LOCAL_REPOSITORY_FIELDS 中的同名字段：成对出现，缺一不可。
  'archived',
  'disabled',
  'fork',
  'is_template',
  'open_issues_count',
  'default_branch',
  'star_status',
  'tombstoned_at',
  'tombstone_reason',
  'vector_indexed_identity',
  'vector_index_states',
]);

export function mergeRepositoriesPreservingLocalMetadata(
  incomingRepositories: Repository[],
  localRepositories: Repository[],
): Repository[] {
  const localRepositoryMap = new Map(localRepositories.map((repo) => [repo.id, repo]));

  return incomingRepositories.map((incomingRepository) => {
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
    if (incomingRepository.subscribed_to_releases !== undefined) {
      mergedRepository.subscribed_to_releases = incomingRepository.subscribed_to_releases;
    }
    if (incomingRepository.adoption_status !== undefined) {
      mergedRepository.adoption_status = incomingRepository.adoption_status;
    }
    if (incomingRepository.adoption_updated_at !== undefined) {
      mergedRepository.adoption_updated_at = incomingRepository.adoption_updated_at;
    }
    if (incomingRepository.starred_version !== undefined) {
      mergedRepository.starred_version = incomingRepository.starred_version;
    }
    if (incomingRepository.adoption_note_version !== undefined) {
      mergedRepository.adoption_note_version = incomingRepository.adoption_note_version;
    }

    return mergedRepository;
  });
}
