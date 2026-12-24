import { describe, expect, it, vi } from 'vitest';
import type { AppState, Release, Repository } from '../types';
import { defaultReleaseSourceSettings } from '../types';
import {
  CUSTOM_RELEASE_SOURCE_ID,
  STARRED_RELEASE_SOURCE_ID,
  WATCH_CUSTOM_RELEASE_SOURCE_ID,
  createCustomReleaseRepository,
  getActiveReleaseSourcesFromIndex,
  getCachedActiveReleaseSourceIndex,
  getSourcesForReleaseRepository,
  isRepositoryTrackedInIndex,
  normalizeGitHubRepoInput,
  parseCustomReleaseRepositoriesInput,
  releaseBelongsToResolvedSources,
  resolveReleaseSources,
} from './releaseSources';

const createRepository = (id: number, fullName: string): Repository => {
  const [owner, name] = fullName.split('/');
  return {
    id,
    name,
    full_name: fullName,
    description: null,
    html_url: `https://github.com/${fullName}`,
    stargazers_count: 1,
    forks_count: 0,
    forks: 0,
    language: 'TypeScript',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    pushed_at: '2026-01-01T00:00:00.000Z',
    owner: { login: owner, avatar_url: `https://github.com/${owner}.png` },
    topics: [],
  };
};

const createState = (
  overrides: Partial<AppState>,
): Pick<AppState, 'repositories' | 'releaseSubscriptions' | 'releaseSourceSettings'> => ({
  repositories: [],
  releaseSubscriptions: new Set<number>(),
  releaseSourceSettings: defaultReleaseSourceSettings,
  ...overrides,
});

