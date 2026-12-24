import { act, renderHook } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('./useAppStore');

import { useBulkRepositoryActions } from '../features/repositories/hooks/useBulkRepositoryActions';
import { useReleaseTimelineActions } from '../features/releases/hooks/useReleaseTimelineActions';
import { useAppStore } from './useAppStore';
import type { Repository } from '../types';
import {
  CUSTOM_RELEASE_SOURCE_ID,
  STARRED_RELEASE_SOURCE_ID,
  WATCH_CUSTOM_RELEASE_SOURCE_ID,
  createCustomReleaseRepository,
} from '../utils/releaseSources';

const dialogMocks = vi.hoisted(() => ({
  toast: vi.fn(),
  confirm: vi.fn().mockResolvedValue(true),
}));

const githubApiMocks = vi.hoisted(() => ({
  unstarRepository: vi.fn().mockResolvedValue(undefined),
  getMultipleRepositoryReleases: vi.fn().mockResolvedValue({
    releases: [],
    latestReleases: [],
    failedRepos: [],
  }),
}));

vi.mock('../hooks/useDialog', () => ({
  useDialog: () => dialogMocks,
}));

vi.mock('../services/autoSync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/autoSync')>();
  return {
    ...actual,
    forceSyncToBackend: vi.fn().mockResolvedValue(undefined),
  };
});

vi.mock('../services/githubApiFactory', () => ({
  createGitHubApiService: vi.fn(() => githubApiMocks),
}));

vi.mock('../services/backendAdapter', () => ({
  backend: {
    markAllReleasesAsRead: vi.fn().mockResolvedValue(undefined),
  },
}));

const LIBRARY_SIZE = 3000;
const BATCH_SIZE = 300;

const makeRepositories = (count: number): Repository[] =>
  Array.from({ length: count }, (_, idx) => {
    const id = idx + 1;
    return {
      id,
      name: `repo-${id}`,
      full_name: `owner/repo-${id}`,
      description: `Description for repo ${id}`,
      html_url: `https://github.com/owner/repo-${id}`,
      stargazers_count: 100 + id,
      forks_count: 10,
      forks: 10,
      language: 'TypeScript',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-02T00:00:00.000Z',
      pushed_at: '2026-01-03T00:00:00.000Z',
      owner: { login: 'owner', avatar_url: 'https://example.com/avatar.png' },
      topics: ['tool'],
      custom_category: 'Manual',
      custom_description: 'Custom desc',
      category_locked: false,
    };
  });

const categories = [
  { id: 'all', name: 'All', icon: 'folder', keywords: [] },
  { id: 'tools', name: 'Tools', icon: 'wrench', keywords: ['tool'], isCustom: true },
];

beforeAll(async () => {
  const { indexedDBStorage } = await vi.importActual<typeof import('../services/indexedDbStorage')>(
    '../services/indexedDbStorage',
  );
  window.localStorage?.removeItem?.('github-stars-manager');
  await indexedDBStorage.removeItem('github-stars-manager');
});

