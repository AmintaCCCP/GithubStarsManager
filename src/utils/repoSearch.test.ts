import { describe, it, expect, vi } from 'vitest';
import type { Repository } from '../types';
import {
  performBasicTextSearch,
  applyRepoFilters,
  sortRepositories,
  searchRepositories,
  projectRepoForAgent,
  buildLanguageFacets,
  buildTagFacets,
  countActiveFilters,
  hasActiveQueryOrFilters,
  createResetSearchFilters,
  REPO_SEARCH_MATCH_PRIORITY,
  getRepoNameMatchPriority,
} from './repoSearch';
import { NO_LICENSE_SENTINEL, normalizeLicense } from './licenseFilter';
import {
  CUSTOM_RELEASE_SOURCE_ID,
  STARRED_RELEASE_SOURCE_ID,
  WATCH_CUSTOM_RELEASE_SOURCE_ID,
  createCustomReleaseRepository,
} from './releaseSources';

function makeRepo(
  partial: Partial<Repository> & Pick<Repository, 'id' | 'name' | 'full_name'>,
): Repository {
  return {
    description: null,
    html_url: `https://github.com/${partial.full_name}`,
    stargazers_count: 100,
    forks_count: 10,
    forks: 10,
    language: 'TypeScript',
    created_at: '2024-01-01T00:00:00Z',
    updated_at: '2024-06-01T00:00:00Z',
    pushed_at: '2024-06-01T00:00:00Z',
    owner: { login: 'owner', avatar_url: '' },
    topics: [],
    ...partial,
  };
}

const sample: Repository[] = [
  makeRepo({
    id: 1,
    name: 'alpha',
    full_name: 'acme/alpha',
    description: 'offline first CRDT',
    language: 'Rust',
    stargazers_count: 500,
    ai_summary: 'A CRDT library for sync',
    ai_tags: ['crdt', 'sync'],
    ai_platforms: ['cli'],
    topics: ['database'],
    license: 'MIT',
  }),
  makeRepo({
    id: 2,
    name: 'beta',
    full_name: 'acme/beta',
    description: 'webdav client',
    language: 'TypeScript',
    stargazers_count: 50,
    ai_tags: ['webdav'],
    custom_category: 'tools',
    license: 'GPL-3.0',
  }),
  makeRepo({
    id: 3,
    name: 'gamma',
    full_name: 'acme/gamma',
    description: 'ssrf helper',
    language: 'Go',
    stargazers_count: 200,
    analyzed_at: '2024-01-01',
    analysis_failed: true,
    license: 'NOASSERTION',
  }),
];

describe('performBasicTextSearch', () => {
  it('matches AND of words across AI fields', () => {
    const hits = performBasicTextSearch(sample, 'crdt sync');
    expect(hits.map((r) => r.id)).toEqual([1]);
  });

  it('matches custom tags and topics', () => {
    const hits = performBasicTextSearch(sample, 'database');
    expect(hits.map((r) => r.id)).toEqual([1]);
  });

  it('returns all for empty query', () => {
    expect(performBasicTextSearch(sample, '  ').length).toBe(3);
  });
});

