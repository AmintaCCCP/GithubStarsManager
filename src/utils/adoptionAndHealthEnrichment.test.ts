import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Release, Repository } from '../types';
import {
  buildVersionEvolutionMap,
  deriveRepositoryHealthSnapshot,
  deriveVersionEvolutionSinceStar,
} from './repositoryHealth';
import { classifyLicense } from './licenseFilter';
import {
  clearAllRepositoryLicenseHistory,
  clearRepositoryLicenseChange,
  getLicenseHistoryStorageKey,
  getRepositoryLicenseChange,
  recordLicenseChangesFromSync,
} from '../services/licenseHistoryStorage';
import {
  clearHealthEnrichmentCache,
  getCachedHealthEnrichment,
  getHealthEnrichmentCacheKey,
  invalidateCachedHealthEnrichment,
  setCachedHealthEnrichment,
} from '../services/repositoryHealthEnrichmentCache';
import { clearProfileLocalStorage } from '../services/profileStorage';
import { createCategorySlice } from '../store/slices/categorySlice';
import type { AppStoreState } from '../store/types';
import { GitHubApiService } from '../services/githubApi';
import { applyRepoFilters, countActiveFilters, createResetSearchFilters } from './repoSearch';
import {
  cloneSearchFilters,
  createSmartViewRecord,
  isSmartViewModified,
} from '../features/repositories/application/smartViews';
import {
  buildLocalRuleCommitPlan,
  evaluateLocalRulesDryRun,
} from '../features/repositories/application/localRuleEngine';
import { computeStarAnalytics } from '../features/repositories/application/starAnalytics';
import { mergeRepositoriesPreservingLocalMetadata } from './repositoryMerge';
import type { LocalAutoRule } from '../types/localRule';

const makeRepo = (overrides: Partial<Repository> = {}): Repository => ({
  id: 101,
  name: 'demo-repo',
  full_name: 'octo/demo-repo',
  description: 'A demo repository',
  html_url: 'https://github.com/octo/demo-repo',
  stargazers_count: 1200,
  forks: 150,
  forks_count: 150,
  open_issues_count: 12,
  language: 'TypeScript',
  topics: ['react', 'tooling'],
  created_at: '2022-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  pushed_at: '2026-01-01T00:00:00Z',
  starred_at: '2024-06-15T00:00:00Z',
  default_branch: 'main',
  archived: false,
  disabled: false,
  license: 'MIT',
  owner: {
    login: 'octo',
    avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4',
  },
  ...overrides,
});

const makeRelease = (overrides: Partial<Release> = {}): Release => ({
  id: 1,
  tag_name: 'v1.0.0',
  name: 'v1.0.0',
  body: 'Release notes',
  published_at: '2024-01-01T00:00:00Z',
  html_url: 'https://github.com/octo/demo-repo/releases/tag/v1.0.0',
  assets: [],
  repository: {
    id: 101,
    full_name: 'octo/demo-repo',
    name: 'demo-repo',
  },
  is_read: false,
  ...overrides,
});

