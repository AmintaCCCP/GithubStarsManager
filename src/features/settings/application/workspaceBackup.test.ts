import { describe, expect, it } from 'vitest';
import type { AppState, Repository, WebDAVConfig } from '../../../types';
import {
  WORKSPACE_BACKUP_VERSION,
  buildAtomicRestorePatch,
  buildWorkspaceBackupPayload,
  isValidWorkspaceBackupPayload,
  parseWorkspaceBackupSummary,
  validateWorkspaceBackupPayload,
} from './workspaceBackup';

function makeBaseState(overrides: Partial<AppState> = {}): AppState {
  const activeWebdav: WebDAVConfig = {
    id: 'wd-local',
    name: 'Local Nextcloud',
    url: 'https://cloud.local/dav',
    username: 'alice',
    password: 'super-secret-local-password',
    path: '/gsm',
    isActive: true,
  };
  return {
    repositories: [],
    releases: [],
    customCategories: [],
    hiddenDefaultCategoryIds: [],
    defaultCategoryOverrides: {},
    categoryOrder: [],
    assetFilters: [],
    releaseSubscriptions: new Set<number>(),
    releaseSourceSettings: { mode: 'all', customRepos: [], watchCustomRepos: [] },
    readReleases: new Set<number>(),
    subscriptionChannels: [],
    searchFilters: {
      query: '',
      language: '',
      category: '',
      tag: '',
      sortBy: 'starred',
      sortOrder: 'desc',
    },
    aiConfigs: [
      {
        id: 'ai-1',
        name: 'OpenAI',
        apiType: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-local-secret',
        model: 'gpt-4o',
        isActive: true,
      },
    ],
    activeAIConfig: 'ai-1',
    aiCacheSettings: { enabled: true, ttlHours: 24 },
    webdavConfigs: [activeWebdav],
    activeWebDAVConfig: 'wd-local',
    proxyConfig: {
      enabled: false,
      protocol: 'http',
      host: '127.0.0.1',
      port: 7890,
      username: '',
      password: 'proxy-local-password',
    },
    rpcDownloadConfig: {
      enabled: false,
      rpcUrl: 'http://127.0.0.1:6800/jsonrpc',
      secret: 'rpc-local-secret',
      dir: '',
    },
    routeMode: 'auto',
    backendApiSecret: 'backend-local-secret',
    includeKeysInBackup: false,
    themeMode: 'dark',
    themePresetLight: 'default',
    themePresetDark: 'default',
    language: 'zh',
    headerMenuConfig: [],
    pluginCustomIcons: {},
    isSidebarCollapsed: false,
    releaseViewMode: 'timeline',
    releaseSelectedFilters: [],
    releaseSearchQuery: '',
    releaseExpandedRepositories: new Set<number>(),
    ...overrides,
  } as unknown as AppState;
}

