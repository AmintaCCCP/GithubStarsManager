import { describe, expect, it } from 'vitest';
import type { Release, Repository } from '../types';
import {
  getCachedReleasePlatformIndex,
  resolveRepositoryPlatformsFromIndex,
} from './repoPlatformDetection';

const makeRepo = (id: number): Repository => ({
  id,
  name: `repo-${id}`,
  full_name: `owner/repo-${id}`,
  description: `Tool ${id} for developers`,
  html_url: `https://github.com/owner/repo-${id}`,
  stargazers_count: 100 + id,
  forks_count: 10,
  forks: 10,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  pushed_at: '2026-01-01T00:00:00.000Z',
  owner: { login: 'owner', avatar_url: '' },
  topics: [],
});

const makeRelease = (
  id: number,
  repoId: number,
): Pick<Release, 'repository' | 'assets' | 'published_at'> => ({
  repository: { id: repoId, full_name: `owner/repo-${repoId}`, name: `repo-${repoId}` },
  published_at: new Date(Date.UTC(2026, 0, 1 + (id % 28))).toISOString(),
  assets: [
    {
      id: id * 10 + 1,
      name: `app-v${id}-arm64.dmg`,
      size: 1024,
      download_count: 1,
      browser_download_url: `https://example.com/app-v${id}-arm64.dmg`,
      content_type: 'application/octet-stream',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    },
    {
      id: id * 10 + 2,
      name: `app-v${id}-x64.exe`,
      size: 1024,
      download_count: 1,
      browser_download_url: `https://example.com/app-v${id}-x64.exe`,
      content_type: 'application/octet-stream',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    },
  ],
});

describe('repoPlatformDetection benchmark', () => {
  it('resolves platforms for 200 cards across 1000 releases in O(N_releases + N_cards)', () => {
    const cardCount = 200;
    const releaseCount = 1000;
    const repos = Array.from({ length: cardCount }, (_, i) => makeRepo(i + 1));
    const releases = Array.from({ length: releaseCount }, (_, i) =>
      makeRelease(i + 1, (i % cardCount) + 1),
    );

    // Count how many times release elements are accessed via Proxy
    let releaseElementReads = 0;
    const trackedReleases = new Proxy(releases, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          releaseElementReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });

    const start = performance.now();
    const results = repos.map((repo) =>
      resolveRepositoryPlatformsFromIndex(repo, getCachedReleasePlatformIndex(trackedReleases)),
    );
    const elapsedMs = performance.now() - start;

    console.info(
      `[bench] platform resolution (200 cards x 1000 releases): ${elapsedMs.toFixed(2)}ms, release element reads=${releaseElementReads}`,
    );

    expect(results).toHaveLength(cardCount);
    expect(results[0]).toEqual(['macos', 'windows']);
    // O(N_releases) scan = 1000 reads instead of O(N_cards * N_releases) = 200,000 reads
    expect(releaseElementReads).toBeLessThanOrEqual(releaseCount * 2);
  });
});
