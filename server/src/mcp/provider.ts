import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import { getDb } from '../db/connection.js';
import { parseJsonColumn } from '../db/jsonColumn.js';
import { decrypt } from '../services/crypto.js';
import { config } from '../config.js';
import { logger } from '../services/logger.js';
import { redactUrl, sanitizeError } from '../services/logSanitizer.js';
import {
  bumpSyncRevisions,
  getSliceRevision,
  runInTransaction,
} from '../services/syncRevisions.js';
import {
  type McpRepository,
  type McpSearchFilters,
  NO_LICENSE_SENTINEL,
  normalizeLicense,
  projectRepoForAgent,
  searchRepositories,
} from './repoSearch.js';
import {
  buildBatchLookupResult,
  buildRepositoryEmbeddingText,
  filterVectorCandidates,
  hasActiveVectorFilters,
  MCP_BATCH_LIMIT,
  VECTOR_CANDIDATE_LIMIT,
} from './discovery.js';
import { buildRepoEvidence, type McpReleaseEvidence } from './evidence.js';
import { NO_RECENT_ACTIVITY_DAYS, type HealthReleaseInput } from './repoHealth.js';

export function transformRepoRow(row: Record<string, unknown>): McpRepository {
  return {
    id: row.id as number,
    name: row.name as string,
    full_name: row.full_name as string,
    description: (row.description as string | null) ?? null,
    html_url: row.html_url as string,
    stargazers_count: (row.stargazers_count as number) ?? 0,
    language: (row.language as string | null) ?? null,
    created_at: (row.created_at as string | null) ?? null,
    updated_at: (row.updated_at as string | null) ?? null,
    pushed_at: (row.pushed_at as string | null) ?? null,
    starred_at: (row.starred_at as string | null) ?? null,
    owner: {
      login: (row.owner_login as string) ?? '',
      avatar_url: (row.owner_avatar_url as string) ?? '',
    },
    topics: parseJsonColumn(row.topics) as string[],
    ai_summary: (row.ai_summary as string | null) ?? null,
    ai_tags: parseJsonColumn(row.ai_tags) as string[],
    ai_platforms: parseJsonColumn(row.ai_platforms) as string[],
    analyzed_at: (row.analyzed_at as string | null) ?? null,
    analysis_failed: !!row.analysis_failed,
    custom_description: (row.custom_description as string | null) ?? null,
    custom_alias: (row.custom_alias as string | null) ?? null,
    custom_notes: (row.custom_notes as string | null) ?? null,
    custom_tags: parseJsonColumn(row.custom_tags) as string[],
    custom_category: (row.custom_category as string | null) ?? null,
    category_locked: !!row.category_locked,
    adoption_status: (row.adoption_status as string | null) ?? null,
    last_edited: (row.last_edited as string | null) ?? null,
    subscribed_to_releases: !!row.subscribed_to_releases,
    license: (row.license as string | null) ?? null,
  };
}

/** Soft cap to avoid unbounded memory if a DB ever holds extreme row counts. */
const MAX_REPOS_IN_MEMORY = 50_000;
/** Safe chunk size for SQLite IN (...) parameter lists. */
const SQLITE_IN_CHUNK_SIZE = 500;

export function loadAllRepositories(): McpRepository[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM repositories ORDER BY stargazers_count DESC LIMIT ?')
    .all(MAX_REPOS_IN_MEMORY) as Record<string, unknown>[];
  return rows.map(transformRepoRow);
}

export function getRepositoryCount(): number {
  const db = getDb();
  const row = db.prepare('SELECT COUNT(*) AS count FROM repositories').get() as
    { count?: unknown } | undefined;
  return Number(row?.count ?? 0);
}

