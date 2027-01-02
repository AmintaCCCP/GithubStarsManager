import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../../store/useAppStore';
import { createDefaultGistSyncConfig } from '../../../store/schema';
import type { AppState, GistSyncConfig } from '../../../types';
import { useGistSyncActions } from './useGistSyncActions';
import {
  GistSyncError,
  type GistSyncPushResult,
  type RemoteGistSyncInspection,
} from '../application/gistSyncService';
import {
  buildGistSyncBundle,
  summarizeGistSyncBundle,
  type GistSyncBundle,
} from '../application/gistSyncSchema';

vi.mock('../../../store/useAppStore', async (importOriginal) => importOriginal());

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  confirm: vi.fn(),
  createGitHubApiService: vi.fn(),
  bootstrapGistSync: vi.fn(),
  bindExistingManifestGist: vi.fn(),
  pushGistSync: vi.fn(),
  inspectRemoteGistSync: vi.fn(),
  inspectRemoteGistManifest: vi.fn(),
}));

vi.mock('../../../hooks/useDialog', () => ({
  useOptionalDialog: () => ({
    toast: mocks.toast,
    confirm: mocks.confirm,
  }),
}));

vi.mock('../../../services/githubApiFactory', () => ({
  createGitHubApiService: mocks.createGitHubApiService,
}));

vi.mock('../application/gistSyncService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../application/gistSyncService')>();
  return {
    ...actual,
    bootstrapGistSync: mocks.bootstrapGistSync,
    bindExistingManifestGist: mocks.bindExistingManifestGist,
    pushGistSync: mocks.pushGistSync,
    inspectRemoteGistSync: mocks.inspectRemoteGistSync,
    inspectRemoteGistManifest: mocks.inspectRemoteGistManifest,
  };
});

function makeBoundConfig(overrides: Partial<GistSyncConfig> = {}): GistSyncConfig {
  const base = createDefaultGistSyncConfig();
  return {
    ...base,
    manifestGistId: '8f3a9c2e11114b1d',
    ownerLogin: 'AmintaCCCP',
    requiresInitialPull: false,
    lastSyncedAt: '2026-12-29T10:00:00Z',
    lastManifestUpdatedAt: '2026-12-29T10:00:00Z',
    ...overrides,
  };
}

function makeRemoteInspection(
  bundle: GistSyncBundle,
  options: {
    manifestUpdatedAt?: string;
    lastManifestUpdatedAt?: string;
    remoteEncrypted?: boolean;
  } = {},
): RemoteGistSyncInspection {
  const manifestUpdatedAt = options.manifestUpdatedAt ?? '2026-12-30T10:00:00Z';
  const encrypted = options.remoteEncrypted ?? false;
  const makeModule = (gistId: string, hash: string, files: string[], itemCount: number) => ({
    gistId,
    hash,
    updatedAt: manifestUpdatedAt,
    encoding: 'plain' as const,
    compressed: false,
    encrypted,
    files,
    itemCount,
    byteLength: 100,
  });
  return {
    manifest: {
      schemaVersion: '1.0',
      app: 'github-stars-manager',
      ownerLogin: 'AmintaCCCP',
      updatedAt: manifestUpdatedAt,
      modules: {
        settings: makeModule(
          'g1',
          'h1',
          ['gsm-sync.settings.json'],
          bundle.settings.customCategories.length,
        ),
        annotations: makeModule(
          'g2',
          'h2',
          ['gsm-sync.annotations.json'],
          bundle.annotations.items.length,
        ),
        aiAnalysis: makeModule(
          'g3',
          'h3',
          ['gsm-sync.ai-analysis.json'],
          bundle.aiAnalysis.items.length,
        ),
      },
    },
    manifestUpdatedAt,
    bundle,
    summary: summarizeGistSyncBundle(bundle),
    nextConfig: makeBoundConfig({
      lastManifestUpdatedAt: options.lastManifestUpdatedAt ?? manifestUpdatedAt,
    }),
  };
}

async function openPushConflict(
  actions: ReturnType<typeof useGistSyncActions>,
  initialInspection: RemoteGistSyncInspection,
  bound: GistSyncConfig,
): Promise<void> {
  useAppStore.setState({ gistSyncConfig: bound });
  mocks.pushGistSync.mockRejectedValueOnce(new GistSyncError('conflict', 'Remote updated'));
  mocks.inspectRemoteGistManifest.mockResolvedValueOnce({
    manifest: initialInspection.manifest,
    manifestUpdatedAt: initialInspection.manifestUpdatedAt,
    anyEncrypted: Object.values(initialInspection.manifest.modules).some(
      (module) => module.encrypted,
    ),
  });
  mocks.inspectRemoteGistSync.mockResolvedValueOnce(initialInspection);
  await act(async () => {
    await actions.push();
  });
}

