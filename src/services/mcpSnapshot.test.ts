import { describe, expect, it } from 'vitest';
import { buildMcpDataSnapshot, computeMcpSnapshotFingerprint } from './mcpSnapshot';
import type { EmbeddingConfig, Repository, Release, VectorSearchConfig } from '../types';

const repository = {
  id: 1,
  name: 'alpha',
  full_name: 'acme/alpha',
  description: 'Fast Rust toolkit',
  html_url: 'https://github.com/acme/alpha',
  stargazers_count: 120,
  forks_count: 14,
  forks: 14,
  open_issues_count: 5,
  default_branch: 'main',
  language: 'Rust',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  pushed_at: '2026-01-03T00:00:00.000Z',
  starred_at: '2026-01-04T00:00:00.000Z',
  owner: { login: 'acme', avatar_url: 'https://avatars.githubusercontent.com/u/1' },
  topics: ['rust', 'cli'],
  license: 'MIT',
  archived: false,
  disabled: false,
  fork: false,
  is_template: false,
  has_fetched_releases: true,
  ai_summary: 'Summary text',
  ai_tags: ['cli'],
  ai_platforms: ['linux'],
  analyzed_at: '2026-01-05T00:00:00.000Z',
  analysis_failed: false,
  analysis_error: 'transient error that MCP never reads',
  subscribed_to_releases: true,
  custom_description: 'Custom desc',
  custom_tags: ['favorite'],
  custom_category: 'tools',
  category_locked: true,
  description_display: 'ai',
  tags_display: 'ai',
  last_edited: '2026-01-06T00:00:00.000Z',
  vector_indexed_at: '2026-01-07T00:00:00.000Z',
  vector_indexed_license: 'MIT',
  last_release_fetch_time: '2026-01-08T00:00:00.000Z',
} satisfies Repository;

const release = {
  id: 10,
  tag_name: 'v1.0.0',
  name: 'Release 1.0.0',
  body: '## Changelog\n' + 'Detailed release notes line.\n'.repeat(150),
  published_at: '2026-02-01T00:00:00.000Z',
  html_url: 'https://github.com/acme/alpha/releases/tag/v1.0.0',
  prerelease: false,
  zipball_url: 'https://api.github.com/repos/acme/alpha/zipball/v1.0.0',
  tarball_url: 'https://api.github.com/repos/acme/alpha/tarball/v1.0.0',
  updated_asset_ids: [101],
  is_read: false,
  assets: [
    {
      id: 101,
      name: 'alpha-linux-x64.tar.gz',
      size: 2048000,
      download_count: 42,
      browser_download_url:
        'https://github.com/acme/alpha/releases/download/v1.0.0/alpha-linux-x64.tar.gz',
      content_type: 'application/gzip',
      created_at: '2026-02-01T00:00:00.000Z',
      updated_at: '2026-02-01T00:00:00.000Z',
    },
  ],
  repository: { id: 1, full_name: 'acme/alpha', name: 'alpha' },
} satisfies Release;

const vectorSearchConfig = {
  enabled: true,
  workerUrl: 'https://worker.example',
  authToken: 'runtime-token',
  embeddingConfigId: 'embedding-1',
  indexMode: 'description',
  readmeMaxChars: 6000,
} satisfies VectorSearchConfig;

const embedding = {
  id: 'embedding-1',
  name: 'local',
  apiType: 'ollama',
  baseUrl: 'http://127.0.0.1:11434',
  apiKey: '',
  model: 'bge-m3',
  dimensions: 1024,
  isActive: true,
} satisfies EmbeddingConfig;