describe('batched store actions regression (K=300 of N=3000)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dialogMocks.confirm.mockResolvedValue(true);
    githubApiMocks.unstarRepository.mockResolvedValue(undefined);
    githubApiMocks.getMultipleRepositoryReleases.mockResolvedValue({
      releases: [],
      latestReleases: [],
      failedRepos: [],
    });
  });

  it('emits at most 1 notification for single-slice bulk actions and at most 2 for subscribe/unsubscribe', async () => {
    const baseRepos = makeRepositories(LIBRARY_SIZE);
    const targetRepos = baseRepos.slice(0, BATCH_SIZE);

    const resetStore = (extra: Partial<ReturnType<typeof useAppStore.getState>> = {}) => {
      act(() => {
        useAppStore.setState({
          ...useAppStore.getInitialState(),
          githubToken: 'token',
          language: 'en',
          repositories: baseRepos,
          searchResults: baseRepos.slice(),
          ...extra,
        });
      });
    };

    resetStore();
    const { result, unmount } = renderHook(() =>
      useBulkRepositoryActions({ allCategories: categories }),
    );

    const measure = async (fn: () => Promise<boolean>) => {
      let notifications = 0;
      const unsubscribe = useAppStore.subscribe(() => {
        notifications++;
      });
      await act(async () => {
        await fn();
      });
      unsubscribe();
      return notifications;
    };

    // 1. categorize -> <= 1
    expect(await measure(() => result.current.categorize(targetRepos, 'Tools'))).toBe(1);

    // 2. lockCategory -> <= 1
    resetStore();
    expect(await measure(() => result.current.lockCategory(targetRepos))).toBe(1);

    // 3. unlockCategory -> <= 1
    resetStore();
    expect(await measure(() => result.current.unlockCategory(targetRepos))).toBe(1);

    // 4. restore -> <= 1
    resetStore();
    expect(
      await measure(() =>
        result.current.restore(targetRepos, {
          description: { enabled: true, target: 'original' },
          tags: { enabled: false, target: 'original' },
          category: { enabled: false, target: 'original' },
        }),
      ),
    ).toBe(1);

    // 5. subscribe -> <= 2
    resetStore({ releaseSubscriptions: new Set<number>() });
    expect(await measure(() => result.current.subscribe(targetRepos))).toBeLessThanOrEqual(2);
    expect(useAppStore.getState().releaseSubscriptions.size).toBe(BATCH_SIZE);

    // 6. unsubscribe -> <= 2
    expect(await measure(() => result.current.unsubscribe(targetRepos))).toBeLessThanOrEqual(2);
    expect(useAppStore.getState().releaseSubscriptions.size).toBe(0);

    // 7. unstar -> <= 1
    resetStore({ releaseSubscriptions: new Set(targetRepos.map((r) => r.id)) });
    expect(await measure(() => result.current.unstar(targetRepos))).toBe(1);
    expect(useAppStore.getState().repositories).toHaveLength(LIBRARY_SIZE - BATCH_SIZE);

    unmount();
  });

  it('emits at most 2 metadata/source notifications during release timeline refresh with zero Array.prototype.find scans', async () => {
    const baseRepos = makeRepositories(LIBRARY_SIZE);
    const starredTargetIds = baseRepos.slice(0, 100).map((r) => r.id);
    const watchEntries = baseRepos
      .slice(100, 200)
      .map((r) => createCustomReleaseRepository(r.full_name, WATCH_CUSTOM_RELEASE_SOURCE_ID)!);
    const customEntries = baseRepos
      .slice(200, 300)
      .map((r) => createCustomReleaseRepository(r.full_name, CUSTOM_RELEASE_SOURCE_ID)!);

    act(() => {
      useAppStore.setState({
        ...useAppStore.getInitialState(),
        githubToken: 'token',
        language: 'en',
        repositories: baseRepos,
        searchResults: baseRepos.slice(),
        releaseSubscriptions: new Set(starredTargetIds),
        releaseSourceSettings: {
          enabledSourceIds: [
            STARRED_RELEASE_SOURCE_ID,
            WATCH_CUSTOM_RELEASE_SOURCE_ID,
            CUSTOM_RELEASE_SOURCE_ID,
          ],
          watchCustomReleaseRepos: watchEntries,
          customReleaseRepos: customEntries,
        },
      });
    });

    const { result, unmount } = renderHook(() => useReleaseTimelineActions());

    let metadataOrSourceNotifications = 0;
    const unsubscribe = useAppStore.subscribe((next, prev) => {
      if (
        next.repositories !== prev.repositories ||
        next.releaseSourceSettings !== prev.releaseSourceSettings
      ) {
        metadataOrSourceNotifications++;
      }
    });

    const findSpy = vi.spyOn(baseRepos, 'find');
    await act(async () => {
      await result.current.handleRefresh();
    });
    const findCalls = findSpy.mock.calls.length;
    findSpy.mockRestore();
    unsubscribe();
    unmount();

    expect(metadataOrSourceNotifications).toBe(2);
    expect(findCalls).toBe(0);

    const state = useAppStore.getState();
    expect(state.repositories[0].has_fetched_releases).toBe(true);
    expect(state.repositories[99].has_fetched_releases).toBe(true);
    expect(state.repositories[100].has_fetched_releases).toBeUndefined();
    expect(state.releaseSourceSettings.watchCustomReleaseRepos[0].has_fetched_releases).toBe(true);
    expect(state.releaseSourceSettings.customReleaseRepos[0].has_fetched_releases).toBe(true);
  });

  it('preserves state references on unmatched deleteRepositories and ignores unknown sourceId in updateReleaseSourceRepositories', () => {
    const baseRepos = makeRepositories(2);
    const customEntry = createCustomReleaseRepository(
      baseRepos[0].full_name,
      CUSTOM_RELEASE_SOURCE_ID,
    )!;
    const readReleases = new Set([999]);
    const releaseSubscriptions = new Set([baseRepos[0].id]);

    act(() => {
      useAppStore.setState({
        ...useAppStore.getInitialState(),
        repositories: baseRepos,
        searchResults: baseRepos,
        releases: [],
        readReleases,
        releaseSubscriptions,
        releaseSourceSettings: {
          enabledSourceIds: [CUSTOM_RELEASE_SOURCE_ID],
          watchCustomReleaseRepos: [],
          customReleaseRepos: [customEntry],
        },
      });
    });

    const before = useAppStore.getState();
    let notifications = 0;
    const unsubscribe = useAppStore.subscribe(() => {
      notifications++;
    });

    act(() => {
      useAppStore.getState().deleteRepositories([999999]);
      useAppStore.getState().updateReleaseSourceRepositories([
        {
          sourceId: STARRED_RELEASE_SOURCE_ID,
          fullName: baseRepos[0].full_name,
          updates: { has_fetched_releases: true },
        },
      ]);
    });
    unsubscribe();

    const after = useAppStore.getState();
    expect(notifications).toBe(0);
    expect(after.repositories).toBe(before.repositories);
    expect(after.searchResults).toBe(before.searchResults);
    expect(after.releases).toBe(before.releases);
    expect(after.readReleases).toBe(before.readReleases);
    expect(after.releaseSubscriptions).toBe(before.releaseSubscriptions);
    expect(after.releaseSourceSettings.customReleaseRepos[0].has_fetched_releases).toBeUndefined();
  });
});