describe('workspaceBackup (v2.0 & atomic restore)', () => {
  it('builds a v2.0 payload with masked secrets when includeKeysInBackup is false', () => {
    const state = makeBaseState({ includeKeysInBackup: false });
    const payload = buildWorkspaceBackupPayload(state, '2026-05-01T10:00:00.000Z');

    expect(payload.version).toBe(WORKSPACE_BACKUP_VERSION);
    expect(payload.exportedAt).toBe('2026-05-01T10:00:00.000Z');
    expect(payload.activeAIConfig).toBe('ai-1');
    expect(payload.themeMode).toBe('dark');
    expect((payload.aiConfigs as Array<{ apiKey: string }>)[0].apiKey).toBe('***');
    expect((payload.webdavConfigs as Array<{ password: string }>)[0].password).toBe('***');
    expect((payload.proxyConfig as { password: string }).password).toBe('***');
    expect((payload.rpcDownloadConfig as { secret: string }).secret).toBe('***');
    expect(payload.backendApiSecret).toBe('***');

    const summary = parseWorkspaceBackupSummary(payload);
    expect(summary).not.toBeNull();
    expect(summary?.isV2).toBe(true);
    expect(summary?.includeKeysInBackup).toBe(false);
    expect(summary?.hasUiPreferences).toBe(true);
  });

  it('preserves repository custom_category and category_locked atomically during restore', () => {
    const repoWithLockedCategory = {
      id: 42,
      name: 'demo',
      full_name: 'owner/demo',
      owner: { login: 'owner', avatar_url: '' },
      description: 'demo',
      html_url: 'https://github.com/owner/demo',
      stargazers_count: 10,
      forks_count: 1,
      forks: 1,
      language: 'TypeScript',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      pushed_at: '2026-01-01T00:00:00Z',
      topics: [],
      custom_category: 'AI Agents',
      category_locked: true,
    } as Repository;

    const currentState = makeBaseState({
      customCategories: [
        { id: 'cat-old', name: 'Old Cat', icon: 'Folder', keywords: [], isCustom: true },
      ],
    });

    const backupData = {
      version: '2.0',
      includeKeysInBackup: false,
      repositories: [repoWithLockedCategory],
      customCategories: [
        { id: 'cat-ai', name: 'AI Agents', icon: 'Bot', keywords: [], isCustom: true },
      ],
      aiConfigs: [
        {
          id: 'ai-1',
          name: 'OpenAI',
          apiType: 'openai',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: '***',
          model: 'gpt-4o-mini',
          isActive: true,
        },
      ],
      activeAIConfig: 'ai-1',
      webdavConfigs: [
        {
          id: 'wd-backup-only',
          name: 'Other WebDAV',
          url: 'https://other.dav',
          username: 'bob',
          password: '***',
          path: '/backup',
          isActive: true,
        },
      ],
      activeWebDAVConfig: 'wd-backup-only',
    };

    const patch = buildAtomicRestorePatch(currentState, backupData, { keepCurrentWebDAV: true });

    // Repositories retain custom_category and category_locked untouched
    expect(patch.repositories?.[0].custom_category).toBe('AI Agents');
    expect(patch.repositories?.[0].category_locked).toBe(true);

    // activeAIConfig restored and local masked apiKey preserved
    expect(patch.activeAIConfig).toBe('ai-1');
    expect(patch.aiConfigs?.[0].apiKey).toBe('sk-local-secret');

    // keepCurrentWebDAV: true preserves active local WebDAV config & password
    expect(patch.activeWebDAVConfig).toBe('wd-local');
    const localWd = patch.webdavConfigs?.find((c) => c.id === 'wd-local');
    expect(localWd?.isActive).toBe(true);
    expect(localWd?.password).toBe('super-secret-local-password');
  });

  it('restores backup activeWebDAVConfig when keepCurrentWebDAV is false', () => {
    const currentState = makeBaseState();
    const backupData = {
      version: '2.0',
      includeKeysInBackup: true,
      webdavConfigs: [
        {
          id: 'wd-backup',
          name: 'Backup WebDAV',
          url: 'https://backup.dav',
          username: 'bob',
          password: 'backup-password',
          path: '/backup',
          isActive: true,
        },
      ],
      activeWebDAVConfig: 'wd-backup',
    };

    const patch = buildAtomicRestorePatch(currentState, backupData, { keepCurrentWebDAV: false });
    expect(patch.activeWebDAVConfig).toBe('wd-backup');
    expect(patch.webdavConfigs?.find((c) => c.id === 'wd-backup')?.isActive).toBe(true);
    expect(patch.webdavConfigs?.find((c) => c.id === 'wd-backup')?.password).toBe(
      'backup-password',
    );
  });

  it('rejects empty objects, arrays, primitives, arbitrary JSON, and invalid field types in validateWorkspaceBackupPayload and parseWorkspaceBackupSummary', () => {
    const invalidPayloads: unknown[] = [
      null,
      undefined,
      'string',
      123,
      true,
      [],
      {},
      { foo: 'bar' },
      { version: '2.0' },
      { version: '2.0', foo: 'bar' },
      { repositories: 'not-an-array' },
      { version: '2.0', customCategories: { bad: true } },
      { version: '2.0', repositories: [null] },
      { version: '2.0', releases: ['not-an-object'] },
      { version: '2.0', repositories: [], routeMode: { invalid: true } },
      { version: '2.0', repositories: [], isSidebarCollapsed: 'false' },
    ];

    for (const payload of invalidPayloads) {
      expect(isValidWorkspaceBackupPayload(payload)).toBe(false);
      expect(validateWorkspaceBackupPayload(payload).valid).toBe(false);
      expect(parseWorkspaceBackupSummary(payload)).toBeNull();
    }

    const currentState = makeBaseState({ routeMode: 'backend' });
    expect(() => buildAtomicRestorePatch(currentState, {})).toThrow();
    expect(() =>
      buildAtomicRestorePatch(currentState, [] as unknown as Record<string, unknown>),
    ).toThrow();
  });

  it('preserves local routeMode when backup omits routeMode or contains an invalid value', () => {
    const currentState = makeBaseState({ routeMode: 'backend' });

    const missingRoutePatch = buildAtomicRestorePatch(currentState, {
      version: '2.0',
      repositories: [],
    });
    expect(missingRoutePatch.routeMode).toBeUndefined();

    const invalidRoutePatch = buildAtomicRestorePatch(currentState, {
      version: '2.0',
      repositories: [],
      routeMode: 'invalid-mode',
    });
    expect(invalidRoutePatch.routeMode).toBeUndefined();

    const validRoutePatch = buildAtomicRestorePatch(currentState, {
      version: '2.0',
      repositories: [],
      routeMode: 'browser',
    });
    expect(validRoutePatch.routeMode).toBe('browser');
  });
});
