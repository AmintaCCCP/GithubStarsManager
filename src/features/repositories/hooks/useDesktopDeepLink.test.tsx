import { StrictMode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repository } from '../../../types';
import type { ClipboardDetectedLinkEvent, DeepLinkEvent } from '../../../services/electronProxy';
import { resetDesktopDeepLinkBufferForTests, useDesktopDeepLink } from './useDesktopDeepLink';

const mocks = vi.hoisted(() => {
  const storeState = {
    isAuthenticated: true,
    githubToken: 'ghp_test_token',
    user: { id: 1001, login: 'alice' } as { id: number; login: string } | null,
    language: 'en',
    repositories: [] as Repository[],
    releaseSubscriptions: new Set<number>(),
    addRepository: vi.fn(),
    toggleReleaseSubscription: vi.fn(),
    setCurrentView: vi.fn(),
    setSelectedCategory: vi.fn(),
    setActiveSmartViewId: vi.fn(),
    setSearchFilters: vi.fn(),
    updateGist: vi.fn(),
  };

  let openListener: ((event: DeepLinkEvent) => void) | null = null;
  let clipboardListener: ((event: ClipboardDetectedLinkEvent) => void) | null = null;
  let activeOpenSubscriptions = 0;

  return {
    storeState,
    resetSubscriptionCounters: () => {
      activeOpenSubscriptions = 0;
    },
    activeOpenSubscriptions: () => activeOpenSubscriptions,
    toast: vi.fn(),
    useOptionalDialog: vi.fn(() => ({ toast: mocks.toast, confirm: vi.fn() })),
    deepLinkIsSupported: vi.fn(() => true),
    consumePending: vi.fn(async () => [] as DeepLinkEvent[]),
    onOpen: vi.fn((listener: (event: DeepLinkEvent) => void) => {
      openListener = listener;
      activeOpenSubscriptions += 1;
      return () => {
        activeOpenSubscriptions -= 1;
        if (openListener === listener) openListener = null;
      };
    }),
    emitOpen(event: DeepLinkEvent) {
      openListener?.(event);
    },
    onClipboardLinkDetected: vi.fn((listener: (event: ClipboardDetectedLinkEvent) => void) => {
      clipboardListener = listener;
      return () => {
        if (clipboardListener === listener) clipboardListener = null;
      };
    }),
    emitClipboardLink(event: ClipboardDetectedLinkEvent) {
      clipboardListener?.(event);
    },
    notifyResult: vi.fn<
      (payload: { title: string; body: string }) => Promise<{ success: boolean }>
    >(async () => ({ success: true })),
    desktopShow: vi.fn(async () => ({ success: true })),
    getRepositoryDetails: vi.fn(),
    isRepositoryStarred: vi.fn(),
    starRepository: vi.fn(),
    getGist: vi.fn(),
    createGist: vi.fn(),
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
    onClipboardLinkDetected: (listener: (event: ClipboardDetectedLinkEvent) => void) =>
      mocks.onClipboardLinkDetected(listener),
  },
}));

