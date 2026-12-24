/**
 * Reproducible before-and-after SQLite benchmark for MCP provider query pushdown.
 *
 * Usage:
 *   cd server && npx tsx scripts/bench-mcp-provider.ts
 */
import { performance } from 'node:perf_hooks';
import Database from 'better-sqlite3';
import { initializeSchema } from '../src/db/schema.js';
import { runWithDbInstance } from '../src/db/connection.js';
import {
  getLatestRelease,
  getRepoEvidence,
  getRepositories,
  getRepositoriesByIds,
  getRepository,
  getRepositoryCount,
  getRepositoryReleases,
  getStats,
  loadAllRepositories,
  searchRepos,
} from '../src/mcp/provider.js';
import { buildBatchLookupResult } from '../src/mcp/discovery.js';
import { buildRepoEvidence } from '../src/mcp/evidence.js';
import {
  normalizeLicense,
  projectRepoForAgent,
  searchRepositories,
  type McpSearchFilters,
} from '../src/mcp/repoSearch.js';

const LANGUAGES = ['TypeScript', 'Rust', 'Python', 'Go', 'C++', 'Java', 'Swift', 'Zig', null];
const CATEGORIES = [
  'infra',
  'ai',
  'frontend',
  'cli',
  'database',
  'devtools',
  'security',
  'mobile',
  null,
];
const LICENSES = ['MIT', 'Apache-2.0', 'BSD-3-Clause', 'GPL-3.0', 'NOASSERTION', '', null];
const TAG_POOL = [
  'vector',
  'sqlite',
  'mcp',
  'cli',
  'web',
  'runtime',
  'perf',
  'sync',
  'llm',
  'agent',
];

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function measure(fn: () => unknown, iterations: number, warmup = 3): { p50: number; p95: number } {
  for (let i = 0; i < warmup; i += 1) fn();
  const samples: number[] = [];
  for (let i = 0; i < iterations; i += 1) {
    const start = performance.now();
    fn();
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  return {
    p50: percentile(samples, 50),
    p95: percentile(samples, 95),
  };
}

function seedDatabase(rowCount: number): Database.Database {
  const db = new Database(':memory:');
  initializeSchema(db);

  const insertRepo = db.prepare(
    `INSERT INTO repositories (
      id, name, full_name, description, html_url, stargazers_count, language,
      created_at, updated_at, pushed_at, starred_at, owner_login, owner_avatar_url,
      topics, ai_summary, ai_tags, ai_platforms, analyzed_at, analysis_failed,
      custom_description, custom_tags, custom_category, category_locked,
      subscribed_to_releases, license
    ) VALUES (
      @id, @name, @full_name, @description, @html_url, @stargazers_count, @language,
      @created_at, @updated_at, @pushed_at, @starred_at, @owner_login, @owner_avatar_url,
      @topics, @ai_summary, @ai_tags, @ai_platforms, @analyzed_at, @analysis_failed,
      @custom_description, @custom_tags, @custom_category, @category_locked,
      @subscribed_to_releases, @license
    )`,
  );

  const insertRelease = db.prepare(
    `INSERT INTO releases (
      id, tag_name, name, published_at, html_url, repo_id, repo_full_name, repo_name, prerelease, draft
    ) VALUES (
      @id, @tag_name, @name, @published_at, @html_url, @repo_id, @repo_full_name, @repo_name, @prerelease, @draft
    )`,
  );

  const now = Date.now();
  const recentIso = new Date(now - 30 * 86_400_000).toISOString();
  const staleIso = new Date(now - 500 * 86_400_000).toISOString();

  const seedTx = db.transaction(() => {
    for (let i = 1; i <= rowCount; i += 1) {
      const lang = LANGUAGES[i % LANGUAGES.length];
      const category = CATEGORIES[i % CATEGORIES.length];
      const license = LICENSES[i % LICENSES.length];
      const analyzed = i % 5 !== 0;
      const failed = analyzed && i % 20 === 0 ? 1 : 0;
      const activityIso = i % 3 === 0 ? staleIso : recentIso;
      insertRepo.run({
        id: i,
        name: `repo-${i}`,
        full_name: `acme/repo-${i}`,
        description: `Repository ${i} for local-first developer workflows and indexing`,
        html_url: `https://github.com/acme/repo-${i}`,
        stargazers_count: (i * 37) % 25000,
        language: lang,
        created_at: '2024-01-15T00:00:00.000Z',
        updated_at: activityIso,
        pushed_at: activityIso,
        starred_at: '2026-02-12T00:00:00.000Z',
        owner_login: 'acme',
        owner_avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4',
        topics: JSON.stringify([
          TAG_POOL[i % TAG_POOL.length],
          TAG_POOL[(i + 3) % TAG_POOL.length],
        ]),
        ai_summary: `AI summary for repo-${i}: fast SQLite and MCP tooling for starred repositories.`,
        ai_tags: JSON.stringify([
          TAG_POOL[i % TAG_POOL.length],
          TAG_POOL[(i + 1) % TAG_POOL.length],
        ]),
        ai_platforms: JSON.stringify(
          i % 4 === 0
            ? ['macos', 'linux']
            : i % 4 === 1
              ? ['linux', 'docker']
              : i % 4 === 2
                ? ['windows', 'linux']
                : ['web'],
        ),
        analyzed_at: analyzed ? '2026-02-15T00:00:00.000Z' : null,
        analysis_failed: failed,
        custom_description: null,
        custom_tags: JSON.stringify(i % 4 === 0 ? ['favorite'] : []),
        custom_category: category,
        category_locked: i % 10 === 0 ? 1 : 0,
        subscribed_to_releases: i % 3 === 0 ? 1 : 0,
        license,
      });
    }

    for (let r = 1; r <= 20; r += 1) {
      insertRelease.run({
        id: r,
        tag_name: `v1.${r}.0`,
        name: `Release v1.${r}.0`,
        published_at: `2026-03-${String(r).padStart(2, '0')}T00:00:00.000Z`,
        html_url: `https://github.com/acme/repo-1/releases/tag/v1.${r}.0`,
        repo_id: 1,
        repo_full_name: 'acme/repo-1',
        repo_name: 'repo-1',
        prerelease: r === 20 ? 1 : 0,
        draft: 0,
      });
    }
  });

  seedTx();
  return db;
}

function baselineStats() {
  const repos = loadAllRepositories();
  const byLanguage: Record<string, number> = {};
  const byLicense: Record<string, number> = {};
  const tagCounts: Record<string, number> = {};
  let analyzed = 0;
  let subscribed = 0;
  let failed = 0;
  for (const r of repos) {
    const lang = r.language || 'Unknown';
    byLanguage[lang] = (byLanguage[lang] || 0) + 1;
    const lic = normalizeLicense(r.license);
    byLicense[lic] = (byLicense[lic] || 0) + 1;
    if (r.analyzed_at && !r.analysis_failed) analyzed += 1;
    if (r.analyzed_at && r.analysis_failed) failed += 1;
    if (r.subscribed_to_releases) subscribed += 1;
    for (const tag of [...(r.ai_tags || []), ...(r.custom_tags || [])]) {
      tagCounts[tag] = (tagCounts[tag] || 0) + 1;
    }
  }
  return {
    totalRepositories: repos.length,
    analyzed,
    failed,
    subscribed,
    byLanguage,
    byLicense,
    tagCounts,
  };
}

function baselineSearchRepos(filters: McpSearchFilters) {
  const all = loadAllRepositories();
  const { items, total } = searchRepositories(all, filters);
  return {
    total,
    count: items.length,
    offset: filters.offset ?? 0,
    limit: Math.min(100, Math.max(1, filters.limit ?? 20)),
    items: items.map((r) => projectRepoForAgent(r)),
  };
}

function fmt(ms: number): string {
  return ms < 1 ? `${ms.toFixed(3)} ms` : `${ms.toFixed(2)} ms`;
}

function runSuite(rowCount: number) {
  const db = seedDatabase(rowCount);
  const iterations = rowCount >= 10_000 ? 15 : 25;
  const matchedIds = Array.from({ length: 50 }, (_, idx) =>
    String((((idx + 1) * 19) % rowCount) + 1),
  );
  const batchInputs = [
    ...Array.from({ length: 25 }, (_, idx) => String((((idx + 1) * 17) % rowCount) + 1)),
    ...Array.from({ length: 25 }, (_, idx) => `ACME/repo-${(((idx + 1) * 23) % rowCount) + 1}`),
  ];
  const unfilteredSearchFilters: McpSearchFilters = {
    limit: 20,
    offset: 0,
  };
  const searchFilters: McpSearchFilters = {
    category: 'infra',
    languages: ['TypeScript'],
    minStars: 5000,
    isAnalyzed: true,
    isSubscribed: true,
    limit: 20,
    offset: 0,
  };
  const keywordSearchFilters: McpSearchFilters = {
    query: 'sqlite vector',
    limit: 20,
    offset: 0,
  };
  const licenseHealthFilters: McpSearchFilters = {
    licenses: ['MIT', 'Apache-2.0'],
    healthHasLicense: true,
    healthRecentActivity: true,
    limit: 20,
    offset: 0,
  };
  const combinedQueryLicenseHealthFilters: McpSearchFilters = {
    query: 'mcp tooling',
    licenses: ['MIT'],
    healthRecentActivity: true,
    minStars: 2000,
    limit: 20,
    offset: 0,
  };
  const tagsFilters: McpSearchFilters = {
    tags: ['vector', 'sqlite'],
    limit: 20,
    offset: 0,
  };
  const platformsFilters: McpSearchFilters = {
    platforms: ['macos'],
    limit: 20,
    offset: 0,
  };
  const tagsPlatformsSortFilters: McpSearchFilters = {
    tags: ['vector', 'mcp'],
    platforms: ['macos', 'docker'],
    sortBy: 'updated',
    sortOrder: 'desc',
    limit: 20,
    offset: 0,
  };

  try {
    if (rowCount === 5_000) {
      const planNames = db
        .prepare(
          'EXPLAIN QUERY PLAN SELECT * FROM repositories WHERE full_name COLLATE NOCASE IN (?, ?)',
        )
        .all('acme/repo-1', 'acme/repo-2') as Array<{ detail: string }>;
      console.log(
        'EXPLAIN QUERY PLAN (full_name COLLATE NOCASE IN):',
        planNames.map((p) => p.detail).join(' | '),
      );
    }

    runWithDbInstance(db, () => {
      const structuredCheck = searchRepos(searchFilters);
      const keywordCheck = searchRepos(keywordSearchFilters);
      const licenseHealthCheck = searchRepos(licenseHealthFilters);
      const combinedCheck = searchRepos(combinedQueryLicenseHealthFilters);
      const tagsCheck = searchRepos(tagsFilters);
      const platformsCheck = searchRepos(platformsFilters);
      const tagsPlatformsSortCheck = searchRepos(tagsPlatformsSortFilters);
      if (
        structuredCheck.total === 0 ||
        keywordCheck.total === 0 ||
        licenseHealthCheck.total === 0 ||
        combinedCheck.total === 0 ||
        tagsCheck.total === 0 ||
        platformsCheck.total === 0 ||
        tagsPlatformsSortCheck.total === 0
      ) {
        throw new Error('Search benchmark matched 0 rows; check seed/filter alignment');
      }

      const rows = [
        {
          op: 'gsm_status',
          baseline: measure(() => loadAllRepositories().length, iterations),
          postFix: measure(() => getRepositoryCount(), iterations),
        },
        {
          op: 'vectorSearch() 50-ID hydration',
          baseline: measure(() => {
            const repos = loadAllRepositories();
            const byId = new Map(repos.map((r) => [String(r.id), r]));
            return matchedIds.map((id) => byId.get(id)).filter(Boolean);
          }, iterations),
          postFix: measure(() => {
            const repos = getRepositoriesByIds(matchedIds);
            const byId = new Map(repos.map((r) => [String(r.id), r]));
            return matchedIds.map((id) => byId.get(id)).filter(Boolean);
          }, iterations),
        },
        {
          op: 'getRepositories() 50 mixed',
          baseline: measure(
            () => buildBatchLookupResult(batchInputs, (input) => getRepository(input)),
            iterations,
          ),
          postFix: measure(() => getRepositories(batchInputs), iterations),
        },
        {
          op: 'getRepoEvidence()',
          baseline: measure(() => {
            const repo = getRepository('acme/repo-1')!;
            return buildRepoEvidence(
              repo,
              getLatestRelease(repo.id),
              getRepositoryReleases(repo.id),
            );
          }, iterations),
          postFix: measure(() => getRepoEvidence('acme/repo-1'), iterations),
        },
        {
          op: 'getStats()',
          baseline: measure(() => baselineStats(), iterations),
          postFix: measure(() => getStats(), iterations),
        },
        {
          op: 'searchRepos() unfiltered',
          baseline: measure(() => baselineSearchRepos(unfilteredSearchFilters), iterations),
          postFix: measure(() => searchRepos(unfilteredSearchFilters), iterations),
        },
        {
          op: `searchRepos() structured (${structuredCheck.total})`,
          baseline: measure(() => baselineSearchRepos(searchFilters), iterations),
          postFix: measure(() => searchRepos(searchFilters), iterations),
        },
        {
          op: `searchRepos() query (${keywordCheck.total})`,
          baseline: measure(() => baselineSearchRepos(keywordSearchFilters), iterations),
          postFix: measure(() => searchRepos(keywordSearchFilters), iterations),
        },
        {
          op: `searchRepos() license+health (${licenseHealthCheck.total})`,
          baseline: measure(() => baselineSearchRepos(licenseHealthFilters), iterations),
          postFix: measure(() => searchRepos(licenseHealthFilters), iterations),
        },
        {
          op: `searchRepos() query+lic+hlth (${combinedCheck.total})`,
          baseline: measure(
            () => baselineSearchRepos(combinedQueryLicenseHealthFilters),
            iterations,
          ),
          postFix: measure(() => searchRepos(combinedQueryLicenseHealthFilters), iterations),
        },
        {
          op: `searchRepos() tags (${tagsCheck.total})`,
          baseline: measure(() => baselineSearchRepos(tagsFilters), iterations),
          postFix: measure(() => searchRepos(tagsFilters), iterations),
        },
        {
          op: `searchRepos() platforms (${platformsCheck.total})`,
          baseline: measure(() => baselineSearchRepos(platformsFilters), iterations),
          postFix: measure(() => searchRepos(platformsFilters), iterations),
        },
        {
          op: `searchRepos() tags+plat+sort (${tagsPlatformsSortCheck.total})`,
          baseline: measure(() => baselineSearchRepos(tagsPlatformsSortFilters), iterations),
          postFix: measure(() => searchRepos(tagsPlatformsSortFilters), iterations),
        },
      ];

      console.log(
        `\n=== Dataset: ${rowCount.toLocaleString()} repositories (${iterations} iterations) ===`,
      );
      console.log(
        'Operation'.padEnd(36),
        'Base p50'.padStart(11),
        'Base p95'.padStart(11),
        'Fix p50'.padStart(11),
        'Fix p95'.padStart(11),
        'Speedup (p50)'.padStart(15),
      );
      for (const row of rows) {
        const speedup = row.baseline.p50 / Math.max(row.postFix.p50, 0.0001);
        console.log(
          row.op.padEnd(36),
          fmt(row.baseline.p50).padStart(11),
          fmt(row.baseline.p95).padStart(11),
          fmt(row.postFix.p50).padStart(11),
          fmt(row.postFix.p95).padStart(11),
          `${speedup.toFixed(1)}x`.padStart(15),
        );
      }
    });
  } finally {
    db.close();
  }
}

for (const size of [1_000, 5_000, 10_000, 25_000]) {
  runSuite(size);
}
