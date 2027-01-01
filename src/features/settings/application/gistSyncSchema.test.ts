import { describe, expect, it } from 'vitest';
import type { AppState, Repository } from '../../../types';
import {
  buildGistSyncBundle,
  buildGistSyncRestorePatch,
  buildManifestReadme,
  computeGistSyncRestoreDiff,
  computeModuleContentHash,
  decodeModuleFiles,
  encodeModuleFiles,
  extractAiAnalysisModulePayload,
  extractAnnotationsModulePayload,
  extractSettingsModulePayload,
  GIST_SYNC_MANIFEST_FILE,
  GIST_SYNC_SCHEMA_VERSION,
  GistSyncCodecError,
  summarizeGistSyncBundle,
  validateManifestPayload,
  validateModulePayload,
} from './gistSyncSchema';

function makeRepo(overrides: Partial<Repository> = {}): Repository {
  return {
    id: 101,
    name: 'awesome-repo',
    full_name: 'octocat/awesome-repo',
    description: 'Native GitHub description that can be re-fetched',
    html_url: 'https://github.com/octocat/awesome-repo',
    stargazers_count: 12345,
    forks_count: 678,
    forks: 678,
    language: 'TypeScript',
    created_at: '2024-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    pushed_at: '2026-01-02T00:00:00Z',
    owner: { login: 'octocat', avatar_url: 'https://avatars.githubusercontent.com/u/1' },
    topics: ['react', 'typescript'],
    license: 'MIT',
    ...overrides,
  };
}

function makeTestState(overrides: Partial<AppState> = {}): AppState {
  const base = {
    repositories: [],
    releases: [],
    customCategories: [],
    hiddenDefaultCategoryIds: [],
    defaultCategoryOverrides: {},
    categoryOrder: [],
    assetFilters: [],
    subscriptionChannels: [],
    searchFilters: {
      query: '',
      language: '',
      category: '',
      sortBy: 'starred',
      sortOrder: 'desc',
    },
    releaseSubscriptions: new Set<number>(),
    releaseSourceSettings: {
      sources: {
        starred: { enabled: true },
        custom: { enabled: true },
        fork: { enabled: false },
      },
      customRepos: [],
      excludedStarredRepoIds: [],
      maxReleasesPerRepo: 5,
    },
    readReleases: new Set<number>(),
    aiConfigs: [],
    activeAIConfig: null,
    aiCacheSettings: {
      enabled: true,
      maxAgeDays: 30,
    },
    webdavConfigs: [],
    activeWebDAVConfig: null,
    proxyConfig: {
      enabled: false,
      type: 'http',
      host: '',
      port: 7890,
      username: '',
      password: '',
    },
    rpcDownloadConfig: {
      enabled: false,
      type: 'aria2',
      url: '',
      secret: '',
    },
    routeMode: 'auto',
    backendApiSecret: null,
    themeMode: 'system',
    themePresetLight: 'default',
    themePresetDark: 'default',
    language: 'en',
    headerMenuConfig: [],
    pluginCustomIcons: {},
    isSidebarCollapsed: false,
    releaseViewMode: 'timeline',
    releaseSelectedFilters: [],
    releaseSearchQuery: '',
    releaseExpandedRepositories: new Set<number>(),
    includeKeysInBackup: false,
    gistSyncConfig: {
      manifestGistId: '',
      ownerLogin: null,
      encryptionEnabled: false,
      requiresInitialPull: false,
      lastSyncAt: null,
      lastPushAt: null,
      lastPullAt: null,
      lastError: null,
      modules: {},
    },
  } as unknown as AppState;

  return {
    ...base,
    ...overrides,
  };
}

