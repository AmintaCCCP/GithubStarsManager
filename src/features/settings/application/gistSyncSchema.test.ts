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
});