const makeCategory = (id: string, name = id) => ({
  id,
  name,
  icon: '⭐',
  keywords: [id],
  isCustom: true,
});

describe('useGistSyncActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createGitHubApiService.mockReturnValue({});
    mocks.confirm.mockResolvedValue(true);
    useAppStore.setState({
      language: 'zh',
      isAuthenticated: true,
      githubToken: 'ghp_test_token',
      user: {
        id: 1,
        login: 'AmintaCCCP',
        name: 'Aminta',
        avatar_url: '',
        email: null,
      },
      repositories: [],
      customCategories: [],
      releaseSubscriptions: new Set(),
      pluginCustomIcons: {},
      gistSyncConfig: createDefaultGistSyncConfig(),
    });
  });

  it('creates and binds Secret Gists and persists metadata to store', async () => {
    const nextConfig = makeBoundConfig();
    mocks.bootstrapGistSync.mockResolvedValue(nextConfig);

    const { result } = renderHook(() => useGistSyncActions());
    let ok = false;
    await act(async () => {
      ok = await result.current.createAndBind();
    });

    expect(ok).toBe(true);
    expect(useAppStore.getState().gistSyncConfig.manifestGistId).toBe('8f3a9c2e11114b1d');
    expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'success');
  });

  it('binds existing manifest with requiresInitialPull=true, then unlocks after confirmRestore', async () => {
    const boundConfig = makeBoundConfig({ requiresInitialPull: true, lastSyncedAt: null });
    mocks.bindExistingManifestGist.mockResolvedValue(boundConfig);

    const { result } = renderHook(() => useGistSyncActions());
    await act(async () => {
      await result.current.bindManifest('8f3a9c2e11114b1d');
    });
    expect(useAppStore.getState().gistSyncConfig.requiresInitialPull).toBe(true);

    const bundle = buildGistSyncBundle(
      {
        ...useAppStore.getState(),
        customCategories: [
          { id: 'c1', name: 'Dev', icon: '🔧', keywords: ['dev'], isCustom: true },
        ],
      },
      '2026-12-29T10:05:00Z',
    );
    const inspection: RemoteGistSyncInspection = {
      manifest: {
        schemaVersion: '1.0',
        app: 'github-stars-manager',
        ownerLogin: 'AmintaCCCP',
        updatedAt: '2026-12-29T10:05:00Z',
        modules: {
          settings: {
            gistId: 'g1',
            hash: 'h1',
            updatedAt: '2026-12-29T10:05:00Z',
            encoding: 'plain',
            compressed: false,
            encrypted: false,
            files: ['gsm-sync.settings.json'],
            itemCount: 1,
            byteLength: 100,
          },
          annotations: {
            gistId: 'g2',
            hash: 'h2',
            updatedAt: '2026-12-29T10:05:00Z',
            encoding: 'plain',
            compressed: false,
            encrypted: false,
            files: ['gsm-sync.annotations.json'],
            itemCount: 0,
            byteLength: 100,
          },
          aiAnalysis: {
            gistId: 'g3',
            hash: 'h3',
            updatedAt: '2026-12-29T10:05:00Z',
            encoding: 'plain',
            compressed: false,
            encrypted: false,
            files: ['gsm-sync.ai-analysis.json'],
            itemCount: 0,
            byteLength: 100,
          },
        },
      },
      manifestUpdatedAt: '2026-12-29T10:05:00Z',
      bundle,
      summary: summarizeGistSyncBundle(bundle),
      nextConfig: makeBoundConfig({ requiresInitialPull: false }),
    };
    mocks.inspectRemoteGistSync.mockResolvedValue(inspection);

    await act(async () => {
      await result.current.preparePull();
    });
    expect(result.current.pendingInspection).not.toBeNull();

    await act(async () => {
      await result.current.confirmRestore();
    });

    expect(useAppStore.getState().gistSyncConfig.requiresInitialPull).toBe(false);
    expect(useAppStore.getState().customCategories).toHaveLength(1);
    expect(result.current.pendingInspection).toBeNull();
    expect(mocks.toast).toHaveBeenLastCalledWith(expect.stringContaining('合并恢复'), 'success');
    const lastToastMsg = mocks.toast.mock.calls.at(-1)?.[0] as string;
    expect(lastToastMsg).not.toContain('gistSync.toast-restore-merge-success');
    expect(lastToastMsg).toContain('1 个自定义分类');
  });

  it('surfaces clear error when GitHub token lacks gist scope', async () => {
    mocks.bootstrapGistSync.mockRejectedValue(
      new GistSyncError('missing_gist_scope', '403 Resource not accessible'),
    );

    const { result } = renderHook(() => useGistSyncActions());
    await act(async () => {
      await result.current.createAndBind();
    });

    expect(result.current.lastError).toContain('当前 GitHub Token 缺少 gist 权限');
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.stringContaining('当前 GitHub Token 缺少 gist 权限'),
      'error',
    );
  });

  it('surfaces missing gist permission error instead of not_found when createAndBind hits HTTP 404', async () => {
    mocks.bootstrapGistSync.mockRejectedValue(new Error('GitHub API error: 404 Not Found'));

    const { result } = renderHook(() => useGistSyncActions());
    await act(async () => {
      await result.current.createAndBind();
    });

    expect(result.current.lastError).toContain('当前 GitHub Token 缺少 gist 权限');
    expect(result.current.lastError).not.toContain('未找到对应的 Secret Gist');
  });

  it('surfaces not_found message when bindManifest encounters a genuine missing Gist', async () => {
    mocks.bindExistingManifestGist.mockRejectedValue(
      new GistSyncError('not_found', 'GitHub API error: 404 Not Found'),
    );

    const { result } = renderHook(() => useGistSyncActions());
    await act(async () => {
      await result.current.bindManifest('8f3a9c2e11114b1d');
    });

    expect(result.current.lastError).toContain('未找到对应的 Secret Gist');
  });

  it('captures push conflict error, opens pendingConflict, and resolves via merge-and-push', async () => {
    const bound = makeBoundConfig();
    useAppStore.setState({ gistSyncConfig: bound });
    mocks.pushGistSync
      .mockRejectedValueOnce(new GistSyncError('conflict', 'Remote updated'))
      .mockResolvedValueOnce({
        config: makeBoundConfig({ lastManifestUpdatedAt: '2026-12-30T12:00:00Z' }),
        updatedModules: ['annotations'],
        skippedModules: ['settings', 'aiAnalysis'],
        manifestUpdated: true,
      });

    const bundle = buildGistSyncBundle(useAppStore.getState(), '2026-12-30T10:00:00Z');
    const manifest = {
      schemaVersion: '1.0' as const,
      app: 'github-stars-manager' as const,
      ownerLogin: 'AmintaCCCP',
      updatedAt: '2026-12-30T10:00:00Z',
      modules: {
        settings: {
          gistId: 'g1',
          hash: 'h1',
          updatedAt: '2026-12-30T10:00:00Z',
          encoding: 'plain' as const,
          compressed: false,
          encrypted: false,
          files: ['gsm-sync.settings.json'],
          itemCount: 1,
          byteLength: 100,
        },
        annotations: {
          gistId: 'g2',
          hash: 'h2',
          updatedAt: '2026-12-30T10:00:00Z',
          encoding: 'plain' as const,
          compressed: false,
          encrypted: false,
          files: ['gsm-sync.annotations.json'],
          itemCount: 2,
          byteLength: 100,
        },
        aiAnalysis: {
          gistId: 'g3',
          hash: 'h3',
          updatedAt: '2026-12-30T10:00:00Z',
          encoding: 'plain' as const,
          compressed: false,
          encrypted: false,
          files: ['gsm-sync.ai-analysis.json'],
          itemCount: 1,
          byteLength: 100,
        },
      },
    };
    mocks.inspectRemoteGistManifest.mockResolvedValue({
      manifest,
      manifestUpdatedAt: '2026-12-30T10:00:00Z',
      anyEncrypted: false,
    });
    mocks.inspectRemoteGistSync.mockResolvedValue({
      manifest,
      manifestUpdatedAt: '2026-12-30T10:00:00Z',
      bundle,
      summary: summarizeGistSyncBundle(bundle),
      nextConfig: makeBoundConfig({ lastManifestUpdatedAt: '2026-12-30T10:00:00Z' }),
    });

    const { result } = renderHook(() => useGistSyncActions());
    await act(async () => {
      await result.current.push();
    });

    expect(result.current.pendingConflict).not.toBeNull();
    expect(result.current.pendingConflict?.remoteUpdatedAt).toBe('2026-12-30T10:00:00Z');
    expect(result.current.pendingConflict?.inspection).not.toBeNull();

    let resolved = false;
    await act(async () => {
      resolved = await result.current.resolveConflictMergeAndPush();
    });

    expect(resolved).toBe(true);
    expect(result.current.pendingConflict).toBeNull();
    expect(mocks.pushGistSync).toHaveBeenCalledTimes(2);
    expect(mocks.inspectRemoteGistSync).toHaveBeenCalledTimes(2);
    const finalPushCall = mocks.pushGistSync.mock.calls.at(-1);
    expect(finalPushCall?.[2].lastManifestUpdatedAt).toBe('2026-12-30T10:00:00Z');
    expect(finalPushCall?.[4]).not.toHaveProperty('forceOverwrite');
  });

  it('refreshes remote inspection before merge-and-push and commits only after push succeeds', async () => {
    const bound = makeBoundConfig();
    useAppStore.setState({
      customCategories: [makeCategory('local-cat')],
      pluginCustomIcons: {},
    });

    const initialBundle = buildGistSyncBundle(
      {
        ...useAppStore.getState(),
        customCategories: [makeCategory('remote-initial')],
      },
      '2026-12-30T10:00:00Z',
    );
    const initialInspection = makeRemoteInspection(initialBundle, {
      manifestUpdatedAt: '2026-12-30T10:00:00Z',
    });
    const { result } = renderHook(() => useGistSyncActions());
    await openPushConflict(result.current, initialInspection, bound);

    const freshBundle = buildGistSyncBundle(
      {
        ...useAppStore.getState(),
        customCategories: [makeCategory('remote-fresh')],
        pluginCustomIcons: { remote: 'r' },
      },
      '2026-12-30T11:00:00Z',
    );
    const freshInspection = makeRemoteInspection(freshBundle, {
      manifestUpdatedAt: '2026-12-30T11:00:00Z',
    });
    const pushResult: GistSyncPushResult = {
      config: makeBoundConfig({ lastManifestUpdatedAt: '2026-12-30T11:00:00Z' }),
      updatedModules: ['settings', 'annotations', 'aiAnalysis'],
      skippedModules: [],
      manifestUpdated: true,
    };
    let pushedState: AppState | undefined;
    let storeDuringPush: AppState | undefined;
    mocks.inspectRemoteGistSync.mockResolvedValueOnce(freshInspection);
    mocks.pushGistSync.mockImplementationOnce(async (_client, state) => {
      pushedState = state as AppState;
      storeDuringPush = useAppStore.getState();
      return pushResult;
    });

    let resolved = false;
    await act(async () => {
      resolved = await result.current.resolveConflictMergeAndPush();
    });

    expect(resolved).toBe(true);
    expect(mocks.inspectRemoteGistSync).toHaveBeenCalledTimes(2);
    const finalPushCall = mocks.pushGistSync.mock.calls.at(-1);
    expect(finalPushCall?.[2].lastManifestUpdatedAt).toBe('2026-12-30T11:00:00Z');
    expect(finalPushCall?.[4]).not.toHaveProperty('forceOverwrite');
    expect(pushedState?.customCategories.map((category) => category.id)).toEqual([
      'local-cat',
      'remote-fresh',
    ]);
    expect(storeDuringPush?.customCategories.map((category) => category.id)).toEqual(['local-cat']);
    expect(useAppStore.getState().customCategories.map((category) => category.id)).toEqual([
      'local-cat',
      'remote-fresh',
    ]);
    expect(useAppStore.getState().pluginCustomIcons).toEqual({ remote: 'r' });
    expect(result.current.pendingConflict).toBeNull();
  });

  it('leaves the local store unchanged when merge-and-push fails', async () => {
    const bound = makeBoundConfig();
    const localRepo = {
      id: 1,
      name: 'local-repo',
      full_name: 'octocat/local-repo',
      description: null,
      html_url: 'https://github.com/octocat/local-repo',
      stargazers_count: 1,
      forks_count: 0,
      forks: 0,
      language: null,
      created_at: '2025-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      pushed_at: '2026-01-01T00:00:00Z',
      owner: { login: 'octocat', avatar_url: '' },
      topics: [],
      custom_notes: 'Local note',
    };
    useAppStore.setState({
      repositories: [localRepo],
      customCategories: [makeCategory('local-cat')],
    });

    const initialBundle = buildGistSyncBundle(
      {
        ...useAppStore.getState(),
        customCategories: [makeCategory('remote-initial')],
      },
      '2026-12-30T10:00:00Z',
    );
    const { result } = renderHook(() => useGistSyncActions());
    await openPushConflict(
      result.current,
      makeRemoteInspection(initialBundle, { manifestUpdatedAt: '2026-12-30T10:00:00Z' }),
      bound,
    );

    const freshBundle = buildGistSyncBundle(
      {
        ...useAppStore.getState(),
        customCategories: [makeCategory('remote-fresh')],
        repositories: [{ ...localRepo, custom_notes: 'Remote note' }],
      },
      '2026-12-30T11:00:00Z',
    );
    mocks.inspectRemoteGistSync.mockResolvedValueOnce(
      makeRemoteInspection(freshBundle, { manifestUpdatedAt: '2026-12-30T11:00:00Z' }),
    );
    mocks.pushGistSync.mockRejectedValueOnce(new GistSyncError('unknown', 'Network down'));
    const before = useAppStore.getState();

    let resolved = true;
    await act(async () => {
      resolved = await result.current.resolveConflictMergeAndPush();
    });

    expect(resolved).toBe(false);
    expect(useAppStore.getState().repositories).toBe(before.repositories);
    expect(useAppStore.getState().customCategories).toBe(before.customCategories);
    expect(useAppStore.getState().gistSyncConfig).toBe(before.gistSyncConfig);
    expect(result.current.pendingConflict).not.toBeNull();
  });

  it('refreshes pendingConflict from the latest remote when a second conflict occurs during push', async () => {
    const bound = makeBoundConfig();
    useAppStore.setState({ customCategories: [makeCategory('local-cat')] });
    const initialBundle = buildGistSyncBundle(
      {
        ...useAppStore.getState(),
        customCategories: [makeCategory('remote-initial')],
      },
      '2026-12-30T10:00:00Z',
    );
    const { result } = renderHook(() => useGistSyncActions());
    await openPushConflict(
      result.current,
      makeRemoteInspection(initialBundle, { manifestUpdatedAt: '2026-12-30T10:00:00Z' }),
      bound,
    );

    const freshBundle = buildGistSyncBundle(
      {
        ...useAppStore.getState(),
        customCategories: [makeCategory('remote-fresh')],
      },
      '2026-12-30T11:00:00Z',
    );
    const latestBundle = buildGistSyncBundle(
      {
        ...useAppStore.getState(),
        customCategories: [makeCategory('remote-latest')],
      },
      '2026-12-30T12:00:00Z',
    );
    const latestInspection = makeRemoteInspection(latestBundle, {
      manifestUpdatedAt: '2026-12-30T12:00:00Z',
    });
    mocks.inspectRemoteGistSync
      .mockResolvedValueOnce(
        makeRemoteInspection(freshBundle, { manifestUpdatedAt: '2026-12-30T11:00:00Z' }),
      )
      .mockResolvedValueOnce(latestInspection);
    mocks.inspectRemoteGistManifest.mockResolvedValueOnce({
      manifest: latestInspection.manifest,
      manifestUpdatedAt: '2026-12-30T12:00:00Z',
      anyEncrypted: false,
    });
    mocks.pushGistSync.mockRejectedValueOnce(new GistSyncError('conflict', 'Remote changed again'));

    let resolved = true;
    await act(async () => {
      resolved = await result.current.resolveConflictMergeAndPush();
    });

    expect(resolved).toBe(false);
    expect(mocks.inspectRemoteGistSync).toHaveBeenCalledTimes(3);
    expect(result.current.pendingConflict?.remoteUpdatedAt).toBe('2026-12-30T12:00:00Z');
    expect(result.current.pendingConflict?.inspection?.manifestUpdatedAt).toBe(
      '2026-12-30T12:00:00Z',
    );
    const finalPushCall = mocks.pushGistSync.mock.calls.at(-1);
    expect(finalPushCall?.[2].lastManifestUpdatedAt).toBe('2026-12-30T11:00:00Z');
    expect(finalPushCall?.[4]).not.toHaveProperty('forceOverwrite');
    expect(useAppStore.getState().customCategories.map((category) => category.id)).toEqual([
      'local-cat',
    ]);
  });

  it('preserves local edits made while merge-and-push is awaiting', async () => {
    const bound = makeBoundConfig();
    useAppStore.setState({
      customCategories: [makeCategory('local-cat')],
      pluginCustomIcons: {},
    });
    const initialBundle = buildGistSyncBundle(
      {
        ...useAppStore.getState(),
        customCategories: [makeCategory('remote-initial')],
      },
      '2026-12-30T10:00:00Z',
    );
    const { result } = renderHook(() => useGistSyncActions());
    await openPushConflict(
      result.current,
      makeRemoteInspection(initialBundle, { manifestUpdatedAt: '2026-12-30T10:00:00Z' }),
      bound,
    );

    const freshBundle = buildGistSyncBundle(
      {
        ...useAppStore.getState(),
        customCategories: [makeCategory('remote-fresh')],
        pluginCustomIcons: { remote: 'r' },
      },
      '2026-12-30T11:00:00Z',
    );
    mocks.inspectRemoteGistSync.mockResolvedValueOnce(
      makeRemoteInspection(freshBundle, { manifestUpdatedAt: '2026-12-30T11:00:00Z' }),
    );

    let finishPush!: (result: GistSyncPushResult) => void;
    let notifyPushStarted!: () => void;
    const pushStarted = new Promise<void>((resolve) => {
      notifyPushStarted = resolve;
    });
    const pushGate = new Promise<GistSyncPushResult>((resolve) => {
      finishPush = resolve;
    });
    mocks.pushGistSync.mockImplementationOnce(async () => {
      notifyPushStarted();
      return await pushGate;
    });

    let resolved = false;
    await act(async () => {
      const pending = result.current.resolveConflictMergeAndPush();
      await pushStarted;
      useAppStore.setState({ customCategories: [makeCategory('edited-during-push')] });
      finishPush({
        config: makeBoundConfig({ lastManifestUpdatedAt: '2026-12-30T11:00:00Z' }),
        updatedModules: ['settings'],
        skippedModules: [],
        manifestUpdated: true,
      });
      resolved = await pending;
    });

    expect(resolved).toBe(true);
    expect(useAppStore.getState().customCategories.map((category) => category.id)).toEqual([
      'edited-during-push',
    ]);
    expect(useAppStore.getState().pluginCustomIcons).toEqual({ remote: 'r' });
    expect(useAppStore.getState().gistSyncConfig.lastManifestUpdatedAt).toBe(
      '2026-12-30T11:00:00Z',
    );
    expect(result.current.pendingConflict).toBeNull();
  });

  it('discards conflict-resolution results when auth changes during fresh inspection', async () => {
    const bound = makeBoundConfig();
    useAppStore.setState({ customCategories: [makeCategory('local-cat')] });
    const initialBundle = buildGistSyncBundle(
      {
        ...useAppStore.getState(),
        customCategories: [makeCategory('remote-initial')],
      },
      '2026-12-30T10:00:00Z',
    );
    const { result } = renderHook(() => useGistSyncActions());
    await openPushConflict(
      result.current,
      makeRemoteInspection(initialBundle, { manifestUpdatedAt: '2026-12-30T10:00:00Z' }),
      bound,
    );

    const freshBundle = buildGistSyncBundle(
      {
        ...useAppStore.getState(),
        customCategories: [makeCategory('remote-fresh')],
      },
      '2026-12-30T11:00:00Z',
    );
    mocks.inspectRemoteGistSync.mockImplementationOnce(async () => {
      useAppStore.setState({
        githubToken: 'other-token',
        user: {
          id: 2,
          login: 'other-user',
          name: 'Other',
          avatar_url: '',
          email: null,
        },
      });
      return makeRemoteInspection(freshBundle, { manifestUpdatedAt: '2026-12-30T11:00:00Z' });
    });

    let resolved = true;
    await act(async () => {
      resolved = await result.current.resolveConflictMergeAndPush();
    });

    expect(resolved).toBe(false);
    expect(mocks.pushGistSync).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().customCategories.map((category) => category.id)).toEqual([
      'local-cat',
    ]);
    expect(useAppStore.getState().gistSyncConfig).toBe(bound);
    expect(result.current.pendingConflict).not.toBeNull();
  });

  it('discards merge commit when auth changes while push is awaiting', async () => {
    const bound = makeBoundConfig();
    useAppStore.setState({ customCategories: [makeCategory('local-cat')] });
    const initialBundle = buildGistSyncBundle(
      {
        ...useAppStore.getState(),
        customCategories: [makeCategory('remote-initial')],
      },
      '2026-12-30T10:00:00Z',
    );
    const { result } = renderHook(() => useGistSyncActions());
    await openPushConflict(
      result.current,
      makeRemoteInspection(initialBundle, { manifestUpdatedAt: '2026-12-30T10:00:00Z' }),
      bound,
    );

    const freshBundle = buildGistSyncBundle(
      {
        ...useAppStore.getState(),
        customCategories: [makeCategory('remote-fresh')],
      },
      '2026-12-30T11:00:00Z',
    );
    mocks.inspectRemoteGistSync.mockResolvedValueOnce(
      makeRemoteInspection(freshBundle, { manifestUpdatedAt: '2026-12-30T11:00:00Z' }),
    );

    let finishPush!: (result: GistSyncPushResult) => void;
    let notifyPushStarted!: () => void;
    const pushStarted = new Promise<void>((resolve) => {
      notifyPushStarted = resolve;
    });
    const pushGate = new Promise<GistSyncPushResult>((resolve) => {
      finishPush = resolve;
    });
    mocks.pushGistSync.mockImplementationOnce(async () => {
      notifyPushStarted();
      return await pushGate;
    });

    let resolved = true;
    await act(async () => {
      const pending = result.current.resolveConflictMergeAndPush();
      await pushStarted;
      useAppStore.setState({
        githubToken: 'other-token',
        user: {
          id: 2,
          login: 'other-user',
          name: 'Other',
          avatar_url: '',
          email: null,
        },
      });
      finishPush({
        config: makeBoundConfig({ lastManifestUpdatedAt: '2026-12-30T11:00:00Z' }),
        updatedModules: ['settings'],
        skippedModules: [],
        manifestUpdated: true,
      });
      resolved = await pending;
    });

    expect(resolved).toBe(false);
    expect(useAppStore.getState().customCategories.map((category) => category.id)).toEqual([
      'local-cat',
    ]);
    expect(useAppStore.getState().gistSyncConfig).toBe(bound);
    expect(result.current.pendingConflict).not.toBeNull();
  });

  it('re-inspects fresh remote when resolving a conflict via pull restore', async () => {
    const bound = makeBoundConfig();
    const initialBundle = buildGistSyncBundle(
      {
        ...useAppStore.getState(),
        customCategories: [makeCategory('remote-initial')],
      },
      '2026-12-30T10:00:00Z',
    );
    const { result } = renderHook(() => useGistSyncActions());
    await openPushConflict(
      result.current,
      makeRemoteInspection(initialBundle, { manifestUpdatedAt: '2026-12-30T10:00:00Z' }),
      bound,
    );

    const freshBundle = buildGistSyncBundle(
      {
        ...useAppStore.getState(),
        customCategories: [makeCategory('remote-fresh')],
      },
      '2026-12-30T11:00:00Z',
    );
    mocks.inspectRemoteGistSync.mockResolvedValueOnce(
      makeRemoteInspection(freshBundle, { manifestUpdatedAt: '2026-12-30T11:00:00Z' }),
    );

    let resolved = false;
    await act(async () => {
      resolved = await result.current.resolveConflictPullRestore();
    });

    expect(resolved).toBe(true);
    expect(mocks.inspectRemoteGistSync).toHaveBeenCalledTimes(2);
    expect(result.current.pendingInspection?.manifestUpdatedAt).toBe('2026-12-30T11:00:00Z');
    expect(result.current.pendingConflict).toBeNull();
  });

  it('cancels force overwrite if auth changes during confirmation', async () => {
    const bound = makeBoundConfig();
    const initialBundle = buildGistSyncBundle(
      {
        ...useAppStore.getState(),
        customCategories: [makeCategory('remote-initial')],
      },
      '2026-12-30T10:00:00Z',
    );
    const { result } = renderHook(() => useGistSyncActions());
    await openPushConflict(
      result.current,
      makeRemoteInspection(initialBundle, { manifestUpdatedAt: '2026-12-30T10:00:00Z' }),
      bound,
    );

    mocks.confirm.mockImplementationOnce(async () => {
      useAppStore.setState({
        githubToken: 'other-token',
        user: {
          id: 2,
          login: 'other-user',
          name: 'Other',
          avatar_url: '',
          email: null,
        },
      });
      return true;
    });

    let resolved = true;
    await act(async () => {
      resolved = await result.current.resolveConflictForceOverwrite();
    });

    expect(resolved).toBe(false);
    expect(mocks.pushGistSync).toHaveBeenCalledTimes(1);
    expect(result.current.pendingConflict).not.toBeNull();
  });

  it('sets conflictActionInFlight="pull" and locks conflict dialog while preparePull is in flight', async () => {
    const bound = makeBoundConfig();
    const initialBundle = buildGistSyncBundle(
      {
        ...useAppStore.getState(),
        customCategories: [makeCategory('remote-initial')],
      },
      '2026-12-30T10:00:00Z',
    );
    const { result } = renderHook(() => useGistSyncActions());
    await openPushConflict(
      result.current,
      makeRemoteInspection(initialBundle, { manifestUpdatedAt: '2026-12-30T10:00:00Z' }),
      bound,
    );

    let finishPull!: (inspection: RemoteGistSyncInspection) => void;
    let notifyPullStarted!: () => void;
    const pullStarted = new Promise<void>((resolve) => {
      notifyPullStarted = resolve;
    });
    const pullGate = new Promise<RemoteGistSyncInspection>((resolve) => {
      finishPull = resolve;
    });
    mocks.inspectRemoteGistSync.mockImplementationOnce(async () => {
      notifyPullStarted();
      return await pullGate;
    });

    let pendingPromise!: Promise<boolean>;
    act(() => {
      pendingPromise = result.current.resolveConflictPullRestore('my-pass');
    });
    await pullStarted;

    expect(result.current.conflictActionInFlight).toBe('pull');
    expect(result.current.isResolvingConflict).toBe(true);
    expect(result.current.isPulling).toBe(true);
    expect(result.current.isBusy).toBe(true);

    // Concurrent conflict resolution call is blocked while pull is in flight
    let concurrentResult = true;
    await act(async () => {
      concurrentResult = await result.current.resolveConflictMergeAndPush();
    });
    expect(concurrentResult).toBe(false);

    const freshBundle = buildGistSyncBundle(
      {
        ...useAppStore.getState(),
        customCategories: [makeCategory('remote-fresh')],
      },
      '2026-12-30T11:00:00Z',
    );
    let resolved = false;
    await act(async () => {
      finishPull(makeRemoteInspection(freshBundle, { manifestUpdatedAt: '2026-12-30T11:00:00Z' }));
      resolved = await pendingPromise;
    });

    expect(resolved).toBe(true);
    expect(result.current.conflictActionInFlight).toBeNull();
    expect(result.current.isResolvingConflict).toBe(false);
    expect(result.current.isPulling).toBe(false);
    expect(result.current.pendingConflict).toBeNull();
    expect(result.current.pendingInspection?.manifestUpdatedAt).toBe('2026-12-30T11:00:00Z');
  });

  it('resets conflictActionInFlight to null and records lastError when pull restore fails', async () => {
    const bound = makeBoundConfig();
    const initialBundle = buildGistSyncBundle(
      {
        ...useAppStore.getState(),
        customCategories: [makeCategory('remote-initial')],
      },
      '2026-12-30T10:00:00Z',
    );
    const { result } = renderHook(() => useGistSyncActions());
    await openPushConflict(
      result.current,
      makeRemoteInspection(initialBundle, { manifestUpdatedAt: '2026-12-30T10:00:00Z' }),
      bound,
    );

    mocks.inspectRemoteGistSync.mockRejectedValueOnce(
      new GistSyncError('decryption_failed', 'Bad passphrase'),
    );

    let resolved = true;
    await act(async () => {
      resolved = await result.current.resolveConflictPullRestore('wrong-pass');
    });

    expect(resolved).toBe(false);
    expect(result.current.conflictActionInFlight).toBeNull();
    expect(result.current.isResolvingConflict).toBe(false);
    expect(result.current.pendingConflict).not.toBeNull();
    expect(result.current.lastError).toContain('解密失败');
  });

  it('sets conflictActionInFlight="force-overwrite" only during force overwrite push and resets in finally', async () => {
    const bound = makeBoundConfig();
    const initialBundle = buildGistSyncBundle(
      {
        ...useAppStore.getState(),
        customCategories: [makeCategory('remote-initial')],
      },
      '2026-12-30T10:00:00Z',
    );
    const { result } = renderHook(() => useGistSyncActions());
    await openPushConflict(
      result.current,
      makeRemoteInspection(initialBundle, { manifestUpdatedAt: '2026-12-30T10:00:00Z' }),
      bound,
    );

    let finishOverwrite!: (res: GistSyncPushResult) => void;
    let notifyOverwriteStarted!: () => void;
    const overwriteStarted = new Promise<void>((resolve) => {
      notifyOverwriteStarted = resolve;
    });
    const overwriteGate = new Promise<GistSyncPushResult>((resolve) => {
      finishOverwrite = resolve;
    });
    mocks.pushGistSync.mockImplementationOnce(async () => {
      notifyOverwriteStarted();
      return await overwriteGate;
    });

    let pendingPromise!: Promise<boolean>;
    await act(async () => {
      pendingPromise = result.current.resolveConflictForceOverwrite();
      await overwriteStarted;
    });

    expect(result.current.conflictActionInFlight).toBe('force-overwrite');
    expect(result.current.isResolvingConflict).toBe(true);

    let resolved = false;
    await act(async () => {
      finishOverwrite({
        config: makeBoundConfig({ lastManifestUpdatedAt: '2026-12-30T12:00:00Z' }),
        updatedModules: ['settings'],
        skippedModules: ['annotations', 'aiAnalysis'],
        manifestUpdated: true,
      });
      resolved = await pendingPromise;
    });

    expect(resolved).toBe(true);
    expect(result.current.conflictActionInFlight).toBeNull();
    expect(result.current.isResolvingConflict).toBe(false);
    expect(result.current.pendingConflict).toBeNull();
  });

  it('sets conflictActionInFlight="merge" while merge-and-push is in flight', async () => {
    const bound = makeBoundConfig();
    const initialBundle = buildGistSyncBundle(
      {
        ...useAppStore.getState(),
        customCategories: [makeCategory('remote-initial')],
      },
      '2026-12-30T10:00:00Z',
    );
    const { result } = renderHook(() => useGistSyncActions());
    await openPushConflict(
      result.current,
      makeRemoteInspection(initialBundle, { manifestUpdatedAt: '2026-12-30T10:00:00Z' }),
      bound,
    );

    let finishInspect!: (inspection: RemoteGistSyncInspection) => void;
    let notifyInspectStarted!: () => void;
    const inspectStarted = new Promise<void>((resolve) => {
      notifyInspectStarted = resolve;
    });
    const inspectGate = new Promise<RemoteGistSyncInspection>((resolve) => {
      finishInspect = resolve;
    });
    mocks.inspectRemoteGistSync.mockImplementationOnce(async () => {
      notifyInspectStarted();
      return await inspectGate;
    });
    mocks.pushGistSync.mockResolvedValueOnce({
      config: makeBoundConfig({ lastManifestUpdatedAt: '2026-12-30T12:00:00Z' }),
      updatedModules: ['settings'],
      skippedModules: [],
      manifestUpdated: true,
    });

    let pendingPromise!: Promise<boolean>;
    act(() => {
      pendingPromise = result.current.resolveConflictMergeAndPush();
    });
    await inspectStarted;

    expect(result.current.conflictActionInFlight).toBe('merge');
    expect(result.current.isResolvingConflict).toBe(true);

    let resolved = false;
    await act(async () => {
      finishInspect(
        makeRemoteInspection(initialBundle, { manifestUpdatedAt: '2026-12-30T11:00:00Z' }),
      );
      resolved = await pendingPromise;
    });

    expect(resolved).toBe(true);
    expect(result.current.conflictActionInFlight).toBeNull();
    expect(result.current.isResolvingConflict).toBe(false);
  });
});
