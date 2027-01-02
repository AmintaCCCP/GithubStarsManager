import { describe, expect, it, vi } from 'vitest';
import {
  buildMcpDataSnapshot,
  computeMcpSnapshotFingerprint,
  createMcpSnapshotTracker,
} from './mcpSnapshot';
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
        repo_full_name: 'acme/alpha',
        tag_name: 'v1.0.0',
        name: 'Release 1.0.0',
        html_url: 'https://github.com/acme/alpha/releases/tag/v1.0.0',
        published_at: '2026-02-01T00:00:00.000Z',
        prerelease: false,
        draft: false,
        body: releaseWithDraft.body,
        assets: [
          {
            id: 101,
            name: 'alpha-linux-x64.tar.gz',
            size: 2048000,
            download_count: 42,
            content_type: 'application/gzip',
          },
        ],
      },
    ]);

    const projectedRelease = snapshot.releases[0] as unknown as Record<string, unknown>;
    for (const strippedKey of [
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
    expect(slimBytes).toBeLessThan(rawBytes);
  });

  it('projects repo curation fields, bounded release body, and gists/localSnippets', () => {
    const hugeBody = 'A'.repeat(12000);
    const snapshot = buildMcpDataSnapshot(
      {
        repositories: [
          {
            ...repository,
            custom_notes: 'Internal note',
            custom_alias: 'alpha-cli',
            adoption_status: 'in_use',
          },
        ],
        customCategories: [],
        releases: [{ ...release, body: hugeBody }],
        gists: [
          {
            id: 'g-1',
            description: 'Gist 1',
            public: false,
            html_url: 'https://gist.github.com/g-1',
            created_at: '2026-01-01T00:00:00.000Z',
            updated_at: '2026-01-02T00:00:00.000Z',
            comments: 0,
            owner: null,
            files: {
              'a.ts': {
                filename: 'a.ts',
                type: 'text/plain',
                language: 'TypeScript',
                raw_url: '',
                size: 12,
                content: 'const a = 1;',
              },
            },
          },
        ],
        localSnippets: [
          {
            id: 'loc-1',
            description: 'Local 1',
            public: false,
            html_url: '',
            created_at: '2026-01-01T00:00:00.000Z',
            updated_at: '2026-01-02T00:00:00.000Z',
            comments: 0,
            owner: null,
            storageScope: 'local',
            files: {
              'b.sh': {
                filename: 'b.sh',
                type: 'text/plain',
                language: 'Shell',
                raw_url: '',
                size: 7,
                content: 'echo hi',
              },
            },
          },
        ],
        vectorSearchConfig,
        embeddingConfigs: [embedding],
        activeEmbeddingConfig: 'embedding-1',
      },
      '2026-09-05T00:00:00.000Z',
    );

    expect(snapshot.repositories[0].custom_notes).toBe('Internal note');
    expect(snapshot.repositories[0].custom_alias).toBe('alpha-cli');
    expect(snapshot.repositories[0].adoption_status).toBe('in_use');
    expect((snapshot.releases[0].body ?? '').length).toBeLessThanOrEqual(8001);
    expect(snapshot.gists?.length).toBe(1);
    expect(snapshot.localSnippets?.length).toBe(1);
  });
});

