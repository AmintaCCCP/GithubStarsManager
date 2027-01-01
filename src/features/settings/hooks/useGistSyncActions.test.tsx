import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../../store/useAppStore';
import { createDefaultGistSyncConfig } from '../../../store/schema';
import type { GistSyncConfig } from '../../../types';
import { useGistSyncActions } from './useGistSyncActions';
import { GistSyncError, type RemoteGistSyncInspection } from '../application/gistSyncService';
import { buildGistSyncBundle, summarizeGistSyncBundle } from '../application/gistSyncSchema';

vi.mock('../../../store/useAppStore', async (importOriginal) => importOriginal());

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  confirm: vi.fn(),
  createGitHubApiService: vi.fn(),
  bootstrapGistSync: vi.fn(),
  bindExistingManifestGist: vi.fn(),
  pushGistSync: vi.fn(),
  inspectRemoteGistSync: vi.fn(),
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
  });

  it('surfaces clear error when GitHub token lacks gist scope', async () => {
    mocks.bootstrapGistSync.mockRejectedValue(
      new GistSyncError('missing_gist_scope', '403 Resource not accessible'),
    );

    const { result } = renderHook(() => useGistSyncActions());
    await act(async () => {
      await result.current.createAndBind();
    });

    expect(result.current.lastError).toContain('gist');
    expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('gist'), 'error');
  });

  it('surfaces missing gist permission error instead of not_found when createAndBind hits HTTP 404', async () => {
    mocks.bootstrapGistSync.mockRejectedValue(new Error('GitHub API error: 404 Not Found'));

    const { result } = renderHook(() => useGistSyncActions());
    await act(async () => {
      await result.current.createAndBind();
    });

    expect(result.current.lastError).toContain('gist');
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
});