describe('releaseSources utilities', () => {
  it('normalizes GitHub repo inputs', () => {
    expect(normalizeGitHubRepoInput('owner/repo')).toMatchObject({ full_name: 'owner/repo' });
    expect(normalizeGitHubRepoInput('github.com/owner/repo')).toMatchObject({
      full_name: 'owner/repo',
    });
    expect(normalizeGitHubRepoInput('https://github.com/owner/repo/')).toMatchObject({
      full_name: 'owner/repo',
    });
    expect(normalizeGitHubRepoInput('https://example.com/owner/repo')).toBeNull();
    expect(normalizeGitHubRepoInput('owner')).toBeNull();
  });

  it('dedupes the same repository across selected sources', () => {
    const starred = createRepository(1, 'owner/repo');
    const watchRepo = createCustomReleaseRepository('OWNER/repo', WATCH_CUSTOM_RELEASE_SOURCE_ID)!;
    const customRepo = createCustomReleaseRepository('owner/repo', CUSTOM_RELEASE_SOURCE_ID)!;

    const resolved = resolveReleaseSources(
      createState({
        repositories: [starred],
        releaseSubscriptions: new Set([1]),
        releaseSourceSettings: {
          enabledSourceIds: [
            STARRED_RELEASE_SOURCE_ID,
            WATCH_CUSTOM_RELEASE_SOURCE_ID,
            CUSTOM_RELEASE_SOURCE_ID,
          ],
          watchCustomReleaseRepos: [watchRepo],
          customReleaseRepos: [customRepo],
        },
      }),
    );

    expect(resolved.repositories).toHaveLength(1);
    expect(resolved.entries[0].sources).toEqual([
      STARRED_RELEASE_SOURCE_ID,
      WATCH_CUSTOM_RELEASE_SOURCE_ID,
      CUSTOM_RELEASE_SOURCE_ID,
    ]);
  });

  it('skips hidden watch-custom-release repositories during source resolution', () => {
    const watchRepo = {
      ...createCustomReleaseRepository('owner/repo', WATCH_CUSTOM_RELEASE_SOURCE_ID)!,
      release_hidden: true,
    };

    const resolved = resolveReleaseSources(
      createState({
        releaseSourceSettings: {
          enabledSourceIds: [WATCH_CUSTOM_RELEASE_SOURCE_ID],
          watchCustomReleaseRepos: [watchRepo],
          customReleaseRepos: [],
        },
      }),
    );

    expect(resolved.repositories).toHaveLength(0);
  });

  it('reports source memberships for unsubscribe prompts', () => {
    const starred = createRepository(1, 'owner/repo');
    const customRepo = createCustomReleaseRepository('owner/repo', CUSTOM_RELEASE_SOURCE_ID)!;

    const sources = getSourcesForReleaseRepository(
      createState({
        repositories: [starred],
        releaseSubscriptions: new Set([1]),
        releaseSourceSettings: {
          enabledSourceIds: [STARRED_RELEASE_SOURCE_ID, CUSTOM_RELEASE_SOURCE_ID],
          watchCustomReleaseRepos: [],
          customReleaseRepos: [customRepo],
        },
      }),
      {
        id: 1,
        name: 'repo',
        full_name: 'owner/repo',
      },
    );

    expect(sources).toEqual([STARRED_RELEASE_SOURCE_ID, CUSTOM_RELEASE_SOURCE_ID]);
  });

  it('reports disabled source memberships so unsubscribe removes hidden entries too', () => {
    const starred = createRepository(1, 'owner/repo');
    const customRepo = createCustomReleaseRepository('owner/repo', CUSTOM_RELEASE_SOURCE_ID)!;

    const sources = getSourcesForReleaseRepository(
      createState({
        repositories: [starred],
        releaseSubscriptions: new Set([1]),
        releaseSourceSettings: {
          enabledSourceIds: [STARRED_RELEASE_SOURCE_ID],
          watchCustomReleaseRepos: [],
          customReleaseRepos: [customRepo],
        },
      }),
      {
        id: 1,
        name: 'repo',
        full_name: 'owner/repo',
      },
    );

    expect(sources).toEqual([STARRED_RELEASE_SOURCE_ID, CUSTOM_RELEASE_SOURCE_ID]);
  });

  it('tracks active release sources per repository across starred, watch, and custom with enabled/hidden guards', () => {
    const repo = createRepository(1, 'Owner/Repo');
    const watchRepo = createCustomReleaseRepository('owner/repo', WATCH_CUSTOM_RELEASE_SOURCE_ID)!;
    const customRepo = createCustomReleaseRepository('OWNER/REPO', CUSTOM_RELEASE_SOURCE_ID)!;

    const fullState = createState({
      repositories: [repo],
      releaseSubscriptions: new Set([1]),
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
    const fullIndex = getCachedActiveReleaseSourceIndex(fullState);
    expect(getActiveReleaseSourcesFromIndex(repo, fullIndex)).toEqual([
      STARRED_RELEASE_SOURCE_ID,
      WATCH_CUSTOM_RELEASE_SOURCE_ID,
      CUSTOM_RELEASE_SOURCE_ID,
    ]);
    expect(isRepositoryTrackedInIndex(repo, fullIndex)).toBe(true);

    const hiddenAndDisabledState = createState({
      repositories: [repo],
      releaseSubscriptions: new Set<number>(),
      releaseSourceSettings: {
        enabledSourceIds: [STARRED_RELEASE_SOURCE_ID, WATCH_CUSTOM_RELEASE_SOURCE_ID],
        watchCustomReleaseRepos: [{ ...watchRepo, release_hidden: true }],
        customReleaseRepos: [customRepo],
      },
    });
    const hiddenAndDisabledIndex = getCachedActiveReleaseSourceIndex(hiddenAndDisabledState);
    expect(getActiveReleaseSourcesFromIndex(repo, hiddenAndDisabledIndex)).toEqual([]);
    expect(isRepositoryTrackedInIndex(repo, hiddenAndDisabledIndex)).toBe(false);
  });

  it('reuses cached ActiveReleaseSourceIndex for identical state references and undefined settings', () => {
    const releaseSubscriptions = new Set<number>([1]);
    const releaseSourceSettings = {
      enabledSourceIds: [STARRED_RELEASE_SOURCE_ID, CUSTOM_RELEASE_SOURCE_ID],
      watchCustomReleaseRepos: [],
      customReleaseRepos: [
        createCustomReleaseRepository('owner/custom-repo', CUSTOM_RELEASE_SOURCE_ID)!,
      ],
    };

    const firstIndex = getCachedActiveReleaseSourceIndex({
      releaseSubscriptions,
      releaseSourceSettings,
    });
    const secondIndex = getCachedActiveReleaseSourceIndex({
      releaseSubscriptions,
      releaseSourceSettings,
    });
    expect(secondIndex).toBe(firstIndex);

    const undefinedFirst = getCachedActiveReleaseSourceIndex({ releaseSubscriptions });
    const undefinedSecond = getCachedActiveReleaseSourceIndex({
      releaseSubscriptions,
      releaseSourceSettings: undefined,
    });
    expect(undefinedSecond).toBe(undefinedFirst);
    expect(undefinedFirst).not.toBe(firstIndex);
    expect(undefinedFirst.starredEnabled).toBe(true);
    expect(undefinedFirst.customEnabled).toBe(false);
  });

  it('invalidates cached ActiveReleaseSourceIndex when releaseSubscriptions or releaseSourceSettings changes', () => {
    const initialSubscriptions = new Set<number>([1]);
    const initialSettings = {
      enabledSourceIds: [STARRED_RELEASE_SOURCE_ID, CUSTOM_RELEASE_SOURCE_ID],
      watchCustomReleaseRepos: [],
      customReleaseRepos: [createCustomReleaseRepository('owner/alpha', CUSTOM_RELEASE_SOURCE_ID)!],
    };

    const initialIndex = getCachedActiveReleaseSourceIndex({
      releaseSubscriptions: initialSubscriptions,
      releaseSourceSettings: initialSettings,
    });

    const nextSubscriptions = new Set<number>([1, 2]);
    const indexAfterSubscriptionsChange = getCachedActiveReleaseSourceIndex({
      releaseSubscriptions: nextSubscriptions,
      releaseSourceSettings: initialSettings,
    });
    expect(indexAfterSubscriptionsChange).not.toBe(initialIndex);
    expect(indexAfterSubscriptionsChange.releaseSubscriptions.has(2)).toBe(true);

    const nextSettings = {
      ...initialSettings,
      customReleaseRepos: [createCustomReleaseRepository('owner/beta', CUSTOM_RELEASE_SOURCE_ID)!],
    };
    const indexAfterSettingsChange = getCachedActiveReleaseSourceIndex({
      releaseSubscriptions: nextSubscriptions,
      releaseSourceSettings: nextSettings,
    });
    expect(indexAfterSettingsChange).not.toBe(indexAfterSubscriptionsChange);
    expect(indexAfterSettingsChange.customKeys.has('owner/alpha')).toBe(false);
    expect(indexAfterSettingsChange.customKeys.has('owner/beta')).toBe(true);
  });

  it('parses multi-line, URL, and comma-separated custom repository inputs with dedupe and invalid tracking', () => {
    const raw = [
      '# My release watchlist',
      '',
      'owner/repo-a',
      'https://github.com/owner/repo-b/',
      'github.com/owner/repo-c.git, OWNER/REPO-A',
      'existing/repo',
      'not-a-valid-repo',
      'https://example.com/foo/bar',
    ].join('\n');

    const result = parseCustomReleaseRepositoriesInput(
      raw,
      CUSTOM_RELEASE_SOURCE_ID,
      ['Existing/Repo'],
      '2026-12-02T00:00:00.000Z',
    );

    expect(result.added.map((repo) => repo.full_name)).toEqual([
      'owner/repo-a',
      'owner/repo-b',
      'owner/repo-c',
    ]);
    expect(result.duplicates).toEqual(['OWNER/REPO-A', 'existing/repo']);
    expect(result.invalid).toEqual(['not-a-valid-repo', 'https://example.com/foo/bar']);
    expect(result.totalTokens).toBe(7);
  });

  it('returns empty result when input only contains whitespace or comments', () => {
    const result = parseCustomReleaseRepositoriesInput(
      '  \n# comment\n  ',
      CUSTOM_RELEASE_SOURCE_ID,
    );
    expect(result.added).toEqual([]);
    expect(result.duplicates).toEqual([]);
    expect(result.invalid).toEqual([]);
    expect(result.totalTokens).toBe(0);
  });

  it('exposes normalized entryKeys on ResolvedReleaseSources and uses O(1) lookup with fallback', () => {
    const starred = createRepository(1, 'Owner/Alpha');
    const customRepo = createCustomReleaseRepository('Other/Beta', CUSTOM_RELEASE_SOURCE_ID)!;

    const resolved = resolveReleaseSources(
      createState({
        repositories: [starred],
        releaseSubscriptions: new Set([1]),
        releaseSourceSettings: {
          enabledSourceIds: [STARRED_RELEASE_SOURCE_ID, CUSTOM_RELEASE_SOURCE_ID],
          watchCustomReleaseRepos: [],
          customReleaseRepos: [customRepo],
        },
      }),
    );

    expect(Array.from(resolved.entryKeys)).toEqual(['owner/alpha', 'other/beta']);

    const makeRelease = (fullName: string): Release => ({
      id: 1,
      tag_name: 'v1.0.0',
      name: 'v1.0.0',
      body: null,
      published_at: '2026-01-01T00:00:00.000Z',
      html_url: `https://github.com/${fullName}/releases/tag/v1.0.0`,
      assets: [],
      repository: { id: 1, name: fullName.split('/')[1], full_name: fullName },
    });

    const hasSpy = vi.spyOn(resolved.entryKeys, 'has');
    expect(releaseBelongsToResolvedSources(makeRelease('OWNER/ALPHA'), resolved)).toBe(true);
    expect(releaseBelongsToResolvedSources(makeRelease('other/beta'), resolved)).toBe(true);
    expect(releaseBelongsToResolvedSources(makeRelease('unknown/repo'), resolved)).toBe(false);
    expect(hasSpy).toHaveBeenCalledTimes(3);

    // Fallback path for synthetic fixtures without entryKeys
    expect(
      releaseBelongsToResolvedSources(makeRelease('OWNER/ALPHA'), { entries: resolved.entries }),
    ).toBe(true);
    expect(
      releaseBelongsToResolvedSources(makeRelease('unknown/repo'), { entries: resolved.entries }),
    ).toBe(false);
  });
});