vi.mock('../../../services/githubApiFactory', () => ({
  createGitHubApiService: () => ({
    getRepositoryDetails: mocks.getRepositoryDetails,
    isRepositoryStarred: mocks.isRepositoryStarred,
    starRepository: mocks.starRepository,
    getGist: mocks.getGist,
    createGist: mocks.createGist,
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
    resetDesktopDeepLinkBufferForTests();
    mocks.resetSubscriptionCounters();
    mocks.storeState.isAuthenticated = true;
    mocks.storeState.githubToken = 'ghp_test_token';
    mocks.storeState.user = { id: 1001, login: 'alice' };
    mocks.storeState.language = 'en';
    mocks.storeState.repositories = [];
    mocks.storeState.releaseSubscriptions = new Set<number>();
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
    mocks.storeState.repositories = [makeRepoDetail({ starred_at: '2023-05-01T12:00:00.000Z' })];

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
    const markdown =
      '# Repositories\n- https://github.com/facebook/react\n- https://github.com/vuejs/core';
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

  it('preserves queued consumePending deep links across StrictMode effect replay', async () => {
    let resolvePending!: (events: DeepLinkEvent[]) => void;
    mocks.consumePending.mockImplementationOnce(
      () =>
        new Promise<DeepLinkEvent[]>((resolve) => {
          resolvePending = resolve;
        }),
    );

    const startupEvent: DeepLinkEvent = {
      id: 'dl-strict-1',
      ok: true,
      action: 'batch-star',
      content: 'https://github.com/facebook/react',
      receivedAt: '2026-12-08T00:00:00.000Z',
    };

    const { result } = renderHook(() => useDesktopDeepLink({ hasHydrated: true }), {
      wrapper: ({ children }) => <StrictMode>{children}</StrictMode>,
    });

    await act(async () => {
      resolvePending([startupEvent]);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(result.current.previewRequest).toEqual({
        id: 'dl-strict-1',
        text: 'https://github.com/facebook/react',
      });
    });
    expect(mocks.consumePending).toHaveBeenCalledTimes(1);
  });

  it('delivers buffered consumePending links when DeepLinkHost unmounts and remounts before IPC resolves', async () => {
    let resolvePending!: (events: DeepLinkEvent[]) => void;
    mocks.consumePending.mockImplementationOnce(
      () =>
        new Promise<DeepLinkEvent[]>((resolve) => {
          resolvePending = resolve;
        }),
    );

    const startupEvent: DeepLinkEvent = {
      id: 'dl-remount-1',
      ok: true,
      action: 'batch-star',
      content: 'https://github.com/vuejs/core',
      receivedAt: '2026-12-08T00:00:00.000Z',
    };

    const first = renderHook(() => useDesktopDeepLink({ hasHydrated: true }));
    first.unmount();

    await act(async () => {
      resolvePending([startupEvent]);
      await Promise.resolve();
    });

    const second = renderHook(() => useDesktopDeepLink({ hasHydrated: true }));
    await waitFor(() => {
      expect(second.result.current.previewRequest).toEqual({
        id: 'dl-remount-1',
        text: 'https://github.com/vuejs/core',
      });
    });
  });

  it('skips addRepository, sync, toast, and notification if user logs out while starring is in flight', async () => {
    let resolveStar!: () => void;
    mocks.starRepository.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveStar = resolve;
        }),
    );

    renderHook(() => useDesktopDeepLink({ hasHydrated: true }));
    await waitFor(() => expect(mocks.consumePending).toHaveBeenCalled());

    act(() => {
      mocks.emitOpen({
        id: 'dl-logout-midflight',
        ok: true,
        action: 'add-repo',
        repositoryFullName: 'owner/repo',
        repoUrl: 'https://github.com/owner/repo',
        star: true,
        receivedAt: '2026-12-08T00:00:00.000Z',
      });
    });

    await waitFor(() => expect(mocks.starRepository).toHaveBeenCalledTimes(1));

    // Simulate logout before starRepository resolves
    mocks.storeState.isAuthenticated = false;
    mocks.storeState.githubToken = '';
    mocks.storeState.user = null;

    await act(async () => {
      resolveStar();
      await Promise.resolve();
    });

    expect(mocks.storeState.addRepository).not.toHaveBeenCalled();
    expect(mocks.forceSyncToBackend).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(mocks.notifyResult).not.toHaveBeenCalled();
  });

  it('skips addRepository on already-starred branch if account switches or hook unmounts mid-flight', async () => {
    let resolveAlreadyStarred!: (starred: boolean) => void;
    mocks.isRepositoryStarred.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveAlreadyStarred = resolve;
        }),
    );

    const { unmount } = renderHook(() => useDesktopDeepLink({ hasHydrated: true }));
    await waitFor(() => expect(mocks.consumePending).toHaveBeenCalled());

    act(() => {
      mocks.emitOpen({
        id: 'dl-switch-midflight',
        ok: true,
        action: 'add-repo',
        repositoryFullName: 'owner/repo',
        repoUrl: 'https://github.com/owner/repo',
        star: true,
        receivedAt: '2026-12-08T00:00:00.000Z',
      });
    });

    await waitFor(() => expect(mocks.isRepositoryStarred).toHaveBeenCalledTimes(1));

    // Switch account and unmount before resolution
    mocks.storeState.user = { id: 2002, login: 'bob' };
    mocks.storeState.githubToken = 'ghp_bob_token';
    unmount();

    await act(async () => {
      resolveAlreadyStarred(true);
      await Promise.resolve();
    });

    expect(mocks.storeState.addRepository).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(mocks.notifyResult).not.toHaveBeenCalled();
  });

  it('aborts a queued second star=true event if the account switches while the first is in flight', async () => {
    let resolveFirstDetails!: (value: Repository) => void;
    mocks.getRepositoryDetails.mockImplementationOnce(
      () =>
        new Promise<Repository>((resolve) => {
          resolveFirstDetails = resolve;
        }),
    );

    renderHook(() => useDesktopDeepLink({ hasHydrated: true }));
    await waitFor(() => expect(mocks.consumePending).toHaveBeenCalled());

    act(() => {
      mocks.emitOpen({
        id: 'dl-q-1',
        ok: true,
        action: 'add-repo',
        repositoryFullName: 'owner/first',
        repoUrl: 'https://github.com/owner/first',
        star: true,
        receivedAt: '2026-12-08T00:00:00.000Z',
      });
      mocks.emitOpen({
        id: 'dl-q-2',
        ok: true,
        action: 'add-repo',
        repositoryFullName: 'owner/second',
        repoUrl: 'https://github.com/owner/second',
        star: true,
        receivedAt: '2026-12-08T00:00:01.000Z',
      });
    });

    await waitFor(() => expect(mocks.getRepositoryDetails).toHaveBeenCalledTimes(1));

    // Switch to another account before the first finishes and before the second starts
    mocks.storeState.user = { id: 2002, login: 'bob' };
    mocks.storeState.githubToken = 'ghp_bob_token';

    await act(async () => {
      resolveFirstDetails(makeRepoDetail({ id: 1, full_name: 'owner/first', name: 'first' }));
      await Promise.resolve();
      await Promise.resolve();
    });

    // Second queued task must NOT call GitHub API under Alice's bound session after Bob signed in
    expect(mocks.getRepositoryDetails).toHaveBeenCalledTimes(1);
    expect(mocks.starRepository).not.toHaveBeenCalled();
    expect(mocks.storeState.addRepository).not.toHaveBeenCalled();
  });

  it('routes save-snippet to snippetRequest and creates Gist via saveQuickSnippet', async () => {
    mocks.createGist.mockResolvedValue({
      id: 'gist-123',
      description: 'Demo',
      public: false,
      files: { 'demo.ts': { filename: 'demo.ts', content: 'export const n = 1;' } },
    });

    const { result } = renderHook(() => useDesktopDeepLink({ hasHydrated: true }));
    await waitFor(() => expect(mocks.consumePending).toHaveBeenCalled());

    act(() => {
      mocks.emitOpen({
        id: 'dl-snippet-1',
        ok: true,
        action: 'save-snippet',
        gistUrl: null,
        gistId: null,
        title: 'Demo',
        filename: 'demo.ts',
        content: 'export const n = 1;',
        isPublic: false,
        receivedAt: '2026-12-08T00:00:00.000Z',
      });
    });

    expect(result.current.snippetRequest).toMatchObject({
      id: 'dl-snippet-1',
      title: 'Demo',
      filename: 'demo.ts',
      content: 'export const n = 1;',
    });

    await act(async () => {
      const ok = await result.current.saveQuickSnippet({
        description: 'Demo',
        filename: 'demo.ts',
        content: 'export const n = 1;',
        isPublic: false,
      });
      expect(ok).toBe(true);
    });

    expect(mocks.createGist).toHaveBeenCalledTimes(1);
    expect(mocks.storeState.updateGist).toHaveBeenCalledTimes(1);
    expect(mocks.storeState.setCurrentView).toHaveBeenCalledWith('gists');
    expect(result.current.snippetRequest).toBeNull();
  });

  it('routes watch-release for an existing local repository directly to toggleReleaseSubscription', async () => {
    mocks.storeState.repositories = [
      makeRepoDetail({ id: 77, full_name: 'vercel/ai', name: 'ai' }),
    ];

    renderHook(() => useDesktopDeepLink({ hasHydrated: true }));
    await waitFor(() => expect(mocks.consumePending).toHaveBeenCalled());

    act(() => {
      mocks.emitOpen({
        id: 'dl-watch-1',
        ok: true,
        action: 'watch-release',
        repositoryFullName: 'vercel/ai',
        repoUrl: 'https://github.com/vercel/ai',
        receivedAt: '2026-12-08T00:00:00.000Z',
      });
    });

    await waitFor(() =>
      expect(mocks.storeState.toggleReleaseSubscription).toHaveBeenCalledWith(77),
    );
    expect(mocks.forceSyncToBackend).toHaveBeenCalled();
  });

  it('routes open-repo to repositories view with search query when starred, or shows banner when unstarred', async () => {
    mocks.storeState.repositories = [
      makeRepoDetail({ id: 88, full_name: 'vuejs/core', name: 'core' }),
    ];

    const { result } = renderHook(() => useDesktopDeepLink({ hasHydrated: true }));
    await waitFor(() => expect(mocks.consumePending).toHaveBeenCalled());

    act(() => {
      mocks.emitOpen({
        id: 'dl-open-1',
        ok: true,
        action: 'open-repo',
        repositoryFullName: 'vuejs/core',
        repoUrl: 'https://github.com/vuejs/core',
        receivedAt: '2026-12-08T00:00:00.000Z',
      });
    });

    expect(mocks.desktopShow).toHaveBeenCalled();
    expect(mocks.storeState.setCurrentView).toHaveBeenCalledWith('repositories');
    expect(mocks.storeState.setSearchFilters).toHaveBeenCalledWith(
      expect.objectContaining({ query: 'vuejs/core' }),
    );
    expect(result.current.activeBanner).toBeNull();

    act(() => {
      mocks.emitOpen({
        id: 'dl-open-2',
        ok: true,
        action: 'open-repo',
        repositoryFullName: 'sveltejs/svelte',
        repoUrl: 'https://github.com/sveltejs/svelte',
        receivedAt: '2026-12-08T00:00:01.000Z',
      });
    });

    expect(result.current.activeBanner).toMatchObject({
      mode: 'unstarred-repo',
      repositoryFullName: 'sveltejs/svelte',
    });
  });

  it('shows clipboard banner on detection, deduplicates ignored links, and prompts for new links', async () => {
    const { result } = renderHook(() => useDesktopDeepLink({ hasHydrated: true }));
    await waitFor(() => expect(mocks.onClipboardLinkDetected).toHaveBeenCalled());

    const linkEvent: ClipboardDetectedLinkEvent = {
      id: 'cb-1',
      source: 'clipboard',
      kind: 'repo',
      repositoryFullName: 'vercel/ai',
      repoUrl: 'https://github.com/vercel/ai',
      normalizedUrl: 'https://github.com/vercel/ai',
      displayLabel: 'vercel/ai',
      contentHash: 'abc12345',
      detectedAt: '2026-12-08T00:00:00.000Z',
    };

    act(() => {
      mocks.emitClipboardLink(linkEvent);
    });
    expect(result.current.activeBanner?.mode).toBe('clipboard');

    // Ignore and dismiss
    act(() => {
      result.current.dismissBanner();
    });
    expect(result.current.activeBanner).toBeNull();

    // Same link again on next window focus must NOT re-prompt
    act(() => {
      mocks.emitClipboardLink({ ...linkEvent, id: 'cb-2' });
    });
    expect(result.current.activeBanner).toBeNull();

    // A brand new Gist link prompts normally
    act(() => {
      mocks.emitClipboardLink({
        id: 'cb-3',
        source: 'clipboard',
        kind: 'gist',
        gistId: 'aa5a315d61ae9438b18d',
        gistUrl: 'https://gist.github.com/octocat/aa5a315d61ae9438b18d',
        normalizedUrl: 'https://gist.github.com/octocat/aa5a315d61ae9438b18d',
        displayLabel: 'octocat/aa5a315d61ae9438b18d',
        contentHash: 'def67890',
        detectedAt: '2026-12-08T00:00:02.000Z',
      });
    });
    expect(result.current.activeBanner).toMatchObject({
      mode: 'clipboard',
      event: { kind: 'gist', gistId: 'aa5a315d61ae9438b18d' },
    });
  });

  it('returns structured multi-file data and structured error messages from fetchGistForSnippet', async () => {
    mocks.getGist.mockResolvedValueOnce({
      id: 'gist-multi',
      description: 'Multi-file gist',
      public: true,
      files: {
        'a.ts': { filename: 'a.ts', content: 'export const a = 1;', truncated: false },
        'b.ts': { filename: 'b.ts', content: 'export const b = 2;', truncated: false },
      },
    });

    const { result } = renderHook(() => useDesktopDeepLink({ hasHydrated: true }));
    await waitFor(() => expect(mocks.consumePending).toHaveBeenCalled());

    const okResult = await result.current.fetchGistForSnippet('gist-multi');
    expect(okResult).toEqual({
      ok: true,
      description: 'Multi-file gist',
      filename: 'a.ts',
      content: 'export const a = 1;',
      isPublic: true,
      files: [
        { filename: 'a.ts', content: 'export const a = 1;', truncated: false },
        { filename: 'b.ts', content: 'export const b = 2;', truncated: false },
      ],
      totalFiles: 2,
    });

    const { GitHubTokenPermissionError } = await import('../../../services/githubApi');
    mocks.getGist.mockRejectedValueOnce(new GitHubTokenPermissionError());

    const permResult = await result.current.fetchGistForSnippet('gist-secret');
    expect(permResult).toEqual({
      ok: false,
      errorCode: 'permission',
      errorMessage: 'quickSnippetError.token-permission-error',
      errorKey: 'quickSnippetError.token-permission-error',
    });

    mocks.getGist.mockRejectedValueOnce(Object.assign(new Error('Not Found'), { status: 404 }));
    const notFoundResult = await result.current.fetchGistForSnippet('gist-missing');
    expect(notFoundResult).toEqual({
      ok: false,
      errorCode: 'not-found',
      errorMessage: 'quickSnippetError.not-found',
      errorKey: 'quickSnippetError.not-found',
    });
  });

  it('reports Gist permission error instead of Star permission error when createGist fails with 403', async () => {
    const { GitHubTokenPermissionError } = await import('../../../services/githubApi');
    mocks.createGist.mockRejectedValueOnce(new GitHubTokenPermissionError());

    const { result } = renderHook(() => useDesktopDeepLink({ hasHydrated: true }));
    await waitFor(() => expect(mocks.consumePending).toHaveBeenCalled());

    let saved = true;
    await act(async () => {
      saved = await result.current.saveQuickSnippet({
        description: 'Demo',
        filename: 'demo.ts',
        content: 'export const x = 1;',
        isPublic: false,
      });
    });

    expect(saved).toBe(false);
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.stringContaining('quickSnippetError.token-permission-error'),
      'error',
    );
    expect(mocks.toast).not.toHaveBeenCalledWith(
      expect.stringContaining('batchStar.token-permission-error'),
      'error',
    );
  });

  it('computes repoContext (isStarred and isSubscribed) for clipboard repo banners', async () => {
    mocks.storeState.repositories = [
      {
        id: 42,
        full_name: 'vercel/next.js',
        html_url: 'https://github.com/vercel/next.js',
      } as Repository,
    ];
    mocks.storeState.releaseSubscriptions = new Set<number>([42]);

    const { result, rerender } = renderHook(() => useDesktopDeepLink({ hasHydrated: true }));
    await waitFor(() => expect(mocks.consumePending).toHaveBeenCalled());

    act(() => {
      mocks.emitClipboardLink({
        id: 'cb-ctx-1',
        source: 'clipboard',
        kind: 'repo',
        repositoryFullName: 'vercel/next.js',
        repoUrl: 'https://github.com/vercel/next.js',
        normalizedUrl: 'https://github.com/vercel/next.js/releases',
        displayLabel: 'vercel/next.js/releases',
        contentHash: 'hash-ctx-1',
        isReleaseUrl: true,
        detectedAt: '2026-06-01T00:00:00.000Z',
      });
    });

    expect(result.current.activeBanner).toMatchObject({
      mode: 'clipboard',
      repoContext: { isStarred: true, isSubscribed: true },
    });

    // Unsubscribing reactively updates repoContext
    mocks.storeState.releaseSubscriptions = new Set<number>();
    rerender();
    expect(result.current.activeBanner).toMatchObject({
      mode: 'clipboard',
      repoContext: { isStarred: true, isSubscribed: false },
    });
  });

  it('treats tombstoned (missing_remote / local_archived_unstarred) repositories as unstarred', async () => {
    mocks.storeState.repositories = [
      {
        id: 7,
        full_name: 'microsoft/vscode',
        html_url: 'https://github.com/microsoft/vscode',
        star_status: 'local_archived_unstarred',
      } as Repository,
    ];

    const { result } = renderHook(() => useDesktopDeepLink({ hasHydrated: true }));
    await waitFor(() => expect(mocks.consumePending).toHaveBeenCalled());

    act(() => {
      mocks.emitClipboardLink({
        id: 'cb-tombstone-1',
        source: 'clipboard',
        kind: 'repo',
        repositoryFullName: 'microsoft/vscode',
        repoUrl: 'https://github.com/microsoft/vscode',
        normalizedUrl: 'https://github.com/microsoft/vscode',
        displayLabel: 'microsoft/vscode',
        contentHash: 'hash-tombstone-1',
        detectedAt: '2026-06-01T00:00:00.000Z',
      });
    });

    expect(result.current.activeBanner).toMatchObject({
      mode: 'clipboard',
      repoContext: { isStarred: false, isSubscribed: false },
    });
  });

  it('does not stack IPC listeners while the login screen and app shell overlap', async () => {
    const first = renderHook(() => useDesktopDeepLink({ hasHydrated: true }));
    await waitFor(() => expect(mocks.consumePending).toHaveBeenCalled());

    // App shell mounts before the login screen unmounts, so both are subscribed for a moment.
    renderHook(() => useDesktopDeepLink({ hasHydrated: true }));
    expect(mocks.activeOpenSubscriptions()).toBe(2);
    expect(mocks.onOpen).toHaveBeenCalledTimes(2);

    await act(async () => {
      first.unmount();
    });

    // The outgoing host tears its listener down, leaving exactly one live subscription.
    expect(mocks.activeOpenSubscriptions()).toBe(1);
  });

  it('clears activeBanner, dialogs, and clipboard dedupe cache on logout and account switch', async () => {
    const { result, rerender } = renderHook(() => useDesktopDeepLink({ hasHydrated: true }));
    await waitFor(() => expect(mocks.consumePending).toHaveBeenCalled());

    const sampleEvent: ClipboardDetectedLinkEvent = {
      id: 'cb-iso-1',
      source: 'clipboard',
      kind: 'repo',
      repositoryFullName: 'facebook/react',
      repoUrl: 'https://github.com/facebook/react',
      normalizedUrl: 'https://github.com/facebook/react',
      displayLabel: 'facebook/react',
      contentHash: 'hash-iso-1',
      detectedAt: '2026-06-01T00:00:00.000Z',
    };

    act(() => {
      mocks.emitClipboardLink(sampleEvent);
    });
    expect(result.current.activeBanner).not.toBeNull();

    // Dismissing marks URL ignored for current account
    act(() => {
      result.current.dismissBanner();
    });
    expect(result.current.activeBanner).toBeNull();

    // Re-emitting same clipboard link for same account is deduped
    act(() => {
      mocks.emitClipboardLink(sampleEvent);
    });
    expect(result.current.activeBanner).toBeNull();

    // Emit another banner then log out -> immediately cleared
    act(() => {
      mocks.emitClipboardLink({
        ...sampleEvent,
        id: 'cb-iso-2',
        repositoryFullName: 'vitejs/vite',
        repoUrl: 'https://github.com/vitejs/vite',
        normalizedUrl: 'https://github.com/vitejs/vite',
        displayLabel: 'vitejs/vite',
        contentHash: 'hash-iso-2',
      });
    });
    expect(result.current.activeBanner).not.toBeNull();

    mocks.storeState.isAuthenticated = false;
    mocks.storeState.githubToken = '';
    mocks.storeState.user = null;
    rerender();
    expect(result.current.activeBanner).toBeNull();

    // Sign in as a different account -> old dedupe cache is cleared so sampleEvent can prompt again
    mocks.storeState.isAuthenticated = true;
    mocks.storeState.githubToken = 'ghp_second_account_token';
    mocks.storeState.user = { id: 2002, login: 'bob' };
    rerender();

    act(() => {
      mocks.emitClipboardLink(sampleEvent);
    });
    expect(result.current.activeBanner).toMatchObject({
      mode: 'clipboard',
      event: { repositoryFullName: 'facebook/react' },
    });
  });
});
