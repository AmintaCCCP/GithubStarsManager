import type { AppState, Release, Repository } from '../types';
import type { McpDataSnapshot, McpSnapshotRelease, McpSnapshotRepository } from './electronProxy';

export type McpSnapshotState = Pick<
  AppState,
  | 'repositories'
  | 'customCategories'
  | 'releases'
  | 'vectorSearchConfig'
  | 'embeddingConfigs'
  | 'activeEmbeddingConfig'
>;

type ReleaseWithOptionalDraft = Release & { draft?: boolean };

function projectRepository(repo: Repository): McpSnapshotRepository {
  return {
    id: repo.id,
    name: repo.name,
    full_name: repo.full_name,
    html_url: repo.html_url,
    description: repo.description,
    language: repo.language,
    stargazers_count: repo.stargazers_count,
    forks_count: repo.forks_count,
    forks: repo.forks,
    ...(repo.open_issues_count !== undefined ? { open_issues_count: repo.open_issues_count } : {}),
    ...(repo.default_branch !== undefined ? { default_branch: repo.default_branch } : {}),
    topics: repo.topics,
    ...(repo.license !== undefined ? { license: repo.license } : {}),
    created_at: repo.created_at,
    updated_at: repo.updated_at,
    pushed_at: repo.pushed_at,
    ...(repo.starred_at !== undefined ? { starred_at: repo.starred_at } : {}),
    ...(repo.archived !== undefined ? { archived: repo.archived } : {}),
    ...(repo.disabled !== undefined ? { disabled: repo.disabled } : {}),
    ...(repo.fork !== undefined ? { fork: repo.fork } : {}),
    ...(repo.is_template !== undefined ? { is_template: repo.is_template } : {}),
    ...(repo.has_fetched_releases !== undefined
      ? { has_fetched_releases: repo.has_fetched_releases }
      : {}),
    ...(repo.ai_summary !== undefined ? { ai_summary: repo.ai_summary } : {}),
    ...(repo.ai_tags !== undefined ? { ai_tags: repo.ai_tags } : {}),
    ...(repo.ai_platforms !== undefined ? { ai_platforms: repo.ai_platforms } : {}),
    ...(repo.analyzed_at !== undefined ? { analyzed_at: repo.analyzed_at } : {}),
    ...(repo.analysis_failed !== undefined ? { analysis_failed: repo.analysis_failed } : {}),
    ...(repo.subscribed_to_releases !== undefined
      ? { subscribed_to_releases: repo.subscribed_to_releases }
      : {}),
    ...(repo.custom_description !== undefined
      ? { custom_description: repo.custom_description }
      : {}),
    ...(repo.custom_tags !== undefined ? { custom_tags: repo.custom_tags } : {}),
    ...(repo.custom_category !== undefined ? { custom_category: repo.custom_category } : {}),
    ...(repo.category_locked !== undefined ? { category_locked: repo.category_locked } : {}),
  };
}

function projectRelease(release: ReleaseWithOptionalDraft): McpSnapshotRelease {
  return {
    id: release.id,
    repo_id: release.repository.id,
    tag_name: release.tag_name,
    name: release.name,
    html_url: release.html_url,
    published_at: release.published_at,
    ...(release.prerelease !== undefined ? { prerelease: release.prerelease } : {}),
    ...(typeof release.draft === 'boolean' ? { draft: release.draft } : {}),
  };
}

export function buildMcpDataSnapshot(state: McpSnapshotState, snapshotAt: string): McpDataSnapshot {
  const vectorSearchConfig = state.vectorSearchConfig;
  const embedding =
    state.embeddingConfigs.find((config) => config.id === vectorSearchConfig.embeddingConfigId) ||
    state.embeddingConfigs.find((config) => config.id === state.activeEmbeddingConfig) ||
    null;

  return {
    repositories: state.repositories.map(projectRepository),
    customCategories: state.customCategories,
    releases: state.releases.map((release) => projectRelease(release as ReleaseWithOptionalDraft)),
    vectorSearchConfig: {
      enabled: !!vectorSearchConfig.enabled,
      workerUrl: vectorSearchConfig.workerUrl || '',
      authToken: vectorSearchConfig.authToken || '',
      searchThreshold: vectorSearchConfig.searchThreshold,
      searchTopK: vectorSearchConfig.searchTopK,
      embedding: embedding
        ? {
            apiType: embedding.apiType,
            baseUrl: embedding.baseUrl || '',
            apiKey: embedding.apiKey || '',
            model: embedding.model || '',
            dimensions: embedding.dimensions,
          }
        : null,
    },
    snapshotAt,
  };
}

/**
 * Computes a deterministic fingerprint of the projected MCP snapshot payload,
 * excluding `snapshotAt`, so non-MCP mutations (e.g. release read-state toggles)
 * produce identical fingerprints and skip redundant IPC pushes.
 */
export function computeMcpSnapshotFingerprint(
  snapshot: Pick<
    McpDataSnapshot,
    'repositories' | 'customCategories' | 'releases' | 'vectorSearchConfig'
  >,
): string {
  const serialized = JSON.stringify({
    repositories: snapshot.repositories,
    customCategories: snapshot.customCategories,
    releases: snapshot.releases,
    vectorSearchConfig: snapshot.vectorSearchConfig,
  });
  let fnv = 0x811c9dc5;
  let djb = 5381;
  for (let i = 0; i < serialized.length; i += 1) {
    const code = serialized.charCodeAt(i);
    fnv ^= code;
    fnv = Math.imul(fnv, 0x01000193) >>> 0;
    djb = (Math.imul(djb, 33) ^ code) >>> 0;
  }
  return `${serialized.length}:${fnv.toString(16)}:${djb.toString(16)}`;
}