describe('deriveVersionEvolutionSinceStar & buildVersionEvolutionMap', () => {
  it('returns null when releases are empty', () => {
    const repo = makeRepo();
    expect(deriveVersionEvolutionSinceStar(repo, [])).toBeNull();
    expect(deriveVersionEvolutionSinceStar(repo, undefined)).toBeNull();
  });

  it('infers baseline from starred_at and detects major upgrades', () => {
    const repo = makeRepo({ starred_at: '2024-06-15T00:00:00Z' });
    const releases: Release[] = [
      makeRelease({ id: 1, tag_name: 'v1.0.0', published_at: '2024-01-01T00:00:00Z' }),
      makeRelease({ id: 2, tag_name: 'v1.2.0', published_at: '2024-06-01T00:00:00Z' }),
      makeRelease({ id: 3, tag_name: 'v1.3.0', published_at: '2024-09-01T00:00:00Z' }),
      makeRelease({ id: 4, tag_name: 'v2.0.0-beta.1', published_at: '2025-01-01T00:00:00Z' }),
      makeRelease({ id: 5, tag_name: 'v2.0.0', published_at: '2025-03-01T00:00:00Z' }),
    ];

    const result = deriveVersionEvolutionSinceStar(repo, releases);
    expect(result).not.toBeNull();
    expect(result?.baselineVersion).toBe('v1.2.0');
    expect(result?.latestVersion).toBe('v2.0.0');
    expect(result?.releasesSinceStarCount).toBe(3);
    expect(result?.majorUpgradeDetected).toBe(true);
    expect(result?.baselineFromManual).toBe(false);
  });

  it('respects manual starred_version override', () => {
    const repo = makeRepo({
      starred_at: '2024-06-15T00:00:00Z',
      starred_version: 'v1.0.0',
    });
    const releases: Release[] = [
      makeRelease({ id: 1, tag_name: 'v1.0.0', published_at: '2024-01-01T00:00:00Z' }),
      makeRelease({ id: 2, tag_name: 'v1.2.0', published_at: '2024-06-01T00:00:00Z' }),
      makeRelease({ id: 3, tag_name: 'v1.5.0', published_at: '2024-10-01T00:00:00Z' }),
    ];

    const result = deriveVersionEvolutionSinceStar(repo, releases);
    expect(result?.baselineVersion).toBe('v1.0.0');
    expect(result?.latestVersion).toBe('v1.5.0');
    expect(result?.releasesSinceStarCount).toBe(2);
    expect(result?.majorUpgradeDetected).toBe(false);
    expect(result?.baselineFromManual).toBe(true);
  });

  it('falls back to starred_at counts when the manual baseline tag is not available locally', () => {
    const repo = makeRepo({
      starred_at: '2024-06-15T00:00:00Z',
      starred_version: 'v9.9.9',
    });
    const releases: Release[] = [
      makeRelease({ id: 1, tag_name: 'v1.0.0', published_at: '2024-01-01T00:00:00Z' }),
      makeRelease({ id: 2, tag_name: 'v1.2.0', published_at: '2024-06-01T00:00:00Z' }),
      makeRelease({ id: 3, tag_name: 'v1.5.0', published_at: '2024-10-01T00:00:00Z' }),
    ];

    const result = deriveVersionEvolutionSinceStar(repo, releases);
    expect(result?.baselineVersion).toBe('v9.9.9');
    expect(result?.releasesSinceStarCount).toBe(1);
    expect(result?.baselineFromManual).toBe(true);
  });

  it('builds O(1) map indexed by repository id', () => {
    const repo1 = makeRepo({ id: 101, full_name: 'octo/a' });
    const repo2 = makeRepo({ id: 202, full_name: 'octo/b' });
    const releases: Release[] = [
      makeRelease({
        id: 1,
        tag_name: 'v1.0.0',
        published_at: '2024-01-01T00:00:00Z',
        repository: { id: 101, full_name: 'octo/a', name: 'a' },
      }),
      makeRelease({
        id: 2,
        tag_name: 'v2.0.0',
        published_at: '2025-01-01T00:00:00Z',
        repository: { id: 101, full_name: 'octo/a', name: 'a' },
      }),
    ];

    const map = buildVersionEvolutionMap([repo1, repo2], releases);
    expect(map.get(101)?.latestVersion).toBe('v2.0.0');
    expect(map.has(202)).toBe(false);
  });
});

describe('classifyLicense', () => {
  it('classifies permissive, weak-copyleft, strong-copyleft, and unknown licenses', () => {
    expect(classifyLicense('MIT')).toBe('permissive');
    expect(classifyLicense('Apache-2.0')).toBe('permissive');
    expect(classifyLicense('BSD-3-Clause')).toBe('permissive');
    expect(classifyLicense('ISC')).toBe('permissive');
    expect(classifyLicense('LGPL-3.0')).toBe('weak-copyleft');
    expect(classifyLicense('MPL-2.0')).toBe('weak-copyleft');
    expect(classifyLicense('EPL-2.0')).toBe('weak-copyleft');
    expect(classifyLicense('GPL-2.0-only')).toBe('strong-copyleft');
    expect(classifyLicense('GPL-3.0')).toBe('strong-copyleft');
    expect(classifyLicense('AGPL-3.0-only')).toBe('strong-copyleft');
    expect(classifyLicense('SSPL-1.0')).toBe('unknown-or-custom');
    expect(classifyLicense('NOASSERTION')).toBe('unknown-or-custom');
    expect(classifyLicense(null)).toBe('unknown-or-custom');
    expect(classifyLicense('Proprietary-Custom')).toBe('unknown-or-custom');
  });

  it('propagates licenseCategory and enrichment fields into health snapshot', () => {
    const repo = makeRepo({ license: 'MIT' });
    const snapshot = deriveRepositoryHealthSnapshot(repo, [], {
      securityAdvisories: [
        {
          ghsaId: 'GHSA-1234-5678-9012',
          cveId: 'CVE-2026-0001',
          severity: 'high',
          summary: 'Example advisory',
          publishedAt: '2026-01-01T00:00:00Z',
          htmlUrl: 'https://github.com/advisories/GHSA-1234-5678-9012',
        },
      ],
      commitActivity52w: Array.from({ length: 52 }, (_, i) => i % 5),
      commitActivityStatus: 'ready',
    });
    expect(snapshot.licenseCategory).toBe('permissive');
    expect(snapshot.securityAdvisories).toHaveLength(1);
    expect(snapshot.commitActivity52w).toHaveLength(52);
    expect(snapshot.commitActivityStatus).toBe('ready');
  });
});