describe('applyRepoFilters', () => {
  it('filters by language and min stars', () => {
    const hits = applyRepoFilters(sample, { languages: ['Rust'], minStars: 100 });
    expect(hits.map((r) => r.id)).toEqual([1]);
  });

  it('filters by tags across ai/topics/custom', () => {
    const hits = applyRepoFilters(sample, { tags: ['webdav'] });
    expect(hits.map((r) => r.id)).toEqual([2]);
  });

  it('sorts by stars desc by default', () => {
    const hits = applyRepoFilters(sample, { sortBy: 'stars', sortOrder: 'desc' });
    expect(hits.map((r) => r.id)).toEqual([1, 3, 2]);
  });

  it('sorts recently updated repositories by GitHub pushed_at (last code change)', () => {
    const repositories = [
      makeRepo({
        id: 10,
        name: 'older-push',
        full_name: 'acme/older-push',
        updated_at: '2026-05-01T00:00:00Z',
        pushed_at: '2026-01-01T00:00:00Z',
      }),
      makeRepo({
        id: 11,
        name: 'newer-push',
        full_name: 'acme/newer-push',
        updated_at: '2026-02-01T00:00:00Z',
        pushed_at: '2026-06-01T00:00:00Z',
      }),
    ];

    const hits = applyRepoFilters(repositories, { sortBy: 'updated', sortOrder: 'desc' });
    expect(hits.map((repository) => repository.id)).toEqual([11, 10]);
  });

  it('falls back to updated_at when pushed_at is missing', () => {
    const repositories = [
      makeRepo({
        id: 20,
        name: 'no-push',
        full_name: 'acme/no-push',
        updated_at: '2026-06-01T00:00:00Z',
        pushed_at: '',
      }),
      makeRepo({
        id: 21,
        name: 'has-push',
        full_name: 'acme/has-push',
        updated_at: '2026-01-01T00:00:00Z',
        pushed_at: '2026-02-01T00:00:00Z',
      }),
    ];

    const hits = applyRepoFilters(repositories, { sortBy: 'updated', sortOrder: 'desc' });
    expect(hits.map((repository) => repository.id)).toEqual([20, 21]);
  });

  it('falls back to updated_at when pushed_at is invalid', () => {
    const repositories = [
      makeRepo({
        id: 30,
        name: 'bad-push',
        full_name: 'acme/bad-push',
        updated_at: '2026-06-01T00:00:00Z',
        pushed_at: 'not-a-date',
      }),
      makeRepo({
        id: 31,
        name: 'has-push',
        full_name: 'acme/has-push',
        updated_at: '2026-01-01T00:00:00Z',
        pushed_at: '2026-02-01T00:00:00Z',
      }),
    ];

    const hits = applyRepoFilters(repositories, { sortBy: 'updated', sortOrder: 'desc' });
    expect(hits.map((repository) => repository.id)).toEqual([30, 31]);
  });

  it('filters by SPDX id license', () => {
    const hits = applyRepoFilters(sample, { licenses: ['MIT'] });
    expect(hits.map((r) => r.id)).toEqual([1]);
  });

  it('aggregates no-license repos via the sentinel', () => {
    // normalizeLicense collapses every no-license shape to the sentinel, so the
    // "no license" UI bucket is a single stable key regardless of how GitHub
    // reports the absence: null/'Other' (key-only licenses)/'NOASSERTION'/
    // 'none'/''/and mixed-case 'noassertion' all collapse to NO_LICENSE_SENTINEL.
    expect(normalizeLicense(null)).toBe(NO_LICENSE_SENTINEL);
    expect(normalizeLicense('NOASSERTION')).toBe(NO_LICENSE_SENTINEL);
    expect(normalizeLicense('Other')).toBe(NO_LICENSE_SENTINEL);
    expect(normalizeLicense('none')).toBe(NO_LICENSE_SENTINEL);
    expect(normalizeLicense('')).toBe(NO_LICENSE_SENTINEL);
    expect(normalizeLicense('noassertion')).toBe(NO_LICENSE_SENTINEL);
    expect(normalizeLicense('NoAssertion')).toBe(NO_LICENSE_SENTINEL);

    // A repo whose stored license collapses to the sentinel is matched by the
    // "no license" filter. (sample[2] carries license: 'NOASSERTION' → sentinel.)
    const hits = applyRepoFilters(sample, { licenses: [NO_LICENSE_SENTINEL] });
    expect(hits.map((r) => r.id)).toEqual([3]);
  });

  it('filters by isSubscribed uniformly across starred, watch, and custom release sources', () => {
    const releaseSourceSettings = {
      enabledSourceIds: [
        STARRED_RELEASE_SOURCE_ID,
        WATCH_CUSTOM_RELEASE_SOURCE_ID,
        CUSTOM_RELEASE_SOURCE_ID,
      ],
      watchCustomReleaseRepos: [
        createCustomReleaseRepository('ACME/Beta', WATCH_CUSTOM_RELEASE_SOURCE_ID)!,
        {
          ...createCustomReleaseRepository('acme/gamma', WATCH_CUSTOM_RELEASE_SOURCE_ID)!,
          release_hidden: true,
        },
      ],
      customReleaseRepos: [createCustomReleaseRepository('acme/gamma', CUSTOM_RELEASE_SOURCE_ID)!],
    };

    const subscribed = applyRepoFilters(
      sample,
      { isSubscribed: true },
      { releaseSubscriptions: new Set([1]), releaseSourceSettings },
    );
    expect(subscribed.map((r) => r.id)).toEqual([1, 3, 2]);

    const onlyStarredEnabled = {
      ...releaseSourceSettings,
      enabledSourceIds: [STARRED_RELEASE_SOURCE_ID],
    };
    const notSubscribed = applyRepoFilters(
      sample,
      { isSubscribed: false },
      { releaseSubscriptions: new Set([1]), releaseSourceSettings: onlyStarredEnabled },
    );
    expect(notSubscribed.map((r) => r.id)).toEqual([3, 2]);
  });

  it('filters across topics, custom_tags, platforms, and multiple languages via Set lookups', () => {
    const customTagged = makeRepo({
      id: 4,
      name: 'delta',
      full_name: 'acme/delta',
      language: 'Python',
      stargazers_count: 150,
      custom_tags: ['workflow'],
      ai_platforms: ['web'],
    });
    const list = [...sample, customTagged];

    expect(applyRepoFilters(list, { tags: ['database', 'workflow'] }).map((r) => r.id)).toEqual([
      1, 4,
    ]);
    expect(applyRepoFilters(list, { platforms: ['cli', 'web'] }).map((r) => r.id)).toEqual([1, 4]);
    expect(applyRepoFilters(list, { languages: ['Rust', 'Python'] }).map((r) => r.id)).toEqual([
      1, 4,
    ]);
  });
});

