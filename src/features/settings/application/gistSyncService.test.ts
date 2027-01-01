import { describe, expect, it, vi } from 'vitest';
import type { AppState, Gist, Repository } from '../../../types';
import {
  GIST_SYNC_MANIFEST_DESCRIPTION,
  GIST_SYNC_MANIFEST_FILE,
  GIST_SYNC_MANIFEST_README_FILE,
  GIST_SYNC_MODULE_DESCRIPTIONS,
} from './gistSyncSchema';
import {
  bindExistingManifestGist,
  bootstrapGistSync,
  classifyGistApiError,
  inspectRemoteGistSync,
  normalizeGistIdInput,
  pushGistSync,
  type GistSyncApiClient,
} from './gistSyncService';

function createInMemoryGistClient(ownerLogin = 'AmintaCCCP') {
  const store = new Map<string, Gist>();
  let seq = 1;
  let tick = 1;

  const nextTimestamp = () => `2026-12-29T10:00:${String(tick++).padStart(2, '0')}Z`;

  const client: GistSyncApiClient = {
    createGist: vi.fn(async (input) => {
      const id = `aabbccdd0000${String(seq++).padStart(4, '0')}`;
      const ts = nextTimestamp();
      const files: Gist['files'] = {};
      for (const f of input.files) {
        files[f.filename] = {
          filename: f.filename,
          type: 'application/json',
          language: 'JSON',
          size: f.content.length,
          truncated: false,
          content: f.content,
          raw_url: `https://gist.githubusercontent.com/${ownerLogin}/${id}/raw/${f.filename}`,
        };
      }
      const gist: Gist = {
        id,
        description: input.description,
        public: input.public,
        html_url: `https://gist.github.com/${ownerLogin}/${id}`,
        created_at: ts,
        updated_at: ts,
        comments: 0,
        owner: { login: ownerLogin, avatar_url: '' },
        files,
      };
      store.set(id, gist);
      return structuredClone(gist);
    }),
    getGist: vi.fn(async (gistId) => {
      const found = store.get(gistId);
      if (!found) {
        throw new Error('GitHub API error: 404 Not Found');
      }
      return structuredClone(found);
    }),
    getGistFileRaw: vi.fn(async (rawUrl) => {
      for (const gist of store.values()) {
        for (const file of Object.values(gist.files)) {
          if (file.raw_url === rawUrl) {
            return file.content ?? '';
          }
        }
      }
      throw new Error('GitHub API error: 404 Not Found');
    }),
    updateGist: vi.fn(async (gistId, input) => {
      const found = store.get(gistId);
      if (!found) {
        throw new Error('GitHub API error: 404 Not Found');
      }
      const nextFiles = { ...found.files };
      for (const op of input.files ?? []) {
        const key = op.previousFilename || op.filename;
        if (op.deleted) {
          delete nextFiles[key];
        } else {
          nextFiles[op.filename] = {
            filename: op.filename,
            type: 'application/json',
            language: 'JSON',
            size: op.content.length,
            truncated: false,
            content: op.content,
            raw_url: `https://gist.githubusercontent.com/${ownerLogin}/${gistId}/raw/${op.filename}`,
          };
        }
      }
      const updated: Gist = {
        ...found,
        description: input.description ?? found.description,
        updated_at: nextTimestamp(),
        files: nextFiles,
      };
      store.set(gistId, updated);
      return structuredClone(updated);
    }),
  };

  return { client, store };
}

function makeRepo(id: number, overrides: Partial<Repository> = {}): Repository {
  return {
    id,
    name: `repo-${id}`,
    full_name: `octocat/repo-${id}`,
    description: 'Native desc',
    html_url: `https://github.com/octocat/repo-${id}`,
    stargazers_count: 100,
    forks_count: 10,
    forks: 10,
    language: 'TypeScript',
    created_at: '2025-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    pushed_at: '2026-01-01T00:00:00Z',
    owner: { login: 'octocat', avatar_url: '' },
    topics: [],
    ...overrides,
  };
}

