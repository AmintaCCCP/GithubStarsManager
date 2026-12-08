import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repository } from '../../../types';
import type { DeepLinkEvent } from '../../../services/electronProxy';
import { useDesktopDeepLink } from './useDesktopDeepLink';

const mocks = vi.hoisted(() => {
  const storeState = {
    isAuthenticated: true,
    githubToken: 'ghp_test_token',
    language: 'en',
    repositories: [] as Repository[],
    addRepository: vi.fn(),
  };

  let openListener: ((event: DeepLinkEvent) => void) | null = null;

  return {
    storeState,
    toast: vi.fn(),
    useOptionalDialog: vi.fn(() => ({ toast: mocks.toast, confirm: vi.fn() })),
    deepLinkIsSupported: vi.fn(() => true),
    consumePending: vi.fn(async () => [] as DeepLinkEvent[]),
    onOpen: vi.fn((listener: (event: DeepLinkEvent) => void) => {
      openListener = listener;
      return () => {
        if (openListener === listener) openListener = null;
      };
    }),
    emitOpen(event: DeepLinkEvent) {
      openListener?.(event);
    },
    notifyResult: vi.fn<(payload: { title: string; body: string }) => Promise<{ success: boolean }>>(
      async () => ({ success: true }),
    ),
    desktopShow: vi.fn(async () => ({ success: true })),
    getRepositoryDetails: vi.fn(),
    isRepositoryStarred: vi.fn(),
    starRepository: vi.fn(),
    forceSyncToBackend: vi.fn(async () => undefined),
    loggerWarn: vi.fn(),
    loggerErrorFromError: vi.fn(),
  };
});

vi.mock('../../../store/useAppStore', () => ({
  useAppStore: Object.assign(
    vi.fn((selector?: (state: typeof mocks.storeState) => unknown) =>
      selector ? selector(mocks.storeState) : mocks.storeState,
    ),
    {
      getState: () => mocks.storeState,
    },
  ),
}));

vi.mock('../../../hooks/useDialog', () => ({
  useOptionalDialog: () => mocks.useOptionalDialog(),
}));

vi.mock('../../../i18n/useT', () => ({
  makeT: () => (key: string, params?: Record<string, unknown>) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
}));

vi.mock('../../../services/electronProxy', () => ({
  deepLinkBridge: {
    isSupported: () => mocks.deepLinkIsSupported(),
    consumePending: () => mocks.consumePending(),
    onOpen: (listener: (event: DeepLinkEvent) => void) => mocks.onOpen(listener),
    notifyResult: (payload: { title: string; body: string }) => mocks.notifyResult(payload),
  },
  desktopBridge: {
    show: () => mocks.desktopShow(),
  },
}));

vi.mock('../../../services/githubApiFactory', () => ({
  createGitHubApiService: () => ({
    getRepositoryDetails: mocks.getRepositoryDetails,
    isRepositoryStarred: mocks.isRepositoryStarred,
    starRepository: mocks.starRepository,
  }),
}));

vi.mock('../../../services/autoSync', () => ({
  forceSyncToBackend: mocks.forceSyncToBackend,
}));

vi.mock('../../../services/logger', () => ({
  logger: {
    warn: mocks.loggerWarn,
    errorFromError: mocks.loggerErrorFromError,
  },
}));

function makeRepoDetail(overrides: Partial<Repository> = {}): Repository {
  return {
    id: 42,
    name: 'repo',
    full_name: 'owner/repo',
    description: 'Example repo',
    html_url: 'https://github.com/owner/repo',
    stargazers_count: 100,
    forks_count: 10,
    forks: 10,
    language: 'TypeScript',
    topics: [],
    created_at: '2025-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    pushed_at: '2026-01-01T00:00:00Z',
    owner: {
      login: 'owner',
      avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4',
    },
    archived: false,
    ...overrides,
  };
}