describe('sortRepositories', () => {
  it('precomputes Date.parse and toLocaleLowerCase keys once per repository instead of per comparison', () => {
    const count = 200;
    const base = Date.parse('2024-01-01T00:00:00Z');
    const repos: Repository[] = Array.from({ length: count }, (_, i) => {
      const ts = new Date(base + ((i * 7919) % count) * 86_400_000).toISOString();
      return makeRepo({
        id: i + 1,
        name: `Repo-${(i * 37) % count}`,
        full_name: `owner/Repo-${(i * 37) % count}-${i}`,
        stargazers_count: (i * 53) % count,
        created_at: ts,
        updated_at: ts,
        pushed_at: ts,
        starred_at: ts,
      });
    });

    const dateParseSpy = vi.spyOn(Date, 'parse');
    const toLowerSpy = vi.spyOn(String.prototype, 'toLocaleLowerCase');

    try {
      dateParseSpy.mockClear();
      sortRepositories(repos, 'updated', 'desc');
      expect(dateParseSpy.mock.calls.length).toBeLessThanOrEqual(count);

      dateParseSpy.mockClear();
      sortRepositories(repos, 'starred', 'asc');
      expect(dateParseSpy.mock.calls.length).toBeLessThanOrEqual(count);

      dateParseSpy.mockClear();
      sortRepositories(repos, 'created', 'desc');
      expect(dateParseSpy.mock.calls.length).toBeLessThanOrEqual(count);

      toLowerSpy.mockClear();
      sortRepositories(repos, 'name', 'asc');
      expect(toLowerSpy.mock.calls.length).toBeLessThanOrEqual(count);
    } finally {
      dateParseSpy.mockRestore();
      toLowerSpy.mockRestore();
    }
  });

  it('preserves exact ordering across all five sort modes, both directions, and full_name tie-breaker', () => {
    const repos = [
      makeRepo({
        id: 1,
        name: 'Bravo',
        full_name: 'org-b/bravo',
        stargazers_count: 100,
        pushed_at: '2025-02-01T00:00:00Z',
        starred_at: '2025-03-01T00:00:00Z',
        created_at: '2023-01-01T00:00:00Z',
      }),
      makeRepo({
        id: 2,
        name: 'alpha',
        full_name: 'org-a/alpha',
        stargazers_count: 100,
        pushed_at: '2025-03-01T00:00:00Z',
        starred_at: '2025-01-01T00:00:00Z',
        created_at: '2024-01-01T00:00:00Z',
      }),
      makeRepo({
        id: 3,
        name: 'charlie',
        full_name: 'org-c/charlie',
        stargazers_count: 300,
        pushed_at: '2025-01-01T00:00:00Z',
        starred_at: '2025-02-01T00:00:00Z',
        created_at: '2022-01-01T00:00:00Z',
      }),
    ];

    expect(sortRepositories(repos, 'stars', 'desc').map((r) => r.id)).toEqual([3, 2, 1]);
    expect(sortRepositories(repos, 'stars', 'asc').map((r) => r.id)).toEqual([2, 1, 3]);
    expect(sortRepositories(repos, 'updated', 'desc').map((r) => r.id)).toEqual([2, 1, 3]);
    expect(sortRepositories(repos, 'updated', 'asc').map((r) => r.id)).toEqual([3, 1, 2]);
    expect(sortRepositories(repos, 'name', 'asc').map((r) => r.id)).toEqual([2, 1, 3]);
    expect(sortRepositories(repos, 'name', 'desc').map((r) => r.id)).toEqual([3, 1, 2]);
    expect(sortRepositories(repos, 'starred', 'desc').map((r) => r.id)).toEqual([1, 3, 2]);
    expect(sortRepositories(repos, 'starred', 'asc').map((r) => r.id)).toEqual([2, 3, 1]);
    expect(sortRepositories(repos, 'created', 'desc').map((r) => r.id)).toEqual([2, 1, 3]);
    expect(sortRepositories(repos, 'created', 'asc').map((r) => r.id)).toEqual([3, 1, 2]);
  });

  it('prioritizes exact > prefix > name contains > non-name field hits regardless of star count', () => {
    const repos = [
      makeRepo({
        id: 1,
        name: 'ui-framework',
        full_name: 'org/ui-framework',
        description: 'inspired by react',
        stargazers_count: 90000,
      }),
      makeRepo({
        id: 2,
        name: 'ai-helper',
        full_name: 'org/ai-helper',
        ai_summary: 'Summarizes react projects',
        stargazers_count: 80000,
      }),
      makeRepo({
        id: 3,
        name: 'note-repo',
        full_name: 'org/note-repo',
        custom_notes: 'Personal notes on react',
        stargazers_count: 70000,
      }),
      makeRepo({
        id: 4,
        name: 'tagged-repo',
        full_name: 'org/tagged-repo',
        topics: ['react'],
        ai_tags: ['react'],
        custom_tags: ['react'],
        stargazers_count: 60000,
      }),
      makeRepo({
        id: 5,
        name: 'owner-only',
        full_name: 'react/owner-only',
        owner: { login: 'react', avatar_url: '' },
        stargazers_count: 50000,
      }),
      makeRepo({
        id: 6,
        name: 'my-react-kit',
        full_name: 'someone/my-react-kit',
        stargazers_count: 100,
      }),
      makeRepo({
        id: 7,
        name: 'react-router',
        full_name: 'remix-run/react-router',
        stargazers_count: 50,
      }),
      makeRepo({
        id: 8,
        name: 'react',
        full_name: 'facebook/react',
        stargazers_count: 10,
      }),
    ];

    const sorted = sortRepositories(repos, 'stars', 'desc', 'react');
    expect(sorted.map((r) => r.id)).toEqual([8, 7, 6, 1, 2, 3, 4, 5]);
    expect(getRepoNameMatchPriority(repos[7], 'react')).toBe(REPO_SEARCH_MATCH_PRIORITY.EXACT_NAME);
    expect(getRepoNameMatchPriority(repos[6], 'react')).toBe(
      REPO_SEARCH_MATCH_PRIORITY.PREFIX_NAME,
    );
    expect(getRepoNameMatchPriority(repos[5], 'react')).toBe(
      REPO_SEARCH_MATCH_PRIORITY.CONTAINS_NAME,
    );
    expect(getRepoNameMatchPriority(repos[4], 'react')).toBe(
      REPO_SEARCH_MATCH_PRIORITY.OTHER_FIELD,
    );
  });

  it('prioritizes custom_alias and full_name short name matches over non-name hits (case-insensitive)', () => {
    const repos = [
      makeRepo({
        id: 1,
        name: 'desc-hit',
        full_name: 'org/desc-hit',
        description: 'Gateway proxy service',
        stargazers_count: 5000,
      }),
      makeRepo({
        id: 2,
        name: 'internal-core',
        full_name: 'org/internal-core',
        custom_alias: 'My-Gateway-Tool',
        stargazers_count: 100,
      }),
      makeRepo({
        id: 3,
        name: 'edge-node',
        full_name: 'org/edge-node',
        custom_alias: 'Gateway-Pro',
        stargazers_count: 50,
      }),
      makeRepo({
        id: 4,
        name: 'caddy',
        full_name: 'caddyserver/caddy',
        custom_alias: 'GATEWAY',
        stargazers_count: 10,
      }),
      makeRepo({
        id: 5,
        name: 'display-only',
        full_name: 'org/gateway-short',
        stargazers_count: 200,
      }),
    ];

    const sorted = sortRepositories(repos, 'stars', 'desc', 'gAtEwAy');
    // Exact: 4 (alias GATEWAY)
    // Prefix: 5 (short name gateway-short, 200 stars) > 3 (alias Gateway-Pro, 50 stars)
    // Contains: 2 (alias My-Gateway-Tool)
    // Other: 1 (description)
    expect(sorted.map((r) => r.id)).toEqual([4, 5, 3, 2, 1]);
  });

  it('supports full_name exact/prefix/contains matching when query contains slash', () => {
    const repos = [
      makeRepo({
        id: 1,
        name: 'notes',
        full_name: 'other/notes',
        custom_notes: 'forked from acme/alpha',
        stargazers_count: 9999,
      }),
      makeRepo({
        id: 2,
        name: 'alpha-ext',
        full_name: 'my-acme/alpha-ext',
        stargazers_count: 500,
      }),
      makeRepo({
        id: 3,
        name: 'alpha-cli',
        full_name: 'acme/alpha-cli',
        stargazers_count: 200,
      }),
      makeRepo({
        id: 4,
        name: 'alpha',
        full_name: 'acme/alpha',
        stargazers_count: 10,
      }),
    ];

    expect(sortRepositories(repos, 'stars', 'desc', 'ACME/ALPHA').map((r) => r.id)).toEqual([
      4, 3, 2, 1,
    ]);
  });

  it('ranks multi-word queries cleanly: exact > all-words prefix > all-words contains > partial name > other fields', () => {
    const repos = [
      makeRepo({
        id: 1,
        name: 'toolkit',
        full_name: 'org/toolkit',
        description: 'github star manager utility',
        stargazers_count: 9000,
      }),
      makeRepo({
        id: 2,
        name: 'star-sync',
        full_name: 'org/star-sync',
        description: 'manager for repos',
        stargazers_count: 5000,
      }),
      makeRepo({
        id: 3,
        name: 'my-star-manager',
        full_name: 'org/my-star-manager',
        stargazers_count: 3000,
      }),
      makeRepo({
        id: 4,
        name: 'star-manager-cli',
        full_name: 'org/star-manager-cli',
        stargazers_count: 200,
      }),
      makeRepo({
        id: 5,
        name: 'gsm',
        full_name: 'org/gsm',
        custom_alias: 'Star Manager',
        stargazers_count: 10,
      }),
    ];

    expect(sortRepositories(repos, 'stars', 'desc', 'star   manager').map((r) => r.id)).toEqual([
      5, 4, 3, 2, 1,
    ]);
    expect(getRepoNameMatchPriority(repos[4], 'star manager')).toBe(
      REPO_SEARCH_MATCH_PRIORITY.EXACT_NAME,
    );
    expect(getRepoNameMatchPriority(repos[3], 'star manager')).toBe(
      REPO_SEARCH_MATCH_PRIORITY.PREFIX_NAME,
    );
    expect(getRepoNameMatchPriority(repos[2], 'star manager')).toBe(
      REPO_SEARCH_MATCH_PRIORITY.CONTAINS_NAME,
    );
    expect(getRepoNameMatchPriority(repos[1], 'star manager')).toBe(
      REPO_SEARCH_MATCH_PRIORITY.PARTIAL_NAME,
    );
    expect(getRepoNameMatchPriority(repos[0], 'star manager')).toBe(
      REPO_SEARCH_MATCH_PRIORITY.OTHER_FIELD,
    );
  });

  it('preserves user sortBy and sortOrder within the same priority tier', () => {
    const repos = [
      makeRepo({
        id: 1,
        name: 'vite-plugin-a',
        full_name: 'org/vite-plugin-a',
        stargazers_count: 300,
        pushed_at: '2025-01-01T00:00:00Z',
      }),
      makeRepo({
        id: 2,
        name: 'vite-plugin-b',
        full_name: 'org/vite-plugin-b',
        stargazers_count: 100,
        pushed_at: '2025-06-01T00:00:00Z',
      }),
      makeRepo({
        id: 3,
        name: 'bundler',
        full_name: 'org/bundler',
        description: 'works with vite',
        stargazers_count: 5000,
        pushed_at: '2026-01-01T00:00:00Z',
      }),
      makeRepo({
        id: 4,
        name: 'compiler',
        full_name: 'org/compiler',
        description: 'alternative to vite',
        stargazers_count: 1000,
        pushed_at: '2026-05-01T00:00:00Z',
      }),
    ];

    // Both 1 & 2 are PREFIX_NAME; both 3 & 4 are OTHER_FIELD.
    expect(sortRepositories(repos, 'stars', 'desc', 'vite').map((r) => r.id)).toEqual([1, 2, 3, 4]);
    expect(sortRepositories(repos, 'stars', 'asc', 'vite').map((r) => r.id)).toEqual([2, 1, 4, 3]);
    expect(sortRepositories(repos, 'updated', 'desc', 'vite').map((r) => r.id)).toEqual([
      2, 1, 4, 3,
    ]);
    expect(sortRepositories(repos, 'name', 'desc', 'vite').map((r) => r.id)).toEqual([2, 1, 4, 3]);
  });

  it('keeps empty or whitespace-only queries strictly on user sortBy and sortOrder', () => {
    const repos = [
      makeRepo({ id: 1, name: 'alpha', full_name: 'org/alpha', stargazers_count: 10 }),
      makeRepo({ id: 2, name: 'zeta', full_name: 'org/zeta', stargazers_count: 500 }),
    ];

    expect(sortRepositories(repos, 'stars', 'desc', '').map((r) => r.id)).toEqual([2, 1]);
    expect(sortRepositories(repos, 'stars', 'desc', '   ').map((r) => r.id)).toEqual([2, 1]);
    expect(
      applyRepoFilters(repos, { query: '   ', sortBy: 'stars', sortOrder: 'desc' }).map(
        (r) => r.id,
      ),
    ).toEqual([2, 1]);
  });

  it('keeps name-match priority through applyRepoFilters and searchRepositories', () => {
    const repos = [
      makeRepo({
        id: 1,
        name: 'notes-app',
        full_name: 'org/notes-app',
        custom_notes: 'uses prisma orm',
        stargazers_count: 4000,
      }),
      makeRepo({
        id: 2,
        name: 'my-prisma-adapter',
        full_name: 'org/my-prisma-adapter',
        stargazers_count: 800,
      }),
      makeRepo({
        id: 3,
        name: 'prisma-client',
        full_name: 'org/prisma-client',
        stargazers_count: 200,
      }),
      makeRepo({
        id: 4,
        name: 'prisma',
        full_name: 'prisma/prisma',
        stargazers_count: 50,
      }),
    ];

    const filtered = applyRepoFilters(performBasicTextSearch(repos, 'prisma'), {
      query: 'prisma',
      sortBy: 'stars',
      sortOrder: 'desc',
    });
    expect(filtered.map((r) => r.id)).toEqual([4, 3, 2, 1]);

    const searched = searchRepositories(repos, {
      query: 'prisma',
      sortBy: 'stars',
      sortOrder: 'desc',
      limit: 10,
    });
    expect(searched.items.map((r) => r.id)).toEqual([4, 3, 2, 1]);
  });
});

