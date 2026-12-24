import { act, renderHook } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('../../../store/useAppStore');

import { useDataManagementActions } from './useDataManagementActions';
import { useAppStore } from '../../../store/useAppStore';
import type { Release, Repository } from '../../../types';
import {
  CUSTOM_RELEASE_SOURCE_ID,
  STARRED_RELEASE_SOURCE_ID,
  WATCH_CUSTOM_RELEASE_SOURCE_ID,
  createCustomReleaseRepository,
} from '../../../utils/releaseSources';

vi.mock('../../../services/releaseSummaryCacheStorage', () => ({
  releaseSummaryCacheStorage: {
    count: vi.fn().mockResolvedValue(0),
    subscribe: vi.fn(() => () => undefined),
    clearAll: vi.fn().mockResolvedValue(undefined),
  },
}));

beforeAll(async () => {
  const { indexedDBStorage } = await vi.importActual<
    typeof import('../../../services/indexedDbStorage')
  >('../../../services/indexedDbStorage');
  window.localStorage?.removeItem?.('github-stars-manager');
  await indexedDBStorage.removeItem('github-stars-manager');
});

const makeRepo = (id: number, overrides: Partial<Repository> = {}): Repository => ({
  id,
  name: `repo-${id}`,
  full_name: `owner/repo-${id}`,
  description: 'desc',
  html_url: `https://github.com/owner/repo-${id}`,
  stargazers_count: 10,
  forks_count: 1,
  forks: 1,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  pushed_at: '2026-01-03T00:00:00.000Z',
  owner: { login: 'owner', avatar_url: 'https://github.com/avatar.png' },
  topics: [],
  ...overrides,
});

const makeRelease = (id: number, repo: Repository): Release => ({
  id,
  tag_name: `v${id}.0.0`,
  name: `Release ${id}`,
  body: null,
  published_at: '2026-08-20T00:00:00.000Z',
  html_url: `https://github.com/${repo.full_name}/releases/tag/v${id}.0.0`,
  prerelease: false,
  repository: { id: repo.id, full_name: repo.full_name, name: repo.name },
  assets: [],
});

const t = ((key: string) => key) as unknown as import('../../../i18n/useT').TranslateFn;

describe('useDataManagementActions release watermark resets (Issue #712)', () => {
  beforeEach(() => {
    const initial = useAppStore.getInitialState();
    useAppStore.setState({
      ...initial,
      repositories: [],
      searchResults: [],
      releases: [],
      releaseSubscriptions: new Set(),
      readReleases: new Set(),
    });
  });

  it('deleteReleases clears releases and resets fetch watermarks on repositories and releaseSourceSettings', async () => {
    const repo = makeRepo(1, {
      subscribed_to_releases: true,
      has_fetched_releases: true,
      last_release_fetch_time: '2026-08-20T00:00:00.000Z',
    });
    const watchRepo = {
      ...createCustomReleaseRepository('owner/watch-repo', WATCH_CUSTOM_RELEASE_SOURCE_ID)!,
      has_fetched_releases: true,
      last_release_fetch_time: '2026-08-20T00:00:00.000Z',
    };
    const customRepo = {
      ...createCustomReleaseRepository('owner/custom-repo', CUSTOM_RELEASE_SOURCE_ID)!,
      has_fetched_releases: true,
      last_release_fetch_time: '2026-08-20T00:00:00.000Z',
    };

    useAppStore.setState({
      repositories: [repo],
      searchResults: [repo],
      releases: [makeRelease(101, repo)],
      releaseSubscriptions: new Set([repo.id]),
      releaseSourceSettings: {
        enabledSourceIds: [
          STARRED_RELEASE_SOURCE_ID,
          WATCH_CUSTOM_RELEASE_SOURCE_ID,
          CUSTOM_RELEASE_SOURCE_ID,
        ],
        watchCustomReleaseRepos: [watchRepo],
        customReleaseRepos: [customRepo],
      },
    });

    const { result } = renderHook(() => useDataManagementActions(t));

    act(() => {
      result.current.openConfirmation('releases');
    });
    await act(async () => {
      await result.current.handleDelete();
    });

    const state = useAppStore.getState();
    expect(state.releases).toEqual([]);
    expect(state.repositories[0].subscribed_to_releases).toBe(true);
    expect(state.repositories[0].has_fetched_releases).toBe(false);
    expect(state.repositories[0].last_release_fetch_time).toBeUndefined();
    expect(state.releaseSourceSettings.watchCustomReleaseRepos[0].has_fetched_releases).toBe(false);
    expect(
      state.releaseSourceSettings.watchCustomReleaseRepos[0].last_release_fetch_time,
    ).toBeUndefined();
    expect(state.releaseSourceSettings.customReleaseRepos[0].has_fetched_releases).toBe(false);
    expect(
      state.releaseSourceSettings.customReleaseRepos[0].last_release_fetch_time,
    ).toBeUndefined();
  });

  it('deleteReleaseSubscriptions clears subscriptions and resets subscribed_to_releases and fetch watermarks', async () => {
    const repo = makeRepo(1, {
      subscribed_to_releases: true,
      has_fetched_releases: true,
      last_release_fetch_time: '2026-08-20T00:00:00.000Z',
    });

    useAppStore.setState({
      repositories: [repo],
      searchResults: [repo],
      releaseSubscriptions: new Set([repo.id]),
      readReleases: new Set([101]),
    });

    const { result } = renderHook(() => useDataManagementActions(t));

    act(() => {
      result.current.openConfirmation('releaseSubscriptions');
    });
    await act(async () => {
      await result.current.handleDelete();
    });

    const state = useAppStore.getState();
    expect(state.releaseSubscriptions.size).toBe(0);
    expect(state.readReleases.size).toBe(0);
    expect(state.repositories[0].subscribed_to_releases).toBe(false);
    expect(state.repositories[0].has_fetched_releases).toBe(false);
    expect(state.repositories[0].last_release_fetch_time).toBeUndefined();
  });
});
