import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('../../../store/useAppStore');

import { useReleaseTimelineActions } from './useReleaseTimelineActions';
import { useAppStore } from '../../../store/useAppStore';
import { emptyAccountWorkspace } from '../../../store/helpers/accountWorkspace';
import { forceSyncToBackend } from '../../../services/autoSync';
import { createGitHubApiService } from '../../../services/githubApiFactory';
import type {
  GitHubUser,
  Release,
  ReleaseAsset,
  Repository,
  SimilarViewState,
} from '../../../types';
import {
  CUSTOM_RELEASE_SOURCE_ID,
  STARRED_RELEASE_SOURCE_ID,
  WATCH_CUSTOM_RELEASE_SOURCE_ID,
  createCustomReleaseRepository,
} from '../../../utils/releaseSources';

const dialogMocks = vi.hoisted(() => ({
  toast: vi.fn(),
  confirm: vi.fn(),
}));

const githubApiMocks = vi.hoisted(() => ({
  getMultipleRepositoryReleases: vi.fn(),
}));

vi.mock('../../../hooks/useDialog', () => ({
  useDialog: () => dialogMocks,
}));

vi.mock('../../../services/autoSync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../services/autoSync')>();
  return {
    ...actual,
    forceSyncToBackend: vi.fn(),
  };
});

vi.mock('../../../services/githubApiFactory', () => ({
  createGitHubApiService: vi.fn(() => githubApiMocks),
}));

const backendMocks = vi.hoisted(() => ({
  markAllReleasesAsRead: vi.fn().mockResolvedValue(undefined),
  updateReleasesReadStatus: vi.fn().mockResolvedValue({ status: 'ok', missingIds: [] }),
  updateReleaseReadStatus: vi.fn().mockResolvedValue(true),
  syncReleases: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../services/backendAdapter', () => ({
  backend: backendMocks,
}));

beforeAll(async () => {
  const { indexedDBStorage } = await vi.importActual<
    typeof import('../../../services/indexedDbStorage')
  >('../../../services/indexedDbStorage');
  window.localStorage?.removeItem?.('github-stars-manager');
  await indexedDBStorage.removeItem('github-stars-manager');
});

const makeRepo = (
  id: number,
  name: string,
  fullName = `owner/${name}`,
  overrides: Partial<Repository> = {},
): Repository => ({
  id,
  name,
  full_name: fullName,
  description: `${name} description`,
  html_url: `https://github.com/${fullName}`,
  stargazers_count: 10,
  forks_count: 1,
  forks: 1,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-08-01T00:00:00.000Z',
  pushed_at: '2026-08-01T00:00:00.000Z',
  topics: [],
  owner: { login: fullName.split('/')[0], avatar_url: 'https://github.com/owner.png' },
  ...overrides,
});

const makeUser = (id: number, login: string): GitHubUser => ({
  id,
  login,
  avatar_url: `https://github.com/${login}.png`,
  name: login,
  email: null,
});

const makeAsset = (overrides: Partial<ReleaseAsset> = {}): ReleaseAsset => ({
  id: 10,
  name: 'bundle.zip',
  size: 100,
  download_count: 1,
  browser_download_url: 'https://example.com/bundle.zip',
  content_type: 'application/zip',
  created_at: '2026-08-20T00:00:00.000Z',
  updated_at: '2026-08-20T00:00:00.000Z',
  ...overrides,
});

const makeRelease = (
  id: number,
  repo: Pick<Repository, 'id' | 'full_name' | 'name'>,
  overrides: Partial<Release> = {},
): Release => ({
  id,
  tag_name: `v${id}.0.0`,
  name: `Release ${id}`,
  body: null,
  published_at: '2026-08-20T00:00:00.000Z',
  html_url: `https://github.com/${repo.full_name}/releases/tag/v${id}.0.0`,
  prerelease: false,
  repository: {
    id: repo.id,
    full_name: repo.full_name,
    name: repo.name,
  },
  assets: [],
  ...overrides,
});

