import http from 'node:http';
import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeSchema } from '../../src/db/schema.js';
import { projectRepoForAgent, searchRepositories } from '../../src/mcp/repoSearch.js';
import { bumpSyncRevisions } from '../../src/services/syncRevisions.js';

const { getDbMock, loggerWarnMock } = vi.hoisted(() => ({
  getDbMock: vi.fn(),
  loggerWarnMock: vi.fn(),
}));

vi.mock('../../src/db/connection.js', () => ({ getDb: getDbMock }));
vi.mock('../../src/services/crypto.js', () => ({ decrypt: (value: string) => value }));
vi.mock('../../src/config.js', () => ({ config: { encryptionKey: 'test-key' } }));
vi.mock('../../src/services/logger.js', () => ({
  logger: { warn: loggerWarnMock, error: vi.fn(), info: vi.fn() },
}));

const provider = await import('../../src/mcp/provider.js');

const repoRow = (overrides: Record<string, unknown> = {}) => ({
  id: 1,
  name: 'alpha',
  full_name: 'acme/alpha',
  description: 'retrieval repository',
  html_url: 'https://github.com/acme/alpha',
  stargazers_count: 100,
  language: 'Rust',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-02-01T00:00:00.000Z',
  pushed_at: '2026-02-02T00:00:00.000Z',
  starred_at: '2026-02-03T00:00:00.000Z',
  owner_login: 'acme',
  owner_avatar_url: '',
  topics: JSON.stringify(['retrieval']),
  ai_summary: 'A retrieval system',
  ai_tags: JSON.stringify(['semantic']),
  ai_platforms: JSON.stringify(['linux']),
  analyzed_at: '2026-02-04T00:00:00.000Z',
  analysis_failed: 0,
  custom_description: null,
  custom_tags: JSON.stringify([]),
  custom_category: 'infrastructure',
  category_locked: 0,
  subscribed_to_releases: 1,
  license: 'MIT',
  ...overrides,
});

const releaseRow = (overrides: Record<string, unknown> = {}) => ({
  id: 10,
  tag_name: 'v1.0.0',
  name: 'First release',
  html_url: 'https://github.com/acme/alpha/releases/tag/v1.0.0',
  published_at: '2026-03-01T00:00:00.000Z',
  prerelease: 0,
  draft: 0,
  ...overrides,
});

function configureDb(
  options: {
    repos?: Record<string, unknown>[];
    releases?: Record<string, unknown>[];
    vectorEnabled?: boolean;
    embeddingConfig?: Record<string, unknown>;
  } = {},
) {
  const repos = options.repos ?? [repoRow()];
  const releases = options.releases ?? [];
  const vectorConfig = {
    id: 'default',
    enabled: options.vectorEnabled === false ? 0 : 1,
    worker_url: 'https://worker.example',
    auth_token_encrypted: 'worker-token',
    embedding_config_id: 'embedding-1',
  };
  const embeddingConfig = {
    api_type: 'ollama',
    model: 'bge-m3',
    api_key_encrypted: '',
    base_url: 'http://127.0.0.1:11434',
    ...options.embeddingConfig,
  };

  getDbMock.mockReturnValue({
    prepare(sql: string) {
      return {
        all: (...params: unknown[]) => {
          if (sql.includes('FROM releases')) {
            const repoId = Number(params[0]);
            return releases.filter((release) => Number(release.repo_id) === repoId);
          }
          if (sql.includes('FROM repositories') && sql.includes('WHERE id IN')) {
            const idSet = new Set(params.map((value) => Number(value)));
            return repos.filter((repo) => idSet.has(Number(repo.id)));
          }
          if (sql.includes('FROM repositories') && sql.includes('full_name COLLATE NOCASE IN')) {
            const nameSet = new Set(params.map((value) => String(value).toLowerCase()));
            return repos.filter((repo) => nameSet.has(String(repo.full_name).toLowerCase()));
          }
          if (sql.includes('FROM repositories')) return repos;
          return [];
        },
        get: (value?: unknown) => {
          if (sql.includes('COUNT(*)') && sql.includes('FROM repositories')) {
            return { count: repos.length };
          }
          if (sql.includes('FROM vector_search_configs')) return vectorConfig;
          if (sql.includes('FROM embedding_configs')) return embeddingConfig;
          if (sql.includes('FROM releases')) {
            return releases.find((release) => Number(release.repo_id) === Number(value));
          }
          if (sql.includes('WHERE id = ?')) {
            return repos.find((repo) => Number(repo.id) === Number(value));
          }
          if (sql.includes('WHERE full_name = ?')) {
            return repos.find(
              (repo) => String(repo.full_name).toLowerCase() === String(value).toLowerCase(),
            );
          }
          return undefined;
        },
      };
    },
  });
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('MCP provider discovery', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    configureDb();
  });

  it('returns bounded batch entries in order and preserves duplicates', () => {
    const result = provider.getRepositories(['acme/alpha', 'missing/repo', 'acme/alpha']);
    expect(result.notFound).toEqual(['missing/repo']);
    expect(result.items.map((item) => item.input)).toEqual([
      'acme/alpha',
      'missing/repo',
      'acme/alpha',
    ]);
    expect(result.items[1]).toMatchObject({ status: 'not_found', repository: null });
    expect(result.foundCount).toBe(2);
    expect(result.notFoundCount).toBe(1);
    expect(() => provider.getRepositories(Array.from({ length: 51 }, () => 'acme/alpha'))).toThrow(
      'A maximum of 50 repositories may be requested',
    );
  });

  it('reads the latest release from the local cache only', () => {
    configureDb({ releases: [releaseRow({ repo_id: 1 })] });
    const result = provider.getRepoEvidence('acme/alpha');
    expect(result).not.toHaveProperty('error');
    if ('error' in result) throw new Error('Expected repository evidence result');
    expect(result.evidence.latest_release).toMatchObject({ id: 10, tag_name: 'v1.0.0' });
  });

  it('uses the requested topK unchanged when vector filters are absent', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ embeddings: [[0.1, 0.2]] }))
      .mockResolvedValueOnce(
        jsonResponse({
          matches: [{ id: '1', score: 0.9 }],
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const result = await provider.vectorSearch('retrieval', { topK: 2, threshold: 0.4 });
    expect(result).toMatchObject({ available: true, matches: [{ id: 1, score: 0.9 }] });
    expect(result).not.toHaveProperty('filtering');
    const workerBody = JSON.parse(fetchMock.mock.calls[1][1].body as string);
    expect(workerBody.topK).toBe(2);
    expect(workerBody.threshold).toBe(0.4);
  });

  it('retrieves at most 50 candidates before applying local vector filters', async () => {
    configureDb({
      repos: [
        repoRow({ id: 1, name: 'rust-one', full_name: 'acme/rust-one', language: 'Rust' }),
        repoRow({ id: 2, name: 'python-one', full_name: 'acme/python-one', language: 'Python' }),
      ],
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ embeddings: [[0.1, 0.2]] }))
      .mockResolvedValueOnce(
        jsonResponse({
          matches: [
            { id: '1', score: 0.9 },
            { id: '2', score: 0.8 },
          ],
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const result = await provider.vectorSearch('retrieval', {
      topK: 1,
      languages: ['Rust'],
    });
    expect(result).toMatchObject({
      available: true,
      matches: [{ id: 1, score: 0.9 }],
      filtering: {
        mode: 'local_candidate_set',
        candidateLimit: 50,
        exactCorpusFilteredTopK: false,
      },
    });
    if (!result.available) throw new Error('Expected available vector search result');
    expect(result.filtering).toMatchObject({
      candidateCount: 2,
      filteredCount: 1,
    });
    const workerBody = JSON.parse(fetchMock.mock.calls[1][1].body as string);
    expect(workerBody.topK).toBe(50);
  });

  it('excludes the source and deterministically deduplicates similar matches', async () => {
    configureDb({
      repos: [
        repoRow({ id: 1, name: 'source', full_name: 'acme/source' }),
        repoRow({ id: 2, name: 'zeta', full_name: 'acme/zeta' }),
        repoRow({ id: 3, name: 'alpha', full_name: 'acme/alpha-two' }),
      ],
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ embeddings: [[0.1, 0.2]] }))
      .mockResolvedValueOnce(
        jsonResponse({
          matches: [
            { id: '1', score: 1.0 },
            { id: '2', score: 0.8 },
            { id: '2', score: 0.8 },
            { id: '3', score: 0.8 },
          ],
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const result = await provider.findSimilarRepositories('acme/source', {
      topK: 2,
      threshold: 0.2,
    });
    expect(result).toMatchObject({ available: true, sourceExcluded: true });
    if (!('available' in result) || !result.available) {
      throw new Error('Expected available similar repositories result');
    }
    expect(result.matches.map((match) => match.full_name)).toEqual(['acme/alpha-two', 'acme/zeta']);
    expect(result.matches.some((match) => match.id === 1)).toBe(false);
    const workerBody = JSON.parse(fetchMock.mock.calls[1][1].body as string);
    expect(workerBody.topK).toBe(10);
  });

  it('maps worker connection failures to worker_query_failed instead of throwing', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ embeddings: [[0.1, 0.2]] }))
      .mockRejectedValueOnce(new TypeError('fetch failed'));
    vi.stubGlobal('fetch', fetchMock);

    const result = await provider.vectorSearch('retrieval', {});
    expect(result).toMatchObject({ available: false });
    expect((result as { reason: string }).reason).toBe('worker_query_failed');
  });

  it('maps a worker timeout abort to worker_query_failed instead of throwing', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ embeddings: [[0.1, 0.2]] }))
      .mockRejectedValueOnce(
        new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
      );
    vi.stubGlobal('fetch', fetchMock);
    try {
      const result = await provider.vectorSearch('retrieval', {});
      expect(timeoutSpy).toHaveBeenCalledWith(15_000);
      expect(fetchMock.mock.calls[1]?.[1]?.signal).toBeInstanceOf(AbortSignal);
      expect(result).toMatchObject({ available: false });
      expect((result as { reason: string }).reason).toBe('worker_query_failed');
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it('maps a non-JSON worker response to worker_query_failed instead of throwing', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ embeddings: [[0.1, 0.2]] }))
      .mockResolvedValueOnce(new Response('<html>gateway error</html>', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await provider.vectorSearch('retrieval', {});
    expect(result).toMatchObject({ available: false });
    expect((result as { reason: string }).reason).toBe('worker_query_failed');
  });

  it('returns the declared unavailable result from findSimilarRepositories when the worker fails', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ embeddings: [[0.1, 0.2]] }))
      .mockRejectedValueOnce(new TypeError('fetch failed'));
    vi.stubGlobal('fetch', fetchMock);

    const result = await provider.findSimilarRepositories('acme/alpha', { topK: 3 });
    expect(result).toMatchObject({ available: false });
    expect((result as { reason: string }).reason).toBe('worker_query_failed');
  });

  it('rejects a JSON null worker payload instead of throwing or returning empty matches', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ embeddings: [[0.1, 0.2]] }))
      .mockResolvedValueOnce(new Response('null', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await provider.vectorSearch('retrieval', {});
    expect(result).toEqual({ available: false, reason: 'worker_query_failed' });
  });

  it('rejects a non-array matches field instead of silently returning empty matches', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ embeddings: [[0.1, 0.2]] }))
      .mockResolvedValueOnce(jsonResponse({ matches: 'not-an-array' }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await provider.vectorSearch('retrieval', {});
    expect(result).toEqual({ available: false, reason: 'worker_query_failed' });
  });
});

