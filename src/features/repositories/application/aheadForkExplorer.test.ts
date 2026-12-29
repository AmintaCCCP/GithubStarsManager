import { describe, expect, it } from 'vitest';
import {
  assessCommunityRelay,
  buildBaselineInfo,
  buildGitHubCompareUrl,
  buildGitRemoteAddCommand,
  filterAndSortAheadForks,
  filterEmptyShellForks,
  parseAheadForkAISummary,
  resolveAheadForkCacheHeadKey,
  type AheadForkItem,
} from './aheadForkExplorer';

describe('aheadForkExplorer domain logic', () => {
  it('filters out zero-commit empty shell forks where pushed_at <= created_at', () => {
    const forks = [
      { id: 1, created_at: '2025-01-01T00:00:00Z', pushed_at: '2025-01-01T00:00:00Z' },
      { id: 2, created_at: '2025-02-01T00:00:00Z', pushed_at: '2024-12-01T00:00:00Z' },
      { id: 3, created_at: '2025-01-01T00:00:00Z', pushed_at: '2025-03-15T12:00:00Z' },
    ];
    const result = filterEmptyShellForks(forks);
    expect(result.filteredEmptyCount).toBe(2);
    expect(result.candidates.map((f) => f.id)).toEqual([3]);
  });

  it('builds tag-independent baseline info with optional tag enrichment', () => {
    const tags = new Map<string, string>([['a1b2c3d4e5f67890', 'v2.4.0']]);
    const withoutTag = buildBaselineInfo(
      { sha: '1122334455667788', date: '2024-08-15T10:00:00Z' },
      24,
      tags,
    );
    expect(withoutTag).toEqual({
      sha: '1122334455667788',
      shortSha: '1122334',
      date: '2024-08-15T10:00:00Z',
      behindBy: 24,
      tagName: null,
    });

    const withTag = buildBaselineInfo(
      { sha: 'a1b2c3d4e5f67890', date: '2024-08-15T10:00:00Z' },
      7,
      tags,
    );
    expect(withTag?.tagName).toBe('v2.4.0');
    expect(withTag?.shortSha).toBe('a1b2c3d');
  });

  it('detects suspected community relay forks when base is archived or stale', () => {
    const nowMs = Date.parse('2026-06-01T00:00:00Z');
    const archivedBase = { archived: true, pushed_at: '2023-05-01T00:00:00Z' };
    const relay = assessCommunityRelay(
      archivedBase,
      {
        archived: false,
        pushed_at: '2026-05-10T00:00:00Z',
        stargazers_count: 42,
        aheadBy: 18,
      },
      nowMs,
    );
    expect(relay.isRelay).toBe(true);
    expect(relay.reasons).toEqual([
      'base-archived',
      'fork-recently-active',
      'fork-meaningful-ahead',
      'fork-community-stars',
    ]);

    const healthyBase = { archived: false, pushed_at: '2026-05-20T00:00:00Z' };
    const nonRelay = assessCommunityRelay(
      healthyBase,
      {
        archived: false,
        pushed_at: '2026-05-25T00:00:00Z',
        stargazers_count: 50,
        aheadBy: 20,
      },
      nowMs,
    );
    expect(nonRelay.isRelay).toBe(false);
    expect(nonRelay.reasons).toEqual([]);
  });

  it('filters onlyAhead and sorts by ahead, pushed, and stars', () => {
    const makeItem = (
      id: number,
      aheadBy: number,
      stars: number,
      pushedAt: string,
    ): AheadForkItem => ({
      id,
      repo: {
        id,
        name: `repo-${id}`,
        full_name: `user${id}/repo-${id}`,
        description: null,
        html_url: `https://github.com/user${id}/repo-${id}`,
        stargazers_count: stars,
        forks_count: 0,
        forks: 0,
        language: 'TypeScript',
        created_at: '2024-01-01T00:00:00Z',
        updated_at: pushedAt,
        pushed_at: pushedAt,
        default_branch: 'main',
        archived: false,
        fork: true,
        owner: { login: `user${id}`, avatar_url: '' },
        topics: [],
      },
      compareStatus: 'ready',
      aheadBy,
      behindBy: 2,
      totalCommits: aheadBy,
      headSha: `head-${id}`,
      baseSha: 'base-sha',
      compareHtmlUrl: '',
      baseline: null,
      commits: [],
      relay: { isRelay: false, reasons: [] },
    });

    const items = [
      makeItem(1, 0, 100, '2026-05-01T00:00:00Z'),
      makeItem(2, 5, 10, '2026-05-20T00:00:00Z'),
      makeItem(3, 12, 30, '2026-05-10T00:00:00Z'),
    ];

    expect(
      filterAndSortAheadForks(items, { onlyAhead: true, sortBy: 'ahead' }).map((i) => i.id),
    ).toEqual([3, 2]);
    expect(
      filterAndSortAheadForks(items, { onlyAhead: false, sortBy: 'stars' }).map((i) => i.id),
    ).toEqual([1, 3, 2]);
    expect(
      filterAndSortAheadForks(items, { onlyAhead: true, sortBy: 'pushed' }).map((i) => i.id),
    ).toEqual([2, 3]);
  });

  it('encodes compare URLs and builds safe git remote add commands', () => {
    expect(
      buildGitHubCompareUrl('org+1', 'repo name', 'release/v1.0', 'fork owner', 'feat/a b'),
    ).toBe('https://github.com/org%2B1/repo%20name/compare/release/v1.0...fork%20owner:feat/a%20b');
    expect(buildGitRemoteAddCommand('Alice_Dev', 'https://github.com/Alice_Dev/demo/')).toBe(
      'git remote add fork-alice_dev https://github.com/Alice_Dev/demo.git',
    );
  });

  it('parses structured JSON AI summary including fenced JSON blocks', () => {
    const raw = [
      '```json',
      JSON.stringify({
        oneLiner: 'Adds Wayland support and fixes memory leaks.',
        coreFeatures: ['Native Wayland backend'],
        bugFixesAndCompatibility: ['Fix crash on Node 24'],
        dependencyAndArchitecture: ['Upgrade Electron to 35'],
      }),
      '```',
    ].join('\n');

    const parsed = parseAheadForkAISummary(raw, '2026-06-01T00:00:00Z');
    expect(parsed).toEqual({
      oneLiner: 'Adds Wayland support and fixes memory leaks.',
      coreFeatures: ['Native Wayland backend'],
      bugFixesAndCompatibility: ['Fix crash on Node 24'],
      dependencyAndArchitecture: ['Upgrade Electron to 35'],
      generatedAt: '2026-06-01T00:00:00Z',
    });
    expect(parseAheadForkAISummary('not json')).toBeNull();
  });

  it('appends truncation marker and pushed_at to cache head key when aheadBy exceeds returned commits', () => {
    expect(
      resolveAheadForkCacheHeadKey({
        headSha: 'abc1234',
        aheadBy: 12,
        commitsCount: 12,
        pushedAt: '2026-12-01T00:00:00Z',
        commitsTruncated: false,
      }),
    ).toBe('abc1234');

    // When explicit head_commit.sha was available, commitsTruncated is false even if aheadBy > 250
    expect(
      resolveAheadForkCacheHeadKey({
        headSha: 'explicit-head-sha',
        aheadBy: 320,
        commitsCount: 250,
        pushedAt: '2026-12-01T00:00:00Z',
        commitsTruncated: false,
      }),
    ).toBe('explicit-head-sha');

    const keyBeforePush = resolveAheadForkCacheHeadKey({
      headSha: 'commit-250-sha',
      aheadBy: 320,
      commitsCount: 250,
      pushedAt: '2026-12-01T00:00:00Z',
      commitsTruncated: true,
    });
    const keyAfterPush = resolveAheadForkCacheHeadKey({
      headSha: 'commit-250-sha',
      aheadBy: 321,
      commitsCount: 250,
      pushedAt: '2026-12-15T12:00:00Z',
      commitsTruncated: true,
    });

    expect(keyBeforePush).toBe('commit-250-sha:truncated:320:2026-12-01T00:00:00Z');
    expect(keyAfterPush).toBe('commit-250-sha:truncated:321:2026-12-15T12:00:00Z');
    expect(keyBeforePush).not.toBe(keyAfterPush);
  });
});