describe('useDesktopDeepLink', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.storeState.isAuthenticated = true;
    mocks.storeState.githubToken = 'ghp_test_token';
    mocks.storeState.language = 'en';
    mocks.storeState.repositories = [];
    mocks.useOptionalDialog.mockImplementation(() => ({ toast: mocks.toast, confirm: vi.fn() }));
    mocks.deepLinkIsSupported.mockReturnValue(true);
    mocks.consumePending.mockResolvedValue([]);
    mocks.forceSyncToBackend.mockResolvedValue(undefined);
    mocks.getRepositoryDetails.mockResolvedValue(makeRepoDetail());
    mocks.isRepositoryStarred.mockResolvedValue(false);
    mocks.starRepository.mockResolvedValue(undefined);
  });

  it('subscribes on hydration, drains consumePending, and deduplicates by event.id', async () => {
    const duplicateEvent: DeepLinkEvent = {
      id: 'dl-1',
      ok: true,
      action: 'add-repo',
      repositoryFullName: 'owner/repo',
      repoUrl: 'https://github.com/owner/repo',
      star: false,
      receivedAt: '2026-12-08T00:00:00.000Z',
    };
    mocks.consumePending.mockResolvedValueOnce([duplicateEvent]);

    const { result } = renderHook(() => useDesktopDeepLink({ hasHydrated: true }));

    await waitFor(() => {
      expect(result.current.previewRequest).toEqual({
        id: 'dl-1',
        text: 'https://github.com/owner/repo',
      });
    });
    expect(mocks.onOpen).toHaveBeenCalledTimes(1);
    expect(mocks.consumePending).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.closePreview();
    });
    expect(result.current.previewRequest).toBeNull();

    // Emitting the same event id via onOpen must be ignored.
    act(() => {
      mocks.emitOpen(duplicateEvent);
    });
    expect(result.current.previewRequest).toBeNull();
  });

  it('sets previewRequest when star=false and clears it via closePreview', async () => {
    const { result } = renderHook(() => useDesktopDeepLink({ hasHydrated: true }));

    await waitFor(() => expect(mocks.consumePending).toHaveBeenCalled());

    act(() => {
      mocks.emitOpen({
        id: 'dl-preview',
        ok: true,
        action: 'add-repo',
        repositoryFullName: 'facebook/react',
        repoUrl: 'https://github.com/facebook/react',
        star: false,
        receivedAt: '2026-12-08T00:00:00.000Z',
      });
    });

    expect(result.current.previewRequest).toEqual({
      id: 'dl-preview',
      text: 'https://github.com/facebook/react',
    });
    expect(mocks.starRepository).not.toHaveBeenCalled();

    act(() => {
      result.current.closePreview();
    });
    expect(result.current.previewRequest).toBeNull();
  });

  it('stars repository directly, updates store, syncs backend, shows toast and notifies when star=true', async () => {
    renderHook(() => useDesktopDeepLink({ hasHydrated: true }));
    await waitFor(() => expect(mocks.consumePending).toHaveBeenCalled());

    act(() => {
      mocks.emitOpen({
        id: 'dl-star-1',
        ok: true,
        action: 'add-repo',
        repositoryFullName: 'owner/repo',
        repoUrl: 'https://github.com/owner/repo',
        star: true,
        receivedAt: '2026-12-08T00:00:00.000Z',
      });
    });

    await waitFor(() => {
      expect(mocks.forceSyncToBackend).toHaveBeenCalledWith({ reportFailures: true });
    });

    expect(mocks.getRepositoryDetails).toHaveBeenCalledWith('owner', 'repo');
    expect(mocks.isRepositoryStarred).toHaveBeenCalledWith('owner', 'repo');
    expect(mocks.starRepository).toHaveBeenCalledWith('owner', 'repo');
    expect(mocks.storeState.addRepository).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 42,
        full_name: 'owner/repo',
        starred_at: expect.any(String),
      }),
    );
    expect(mocks.toast).toHaveBeenCalledWith(
      'deepLink.starred-success:{"repo":"owner/repo"}',
      'success',
    );
    expect(mocks.notifyResult).toHaveBeenCalledWith({
      title: 'deepLink.notification-title',
      body: 'deepLink.starred-success:{"repo":"owner/repo"}',
    });
  });

  it('preserves existing starred_at and skips starRepository when already starred', async () => {
    mocks.isRepositoryStarred.mockResolvedValueOnce(true);
    mocks.storeState.repositories = [
      makeRepoDetail({ starred_at: '2023-05-01T12:00:00.000Z' }),
    ];

    renderHook(() => useDesktopDeepLink({ hasHydrated: true }));
    await waitFor(() => expect(mocks.consumePending).toHaveBeenCalled());

    act(() => {
      mocks.emitOpen({
        id: 'dl-already',
        ok: true,
        action: 'add-repo',
        repositoryFullName: 'owner/repo',
        repoUrl: 'https://github.com/owner/repo',
        star: true,
        receivedAt: '2026-12-08T00:00:00.000Z',
      });
    });

    await waitFor(() => {
      expect(mocks.toast).toHaveBeenCalledWith(
        'deepLink.already-starred:{"repo":"owner/repo"}',
        'info',
      );
    });

    expect(mocks.starRepository).not.toHaveBeenCalled();
    expect(mocks.forceSyncToBackend).not.toHaveBeenCalled();
    expect(mocks.storeState.addRepository).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 42,
        starred_at: '2023-05-01T12:00:00.000Z',
      }),
    );
    expect(mocks.notifyResult).toHaveBeenCalledWith({
      title: 'deepLink.notification-title',
      body: 'deepLink.already-starred:{"repo":"owner/repo"}',
    });
  });

  it('blocks starring archived repositories and notifies without calling starRepository', async () => {
    mocks.getRepositoryDetails.mockResolvedValueOnce(makeRepoDetail({ archived: true }));

    renderHook(() => useDesktopDeepLink({ hasHydrated: true }));
    await waitFor(() => expect(mocks.consumePending).toHaveBeenCalled());

    act(() => {
      mocks.emitOpen({
        id: 'dl-archived',
        ok: true,
        action: 'add-repo',
        repositoryFullName: 'owner/repo',
        repoUrl: 'https://github.com/owner/repo',
        star: true,
        receivedAt: '2026-12-08T00:00:00.000Z',
      });
    });

    await waitFor(() => {
      expect(mocks.toast).toHaveBeenCalledWith(
        'useRepositoryCardActions.archived-repository-star-restricted',
        'error',
      );
    });

    expect(mocks.starRepository).not.toHaveBeenCalled();
    expect(mocks.storeState.addRepository).not.toHaveBeenCalled();
    expect(mocks.notifyResult).toHaveBeenCalledWith({
      title: 'deepLink.notification-title',
      body: 'useRepositoryCardActions.archived-repository-star-restricted',
    });
  });

  it('shows sync-failed toast when forceSyncToBackend rejects after starring', async () => {
    mocks.forceSyncToBackend.mockRejectedValueOnce(new Error('Network offline'));

    renderHook(() => useDesktopDeepLink({ hasHydrated: true }));
    await waitFor(() => expect(mocks.consumePending).toHaveBeenCalled());

    act(() => {
      mocks.emitOpen({
        id: 'dl-sync-fail',
        ok: true,
        action: 'add-repo',
        repositoryFullName: 'owner/repo',
        repoUrl: 'https://github.com/owner/repo',
        star: true,
        receivedAt: '2026-12-08T00:00:00.000Z',
      });
    });

    await waitFor(() => {
      expect(mocks.toast).toHaveBeenCalledWith(
        'deepLink.sync-failed:{"repo":"owner/repo","error":"Network offline"}',
        'warning',
      );
    });

    expect(mocks.starRepository).toHaveBeenCalledTimes(1);
    expect(mocks.storeState.addRepository).toHaveBeenCalledTimes(1);
    expect(mocks.notifyResult).toHaveBeenCalledWith({
      title: 'deepLink.notification-title',
      body: 'deepLink.sync-failed:{"repo":"owner/repo","error":"Network offline"}',
    });
  });

  it('shows desktop window and sign-in-required toast when unauthenticated', async () => {
    mocks.storeState.isAuthenticated = false;
    mocks.storeState.githubToken = '';

    const { result } = renderHook(() => useDesktopDeepLink({ hasHydrated: true }));
    await waitFor(() => expect(mocks.consumePending).toHaveBeenCalled());

    act(() => {
      mocks.emitOpen({
        id: 'dl-unauth',
        ok: true,
        action: 'add-repo',
        repositoryFullName: 'owner/repo',
        repoUrl: 'https://github.com/owner/repo',
        star: false,
        receivedAt: '2026-12-08T00:00:00.000Z',
      });
    });

    expect(mocks.desktopShow).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith('deepLink.sign-in-required', 'error');
    expect(result.current.previewRequest).toBeNull();
    expect(mocks.starRepository).not.toHaveBeenCalled();
  });

  it('shows mapped error toast for invalid deep link events', async () => {
    renderHook(() => useDesktopDeepLink({ hasHydrated: true }));
    await waitFor(() => expect(mocks.consumePending).toHaveBeenCalled());

    act(() => {
      mocks.emitOpen({
        id: 'dl-err',
        ok: false,
        errorCode: 'invalid-repo',
        receivedAt: '2026-12-08T00:00:00.000Z',
      });
    });

    expect(mocks.toast).toHaveBeenCalledWith('deepLink.invalid-repo', 'error');
    expect(mocks.desktopShow).not.toHaveBeenCalled();
    expect(mocks.starRepository).not.toHaveBeenCalled();
  });

  it('sets previewRequest.text for batch-star events with multi-line Markdown content', async () => {
    const markdown = '# Repositories\n- https://github.com/facebook/react\n- https://github.com/vuejs/core';
    const { result } = renderHook(() => useDesktopDeepLink({ hasHydrated: true }));
    await waitFor(() => expect(mocks.consumePending).toHaveBeenCalled());

    act(() => {
      mocks.emitOpen({
        id: 'dl-batch-md',
        ok: true,
        action: 'batch-star',
        content: markdown,
        receivedAt: '2026-12-08T00:00:00.000Z',
      });
    });

    expect(result.current.previewRequest).toEqual({
      id: 'dl-batch-md',
      text: markdown,
    });
    expect(mocks.starRepository).not.toHaveBeenCalled();
  });

  it('shows desktop window and sign-in-required toast for unauthenticated batch-star events', async () => {
    mocks.storeState.isAuthenticated = false;
    mocks.storeState.githubToken = '';

    const { result } = renderHook(() => useDesktopDeepLink({ hasHydrated: true }));
    await waitFor(() => expect(mocks.consumePending).toHaveBeenCalled());

    act(() => {
      mocks.emitOpen({
        id: 'dl-batch-unauth',
        ok: true,
        action: 'batch-star',
        content: 'https://github.com/owner/repo',
        receivedAt: '2026-12-08T00:00:00.000Z',
      });
    });

    expect(mocks.desktopShow).toHaveBeenCalledTimes(1);
    expect(mocks.toast).toHaveBeenCalledWith('deepLink.sign-in-required', 'error');
    expect(result.current.previewRequest).toBeNull();
    expect(mocks.starRepository).not.toHaveBeenCalled();
  });

  it.each(['missing-content', 'invalid-content', 'content-too-large'] as const)(
    'shows error toast for %s deep link error events',
    async (errorCode) => {
      renderHook(() => useDesktopDeepLink({ hasHydrated: true }));
      await waitFor(() => expect(mocks.consumePending).toHaveBeenCalled());

      act(() => {
        mocks.emitOpen({
          id: `dl-${errorCode}`,
          ok: false,
          errorCode,
          receivedAt: '2026-12-08T00:00:00.000Z',
        });
      });

      expect(mocks.toast).toHaveBeenCalledWith(`deepLink.${errorCode}`, 'error');
      expect(mocks.desktopShow).not.toHaveBeenCalled();
      expect(mocks.starRepository).not.toHaveBeenCalled();
    },
  );
});
