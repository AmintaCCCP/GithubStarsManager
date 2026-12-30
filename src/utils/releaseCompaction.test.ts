import { describe, expect, it } from 'vitest';
import type { Release } from '../types';
import {
  compactRelease,
  compactReleaseAsset,
  compactReleasesIfNeeded,
  MAX_PERSISTED_RELEASE_BODY_LENGTH,
} from './releaseCompaction';

function makeCompactRelease(id: number): Release {
  return {
    id,
    tag_name: `v1.0.${id}`,
    name: `Release ${id}`,
    body: 'Changelog summary',
    published_at: '2026-01-01T00:00:00Z',
    html_url: `https://github.com/org/repo/releases/tag/v1.0.${id}`,
    assets: [
      {
        id: id * 10,
        name: 'app.dmg',
        size: 1024,
        download_count: 5,
        browser_download_url: 'https://github.com/org/repo/releases/download/v1.0.0/app.dmg',
        content_type: 'application/octet-stream',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      },
    ],
    repository: {
      id: 100,
      full_name: 'org/repo',
      name: 'repo',
    },
  };
}

describe('releaseCompaction', () => {
  it('strips GitHub API uploader and extra metadata fields from release assets', () => {
    const rawAsset = {
      id: 1,
      name: 'bundle.tar.gz',
      size: 2048,
      download_count: 42,
      browser_download_url: 'https://example.com/bundle.tar.gz',
      content_type: 'application/gzip',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      url: 'https://api.github.com/repos/org/repo/releases/assets/1',
      node_id: 'RA_kwDO...',
      label: '',
      state: 'uploaded',
      uploader: {
        login: 'github-actions[bot]',
        id: 41898282,
        avatar_url: 'https://avatars.githubusercontent.com/in/15368?v=4',
        followers_url: 'https://api.github.com/users/github-actions/followers',
      },
    };

    const compacted = compactReleaseAsset(rawAsset as unknown as Release['assets'][number]);
    expect(Object.keys(compacted).sort()).toEqual([
      'browser_download_url',
      'content_type',
      'created_at',
      'download_count',
      'id',
      'name',
      'size',
      'updated_at',
    ]);
    expect(compacted.name).toBe('bundle.tar.gz');
    expect(compacted.size).toBe(2048);
  });

  it('caps oversized release bodies while preserving normal bodies', () => {
    const hugeBody = 'a'.repeat(MAX_PERSISTED_RELEASE_BODY_LENGTH + 5000);
    const release = { ...makeCompactRelease(1), body: hugeBody };
    const compacted = compactRelease(release);

    expect(compacted.body!.length).toBeLessThanOrEqual(MAX_PERSISTED_RELEASE_BODY_LENGTH);
    expect(compacted.body!.endsWith('…')).toBe(true);

    const list = [compacted];
    expect(compactReleasesIfNeeded(list)).toBe(list);
    expect(compactRelease(compacted)).toBe(compacted);
  });

  it('preserves GitHub asset digest for checksum verification', () => {
    const rawAsset = {
      ...makeCompactRelease(1).assets[0],
      digest: 'sha256:0123456789abcdef',
      uploader: { login: 'bot' },
    };
    const compactedAsset = compactReleaseAsset(rawAsset);
    expect(compactedAsset.digest).toBe('sha256:0123456789abcdef');

    const release = {
      ...makeCompactRelease(1),
      assets: [compactedAsset],
    };
    expect(compactRelease(release)).toBe(release);
  });

  it('preserves exact array reference when releases are already compact and unique', () => {
    const list = [makeCompactRelease(1), makeCompactRelease(2)];
    const result = compactReleasesIfNeeded(list);
    expect(result).toBe(list);
  });

  it('deduplicates by id and strips bloated fields from persisted releases', () => {
    const bloated = {
      ...makeCompactRelease(1),
      author: { login: 'bot', url: 'https://api.github.com/users/bot' },
      assets: [
        {
          ...makeCompactRelease(1).assets[0],
          uploader: { login: 'bot' },
        },
      ],
    } as unknown as Release;

    const result = compactReleasesIfNeeded([bloated, makeCompactRelease(1), makeCompactRelease(2)]);
    expect(result).toHaveLength(2);
    expect(result[0]).not.toHaveProperty('author');
    expect(result[0].assets[0]).not.toHaveProperty('uploader');
  });
});