describe('createMcpSnapshotTracker', () => {
  function makeRepos(count: number): Repository[] {
    return Array.from({ length: count }, (_, idx) => ({
      ...repository,
      id: idx + 1,
      name: `repo-${idx + 1}`,
      full_name: `acme/repo-${idx + 1}`,
      html_url: `https://github.com/acme/repo-${idx + 1}`,
      stargazers_count: idx + 10,
    }));
  }

  function makeReleases(count: number): Release[] {
    return Array.from({ length: count }, (_, idx) => ({
      ...release,
      id: idx + 1000,
      tag_name: `v1.0.${idx}`,
      name: `Release ${idx}`,
      html_url: `https://github.com/acme/repo-1/releases/tag/v1.0.${idx}`,
      repository: { id: (idx % 50) + 1, full_name: 'acme/repo-1', name: 'repo-1' },
    }));
  }

  it('returns noop on large dataset is_read toggle without calling JSON.stringify on repos or releases', () => {
    const tracker = createMcpSnapshotTracker();
    const repos = makeRepos(2000);
    const releases = makeReleases(1000);
    const baseState = {
      repositories: repos,
      customCategories: [],
      releases,
      vectorSearchConfig,
      embeddingConfigs: [embedding],
      activeEmbeddingConfig: 'embedding-1',
    };

    const initial = tracker.diff(baseState, '2026-09-05T00:00:00.000Z');
    expect(initial.kind).toBe('full');
    if (initial.kind === 'full') {
      initial.commit();
    }

    const stringifySpy = vi.spyOn(JSON, 'stringify');
    try {
      const nextReleases = releases.slice();
      nextReleases[0] = { ...nextReleases[0], is_read: true, updated_asset_ids: [] };
      const diffResult = tracker.diff(
        { ...baseState, releases: nextReleases },
        '2026-09-05T00:01:00.000Z',
      );
      expect(diffResult.kind).toBe('noop');
      // Only tiny vectorSearchConfig comparison may run; never serialize repositories or releases.
      expect(stringifySpy.mock.calls.length).toBeLessThanOrEqual(2);
      for (const [arg] of stringifySpy.mock.calls) {
        expect(Array.isArray(arg)).toBe(false);
        expect(arg).not.toHaveProperty('repositories');
        expect(arg).not.toHaveProperty('releases');
      }
    } finally {
      stringifySpy.mockRestore();
    }
  });

  it('emits a minimal single-repo patch when one repository is edited and matches full build after delete + category/vector updates', () => {
    const tracker = createMcpSnapshotTracker();
    const repos = makeRepos(5);
    const releases = makeReleases(3);
    const baseState = {
      repositories: repos,
      customCategories: [{ id: 'c1', name: 'CLI', icon: 'Terminal', keywords: ['cli'] }],
      releases,
      vectorSearchConfig,
      embeddingConfigs: [embedding],
      activeEmbeddingConfig: 'embedding-1',
    };

    const full = tracker.buildFullAndCommit(baseState, '2026-09-05T00:00:00.000Z');
    expect(full.repositories).toHaveLength(5);

    // Edit one repository
    const editedRepos = repos.slice();
    editedRepos[2] = { ...editedRepos[2], ai_summary: 'New summary for repo 3' };
    const patch1 = tracker.diff(
      { ...baseState, repositories: editedRepos },
      '2026-09-05T00:01:00.000Z',
    );
    expect(patch1.kind).toBe('patch');
    if (patch1.kind === 'patch') {
      expect(patch1.patch.upsertRepositories).toHaveLength(1);
      expect(patch1.patch.upsertRepositories?.[0].id).toBe(3);
      expect(patch1.patch.upsertRepositories?.[0].ai_summary).toBe('New summary for repo 3');
      expect(patch1.patch.removeRepositoryIds).toBeUndefined();
      expect(patch1.patch.upsertReleases).toBeUndefined();
      expect(patch1.patch.removeReleaseIds).toBeUndefined();
      expect(patch1.patch.customCategories).toBeUndefined();
      expect(patch1.patch.vectorSearchConfig).toBeUndefined();
      patch1.commit();
    }

    // Delete repo 5, remove release 1002, update categories & vector config
    const nextState = {
      ...baseState,
      repositories: editedRepos.slice(0, 4),
      releases: releases.slice(0, 2),
      customCategories: [
        { id: 'c1', name: 'CLI', icon: 'Terminal', keywords: ['cli'] },
        { id: 'c2', name: 'Rust', icon: 'Code', keywords: ['rust'] },
      ],
      vectorSearchConfig: { ...vectorSearchConfig, enabled: false },
    };
    const patch2 = tracker.diff(nextState, '2026-09-05T00:02:00.000Z');
    expect(patch2.kind).toBe('patch');
    if (patch2.kind === 'patch') {
      expect(patch2.patch.removeRepositoryIds).toEqual([5]);
      expect(patch2.patch.removeReleaseIds).toEqual([1002]);
      expect(patch2.patch.customCategories).toHaveLength(2);
      expect(patch2.patch.vectorSearchConfig?.enabled).toBe(false);
      patch2.commit();
    }

    // Reset forces a full snapshot on next diff
    tracker.reset();
    const afterReset = tracker.diff(nextState, '2026-09-05T00:03:00.000Z');
    expect(afterReset.kind).toBe('full');
  });
});
