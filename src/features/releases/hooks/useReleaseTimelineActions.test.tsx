import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('../../../store/useAppStore');

import { useReleaseTimelineActions } from './useReleaseTimelineActions';
import { useAppStore } from '../../../store/useAppStore';
import { forceSyncToBackend } from '../../../services/autoSync';
import type { Release, Repository, SimilarViewState } from '../../../types';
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

vi.mock('../../../hooks/useDialog', () => ({
  useDialog: () => dialogMocks,
}));

vi.mock('../../../services/autoSync', () => ({
  forceSyncToBackend: vi.fn(),
}));

vi.mock('../../../services/backendAdapter', () => ({
  backend: {
    markAllReleasesAsRead: vi.fn().mockResolvedValue(undefined),
  },
}));

beforeAll(async () => {
  const { indexedDBStorage } = await vi.importActual<typeof import('../../../services/indexedDbStorage')>('../../../services/indexedDbStorage');
  window.localStorage?.removeItem?.('github-stars-manager');
  await indexedDBStorage.removeItem('github-stars-manager');
});

const makeRepo = (id: number, name: string, fullName = `owner/${name}`, overrides: Partial<Repository> = {}): Repository => ({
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

const makeRelease = (id: number, repo: Pick<Repository, 'id' | 'full_name' | 'name'>): Release => ({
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
        enabledSourceIds: [STARRED_RELEASE_SOURCE_ID, WATCH_CUSTOM_RELEASE_SOURCE_ID, CUSTOM_RELEASE_SOURCE_ID],
        watchCustomReleaseRepos: [],
        customReleaseRepos: [],
      },
    });
  });

  it('scopes handleUnsubscribeReleaseSource rollback across repositories, searchResults, similarView, sources, and releases while keeping concurrent updates', async () => {
    const alpha = makeRepo(1, 'alpha', 'owner/alpha', { subscribed_to_releases: true, description: 'alpha-desc' });
    const beta = makeRepo(2, 'beta', 'owner/beta', { subscribed_to_releases: false, description: 'beta-desc' });
    const gamma = makeRepo(3, 'gamma', 'owner/gamma', { subscribed_to_releases: true, description: 'gamma-desc' });

    const watchFirst = createCustomReleaseRepository('owner/watch-first', WATCH_CUSTOM_RELEASE_SOURCE_ID)!;
    const alphaWatch = createCustomReleaseRepository('owner/alpha', WATCH_CUSTOM_RELEASE_SOURCE_ID)!;
    const customFirst = createCustomReleaseRepository('owner/custom-first', CUSTOM_RELEASE_SOURCE_ID)!;
    const alphaCustom = createCustomReleaseRepository('owner/alpha', CUSTOM_RELEASE_SOURCE_ID)!;
    const concurrentCustom = createCustomReleaseRepository('owner/gamma', CUSTOM_RELEASE_SOURCE_ID)!;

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
        enabledSourceIds: [STARRED_RELEASE_SOURCE_ID, WATCH_CUSTOM_RELEASE_SOURCE_ID, CUSTOM_RELEASE_SOURCE_ID],
        watchCustomReleaseRepos: [watchFirst, alphaWatch],
        customReleaseRepos: [customFirst, alphaCustom],
      },
    });

    let rejectSync!: (err: Error) => void;
    vi.mocked(forceSyncToBackend).mockImplementationOnce(
      () => new Promise<void>((_resolve, reject) => {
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
      useAppStore.getState().updateRepository({ ...alpha, subscribed_to_releases: false, description: 'alpha-updated-in-flight' });
      useAppStore.getState().updateRepository({ ...beta, subscribed_to_releases: true });
    });

    rejectSync(new Error('sync failed'));
    const ok = await act(async () => pending);
    expect(ok).toBe(false);

    const state = useAppStore.getState();
    const restoredAlpha = state.repositories.find(r => r.id === alpha.id);
    expect(restoredAlpha?.subscribed_to_releases).toBe(true);
    expect(restoredAlpha?.description).toBe('alpha-updated-in-flight');
    expect(state.repositories.find(r => r.id === beta.id)?.subscribed_to_releases).toBe(true);
    expect(state.searchResults.find(r => r.id === alpha.id)?.subscribed_to_releases).toBe(true);
    expect(state.searchResults.find(r => r.id === alpha.id)?.description).toBe('alpha-updated-in-flight');
    expect(state.similarView?.similarResults.find(r => r.id === alpha.id)?.subscribed_to_releases).toBe(true);
    expect(state.similarView?.similarResults.find(r => r.id === beta.id)?.subscribed_to_releases).toBe(true);

    expect(state.releaseSubscriptions.has(alpha.id)).toBe(true);
    expect(state.releaseSubscriptions.has(gamma.id)).toBe(true);

    expect(state.releaseSourceSettings.watchCustomReleaseRepos.find(r => r.full_name === 'owner/alpha')?.release_hidden).toBeUndefined();
    expect(state.releaseSourceSettings.customReleaseRepos.map(r => r.full_name)).toEqual([
      'owner/custom-first',
      'owner/alpha',
      'owner/gamma',
    ]);

    expect(state.releases.map(r => r.id)).toEqual([gammaRelease.id, alphaRelease.id]);
    expect(state.readReleases.has(alphaRelease.id)).toBe(true);
    expect(state.readReleases.has(gammaRelease.id)).toBe(true);
    expect(state.releaseExpandedRepositories.has(alpha.id)).toBe(true);
    expect(state.releaseExpandedRepositories.has(gamma.id)).toBe(true);
  });

  it('captures pre-mutation state after confirm in handleUnsubscribeRelease and restores removed entries at original indices on sync failure', async () => {
    const alpha = makeRepo(1, 'alpha', 'owner/alpha', { subscribed_to_releases: true, description: 'before-confirm' });
    const gamma = makeRepo(3, 'gamma', 'owner/gamma', { subscribed_to_releases: true });
    const watchFirst = createCustomReleaseRepository('owner/watch-first', WATCH_CUSTOM_RELEASE_SOURCE_ID)!;
    const alphaWatch = createCustomReleaseRepository('owner/alpha', WATCH_CUSTOM_RELEASE_SOURCE_ID)!;
    const customFirst = createCustomReleaseRepository('owner/custom-first', CUSTOM_RELEASE_SOURCE_ID)!;
    const alphaCustom = createCustomReleaseRepository('owner/alpha', CUSTOM_RELEASE_SOURCE_ID)!;
    const concurrentCustom = createCustomReleaseRepository('owner/delta', CUSTOM_RELEASE_SOURCE_ID)!;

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
        enabledSourceIds: [STARRED_RELEASE_SOURCE_ID, WATCH_CUSTOM_RELEASE_SOURCE_ID, CUSTOM_RELEASE_SOURCE_ID],
        watchCustomReleaseRepos: [watchFirst, alphaWatch],
        customReleaseRepos: [customFirst, alphaCustom],
      },
    });

    let resolveConfirm!: (value: boolean) => void;
    dialogMocks.confirm.mockImplementationOnce(
      () => new Promise<boolean>((resolve) => {
        resolveConfirm = resolve;
      }),
    );

    let rejectSync!: (err: Error) => void;
    vi.mocked(forceSyncToBackend).mockImplementationOnce(
      () => new Promise<void>((_resolve, reject) => {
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
    const restoredAlpha = state.repositories.find(r => r.id === alpha.id);
    expect(restoredAlpha?.subscribed_to_releases).toBe(true);
    expect(restoredAlpha?.description).toBe('updated-during-confirm');
    expect(state.releaseSubscriptions.has(alpha.id)).toBe(true);
    expect(state.releaseSubscriptions.has(gamma.id)).toBe(true);

    expect(state.releaseSourceSettings.watchCustomReleaseRepos.map(r => r.full_name)).toEqual([
      'owner/watch-first',
      'owner/alpha',
    ]);
    expect(state.releaseSourceSettings.customReleaseRepos.map(r => r.full_name)).toEqual([
      'owner/custom-first',
      'owner/alpha',
      'owner/delta',
    ]);

    expect(state.releases.map(r => r.id)).toEqual([gammaRelease.id, alphaRelease.id]);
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
      () => new Promise<void>((_resolve, reject) => {
        rejectSync = reject;
      }),
    );

    const { result } = renderHook(() => useReleaseTimelineActions());

    let pending!: Promise<boolean>;
    act(() => {
      pending = result.current.handleUnsubscribeReleaseSource(alpha, [STARRED_RELEASE_SOURCE_ID]);
    });

    await waitFor(() => expect(forceSyncToBackend).toHaveBeenCalledTimes(1));

    // Concurrent refresh re-inserts the same release ID before sync rejects
    act(() => {
      useAppStore.getState().addReleases([alphaRelease]);
    });

    rejectSync(new Error('network error'));
    const ok = await act(async () => pending);
    expect(ok).toBe(false);

    const state = useAppStore.getState();
    expect(state.releases.filter(r => r.id === alphaRelease.id)).toHaveLength(1);
    expect(state.readReleases.has(alphaRelease.id)).toBe(true);
    expect(state.releaseExpandedRepositories.has(alpha.id)).toBe(true);
  });
});