describe('gistSyncSchema', () => {
  it('excludes bulky releases, assets, and native GitHub repo metadata from all 3 modules', () => {
    const hugeBody = 'CHANGELOG '.repeat(10_000);
    const state = makeTestState({
      includeKeysInBackup: false,
      repositories: [
        makeRepo({
          id: 1,
          full_name: 'octocat/one',
          custom_category: 'devtools',
          category_locked: true,
          custom_notes: 'My personal note',
          adoption_status: 'in_use',
          ai_summary: 'A great CLI tool',
          ai_tags: ['cli', 'dev'],
          ai_platforms: ['macOS', 'Linux'],
          analyzed_at: '2026-12-01T00:00:00Z',
        }),
        makeRepo({
          id: 2,
          full_name: 'octocat/plain-unannotated',
        }),
      ],
      releases: Array.from({ length: 20 }, (_, i) => ({
        id: i + 1,
        tag_name: `v1.0.${i}`,
        name: `Release ${i}`,
        body: hugeBody,
        published_at: '2026-12-01T00:00:00Z',
        html_url: 'https://github.com/octocat/one/releases/tag/v1',
        assets: [
          {
            id: 900 + i,
            name: 'app-darwin-arm64.dmg',
            size: 120_000_000,
            download_count: 500,
            browser_download_url: 'https://example.com/app.dmg',
            content_type: 'application/octet-stream',
            created_at: '2026-12-01T00:00:00Z',
            updated_at: '2026-12-01T00:00:00Z',
          },
        ],
        repository: { id: 1, full_name: 'octocat/one', name: 'one' },
      })),
      releaseSubscriptions: new Set([1]),
      readReleases: new Set([1, 2]),
      aiConfigs: [
        {
          id: 'ai-1',
          name: 'OpenAI',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: 'sk-secret-key-123',
          model: 'gpt-4o',
          isActive: true,
        },
      ],
      activeAIConfig: 'ai-1',
    });

    const bundle = buildGistSyncBundle(state, '2026-12-29T00:00:00Z');
    const serialized = JSON.stringify(bundle);

    expect(serialized).not.toContain('CHANGELOG');
    expect(serialized).not.toContain('app-darwin-arm64.dmg');
    expect(serialized).not.toContain('Native GitHub description');
    expect(serialized).not.toContain('stargazers_count');
    expect(serialized).not.toContain('sk-secret-key-123');

    // Settings preserves subscription IDs and masks secrets when includeKeysInBackup=false
    expect(bundle.settings.releaseSubscriptions).toEqual([1]);
    expect(bundle.settings.readReleases).toEqual([1, 2]);
    expect(bundle.settings.aiConfigs[0].apiKey).toBe('***');

    // Annotations only includes repos with user annotations
    expect(bundle.annotations.items).toHaveLength(1);
    expect(bundle.annotations.items[0]).toMatchObject({
      id: 1,
      full_name: 'octocat/one',
      custom_category: 'devtools',
      category_locked: true,
      custom_notes: 'My personal note',
      adoption_status: 'in_use',
    });

    // AI analysis only includes analyzed repos
    expect(bundle.aiAnalysis.items).toHaveLength(1);
    expect(bundle.aiAnalysis.items[0]).toMatchObject({
      id: 1,
      full_name: 'octocat/one',
      ai_summary: 'A great CLI tool',
      ai_tags: ['cli', 'dev'],
      ai_platforms: ['macOS', 'Linux'],
    });
  });

  it('produces identical content hashes regardless of exportedAt timestamp', async () => {
    const state = makeTestState({
      customCategories: [{ id: 'c1', name: 'CLI', icon: '🔧', keywords: ['cli'], isCustom: true }],
    });
    const p1 = extractSettingsModulePayload(state, '2026-12-29T00:00:00Z');
    const p2 = extractSettingsModulePayload(state, '2026-12-30T12:34:56Z');
    expect(await computeModuleContentHash(p1)).toBe(await computeModuleContentHash(p2));
    expect(await computeModuleContentHash(p1, { forceFallback: true })).toBe(
      await computeModuleContentHash(p2, { forceFallback: true }),
    );
    expect(await computeModuleContentHash(p1, { forceFallback: true })).toMatch(/^fnv-/);
  });

  it('round-trips gzip compression, AES-GCM encryption, and multi-shard splitting', async () => {
    const repos: Repository[] = Array.from({ length: 40 }, (_, i) =>
      makeRepo({
        id: i + 1,
        full_name: `owner/repo-${i + 1}`,
        ai_summary: `Detailed AI summary number ${i + 1} `.repeat(15),
        ai_tags: ['ai', 'tooling', `tag-${i}`],
        ai_platforms: ['Linux', 'macOS'],
        analyzed_at: '2026-12-29T00:00:00Z',
      }),
    );
    const aiPayload = extractAiAnalysisModulePayload(repos, '2026-12-29T00:00:00Z');

    // 1. Gzip single file
    const gzEncoded = await encodeModuleFiles('aiAnalysis', aiPayload, { compress: true });
    expect(gzEncoded.fileNames).toEqual(['gsm-sync.ai-analysis.gz.b64.json']);
    expect(gzEncoded.compressed).toBe(true);
    expect(gzEncoded.encrypted).toBe(false);
    const gzDecoded = await decodeModuleFiles('aiAnalysis', gzEncoded.files, gzEncoded.fileNames);
    expect(gzDecoded.items).toHaveLength(40);
    expect(gzDecoded.items[0].ai_summary).toBe(aiPayload.items[0].ai_summary);

    // 2. AES-GCM encrypted + sharded (small maxShardBytes to trigger sharding)
    const encSharded = await encodeModuleFiles('aiAnalysis', aiPayload, {
      passphrase: 'my-strong-passphrase',
      compress: false,
      maxShardBytes: 1600,
    });
    expect(encSharded.encrypted).toBe(true);
    expect(encSharded.fileNames.length).toBeGreaterThan(1);
    for (const filename of encSharded.fileNames) {
      expect(filename).toMatch(/^gsm-sync\.ai-analysis\.part-\d{3}\.json$/);
      expect(filename).not.toContain('/');
    }

    // Missing passphrase should fail with passphrase_required
    await expect(
      decodeModuleFiles('aiAnalysis', encSharded.files, encSharded.fileNames),
    ).rejects.toMatchObject({ code: 'passphrase_required' });

    // Wrong passphrase should fail with decryption_failed
    await expect(
      decodeModuleFiles('aiAnalysis', encSharded.files, encSharded.fileNames, {
        passphrase: 'wrong-passphrase',
      }),
    ).rejects.toMatchObject({ code: 'decryption_failed' });

    // Missing shard should fail with missing_shard
    const incompleteFiles = { ...encSharded.files };
    delete incompleteFiles[encSharded.fileNames[0]];
    await expect(
      decodeModuleFiles('aiAnalysis', incompleteFiles, encSharded.fileNames, {
        passphrase: 'my-strong-passphrase',
      }),
    ).rejects.toBeInstanceOf(GistSyncCodecError);

    // Correct passphrase restores full payload
    const encDecoded = await decodeModuleFiles(
      'aiAnalysis',
      encSharded.files,
      encSharded.fileNames,
      {
        passphrase: 'my-strong-passphrase',
      },
    );
    expect(encDecoded.items).toEqual(aiPayload.items);
  });

  it('merges restored annotations and AI analysis while preserving native fields and creating placeholders for unknown repos', () => {
    const existingRepo = makeRepo({
      id: 1,
      full_name: 'octocat/existing',
      stargazers_count: 9999,
      description: 'Keep this native description',
    });
    const currentState = makeTestState({
      repositories: [existingRepo],
      releases: [
        {
          id: 500,
          tag_name: 'v2.0.0',
          name: 'v2.0.0',
          body: 'Keep local releases untouched',
          published_at: '2026-12-01T00:00:00Z',
          html_url: 'https://github.com/octocat/existing/releases/tag/v2.0.0',
          assets: [],
          repository: { id: 1, full_name: 'octocat/existing', name: 'existing' },
        },
      ],
    });

    const sourceState = makeTestState({
      repositories: [
        makeRepo({
          id: 1,
          full_name: 'octocat/existing',
          custom_category: 'ai',
          custom_notes: 'Synced note',
          ai_summary: 'Synced AI summary',
        }),
        makeRepo({
          id: 2,
          full_name: 'octocat/not-synced-yet',
          custom_category: 'devtools',
          custom_notes: 'Placeholder note',
          ai_tags: ['cli'],
        }),
      ],
      customCategories: [
        { id: 'cat-1', name: 'Synced Cat', icon: '⭐', keywords: ['sync'], isCustom: true },
      ],
      releaseSubscriptions: new Set([1, 2]),
    });

    const bundle = buildGistSyncBundle(sourceState, '2026-12-29T00:00:00Z');
    const summary = summarizeGistSyncBundle(bundle);
    expect(summary.annotatedRepoCount).toBe(2);
    expect(summary.aiAnalyzedRepoCount).toBe(2);
    expect(summary.customCategoryCount).toBe(1);
    expect(summary.releaseSubscriptionCount).toBe(2);

    const patch = buildGistSyncRestorePatch(currentState, bundle);
    expect(patch.releases).toBeUndefined(); // Never wipes local releases
    expect(patch.customCategories).toHaveLength(1);
    expect(Array.from(patch.releaseSubscriptions ?? [])).toEqual([1, 2]);

    const restoredExisting = patch.repositories?.find((r) => r.id === 1);
    expect(restoredExisting?.stargazers_count).toBe(9999);
    expect(restoredExisting?.description).toBe('Keep this native description');
    expect(restoredExisting?.custom_category).toBe('ai');
    expect(restoredExisting?.custom_notes).toBe('Synced note');
    expect(restoredExisting?.ai_summary).toBe('Synced AI summary');

    const restoredPlaceholder = patch.repositories?.find((r) => r.id === 2);
    expect(restoredPlaceholder).toBeDefined();
    expect(restoredPlaceholder?.full_name).toBe('octocat/not-synced-yet');
    expect(restoredPlaceholder?.custom_category).toBe('devtools');
    expect(restoredPlaceholder?.custom_notes).toBe('Placeholder note');
    expect(restoredPlaceholder?.ai_tags).toEqual(['cli']);
  });

  it('clears locally stale annotations and AI fields when the remote bundle has no data for that repo', () => {
    const currentState = makeTestState({
      repositories: [
        makeRepo({
          id: 1,
          full_name: 'octocat/stale',
          custom_notes: 'LOCAL STALE NOTE',
          custom_tags: ['stale'],
          ai_summary: 'LOCAL STALE AI',
          ai_tags: ['stale-ai'],
        }),
      ],
    });
    const emptyBundle = buildGistSyncBundle(makeTestState(), '2026-12-29T00:00:00Z');

    const patch = buildGistSyncRestorePatch(currentState, emptyBundle);
    const restored = patch.repositories?.find((repo) => repo.id === 1);

    expect(restored?.custom_notes).toBeUndefined();
    expect(restored?.custom_tags).toBeUndefined();
    expect(restored?.ai_summary).toBeUndefined();
    expect(restored?.ai_tags).toBeUndefined();
  });

  it('rejects malformed nested settings and unsupported language values', () => {
    const raw = extractSettingsModulePayload(makeTestState());
    expect(
      validateModulePayload('settings', {
        ...raw,
        releaseSourceSettings: 'NOT_OBJECT',
      }),
    ).toBeNull();
    expect(
      validateModulePayload('settings', {
        ...raw,
        language: 'not-a-language',
      }),
    ).toBeNull();
  });

  it('validates manifest structure and generates README documentation', () => {
    const manifest = validateManifestPayload({
      schemaVersion: GIST_SYNC_SCHEMA_VERSION,
      app: 'github-stars-manager',
      ownerLogin: 'AmintaCCCP',
      updatedAt: '2026-12-29T00:00:00Z',
      modules: {
        settings: {
          gistId: 'aaaa1111bbbb2222',
          hash: 'h1',
          updatedAt: '2026-12-29T00:00:00Z',
          encoding: 'plain',
          compressed: false,
          encrypted: false,
          files: ['gsm-sync.settings.json'],
          itemCount: 3,
          byteLength: 500,
        },
        annotations: {
          gistId: 'cccc3333dddd4444',
          hash: 'h2',
          updatedAt: '2026-12-29T00:00:00Z',
          encoding: 'plain',
          compressed: false,
          encrypted: false,
          files: ['gsm-sync.annotations.json'],
          itemCount: 2,
          byteLength: 400,
        },
        aiAnalysis: {
          gistId: 'eeee5555ffff6666',
          hash: 'h3',
          updatedAt: '2026-12-29T00:00:00Z',
          encoding: 'gzip',
          compressed: true,
          encrypted: false,
          files: ['gsm-sync.ai-analysis.gz.b64.json'],
          itemCount: 5,
          byteLength: 1200,
        },
      },
    });
    expect(manifest).not.toBeNull();
    expect(GIST_SYNC_MANIFEST_FILE).toBe('gsm-sync.manifest.json');
    const readme = buildManifestReadme(manifest!);
    expect(readme).toContain('GitHub Stars Manager');
    expect(readme).toContain('@AmintaCCCP');
    expect(readme).toContain('Do not edit or delete files manually');

    // Rejects filenames with '/' path separator
    expect(
      validateManifestPayload({
        ...manifest,
        modules: {
          ...manifest!.modules,
          settings: {
            ...manifest!.modules.settings,
            files: ['nested/gsm-sync.settings.json'],
          },
        },
      }),
    ).toBeNull();

    // extractAnnotationsModulePayload returns empty items for repos with no custom fields
    expect(extractAnnotationsModulePayload([makeRepo()]).items).toEqual([]);
  });

  it('computes local vs remote diff and preserves 100% of local-only data in merge restore mode', () => {
    const localState = makeTestState({
      repositories: [
        makeRepo({
          id: 1,
          full_name: 'octocat/shared',
          custom_notes: 'Local note on shared repo',
          custom_tags: ['local-tag'],
          ai_summary: 'Local AI summary',
          analyzed_at: '2026-12-28T00:00:00Z',
        }),
        makeRepo({
          id: 2,
          full_name: 'octocat/local-only',
          custom_category: 'local-cat',
          custom_notes: 'Must never be lost',
          ai_summary: 'Local only AI analysis',
          analyzed_at: '2026-12-29T00:00:00Z',
        }),
      ],
      customCategories: [
        { id: 'cat-local', name: 'Local Cat', icon: '📌', keywords: ['local'], isCustom: true },
      ],
      releaseSubscriptions: new Set([2]),
    });

    const remoteState = makeTestState({
      repositories: [
        makeRepo({
          id: 1,
          full_name: 'octocat/shared',
          custom_category: 'remote-cat',
          custom_tags: ['remote-tag'],
          ai_summary: 'Newer remote AI summary',
          analyzed_at: '2026-12-30T00:00:00Z',
        }),
        makeRepo({
          id: 3,
          full_name: 'octocat/remote-only',
          custom_notes: 'From another machine',
        }),
      ],
      customCategories: [
        { id: 'cat-remote', name: 'Remote Cat', icon: '☁️', keywords: ['remote'], isCustom: true },
      ],
      releaseSubscriptions: new Set([3]),
    });

    const remoteBundle = buildGistSyncBundle(remoteState, '2026-12-30T00:00:00Z');
    const diff = computeGistSyncRestoreDiff(localState, remoteBundle);
    expect(diff).toEqual({
      localCustomCategoryCount: 1,
      remoteCustomCategoryCount: 1,
      localOnlyCustomCategoryCount: 1,
      localReleaseSubscriptionCount: 1,
      remoteReleaseSubscriptionCount: 1,
      localOnlyReleaseSubscriptionCount: 1,
      localAnnotatedRepoCount: 2,
      remoteAnnotatedRepoCount: 2,
      localOnlyAnnotatedRepoCount: 1,
      localAiAnalyzedRepoCount: 2,
      remoteAiAnalyzedRepoCount: 1,
      localOnlyAiAnalyzedRepoCount: 1,
    });

    // Merge mode keeps all local-only records and merges overlapping repo
    const mergedPatch = buildGistSyncRestorePatch(localState, remoteBundle, { mode: 'merge' });
    expect(mergedPatch.customCategories?.map((c) => c.id).sort()).toEqual([
      'cat-local',
      'cat-remote',
    ]);
    expect(Array.from(mergedPatch.releaseSubscriptions ?? []).sort()).toEqual([2, 3]);
    const localOnlyRepo = mergedPatch.repositories?.find((r) => r.id === 2);
    expect(localOnlyRepo?.custom_notes).toBe('Must never be lost');
    expect(localOnlyRepo?.ai_summary).toBe('Local only AI analysis');

    const sharedRepo = mergedPatch.repositories?.find((r) => r.id === 1);
    expect(sharedRepo?.custom_notes).toBe('Local note on shared repo');
    expect(sharedRepo?.custom_category).toBe('remote-cat');
    expect(sharedRepo?.custom_tags).toEqual(expect.arrayContaining(['local-tag', 'remote-tag']));
    expect(sharedRepo?.ai_summary).toBe('Newer remote AI summary');

    // Replace mode overwrites local-only records
    const replacePatch = buildGistSyncRestorePatch(localState, remoteBundle, { mode: 'replace' });
    expect(replacePatch.customCategories?.map((c) => c.id)).toEqual(['cat-remote']);
    const replacedLocalOnly = replacePatch.repositories?.find((r) => r.id === 2);
    expect(replacedLocalOnly?.custom_notes).toBeUndefined();
    expect(replacedLocalOnly?.ai_summary).toBeUndefined();
  });

  it('propagates explicit annotation clears and un-tombstones without overriding newer local active repos', () => {
    const localState = makeTestState({
      repositories: [
        makeRepo({
          id: 1,
          full_name: 'octocat/clear-me',
          custom_category: 'old-category',
          category_locked: true,
          custom_notes: 'Old note',
          custom_tags: ['old-tag'],
          subscribed_to_releases: true,
          star_status: 'local_archived_unstarred',
          tombstoned_at: '2026-12-20T00:00:00Z',
          tombstone_reason: 'manual_unstar',
          last_edited: '2026-12-20T00:00:00Z',
        }),
        makeRepo({
          id: 2,
          full_name: 'octocat/active-local',
          custom_notes: 'Keep local note',
          last_edited: '2026-12-30T00:00:00Z',
          starred_at: '2026-12-29T00:00:00Z',
        }),
      ],
    });
    const remoteState = makeTestState({
      repositories: [
        makeRepo({
          id: 1,
          full_name: 'octocat/clear-me',
          custom_category: '',
          category_locked: false,
          custom_notes: '',
          custom_tags: [],
          subscribed_to_releases: false,
          star_status: 'active',
          last_edited: '2026-12-31T00:00:00Z',
        }),
        makeRepo({
          id: 2,
          full_name: 'octocat/active-local',
          custom_notes: 'Older remote note',
          star_status: 'missing_remote',
          tombstoned_at: '2026-12-10T00:00:00Z',
          tombstone_reason: 'remote_missing',
          last_edited: '2026-12-10T00:00:00Z',
        }),
        makeRepo({
          id: 3,
          full_name: 'octocat/cleared-without-edit-time',
          category_locked: false,
          subscribed_to_releases: false,
          star_status: 'active',
          tombstoned_at: null,
          tombstone_reason: null,
        }),
      ],
    });

    const bundle = buildGistSyncBundle(remoteState, '2026-12-31T01:00:00Z');
    expect(bundle.annotations.items.find((item) => item.id === 1)).toMatchObject({
      custom_category: null,
      category_locked: false,
      custom_notes: null,
      custom_tags: [],
      subscribed_to_releases: false,
      star_status: 'active',
      tombstoned_at: null,
      tombstone_reason: null,
      last_edited: '2026-12-31T00:00:00Z',
    });
    expect(bundle.annotations.items.find((item) => item.id === 3)).toMatchObject({
      category_locked: false,
      subscribed_to_releases: false,
      star_status: 'active',
      tombstoned_at: null,
      tombstone_reason: null,
    });

    const patch = buildGistSyncRestorePatch(localState, bundle, { mode: 'merge' });
    const cleared = patch.repositories?.find((repo) => repo.id === 1);
    expect(cleared?.custom_category).toBeUndefined();
    expect(cleared?.category_locked).toBe(false);
    expect(cleared?.custom_notes).toBeUndefined();
    expect(cleared?.custom_tags).toEqual([]);
    expect(cleared?.subscribed_to_releases).toBe(false);
    expect(cleared?.star_status).toBe('active');
    expect(cleared?.tombstoned_at).toBeUndefined();
    expect(cleared?.tombstone_reason).toBeUndefined();

    const active = patch.repositories?.find((repo) => repo.id === 2);
    expect(active?.star_status).not.toBe('missing_remote');
    expect(active?.tombstoned_at).toBeUndefined();
    expect(active?.custom_notes).toBe('Keep local note');
  });

  it('keeps omitted fields untouched when merging a legacy annotation bundle', () => {
    const localState = makeTestState({
      repositories: [
        makeRepo({
          id: 1,
          full_name: 'octocat/legacy',
          custom_notes: 'Local note',
          custom_tags: ['local-tag'],
          category_locked: true,
          subscribed_to_releases: true,
          last_edited: '2026-12-20T00:00:00Z',
        }),
      ],
    });
    const bundle = buildGistSyncBundle(makeTestState(), '2026-12-31T00:00:00Z');
    bundle.annotations.items.push({
      id: 1,
      full_name: 'octocat/legacy',
      custom_category: 'remote-category',
      last_edited: '2026-12-21T00:00:00Z',
    });

    const patch = buildGistSyncRestorePatch(localState, bundle, { mode: 'merge' });
    const repo = patch.repositories?.find((item) => item.id === 1);
    expect(repo?.custom_category).toBe('remote-category');
    expect(repo?.custom_notes).toBe('Local note');
    expect(repo?.custom_tags).toEqual(['local-tag']);
    expect(repo?.category_locked).toBe(true);
    expect(repo?.subscribed_to_releases).toBe(true);
    expect(repo?.star_status).toBeUndefined();
  });

  it('uses the winning AI analysis tags and platforms and supports explicit empty arrays', () => {
    const localState = makeTestState({
      repositories: [
        makeRepo({
          id: 1,
          full_name: 'octocat/ai-remote-wins',
          ai_summary: 'Old summary',
          ai_tags: ['old-tag', 'shared-tag'],
          ai_platforms: ['linux'],
          analyzed_at: '2026-12-28T00:00:00Z',
        }),
        makeRepo({
          id: 2,
          full_name: 'octocat/ai-local-wins',
          ai_summary: 'Newer local summary',
          ai_tags: ['local-only-tag'],
          ai_platforms: ['macos'],
          analyzed_at: '2026-12-30T00:00:00Z',
        }),
      ],
    });
    const remoteState = makeTestState({
      repositories: [
        makeRepo({
          id: 1,
          full_name: 'octocat/ai-remote-wins',
          ai_summary: 'New remote summary',
          ai_tags: ['new-tag'],
          ai_platforms: [],
          analyzed_at: '2026-12-30T00:00:00Z',
          analysis_failed: false,
        }),
        makeRepo({
          id: 2,
          full_name: 'octocat/ai-local-wins',
          ai_summary: 'Older remote summary',
          ai_tags: ['stale-remote-tag'],
          ai_platforms: ['windows'],
          analyzed_at: '2026-12-20T00:00:00Z',
        }),
      ],
    });

    const bundle = buildGistSyncBundle(remoteState, '2026-12-31T00:00:00Z');
    const patch = buildGistSyncRestorePatch(localState, bundle, { mode: 'merge' });

    const remoteWins = patch.repositories?.find((repo) => repo.id === 1);
    expect(remoteWins?.ai_summary).toBe('New remote summary');
    expect(remoteWins?.ai_tags).toEqual(['new-tag']);
    expect(remoteWins?.ai_platforms).toEqual([]);
    expect(remoteWins?.analysis_failed).toBeUndefined();

    const localWins = patch.repositories?.find((repo) => repo.id === 2);
    expect(localWins?.ai_summary).toBe('Newer local summary');
    expect(localWins?.ai_tags).toEqual(['local-only-tag']);
    expect(localWins?.ai_platforms).toEqual(['macos']);
  });

  it('uses analyzed_at as category and lock recency when last_edited was not bumped', () => {
    const localState = makeTestState({
      repositories: [
        makeRepo({
          id: 1,
          full_name: 'octocat/local-ai-category',
          custom_category: 'Local AI category',
          category_locked: true,
          analyzed_at: '2026-12-30T00:00:00Z',
          last_edited: '2026-12-20T00:00:00Z',
        }),
        makeRepo({
          id: 2,
          full_name: 'octocat/remote-ai-category',
          custom_category: 'Old local category',
          category_locked: false,
          last_edited: '2026-12-20T00:00:00Z',
        }),
      ],
    });
    const remoteState = makeTestState({
      repositories: [
        makeRepo({
          id: 1,
          full_name: 'octocat/local-ai-category',
          custom_category: 'Stale remote category',
          category_locked: false,
          last_edited: '2026-12-25T00:00:00Z',
        }),
        makeRepo({
          id: 2,
          full_name: 'octocat/remote-ai-category',
          custom_category: 'Remote AI category',
          category_locked: true,
          last_edited: '2026-12-20T00:00:00Z',
          analyzed_at: '2026-12-30T00:00:00Z',
        }),
      ],
    });

    const bundle = buildGistSyncBundle(remoteState, '2026-12-31T00:00:00Z');
    const patch = buildGistSyncRestorePatch(localState, bundle, { mode: 'merge' });
    const localWins = patch.repositories?.find((repo) => repo.id === 1);
    expect(localWins?.custom_category).toBe('Local AI category');
    expect(localWins?.category_locked).toBe(true);

    const remoteWins = patch.repositories?.find((repo) => repo.id === 2);
    expect(remoteWins?.custom_category).toBe('Remote AI category');
    expect(remoteWins?.category_locked).toBe(true);
  });

  it('merges local-only settings configuration by id while replace mode resets it', () => {
    const makeCustomReleaseRepo = (id: number, name: string) => ({
      id,
      name,
      full_name: `octocat/${name}`,
      html_url: `https://github.com/octocat/${name}`,
      owner: { login: 'octocat', avatar_url: '' },
    });
    const localState = makeTestState({
      releaseSourceSettings: {
        enabledSourceIds: ['starred-release-subscription', 'custom-release'],
        watchCustomReleaseRepos: [
          makeCustomReleaseRepo(1, 'shared-watch-local'),
          makeCustomReleaseRepo(2, 'local-watch'),
        ],
        customReleaseRepos: [makeCustomReleaseRepo(3, 'local-custom')],
      },
      hiddenDefaultCategoryIds: ['local-hidden'],
      defaultCategoryOverrides: {
        shared: { icon: 'L', name: 'Local Shared' },
        localOnly: { icon: 'L' },
      },
      assetFilters: [
        { id: 'shared-filter', name: 'Local Filter', keywords: ['local'] },
        { id: 'local-filter', name: 'Local Only', keywords: ['local-only'] },
      ],
      subscriptionChannels: [
        {
          id: 'most-stars',
          name: 'Local Stars',
          nameEn: 'Local Stars',
          icon: 'L',
          description: '',
          enabled: false,
        },
        {
          id: 'local-channel',
          name: 'Local Channel',
          nameEn: 'Local Channel',
          icon: 'L',
          description: '',
          enabled: true,
        },
      ],
      pluginCustomIcons: {
        shared: 'local-icon',
        localPlugin: 'local-icon',
      },
    });
    const remoteState = makeTestState({
      releaseSourceSettings: {
        enabledSourceIds: ['watch-custom-release', 'starred-release-subscription'],
        watchCustomReleaseRepos: [
          makeCustomReleaseRepo(1, 'shared-watch-remote'),
          makeCustomReleaseRepo(4, 'remote-watch'),
        ],
        customReleaseRepos: [makeCustomReleaseRepo(5, 'remote-custom')],
      },
      hiddenDefaultCategoryIds: ['remote-hidden'],
      defaultCategoryOverrides: {
        shared: { icon: 'R' },
        remoteOnly: { icon: 'R' },
      },
      assetFilters: [
        { id: 'shared-filter', name: 'Remote Filter', keywords: ['remote'] },
        { id: 'remote-filter', name: 'Remote Only', keywords: ['remote-only'] },
      ],
      subscriptionChannels: [
        {
          id: 'most-stars',
          name: 'Remote Stars',
          nameEn: 'Remote Stars',
          icon: 'R',
          description: '',
          enabled: true,
        },
        {
          id: 'remote-channel',
          name: 'Remote Channel',
          nameEn: 'Remote Channel',
          icon: 'R',
          description: '',
          enabled: true,
        },
      ],
      pluginCustomIcons: {
        shared: 'remote-icon',
        remotePlugin: 'remote-icon',
      },
    });

    const bundle = buildGistSyncBundle(remoteState, '2026-12-31T00:00:00Z');
    const merged = buildGistSyncRestorePatch(localState, bundle, { mode: 'merge' });

    expect(merged.releaseSourceSettings?.enabledSourceIds).toEqual([
      'watch-custom-release',
      'starred-release-subscription',
      'custom-release',
    ]);
    expect(merged.releaseSourceSettings?.watchCustomReleaseRepos.map((repo) => repo.id)).toEqual([
      1, 2, 4,
    ]);
    expect(merged.releaseSourceSettings?.watchCustomReleaseRepos[0].name).toBe(
      'shared-watch-remote',
    );
    expect(merged.releaseSourceSettings?.customReleaseRepos.map((repo) => repo.id)).toEqual([3, 5]);
    expect(merged.hiddenDefaultCategoryIds).toEqual(['remote-hidden', 'local-hidden']);
    expect(merged.defaultCategoryOverrides).toEqual({
      shared: { icon: 'R', name: 'Local Shared' },
      localOnly: { icon: 'L' },
      remoteOnly: { icon: 'R' },
    });
    expect(merged.assetFilters?.map((filter) => filter.id)).toEqual([
      'shared-filter',
      'local-filter',
      'remote-filter',
    ]);
    expect(merged.assetFilters?.[0].name).toBe('Remote Filter');
    expect(merged.subscriptionChannels?.map((channel) => channel.id)).toEqual([
      'most-stars',
      'local-channel',
      'remote-channel',
    ]);
    expect(merged.subscriptionChannels?.[0].name).toBe('Remote Stars');
    expect(merged.pluginCustomIcons).toEqual({
      shared: 'remote-icon',
      localPlugin: 'local-icon',
      remotePlugin: 'remote-icon',
    });

    const replaced = buildGistSyncRestorePatch(localState, bundle, { mode: 'replace' });
    expect(replaced.releaseSourceSettings).toEqual(remoteState.releaseSourceSettings);
    expect(replaced.hiddenDefaultCategoryIds).toEqual(['remote-hidden']);
    expect(replaced.defaultCategoryOverrides).toEqual(remoteState.defaultCategoryOverrides);
    expect(replaced.assetFilters?.map((filter) => filter.id)).toEqual([
      'shared-filter',
      'remote-filter',
    ]);
    expect(replaced.subscriptionChannels?.map((channel) => channel.id)).toEqual([
      'most-stars',
      'remote-channel',
    ]);
    expect(replaced.pluginCustomIcons).toEqual(remoteState.pluginCustomIcons);
  });
});