function createTrackedSqliteDb() {
  const db = new Database(':memory:');
  initializeSchema(db);
  const queries: string[] = [];
  let rowsRead = 0;
  const originalPrepare = db.prepare.bind(db);
  const trackedDb = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === 'prepare') {
        return (sql: string) => {
          queries.push(sql);
          const stmt = originalPrepare(sql);
          const originalAll = stmt.all.bind(stmt);
          stmt.all = (...args: unknown[]) => {
            const result = originalAll(...args);
            rowsRead += result.length;
            return result;
          };
          return stmt;
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return {
    db,
    trackedDb,
    queries,
    getRowsRead() {
      return rowsRead;
    },
    resetQueries() {
      queries.length = 0;
      rowsRead = 0;
    },
  };
}

function insertRepo(db: Database.Database, overrides: Record<string, unknown> = {}) {
  const row = repoRow(overrides);
  db.prepare(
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
  ).run(row);
}

function insertRelease(db: Database.Database, overrides: Record<string, unknown> = {}) {
  const row = {
    repo_id: 1,
    repo_full_name: 'acme/alpha',
    repo_name: 'alpha',
    ...releaseRow(overrides),
  };
  db.prepare(
    `INSERT INTO releases (
      id, tag_name, name, published_at, html_url, repo_id, repo_full_name, repo_name, prerelease, draft
    ) VALUES (
      @id, @tag_name, @name, @published_at, @html_url, @repo_id, @repo_full_name, @repo_name, @prerelease, @draft
    )`,
  ).run(row);
}

function seedVectorConfig(db: Database.Database) {
  db.prepare(
    `INSERT INTO embedding_configs (id, name, api_type, base_url, api_key_encrypted, model, is_active)
     VALUES ('embedding-1', 'local', 'ollama', 'http://127.0.0.1:11434', '', 'bge-m3', 1)`,
  ).run();
  db.prepare(
    `INSERT INTO vector_search_configs (id, enabled, worker_url, auth_token_encrypted, embedding_config_id)
     VALUES ('default', 1, 'https://worker.example', 'worker-token', 'embedding-1')`,
  ).run();
}

describe('MCP provider SQLite query pushdown', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('uses a single COUNT(*) query for getRepositoryCount without scanning full rows', () => {
    const { db, trackedDb, queries, resetQueries } = createTrackedSqliteDb();
    try {
      for (let i = 1; i <= 5; i += 1) {
        insertRepo(db, { id: i, name: `repo-${i}`, full_name: `acme/repo-${i}` });
      }
      getDbMock.mockReturnValue(trackedDb);
      resetQueries();

      expect(provider.getRepositoryCount()).toBe(5);
      expect(queries).toHaveLength(1);
      expect(queries[0]).toMatch(/SELECT COUNT\(\*\) AS count FROM repositories/i);
      expect(queries.some((sql) => sql.includes('SELECT * FROM repositories'))).toBe(false);
    } finally {
      db.close();
    }
  });

  it('hydrates vectorSearch matches with 1 IN query and skips SQL when matches is empty', async () => {
    const { db, trackedDb, queries, resetQueries } = createTrackedSqliteDb();
    try {
      seedVectorConfig(db);
      for (let i = 1; i <= 10; i += 1) {
        insertRepo(db, {
          id: i,
          name: `repo-${i}`,
          full_name: `acme/repo-${i}`,
          language: i % 2 === 0 ? 'TypeScript' : 'Rust',
        });
      }
      getDbMock.mockReturnValue(trackedDb);

      // 1) Non-empty matches: exactly 1 repositories hydration query, no full-table scan
      const fetchNonEmpty = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse({ embeddings: [[0.1, 0.2]] }))
        .mockResolvedValueOnce(
          jsonResponse({
            matches: [
              { id: '3', score: 0.92 },
              { id: '7', score: 0.85 },
              { id: '3', score: 0.8 },
            ],
          }),
        );
      vi.stubGlobal('fetch', fetchNonEmpty);
      resetQueries();

      const result = await provider.vectorSearch('retrieval', { topK: 5 });
      expect(result).toMatchObject({ available: true });
      const repoQueries = queries.filter((sql) => sql.includes('FROM repositories'));
      expect(repoQueries).toHaveLength(1);
      expect(repoQueries[0]).toMatch(/WHERE id IN \(\?, \?\)/);
      expect(repoQueries[0]).not.toMatch(/ORDER BY stargazers_count DESC LIMIT/i);

      // 2) Empty matches (unfiltered): 0 repositories queries
      const fetchEmpty = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse({ embeddings: [[0.1, 0.2]] }))
        .mockResolvedValueOnce(jsonResponse({ matches: [] }));
      vi.stubGlobal('fetch', fetchEmpty);
      resetQueries();

      const emptyResult = await provider.vectorSearch('nothing', { topK: 5 });
      expect(emptyResult).toEqual({ available: true, matches: [] });
      expect(queries.filter((sql) => sql.includes('FROM repositories'))).toHaveLength(0);

      // 3) Empty matches (filtered): 0 repositories queries, preserves filtering metadata
      const fetchEmptyFiltered = vi
        .fn()
        .mockResolvedValueOnce(jsonResponse({ embeddings: [[0.1, 0.2]] }))
        .mockResolvedValueOnce(jsonResponse({ matches: [] }));
      vi.stubGlobal('fetch', fetchEmptyFiltered);
      resetQueries();

      const emptyFilteredResult = await provider.vectorSearch('nothing', {
        topK: 5,
        languages: ['Rust'],
      });
      expect(emptyFilteredResult).toEqual({
        available: true,
        matches: [],
        filtering: {
          mode: 'local_candidate_set',
          candidateLimit: 50,
          exactCorpusFilteredTopK: false,
          candidateCount: 0,
          filteredCount: 0,
        },
      });
      expect(queries.filter((sql) => sql.includes('FROM repositories'))).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it('resolves 50-item getRepositories in at most 2 queries with order, duplicates, mixed IDs, and NOCASE names', () => {
    const { db, trackedDb, queries, resetQueries } = createTrackedSqliteDb();
    try {
      for (let i = 1; i <= 60; i += 1) {
        insertRepo(db, {
          id: i,
          name: `Repo-${i}`,
          full_name: `Acme/Repo-${i}`,
          stargazers_count: i * 10,
        });
      }
      getDbMock.mockReturnValue(trackedDb);

      // 50 mixed numeric IDs + case-insensitive full_names + duplicates + missing entries
      const inputs: string[] = [
        '1',
        'acme/repo-2',
        'ACME/REPO-2',
        '1',
        'missing/repo',
        '9999',
        ...Array.from({ length: 22 }, (_, idx) => String(idx + 3)),
        ...Array.from({ length: 22 }, (_, idx) => `ACME/repo-${idx + 25}`),
      ];
      expect(inputs).toHaveLength(50);

      resetQueries();
      const result = provider.getRepositories(inputs);
      expect(queries.length).toBeLessThanOrEqual(2);
      expect(queries).toHaveLength(2);
      expect(result.requested).toBe(50);
      expect(result.foundCount).toBe(48);
      expect(result.notFoundCount).toBe(2);
      expect(result.notFound).toEqual(['missing/repo', '9999']);
      expect(result.items.map((item) => item.input)).toEqual(inputs);
      expect(result.items[0]).toMatchObject({ input: '1', status: 'found', repository: { id: 1 } });
      expect(result.items[1]).toMatchObject({
        input: 'acme/repo-2',
        status: 'found',
        repository: { id: 2 },
      });
      expect(result.items[2]).toMatchObject({
        input: 'ACME/REPO-2',
        status: 'found',
        repository: { id: 2 },
      });
      expect(result.items[3]).toMatchObject({ input: '1', status: 'found', repository: { id: 1 } });
      expect(result.items[4]).toEqual({
        input: 'missing/repo',
        status: 'not_found',
        repository: null,
      });
      expect(result.items[5]).toEqual({ input: '9999', status: 'not_found', repository: null });

      // All numeric -> 1 query
      resetQueries();
      const numericOnly = provider.getRepositories(
        Array.from({ length: 50 }, (_, idx) => String(idx + 1)),
      );
      expect(queries).toHaveLength(1);
      expect(numericOnly.foundCount).toBe(50);

      // All full_name -> 1 query
      resetQueries();
      const namesOnly = provider.getRepositories(
        Array.from({ length: 50 }, (_, idx) => `acme/repo-${idx + 1}`),
      );
      expect(queries).toHaveLength(1);
      expect(namesOnly.foundCount).toBe(50);
    } finally {
      db.close();
    }
  });

  it('queries releases exactly once in getRepoEvidence and preserves latest_release and health facts', () => {
    const { db, trackedDb, queries, resetQueries } = createTrackedSqliteDb();
    try {
      insertRepo(db, { id: 1, name: 'alpha', full_name: 'acme/alpha' });
      insertRelease(db, {
        id: 101,
        repo_id: 1,
        tag_name: 'v1.0.0',
        name: 'Stable 1.0',
        published_at: '2026-01-10T00:00:00.000Z',
        prerelease: 0,
        draft: 0,
      });
      insertRelease(db, {
        id: 102,
        repo_id: 1,
        tag_name: 'v2.0.0-beta.1',
        name: 'Beta 2.0',
        published_at: '2026-03-10T00:00:00.000Z',
        prerelease: 1,
        draft: 0,
      });
      getDbMock.mockReturnValue(trackedDb);
      resetQueries();

      const result = provider.getRepoEvidence('acme/alpha');
      expect(result).not.toHaveProperty('error');
      const releaseQueries = queries.filter((sql) => sql.includes('FROM releases'));
      expect(releaseQueries).toHaveLength(1);

      const evidence = (
        result as {
          evidence: {
            latest_release: unknown;
            health: {
              release_count: number;
              latest_stable_version: string | null;
              latest_prerelease_version: string | null;
            };
          };
        }
      ).evidence;
      expect(evidence.latest_release).toEqual({
        id: 102,
        tag_name: 'v2.0.0-beta.1',
        name: 'Beta 2.0',
        html_url: 'https://github.com/acme/alpha/releases/tag/v1.0.0',
        published_at: '2026-03-10T00:00:00.000Z',
        prerelease: true,
        draft: false,
      });
      expect(evidence.health.release_count).toBe(2);
      expect(evidence.health.latest_stable_version).toBe('v1.0.0');
      expect(evidence.health.latest_prerelease_version).toBe('v2.0.0-beta.1');
    } finally {
      db.close();
    }
  });

  it('computes getStats with narrow column projection while handling malformed JSON and license sentinels', () => {
    const { db, trackedDb, queries, resetQueries } = createTrackedSqliteDb();
    try {
      insertRepo(db, {
        id: 1,
        name: 'a',
        full_name: 'acme/a',
        language: 'Rust',
        license: 'MIT',
        analyzed_at: '2026-02-01T00:00:00.000Z',
        analysis_failed: 0,
        subscribed_to_releases: 1,
        ai_tags: JSON.stringify(['cli', 'fast']),
        custom_tags: JSON.stringify(['favorite']),
      });
      insertRepo(db, {
        id: 2,
        name: 'b',
        full_name: 'acme/b',
        language: null,
        license: ' NOASSERTION ',
        analyzed_at: '2026-02-02T00:00:00.000Z',
        analysis_failed: 1,
        subscribed_to_releases: 0,
        ai_tags: '{not-valid-json',
        custom_tags: '"not-an-array"',
      });
      insertRepo(db, {
        id: 3,
        name: 'c',
        full_name: 'acme/c',
        language: 'TypeScript',
        license: '',
        analyzed_at: null,
        analysis_failed: 0,
        subscribed_to_releases: 1,
        ai_tags: null,
        custom_tags: JSON.stringify(['cli']),
      });
      getDbMock.mockReturnValue(trackedDb);
      resetQueries();

      const stats = provider.getStats();
      expect(queries).toHaveLength(2);
      expect(queries[0]).toMatch(/SELECT revision FROM sync_revisions WHERE slice = \?/i);
      expect(queries[1]).toMatch(/FROM repositories/i);
      expect(queries[1]).not.toContain('SELECT *');
      const expectedStats = {
        totalRepositories: 3,
        analyzed: 1,
        analysisFailed: 1,
        unanalyzed: 1,
        subscribedToReleases: 2,
        byLanguage: { Rust: 1, Unknown: 1, TypeScript: 1 },
        byLicense: { MIT: 1, __NO_LICENSE__: 2 },
        topTags: [
          { tag: 'cli', count: 2 },
          { tag: 'fast', count: 1 },
          { tag: 'favorite', count: 1 },
        ],
      };
      expect(stats).toEqual(expectedStats);

      // Warm call: hits revision-keyed cache with only the O(1) sync_revisions lookup
      resetQueries();
      const warmStats = provider.getStats();
      expect(queries).toHaveLength(1);
      expect(queries[0]).toMatch(/SELECT revision FROM sync_revisions WHERE slice = \?/i);
      expect(warmStats).toEqual(expectedStats);
    } finally {
      db.close();
    }
  });

  it('invalidates getStats cache on INSERT, UPDATE, and DELETE, isolates separate DB instances, clones defensively, and falls back without sync_revisions', () => {
    const first = createTrackedSqliteDb();
    const second = createTrackedSqliteDb();
    try {
      insertRepo(first.db, {
        id: 1,
        name: 'alpha',
        full_name: 'acme/alpha',
        language: 'Rust',
        license: 'MIT',
        ai_tags: JSON.stringify(['cli']),
        custom_tags: JSON.stringify(['core']),
      });
      insertRepo(second.db, {
        id: 1,
        name: 'beta',
        full_name: 'acme/beta',
        language: 'Go',
        license: 'Apache-2.0',
        ai_tags: JSON.stringify(['net']),
        custom_tags: JSON.stringify([]),
      });

      // Cold call on first DB -> 2 queries
      getDbMock.mockReturnValue(first.trackedDb);
      first.resetQueries();
      const coldFirst = provider.getStats();
      expect(first.queries).toHaveLength(2);
      expect(coldFirst.totalRepositories).toBe(1);
      expect(coldFirst.byLanguage).toEqual({ Rust: 1 });

      // Mutating returned object from cold call must not pollute cached state
      coldFirst.totalRepositories = 999;
      coldFirst.byLanguage.Rust = 999;
      coldFirst.byLicense.MIT = 999;
      coldFirst.topTags[0].count = 999;
      coldFirst.topTags.push({ tag: 'injected', count: 42 });

      // Warm call on first DB -> 1 query, uncorrupted values
      first.resetQueries();
      const warmFirst = provider.getStats();
      expect(first.queries).toHaveLength(1);
      expect(warmFirst.totalRepositories).toBe(1);
      expect(warmFirst.byLanguage).toEqual({ Rust: 1 });
      expect(warmFirst.byLicense).toEqual({ MIT: 1 });
      expect(warmFirst.topTags).toEqual([
        { tag: 'cli', count: 1 },
        { tag: 'core', count: 1 },
      ]);

      // Mutating warm return must also not pollute cache
      warmFirst.byLanguage.Injected = 1;
      warmFirst.topTags[0].tag = 'mutated';
      first.resetQueries();
      const warmFirstAgain = provider.getStats();
      expect(first.queries).toHaveLength(1);
      expect(warmFirstAgain.byLanguage).toEqual({ Rust: 1 });
      expect(warmFirstAgain.topTags[0].tag).toBe('cli');

      // Multi-profile isolation: second DB instance has independent cache
      getDbMock.mockReturnValue(second.trackedDb);
      second.resetQueries();
      const coldSecond = provider.getStats();
      expect(second.queries).toHaveLength(2);
      expect(coldSecond.byLanguage).toEqual({ Go: 1 });
      expect(coldSecond.byLicense).toEqual({ 'Apache-2.0': 1 });

      second.resetQueries();
      expect(provider.getStats().byLanguage).toEqual({ Go: 1 });
      expect(second.queries).toHaveLength(1);

      // Switching back to first DB still hits first DB cache
      getDbMock.mockReturnValue(first.trackedDb);
      first.resetQueries();
      expect(provider.getStats().byLanguage).toEqual({ Rust: 1 });
      expect(first.queries).toHaveLength(1);

      // Invalidation on INSERT (raw SQL + explicit transaction-level revision bump)
      insertRepo(first.db, {
        id: 2,
        name: 'gamma',
        full_name: 'acme/gamma',
        language: 'TypeScript',
        license: 'MIT',
        ai_tags: JSON.stringify(['cli']),
        custom_tags: JSON.stringify([]),
      });
      bumpSyncRevisions(first.db, 'repos');
      first.resetQueries();
      const afterInsert = provider.getStats();
      expect(first.queries).toHaveLength(2);
      expect(afterInsert.totalRepositories).toBe(2);
      expect(afterInsert.byLanguage).toEqual({ Rust: 1, TypeScript: 1 });

      // Invalidation on UPDATE
      first.db.prepare('UPDATE repositories SET language = ? WHERE id = ?').run('Python', 2);
      bumpSyncRevisions(first.db, 'repos');
      first.resetQueries();
      const afterUpdate = provider.getStats();
      expect(first.queries).toHaveLength(2);
      expect(afterUpdate.byLanguage).toEqual({ Rust: 1, Python: 1 });

      // Invalidation on DELETE
      first.db.prepare('DELETE FROM repositories WHERE id = ?').run(2);
      bumpSyncRevisions(first.db, 'repos');
      first.resetQueries();
      const afterDelete = provider.getStats();
      expect(first.queries).toHaveLength(2);
      expect(afterDelete.totalRepositories).toBe(1);
      expect(afterDelete.byLanguage).toEqual({ Rust: 1 });

      // Graceful fallback when sync_revisions table is absent (legacy DB / mock DB)
      first.db.exec('DROP TABLE sync_revisions');
      first.resetQueries();
      const noRevFirst = provider.getStats();
      expect(noRevFirst.totalRepositories).toBe(1);
      expect(first.queries.filter((sql) => sql.includes('FROM repositories'))).toHaveLength(1);

      // Repeated call without sync_revisions skips cache and recomputes
      first.resetQueries();
      const noRevSecond = provider.getStats();
      expect(noRevSecond.totalRepositories).toBe(1);
      expect(first.queries.filter((sql) => sql.includes('FROM repositories'))).toHaveLength(1);

      // Mock DB without sync_revisions handler also computes directly without caching null === null
      configureDb({ repos: [repoRow({ id: 10, language: 'Zig' })] });
      expect(provider.getStats().byLanguage).toEqual({ Zig: 1 });
      configureDb({ repos: [repoRow({ id: 11, language: 'Elixir' })] });
      expect(provider.getStats().byLanguage).toEqual({ Elixir: 1 });
    } finally {
      first.db.close();
      second.db.close();
    }
  });

  it('pushes structured WHERE filters in searchRepos with byte-for-byte parity to in-memory searchRepositories', () => {
    const { db, trackedDb, queries, resetQueries } = createTrackedSqliteDb();
    try {
      insertRepo(db, {
        id: 1,
        name: 'alpha',
        full_name: 'acme/alpha',
        language: 'Rust',
        stargazers_count: 500,
        custom_category: 'infra',
        analyzed_at: '2026-02-01T00:00:00.000Z',
        analysis_failed: 0,
        subscribed_to_releases: 1,
        category_locked: 1,
        license: 'MIT',
        ai_tags: JSON.stringify(['vector', 'fast']),
      });
      insertRepo(db, {
        id: 2,
        name: 'beta',
        full_name: 'acme/beta',
        language: 'TypeScript',
        stargazers_count: 150,
        custom_category: 'frontend',
        analyzed_at: '2026-02-02T00:00:00.000Z',
        analysis_failed: 1,
        subscribed_to_releases: 0,
        category_locked: 0,
        license: 'Apache-2.0',
        ai_tags: JSON.stringify(['ui']),
      });
      insertRepo(db, {
        id: 3,
        name: 'gamma',
        full_name: 'acme/gamma',
        language: null,
        stargazers_count: 0,
        custom_category: null,
        analyzed_at: null,
        analysis_failed: 0,
        subscribed_to_releases: 0,
        category_locked: 0,
        license: null,
        ai_tags: JSON.stringify([]),
      });
      insertRepo(db, {
        id: 4,
        name: 'delta',
        full_name: 'acme/delta',
        language: 'Rust',
        stargazers_count: 150,
        custom_category: 'infra',
        analyzed_at: '',
        analysis_failed: 0,
        subscribed_to_releases: 1,
        category_locked: 0,
        license: 'NOASSERTION',
        ai_tags: JSON.stringify(['vector']),
      });
      getDbMock.mockReturnValue(trackedDb);

      const allRepos = provider.loadAllRepositories();
      const filterCases = [
        {},
        { category: 'all' },
        { category: 'infra' },
        { languages: ['Rust'] },
        { languages: ['Rust', 'TypeScript'] },
        { languages: [''] },
        { minStars: 150, maxStars: 500 },
        { minStars: 0, maxStars: 0 },
        { isAnalyzed: true },
        { isAnalyzed: false },
        { analysisFailed: true },
        { analysisFailed: false },
        { isAnalyzed: true, analysisFailed: true },
        { isSubscribed: true },
        { isSubscribed: false },
        { isCategoryLocked: true },
        { isCategoryLocked: false },
        {
          category: 'infra',
          languages: ['Rust'],
          minStars: 100,
          isSubscribed: true,
          tags: ['vector'],
          query: 'acme',
          sortBy: 'stars' as const,
          sortOrder: 'desc' as const,
          limit: 10,
          offset: 0,
        },
        {
          licenses: ['__NO_LICENSE__'],
          healthHasLicense: false,
          sortBy: 'name' as const,
          sortOrder: 'asc' as const,
        },
      ];

      for (const filters of filterCases) {
        resetQueries();
        const pushed = provider.searchRepos(filters);
        const baselineRaw = searchRepositories(allRepos, filters);
        const baseline = {
          total: baselineRaw.total,
          count: baselineRaw.items.length,
          offset: filters.offset ?? 0,
          limit: Math.min(100, Math.max(1, filters.limit ?? 20)),
          items: baselineRaw.items.map((r) => projectRepoForAgent(r)),
        };
        expect(JSON.stringify(pushed)).toBe(JSON.stringify(baseline));
      }

      // Verify structured multi-filter generates a single-scan window query evaluating WHERE once
      resetQueries();
      provider.searchRepos({
        category: 'infra',
        languages: ['Rust'],
        minStars: 100,
        isAnalyzed: true,
        isSubscribed: true,
        isCategoryLocked: true,
      });
      expect(queries).toHaveLength(1);
      expect(queries[0]).toMatch(
        /SELECT \*, COUNT\(\*\) OVER\(\) AS __total_count FROM repositories.*ORDER BY .* LIMIT \? OFFSET \?/i,
      );
      expect(queries[0]).toContain('WHERE');
      expect(queries[0]).toContain('custom_category = ?');
      expect(queries[0]).toContain('language IN (?)');
      expect(queries[0]).toContain('COALESCE(stargazers_count, 0) >= ?');
      expect(queries[0]).toContain('COALESCE(subscribed_to_releases, 0) != 0');
      expect(queries[0]).toContain('COALESCE(category_locked, 0) != 0');
    } finally {
      db.close();
    }
  });

  it('matches in-memory searchRepositories across all sortBy modes, directions, offsets, empty pages, and null/empty timestamps', () => {
    const { db, trackedDb, queries, resetQueries } = createTrackedSqliteDb();
    try {
      const seedRows = [
        {
          id: 1,
          name: 'Beta',
          full_name: 'org/Beta',
          stargazers_count: 200,
          created_at: '2025-01-10T00:00:00.000Z',
          updated_at: '2026-01-10T00:00:00.000Z',
          pushed_at: '2026-02-10T00:00:00.000Z',
          starred_at: '2026-03-10T00:00:00.000Z',
        },
        {
          id: 2,
          name: 'alpha',
          full_name: 'acme/alpha',
          stargazers_count: 200,
          created_at: null,
          updated_at: '2026-02-15T00:00:00.000Z',
          pushed_at: '',
          starred_at: null,
        },
        {
          id: 3,
          name: 'alpha',
          full_name: 'zeta/alpha',
          stargazers_count: 50,
          created_at: '',
          updated_at: null,
          pushed_at: null,
          starred_at: '',
        },
        {
          id: 4,
          name: 'Gamma',
          full_name: 'acme/Gamma',
          stargazers_count: 500,
          created_at: '2024-06-01T00:00:00.000Z',
          updated_at: '',
          pushed_at: null,
          starred_at: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 5,
          name: 'delta',
          full_name: 'acme/delta',
          stargazers_count: 0,
          created_at: '2025-01-10T00:00:00.000Z',
          updated_at: '2026-02-10T00:00:00.000Z',
          pushed_at: '2026-02-10T00:00:00.000Z',
          starred_at: '2026-03-10T00:00:00.000Z',
        },
      ];
      for (const row of seedRows) {
        insertRepo(db, row);
      }
      getDbMock.mockReturnValue(trackedDb);

      const allRepos = provider.loadAllRepositories();
      const sortModes = ['stars', 'updated', 'name', 'starred', 'created'] as const;
      const sortOrders = ['desc', 'asc'] as const;
      const pages = [
        { limit: 2, offset: 0 },
        { limit: 2, offset: 2 },
        { limit: 2, offset: 4 },
        { limit: 2, offset: 10 }, // out-of-range empty page
        { limit: 0, offset: -5 }, // clamped limit -> 1, clamped offset -> 0
      ];

      for (const sortBy of sortModes) {
        for (const sortOrder of sortOrders) {
          for (const page of pages) {
            const filters = { sortBy, sortOrder, ...page };
            resetQueries();
            const pushed = provider.searchRepos(filters);
            expect(queries.length).toBeGreaterThanOrEqual(1);
            expect(queries.length).toBeLessThanOrEqual(2);
            expect(queries[0]).toMatch(
              /ORDER BY .*full_name COLLATE NOCASE ASC LIMIT \? OFFSET \?/i,
            );

            const baselineRaw = searchRepositories(allRepos, filters);
            const baseline = {
              total: baselineRaw.total,
              count: baselineRaw.items.length,
              offset: Math.max(0, filters.offset ?? 0),
              limit: Math.min(100, Math.max(1, filters.limit ?? 20)),
              items: baselineRaw.items.map((r) => projectRepoForAgent(r)),
            };
            expect(JSON.stringify(pushed)).toBe(JSON.stringify(baseline));
          }
        }
      }
    } finally {
      db.close();
    }
  });

  it('uses the SQL pagination fast path without over-fetching rows and falls back for non-SQL filters', () => {
    const { db, trackedDb, queries, getRowsRead, resetQueries } = createTrackedSqliteDb();
    try {
      for (let i = 1; i <= 50; i += 1) {
        insertRepo(db, {
          id: i,
          name: `repo-${String(i).padStart(2, '0')}`,
          full_name: `acme/repo-${String(i).padStart(2, '0')}`,
          stargazers_count: i * 10,
          language: i % 2 === 0 ? 'Rust' : 'TypeScript',
          custom_category: i % 3 === 0 ? 'infra' : 'ai',
          ai_tags: JSON.stringify(i % 4 === 0 ? ['vector'] : ['cli']),
          ai_platforms: JSON.stringify(i % 5 === 0 ? ['macos'] : ['linux']),
          license: i % 2 === 0 ? 'MIT' : null,
        });
      }
      getDbMock.mockReturnValue(trackedDb);
      const allRepos = provider.loadAllRepositories();

      // 1) Unfiltered fast path (non-zero offset): composite-index page query + covering COUNT(*), reads at most `limit` rows
      resetQueries();
      const unfiltered = provider.searchRepos({ limit: 5, offset: 10 });
      expect(queries).toHaveLength(2);
      expect(queries[0]).toMatch(/SELECT \* FROM repositories ORDER BY .* LIMIT \? OFFSET \?/i);
      expect(queries[1]).toMatch(/SELECT COUNT\(\*\) AS total FROM repositories/i);
      expect(getRowsRead()).toBeLessThanOrEqual(5);
      expect(unfiltered.total).toBe(50);
      expect(unfiltered.count).toBe(5);
      expect(unfiltered.offset).toBe(10);
      expect(unfiltered.limit).toBe(5);

      // 1b) Short first page on simple indexed path short-circuits COUNT(*) -> only 1 query
      resetQueries();
      const shortFirstPage = provider.searchRepos({ category: 'infra', limit: 100, offset: 0 });
      expect(queries).toHaveLength(1);
      expect(queries[0]).toMatch(/SELECT \* FROM repositories WHERE custom_category = \?/i);
      expect(shortFirstPage.total).toBe(shortFirstPage.count);
      expect(shortFirstPage.count).toBeGreaterThan(0);

      // 2) Structured multi-filter fast path: single-scan window query evaluates WHERE only once
      resetQueries();
      const structured = provider.searchRepos({
        category: 'infra',
        languages: ['Rust'],
        query: '   ',
        tags: [],
        platforms: [],
        licenses: [],
        limit: 3,
        offset: 0,
      });
      expect(queries).toHaveLength(1);
      expect(queries[0]).toMatch(
        /SELECT \*, COUNT\(\*\) OVER\(\) AS __total_count FROM repositories WHERE .* ORDER BY .* LIMIT \? OFFSET \?/i,
      );
      expect(getRowsRead()).toBeLessThanOrEqual(3);
      expect(structured.count).toBeLessThanOrEqual(3);
      expect(structured.total).toBeGreaterThan(structured.count);

      // 3) Pushed-down filters (SQL-safe query, tags, platforms, licenses, health) use the single-scan window query
      const pushedFastPathCases = [
        { query: 'repo-1', limit: 5 },
        { tags: ['vector'], limit: 5 },
        { platforms: ['macos'], limit: 5 },
        { licenses: ['MIT'], limit: 5 },
        { healthArchived: false, limit: 5 },
        { healthArchived: true, limit: 5 },
        { healthRecentActivity: true, limit: 5 },
        { healthRecentActivity: false, limit: 5 },
        { healthHasLicense: true, limit: 5 },
        { healthHasLicense: false, limit: 5 },
      ];
      for (const filters of pushedFastPathCases) {
        resetQueries();
        const result = provider.searchRepos(filters);
        expect(queries).toHaveLength(1);
        expect(queries[0]).toMatch(
          /SELECT \*, COUNT\(\*\) OVER\(\) AS __total_count FROM repositories WHERE .* ORDER BY .* LIMIT \? OFFSET \?/i,
        );
        expect(getRowsRead()).toBeLessThanOrEqual(5);
        const baselineRaw = searchRepositories(allRepos, filters);
        const baseline = {
          total: baselineRaw.total,
          count: baselineRaw.items.length,
          offset: 0,
          limit: 5,
          items: baselineRaw.items.map((r) => projectRepoForAgent(r)),
        };
        expect(JSON.stringify(result)).toBe(JSON.stringify(baseline));
      }

      // 3b) Pagination boundary regression: offset=0, middle page, last page, empty result, and offset >= total
      const boundaryFilterSets = [
        { category: 'infra' }, // simple indexed path
        { languages: ['Rust'] }, // simple indexed path
        { query: 'repo-1' }, // window-count path
        { tags: ['vector'] }, // window-count path
        { query: 'no-such-match-xyz' }, // empty result set
      ];
      for (const baseFilters of boundaryFilterSets) {
        for (const page of [
          { limit: 4, offset: 0 },
          { limit: 4, offset: 4 },
          { limit: 4, offset: 12 },
          { limit: 4, offset: 200 }, // out-of-bounds offset >= total
        ]) {
          const filters = { ...baseFilters, ...page };
          const pushed = provider.searchRepos(filters);
          const baselineRaw = searchRepositories(allRepos, filters);
          const baseline = {
            total: baselineRaw.total,
            count: baselineRaw.items.length,
            offset: page.offset,
            limit: page.limit,
            items: baselineRaw.items.map((r) => projectRepoForAgent(r)),
          };
          expect(JSON.stringify(pushed)).toBe(JSON.stringify(baseline));
        }
      }

      // 4) Non-SQL filters (non-ASCII cased query) fall back to single-query + in-memory searchRepositories
      const fallbackCases = [{ query: 'Café', limit: 5 }];
      for (const filters of fallbackCases) {
        resetQueries();
        const result = provider.searchRepos(filters);
        expect(queries).toHaveLength(1);
        expect(queries[0]).not.toMatch(/OFFSET/i);
        const baselineRaw = searchRepositories(allRepos, filters);
        const baseline = {
          total: baselineRaw.total,
          count: baselineRaw.items.length,
          offset: 0,
          limit: 5,
          items: baselineRaw.items.map((r) => projectRepoForAgent(r)),
        };
        expect(JSON.stringify(result)).toBe(JSON.stringify(baseline));
      }

      // 5) Fractional limit/offset are truncated before SQL binding and match the fallback path
      expect(provider.searchRepos({ limit: 2.9, offset: 1.9 })).toEqual(
        provider.searchRepos({ limit: 2, offset: 1 }),
      );
      expect(provider.searchRepos({ tags: ['vector'], limit: 2.9, offset: 1.9 })).toEqual(
        provider.searchRepos({ tags: ['vector'], limit: 2, offset: 1 }),
      );
    } finally {
      db.close();
    }
  });

  it('maintains byte-for-byte parity for license sentinels, timestamps, malformed JSON, special chars, and non-ASCII fallback', () => {
    const { db, trackedDb, queries, getRowsRead, resetQueries } = createTrackedSqliteDb();
    try {
      const now = Date.now();
      const recentIso = new Date(now - 30 * 86_400_000).toISOString();
      const staleIso = new Date(now - 400 * 86_400_000).toISOString();

      insertRepo(db, {
        id: 1,
        name: 'percent_100%[ok]',
        full_name: 'acme/percent_100%[ok]',
        description: `Special chars "quoted" and 'single' [brackets] 100%_match`,
        license: '  MIT \t\n',
        pushed_at: recentIso,
        updated_at: staleIso,
        topics: JSON.stringify(['sqlite-fast', '中文标签']),
        ai_tags: JSON.stringify(['vector']),
        ai_platforms: JSON.stringify(['linux']),
        custom_tags: JSON.stringify(['starred-core']),
      });
      insertRepo(db, {
        id: 2,
        name: 'sentinel-other',
        full_name: 'acme/sentinel-other',
        description: 'Has whitespace-padded sentinel license and malformed JSON arrays',
        license: '  Other \r\n',
        pushed_at: 'not-a-valid-date',
        updated_at: recentIso,
        topics: '{malformed-json',
        ai_tags: '{"not":"an-array"}',
        ai_platforms: 'null',
        custom_tags: '42',
      });
      insertRepo(db, {
        id: 3,
        name: 'sentinel-no-license',
        full_name: 'acme/sentinel-no-license',
        description: 'Stale repo with no-license sentinel and CAFÉ notes',
        license: ' no-license ',
        pushed_at: staleIso,
        updated_at: staleIso,
        topics: JSON.stringify(['legacy']),
        ai_tags: JSON.stringify([]),
        ai_platforms: JSON.stringify(['macos']),
        custom_tags: JSON.stringify([]),
      });
      insertRepo(db, {
        id: 4,
        name: 'null-timestamps',
        full_name: 'acme/null-timestamps',
        description: 'Repo with null/empty timestamps and Über / Straße text',
        license: 'None',
        pushed_at: null,
        updated_at: '',
        topics: JSON.stringify(['unicode-case']),
        ai_tags: JSON.stringify(['ÜBER']),
        ai_platforms: JSON.stringify(['windows']),
        custom_tags: JSON.stringify([]),
      });
      insertRepo(db, {
        id: 5,
        name: 'apache-repo',
        full_name: 'acme/apache-repo',
        description: 'Recent repo via updated_at with Apache-2.0',
        custom_description: '中文描述搜索测试',
        license: '\tApache-2.0 ',
        pushed_at: '',
        updated_at: recentIso,
        topics: JSON.stringify(['http']),
        ai_tags: JSON.stringify(['backend']),
        ai_platforms: JSON.stringify(['docker']),
        custom_tags: JSON.stringify(['prod']),
      });
      getDbMock.mockReturnValue(trackedDb);

      const allRepos = provider.loadAllRepositories();

      const sqlFastPathCases = [
        // License normalization & sentinels
        { licenses: ['MIT'] },
        { licenses: ['Apache-2.0'] },
        { licenses: ['__NO_LICENSE__'] },
        { licenses: ['MIT', '__NO_LICENSE__'] },
        { healthHasLicense: true },
        { healthHasLicense: false },
        // healthArchived always 0 rows on fast path
        { healthArchived: true },
        { healthArchived: false },
        // healthRecentActivity (pushed_at, invalid pushed_at -> updated_at fallback, stale, null/empty)
        { healthRecentActivity: true },
        { healthRecentActivity: false },
        // SQLite LIKE-special characters and quotes (handled safely via INSTR)
        { query: '100%_' },
        { query: '[ok]' },
        { query: `"quoted" 'single'` },
        { query: '[brackets]' },
        // JSON array column search + malformed JSON resilience
        { query: 'sqlite-fast' },
        { query: 'starred-core' },
        { query: 'docker' },
        { query: 'malformed-json' },
        // Normalized license searchable via query
        { query: '__no_license__' },
        { query: 'apache-2.0' },
        // Uncased Unicode (CJK) stays on SQL fast path
        { query: '中文描述' },
        { query: '中文标签' },
        // Combined query + license + health
        {
          query: 'recent apache-2.0',
          licenses: ['Apache-2.0'],
          healthRecentActivity: true,
          healthHasLicense: true,
        },
      ];

      for (const filters of sqlFastPathCases) {
        resetQueries();
        const pushed = provider.searchRepos({ ...filters, limit: 10, offset: 0 });
        expect(queries).toHaveLength(1);
        expect(queries[0]).toMatch(
          /SELECT \*, COUNT\(\*\) OVER\(\) AS __total_count FROM repositories WHERE .* ORDER BY .* LIMIT \? OFFSET \?/i,
        );
        expect(getRowsRead()).toBeLessThanOrEqual(10);

        const baselineRaw = searchRepositories(allRepos, { ...filters, limit: 10, offset: 0 });
        const baseline = {
          total: baselineRaw.total,
          count: baselineRaw.items.length,
          offset: 0,
          limit: 10,
          items: baselineRaw.items.map((r) => projectRepoForAgent(r)),
        };
        expect(JSON.stringify(pushed)).toBe(JSON.stringify(baseline));
      }

      // Non-ASCII cased queries must fall back to in-memory performBasicTextSearch for exact Unicode folding
      const unicodeFallbackCases = [
        { query: 'café' },
        { query: 'CAFÉ' },
        { query: 'über' },
        { query: 'straße' },
        { query: 'café stale' },
      ];

      for (const filters of unicodeFallbackCases) {
        resetQueries();
        const result = provider.searchRepos({ ...filters, limit: 10, offset: 0 });
        expect(queries).toHaveLength(1);
        expect(queries[0]).not.toMatch(/OFFSET/i);

        const baselineRaw = searchRepositories(allRepos, { ...filters, limit: 10, offset: 0 });
        const baseline = {
          total: baselineRaw.total,
          count: baselineRaw.items.length,
          offset: 0,
          limit: 10,
          items: baselineRaw.items.map((r) => projectRepoForAgent(r)),
        };
        expect(result.total).toBeGreaterThan(0);
        expect(JSON.stringify(result)).toBe(JSON.stringify(baseline));
      }
    } finally {
      db.close();
    }
  });

  it('matches Unicode ASCII-folding edge cases (U+0130, U+212A) and ECMAScript whitespace license trimming', () => {
    const { db, trackedDb, queries, resetQueries } = createTrackedSqliteDb();
    try {
      const noIorKDefaults = {
        language: 'Rust',
        ai_summary: 'map tool',
        ai_tags: JSON.stringify(['core']),
        ai_platforms: JSON.stringify(['macos']),
        custom_description: null,
        custom_tags: JSON.stringify([]),
        custom_category: 'tools',
        topics: JSON.stringify([]),
      };
      insertRepo(db, {
        ...noIorKDefaults,
        id: 1,
        name: 'tr-map',
        full_name: 'acme/tr-map',
        description: 'İstanbul map',
        license: '\u00a0MPL-2.0\u00a0',
        topics: JSON.stringify(['café']),
      });
      insertRepo(db, {
        ...noIorKDefaults,
        id: 2,
        name: 'tr-tag',
        full_name: 'acme/tr-tag',
        description: 'tag only',
        license: '\u00a0Other\u00a0',
        topics: JSON.stringify(['İzmr']),
      });
      insertRepo(db, {
        ...noIorKDefaults,
        id: 3,
        name: 'temp-desc',
        full_name: 'acme/temp-desc',
        description: '\u212aevn CAFÉ notes',
        license: '\ufeffMIT',
        topics: JSON.stringify(['heat']),
      });
      insertRepo(db, {
        ...noIorKDefaults,
        id: 4,
        name: 'temp-tag',
        full_name: 'acme/temp-tag',
        description: 'tag only',
        license: '\u3000',
        topics: JSON.stringify(['\u212aelvn']),
      });
      insertRepo(db, {
        ...noIorKDefaults,
        id: 5,
        name: 'nbsp-mit',
        full_name: 'acme/nbsp-mit',
        description: 'nbsp license',
        license: '\u00a0MIT\u00a0',
        topics: JSON.stringify([]),
      });
      getDbMock.mockReturnValue(trackedDb);
      const allRepos = provider.loadAllRepositories();

      const fastPathCases = [
        // U+0130 ('İ') -> 'i\u0307' (both text and JSON array columns) and U+212A ('K') -> 'k'
        { query: 'i' },
        { query: 'i\u0307stanbul' },
        { query: 'i\u0307zmr' },
        { query: '\u0307' },
        { query: 'k' },
        { query: 'kevn' },
        { query: 'kelvn' },
        // ECMAScript whitespace trimming for licenses
        { licenses: ['MIT'] },
        { licenses: ['__NO_LICENSE__'] },
        { healthHasLicense: true },
        { healthHasLicense: false },
      ];

      for (const filters of fastPathCases) {
        resetQueries();
        const pushed = provider.searchRepos({ ...filters, limit: 10, offset: 0 });
        expect(queries).toHaveLength(1);
        expect(queries[0]).toMatch(/COUNT\(\*\) OVER\(\) AS __total_count/i);
        const baselineRaw = searchRepositories(allRepos, { ...filters, limit: 10, offset: 0 });
        const baseline = {
          total: baselineRaw.total,
          count: baselineRaw.items.length,
          offset: 0,
          limit: 10,
          items: baselineRaw.items.map((r) => projectRepoForAgent(r)),
        };
        expect(pushed.total).toBeGreaterThan(0);
        expect(JSON.stringify(pushed)).toBe(JSON.stringify(baseline));
      }

      // Specific match assertions proving neither row is masked by accidental ASCII 'i'/'k'
      expect(
        provider
          .searchRepos({ query: 'i\u0307stanbul', limit: 10, offset: 0 })
          .items.map((r) => r.id),
      ).toEqual([1]);
      expect(
        provider.searchRepos({ query: 'i\u0307zmr', limit: 10, offset: 0 }).items.map((r) => r.id),
      ).toEqual([2]);
      expect(
        provider.searchRepos({ query: '\u0307', limit: 10, offset: 0 }).items.map((r) => r.id),
      ).toEqual([1, 2]);
      expect(
        provider.searchRepos({ query: 'kevn', limit: 10, offset: 0 }).items.map((r) => r.id),
      ).toEqual([3]);
      expect(
        provider.searchRepos({ query: 'kelvn', limit: 10, offset: 0 }).items.map((r) => r.id),
      ).toEqual([4]);
      expect(
        provider.searchRepos({ licenses: ['MIT'], limit: 10, offset: 0 }).items.map((r) => r.id),
      ).toEqual([5, 3]);
      expect(
        provider
          .searchRepos({ licenses: ['__NO_LICENSE__'], limit: 10, offset: 0 })
          .items.map((r) => r.id),
      ).toEqual([4, 2]);

      // Mixed non-ASCII token + ASCII token matching U+0130 / U+212A via fallback path
      const mixedFallbackCases = [
        { query: 'café i', expectedIds: [3, 1] },
        { query: 'café k', expectedIds: [3] },
        { query: 'café kevn', expectedIds: [3] },
      ];
      for (const { expectedIds, ...filters } of mixedFallbackCases) {
        resetQueries();
        const result = provider.searchRepos({ ...filters, limit: 10, offset: 0 });
        expect(queries).toHaveLength(1);
        const baselineRaw = searchRepositories(allRepos, { ...filters, limit: 10, offset: 0 });
        const baseline = {
          total: baselineRaw.total,
          count: baselineRaw.items.length,
          offset: 0,
          limit: 10,
          items: baselineRaw.items.map((r) => projectRepoForAgent(r)),
        };
        expect(result.items.map((r) => r.id)).toEqual(expectedIds);
        expect(JSON.stringify(result)).toBe(JSON.stringify(baseline));
      }
    } finally {
      db.close();
    }
  });

  it('pushes tags and platforms with byte-for-byte parity across JSON columns, escapes, case sensitivity, malformed/non-string JSON, empty strings, and oversized filter fallback', () => {
    const { db, trackedDb, queries, getRowsRead, resetQueries } = createTrackedSqliteDb();
    try {
      insertRepo(db, {
        id: 1,
        name: 'from-ai-tags',
        full_name: 'acme/from-ai-tags',
        stargazers_count: 300,
        ai_tags: JSON.stringify(['vector', 'CaseSensitive']),
        topics: JSON.stringify([]),
        custom_tags: JSON.stringify([]),
        ai_platforms: JSON.stringify(['macos', 'linux']),
      });
      insertRepo(db, {
        id: 2,
        name: 'from-topics',
        full_name: 'acme/from-topics',
        stargazers_count: 250,
        ai_tags: JSON.stringify([]),
        topics: JSON.stringify(['sqlite', '中文标签']),
        custom_tags: JSON.stringify([]),
        ai_platforms: JSON.stringify(['windows']),
      });
      insertRepo(db, {
        id: 3,
        name: 'from-custom-tags',
        full_name: 'acme/from-custom-tags',
        stargazers_count: 200,
        ai_tags: JSON.stringify([]),
        topics: JSON.stringify([]),
        custom_tags: JSON.stringify(['favorite', '']),
        ai_platforms: JSON.stringify(['docker', '']),
      });
      insertRepo(db, {
        id: 4,
        name: 'json-escapes',
        full_name: 'acme/json-escapes',
        stargazers_count: 150,
        // Raw JSON with Unicode escape (\u0076 = 'v') and literal backslash
        ai_tags: '["\\u0076ector-escaped", "path\\\\slash"]',
        topics: JSON.stringify([]),
        custom_tags: JSON.stringify([]),
        // Raw JSON with Unicode escape (\u006d = 'm') -> decodes to "macos"
        ai_platforms: '["\\u006dacos"]',
      });
      insertRepo(db, {
        id: 5,
        name: 'malformed-and-non-string',
        full_name: 'acme/malformed-and-non-string',
        stargazers_count: 100,
        ai_tags: '[123, true, false, null, {"nested": "vector"}]',
        topics: '{invalid-json',
        custom_tags: '{"not":"an-array"}',
        ai_platforms: '"macos"',
      });
      insertRepo(db, {
        id: 6,
        name: 'null-and-empty-json',
        full_name: 'acme/null-and-empty-json',
        stargazers_count: 50,
        ai_tags: null,
        topics: '',
        custom_tags: '42',
        ai_platforms: null,
      });
      getDbMock.mockReturnValue(trackedDb);
      const allRepos = provider.loadAllRepositories();

      const fastPathCases = [
        // Single tag across ai_tags, topics, custom_tags
        { tags: ['vector'] },
        { tags: ['sqlite'] },
        { tags: ['favorite'] },
        { tags: ['中文标签'] },
        // Multi-tag OR + duplicates
        { tags: ['vector', 'sqlite', 'favorite', 'vector'] },
        // Case sensitivity (must NOT match 'CaseSensitive' for 'casesensitive')
        { tags: ['CaseSensitive'] },
        { tags: ['casesensitive'] },
        { tags: ['VECTOR'] },
        // Platforms single & multi OR + case sensitivity
        { platforms: ['macos'] },
        { platforms: ['windows', 'docker'] },
        { platforms: ['MacOS'] },
        // Backslash and Unicode escape decoding via json_each + INSTR '\' prefilter
        { tags: ['vector-escaped'] },
        { tags: ['path\\slash'] },
        // Non-string JSON elements must NOT match stringified values
        { tags: ['123'] },
        { tags: ['true'] },
        { tags: ['null'] },
        // Empty string element in filter
        { tags: [''] },
        { platforms: [''] },
        // Combined tags + platforms + sortBy
        {
          tags: ['vector', 'vector-escaped'],
          platforms: ['macos'],
          sortBy: 'name' as const,
          sortOrder: 'asc' as const,
        },
      ];

      for (const filters of fastPathCases) {
        resetQueries();
        const pushed = provider.searchRepos({ ...filters, limit: 10, offset: 0 });
        expect(queries).toHaveLength(1);
        expect(queries[0]).toMatch(
          /SELECT \*, COUNT\(\*\) OVER\(\) AS __total_count FROM repositories WHERE .* ORDER BY .* LIMIT \? OFFSET \?/i,
        );
        expect(getRowsRead()).toBeLessThanOrEqual(10);

        const baselineRaw = searchRepositories(allRepos, { ...filters, limit: 10, offset: 0 });
        const baseline = {
          total: baselineRaw.total,
          count: baselineRaw.items.length,
          offset: 0,
          limit: 10,
          items: baselineRaw.items.map((r) => projectRepoForAgent(r)),
        };
        expect(JSON.stringify(pushed)).toBe(JSON.stringify(baseline));
      }

      // Specific assertions confirming Unicode-escaped platform & non-string rejection
      expect(
        provider.searchRepos({ platforms: ['macos'], limit: 10 }).items.map((r) => r.id),
      ).toEqual([1, 4]);
      expect(provider.searchRepos({ tags: ['123'], limit: 10 }).total).toBe(0);
      expect(provider.searchRepos({ tags: [''], limit: 10 }).items.map((r) => r.id)).toEqual([3]);
      expect(provider.searchRepos({ platforms: [''], limit: 10 }).items.map((r) => r.id)).toEqual([
        3,
      ]);

      // Oversized tag list exceeds SQLITE_IN_CHUNK_SIZE param budget -> safely falls back to memory
      const hugeTags = ['vector', ...Array.from({ length: 120 }, (_, i) => `unused-tag-${i}`)];
      resetQueries();
      const hugeResult = provider.searchRepos({ tags: hugeTags, limit: 10, offset: 0 });
      expect(queries).toHaveLength(1);
      expect(queries[0]).not.toMatch(/OFFSET/i);
      expect(hugeResult.items.map((r) => r.id)).toEqual([1]);
    } finally {
      db.close();
    }
  });
});

async function listenStub(
  handler: http.RequestListener,
): Promise<{ server: http.Server; port: number }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to resolve stub server port');
  }
  return { server, port: address.port };
}