describe('licenseHistoryStorage', () => {
  beforeEach(() => {
    clearAllRepositoryLicenseHistory();
  });

  it('records meaningful license changes and ignores unchanged or initial fills', () => {
    const prev = [
      makeRepo({ id: 1, license: 'MIT' }),
      makeRepo({ id: 2, license: 'Apache-2.0' }),
      makeRepo({ id: 3, license: undefined }),
    ];
    const next = [
      makeRepo({ id: 1, license: 'BSL-1.1' }),
      makeRepo({ id: 2, license: 'Apache-2.0' }),
      makeRepo({ id: 3, license: 'MIT' }),
    ];

    const recorded = recordLicenseChangesFromSync(prev, next);
    expect(recorded).toBe(1);
    const change = getRepositoryLicenseChange(1);
    expect(change?.previousLicense).toBe('MIT');
    expect(change?.currentLicense).toBe('BSL-1.1');
    expect(getRepositoryLicenseChange(2)).toBeNull();
    expect(getRepositoryLicenseChange(3)).toBeNull();

    clearRepositoryLicenseChange(1);
    expect(getRepositoryLicenseChange(1)).toBeNull();
  });

  it('isolates license history per profile and clears only the target profile', () => {
    clearAllRepositoryLicenseHistory('default');
    clearAllRepositoryLicenseHistory('p_222');

    recordLicenseChangesFromSync(
      [makeRepo({ id: 10, license: 'MIT' })],
      [makeRepo({ id: 10, license: 'BSL-1.1' })],
      '2026-01-01T00:00:00Z',
      'default',
    );
    recordLicenseChangesFromSync(
      [makeRepo({ id: 10, license: 'Apache-2.0' })],
      [makeRepo({ id: 10, license: 'AGPL-3.0' })],
      '2026-01-02T00:00:00Z',
      'p_222',
    );

    expect(getLicenseHistoryStorageKey('default')).toBe('gsm_repository_license_history_v1');
    expect(getLicenseHistoryStorageKey('p_222')).toBe('gsm_repository_license_history_v1__p_222');
    expect(getRepositoryLicenseChange(10, 'default')?.currentLicense).toBe('BSL-1.1');
    expect(getRepositoryLicenseChange(10, 'p_222')?.currentLicense).toBe('AGPL-3.0');

    clearProfileLocalStorage('default');
    expect(getRepositoryLicenseChange(10, 'default')).toBeNull();
    expect(getRepositoryLicenseChange(10, 'p_222')?.currentLicense).toBe('AGPL-3.0');

    clearAllRepositoryLicenseHistory('p_222');
  });
});

describe('repositoryHealthEnrichmentCache', () => {
  beforeEach(() => {
    clearHealthEnrichmentCache();
  });

  it('tracks tiered 24h base TTL and 6h advisories TTL independently', () => {
    const t0 = 1_700_000_000_000;
    setCachedHealthEnrichment(42, { hasSecurityPolicy: true, securityAdvisories: [] }, t0, {
      baseUpdated: true,
      advisoriesUpdated: true,
    });

    const at1h = getCachedHealthEnrichment(42, t0 + 1 * 3600 * 1000);
    expect(at1h?.baseExpired).toBe(false);
    expect(at1h?.advisoriesExpired).toBe(false);

    const at7h = getCachedHealthEnrichment(42, t0 + 7 * 3600 * 1000);
    expect(at7h?.baseExpired).toBe(false);
    expect(at7h?.advisoriesExpired).toBe(true);

    const at25h = getCachedHealthEnrichment(42, t0 + 25 * 3600 * 1000);
    expect(at25h?.baseExpired).toBe(true);
    expect(at25h?.advisoriesExpired).toBe(true);

    invalidateCachedHealthEnrichment(42);
    expect(getCachedHealthEnrichment(42, t0)).toBeNull();
  });

  it('isolates health enrichment cache per profile and cleans target profile storage', () => {
    const t0 = 1_700_000_000_000;
    clearHealthEnrichmentCache('default');
    clearHealthEnrichmentCache('p_222');

    setCachedHealthEnrichment(77, { hasSecurityPolicy: true }, t0, undefined, 'default');
    setCachedHealthEnrichment(77, { hasSecurityPolicy: false }, t0, undefined, 'p_222');

    expect(getHealthEnrichmentCacheKey('default')).toBe('gsm_repo_health_enrichment_cache_v1');
    expect(getHealthEnrichmentCacheKey('p_222')).toBe('gsm_repo_health_enrichment_cache_v1__p_222');
    expect(getCachedHealthEnrichment(77, t0, 'default')?.enrichment.hasSecurityPolicy).toBe(true);
    expect(getCachedHealthEnrichment(77, t0, 'p_222')?.enrichment.hasSecurityPolicy).toBe(false);

    clearProfileLocalStorage('default');
    clearHealthEnrichmentCache('default');
    expect(localStorage.getItem(getHealthEnrichmentCacheKey('default'))).toBeNull();
    expect(localStorage.getItem(getHealthEnrichmentCacheKey('p_222'))).not.toBeNull();
    expect(getCachedHealthEnrichment(77, t0, 'default')).toBeNull();
    expect(getCachedHealthEnrichment(77, t0, 'p_222')?.enrichment.hasSecurityPolicy).toBe(false);

    clearHealthEnrichmentCache('p_222');
  });
});

