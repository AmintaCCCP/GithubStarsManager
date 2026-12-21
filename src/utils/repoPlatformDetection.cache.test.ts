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
  assetName: string,
): Pick<Release, 'repository' | 'assets' | 'published_at'> => ({
  repository: { id: repoId, full_name: `owner/repo-${repoId}`, name: `repo-${repoId}` },
  published_at: '2026-01-01T00:00:00.000Z',
  assets: [
    {
      id,
      name: assetName,
      size: 1024,
      download_count: 1,
      browser_download_url: `https://example.com/${assetName}`,
      content_type: 'application/octet-stream',
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
    },
  ],
});

describe('release platform index cache', () => {
  it('reuses the index for the same releases array reference', () => {
    const releases = [makeRelease(1, 1, 'app-arm64.dmg')];

    const first = getCachedReleasePlatformIndex(releases);
    const second = getCachedReleasePlatformIndex(releases);

    expect(second).toBe(first);
    expect(
      resolveRepositoryPlatformsFromIndex(makeRepo(1), getCachedReleasePlatformIndex(releases)),
    ).toEqual(['macos']);
  });

  it('rebuilds the index when the releases array reference changes', () => {
    const repo = makeRepo(1);
    const before = [makeRelease(1, 1, 'app-arm64.dmg')];
    const after = [makeRelease(2, 1, 'app-x64.exe')];

    expect(
      resolveRepositoryPlatformsFromIndex(repo, getCachedReleasePlatformIndex(before)),
    ).toEqual(['macos']);
    expect(
      resolveRepositoryPlatformsFromIndex(repo, getCachedReleasePlatformIndex(after)),
    ).toEqual(['windows']);
    expect(getCachedReleasePlatformIndex(after)).not.toBe(
      getCachedReleasePlatformIndex(before),
    );
  });

  it('does not write into the shared empty index', () => {
    const emptyIndex = getCachedReleasePlatformIndex([]);

    for (let id = 1; id <= 100; id += 1) {
      expect(resolveRepositoryPlatformsFromIndex(makeRepo(id), emptyIndex)).toEqual([]);
    }

    expect(emptyIndex.releasesByRepoId.size).toBe(0);
    expect(emptyIndex.signalsByRepoId.size).toBe(0);
  });
});