describe('useReleaseTimelineActions scoped unsubscribe rollback', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const initial = useAppStore.getInitialState();
    useAppStore.setState({
      ...initial,
      language: 'zh',
      githubToken: 'token',
      repositories: [],
      searchResults: [],
      similarView: null,
      releases: [],
      releaseSubscriptions: new Set(),
      readReleases: new Set(),
      releaseExpandedRepositories: new Set(),
      releaseSourceSettings: {
        enabledSourceIds: [
          STARRED_RELEASE_SOURCE_ID,
          WATCH_CUSTOM_RELEASE_SOURCE_ID,
          CUSTOM_RELEASE_SOURCE_ID,
        ],
        watchCustomReleaseRepos: [],
        customReleaseRepos: [],
      },
    });
  });

  it('scopes handleUnsubscribeReleaseSource rollback across repositories, searchResults, similarView, sources, and releases while keeping concurrent updates', async () => {
    const alpha = makeRepo(1, 'alpha', 'owner/alpha', {
      subscribed_to_releases: true,
      description: 'alpha-desc',
    });
    const beta = makeRepo(2, 'beta', 'owner/beta', {
      subscribed_to_releases: false,
      description: 'beta-desc',
    });
    const gamma = makeRepo(3, 'gamma', 'owner/gamma', {
      subscribed_to_releases: true,
      description: 'gamma-desc',
    });

    const watchFirst = createCustomReleaseRepository(
      'owner/watch-first',
      WATCH_CUSTOM_RELEASE_SOURCE_ID,
    )!;
    const alphaWatch = createCustomReleaseRepository(
      'owner/alpha',
      WATCH_CUSTOM_RELEASE_SOURCE_ID,
    )!;
    const customFirst = createCustomReleaseRepository(
      'owner/custom-first',
      CUSTOM_RELEASE_SOURCE_ID,
    )!;
    const alphaCustom = createCustomReleaseRepository('owner/alpha', CUSTOM_RELEASE_SOURCE_ID)!;
    const concurrentCustom = createCustomReleaseRepository(
      'owner/gamma',
      CUSTOM_RELEASE_SOURCE_ID,
    )!;

    const alphaRelease = makeRelease(101, alpha);
    const gammaRelease = makeRelease(999, gamma);

    const similarView: SimilarViewState = {
      active: true,
      anchorRepoFullName: 'owner/anchor',
      anchorRepoName: 'anchor',
      similarResults: [alpha, beta],
      originalSearchResults: [alpha, beta],
      originalSearchFilters: useAppStore.getState().searchFilters,
    };

    useAppStore.setState({
      repositories: [alpha, beta],
      searchResults: [alpha, beta],
      similarView,
      releaseSubscriptions: new Set([alpha.id]),
      releases: [alphaRelease],
      readReleases: new Set([alphaRelease.id]),
      releaseExpandedRepositories: new Set([alpha.id]),
      releaseSourceSettings: {
        enabledSourceIds: [
          STARRED_RELEASE_SOURCE_ID,
          WATCH_CUSTOM_RELEASE_SOURCE_ID,
          CUSTOM_RELEASE_SOURCE_ID,
        ],
        watchCustomReleaseRepos: [watchFirst, alphaWatch],
        customReleaseRepos: [customFirst, alphaCustom],
      },
    });

    let rejectSync!: (err: Error) => void;
    vi.mocked(forceSyncToBackend).mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectSync = reject;
        }),
    );

    const { result } = renderHook(() => useReleaseTimelineActions());

    let pending!: Promise<boolean>;
    act(() => {
      pending = result.current.handleUnsubscribeReleaseSource(alpha, [
        STARRED_RELEASE_SOURCE_ID,
        WATCH_CUSTOM_RELEASE_SOURCE_ID,
        CUSTOM_RELEASE_SOURCE_ID,
      ]);
    });

    await waitFor(() => expect(forceSyncToBackend).toHaveBeenCalledWith({ reportFailures: true }));

    // Concurrent updates while sync is in-flight
    act(() => {
      useAppStore.getState().addReleases([gammaRelease]);
      useAppStore.getState().markReleaseAsRead(gammaRelease.id);
      useAppStore.getState().toggleReleaseExpandedRepository(gamma.id);
      useAppStore.getState().toggleReleaseSubscription(gamma.id);
      useAppStore.getState().addReleaseSourceRepository(CUSTOM_RELEASE_SOURCE_ID, concurrentCustom);
      useAppStore.getState().updateRepository({
        ...alpha,
        subscribed_to_releases: false,
        description: 'alpha-updated-in-flight',
      });
      useAppStore.getState().updateRepository({ ...beta, subscribed_to_releases: true });
    });

    rejectSync(new Error('sync failed'));
    const ok = await act(async () => pending);
    expect(ok).toBe(false);

    const state = useAppStore.getState();
    const restoredAlpha = state.repositories.find((r) => r.id === alpha.id);
    expect(restoredAlpha?.subscribed_to_releases).toBe(true);
    expect(restoredAlpha?.description).toBe('alpha-updated-in-flight');
    expect(state.repositories.find((r) => r.id === beta.id)?.subscribed_to_releases).toBe(true);
    expect(state.searchResults.find((r) => r.id === alpha.id)?.subscribed_to_releases).toBe(true);
    expect(state.searchResults.find((r) => r.id === alpha.id)?.description).toBe(
      'alpha-updated-in-flight',
    );
    expect(
      state.similarView?.similarResults.find((r) => r.id === alpha.id)?.subscribed_to_releases,
    ).toBe(true);
    expect(
      state.similarView?.similarResults.find((r) => r.id === beta.id)?.subscribed_to_releases,
    ).toBe(true);

    expect(state.releaseSubscriptions.has(alpha.id)).toBe(true);
    expect(state.releaseSubscriptions.has(gamma.id)).toBe(true);

    expect(
      state.releaseSourceSettings.watchCustomReleaseRepos.find((r) => r.full_name === 'owner/alpha')
        ?.release_hidden,
    ).toBeUndefined();
    expect(state.releaseSourceSettings.customReleaseRepos.map((r) => r.full_name)).toEqual([
      'owner/custom-first',
      'owner/alpha',
      'owner/gamma',
    ]);

    expect(state.releases.map((r) => r.id)).toEqual([gammaRelease.id, alphaRelease.id]);
    expect(state.readReleases.has(alphaRelease.id)).toBe(true);
    expect(state.readReleases.has(gammaRelease.id)).toBe(true);
    expect(state.releaseExpandedRepositories.has(alpha.id)).toBe(true);
    expect(state.releaseExpandedRepositories.has(gamma.id)).toBe(true);
  });

  it('captures pre-mutation state after confirm in handleUnsubscribeRelease and restores removed entries at original indices on sync failure', async () => {
    const alpha = makeRepo(1, 'alpha', 'owner/alpha', {
      subscribed_to_releases: true,
      description: 'before-confirm',
    });
    const gamma = makeRepo(3, 'gamma', 'owner/gamma', { subscribed_to_releases: true });
    const watchFirst = createCustomReleaseRepository(
      'owner/watch-first',
      WATCH_CUSTOM_RELEASE_SOURCE_ID,
    )!;
    const alphaWatch = createCustomReleaseRepository(
      'owner/alpha',
      WATCH_CUSTOM_RELEASE_SOURCE_ID,
    )!;
    const customFirst = createCustomReleaseRepository(
      'owner/custom-first',
      CUSTOM_RELEASE_SOURCE_ID,
    )!;
    const alphaCustom = createCustomReleaseRepository('owner/alpha', CUSTOM_RELEASE_SOURCE_ID)!;
    const concurrentCustom = createCustomReleaseRepository(
      'owner/delta',
      CUSTOM_RELEASE_SOURCE_ID,
    )!;

    const alphaRelease = makeRelease(201, alpha);
    const gammaRelease = makeRelease(888, gamma);

    useAppStore.setState({
      repositories: [alpha],
      searchResults: [alpha],
      releaseSubscriptions: new Set([alpha.id]),
      releases: [alphaRelease],
      readReleases: new Set([alphaRelease.id]),
      releaseExpandedRepositories: new Set([alpha.id]),
      releaseSourceSettings: {
        enabledSourceIds: [
          STARRED_RELEASE_SOURCE_ID,
          WATCH_CUSTOM_RELEASE_SOURCE_ID,
          CUSTOM_RELEASE_SOURCE_ID,
        ],
        watchCustomReleaseRepos: [watchFirst, alphaWatch],
        customReleaseRepos: [customFirst, alphaCustom],
      },
    });

    let resolveConfirm!: (value: boolean) => void;
    dialogMocks.confirm.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveConfirm = resolve;
        }),
    );

    let rejectSync!: (err: Error) => void;
    vi.mocked(forceSyncToBackend).mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectSync = reject;
        }),
    );

    const { result } = renderHook(() => useReleaseTimelineActions());

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.handleUnsubscribeRelease(alpha.id);
    });

    await waitFor(() => expect(dialogMocks.confirm).toHaveBeenCalledTimes(1));

    // Mutate repository metadata while confirm dialog is open
    act(() => {
      useAppStore.getState().updateRepository({ ...alpha, description: 'updated-during-confirm' });
    });

    resolveConfirm(true);
    await waitFor(() => expect(forceSyncToBackend).toHaveBeenCalledWith({ reportFailures: true }));

    // Mutate unrelated store slices while forceSyncToBackend is in-flight
    act(() => {
      useAppStore.getState().addReleases([gammaRelease]);
      useAppStore.getState().markReleaseAsRead(gammaRelease.id);
      useAppStore.getState().toggleReleaseExpandedRepository(gamma.id);
      useAppStore.getState().toggleReleaseSubscription(gamma.id);
      useAppStore.getState().addReleaseSourceRepository(CUSTOM_RELEASE_SOURCE_ID, concurrentCustom);
    });

    rejectSync(new Error('network down'));
    await act(async () => pending);

    const state = useAppStore.getState();
    const restoredAlpha = state.repositories.find((r) => r.id === alpha.id);
    expect(restoredAlpha?.subscribed_to_releases).toBe(true);
    expect(restoredAlpha?.description).toBe('updated-during-confirm');
    expect(state.releaseSubscriptions.has(alpha.id)).toBe(true);
    expect(state.releaseSubscriptions.has(gamma.id)).toBe(true);

    expect(state.releaseSourceSettings.watchCustomReleaseRepos.map((r) => r.full_name)).toEqual([
      'owner/watch-first',
      'owner/alpha',
    ]);
    expect(state.releaseSourceSettings.customReleaseRepos.map((r) => r.full_name)).toEqual([
      'owner/custom-first',
      'owner/alpha',
      'owner/delta',
    ]);

    expect(state.releases.map((r) => r.id)).toEqual([gammaRelease.id, alphaRelease.id]);
    expect(state.readReleases.has(alphaRelease.id)).toBe(true);
    expect(state.readReleases.has(gammaRelease.id)).toBe(true);
    expect(state.releaseExpandedRepositories.has(alpha.id)).toBe(true);
    expect(state.releaseExpandedRepositories.has(gamma.id)).toBe(true);
  });

  it('does not duplicate a concurrently re-added release ID during rollback and still restores read state', async () => {
    const alpha = makeRepo(1, 'alpha', 'owner/alpha', { subscribed_to_releases: true });
    const alphaRelease = makeRelease(301, alpha);

    useAppStore.setState({
      repositories: [alpha],
      searchResults: [alpha],
      releaseSubscriptions: new Set([alpha.id]),
      releases: [alphaRelease],
      readReleases: new Set([alphaRelease.id]),
      releaseExpandedRepositories: new Set([alpha.id]),
    });

    let rejectSync!: (err: Error) => void;
    vi.mocked(forceSyncToBackend).mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectSync = reject;
        }),
    );

    const { result } = renderHook(() => useReleaseTimelineActions());

    let pending!: Promise<boolean>;
    act(() => {
      pending = result.current.handleUnsubscribeReleaseSource(alpha, [STARRED_RELEASE_SOURCE_ID]);
    });

    await waitFor(() => expect(forceSyncToBackend).toHaveBeenCalledTimes(1));

    const clearedState = useAppStore.getState();
    expect(clearedState.releases).toEqual([]);
    expect(clearedState.readReleases.has(alphaRelease.id)).toBe(false);
    expect(clearedState.releaseExpandedRepositories.has(alpha.id)).toBe(false);

    // Concurrent refresh re-inserts the same release ID before sync rejects
    act(() => {
      useAppStore.getState().addReleases([alphaRelease]);
    });

    rejectSync(new Error('network error'));
    const ok = await act(async () => pending);
    expect(ok).toBe(false);

    const state = useAppStore.getState();
    expect(state.releases.filter((r) => r.id === alphaRelease.id)).toHaveLength(1);
    expect(state.readReleases.has(alphaRelease.id)).toBe(true);
    expect(state.releaseExpandedRepositories.has(alpha.id)).toBe(true);
  });

  it('does not re-insert a Watch entry removed by concurrent Watch sync when hide rollback runs', async () => {
    const alpha = makeRepo(1, 'alpha', 'owner/alpha', { subscribed_to_releases: false });
    const watchFirst = createCustomReleaseRepository(
      'owner/watch-first',
      WATCH_CUSTOM_RELEASE_SOURCE_ID,
    )!;
    const alphaWatch = createCustomReleaseRepository(
      'owner/alpha',
      WATCH_CUSTOM_RELEASE_SOURCE_ID,
    )!;
    const alphaRelease = makeRelease(401, alpha);

    useAppStore.setState({
      releases: [alphaRelease],
      releaseSourceSettings: {
        enabledSourceIds: [
          STARRED_RELEASE_SOURCE_ID,
          WATCH_CUSTOM_RELEASE_SOURCE_ID,
          CUSTOM_RELEASE_SOURCE_ID,
        ],
        watchCustomReleaseRepos: [watchFirst, alphaWatch],
        customReleaseRepos: [],
      },
    });

    let rejectSync!: (err: Error) => void;
    vi.mocked(forceSyncToBackend).mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectSync = reject;
        }),
    );

    const { result } = renderHook(() => useReleaseTimelineActions());

    let pending!: Promise<boolean>;
    act(() => {
      pending = result.current.handleUnsubscribeReleaseSource(alpha, [
        WATCH_CUSTOM_RELEASE_SOURCE_ID,
      ]);
    });

    await waitFor(() => expect(forceSyncToBackend).toHaveBeenCalledTimes(1));
    expect(
      useAppStore
        .getState()
        .releaseSourceSettings.watchCustomReleaseRepos.find((r) => r.full_name === 'owner/alpha')
        ?.release_hidden,
    ).toBe(true);

    // Concurrent Watch sync drops owner/alpha from the Watch list
    act(() => {
      useAppStore
        .getState()
        .setReleaseSourceRepositories(WATCH_CUSTOM_RELEASE_SOURCE_ID, [watchFirst]);
    });

    rejectSync(new Error('sync failed'));
    const ok = await act(async () => pending);
    expect(ok).toBe(false);

    expect(
      useAppStore.getState().releaseSourceSettings.watchCustomReleaseRepos.map((r) => r.full_name),
    ).toEqual(['owner/watch-first']);
  });

  it('does not restore stale read state onto a concurrently refreshed release with updated assets or body', async () => {
    const alpha = makeRepo(1, 'alpha', 'owner/alpha', { subscribed_to_releases: true });
    const originalAssetRelease = makeRelease(501, alpha, {
      body: 'initial notes',
      assets: [makeAsset()],
    });
    const originalBodyRelease = makeRelease(502, alpha, { body: 'old body' });

    useAppStore.setState({
      repositories: [alpha],
      searchResults: [alpha],
      releaseSubscriptions: new Set([alpha.id]),
      releases: [originalAssetRelease, originalBodyRelease],
      readReleases: new Set([originalAssetRelease.id, originalBodyRelease.id]),
      releaseExpandedRepositories: new Set([alpha.id]),
    });

    let rejectSync!: (err: Error) => void;
    vi.mocked(forceSyncToBackend).mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectSync = reject;
        }),
    );

    const { result } = renderHook(() => useReleaseTimelineActions());

    let pending!: Promise<boolean>;
    act(() => {
      pending = result.current.handleUnsubscribeReleaseSource(alpha, [STARRED_RELEASE_SOURCE_ID]);
    });

    await waitFor(() => expect(forceSyncToBackend).toHaveBeenCalledTimes(1));

    const updatedAssetRelease = makeRelease(501, alpha, {
      body: 'initial notes',
      assets: [
        makeAsset({
          size: 256,
          updated_at: '2026-08-21T00:00:00.000Z',
        }),
      ],
    });
    const updatedBodyRelease = makeRelease(502, alpha, { body: 'updated release notes' });

    act(() => {
      useAppStore.getState().addReleases([updatedAssetRelease, updatedBodyRelease]);
    });

    rejectSync(new Error('network error'));
    const ok = await act(async () => pending);
    expect(ok).toBe(false);

    const state = useAppStore.getState();
    expect(state.releases.map((r) => r.id)).toEqual([501, 502]);
    expect(state.readReleases.has(501)).toBe(false);
    expect(state.readReleases.has(502)).toBe(false);
  });

  it('filters out releases from repositories unsubscribed while handleRefresh is in-flight', async () => {
    const alpha = makeRepo(1, 'alpha', 'owner/alpha', { subscribed_to_releases: true });
    const beta = makeRepo(2, 'beta', 'owner/beta', { subscribed_to_releases: true });
    const alphaExisting = makeRelease(601, alpha, { body: 'alpha-v1' });
    const betaExisting = makeRelease(602, beta, { body: 'beta-v1' });
    const alphaNew = makeRelease(603, alpha, { body: 'alpha-v2' });
    const betaNew = makeRelease(604, beta, { body: 'beta-v2' });
    const alphaUpdated = makeRelease(601, alpha, { body: 'alpha-v1-edited' });
    const betaUpdated = makeRelease(602, beta, { body: 'beta-v1-edited' });

    useAppStore.setState({
      githubToken: 'token',
      repositories: [alpha, beta],
      searchResults: [alpha, beta],
      releaseSubscriptions: new Set([alpha.id, beta.id]),
      releases: [alphaExisting, betaExisting],
      readReleases: new Set([alphaExisting.id, betaExisting.id]),
    });

    let resolveFetch!: (value: {
      releases: Release[];
      latestReleases: Release[];
      failedRepos: Array<{ repoId: number; full_name: string; error: string }>;
    }) => void;
    githubApiMocks.getMultipleRepositoryReleases.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
    );

    const { result } = renderHook(() => useReleaseTimelineActions());

    let refreshPromise!: Promise<void>;
    act(() => {
      refreshPromise = result.current.handleRefresh();
    });

    await waitFor(() => expect(createGitHubApiService).toHaveBeenCalledWith('token'));
    await waitFor(() =>
      expect(githubApiMocks.getMultipleRepositoryReleases).toHaveBeenCalledTimes(1),
    );

    // Unsubscribe alpha while refresh request is still in-flight
    act(() => {
      useAppStore.getState().updateRepository({ ...alpha, subscribed_to_releases: false });
      useAppStore.getState().batchUnsubscribeReleases([alpha.id]);
      useAppStore.getState().removeReleasesByRepoFullName(alpha.full_name);
    });

    resolveFetch({
      releases: [alphaNew, betaNew],
      latestReleases: [alphaUpdated, betaUpdated],
      failedRepos: [],
    });

    await act(async () => refreshPromise);

    const state = useAppStore.getState();
    expect(state.repositories.find((r) => r.id === alpha.id)?.subscribed_to_releases).toBe(false);
    expect(state.releases.map((r) => r.id)).toEqual([betaExisting.id, betaNew.id]);
    expect(state.releases.find((r) => r.id === betaExisting.id)?.body).toBe('beta-v1-edited');
    expect(state.releases.some((r) => r.repository.id === alpha.id)).toBe(false);
  });

  it('rolls back into the origin account parked workspace when user logs out or switches accounts during pending sync', async () => {
    const userA = makeUser(101, 'alice');
    const userB = makeUser(202, 'bob');
    const alpha = makeRepo(1, 'alpha', 'owner/alpha', { subscribed_to_releases: true });
    const beta = makeRepo(2, 'beta', 'owner/beta', { subscribed_to_releases: true });
    const alphaWatch = createCustomReleaseRepository(
      'owner/alpha',
      WATCH_CUSTOM_RELEASE_SOURCE_ID,
    )!;
    const alphaRelease = makeRelease(701, alpha);
    const betaRelease = makeRelease(702, beta);

    useAppStore.setState({
      user: userA,
      isAuthenticated: true,
      githubToken: 'token-a',
      repositories: [alpha],
      searchResults: [alpha],
      releaseSubscriptions: new Set([alpha.id]),
      releases: [alphaRelease],
      readReleases: new Set([alphaRelease.id]),
      releaseExpandedRepositories: new Set([alpha.id]),
      releaseSourceSettings: {
        enabledSourceIds: [
          STARRED_RELEASE_SOURCE_ID,
          WATCH_CUSTOM_RELEASE_SOURCE_ID,
          CUSTOM_RELEASE_SOURCE_ID,
        ],
        watchCustomReleaseRepos: [alphaWatch],
        customReleaseRepos: [],
      },
      accountWorkspaces: {
        '202': {
          ...emptyAccountWorkspace(),
          repositories: [beta],
          releases: [betaRelease],
          releaseSubscriptions: [beta.id],
          readReleases: [betaRelease.id],
        },
      },
    });

    let rejectSync!: (err: Error) => void;
    vi.mocked(forceSyncToBackend).mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectSync = reject;
        }),
    );

    const { result } = renderHook(() => useReleaseTimelineActions());

    let pending!: Promise<boolean>;
    act(() => {
      pending = result.current.handleUnsubscribeReleaseSource(alpha, [
        STARRED_RELEASE_SOURCE_ID,
        WATCH_CUSTOM_RELEASE_SOURCE_ID,
      ]);
    });

    await waitFor(() => expect(forceSyncToBackend).toHaveBeenCalledTimes(1));

    // User logs out of Account A and signs into Account B while sync is in-flight
    act(() => {
      useAppStore.getState().logout();
      useAppStore.getState().setUser(userB);
    });

    rejectSync(new Error('sync failed after switch'));
    const ok = await act(async () => pending);
    expect(ok).toBe(false);

    const state = useAppStore.getState();
    // Live workspace (Account B) must remain untouched
    expect(state.user?.id).toBe(userB.id);
    expect(state.repositories.map((r) => r.id)).toEqual([beta.id]);
    expect(state.releases.map((r) => r.id)).toEqual([betaRelease.id]);
    expect(Array.from(state.releaseSubscriptions)).toEqual([beta.id]);
    expect(Array.from(state.readReleases)).toEqual([betaRelease.id]);
    expect(dialogMocks.toast).not.toHaveBeenCalled();

    // Account A's parked workspace receives the scoped rollback cleanly
    const parkedA = state.accountWorkspaces['101'];
    expect(parkedA).toBeDefined();
    expect(parkedA.repositories.find((r) => r.id === alpha.id)?.subscribed_to_releases).toBe(true);
    expect(parkedA.releaseSubscriptions).toEqual([alpha.id]);
    expect(
      parkedA.releaseSourceSettings.watchCustomReleaseRepos.find(
        (r) => r.full_name === 'owner/alpha',
      )?.release_hidden,
    ).toBeUndefined();
    expect(parkedA.releases.map((r) => r.id)).toEqual([alphaRelease.id]);
    expect(parkedA.readReleases).toEqual([alphaRelease.id]);
  });

  it('aborts handleUnsubscribeRelease without mutating new workspace if account changes while confirm dialog is open', async () => {
    const userA = makeUser(101, 'alice');
    const userB = makeUser(202, 'bob');
    const alpha = makeRepo(1, 'alpha', 'owner/alpha', { subscribed_to_releases: true });
    const beta = makeRepo(2, 'beta', 'owner/beta', { subscribed_to_releases: true });
    const alphaRelease = makeRelease(801, alpha);

    useAppStore.setState({
      user: userA,
      isAuthenticated: true,
      githubToken: 'token-a',
      repositories: [alpha],
      searchResults: [alpha],
      releaseSubscriptions: new Set([alpha.id]),
      releases: [alphaRelease],
      readReleases: new Set([alphaRelease.id]),
      accountWorkspaces: {
        '202': {
          ...emptyAccountWorkspace(),
          repositories: [beta],
          releaseSubscriptions: [beta.id],
        },
      },
    });

    let resolveConfirm!: (value: boolean) => void;
    dialogMocks.confirm.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveConfirm = resolve;
        }),
    );

    const { result } = renderHook(() => useReleaseTimelineActions());

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.handleUnsubscribeRelease(alpha.id);
    });

    await waitFor(() => expect(dialogMocks.confirm).toHaveBeenCalledTimes(1));

    act(() => {
      useAppStore.getState().logout();
      useAppStore.getState().setUser(userB);
    });

    resolveConfirm(true);
    await act(async () => pending);

    expect(forceSyncToBackend).not.toHaveBeenCalled();
    expect(useAppStore.getState().repositories.map((r) => r.id)).toEqual([beta.id]);
    expect(Array.from(useAppStore.getState().releaseSubscriptions)).toEqual([beta.id]);
  });

  it('passes localLatestReleasesByRepo matching includePreRelease to getMultipleRepositoryReleases', async () => {
    const alpha = makeRepo(1, 'alpha', 'owner/Alpha', {
      subscribed_to_releases: true,
      has_fetched_releases: true,
    });
    const olderStable = makeRelease(901, alpha, {
      tag_name: 'v1.0.0',
      published_at: '2026-01-01T00:00:00.000Z',
      prerelease: false,
    });
    const newerStable = makeRelease(902, alpha, {
      tag_name: 'v1.1.0',
      published_at: '2026-01-05T00:00:00.000Z',
      prerelease: false,
    });
    const newestPrerelease = makeRelease(903, alpha, {
      tag_name: 'v2.0.0-rc.1',
      published_at: '2026-01-10T00:00:00.000Z',
      prerelease: true,
    });

    useAppStore.setState({
      githubToken: 'token',
      includePreRelease: false,
      repositories: [alpha],
      searchResults: [alpha],
      releaseSubscriptions: new Set([alpha.id]),
      releases: [olderStable, newestPrerelease, newerStable],
    });

    githubApiMocks.getMultipleRepositoryReleases.mockResolvedValueOnce({
      releases: [],
      latestReleases: [],
      failedRepos: [],
    });

    const { result } = renderHook(() => useReleaseTimelineActions());
    await act(async () => {
      await result.current.handleRefresh();
    });

    expect(githubApiMocks.getMultipleRepositoryReleases).toHaveBeenCalledTimes(1);
    const [, options] = githubApiMocks.getMultipleRepositoryReleases.mock.calls[0];
    expect(options.includePreRelease).toBe(false);
    expect(options.refreshExistingAssets).toBe(true);
    expect(options.localLatestReleasesByRepo).toBeInstanceOf(Map);
    expect(options.localLatestReleasesByRepo.get('owner/alpha')?.id).toBe(902);
  });

  it('batches starred and custom source metadata updates in handleRefresh with first-match semantics', async () => {
    const firstStarred = makeRepo(1, 'alpha', 'Owner/Alpha', { subscribed_to_releases: true });
    const duplicateStarred = makeRepo(99, 'alpha', 'owner/alpha', { subscribed_to_releases: true });
    const watchEntry = createCustomReleaseRepository(
      'owner/watch-only',
      WATCH_CUSTOM_RELEASE_SOURCE_ID,
    )!;
    const customEntry = createCustomReleaseRepository(
      'owner/custom-only',
      CUSTOM_RELEASE_SOURCE_ID,
    )!;

    useAppStore.setState({
      githubToken: 'token',
      repositories: [firstStarred, duplicateStarred],
      searchResults: [firstStarred, duplicateStarred],
      releaseSubscriptions: new Set([firstStarred.id]),
      releaseSourceSettings: {
        enabledSourceIds: [
          STARRED_RELEASE_SOURCE_ID,
          WATCH_CUSTOM_RELEASE_SOURCE_ID,
          CUSTOM_RELEASE_SOURCE_ID,
        ],
        watchCustomReleaseRepos: [watchEntry],
        customReleaseRepos: [customEntry],
      },
    });

    githubApiMocks.getMultipleRepositoryReleases.mockResolvedValueOnce({
      releases: [],
      latestReleases: [],
      failedRepos: [],
    });

    const { result } = renderHook(() => useReleaseTimelineActions());

    let metadataOrSourceNotifications = 0;
    const unsubscribe = useAppStore.subscribe((next, prev) => {
      if (
        next.repositories !== prev.repositories ||
        next.releaseSourceSettings !== prev.releaseSourceSettings
      ) {
        metadataOrSourceNotifications++;
      }
    });

    await act(async () => {
      await result.current.handleRefresh();
    });
    unsubscribe();

    const state = useAppStore.getState();
    expect(metadataOrSourceNotifications).toBeLessThanOrEqual(2);
    expect(state.repositories.find((r) => r.id === firstStarred.id)?.has_fetched_releases).toBe(
      true,
    );
    expect(
      state.repositories.find((r) => r.id === firstStarred.id)?.last_release_fetch_time,
    ).toBeDefined();
    expect(
      state.repositories.find((r) => r.id === duplicateStarred.id)?.has_fetched_releases,
    ).toBeUndefined();
    expect(state.releaseSourceSettings.watchCustomReleaseRepos[0].has_fetched_releases).toBe(true);
    expect(state.releaseSourceSettings.customReleaseRepos[0].has_fetched_releases).toBe(true);
  });

  it('inserts newly hydrated releases returned only in latestReleases instead of dropping them (Issue #712)', async () => {
    const alpha = makeRepo(1, 'alpha', 'owner/alpha', {
      subscribed_to_releases: true,
      has_fetched_releases: true,
      last_release_fetch_time: '2026-08-25T00:00:00.000Z',
    });
    const hydratedRelease = makeRelease(950, alpha, {
      tag_name: 'v1.0.0',
      published_at: '2026-08-20T00:00:00.000Z',
    });

    useAppStore.setState({
      githubToken: 'token',
      repositories: [alpha],
      searchResults: [alpha],
      releaseSubscriptions: new Set([alpha.id]),
      releases: [],
    });

    githubApiMocks.getMultipleRepositoryReleases.mockResolvedValueOnce({
      releases: [],
      latestReleases: [hydratedRelease],
      failedRepos: [],
    });

    const { result } = renderHook(() => useReleaseTimelineActions());
    await act(async () => {
      await result.current.handleRefresh();
    });

    expect(useAppStore.getState().releases.map((r) => r.id)).toEqual([950]);
  });

  it('clears has_fetched_releases and last_release_fetch_time on scoped unsubscribe and restores them on rollback (Issue #712)', async () => {
    const alpha = makeRepo(1, 'alpha', 'owner/alpha', {
      subscribed_to_releases: true,
      has_fetched_releases: true,
      last_release_fetch_time: '2026-08-20T00:00:00.000Z',
    });
    const alphaWatch = {
      ...createCustomReleaseRepository('owner/alpha', WATCH_CUSTOM_RELEASE_SOURCE_ID)!,
      has_fetched_releases: true,
      last_release_fetch_time: '2026-08-20T00:00:00.000Z',
    };
    const alphaRelease = makeRelease(960, alpha);

    useAppStore.setState({
      githubToken: 'token',
      repositories: [alpha],
      searchResults: [alpha],
      releaseSubscriptions: new Set([alpha.id]),
      releases: [alphaRelease],
      releaseSourceSettings: {
        enabledSourceIds: [STARRED_RELEASE_SOURCE_ID, WATCH_CUSTOM_RELEASE_SOURCE_ID],
        watchCustomReleaseRepos: [alphaWatch],
        customReleaseRepos: [],
      },
    });

    let rejectSync!: (err: Error) => void;
    vi.mocked(forceSyncToBackend).mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectSync = reject;
        }),
    );

    const { result } = renderHook(() => useReleaseTimelineActions());
    let pending!: Promise<boolean>;
    act(() => {
      pending = result.current.handleUnsubscribeReleaseSource(alpha, [
        STARRED_RELEASE_SOURCE_ID,
        WATCH_CUSTOM_RELEASE_SOURCE_ID,
      ]);
    });

    await waitFor(() => expect(forceSyncToBackend).toHaveBeenCalledTimes(1));

    // Optimistic state clears fetch watermarks
    const optimisticRepo = useAppStore.getState().repositories.find((r) => r.id === alpha.id);
    expect(optimisticRepo?.subscribed_to_releases).toBe(false);
    expect(optimisticRepo?.has_fetched_releases).toBe(false);
    expect(optimisticRepo?.last_release_fetch_time).toBeUndefined();
    const optimisticWatch = useAppStore.getState().releaseSourceSettings.watchCustomReleaseRepos[0];
    expect(optimisticWatch.release_hidden).toBe(true);
    expect(optimisticWatch.has_fetched_releases).toBe(false);
    expect(optimisticWatch.last_release_fetch_time).toBeUndefined();

    // Rollback restores original watermarks
    rejectSync(new Error('backend offline'));
    const ok = await act(async () => pending);
    expect(ok).toBe(false);

    const restoredRepo = useAppStore.getState().repositories.find((r) => r.id === alpha.id);
    expect(restoredRepo?.subscribed_to_releases).toBe(true);
    expect(restoredRepo?.has_fetched_releases).toBe(true);
    expect(restoredRepo?.last_release_fetch_time).toBe('2026-08-20T00:00:00.000Z');
    const restoredWatch = useAppStore.getState().releaseSourceSettings.watchCustomReleaseRepos[0];
    expect(restoredWatch.release_hidden).toBeUndefined();
    expect(restoredWatch.has_fetched_releases).toBe(true);
    expect(restoredWatch.last_release_fetch_time).toBe('2026-08-20T00:00:00.000Z');
  });

  it('performs an initial fetch after unsubscribe and re-subscribe (Issue #712)', async () => {
    const alpha = makeRepo(1, 'alpha', 'owner/alpha', {
      subscribed_to_releases: true,
      has_fetched_releases: true,
      last_release_fetch_time: '2026-08-25T00:00:00.000Z',
    });
    const alphaRelease = makeRelease(970, alpha);

    useAppStore.setState({
      githubToken: 'token',
      repositories: [alpha],
      searchResults: [alpha],
      releaseSubscriptions: new Set([alpha.id]),
      releases: [alphaRelease],
    });

    vi.mocked(forceSyncToBackend).mockResolvedValue(undefined);
    githubApiMocks.getMultipleRepositoryReleases.mockResolvedValueOnce({
      releases: [alphaRelease],
      latestReleases: [alphaRelease],
      failedRepos: [],
    });

    const { result } = renderHook(() => useReleaseTimelineActions());
    await act(async () => {
      await result.current.handleUnsubscribeReleaseSource(alpha, [STARRED_RELEASE_SOURCE_ID]);
    });

    expect(useAppStore.getState().releases).toEqual([]);
    expect(useAppStore.getState().repositories[0].has_fetched_releases).toBe(false);
    expect(useAppStore.getState().repositories[0].last_release_fetch_time).toBeUndefined();

    // Re-subscribe via single-repo toggle and refresh
    act(() => {
      useAppStore.getState().toggleReleaseSubscription(alpha.id);
    });
    await act(async () => {
      await result.current.handleRefresh();
    });

    expect(githubApiMocks.getMultipleRepositoryReleases).toHaveBeenCalledTimes(1);
    const [fetchedRepos, options] = githubApiMocks.getMultipleRepositoryReleases.mock.calls[0];
    expect(fetchedRepos[0].has_fetched_releases).toBe(false);
    expect(fetchedRepos[0].last_release_fetch_time).toBeUndefined();
    expect(options.localReleaseIdsByRepo).toBeInstanceOf(Map);
    expect(useAppStore.getState().releases.map((r) => r.id)).toEqual([970]);
  });

  it('freezes store updates while isActive is false and catches up immediately when re-activated', () => {
    const subscribedRepo = makeRepo(1, 'alpha', 'owner/alpha', { subscribed_to_releases: true });
    const unsubscribedRepo = makeRepo(2, 'beta', 'owner/beta', { subscribed_to_releases: false });
    useAppStore.setState({
      repositories: [subscribedRepo, unsubscribedRepo],
      releaseSubscriptions: new Set([subscribedRepo.id]),
      releases: [makeRelease(101, subscribedRepo)],
    });

    let renderCount = 0;
    const { result, rerender } = renderHook(
      ({ isActive }: { isActive: boolean }) => {
        renderCount += 1;
        return useReleaseTimelineActions({ isActive });
      },
      { initialProps: { isActive: false } },
    );

    expect(renderCount).toBe(1);
    expect(result.current.subscribedRepositories).toHaveLength(1);
    expect(result.current.releases).toHaveLength(1);

    // Mutate unsubscribed repo, subscribed repo metadata, and releases while inactive
    act(() => {
      useAppStore.getState().updateRepository({ ...unsubscribedRepo, ai_summary: 'new ai' });
      useAppStore
        .getState()
        .updateRepository({ ...subscribedRepo, description: 'updated while hidden' });
      useAppStore.getState().addReleases([makeRelease(102, subscribedRepo)]);
    });

    // Zero rerenders while hidden
    expect(renderCount).toBe(1);
    expect(result.current.subscribedRepositories[0].description).toBe('alpha description');
    expect(result.current.releases).toHaveLength(1);

    // Activate: immediately catches up with all store changes
    rerender({ isActive: true });
    expect(result.current.subscribedRepositories[0].description).toBe('updated while hidden');
    expect(result.current.releases.map((r) => r.id)).toEqual([101, 102]);

    const rendersAfterActivate = renderCount;

    // While active, unsubscribed repo and AI-only subscribed repo edits trigger 0 rerenders
    act(() => {
      useAppStore.getState().updateRepository({ ...unsubscribedRepo, description: 'ignored' });
      useAppStore.getState().updateRepository({
        ...subscribedRepo,
        description: 'updated while hidden',
        ai_summary: 'ai only change',
        ai_tags: ['tag1'],
      });
    });
    expect(renderCount).toBe(rendersAfterActivate);

    // Subscribed repo metadata change triggers immediate update while active
    act(() => {
      useAppStore.getState().updateRepository({
        ...subscribedRepo,
        description: 'active metadata update',
      });
    });
    expect(renderCount).toBe(rendersAfterActivate + 1);
    expect(result.current.subscribedRepositories[0].description).toBe('active metadata update');
  });

  it('cancels release refresh silently without clearing stored releases', async () => {
    const alpha = makeRepo(1, 'alpha', 'owner/alpha', { subscribed_to_releases: true });
    const existingRelease = makeRelease(980, alpha);

    useAppStore.setState({
      language: 'en',
      githubToken: 'token',
      repositories: [alpha],
      searchResults: [alpha],
      releaseSubscriptions: new Set([alpha.id]),
      releases: [existingRelease],
    });

    let capturedSignal: AbortSignal | undefined;
    githubApiMocks.getMultipleRepositoryReleases.mockImplementationOnce(
      (_repos: unknown, options?: { signal?: AbortSignal }) => {
        capturedSignal = options?.signal;
        return new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      },
    );

    const { result } = renderHook(() => useReleaseTimelineActions());

    let refreshPromise!: Promise<void>;
    await act(async () => {
      refreshPromise = result.current.handleRefresh();
      await Promise.resolve();
    });

    expect(result.current.releaseIsRefreshing).toBe(true);

    await act(async () => {
      result.current.handleCancelRefresh();
      await refreshPromise;
    });

    expect(capturedSignal?.aborted).toBe(true);
    expect(result.current.releaseIsRefreshing).toBe(false);
    expect(useAppStore.getState().releases.map((r) => r.id)).toEqual([980]);
    expect(dialogMocks.toast).not.toHaveBeenCalled();
  });

  it('shows Update token toast action on 401 and rate-limit toast on rate limit during release refresh', async () => {
    const alpha = makeRepo(1, 'alpha', 'owner/alpha', { subscribed_to_releases: true });
    useAppStore.setState({
      language: 'en',
      githubToken: 'token',
      repositories: [alpha],
      searchResults: [alpha],
      releaseSubscriptions: new Set([alpha.id]),
      releases: [],
    });

    githubApiMocks.getMultipleRepositoryReleases.mockRejectedValueOnce(
      new Error('GitHub token expired or invalid'),
    );

    const { result } = renderHook(() => useReleaseTimelineActions());
    await act(async () => {
      await result.current.handleRefresh();
    });

    expect(dialogMocks.toast).toHaveBeenCalledWith(
      'GitHub token is invalid or expired. Please update your token in Settings.',
      'error',
      expect.objectContaining({
        action: expect.objectContaining({ label: 'Update token' }),
      }),
    );

    dialogMocks.toast.mockClear();
    githubApiMocks.getMultipleRepositoryReleases.mockRejectedValueOnce(
      new Error('GitHub API rate limit exceeded.'),
    );

    await act(async () => {
      await result.current.handleRefresh();
    });

    expect(dialogMocks.toast).toHaveBeenCalledWith(
      'GitHub API rate limit reached. Please wait a moment and try again.',
      'error',
    );
  });

  it('keeps releaseIsRefreshing true when a cancelled first refresh settles after a second refresh started', async () => {
    const alpha = makeRepo(1, 'alpha', 'owner/alpha', { subscribed_to_releases: true });
    useAppStore.setState({
      language: 'en',
      githubToken: 'token',
      repositories: [alpha],
      searchResults: [alpha],
      releaseSubscriptions: new Set([alpha.id]),
      releases: [],
    });

    let rejectFirst!: (err: Error) => void;
    let resolveSecond!: (value: {
      releases: Release[];
      latestReleases: Release[];
      failedRepos: [];
    }) => void;
    githubApiMocks.getMultipleRepositoryReleases
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          }),
      );

    const { result } = renderHook(() => useReleaseTimelineActions());

    let firstPromise!: Promise<void>;
    let secondPromise!: Promise<void>;
    await act(async () => {
      firstPromise = result.current.handleRefresh();
      await Promise.resolve();
    });
    expect(result.current.releaseIsRefreshing).toBe(true);

    await act(async () => {
      result.current.handleCancelRefresh();
      secondPromise = result.current.handleRefresh();
      await Promise.resolve();
    });
    expect(result.current.releaseIsRefreshing).toBe(true);

    await act(async () => {
      const abortErr = new Error('Aborted');
      abortErr.name = 'AbortError';
      rejectFirst(abortErr);
      await firstPromise;
    });
    expect(result.current.releaseIsRefreshing).toBe(true);

    await act(async () => {
      resolveSecond({ releases: [], latestReleases: [], failedRepos: [] });
      await secondPromise;
    });
    expect(result.current.releaseIsRefreshing).toBe(false);
  });
});

