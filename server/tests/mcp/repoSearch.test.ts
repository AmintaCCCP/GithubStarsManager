import { describe, it, expect, vi } from 'vitest';
import {
  applyRepoFilters,
  performBasicTextSearch,
  searchRepositories,
  projectRepoForAgent,
  matchesRepoFilters,
  type McpRepository,
  type McpSearchFilters,
} from '../../src/mcp/repoSearch.js';
import { releasesForRepository } from '../../src/mcp/repoHealth.js';

function repo(
  partial: Partial<McpRepository> & Pick<McpRepository, 'id' | 'name' | 'full_name'>,
): McpRepository {
  return {
    description: null,
    html_url: `https://github.com/${partial.full_name}`,
    stargazers_count: 10,
    language: 'TS',
    topics: [],
    ...partial,
  };
}

const sample = [
  repo({
    id: 1,
    name: 'alpha',
    full_name: 'acme/alpha',
    ai_summary: 'CRDT offline sync',
    ai_tags: ['crdt'],
    stargazers_count: 100,
  }),
  repo({
    id: 2,
    name: 'beta',
    full_name: 'acme/beta',
    description: 'webdav',
    custom_category: 'tools',
    stargazers_count: 5,
  }),
];

describe('mcp repoSearch', () => {
  it('searches AI summary keywords', () => {
    const hits = performBasicTextSearch(sample, 'crdt offline');
    expect(hits.map((r) => r.id)).toEqual([1]);
  });

  it('paginates and filters category', () => {
    const { items, total } = searchRepositories(sample, { category: 'tools', limit: 10 });
    expect(total).toBe(1);
    expect(items[0].full_name).toBe('acme/beta');
  });

  it('projects compact agent payload', () => {
    const p = projectRepoForAgent(sample[0], { summaryMaxChars: 10 });
    expect(String(p.ai_summary).length).toBeLessThanOrEqual(11);
  });

  it('matches the approved vector filters with the same semantics as keyword search', () => {
    const candidate = repo({
      id: 3,
      name: 'gamma',
      full_name: 'acme/gamma',
      language: 'TypeScript',
      topics: ['retrieval'],
      ai_tags: ['commerce'],
      ai_platforms: ['linux'],
      license: 'MIT',
      custom_category: 'infrastructure',
      stargazers_count: 120,
      analyzed_at: '2026-09-01T00:00:00.000Z',
      analysis_failed: false,
      subscribed_to_releases: true,
    });

    expect(
      matchesRepoFilters(candidate, {
        languages: ['TypeScript'],
        tags: ['retrieval'],
        platforms: ['linux'],
        licenses: ['MIT'],
        category: 'infrastructure',
        minStars: 100,
        maxStars: 200,
        isAnalyzed: true,
        isSubscribed: true,
      }),
    ).toBe(true);
    expect(matchesRepoFilters(candidate, { isAnalyzed: false })).toBe(false);
    expect(matchesRepoFilters(candidate, { isSubscribed: false })).toBe(false);
    expect(matchesRepoFilters(candidate, { maxStars: 119 })).toBe(false);
    expect(
      matchesRepoFilters(
        { ...candidate, analyzed_at: '2026-09-01T00:00:00.000Z', analysis_failed: true },
        { isAnalyzed: false },
      ),
    ).toBe(false);
  });

  it('preserves ordering across all sort modes, directions, ties, and null/invalid dates without mutating input', () => {
    const fixtures = [
      repo({
        id: 1,
        name: 'Zulu',
        full_name: 'acme/zulu',
        stargazers_count: 50,
        pushed_at: '2025-03-01T00:00:00.000Z',
        updated_at: '2025-03-01T00:00:00.000Z',
        starred_at: '2026-01-10T00:00:00.000Z',
        created_at: '2022-05-01T00:00:00.000Z',
      }),
      repo({
        id: 2,
        name: 'alpha',
        full_name: 'acme/alpha',
        stargazers_count: 200,
        pushed_at: null,
        updated_at: '2026-06-01T00:00:00.000Z',
        starred_at: null,
        created_at: '2024-01-01T00:00:00.000Z',
      }),
      repo({
        id: 3,
        name: 'Alpha',
        full_name: 'beta/alpha',
        stargazers_count: 200,
        pushed_at: '2026-06-01T00:00:00.000Z',
        updated_at: '2025-01-01T00:00:00.000Z',
        starred_at: '2026-05-01T00:00:00.000Z',
        created_at: null,
      }),
      repo({
        id: 4,
        name: 'mid',
        full_name: 'acme/mid',
        stargazers_count: 100,
        pushed_at: '2025-03-01T00:00:00.000Z',
        updated_at: '2025-03-01T00:00:00.000Z',
        starred_at: '2026-01-10T00:00:00.000Z',
        created_at: '2022-05-01T00:00:00.000Z',
      }),
    ];
    const originalOrder = fixtures.map((r) => r.id);

    expect(
      applyRepoFilters(fixtures, { sortBy: 'stars', sortOrder: 'desc' }).map((r) => r.id),
    ).toEqual([2, 3, 4, 1]);
    expect(
      applyRepoFilters(fixtures, { sortBy: 'stars', sortOrder: 'asc' }).map((r) => r.id),
    ).toEqual([1, 4, 2, 3]);
    expect(
      applyRepoFilters(fixtures, { sortBy: 'updated', sortOrder: 'desc' }).map((r) => r.id),
    ).toEqual([2, 3, 4, 1]);
    expect(
      applyRepoFilters(fixtures, { sortBy: 'updated', sortOrder: 'asc' }).map((r) => r.id),
    ).toEqual([4, 1, 2, 3]);
    expect(
      applyRepoFilters(fixtures, { sortBy: 'name', sortOrder: 'asc' }).map((r) => r.id),
    ).toEqual([2, 3, 4, 1]);
    expect(
      applyRepoFilters(fixtures, { sortBy: 'name', sortOrder: 'desc' }).map((r) => r.id),
    ).toEqual([1, 4, 2, 3]);
    expect(
      applyRepoFilters(fixtures, { sortBy: 'starred', sortOrder: 'desc' }).map((r) => r.id),
    ).toEqual([3, 4, 1, 2]);
    expect(
      applyRepoFilters(fixtures, { sortBy: 'created', sortOrder: 'desc' }).map((r) => r.id),
    ).toEqual([2, 4, 1, 3]);
    expect(
      applyRepoFilters(fixtures, {
        sortBy: 'unknown' as McpSearchFilters['sortBy'],
        sortOrder: 'desc',
      }).map((r) => r.id),
    ).toEqual([2, 3, 4, 1]);
    expect(fixtures.map((r) => r.id)).toEqual(originalOrder);
  });

  it('evaluates sort keys once per filtered repository instead of per comparison', () => {
    const count = 64;
    for (const sortBy of ['updated', 'starred', 'created'] as const) {
      const fixtures = Array.from({ length: count }, (_, index) => {
        const iso = new Date(
          Date.UTC(2025, 0, 1) + ((index * 19) % count) * 86_400_000,
        ).toISOString();
        return repo({
          id: index + 1,
          name: `repo-${index + 1}`,
          full_name: `acme/repo-${index + 1}`,
          pushed_at: iso,
          updated_at: iso,
          starred_at: iso,
          created_at: iso,
        });
      });

      const getTimeSpy = vi.spyOn(Date.prototype, 'getTime');
      try {
        const sorted = applyRepoFilters(fixtures, { sortBy, sortOrder: 'desc' });
        expect(sorted).toHaveLength(count);
        expect(getTimeSpy).toHaveBeenCalledTimes(count);
      } finally {
        getTimeSpy.mockRestore();
      }
    }

    let nameReads = 0;
    const nameFixtures = Array.from({ length: count }, (_, index) => {
      const value = `Repo-${String((index * 19) % count).padStart(3, '0')}`;
      const item = repo({
        id: index + 1,
        name: value,
        full_name: `acme/repo-${index + 1}`,
      });
      Object.defineProperty(item, 'name', {
        enumerable: true,
        get() {
          nameReads += 1;
          return value;
        },
      });
      return item;
    });
    const sortedByName = applyRepoFilters(nameFixtures, { sortBy: 'name', sortOrder: 'asc' });
    expect(sortedByName).toHaveLength(count);
    expect(nameReads).toBe(count);
  });

  it('parses each matching release date at most once in releasesForRepository without mutating input', () => {
    const releases = Array.from({ length: 40 }, (_, index) => ({
      repo_id: index % 4 === 0 ? 99 : 1,
      tag_name: `v1.${index}.0`,
      published_at:
        index % 7 === 0
          ? 'not-a-date'
          : new Date(Date.UTC(2025, 0, 1) + ((index * 17) % 40) * 86_400_000).toISOString(),
      prerelease: false,
    }));
    const snapshotTags = releases.map((item) => item.tag_name);
    const matchingCount = releases.filter((item) => item.repo_id === 1).length;

    const parseSpy = vi.spyOn(Date, 'parse');
    try {
      const sorted = releasesForRepository(releases, 1);
      expect(sorted.length).toBeGreaterThan(10);
      expect(parseSpy.mock.calls.length).toBeLessThanOrEqual(matchingCount);
      for (let i = 1; i < sorted.length; i += 1) {
        expect(Date.parse(sorted[i - 1].published_at ?? '')).toBeGreaterThanOrEqual(
          Date.parse(sorted[i].published_at ?? ''),
        );
      }
      expect(releases.map((item) => item.tag_name)).toEqual(snapshotTags);
    } finally {
      parseSpy.mockRestore();
    }
  });
});