describe('MCP provider Gemini key header and error redaction', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    loggerWarnMock.mockClear();
  });

  it('sends Gemini API key in x-goog-api-key header and never leaks it in MCP errors or logs', async () => {
    const canaryKey = 'test-gemini-canary-key-98765';
    const capturedRequests: Array<{ url: string; headers: http.IncomingHttpHeaders }> = [];
    let callCount = 0;

    const stub = await listenStub((req, res) => {
      callCount += 1;
      capturedRequests.push({ url: req.url || '', headers: req.headers });
      res.writeHead(400, { 'Content-Type': 'application/json' });
      const message =
        callCount === 1 ? 'Invalid argument' : `Invalid argument echoing ${canaryKey}`;
      res.end(JSON.stringify({ error: { code: 400, message } }));
    });

    try {
      configureDb({
        embeddingConfig: {
          api_type: 'gemini',
          model: 'text-embedding-004',
          api_key_encrypted: canaryKey,
          base_url: `http://127.0.0.1:${stub.port}`,
        },
      });

      const searchResult = await provider.vectorSearch('test query');
      expect(searchResult.available).toBe(false);
      if (searchResult.available) throw new Error('Expected unavailable vector search result');
      expect(searchResult.reason).toContain('embedding_failed');
      expect(searchResult.reason).toContain('400');
      expect(JSON.stringify(searchResult)).not.toContain(canaryKey);

      const similarResult = await provider.findSimilarRepositories('acme/alpha');
      expect('available' in similarResult && similarResult.available).toBe(false);
      if (!('available' in similarResult) || similarResult.available) {
        throw new Error('Expected unavailable similar repositories result');
      }
      expect(similarResult.reason).toContain('embedding_failed');
      expect(similarResult.reason).toContain('400');
      expect(JSON.stringify(similarResult)).not.toContain(canaryKey);

      expect(capturedRequests).toHaveLength(2);
      for (const req of capturedRequests) {
        const parsed = new URL(req.url, `http://127.0.0.1:${stub.port}`);
        expect(parsed.pathname).toBe('/v1beta/models/text-embedding-004:batchEmbedContents');
        expect(parsed.searchParams.has('key')).toBe(false);
        expect(req.headers['x-goog-api-key']).toBe(canaryKey);
      }

      expect(loggerWarnMock).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(loggerWarnMock.mock.calls)).not.toContain(canaryKey);
    } finally {
      await new Promise<void>((resolve) => stub.server.close(() => resolve()));
    }
  });

  it('redacts custom base_url query params and echoed upstream secrets in embedding errors', async () => {
    const proxySecret = 'test-proxy-secret-12345';
    const bearerSecret = 'test-bearer-secret-67890';
    const upstreamSecret = 'test-upstream-secret-54321';

    const stub = await listenStub((_req, res) => {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: `Rejected Bearer ${bearerSecret} for https://upstream.example/embed?key=${upstreamSecret}`,
        }),
      );
    });

    try {
      configureDb({
        embeddingConfig: {
          api_type: 'openai-compatible',
          model: 'text-embedding-3-small',
          api_key_encrypted: bearerSecret,
          base_url: `http://127.0.0.1:${stub.port}/v1/embeddings?api_key=${proxySecret}`,
        },
      });

      const result = await provider.vectorSearch('test query');
      expect(result.available).toBe(false);
      if (result.available) throw new Error('Expected unavailable vector search result');
      expect(result.reason).toContain('embedding_failed');
      expect(result.reason).toContain('400');

      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain(proxySecret);
      expect(serialized).not.toContain(bearerSecret);
      expect(serialized).not.toContain(upstreamSecret);

      const serializedLogs = JSON.stringify(loggerWarnMock.mock.calls);
      expect(serializedLogs).not.toContain(proxySecret);
      expect(serializedLogs).not.toContain(bearerSecret);
      expect(serializedLogs).not.toContain(upstreamSecret);
    } finally {
      await new Promise<void>((resolve) => stub.server.close(() => resolve()));
    }
  });
});

describe('MCP provider snippet content bounds', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('caps snippet content returned by getSnippet after a save roundtrip', () => {
    const { db, trackedDb } = createTrackedSqliteDb();
    try {
      getDbMock.mockReturnValue(trackedDb);
      const row = provider.saveLocalSnippet({
        filename: 'huge.ts',
        content: 'x'.repeat(20_000),
        language: 'typescript',
      });
      if (!row.ok || !row.snippet) throw new Error('Expected local snippet save to succeed');

      const fetched = provider.getSnippet(row.snippet.id);
      if ('error' in fetched) throw new Error('Expected saved snippet to be readable');
      expect(fetched.files).toHaveLength(1);
      expect(fetched.files[0].content?.length).toBeLessThanOrEqual(16_001);
      expect(fetched.files[0].content?.startsWith('x')).toBe(true);
    } finally {
      db.close();
    }
  });
});