describe('buildMcpDataSnapshot', () => {
  it('projects only MCP-consumed repository and release fields while keeping runtime config', () => {
    const releaseWithDraft = { ...release, draft: false };
    const snapshot = buildMcpDataSnapshot(
      {
        repositories: [repository],
        customCategories: [],
        releases: [releaseWithDraft],
        vectorSearchConfig,
        embeddingConfigs: [embedding],
        activeEmbeddingConfig: 'embedding-1',
      },
      '2026-09-05T00:00:00.000Z',
    );

    expect(snapshot.repositories).toEqual([
      {
        id: 1,
        name: 'alpha',
        full_name: 'acme/alpha',
        html_url: 'https://github.com/acme/alpha',
        description: 'Fast Rust toolkit',
        language: 'Rust',
        stargazers_count: 120,
        forks_count: 14,
        forks: 14,
        open_issues_count: 5,
        default_branch: 'main',
        topics: ['rust', 'cli'],
        license: 'MIT',
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-02T00:00:00.000Z',
        pushed_at: '2026-01-03T00:00:00.000Z',
        starred_at: '2026-01-04T00:00:00.000Z',
        archived: false,
        disabled: false,
        fork: false,
        is_template: false,
        has_fetched_releases: true,
        ai_summary: 'Summary text',
        ai_tags: ['cli'],
        ai_platforms: ['linux'],
        analyzed_at: '2026-01-05T00:00:00.000Z',
        analysis_failed: false,
        subscribed_to_releases: true,
        custom_description: 'Custom desc',
        custom_tags: ['favorite'],
        custom_category: 'tools',
        category_locked: true,
      },
    ]);

    const projectedRepo = snapshot.repositories[0] as unknown as Record<string, unknown>;
    for (const strippedKey of [
      'owner',
      'analysis_error',
      'description_display',
      'tags_display',
      'last_edited',
      'vector_indexed_at',
      'vector_indexed_license',
      'last_release_fetch_time',
    ]) {
      expect(strippedKey in projectedRepo).toBe(false);
    }

    expect(snapshot.releases).toEqual([
      {
        id: 10,
        repo_id: 1,
        tag_name: 'v1.0.0',
        name: 'Release 1.0.0',
        html_url: 'https://github.com/acme/alpha/releases/tag/v1.0.0',
        published_at: '2026-02-01T00:00:00.000Z',
        prerelease: false,
        draft: false,
      },
    ]);

    const projectedRelease = snapshot.releases[0] as unknown as Record<string, unknown>;
    for (const strippedKey of [
      'body',
      'assets',
      'zipball_url',
      'tarball_url',
      'updated_asset_ids',
      'is_read',
      'repository',
    ]) {
      expect(strippedKey in projectedRelease).toBe(false);
    }

    expect(snapshot.snapshotAt).toBe('2026-09-05T00:00:00.000Z');
    expect(snapshot.vectorSearchConfig.embedding?.model).toBe('bge-m3');
    expect(snapshot.vectorSearchConfig.authToken).toBe('runtime-token');
  });

  it('preserves tri-state undefined for missing archived/disabled/fork/is_template flags', () => {
    const minimalRepo: Repository = {
      id: 2,
      name: 'beta',
      full_name: 'acme/beta',
      description: null,
      html_url: 'https://github.com/acme/beta',
      stargazers_count: 5,
      forks_count: 0,
      forks: 0,
      language: null,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      pushed_at: '2026-01-01T00:00:00.000Z',
      owner: { login: 'acme', avatar_url: '' },
      topics: [],
    };

    const snapshot = buildMcpDataSnapshot(
      {
        repositories: [minimalRepo],
        customCategories: [],
        releases: [],
        vectorSearchConfig,
        embeddingConfigs: [embedding],
        activeEmbeddingConfig: 'embedding-1',
      },
      '2026-09-05T00:00:00.000Z',
    );

    const projected = snapshot.repositories[0];
    expect(projected.archived).toBeUndefined();
    expect(projected.disabled).toBeUndefined();
    expect(projected.fork).toBeUndefined();
    expect(projected.is_template).toBeUndefined();
  });

  it('produces identical fingerprints across snapshotAt and read-state toggles, and shrinks payload size', () => {
    const baseState = {
      repositories: [repository],
      customCategories: [],
      releases: [release],
      vectorSearchConfig,
      embeddingConfigs: [embedding],
      activeEmbeddingConfig: 'embedding-1',
    };

    const first = buildMcpDataSnapshot(baseState, '2026-09-05T00:00:00.000Z');
    const afterReadToggle = buildMcpDataSnapshot(
      {
        ...baseState,
        repositories: [{ ...repository, last_edited: '2026-09-06T00:00:00.000Z' }],
        releases: [{ ...release, is_read: true, updated_asset_ids: [] }],
      },
      '2026-09-05T00:05:00.000Z',
    );
    const afterRealChange = buildMcpDataSnapshot(
      {
        ...baseState,
        repositories: [{ ...repository, stargazers_count: 121 }],
      },
      '2026-09-05T00:05:00.000Z',
    );

    expect(computeMcpSnapshotFingerprint(first)).toBe(
      computeMcpSnapshotFingerprint(afterReadToggle),
    );
    expect(computeMcpSnapshotFingerprint(first)).not.toBe(
      computeMcpSnapshotFingerprint(afterRealChange),
    );

    const rawBytes = JSON.stringify({
      repositories: baseState.repositories,
      customCategories: baseState.customCategories,
      releases: baseState.releases,
      vectorSearchConfig: first.vectorSearchConfig,
      snapshotAt: first.snapshotAt,
    }).length;
    const slimBytes = JSON.stringify(first).length;
    expect(slimBytes).toBeLessThan(rawBytes * 0.4);
  });
});