describe('useReleaseTimelineActions scoped batch mark-read and undo', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    backendMocks.markAllReleasesAsRead.mockResolvedValue(undefined);
    backendMocks.updateReleasesReadStatus.mockResolvedValue({ status: 'ok', missingIds: [] });
    backendMocks.updateReleaseReadStatus.mockResolvedValue(true);
    backendMocks.syncReleases.mockResolvedValue(undefined);
    const initial = useAppStore.getInitialState();
    useAppStore.setState({
      ...initial,
      language: 'zh',
      githubToken: 'token-a',
      user: makeUser(1, 'alice'),
      repositories: [],
      releases: [],
      releaseSubscriptions: new Set(),
      readReleases: new Set(),
    });
  });

  it('marks only filtered release IDs via batch-read API, preserves other releases, and restores snapshot on undo', async () => {
    const alpha = makeRepo(1, 'alpha', 'owner/alpha');
    const beta = makeRepo(2, 'beta', 'owner/beta');
    const r1 = makeRelease(101, alpha, { is_read: false, updated_asset_ids: [501] });
    const r2 = makeRelease(102, beta, { is_read: false, updated_asset_ids: [502] });
    useAppStore.setState({
      repositories: [alpha, beta],
      releaseSubscriptions: new Set([1, 2]),
      releases: [r1, r2],
      readReleases: new Set(),
    });

    const { result } = renderHook(() => useReleaseTimelineActions());

    await act(async () => {
      await result.current.handleMarkAllRead({ scope: 'filtered', releaseIds: [101] });
    });

    expect(backendMocks.updateReleasesReadStatus).toHaveBeenCalledWith([
      { id: 101, is_read: true },
    ]);
    expect(backendMocks.markAllReleasesAsRead).not.toHaveBeenCalled();

    const afterMark = useAppStore.getState();
    expect(afterMark.readReleases).toEqual(new Set([101]));
    expect(afterMark.releases.find((r) => r.id === 101)?.is_read).toBe(true);
    expect(afterMark.releases.find((r) => r.id === 101)?.updated_asset_ids).toEqual([]);
    // Release 102 outside filtered scope remains untouched
    expect(afterMark.releases.find((r) => r.id === 102)?.is_read).toBe(false);
    expect(afterMark.releases.find((r) => r.id === 102)?.updated_asset_ids).toEqual([502]);

    // 8000ms toast with Undo action
    expect(dialogMocks.toast).toHaveBeenCalledWith(
      '已将当前筛选的 1 条 Release 标为已读',
      'success',
      expect.objectContaining({
        duration: 8000,
        action: expect.objectContaining({ label: '撤销' }),
      }),
    );

    const toastOptions = dialogMocks.toast.mock.calls[0][2] as {
      action: { onClick: () => void };
    };
    await act(async () => {
      toastOptions.action.onClick();
      await Promise.resolve();
    });

    expect(backendMocks.updateReleasesReadStatus).toHaveBeenLastCalledWith([
      { id: 101, is_read: false },
    ]);
    const afterUndo = useAppStore.getState();
    expect(afterUndo.readReleases).toEqual(new Set());
    expect(afterUndo.releases.find((r) => r.id === 101)?.is_read).toBe(false);
    expect(afterUndo.releases.find((r) => r.id === 101)?.updated_asset_ids).toEqual([501]);
    expect(dialogMocks.toast).toHaveBeenCalledWith('已撤销批量已读', 'info');
  });

  it('rolls back both readReleases and releases (is_read & updated_asset_ids) when backend fails', async () => {
    const alpha = makeRepo(1, 'alpha', 'owner/alpha');
    const r1 = makeRelease(101, alpha, { is_read: false, updated_asset_ids: [501, 502] });
    useAppStore.setState({
      repositories: [alpha],
      releaseSubscriptions: new Set([1]),
      releases: [r1],
      readReleases: new Set([999]),
    });

    backendMocks.markAllReleasesAsRead.mockRejectedValueOnce(new Error('network down'));

    const { result } = renderHook(() => useReleaseTimelineActions());
    await act(async () => {
      await result.current.handleMarkAllRead({ scope: 'all' });
    });

    const state = useAppStore.getState();
    expect(state.readReleases).toEqual(new Set([999]));
    expect(state.releases[0].is_read).toBe(false);
    expect(state.releases[0].updated_asset_ids).toEqual([501, 502]);
    expect(dialogMocks.toast).toHaveBeenCalledWith('标记全部已读失败', 'error');
  });

  it('falls back to single-release patches when batch-read is unsupported', async () => {
    const alpha = makeRepo(1, 'alpha', 'owner/alpha');
    const r1 = makeRelease(101, alpha, { is_read: false, updated_asset_ids: [501] });
    useAppStore.setState({
      repositories: [alpha],
      releaseSubscriptions: new Set([1]),
      releases: [r1],
      readReleases: new Set(),
    });
    backendMocks.updateReleasesReadStatus.mockResolvedValueOnce({ status: 'unsupported' });

    const { result } = renderHook(() => useReleaseTimelineActions());
    await act(async () => {
      await result.current.handleMarkAllRead({ scope: 'filtered', releaseIds: [101] });
    });

    expect(backendMocks.updateReleaseReadStatus).toHaveBeenCalledWith(101, true);
    expect(useAppStore.getState().readReleases).toEqual(new Set([101]));
    expect(useAppStore.getState().releases[0].is_read).toBe(true);
    expect(dialogMocks.toast).toHaveBeenCalledWith(
      '已将当前筛选的 1 条 Release 标为已读',
      'success',
      expect.any(Object),
    );
  });

  it('upserts releases reported missing by batch-read instead of reporting a false success', async () => {
    const alpha = makeRepo(1, 'alpha', 'owner/alpha');
    const r1 = makeRelease(101, alpha, { is_read: false, updated_asset_ids: [501] });
    useAppStore.setState({
      repositories: [alpha],
      releaseSubscriptions: new Set([1]),
      releases: [r1],
      readReleases: new Set(),
    });
    backendMocks.updateReleasesReadStatus.mockResolvedValueOnce({
      status: 'ok',
      missingIds: [101],
    });
    backendMocks.updateReleaseReadStatus.mockResolvedValueOnce(false);

    const { result } = renderHook(() => useReleaseTimelineActions());
    await act(async () => {
      await result.current.handleMarkAllRead({ scope: 'filtered', releaseIds: [101] });
    });

    expect(backendMocks.updateReleaseReadStatus).toHaveBeenCalledWith(101, true);
    expect(backendMocks.syncReleases).toHaveBeenCalledWith([
      expect.objectContaining({ id: 101, is_read: true }),
    ]);
    expect(dialogMocks.toast).toHaveBeenCalledWith(
      '已将当前筛选的 1 条 Release 标为已读',
      'success',
      expect.any(Object),
    );
  });

  it('invalidates stale undo callbacks when a newer batch mark-read runs or auth session changes', async () => {
    const alpha = makeRepo(1, 'alpha', 'owner/alpha');
    const beta = makeRepo(2, 'beta', 'owner/beta');
    const r1 = makeRelease(101, alpha, { is_read: false, updated_asset_ids: [501] });
    const r2 = makeRelease(102, beta, { is_read: false, updated_asset_ids: [502] });
    useAppStore.setState({
      repositories: [alpha, beta],
      releaseSubscriptions: new Set([1, 2]),
      releases: [r1, r2],
      readReleases: new Set(),
    });

    const { result } = renderHook(() => useReleaseTimelineActions());

    // First batch mark-read
    await act(async () => {
      await result.current.handleMarkAllRead({ scope: 'filtered', releaseIds: [101] });
    });
    const firstUndo = (dialogMocks.toast.mock.calls[0][2] as { action: { onClick: () => void } })
      .action.onClick;

    // Second batch mark-read invalidates first undo
    await act(async () => {
      await result.current.handleMarkAllRead({ scope: 'filtered', releaseIds: [102] });
    });
    const secondUndo = (dialogMocks.toast.mock.calls[1][2] as { action: { onClick: () => void } })
      .action.onClick;

    backendMocks.updateReleasesReadStatus.mockClear();
    await act(async () => {
      firstUndo();
      await Promise.resolve();
    });
    // First undo was stale -> no-op
    expect(backendMocks.updateReleasesReadStatus).not.toHaveBeenCalled();
    expect(useAppStore.getState().readReleases).toEqual(new Set([101, 102]));

    // Switch auth session -> invalidates second undo too
    act(() => {
      useAppStore.setState({ user: makeUser(2, 'bob'), githubToken: 'token-b' });
    });
    await act(async () => {
      secondUndo();
      await Promise.resolve();
    });
    expect(backendMocks.updateReleasesReadStatus).not.toHaveBeenCalled();
    expect(useAppStore.getState().readReleases).toEqual(new Set([101, 102]));
  });

  it('tracks refreshProgress during handleRefresh and clears it on completion or cancel', async () => {
    const alpha = makeRepo(1, 'alpha', 'owner/alpha');
    useAppStore.setState({
      repositories: [alpha],
      releaseSubscriptions: new Set([1]),
      releases: [],
    });

    let resolveFetch!: (val: {
      releases: Release[];
      latestReleases: Release[];
      failedRepos: string[];
      unmodifiedRepos: string[];
    }) => void;
    githubApiMocks.getMultipleRepositoryReleases.mockImplementationOnce(
      async (
        _repos: Repository[],
        options?: {
          onProgress?: (p: {
            stage: 'preflight' | 'hydrating' | 'finalizing';
            completed: number;
            total: number;
            currentRepo?: string;
            foundCount: number;
          }) => void;
        },
      ) => {
        options?.onProgress?.({
          stage: 'hydrating',
          completed: 0,
          total: 1,
          currentRepo: 'owner/alpha',
          foundCount: 0,
        });
        return new Promise((resolve) => {
          resolveFetch = resolve;
        });
      },
    );

    const { result } = renderHook(() => useReleaseTimelineActions());
    expect(result.current.refreshProgress).toBeNull();

    let refreshPromise!: Promise<void>;
    act(() => {
      refreshPromise = result.current.handleRefresh();
    });

    await waitFor(() => {
      expect(result.current.refreshProgress).toEqual({
        stage: 'hydrating',
        completed: 0,
        total: 1,
        currentRepo: 'owner/alpha',
        foundCount: 0,
      });
    });

    await act(async () => {
      resolveFetch({
        releases: [makeRelease(201, alpha)],
        latestReleases: [makeRelease(201, alpha)],
        failedRepos: [],
        unmodifiedRepos: [],
      });
      await refreshPromise;
    });

    expect(result.current.refreshProgress).toBeNull();
  });
});