function makeState(overrides: Partial<AppState> = {}): AppState {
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

describe('gistSyncService', () => {
  it('normalizes raw Gist IDs and full gist.github.com URLs', () => {
    expect(normalizeGistIdInput('aabbccdd00001111')).toBe('aabbccdd00001111');
    expect(normalizeGistIdInput('https://gist.github.com/AmintaCCCP/aabbccdd00001111')).toBe(
      'aabbccdd00001111',
    );
    expect(normalizeGistIdInput('not-a-gist-id')).toBeNull();
  });

  it('bootstraps 1+3 private Secret Gists with standardized prefixes and README', async () => {
    const { client, store } = createInMemoryGistClient('AmintaCCCP');
    const state = makeState({
      repositories: [
        makeRepo(1, {
          custom_category: 'devtools',
          custom_notes: 'Useful',
          ai_summary: 'AI summary 1',
        }),
      ],
    });

    const config = await bootstrapGistSync(client, state, 'AmintaCCCP');
    expect(client.createGist).toHaveBeenCalledTimes(4);
    expect(config.manifestGistId).toBeTruthy();
    expect(config.requiresInitialPull).toBe(false);
    expect(config.ownerLogin).toBe('AmintaCCCP');

    const manifestGist = store.get(config.manifestGistId!)!;
    expect(manifestGist.public).toBe(false);
    expect(manifestGist.description).toBe(GIST_SYNC_MANIFEST_DESCRIPTION);
    expect(Object.keys(manifestGist.files).sort()).toEqual([
      GIST_SYNC_MANIFEST_README_FILE,
      GIST_SYNC_MANIFEST_FILE,
    ]);

    expect(store.get(config.modules.settings.gistId!)?.description).toBe(
      GIST_SYNC_MODULE_DESCRIPTIONS.settings,
    );
    expect(store.get(config.modules.annotations.gistId!)?.description).toBe(
      GIST_SYNC_MODULE_DESCRIPTIONS.annotations,
    );
    expect(store.get(config.modules.aiAnalysis.gistId!)?.description).toBe(
      GIST_SYNC_MODULE_DESCRIPTIONS.aiAnalysis,
    );
  });

  it('skips unchanged modules on incremental push and cleans up obsolete shards on shrink', async () => {
    const { client, store } = createInMemoryGistClient('AmintaCCCP');
    const initialState = makeState({
      repositories: Array.from({ length: 12 }, (_, i) =>
        makeRepo(i + 1, {
          custom_category: 'devtools',
          custom_notes: 'Long note '.repeat(25),
          ai_summary: `AI summary ${i}`,
        }),
      ),
    });

    // Bootstrap with small maxShardBytes so annotations is sharded into multiple part files
    const config = await bootstrapGistSync(client, initialState, 'AmintaCCCP', {
      maxShardBytes: 1500,
    });
    const annotationsGistId = config.modules.annotations.gistId!;
    const initialFiles = Object.keys(store.get(annotationsGistId)!.files);
    expect(initialFiles.length).toBeGreaterThan(1);

    // Modify ONLY annotations (shrink to 1 tiny note); leave settings and aiAnalysis untouched
    const updatedState = makeState({
      repositories: initialState.repositories.map((repo, idx) =>
        idx === 0
          ? { ...repo, custom_category: 'ai', custom_notes: 'Short' }
          : { ...repo, custom_category: undefined, custom_notes: undefined },
      ),
    });

    const pushResult = await pushGistSync(client, updatedState, config, 'AmintaCCCP');
    expect(pushResult.updatedModules).toEqual(['annotations']);
    expect(pushResult.skippedModules).toEqual(['settings', 'aiAnalysis']);
    expect(pushResult.manifestUpdated).toBe(true);
    // Must NEVER create new Gists during push
    expect(client.createGist).toHaveBeenCalledTimes(4);

    // Verify obsolete shard files were deleted cleanly in the annotations Gist
    const finalAnnotationFiles = Object.keys(store.get(annotationsGistId)!.files);
    expect(finalAnnotationFiles).toEqual(['gsm-sync.annotations.json']);
  });

  it('enforces ownership, privacy, pull-first lock, and conflict detection', async () => {
    const { client, store } = createInMemoryGistClient('AmintaCCCP');
    const state = makeState({
      repositories: [makeRepo(1, { custom_category: 'devtools' })],
    });
    const createdConfig = await bootstrapGistSync(client, state, 'AmintaCCCP');

    // 1. Bind on a new device -> requiresInitialPull=true
    const boundConfig = await bindExistingManifestGist(
      client,
      `https://gist.github.com/AmintaCCCP/${createdConfig.manifestGistId}`,
      'amintacccp',
    );
    expect(boundConfig.requiresInitialPull).toBe(true);

    // Push must be blocked until first pull
    await expect(pushGistSync(client, state, boundConfig, 'AmintaCCCP')).rejects.toMatchObject({
      code: 'pull_required',
    });

    // 2. Reject foreign owner
    await expect(
      bindExistingManifestGist(client, createdConfig.manifestGistId!, 'other-user'),
    ).rejects.toMatchObject({ code: 'not_owner' });

    // 3. Reject public Gist
    const manifestGist = store.get(createdConfig.manifestGistId!)!;
    manifestGist.public = true;
    await expect(
      bindExistingManifestGist(client, createdConfig.manifestGistId!, 'AmintaCCCP'),
    ).rejects.toMatchObject({ code: 'not_secret' });
    manifestGist.public = false;

    // 4. Conflict detection when remote updated_at advanced
    manifestGist.updated_at = '2026-12-30T00:00:00Z';
    await expect(pushGistSync(client, state, createdConfig, 'AmintaCCCP')).rejects.toMatchObject({
      code: 'conflict',
    });
  });

  it('blocks silent encryption downgrade unless explicitly confirmed', async () => {
    const { client } = createInMemoryGistClient('AmintaCCCP');
    const state = makeState({ repositories: [makeRepo(1, { custom_category: 'ai' })] });
    const config = await bootstrapGistSync(client, state, 'AmintaCCCP', {
      passphrase: 'secret-passphrase',
    });

    await expect(pushGistSync(client, state, config, 'AmintaCCCP')).rejects.toMatchObject({
      code: 'passphrase_required',
    });

    await expect(
      pushGistSync(client, state, config, 'AmintaCCCP', {
        allowEncryptionDowngrade: true,
      }),
    ).resolves.toMatchObject({ config: { encryptionEnabled: false } });
  });

  it('blocks silent encryption downgrade based on actual remote manifest even when local config.encryptionEnabled is false', async () => {
    const { client } = createInMemoryGistClient('AmintaCCCP');
    const state = makeState({ repositories: [makeRepo(1, { custom_category: 'ai' })] });
    const encryptedConfig = await bootstrapGistSync(client, state, 'AmintaCCCP', {
      passphrase: 'secret-passphrase',
    });

    // Simulate user toggling local encryption off before pushing
    const locallyDisabledConfig = {
      ...encryptedConfig,
      encryptionEnabled: false,
    };

    await expect(
      pushGistSync(client, state, locallyDisabledConfig, 'AmintaCCCP'),
    ).rejects.toMatchObject({
      code: 'passphrase_required',
      isEncryptionDowngrade: true,
    });

    await expect(
      pushGistSync(client, state, locallyDisabledConfig, 'AmintaCCCP', {
        allowEncryptionDowngrade: true,
      }),
    ).resolves.toMatchObject({ config: { encryptionEnabled: false } });
  });

  it('falls back to getGistFileRaw when remote Gist file is truncated (>1MB)', async () => {
    const { client, store } = createInMemoryGistClient('AmintaCCCP');
    const state = makeState({
      repositories: [
        makeRepo(1, {
          custom_category: 'ai',
          ai_summary: 'Truncated file summary',
        }),
      ],
    });
    const config = await bootstrapGistSync(client, state, 'AmintaCCCP');

    // Mark the AI module file as truncated and strip inline content on getGist response
    const aiGistId = config.modules.aiAnalysis.gistId!;
    const aiGist = store.get(aiGistId)!;
    const aiFilename = Object.keys(aiGist.files)[0];
    const originalContent = aiGist.files[aiFilename].content!;

    const baseGetGist = client.getGist;
    client.getGist = vi.fn(async (id, existing, signal) => {
      const gist = await baseGetGist(id, existing, signal);
      if (id === aiGistId) {
        gist.files[aiFilename] = {
          ...gist.files[aiFilename],
          truncated: true,
          content: undefined,
        };
      }
      return gist;
    });
    client.getGistFileRaw = vi.fn(async () => originalContent);

    const inspection = await inspectRemoteGistSync(client, config, 'AmintaCCCP');
    expect(client.getGistFileRaw).toHaveBeenCalledTimes(1);
    expect(inspection.bundle.aiAnalysis.items[0].ai_summary).toBe('Truncated file summary');
    expect(inspection.nextConfig.requiresInitialPull).toBe(false);
  });

  describe('permission vs not_found error classification', () => {
    it('classifies Classic PAT missing gist scope returning 404 on POST /gists as missing_gist_scope', async () => {
      const { client } = createInMemoryGistClient('AmintaCCCP');
      const err404 = Object.assign(new Error('GitHub API error: 404 Not Found'), {
        status: 404,
        githubMessage: 'Not Found',
        oauthScopes: ['public_repo', 'user'],
        acceptedOAuthScopes: ['gist'],
        endpoint: '/gists',
        method: 'POST',
      });
      client.createGist = vi.fn().mockRejectedValue(err404);

      await expect(bootstrapGistSync(client, makeState(), 'AmintaCCCP')).rejects.toMatchObject({
        code: 'missing_gist_scope',
      });
    });

    it('detects missing gist scope upfront via checkGistScope during bootstrap and bind without calling Gist endpoints', async () => {
      const { client } = createInMemoryGistClient('AmintaCCCP');
      client.checkGistScope = vi.fn().mockResolvedValue({
        status: 'missing',
        scopes: ['public_repo', 'user'],
      });

      await expect(bootstrapGistSync(client, makeState(), 'AmintaCCCP')).rejects.toMatchObject({
        code: 'missing_gist_scope',
      });
      expect(client.createGist).not.toHaveBeenCalled();

      await expect(
        bindExistingManifestGist(client, '8f3a9c2e11114b1d', 'AmintaCCCP'),
      ).rejects.toMatchObject({
        code: 'missing_gist_scope',
      });
      expect(client.getGist).not.toHaveBeenCalled();
    });

    it('classifies Fine-grained PAT 403 and 404 on POST /gists as missing_gist_scope', async () => {
      const { client } = createInMemoryGistClient('AmintaCCCP');
      client.checkGistScope = vi.fn().mockResolvedValue({
        status: 'unknown',
        scopes: null,
      });

      const fineGrained403 = new Error('Resource not accessible by personal access token');
      fineGrained403.name = 'GitHubTokenPermissionError';
      client.createGist = vi.fn().mockRejectedValueOnce(fineGrained403);

      await expect(bootstrapGistSync(client, makeState(), 'AmintaCCCP')).rejects.toMatchObject({
        code: 'missing_gist_scope',
      });

      const fineGrained404 = Object.assign(new Error('GitHub API error: 404 Not Found'), {
        status: 404,
        githubMessage: 'Not Found',
        endpoint: '/gists',
        method: 'POST',
      });
      client.createGist = vi.fn().mockRejectedValueOnce(fineGrained404);

      await expect(bootstrapGistSync(client, makeState(), 'AmintaCCCP')).rejects.toMatchObject({
        code: 'missing_gist_scope',
      });
    });

    it('distinguishes Classic PAT missing gist scope (404) from genuine missing Gist (404 with gist scope) on GET /gists/{id}', async () => {
      const { client } = createInMemoryGistClient('AmintaCCCP');

      // Classic PAT lacks gist scope -> missing_gist_scope
      const missingScope404 = Object.assign(new Error('GitHub API error: 404 Not Found'), {
        status: 404,
        githubMessage: 'Not Found',
        oauthScopes: ['public_repo', 'user'],
        acceptedOAuthScopes: ['gist'],
        endpoint: '/gists/8f3a9c2e11114b1d',
        method: 'GET',
      });
      client.getGist = vi.fn().mockRejectedValueOnce(missingScope404);
      await expect(
        bindExistingManifestGist(client, '8f3a9c2e11114b1d', 'AmintaCCCP'),
      ).rejects.toMatchObject({
        code: 'missing_gist_scope',
      });

      // Classic PAT HAS gist scope -> genuine not_found
      const genuineNotFound404 = Object.assign(new Error('GitHub API error: 404 Not Found'), {
        status: 404,
        githubMessage: 'Not Found',
        oauthScopes: ['public_repo', 'gist', 'user'],
        acceptedOAuthScopes: ['gist'],
        endpoint: '/gists/8f3a9c2e11114b1d',
        method: 'GET',
      });
      client.getGist = vi.fn().mockRejectedValueOnce(genuineNotFound404);
      await expect(
        bindExistingManifestGist(client, '8f3a9c2e11114b1d', 'AmintaCCCP'),
      ).rejects.toMatchObject({
        code: 'not_found',
      });
    });

    it('classifies GET /gists 404 as missing_gist_scope and preserves rate-limit 403 as unknown', () => {
      const list404 = Object.assign(new Error('GitHub API error: 404 Not Found'), {
        status: 404,
        endpoint: '/gists?page=1&per_page=100',
        method: 'GET',
      });
      expect(classifyGistApiError(list404).code).toBe('missing_gist_scope');

      const fineGrainedGet404 = Object.assign(new Error('GitHub API error: 404 Not Found'), {
        status: 404,
        endpoint: '/gists/8f3a9c2e11114b1d',
        method: 'GET',
      });
      expect(classifyGistApiError(fineGrainedGet404, { operation: 'read' }).code).toBe('not_found');

      const rateLimitError = new Error('GitHub API rate limit exceeded. Resets at 12:00:00');
      expect(classifyGistApiError(rateLimitError, { operation: 'create' }).code).toBe('unknown');

      const secondaryRateLimit403 = Object.assign(new Error('GitHub API error: 403 Forbidden'), {
        status: 403,
        githubMessage: 'You have exceeded a secondary rate limit. Please wait a few minutes.',
      });
      expect(classifyGistApiError(secondaryRateLimit403, { operation: 'create' })).toMatchObject({
        code: 'unknown',
        message: 'You have exceeded a secondary rate limit. Please wait a few minutes.',
      });

      const abuseDetection403 = Object.assign(new Error('GitHub API error: 403 Forbidden'), {
        status: 403,
        githubMessage: 'You have triggered an abuse detection mechanism.',
      });
      expect(classifyGistApiError(abuseDetection403, { operation: 'create' })).toMatchObject({
        code: 'unknown',
        message: 'You have triggered an abuse detection mechanism.',
      });

      const tooManyRequests429 = Object.assign(
        new Error('GitHub API error: 429 Too Many Requests'),
        {
          status: 429,
          githubMessage: 'Too Many Requests',
        },
      );
      expect(classifyGistApiError(tooManyRequests429, { operation: 'create' }).code).toBe(
        'unknown',
      );
    });

    it('keeps auth failures, server errors, and non-gist 404s out of missing_gist_scope', () => {
      const unauthorized = Object.assign(new Error('GitHub token expired or invalid'), {
        status: 401,
      });
      expect(classifyGistApiError(unauthorized, { operation: 'create' })).toMatchObject({
        code: 'unknown',
        message: 'GitHub token expired or invalid',
      });

      const serverError = Object.assign(new Error('GitHub API error: 502 Bad Gateway'), {
        status: 502,
        oauthScopes: ['public_repo', 'user'],
        acceptedOAuthScopes: ['gist'],
        endpoint: '/gists',
        method: 'POST',
      });
      expect(classifyGistApiError(serverError, { operation: 'create' }).code).toBe('unknown');

      const preflight404 = Object.assign(new Error('GitHub API error: 404 Not Found'), {
        status: 404,
        endpoint: '/user',
        method: 'GET',
      });
      expect(classifyGistApiError(preflight404, { operation: 'create' }).code).toBe('unknown');
    });
  });

  it('rejects a module payload whose decoded content hash differs from the manifest', async () => {
    const { client, store } = createInMemoryGistClient('AmintaCCCP');
    const state = makeState({
      repositories: [
        makeRepo(1, {
          custom_category: 'devtools',
          custom_notes: 'Original note',
        }),
      ],
    });
    const config = await bootstrapGistSync(client, state, 'AmintaCCCP');

    const annotationsGist = store.get(config.modules.annotations.gistId!)!;
    const filename = Object.keys(annotationsGist.files)[0];
    const payload = JSON.parse(annotationsGist.files[filename].content!) as {
      items: Array<Record<string, unknown>>;
    };
    payload.items[0].custom_notes = 'Tampered note';
    annotationsGist.files[filename].content = JSON.stringify(payload);

    await expect(inspectRemoteGistSync(client, config, 'AmintaCCCP')).rejects.toMatchObject({
      code: 'corrupted_module',
    });
  });

  it('detects module Gist updated_at drift as a conflict unless forceOverwrite is set', async () => {
    const { client, store } = createInMemoryGistClient('AmintaCCCP');
    const initialState = makeState({
      repositories: [makeRepo(1, { custom_notes: 'Initial note' })],
    });
    const config = await bootstrapGistSync(client, initialState, 'AmintaCCCP');
    const annotationsGist = store.get(config.modules.annotations.gistId!)!;
    annotationsGist.updated_at = '2026-12-30T23:59:59Z';

    const changedState = makeState({
      repositories: [makeRepo(1, { custom_notes: 'Changed note' })],
    });

    await expect(pushGistSync(client, changedState, config, 'AmintaCCCP')).rejects.toMatchObject({
      code: 'conflict',
    });

    await expect(
      pushGistSync(client, changedState, config, 'AmintaCCCP', { forceOverwrite: true }),
    ).resolves.toMatchObject({
      updatedModules: ['annotations'],
    });
  });
});