describe('searchRepositories', () => {
  it('paginates and reports total', () => {
    const { items, total } = searchRepositories(sample, {
      query: '',
      limit: 1,
      offset: 1,
      sortBy: 'stars',
      sortOrder: 'desc',
    });
    expect(total).toBe(3);
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe(3);
  });

  it('filters by custom_category', () => {
    const { items, total } = searchRepositories(sample, { category: 'tools' });
    expect(total).toBe(1);
    expect(items[0].full_name).toBe('acme/beta');
  });
});

describe('projectRepoForAgent', () => {
  it('truncates long summaries', () => {
    const long = makeRepo({
      id: 9,
      name: 'x',
      full_name: 'a/x',
      ai_summary: 'y'.repeat(500),
    });
    const projected = projectRepoForAgent(long, { summaryMaxChars: 50 });
    expect(String(projected.ai_summary).length).toBeLessThanOrEqual(51);
  });
});

describe('facet builders and unified filter helpers', () => {
  it('sorts languages by repository count descending with alphabetical tie-breaking', () => {
    const repos = [
      makeRepo({ id: 1, name: 'a', full_name: 'o/a', language: 'Rust' }),
      makeRepo({ id: 2, name: 'b', full_name: 'o/b', language: 'Go' }),
      makeRepo({ id: 3, name: 'c', full_name: 'o/c', language: 'TypeScript' }),
      makeRepo({ id: 4, name: 'd', full_name: 'o/d', language: 'TypeScript' }),
      makeRepo({ id: 5, name: 'e', full_name: 'o/e', language: 'Go' }),
      makeRepo({ id: 6, name: 'f', full_name: 'o/f', language: null }),
    ];

    expect(buildLanguageFacets(repos)).toEqual([
      { value: 'Go', count: 2 },
      { value: 'TypeScript', count: 2 },
      { value: 'Rust', count: 1 },
    ]);
  });

  it('deduplicates tags per repository and sorts by count descending then alphabetically', () => {
    const repos = [
      makeRepo({
        id: 1,
        name: 'a',
        full_name: 'o/a',
        topics: ['cli', 'rust'],
        ai_tags: ['cli'],
        custom_tags: ['cli', 'zeta'],
      }),
      makeRepo({ id: 2, name: 'b', full_name: 'o/b', topics: ['cli', 'alpha'], ai_tags: ['rust'] }),
      makeRepo({ id: 3, name: 'c', full_name: 'o/c', topics: ['beta'], custom_tags: ['alpha'] }),
    ];

    expect(buildTagFacets(repos)).toEqual([
      { value: 'alpha', count: 2 },
      { value: 'cli', count: 2 },
      { value: 'rust', count: 2 },
      { value: 'beta', count: 1 },
      { value: 'zeta', count: 1 },
    ]);
  });

  it('detects active health flags and query in unified filter helpers and resets all fields', () => {
    expect(hasActiveQueryOrFilters({ query: '' })).toBe(false);
    expect(hasActiveQueryOrFilters({ query: '   ' })).toBe(false);
    expect(hasActiveQueryOrFilters({ query: 'react' })).toBe(true);
    expect(hasActiveQueryOrFilters({ query: '', healthArchived: true })).toBe(true);
    expect(hasActiveQueryOrFilters({ query: '', healthRecentActivity: true })).toBe(true);
    expect(hasActiveQueryOrFilters({ query: '', healthHasLicense: false })).toBe(true);

    expect(
      countActiveFilters({
        languages: ['Go'],
        healthArchived: true,
        healthRecentActivity: true,
        healthHasLicense: false,
      }),
    ).toBe(4);

    const reset = createResetSearchFilters();
    expect(hasActiveQueryOrFilters(reset)).toBe(false);
    expect(countActiveFilters(reset)).toBe(0);
    expect(reset).toMatchObject({
      query: '',
      languages: [],
      tags: [],
      platforms: [],
      licenses: [],
      sortBy: 'stars',
      sortOrder: 'desc',
      healthArchived: undefined,
      healthRecentActivity: undefined,
      healthHasLicense: undefined,
    });
  });
});