export function getRepositoriesByIds(ids: ReadonlyArray<string | number>): McpRepository[] {
  const numericIds: number[] = [];
  const seen = new Set<number>();
  for (const raw of ids) {
    const str = String(raw).trim();
    if (!/^\d+$/.test(str)) continue;
    const num = Number(str);
    if (!Number.isSafeInteger(num) || seen.has(num)) continue;
    seen.add(num);
    numericIds.push(num);
  }
  if (numericIds.length === 0) return [];

  const db = getDb();
  const results: McpRepository[] = [];
  for (let offset = 0; offset < numericIds.length; offset += SQLITE_IN_CHUNK_SIZE) {
    const chunk = numericIds.slice(offset, offset + SQLITE_IN_CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(', ');
    const rows = db
      .prepare(`SELECT * FROM repositories WHERE id IN (${placeholders})`)
      .all(...chunk) as Record<string, unknown>[];
    for (const row of rows) {
      results.push(transformRepoRow(row));
    }
  }
  return results;
}

export function getRepository(idOrFullName: string | number): McpRepository | null {
  const db = getDb();
  let row: Record<string, unknown> | undefined;
  if (typeof idOrFullName === 'number' || /^\d+$/.test(String(idOrFullName))) {
    row = db.prepare('SELECT * FROM repositories WHERE id = ?').get(Number(idOrFullName)) as
      Record<string, unknown> | undefined;
  } else {
    row = db
      .prepare('SELECT * FROM repositories WHERE full_name = ? COLLATE NOCASE')
      .get(String(idOrFullName)) as Record<string, unknown> | undefined;
  }
  return row ? transformRepoRow(row) : null;
}

export function getRepositories(inputs: string[]) {
  if (inputs.length > MCP_BATCH_LIMIT) {
    throw new Error(`A maximum of ${MCP_BATCH_LIMIT} repositories may be requested`);
  }
  if (inputs.length === 0) {
    return buildBatchLookupResult([], () => null);
  }

  const numericIds: number[] = [];
  const seenIds = new Set<number>();
  const fullNames: string[] = [];
  const seenFullNames = new Set<string>();

  for (const input of inputs) {
    if (/^\d+$/.test(input)) {
      const id = Number(input);
      if (Number.isSafeInteger(id) && !seenIds.has(id)) {
        seenIds.add(id);
        numericIds.push(id);
      }
    } else {
      const lower = input.toLowerCase();
      if (!seenFullNames.has(lower)) {
        seenFullNames.add(lower);
        fullNames.push(input);
      }
    }
  }

  const byId = new Map<number, McpRepository>();
  if (numericIds.length > 0) {
    for (const repo of getRepositoriesByIds(numericIds)) {
      byId.set(repo.id, repo);
    }
  }

  const byFullName = new Map<string, McpRepository>();
  if (fullNames.length > 0) {
    const db = getDb();
    const placeholders = fullNames.map(() => '?').join(', ');
    const rows = db
      .prepare(`SELECT * FROM repositories WHERE full_name COLLATE NOCASE IN (${placeholders})`)
      .all(...fullNames) as Record<string, unknown>[];
    for (const row of rows) {
      const repo = transformRepoRow(row);
      byFullName.set(repo.full_name.toLowerCase(), repo);
    }
  }

  return buildBatchLookupResult(inputs, (input) => {
    if (/^\d+$/.test(input)) {
      return byId.get(Number(input)) ?? null;
    }
    return byFullName.get(input.toLowerCase()) ?? null;
  });
}

function mapReleaseEvidenceRow(row: Record<string, unknown>): McpReleaseEvidence {
  return {
    id: row.id as number,
    tag_name: (row.tag_name as string | null) ?? null,
    name: (row.name as string | null) ?? null,
    html_url: (row.html_url as string | null) ?? null,
    published_at: (row.published_at as string | null) ?? null,
    prerelease: !!row.prerelease,
    draft: !!row.draft,
  };
}

function mapHealthReleaseRow(row: Record<string, unknown>): HealthReleaseInput {
  return {
    repo_id: typeof row.repo_id === 'number' ? row.repo_id : Number(row.repo_id),
    tag_name: typeof row.tag_name === 'string' ? row.tag_name : null,
    published_at: typeof row.published_at === 'string' ? row.published_at : null,
    prerelease: row.prerelease === 1 || row.prerelease === true,
  };
}

export function getLatestRelease(repoId: number): McpReleaseEvidence | null {
  const db = getDb();
  const row = db
    .prepare(
      // SQLite orders NULLs last under DESC, so this matches
      // idx_releases_repo_id_published_at(repo_id, published_at DESC, id DESC)
      // and needs no temp B-tree sort.
      `SELECT id, tag_name, name, html_url, published_at, prerelease, draft
       FROM releases
       WHERE repo_id = ?
       ORDER BY published_at DESC, id DESC
       LIMIT 1`,
    )
    .get(repoId) as Record<string, unknown> | undefined;
  return row ? mapReleaseEvidenceRow(row) : null;
}

/** Soft cap on how many cached releases feed the health facts of a single repository. */
const MAX_RELEASES_PER_REPO_EVIDENCE = 500;

export function getRepoEvidence(idOrFullName: string | number) {
  const repo = getRepository(idOrFullName);
  if (!repo) return { error: 'not_found' as const, idOrFullName: String(idOrFullName) };

  const db = getDb();
  const rows = db
    .prepare(
      `SELECT id, repo_id, tag_name, name, html_url, published_at, prerelease, draft
       FROM releases
       WHERE repo_id = ?
       ORDER BY published_at DESC, id DESC
       LIMIT ?`,
    )
    .all(repo.id, MAX_RELEASES_PER_REPO_EVIDENCE) as Array<Record<string, unknown>>;

  const latestRelease = rows.length > 0 ? mapReleaseEvidenceRow(rows[0]) : null;
  const releases = rows.map(mapHealthReleaseRow);
  return buildRepoEvidence(repo, latestRelease, releases);
}

/**
 * 单个仓库的轻量 Release 行（已按发布时间降序）。
 * Repository Health 需要 Release 数量、最新稳定版本与发布频率，这些都要看完整列表
 * 而不只是最新一条；因此这里单独取一份最小列集合并限制上限。
 *
 * 注意 SQLite 把布尔存成 0/1，这里显式归一化为 boolean，否则 `prerelease === true`
 * 永远为假，预发布会被误当成稳定版（与 getLatestRelease 的 `!!row.prerelease` 一致）。
 */
export function getRepositoryReleases(repoId: number): HealthReleaseInput[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT repo_id, tag_name, published_at, prerelease
       FROM releases
       WHERE repo_id = ?
       ORDER BY published_at DESC, id DESC
       LIMIT ?`,
    )
    .all(repoId, MAX_RELEASES_PER_REPO_EVIDENCE) as Array<Record<string, unknown>>;

  return rows.map(mapHealthReleaseRow);
}

export function listCategories(): Array<Record<string, unknown>> {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM categories ORDER BY sort_order ASC, name ASC')
    .all() as Record<string, unknown>[];
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    icon: row.icon,
    keywords: parseJsonColumn(row.keywords),
    color: row.color,
    sort_order: row.sort_order,
  }));
}

const MS_PER_DAY = 86_400_000;

/**
 * Mirrors normalizeLicense() in repoSearch.ts for SQLite TEXT columns:
 * trims ECMAScript WhiteSpace + LineTerminator characters (matching JS String.prototype.trim())
 * and maps NULL / empty / sentinel variants to NO_LICENSE_SENTINEL.
 */
const TRIMMED_LICENSE_SQL =
  "TRIM(COALESCE(license, ''), CHAR(9, 10, 11, 12, 13, 32, 160, 5760, 8192, 8193, 8194, 8195, 8196, 8197, 8198, 8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287, 12288, 65279))";
const NORMALIZED_LICENSE_SQL = `CASE WHEN LOWER(${TRIMMED_LICENSE_SQL}) IN ('', 'noassertion', 'other', 'none', 'no-license') THEN '${NO_LICENSE_SENTINEL}' ELSE ${TRIMMED_LICENSE_SQL} END`;

const RECENT_ACTIVITY_EPOCH_SQL =
  "COALESCE(unixepoch(pushed_at, 'subsec'), unixepoch(updated_at, 'subsec'))";

const SEARCHABLE_TEXT_COLUMNS = [
  'name',
  'full_name',
  'description',
  'custom_description',
  'language',
  'ai_summary',
  'custom_category',
] as const;

const SEARCHABLE_JSON_ARRAY_COLUMNS = ['topics', 'ai_tags', 'ai_platforms', 'custom_tags'] as const;
const TAG_JSON_ARRAY_COLUMNS = ['ai_tags', 'topics', 'custom_tags'] as const;

function dedupeStrings(values?: string[]): string[] {
  if (!values?.length) return [];
  return Array.from(new Set(values));
}

/**
 * Builds a case-sensitive exact string membership predicate for a JSON array
 * TEXT column, matching JS `Array.prototype.includes()` semantics:
 * - Pre-filters with `INSTR` (including `\` for JSON escape safety) so SQLite
 *   skips `json_each` on the vast majority of non-matching rows.
 * - Guards with `json_valid` + `json_type = 'array'` + `type = 'text'` so
 *   malformed JSON, non-arrays, and non-string elements safely return false.
 */
function buildJsonArrayExactMatchSql(col: string, values: string[], params: unknown[]): string {
  const prefilterClauses = values.map(() => `INSTR(COALESCE(${col}, ''), ?) > 0`);
  prefilterClauses.push(`INSTR(COALESCE(${col}, ''), '\\') > 0`);
  params.push(...values);

  const placeholders = values.map(() => '?').join(', ');
  params.push(...values);

  return `((${prefilterClauses.join(' OR ')}) AND CASE WHEN json_valid(${col}) THEN (json_type(${col}) = 'array' AND EXISTS (SELECT 1 FROM json_each(${col}) WHERE type = 'text' AND value IN (${placeholders}))) ELSE 0 END)`;
}

/**
 * SQLite's LOWER() only folds ASCII letters (A-Z). A token is SQL-safe iff it
 * contains no non-ASCII character whose lowercase differs from its uppercase
 * (ASCII and uncased scripts like CJK are safe; accented Latin / Cyrillic /
 * Greek / etc. fall back to in-memory performBasicTextSearch).
 */
function isSqlSafeQueryToken(token: string): boolean {
  for (const ch of token) {
    const codePoint = ch.codePointAt(0);
    if (codePoint !== undefined && codePoint > 0x7f && ch.toLowerCase() !== ch.toUpperCase()) {
      return false;
    }
  }
  return true;
}

function parseQueryTokens(query?: string): {
  rawTokens: string[];
  lowerTokens: string[];
  allSqlSafe: boolean;
} {
  const trimmed = query?.trim() ?? '';
  if (!trimmed) {
    return { rawTokens: [], lowerTokens: [], allSqlSafe: true };
  }
  const rawTokens = trimmed.split(/\s+/).filter(Boolean);
  const lowerTokens = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
  const allSqlSafe = rawTokens.every(isSqlSafeQueryToken) && lowerTokens.every(isSqlSafeQueryToken);
  return { rawTokens, lowerTokens, allSqlSafe };
}

/**
 * SQLite's LOWER() only folds ASCII letters (A-Z). Across all of Unicode above
 * U+007F, exactly two code points lowercase to contain ASCII letters:
 *   - U+0130 ('İ', CHAR(304)) -> 'i\u0307' ('i' || CHAR(775))
 *   - U+212A ('K', CHAR(8490)) -> 'k'
 * Fold those on demand when a query token can match their lowercase form.
 */
function sqlLowerForToken(expr: string, token: string): string {
  let result = `LOWER(${expr})`;
  if (token.includes('i') || token.includes('\u0307')) {
    result = `REPLACE(${result}, CHAR(304), 'i' || CHAR(775))`;
  }
  if (token.includes('k')) {
    result = `REPLACE(${result}, CHAR(8490), 'k')`;
  }
  return result;
}

function buildSearchReposWhereClause(filters: McpSearchFilters): {
  whereSql: string;
  params: unknown[];
  allFiltersPushed: boolean;
} {
  const clauses: string[] = [];
  const params: unknown[] = [];
  let allFiltersPushed = true;

  if (filters.category && filters.category !== 'all') {
    clauses.push('custom_category = ?');
    params.push(filters.category);
  }
  if (filters.languages?.length) {
    const nonEmpty = filters.languages.filter((lang) => lang.length > 0);
    if (nonEmpty.length === 0) {
      clauses.push('1 = 0');
    } else {
      const placeholders = nonEmpty.map(() => '?').join(', ');
      clauses.push(`language IN (${placeholders})`);
      params.push(...nonEmpty);
    }
  }
  if (filters.licenses?.length) {
    const placeholders = filters.licenses.map(() => '?').join(', ');
    clauses.push(`(${NORMALIZED_LICENSE_SQL}) IN (${placeholders})`);
    params.push(...filters.licenses);
  }
  if (typeof filters.minStars === 'number' && !Number.isNaN(filters.minStars)) {
    clauses.push('COALESCE(stargazers_count, 0) >= ?');
    params.push(filters.minStars);
  }
  if (typeof filters.maxStars === 'number' && !Number.isNaN(filters.maxStars)) {
    clauses.push('COALESCE(stargazers_count, 0) <= ?');
    params.push(filters.maxStars);
  }
  // Keep exact mutual-exclusion semantics with matchesRepoFilters() in repoSearch.ts.
  if (filters.isAnalyzed !== undefined && filters.analysisFailed === undefined) {
    if (filters.isAnalyzed) {
      clauses.push(
        "(analyzed_at IS NOT NULL AND analyzed_at != '' AND COALESCE(analysis_failed, 0) = 0)",
      );
    } else {
      clauses.push("(analyzed_at IS NULL OR analyzed_at = '')");
    }
  }
  if (filters.analysisFailed !== undefined && filters.isAnalyzed === undefined) {
    if (filters.analysisFailed) {
      clauses.push(
        "(analyzed_at IS NOT NULL AND analyzed_at != '' AND COALESCE(analysis_failed, 0) != 0)",
      );
    } else {
      clauses.push("(analyzed_at IS NULL OR analyzed_at = '' OR COALESCE(analysis_failed, 0) = 0)");
    }
  }
  if (filters.isSubscribed !== undefined) {
    clauses.push(
      filters.isSubscribed
        ? 'COALESCE(subscribed_to_releases, 0) != 0'
        : 'COALESCE(subscribed_to_releases, 0) = 0',
    );
  }
  if (filters.isCategoryLocked !== undefined) {
    clauses.push(
      filters.isCategoryLocked
        ? 'COALESCE(category_locked, 0) != 0'
        : 'COALESCE(category_locked, 0) = 0',
    );
  }
  // Repository Health predicates (mirroring matchesRepoFilters & repoHealth.ts).
  if (filters.healthArchived !== undefined) {
    // The repositories table has no `archived` column, so isArchivedRepository()
    // always returns undefined and strict equality against a boolean is always false.
    clauses.push('1 = 0');
  }
  if (filters.healthRecentActivity !== undefined) {
    const cutoffSeconds = (Date.now() - NO_RECENT_ACTIVITY_DAYS * MS_PER_DAY) / 1000;
    if (filters.healthRecentActivity) {
      clauses.push(`(${RECENT_ACTIVITY_EPOCH_SQL}) > ?`);
      params.push(cutoffSeconds);
    } else {
      clauses.push(`(${RECENT_ACTIVITY_EPOCH_SQL} IS NULL OR (${RECENT_ACTIVITY_EPOCH_SQL}) <= ?)`);
      params.push(cutoffSeconds);
    }
  }
  if (filters.healthHasLicense !== undefined) {
    clauses.push(
      filters.healthHasLicense
        ? `(${NORMALIZED_LICENSE_SQL}) != ?`
        : `(${NORMALIZED_LICENSE_SQL}) = ?`,
    );
    params.push(NO_LICENSE_SENTINEL);
  }
  const uniqueTags = dedupeStrings(filters.tags);
  if (uniqueTags.length > 0) {
    const neededParams = uniqueTags.length * TAG_JSON_ARRAY_COLUMNS.length * 2;
    if (params.length + neededParams <= SQLITE_IN_CHUNK_SIZE) {
      const tagColClauses = TAG_JSON_ARRAY_COLUMNS.map((col) =>
        buildJsonArrayExactMatchSql(col, uniqueTags, params),
      );
      clauses.push(`(${tagColClauses.join(' OR ')})`);
    } else {
      allFiltersPushed = false;
    }
  }
  const uniquePlatforms = dedupeStrings(filters.platforms);
  if (uniquePlatforms.length > 0) {
    const neededParams = uniquePlatforms.length * 2;
    if (params.length + neededParams <= SQLITE_IN_CHUNK_SIZE) {
      clauses.push(buildJsonArrayExactMatchSql('ai_platforms', uniquePlatforms, params));
    } else {
      allFiltersPushed = false;
    }
  }
  const { rawTokens, lowerTokens } = parseQueryTokens(filters.query);
  for (let i = 0; i < lowerTokens.length; i += 1) {
    const token = lowerTokens[i];
    const rawToken = rawTokens[i] ?? token;
    if (!isSqlSafeQueryToken(rawToken) || !isSqlSafeQueryToken(token)) {
      continue;
    }
    const needsDotAboveFold = token.includes('i') || token.includes('\u0307');
    const needsKelvinFold = token.includes('k');
    const tokenClauses: string[] = [];
    for (const col of SEARCHABLE_TEXT_COLUMNS) {
      tokenClauses.push(`INSTR(${sqlLowerForToken(`COALESCE(${col}, '')`, token)}, ?) > 0`);
      params.push(token);
    }
    tokenClauses.push(`INSTR(${sqlLowerForToken(NORMALIZED_LICENSE_SQL, token)}, ?) > 0`);
    params.push(token);
    for (const col of SEARCHABLE_JSON_ARRAY_COLUMNS) {
      const prefilterClauses = [
        `INSTR(LOWER(COALESCE(${col}, '')), ?) > 0`,
        `INSTR(COALESCE(${col}, ''), '\\') > 0`,
      ];
      if (needsDotAboveFold) {
        prefilterClauses.push(`INSTR(COALESCE(${col}, ''), CHAR(304)) > 0`);
      }
      if (needsKelvinFold) {
        prefilterClauses.push(`INSTR(COALESCE(${col}, ''), CHAR(8490)) > 0`);
      }
      const lowerValueExpr = sqlLowerForToken('CAST(value AS TEXT)', token);
      tokenClauses.push(
        `((${prefilterClauses.join(' OR ')}) AND CASE WHEN json_valid(${col}) THEN (json_type(${col}) = 'array' AND EXISTS (SELECT 1 FROM json_each(${col}) WHERE INSTR(${lowerValueExpr}, ?) > 0)) ELSE 0 END)`,
      );
      params.push(token, token);
    }
    clauses.push(`(${tokenClauses.join(' OR ')})`);
  }

  return {
    whereSql: clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : '',
    params,
    allFiltersPushed,
  };
}

function canUseSqlPaginationFastPath(
  filters: McpSearchFilters,
  allFiltersPushed: boolean,
  paramCount: number,
): boolean {
  if (!allFiltersPushed) return false;
  if (paramCount > SQLITE_IN_CHUNK_SIZE) return false;
  if (!parseQueryTokens(filters.query).allSqlSafe) return false;
  return true;
}

function isSimpleIndexedSearch(filters: McpSearchFilters): boolean {
  const sortBy = filters.sortBy ?? 'stars';
  if (sortBy !== 'stars' || filters.sortOrder === 'asc') return false;
  if (filters.query?.trim()) return false;
  if (filters.licenses?.length) return false;
  if (typeof filters.minStars === 'number' && !Number.isNaN(filters.minStars)) return false;
  if (typeof filters.maxStars === 'number' && !Number.isNaN(filters.maxStars)) return false;
  if (filters.isAnalyzed !== undefined || filters.analysisFailed !== undefined) return false;
  if (filters.isSubscribed !== undefined || filters.isCategoryLocked !== undefined) return false;
  if (
    filters.healthArchived !== undefined ||
    filters.healthRecentActivity !== undefined ||
    filters.healthHasLicense !== undefined
  ) {
    return false;
  }
  if (filters.tags?.length || filters.platforms?.length) return false;

  const hasCategory = Boolean(filters.category && filters.category !== 'all');
  const hasLanguageFilter = Boolean(filters.languages?.length);
  if (hasCategory && hasLanguageFilter) return false;
  if (hasLanguageFilter) {
    const nonEmptyLanguages = filters.languages!.filter((lang) => lang.length > 0);
    if (nonEmptyLanguages.length !== 1) return false;
  }
  return true;
}

function buildSearchReposOrderByClause(filters: McpSearchFilters): string {
  const sortBy = filters.sortBy ?? 'stars';
  const direction = filters.sortOrder === 'asc' ? 'ASC' : 'DESC';

  let primaryExpr: string;
  switch (sortBy) {
    case 'stars':
      // Uses stargazers_count directly so SQLite can leverage composite indexes on
      // (stargazers_count DESC, full_name COLLATE NOCASE ASC).
      primaryExpr = 'stargazers_count';
      break;
    case 'updated':
      primaryExpr =
        "COALESCE(NULLIF(pushed_at, ''), NULLIF(updated_at, ''), '1970-01-01T00:00:00.000Z')";
      break;
    case 'name':
      primaryExpr = "LOWER(COALESCE(name, ''))";
      break;
    case 'starred':
      primaryExpr = "COALESCE(NULLIF(starred_at, ''), '1970-01-01T00:00:00.000Z')";
      break;
    case 'created':
      primaryExpr = "COALESCE(NULLIF(created_at, ''), '1970-01-01T00:00:00.000Z')";
      break;
    default:
      primaryExpr =
        "COALESCE(NULLIF(pushed_at, ''), NULLIF(updated_at, ''), '1970-01-01T00:00:00.000Z')";
      break;
  }

  return `${primaryExpr} ${direction}, full_name COLLATE NOCASE ASC`;
}

export function searchRepos(filters: McpSearchFilters) {
  const db = getDb();
  const { whereSql, params, allFiltersPushed } = buildSearchReposWhereClause(filters);
  const rawLimit = filters.limit ?? 20;
  const rawOffset = filters.offset ?? 0;
  // SQLite rejects non-integer LIMIT/OFFSET bindings; truncate once so the SQL
  // fast path and in-memory fallback paginate identically.
  const limit = Math.min(100, Math.max(1, Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 20));
  const offset = Math.max(0, Number.isFinite(rawOffset) ? Math.trunc(rawOffset) : 0);
  const pagedFilters = { ...filters, limit, offset };

  if (canUseSqlPaginationFastPath(filters, allFiltersPushed, params.length)) {
    const orderBySql = buildSearchReposOrderByClause(filters);
    let rows: Record<string, unknown>[];
    let total: number;

    if (isSimpleIndexedSearch(filters)) {
      // Composite index covers both WHERE and ORDER BY; avoid COUNT(*) OVER() so
      // SQLite can stop after LIMIT+OFFSET rows, and short-circuit total on short first pages.
      rows = db
        .prepare(`SELECT * FROM repositories${whereSql} ORDER BY ${orderBySql} LIMIT ? OFFSET ?`)
        .all(...params, limit, offset) as Record<string, unknown>[];
      if (offset === 0 && rows.length < limit) {
        total = rows.length;
      } else {
        const countRow = db
          .prepare(`SELECT COUNT(*) AS total FROM repositories${whereSql}`)
          .get(...params) as { total?: unknown } | undefined;
        total = Number(countRow?.total ?? 0);
      }
    } else {
      // Single-scan window query evaluates expensive WHERE predicates only once.
      rows = db
        .prepare(
          `SELECT *, COUNT(*) OVER() AS __total_count FROM repositories${whereSql} ORDER BY ${orderBySql} LIMIT ? OFFSET ?`,
        )
        .all(...params, limit, offset) as Record<string, unknown>[];
      if (rows.length > 0) {
        total = Number(rows[0].__total_count ?? 0);
      } else if (offset > 0) {
        // Out-of-bounds offset returns 0 rows even when total > 0; run a fallback count.
        const countRow = db
          .prepare(`SELECT COUNT(*) AS total FROM repositories${whereSql}`)
          .get(...params) as { total?: unknown } | undefined;
        total = Number(countRow?.total ?? 0);
      } else {
        total = 0;
      }
    }

    const items = rows.map((row) => projectRepoForAgent(transformRepoRow(row)));
    return {
      total,
      count: items.length,
      offset,
      limit,
      items,
    };
  }

  const rows = db
    .prepare(`SELECT * FROM repositories${whereSql} ORDER BY stargazers_count DESC LIMIT ?`)
    .all(...params, MAX_REPOS_IN_MEMORY) as Record<string, unknown>[];
  const filtered = rows.map(transformRepoRow);
  const { items, total } = searchRepositories(filtered, pagedFilters);
  return {
    total,
    count: items.length,
    offset,
    limit,
    items: items.map((r) => projectRepoForAgent(r)),
  };
}

export interface McpStatsResult {
  totalRepositories: number;
  analyzed: number;
  analysisFailed: number;
  unanalyzed: number;
  subscribedToReleases: number;
  byLanguage: Record<string, number>;
  byLicense: Record<string, number>;
  topTags: Array<{ tag: string; count: number }>;
}

interface CachedStatsEntry {
  revision: number;
  stats: McpStatsResult;
}

const statsCache = new WeakMap<Database.Database, CachedStatsEntry>();

function cloneStatsResult(stats: McpStatsResult): McpStatsResult {
  return {
    totalRepositories: stats.totalRepositories,
    analyzed: stats.analyzed,
    analysisFailed: stats.analysisFailed,
    unanalyzed: stats.unanalyzed,
    subscribedToReleases: stats.subscribedToReleases,
    byLanguage: { ...stats.byLanguage },
    byLicense: { ...stats.byLicense },
    topTags: stats.topTags.map((entry) => ({ tag: entry.tag, count: entry.count })),
  };
}

export function getStats(): McpStatsResult {
  const db = getDb();
  const revision = getSliceRevision(db, 'repos');
  if (revision !== null) {
    const cached = statsCache.get(db);
    if (cached && cached.revision === revision) {
      return cloneStatsResult(cached.stats);
    }
  }

  const rows = db
    .prepare(
      `SELECT language, license, analyzed_at, analysis_failed, subscribed_to_releases, ai_tags, custom_tags
       FROM repositories`,
    )
    .all() as Record<string, unknown>[];
  const byLanguage: Record<string, number> = {};
  const byLicense: Record<string, number> = {};
  const tagCounts: Record<string, number> = {};
  let analyzed = 0;
  let subscribed = 0;
  let failed = 0;

  for (const row of rows) {
    const lang = (row.language as string | null) || 'Unknown';
    byLanguage[lang] = (byLanguage[lang] || 0) + 1;
    const lic = normalizeLicense((row.license as string | null) ?? null);
    byLicense[lic] = (byLicense[lic] || 0) + 1;
    const analyzedAt = (row.analyzed_at as string | null) ?? null;
    const analysisFailed = !!row.analysis_failed;
    if (analyzedAt && !analysisFailed) analyzed += 1;
    if (analyzedAt && analysisFailed) failed += 1;
    if (row.subscribed_to_releases) subscribed += 1;
    for (const tag of parseJsonColumn(row.ai_tags) as string[]) {
      tagCounts[tag] = (tagCounts[tag] || 0) + 1;
    }
    for (const tag of parseJsonColumn(row.custom_tags) as string[]) {
      tagCounts[tag] = (tagCounts[tag] || 0) + 1;
    }
  }

  const topTags = Object.entries(tagCounts)
    // 同数标签按名称稳定排序，与 Electron mcpDiscovery.buildStats 保持一致
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 20)
    .map(([tag, count]) => ({ tag, count }));

  const stats: McpStatsResult = {
    totalRepositories: rows.length,
    analyzed,
    analysisFailed: failed,
    unanalyzed: rows.length - analyzed - failed,
    subscribedToReleases: subscribed,
    byLanguage,
    byLicense,
    topTags,
  };

  if (revision !== null) {
    statsCache.set(db, { revision, stats });
  }
  return cloneStatsResult(stats);
}

export interface VectorAvailability {
  available: boolean;
  reason?: string;
  workerUrl?: string;
  embeddingModel?: string;
}

export function getVectorAvailability(): VectorAvailability {
  const db = getDb();
  const row = db.prepare('SELECT * FROM vector_search_configs WHERE id = ?').get('default') as
    Record<string, unknown> | undefined;

  if (!row || !row.enabled) {
    return { available: false, reason: 'vector_search_disabled' };
  }
  const workerUrl = String(row.worker_url || '').trim();
  if (!workerUrl) {
    return { available: false, reason: 'worker_url_missing' };
  }
  const embeddingId = String(row.embedding_config_id || '').trim();
  if (!embeddingId) {
    return { available: false, reason: 'embedding_config_missing' };
  }
  const emb = db.prepare('SELECT * FROM embedding_configs WHERE id = ?').get(embeddingId) as
    Record<string, unknown> | undefined;
  if (!emb) {
    return { available: false, reason: 'embedding_config_not_found' };
  }
  const hasKey = !!emb.api_key_encrypted || emb.api_type === 'ollama';
  if (!hasKey && emb.api_type !== 'ollama') {
    return { available: false, reason: 'embedding_api_key_missing' };
  }
  return {
    available: true,
    workerUrl,
    embeddingModel: String(emb.model || ''),
  };
}

const FETCH_TIMEOUT_MS = 15_000;

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = FETCH_TIMEOUT_MS,
): Promise<Response> {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = init.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;
  return await fetch(url, { ...init, signal });
}

function redactSecretSnippet(text: string, secret: string, maxLength: number): string {
  if (!text) return '';
  let cleaned = text.slice(0, Math.max(maxLength * 4, 1024));
  if (secret && secret.length >= 4) {
    cleaned = cleaned.split(secret).join('***');
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) {
      cleaned = cleaned.split(encoded).join('***');
    }
  }
  return cleaned.slice(0, maxLength);
}

/**
 * Match app EmbeddingClient URL rules in vectorSearchService.ts:
 * - openai / siliconflow: `${baseUrl}/v1/embeddings` (baseUrl usually host without /v1)
 * - openai-compatible: baseUrl is the full embeddings endpoint
 * - ollama: `${baseUrl}/api/embed` with { model, input }
 */
async function embedQuery(texts: string[], emb: Record<string, unknown>): Promise<number[]> {
  const apiType = String(emb.api_type || 'openai');
  const model = String(emb.model || '');
  let apiKey = '';
  if (emb.api_key_encrypted) {
    try {
      apiKey = decrypt(String(emb.api_key_encrypted), config.encryptionKey);
    } catch {
      throw new Error('Failed to decrypt embedding API key');
    }
  }

  const baseUrl = String(emb.base_url || '').replace(/\/+$/, '');
  let url: string;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  let body: Record<string, unknown>;

  if (apiType === 'ollama') {
    url = `${baseUrl || 'http://127.0.0.1:11434'}/api/embed`;
    body = { model, input: texts };
  } else if (apiType === 'gemini') {
    const root = baseUrl || 'https://generativelanguage.googleapis.com';
    url = `${root}/v1beta/models/${model}:batchEmbedContents`;
    if (apiKey) headers['x-goog-api-key'] = apiKey;
    body = {
      requests: texts.map((t) => ({
        model: `models/${model}`,
        content: { parts: [{ text: t }] },
        taskType: 'RETRIEVAL_QUERY',
      })),
    };
  } else if (apiType === 'cohere') {
    url = `${baseUrl || 'https://api.cohere.com'}/v1/embed`;
    headers.Authorization = `Bearer ${apiKey}`;
    body = { model, texts, input_type: 'search_query' };
  } else if (apiType === 'openai-compatible') {
    if (!baseUrl) {
      throw new Error('openai-compatible base_url is required (full embeddings endpoint)');
    }
    url = baseUrl;
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    body = { model, input: texts };
  } else {
    // openai / siliconflow
    const root =
      baseUrl ||
      (apiType === 'siliconflow' ? 'https://api.siliconflow.cn' : 'https://api.openai.com');
    url = /\/v1$/i.test(root) ? `${root}/embeddings` : `${root}/v1/embeddings`;
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    body = { model, input: texts };
  }

  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const snippet = redactSecretSnippet(text, apiKey, 200);
    throw new Error(`Embedding API error ${res.status} (${apiType} ${redactUrl(url)}): ${snippet}`);
  }
  const data = (await res.json()) as Record<string, unknown>;

  if (apiType === 'ollama') {
    const embeddings = data.embeddings as number[][] | undefined;
    if (embeddings?.[0]) return embeddings[0];
    const embVec = data.embedding as number[] | undefined;
    if (embVec) return embVec;
    throw new Error('Ollama embedding missing');
  }
  if (apiType === 'gemini') {
    const batch = data.embeddings as Array<{ values?: number[] }> | undefined;
    if (batch?.[0]?.values) return batch[0].values;
    const embObj = data.embedding as { values?: number[] } | undefined;
    if (embObj?.values) return embObj.values;
    throw new Error('Gemini embedding missing');
  }
  if (apiType === 'cohere') {
    const embeddings = data.embeddings as number[][] | undefined;
    if (!embeddings?.[0]) throw new Error('Cohere embedding missing');
    return embeddings[0];
  }
  const list = data.data as Array<{ embedding: number[] }> | undefined;
  if (!list?.[0]?.embedding) throw new Error('OpenAI-compatible embedding missing');
  return list[0].embedding;
}

export interface VectorSearchOptions extends Pick<
  McpSearchFilters,
  | 'languages'
  | 'tags'
  | 'platforms'
  | 'licenses'
  | 'category'
  | 'minStars'
  | 'maxStars'
  | 'isAnalyzed'
  | 'isSubscribed'
> {
  topK?: number;
  threshold?: number;
}

export async function vectorSearch(
  query: string,
  opts: VectorSearchOptions = {},
): Promise<
  | { available: false; reason: string }
  | {
      available: true;
      matches: Array<Record<string, unknown>>;
      filtering?: Record<string, unknown>;
    }
> {
  const availability = getVectorAvailability();
  if (!availability.available) {
    return { available: false, reason: availability.reason || 'unavailable' };
  }

  const db = getDb();
  const vs = db
    .prepare('SELECT * FROM vector_search_configs WHERE id = ?')
    .get('default') as Record<string, unknown>;
  const emb = db
    .prepare('SELECT * FROM embedding_configs WHERE id = ?')
    .get(String(vs.embedding_config_id)) as Record<string, unknown>;

  let workerToken = '';
  if (vs.auth_token_encrypted) {
    try {
      workerToken = decrypt(String(vs.auth_token_encrypted), config.encryptionKey);
    } catch {
      logger.warn('mcp.vector', 'Failed to decrypt worker auth token');
      return { available: false, reason: 'worker_token_decrypt_failed' };
    }
  }

  const topK = Math.min(50, Math.max(1, opts.topK ?? 20));
  const threshold = opts.threshold ?? 0.35;
  const filtersActive = hasActiveVectorFilters(opts);
  const workerTopK = filtersActive ? VECTOR_CANDIDATE_LIMIT : topK;

  let vector: number[];
  try {
    vector = await embedQuery([query], emb);
  } catch (err) {
    const sanitized = sanitizeError(err);
    logger.warn('mcp.vector', 'Embedding failed', {
      error: sanitized.message,
    });
    return { available: false, reason: `embedding_failed: ${sanitized.message}` };
  }

  const workerUrl = String(vs.worker_url).replace(/\/$/, '');
  let res: Response;
  try {
    res = await fetchWithTimeout(`${workerUrl}/query`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(workerToken ? { Authorization: `Bearer ${workerToken}` } : {}),
      },
      body: JSON.stringify({ vector, topK: workerTopK, threshold }),
    });
  } catch {
    // 连接失败 / 15s 超时 abort 都走这里；findSimilarRepositories 依赖本函数
    // 永不 throw，异常必须折叠进声明的 { available: false } 结果
    return {
      available: false,
      reason: 'worker_query_failed',
    };
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const sanitized = sanitizeError(redactSecretSnippet(text, workerToken, 120));
    return { available: false, reason: `worker_query_failed: ${res.status} ${sanitized.message}` };
  }
  let data: {
    matches?: Array<{ id: string; score: number; metadata?: Record<string, unknown> }>;
  };
  try {
    data = (await res.json()) as typeof data;
  } catch {
    return {
      available: false,
      reason: 'worker_query_failed',
    };
  }
  // JSON null / 缺 matches 字段是合法 JSON，res.json() 不会 reject，必须在此
  // 做结构校验；Electron 端 runVectorSearch 保持相同语义
  if (!data || !Array.isArray(data.matches)) {
    return { available: false, reason: 'worker_query_failed' };
  }
  const matches = data.matches;
  const repos = matches.length > 0 ? getRepositoriesByIds(matches.map((m) => m.id)) : [];
  const byId = new Map(repos.map((r) => [String(r.id), r]));

  const candidates = matches
    .map((m) => {
      const repo = byId.get(String(m.id));
      if (!repo) return null;
      return {
        id: String(m.id),
        score: Number(m.score),
        repository: repo,
      };
    })
    .filter(Boolean) as Array<{ id: string; score: number; repository: McpRepository }>;

  if (!filtersActive) {
    const enriched = candidates.map((candidate) => ({
      score: candidate.score,
      ...projectRepoForAgent(candidate.repository),
    }));
    return { available: true, matches: enriched };
  }

  // This is intentionally local filtering over the retrieved candidate set,
  // not an exact filtered topK over the complete Vectorize corpus. The Worker
  // remains unchanged and returns at most VECTOR_CANDIDATE_LIMIT candidates.
  const filtered = filterVectorCandidates(candidates, opts, topK);
  const enriched = filtered.matches.map((candidate) => ({
    score: candidate.score,
    ...projectRepoForAgent(candidate.repository),
  }));

  return {
    available: true,
    matches: enriched,
    filtering: {
      mode: 'local_candidate_set',
      candidateLimit: VECTOR_CANDIDATE_LIMIT,
      exactCorpusFilteredTopK: false,
      candidateCount: filtered.candidateCount,
      filteredCount: filtered.filteredCount,
    },
  };
}

export async function findSimilarRepositories(
  idOrFullName: string | number,
  opts: { topK?: number; threshold?: number } = {},
): Promise<
  | { error: 'not_found'; idOrFullName: string }
  | { available: false; reason: string }
  | {
      available: true;
      source: Record<string, unknown>;
      sourceExcluded: true;
      matches: Array<Record<string, unknown>>;
    }
> {
  const source = getRepository(idOrFullName);
  if (!source) return { error: 'not_found', idOrFullName: String(idOrFullName) };

  const topK = Math.min(50, Math.max(1, opts.topK ?? 10));
  const result = await vectorSearch(buildRepositoryEmbeddingText(source), {
    topK: Math.min(50, topK + 8),
    threshold: opts.threshold,
  });
  if (!result.available) return result;

  const bestById = new Map<string, { score: number; match: Record<string, unknown> }>();
  for (const match of result.matches) {
    const matchId = String(match.id ?? '');
    if (!matchId || matchId === String(source.id)) continue;
    const score = Number.isFinite(Number(match.score))
      ? Number(match.score)
      : Number.NEGATIVE_INFINITY;
    const current = bestById.get(matchId);
    if (!current || score > current.score) bestById.set(matchId, { score, match });
  }

  const matches = Array.from(bestById.values())
    .sort(
      (left, right) =>
        right.score - left.score ||
        String(left.match.full_name || '').localeCompare(String(right.match.full_name || '')),
    )
    .slice(0, topK)
    .map(({ match }) => match);

  return {
    available: true,
    source: projectRepoForAgent(source, { summaryMaxChars: 2000 }),
    sourceExcluded: true,
    matches,
  };
}

const RELEASE_BODY_MAX_CHARS = 8000;
const LOCAL_SNIPPETS_SETTING_KEY = 'mcp_local_snippets';
const GITHUB_GISTS_SETTING_KEY = 'mcp_github_gists';
const MCP_SNIPPET_CONTENT_MAX_CHARS = 16000;

export interface McpSnippetFileRecord {
  filename: string;
  language: string | null;
  size: number;
  content?: string;
}

export interface McpSnippetRecord {
  id: string;
  description: string | null;
  public: boolean;
  html_url: string;
  created_at: string;
  updated_at: string;
  storageScope: 'github' | 'local';
  files: McpSnippetFileRecord[];
}

function truncateText(text: string | null | undefined, maxChars: number): string | null {
  if (typeof text !== 'string') return null;
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}…`;
}

function parseReleaseAssetsSummary(raw: unknown): Array<{
  id: number;
  name: string;
  size: number;
  download_count: number;
  content_type?: string;
}> {
  const parsed = parseJsonColumn(raw);
  if (!Array.isArray(parsed)) return [];
  return parsed.slice(0, 30).map((asset) => {
    const obj = (asset && typeof asset === 'object' ? asset : {}) as Record<string, unknown>;
    return {
      id: Number(obj.id ?? 0),
      name: String(obj.name ?? ''),
      size: Number(obj.size ?? 0),
      download_count: Number(obj.download_count ?? 0),
      ...(typeof obj.content_type === 'string' ? { content_type: obj.content_type } : {}),
    };
  });
}

export function listReleases(args?: {
  idOrFullName?: string;
  prerelease?: boolean;
  limit?: number;
  offset?: number;
}) {
  const db = getDb();
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (args?.idOrFullName && args.idOrFullName.trim()) {
    const key = args.idOrFullName.trim();
    if (/^\d+$/.test(key)) {
      conditions.push('repo_id = ?');
      params.push(Number(key));
    } else {
      conditions.push('repo_full_name = ? COLLATE NOCASE');
      params.push(key);
    }
  }
  if (typeof args?.prerelease === 'boolean') {
    conditions.push('prerelease = ?');
    params.push(args.prerelease ? 1 : 0);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const totalRow = db.prepare(`SELECT COUNT(*) AS count FROM releases ${where}`).get(...params) as
    { count?: number } | undefined;
  const total = Number(totalRow?.count ?? 0);
  const limit = Math.min(100, Math.max(1, Number(args?.limit ?? 20)));
  const offset = Math.max(0, Number(args?.offset ?? 0));

  const rows = db
    .prepare(
      `SELECT id, repo_id, repo_full_name, tag_name, name, published_at, html_url, prerelease, draft, body, assets
       FROM releases ${where}
       ORDER BY published_at DESC, id DESC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset) as Record<string, unknown>[];

  const items = rows.map((row) => {
    const assets = parseReleaseAssetsSummary(row.assets);
    return {
      id: Number(row.id),
      repo_id: Number(row.repo_id),
      repo_full_name: String(row.repo_full_name ?? ''),
      tag_name: String(row.tag_name ?? ''),
      name: (row.name as string | null) ?? null,
      published_at: (row.published_at as string | null) ?? null,
      html_url: (row.html_url as string | null) ?? null,
      prerelease: Boolean(row.prerelease),
      draft: Boolean(row.draft),
      has_body: typeof row.body === 'string' && row.body.trim().length > 0,
      assets_count: assets.length,
    };
  });

  return { total, count: items.length, offset, limit, items };
}

export function getReleaseNotes(args: {
  idOrFullName?: string;
  tagName?: string;
  releaseId?: number;
}) {
  const db = getDb();
  let row: Record<string, unknown> | undefined;

  if (typeof args.releaseId === 'number' && Number.isFinite(args.releaseId)) {
    row = db.prepare('SELECT * FROM releases WHERE id = ?').get(args.releaseId) as
      Record<string, unknown> | undefined;
  } else if (args.idOrFullName && args.idOrFullName.trim()) {
    const key = args.idOrFullName.trim();
    const isId = /^\d+$/.test(key);
    const repoClause = isId ? 'repo_id = ?' : 'repo_full_name = ? COLLATE NOCASE';
    const repoParam = isId ? Number(key) : key;
    if (args.tagName && args.tagName.trim()) {
      row = db
        .prepare(
          `SELECT * FROM releases WHERE ${repoClause} AND tag_name = ? COLLATE NOCASE LIMIT 1`,
        )
        .get(repoParam, args.tagName.trim()) as Record<string, unknown> | undefined;
    } else {
      row = db
        .prepare(
          `SELECT * FROM releases WHERE ${repoClause} ORDER BY published_at DESC, id DESC LIMIT 1`,
        )
        .get(repoParam) as Record<string, unknown> | undefined;
    }
  }

  if (!row) {
    return {
      error: 'not_found',
      idOrFullName: args.idOrFullName ?? null,
      tagName: args.tagName ?? null,
      releaseId: args.releaseId ?? null,
    };
  }

  return {
    id: Number(row.id),
    repo_id: Number(row.repo_id),
    repo_full_name: String(row.repo_full_name ?? ''),
    tag_name: String(row.tag_name ?? ''),
    name: (row.name as string | null) ?? null,
    published_at: (row.published_at as string | null) ?? null,
    html_url: (row.html_url as string | null) ?? null,
    prerelease: Boolean(row.prerelease),
    draft: Boolean(row.draft),
    body: truncateText(row.body as string | null, RELEASE_BODY_MAX_CHARS),
    assets: parseReleaseAssetsSummary(row.assets),
  };
}

function readSnippetStore(key: string, defaultScope: 'github' | 'local'): McpSnippetRecord[] {
  try {
    const db = getDb();
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
      { value: string | null } | undefined;
    if (!row?.value) return [];
    const parsed = JSON.parse(row.value);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item) => ({
        id: String(item.id ?? ''),
        description: typeof item.description === 'string' ? item.description : null,
        public: Boolean(item.public),
        html_url: typeof item.html_url === 'string' ? item.html_url : '',
        created_at: typeof item.created_at === 'string' ? item.created_at : '',
        updated_at: typeof item.updated_at === 'string' ? item.updated_at : '',
        storageScope: item.storageScope === 'local' ? 'local' : defaultScope,
        files: Array.isArray(item.files)
          ? (item.files as McpSnippetFileRecord[])
          : item.files && typeof item.files === 'object'
            ? Object.entries(item.files as Record<string, Record<string, unknown>>).map(
                ([name, file]) => ({
                  filename: String(file?.filename ?? name),
                  language: typeof file?.language === 'string' ? file.language : null,
                  size: Number(file?.size ?? 0),
                  ...(typeof file?.content === 'string' ? { content: file.content } : {}),
                }),
              )
            : [],
      }))
      .filter((item) => item.id.length > 0);
  } catch {
    return [];
  }
}

export function searchSnippets(args?: {
  query?: string;
  scope?: 'all' | 'github' | 'local';
  language?: string;
  limit?: number;
  offset?: number;
}) {
  const scope = args?.scope ?? 'all';
  const all: McpSnippetRecord[] = [
    ...(scope === 'all' || scope === 'github'
      ? readSnippetStore(GITHUB_GISTS_SETTING_KEY, 'github')
      : []),
    ...(scope === 'all' || scope === 'local'
      ? readSnippetStore(LOCAL_SNIPPETS_SETTING_KEY, 'local')
      : []),
  ];

  const query = (args?.query ?? '').trim().toLowerCase();
  const words = query ? query.split(/\s+/).filter(Boolean) : [];
  const language = (args?.language ?? '').trim().toLowerCase();

  const filtered = all.filter((snippet) => {
    if (language) {
      const hasLang = snippet.files.some((f) => (f.language ?? '').toLowerCase() === language);
      if (!hasLang) return false;
    }
    if (words.length > 0) {
      const haystack = [
        snippet.id,
        snippet.description ?? '',
        ...snippet.files.flatMap((f) => [f.filename, f.language ?? '', f.content ?? '']),
      ]
        .join(' ')
        .toLowerCase();
      if (!words.every((w) => haystack.includes(w))) return false;
    }
    return true;
  });

  filtered.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  const total = filtered.length;
  const offset = Math.max(0, Number(args?.offset ?? 0));
  const limit = Math.min(100, Math.max(1, Number(args?.limit ?? 20)));
  const items = filtered.slice(offset, offset + limit).map((snippet) => ({
    id: snippet.id,
    description: snippet.description,
    storageScope: snippet.storageScope,
    public: snippet.public,
    html_url: snippet.html_url,
    updated_at: snippet.updated_at,
    files: snippet.files.map((f) => ({
      filename: f.filename,
      language: f.language,
      size: f.size,
    })),
  }));

  return { total, count: items.length, offset, limit, items };
}

export function getSnippet(id: string) {
  const key = String(id || '').trim();
  const all = [
    ...readSnippetStore(GITHUB_GISTS_SETTING_KEY, 'github'),
    ...readSnippetStore(LOCAL_SNIPPETS_SETTING_KEY, 'local'),
  ];
  const match = all.find((item) => item.id === key);
  if (!match) {
    return { error: 'not_found', id: key };
  }
  // Cap total returned content to match the Electron server's snippet code limit.
  let remaining = MCP_SNIPPET_CONTENT_MAX_CHARS;
  const files = match.files.map((file) => {
    if (typeof file.content !== 'string') return file;
    const content =
      file.content.length > remaining ? `${file.content.slice(0, remaining)}…` : file.content;
    remaining = Math.max(0, remaining - content.length);
    return { ...file, content };
  });
  return { ...match, files };
}

export function updateRepoCuration(args: {
  idOrFullName: string;
  custom_category?: string;
  custom_tags?: string[];
  custom_notes?: string;
  custom_alias?: string;
  adoption_status?: string;
  expectedUpdatedAt?: string;
}) {
  const repo = getRepository(args.idOrFullName);
  if (!repo) {
    return { ok: false, error: 'not_found', idOrFullName: args.idOrFullName };
  }

  const currentTimestamp = repo.last_edited || repo.updated_at || '';
  if (args.expectedUpdatedAt && currentTimestamp && args.expectedUpdatedAt !== currentTimestamp) {
    return {
      ok: false,
      error: 'conflict',
      message: 'Repository has been modified since expectedUpdatedAt',
      currentUpdatedAt: currentTimestamp,
    };
  }

  const nowIso = new Date().toISOString();
  const nextCategory =
    args.custom_category !== undefined ? args.custom_category : (repo.custom_category ?? null);
  const nextTags = args.custom_tags !== undefined ? args.custom_tags : (repo.custom_tags ?? []);
  const nextNotes =
    args.custom_notes !== undefined ? args.custom_notes : (repo.custom_notes ?? null);
  const nextAlias =
    args.custom_alias !== undefined ? args.custom_alias : (repo.custom_alias ?? null);
  const nextAdoption =
    args.adoption_status !== undefined ? args.adoption_status : (repo.adoption_status ?? null);

  const db = getDb();
  runInTransaction(db, () => {
    db.prepare(
      `UPDATE repositories
       SET custom_category = ?, custom_tags = ?, custom_notes = ?, custom_alias = ?, adoption_status = ?, last_edited = ?
       WHERE id = ?`,
    ).run(
      nextCategory,
      JSON.stringify(nextTags),
      nextNotes,
      nextAlias,
      nextAdoption,
      nowIso,
      repo.id,
    );
    bumpSyncRevisions(db, 'repos');
  });

  const updated = getRepository(repo.id);
  return {
    ok: true,
    applied: true,
    updatedAt: nowIso,
    repository: updated ? projectRepoForAgent(updated, { summaryMaxChars: 2000 }) : null,
  };
}

export function saveLocalSnippet(args: {
  id?: string;
  description?: string;
  filename: string;
  content: string;
  language?: string;
  expectedUpdatedAt?: string;
}) {
  const filename = String(args.filename || '').trim();
  if (!filename) {
    return { ok: false, error: 'invalid_input', field: 'filename' };
  }

  const existingList = readSnippetStore(LOCAL_SNIPPETS_SETTING_KEY, 'local');
  const existingIndex = args.id ? existingList.findIndex((item) => item.id === args.id) : -1;
  const existing = existingIndex >= 0 ? existingList[existingIndex] : null;

  if (existing && args.expectedUpdatedAt && existing.updated_at !== args.expectedUpdatedAt) {
    return {
      ok: false,
      error: 'conflict',
      message: 'Local snippet has been modified since expectedUpdatedAt',
      currentUpdatedAt: existing.updated_at,
    };
  }

  const nowIso = new Date().toISOString();
  const id = existing ? existing.id : args.id?.trim() || `local_${crypto.randomUUID()}`;
  const snippet: McpSnippetRecord = {
    id,
    description:
      args.description !== undefined ? args.description : (existing?.description ?? null),
    public: false,
    html_url: '',
    created_at: existing?.created_at || nowIso,
    updated_at: nowIso,
    storageScope: 'local',
    files: [
      {
        filename,
        language: args.language ?? null,
        size: Buffer.byteLength(args.content, 'utf8'),
        content: args.content,
      },
    ],
  };

  const nextList =
    existingIndex >= 0
      ? existingList.map((item, idx) => (idx === existingIndex ? snippet : item))
      : [snippet, ...existingList];

  const db = getDb();
  runInTransaction(db, () => {
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(
      LOCAL_SNIPPETS_SETTING_KEY,
      JSON.stringify(nextList),
    );
    bumpSyncRevisions(db, 'settings');
  });

  return {
    ok: true,
    applied: true,
    created: !existing,
    snippet,
  };
}