describe('GitHubApiService health enrichment methods', () => {
  it('retries once on HTTP 202 for commit activity and returns ready on 200', async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify([{ week: 1700000000, total: 7 }]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    try {
      const api = new GitHubApiService('test-token');
      const promise = api.getRepositoryCommitActivity('octo', 'demo-repo');
      await vi.advanceTimersByTimeAsync(2000);
      const res = await promise;
      expect(res.status).toBe('ready');
      expect(res.weeks).toEqual([7]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('returns null on 404 for security advisories', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const api = new GitHubApiService('test-token');
      const advisories = await api.getRepositorySecurityAdvisories('octo', 'demo-repo');
      expect(advisories).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('adoption status filtering, smart views, local rules, analytics & merge', () => {
  it('filters by adoptionStatuses treating undefined as inbox', () => {
    const repos = [
      makeRepo({ id: 1, adoption_status: undefined }),
      makeRepo({ id: 2, adoption_status: 'in_use' }),
      makeRepo({ id: 3, adoption_status: 'evaluating' }),
    ];

    const filters = {
      ...createResetSearchFilters(),
      adoptionStatuses: ['inbox', 'in_use'] as const,
    };
    const filtered = applyRepoFilters(
      repos,
      { ...filters, adoptionStatuses: ['inbox', 'in_use'] },
      { releaseSubscriptions: new Set<number>() },
    );
    expect(filtered.map((r) => r.id)).toEqual([1, 2]);
    expect(countActiveFilters({ ...filters, adoptionStatuses: ['in_use'] })).toBe(1);
    expect(createResetSearchFilters().adoptionStatuses).toEqual([]);
  });

  it('clones and compares adoptionStatuses in smart views', () => {
    const base = { ...createResetSearchFilters(), adoptionStatuses: ['in_use' as const] };
    const cloned = cloneSearchFilters(base);
    expect(cloned.adoptionStatuses).toEqual(['in_use']);
    const view = createSmartViewRecord({
      name: 'Production',
      icon: 'bookmark',
      filters: base,
      categoryId: 'all',
    });
    expect(isSmartViewModified(view, base, 'all')).toBe(false);
    expect(isSmartViewModified(view, { ...base, adoptionStatuses: ['evaluating'] }, 'all')).toBe(
      true,
    );
  });

  it('evaluates adoption_status condition and setAdoptionStatus action in localRuleEngine', () => {
    const repos = [
      makeRepo({ id: 1, adoption_status: undefined, topics: ['prod'] }),
      makeRepo({ id: 2, adoption_status: 'deprecated', topics: ['prod'] }),
    ];
    const rule: LocalAutoRule = {
      id: 'r1',
      name: 'Promote inbox prod repos',
      enabled: true,
      combinator: 'ALL',
      conditions: [
        { id: 'c1', field: 'adoption_status', operator: 'equals', value: 'inbox' },
        { id: 'c2', field: 'topics', operator: 'contains', value: 'prod' },
      ],
      actions: {
        setAdoptionStatus: 'in_use',
      },
      stopOnMatch: true,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };

    const summary = evaluateLocalRulesDryRun(repos, [rule]);
    expect(summary.matchedCount).toBe(1);
    expect(summary.changedCount).toBe(1);
    expect(summary.diffs[0].adoptionStatusChanged).toBe(true);
    expect(summary.diffs[0].newAdoptionStatus).toBe('in_use');

    const commit = buildLocalRuleCommitPlan(summary.diffs, repos, [rule]);
    expect(commit.patches).toHaveLength(1);
    expect(commit.patches[0].patch.adoption_status).toBe('in_use');
    expect(commit.snapshot.entries[0].before.adoption_status).toBeUndefined();
  });

  it('restores adoption_status and adoption_updated_at in undoLastLocalRuleBatch', () => {
    const repoUnset = makeRepo({
      id: 1,
      adoption_status: undefined,
      adoption_updated_at: undefined,
      topics: ['prod'],
    });
    const repoEvaluating = makeRepo({
      id: 2,
      adoption_status: 'evaluating',
      adoption_updated_at: '2025-12-01T00:00:00Z',
      topics: ['prod'],
    });
    const rule: LocalAutoRule = {
      id: 'r-undo',
      name: 'Promote prod repos',
      enabled: true,
      combinator: 'ALL',
      conditions: [{ id: 'c1', field: 'topics', operator: 'contains', value: 'prod' }],
      actions: {
        setAdoptionStatus: 'in_use',
      },
      stopOnMatch: true,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };

    const initialRepos = [repoUnset, repoEvaluating];
    const summary = evaluateLocalRulesDryRun(initialRepos, [rule]);
    const commit = buildLocalRuleCommitPlan(summary.diffs, initialRepos, [rule]);

    let state = {
      repositories: initialRepos,
      searchResults: initialRepos,
      similarView: null,
      releaseSubscriptions: new Set<number>(),
      localRuleUndoSnapshot: null,
    } as unknown as AppStoreState;

    const setState = (
      partial: Partial<AppStoreState> | ((prev: AppStoreState) => Partial<AppStoreState>),
    ) => {
      const update = typeof partial === 'function' ? partial(state) : partial;
      state = { ...state, ...update };
    };
    const getState = () => state;
    const slice = createCategorySlice(setState as never, getState as never);

    slice.applyLocalRuleBatch(commit.patches, commit.subscribeRepoIds, commit.snapshot);

    expect(state.repositories[0].adoption_status).toBe('in_use');
    expect(state.repositories[0].adoption_updated_at).toBeTruthy();
    expect(state.repositories[1].adoption_status).toBe('in_use');
    expect(state.repositories[1].adoption_updated_at).not.toBe('2025-12-01T00:00:00Z');

    const undone = slice.undoLastLocalRuleBatch();
    expect(undone).not.toBeNull();
    expect(state.localRuleUndoSnapshot).toBeNull();
    expect(state.repositories[0].adoption_status).toBeUndefined();
    expect(state.repositories[0].adoption_updated_at).toBeUndefined();
    expect(state.repositories[1].adoption_status).toBe('evaluating');
    expect(state.repositories[1].adoption_updated_at).toBe('2025-12-01T00:00:00Z');
    expect(state.searchResults[1].adoption_status).toBe('evaluating');
    expect(state.searchResults[1].adoption_updated_at).toBe('2025-12-01T00:00:00Z');
  });

  it('computes adoptionDistribution in starAnalytics', () => {
    const repos = [
      makeRepo({ id: 1, adoption_status: 'in_use' }),
      makeRepo({ id: 2, adoption_status: 'in_use' }),
      makeRepo({ id: 3, adoption_status: 'evaluating' }),
      makeRepo({ id: 4, adoption_status: undefined }),
    ];
    const summary = computeStarAnalytics(repos, []);
    const byKey = new Map(summary.adoptionDistribution.map((b) => [b.key, b.count]));
    expect(byKey.get('in_use')).toBe(2);
    expect(byKey.get('evaluating')).toBe(1);
    expect(byKey.get('inbox')).toBe(1);
  });

  it('preserves local adoption fields during merge when incoming sync omits them', () => {
    const local = [
      makeRepo({
        id: 1,
        adoption_status: 'in_use',
        adoption_updated_at: '2026-01-10T00:00:00Z',
        starred_version: 'v1.0.0',
      }),
    ];
    const incoming = [makeRepo({ id: 1, stargazers_count: 1500 })];
    const merged = mergeRepositoriesPreservingLocalMetadata(incoming, local);
    expect(merged[0].stargazers_count).toBe(1500);
    expect(merged[0].adoption_status).toBe('in_use');
    expect(merged[0].adoption_updated_at).toBe('2026-01-10T00:00:00Z');
    expect(merged[0].starred_version).toBe('v1.0.0');
  });
});
