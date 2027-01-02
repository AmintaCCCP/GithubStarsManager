/**
 * Pure repo search helpers for MCP (mirrors src/utils/repoSearch.ts).
 * Kept server-local to avoid coupling the Express package to the Vite app tree.
 */
import { hasRecentActivity, isArchivedRepository } from './repoHealth.js';

/**
 * License 归一化的服务端镜像（与 src/utils/licenseFilter.ts 保持一致）。
 * 服务端 MCP 无法 import src/ 树，故此处保留一份相同实现；改前端那份时请一并同步。
 */
export const NO_LICENSE_SENTINEL = '__NO_LICENSE__';
const NOASSERTION_KEYS = new Set(['', 'noassertion', 'other', 'none', 'no-license']);
export function normalizeLicense(v: unknown): string {
  if (v == null || v === '') return NO_LICENSE_SENTINEL;
  if (typeof v === 'object') {
    const l = v as { spdx_id?: unknown; key?: unknown };
    const spdx = typeof l.spdx_id === 'string' ? l.spdx_id.trim() : '';
    const key = typeof l.key === 'string' ? l.key.trim() : '';
    const resolved = spdx || key;
    if (!resolved) return NO_LICENSE_SENTINEL;
    return NOASSERTION_KEYS.has(resolved.toLowerCase()) ? NO_LICENSE_SENTINEL : resolved;
  }
  if (typeof v !== 'string') return NO_LICENSE_SENTINEL;
  // 直接字符串路径也需 trim：避免 " Other " / " NOASSERTION " 等空白变体逃过哨兵归并
  const normalized = v.trim();
  return !normalized || NOASSERTION_KEYS.has(normalized.toLowerCase())
    ? NO_LICENSE_SENTINEL
    : normalized;
}

export type LicenseComplianceCategory =
  'permissive' | 'weak-copyleft' | 'strong-copyleft' | 'unknown-or-custom';

const PERMISSIVE_LICENSES = new Set([
  'mit',
  'apache-2.0',
  'bsd-2-clause',
  'bsd-3-clause',
  'bsd-3-clause-clear',
  'bsd-1-clause',
  'bsd-0-clause',
  '0bsd',
  'isc',
  'unlicense',
  'cc0-1.0',
  'wtfpl',
  'zlib',
  'artistic-2.0',
  'bsl-1.0',
  'ncsa',
  'mit-0',
  'blueoak-1.0.0',
]);

const WEAK_COPYLEFT_LICENSES = new Set([
  'lgpl-2.0',
  'lgpl-2.0-only',
  'lgpl-2.0-or-later',
  'lgpl-2.1',
  'lgpl-2.1-only',
  'lgpl-2.1-or-later',
  'lgpl-3.0',
  'lgpl-3.0-only',
  'lgpl-3.0-or-later',
  'mpl-2.0',
  'mpl-1.1',
  'epl-1.0',
  'epl-2.0',
  'cddl-1.0',
  'cddl-1.1',
  'eupl-1.1',
  'eupl-1.2',
  'ofl-1.1',
]);

const STRONG_COPYLEFT_LICENSES = new Set([
  'gpl-2.0',
  'gpl-2.0-only',
  'gpl-2.0-or-later',
  'gpl-3.0',
  'gpl-3.0-only',
  'gpl-3.0-or-later',
  'agpl-3.0',
  'agpl-3.0-only',
  'agpl-3.0-or-later',
  'cc-by-sa-4.0',
]);

export function classifyLicense(spdxId: unknown): LicenseComplianceCategory {
  const normalized = normalizeLicense(spdxId);
  if (normalized === NO_LICENSE_SENTINEL) return 'unknown-or-custom';
  const lower = normalized.toLowerCase();
  if (PERMISSIVE_LICENSES.has(lower)) return 'permissive';
  if (WEAK_COPYLEFT_LICENSES.has(lower)) return 'weak-copyleft';
  if (STRONG_COPYLEFT_LICENSES.has(lower)) return 'strong-copyleft';
  if (lower.startsWith('lgpl-') || lower.startsWith('mpl-') || lower.startsWith('epl-')) {
    return 'weak-copyleft';
  }
  if (lower.startsWith('gpl-') || lower.startsWith('agpl-')) {
    return 'strong-copyleft';
  }
  if (lower.startsWith('bsd-') || lower.startsWith('apache-') || lower.startsWith('mit-')) {
    return 'permissive';
  }
  return 'unknown-or-custom';
}

export interface McpRepository {
  id: number;
  name: string;
  full_name: string;
  description: string | null;
  html_url: string;
  stargazers_count: number;
  language: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  pushed_at?: string | null;
  starred_at?: string | null;
  topics: string[];
  ai_summary?: string | null;
  ai_tags?: string[];
  ai_platforms?: string[];
  analyzed_at?: string | null;
  analysis_failed?: boolean;
  custom_description?: string | null;
  custom_alias?: string | null;
  custom_notes?: string | null;
  custom_tags?: string[];
  custom_category?: string | null;
  category_locked?: boolean;
  adoption_status?: string | null;
  last_edited?: string | null;
  subscribed_to_releases?: boolean;
  owner?: { login: string; avatar_url?: string };
  license?: string | null;
  /**
   * GitHub 原生状态字段。当前后端 schema 不存储这些列，因此运行时为 undefined；
   * Repository Health 事实据此保持 `null`（未知）而不是断言「未归档」。
   */
  archived?: boolean;
  disabled?: boolean;
  fork?: boolean;
  is_template?: boolean;
  open_issues_count?: number;
  default_branch?: string;
}

export interface McpSearchFilters {
  query?: string;
  tags?: string[];
  languages?: string[];
  platforms?: string[];
  sortBy?: 'stars' | 'updated' | 'name' | 'starred' | 'created';
  sortOrder?: 'desc' | 'asc';
  minStars?: number;
  maxStars?: number;
  isAnalyzed?: boolean;
  isSubscribed?: boolean;
  isCategoryLocked?: boolean;
  analysisFailed?: boolean;
  category?: string;
  /** SPDX id 过滤；含 {@link NO_LICENSE_SENTINEL} 表示「无/未声明 license」。 */
  licenses?: string[];
  /** Repository Health 客观事实过滤（与 src/utils/repoSearch.ts 同一套语义）。 */
  healthArchived?: boolean;
  healthRecentActivity?: boolean;
  healthHasLicense?: boolean;
  limit?: number;
  offset?: number;
}

export function performBasicTextSearch<T extends McpRepository>(repos: T[], query: string): T[] {
  const normalizedQuery = query.toLowerCase().trim();
  if (!normalizedQuery) return repos;
  const queryWords = normalizedQuery.split(/\s+/).filter(Boolean);

  return repos.filter((repo) => {
    const searchableText = [
      repo.name,
      repo.full_name,
      repo.description || '',
      repo.custom_description || '',
      repo.language || '',
      ...(repo.topics || []),
      repo.ai_summary || '',
      ...(repo.ai_tags || []),
      ...(repo.ai_platforms || []),
      ...(repo.custom_tags || []),
      repo.custom_category || '',
      normalizeLicense(repo.license),
    ]
      .join(' ')
      .toLowerCase();
    return queryWords.every((word) => searchableText.includes(word));
  });
}

/**
 * Pure predicate for the facet filters shared by keyword and vector search.
 * Vector search uses this predicate after retrieval so it never changes the
 * Worker contract or pretends to provide an exact corpus-wide filtered topK.
 */
export function matchesRepoFilters(repo: McpRepository, filters: McpSearchFilters): boolean {
  if (filters.languages?.length && (!repo.language || !filters.languages.includes(repo.language))) {
    return false;
  }
  if (filters.tags?.length) {
    const tags = [...(repo.ai_tags || []), ...(repo.topics || []), ...(repo.custom_tags || [])];
    if (!filters.tags.some((tag) => tags.includes(tag))) return false;
  }
  if (filters.platforms?.length) {
    const platforms = repo.ai_platforms || [];
    if (!filters.platforms.some((platform) => platforms.includes(platform))) return false;
  }
  if (filters.licenses?.length && !filters.licenses.includes(normalizeLicense(repo.license))) {
    return false;
  }
  if (filters.isAnalyzed !== undefined && filters.analysisFailed === undefined) {
    const matches = filters.isAnalyzed
      ? !!repo.analyzed_at && !repo.analysis_failed
      : !repo.analyzed_at;
    if (!matches) return false;
  }
  if (
    filters.isSubscribed !== undefined &&
    filters.isSubscribed !== !!repo.subscribed_to_releases
  ) {
    return false;
  }
  if (
    filters.isCategoryLocked !== undefined &&
    filters.isCategoryLocked !== !!repo.category_locked
  ) {
    return false;
  }
  if (filters.analysisFailed !== undefined && filters.isAnalyzed === undefined) {
    const failed = !!(repo.analyzed_at && repo.analysis_failed);
    if (filters.analysisFailed !== failed) return false;
  }
  if (filters.minStars !== undefined && (repo.stargazers_count ?? 0) < filters.minStars) {
    return false;
  }
  if (filters.maxStars !== undefined && (repo.stargazers_count ?? 0) > filters.maxStars) {
    return false;
  }
  // Repository Health 事实过滤：与 Electron MCP / 前端同一套语义（见 repoHealth.ts）。
  if (
    filters.healthArchived !== undefined &&
    isArchivedRepository(repo) !== filters.healthArchived
  ) {
    return false;
  }
  if (
    filters.healthRecentActivity !== undefined &&
    hasRecentActivity(repo) !== filters.healthRecentActivity
  ) {
    return false;
  }
  if (filters.healthHasLicense !== undefined) {
    const hasLicense = normalizeLicense(repo.license) !== NO_LICENSE_SENTINEL;
    if (hasLicense !== filters.healthHasLicense) return false;
  }
  if (filters.category && filters.category !== 'all' && repo.custom_category !== filters.category) {
    return false;
  }
  return true;
}

function getSortValue(repo: McpRepository, sortBy: McpSearchFilters['sortBy']): number | string {
  switch (sortBy) {
    case 'stars':
      return repo.stargazers_count ?? 0;
    case 'updated':
      return new Date(repo.pushed_at || repo.updated_at || 0).getTime();
    case 'name':
      return repo.name.toLowerCase();
    case 'starred':
      return repo.starred_at ? new Date(repo.starred_at).getTime() : 0;
    case 'created':
      return repo.created_at ? new Date(repo.created_at).getTime() : 0;
    default:
      return new Date(repo.pushed_at || repo.updated_at || 0).getTime();
  }
}

export function applyRepoFilters<T extends McpRepository>(
  repos: T[],
  filters: McpSearchFilters,
): T[] {
  const filtered = repos.filter((repo) => matchesRepoFilters(repo, filters));
  if (filtered.length <= 1) return filtered;

  const sortBy = filters.sortBy ?? 'stars';
  const sortOrder = filters.sortOrder ?? 'desc';
  const direction = sortOrder === 'desc' ? -1 : 1;
  const decorated = filtered.map((repo) => ({
    repo,
    key: getSortValue(repo, sortBy),
  }));
  decorated.sort((a, b) => {
    if (a.key < b.key) return -direction;
    if (a.key > b.key) return direction;
    // 与 src/utils/repoSearch.ts 的 sortRepositories 保持一致：同分时按 full_name
    // 稳定排序，保证跨端（后端/Electron）分页结果一致。
    return a.repo.full_name.localeCompare(b.repo.full_name);
  });
  return decorated.map((item) => item.repo);
}

export function searchRepositories<T extends McpRepository>(
  repos: T[],
  filters: McpSearchFilters,
): { items: T[]; total: number } {
  let result = repos;
  if (filters.query?.trim()) {
    result = performBasicTextSearch(result, filters.query);
  }
  result = applyRepoFilters(result, filters);
  const total = result.length;
  const offset = Math.max(0, filters.offset ?? 0);
  const limit = Math.min(100, Math.max(1, filters.limit ?? 20));
  return { items: result.slice(offset, offset + limit), total };
}

export function projectRepoForAgent(
  repo: McpRepository,
  opts: { summaryMaxChars?: number } = {},
): Record<string, unknown> {
  const max = opts.summaryMaxChars ?? 400;
  const summary = repo.ai_summary || repo.custom_description || repo.description || null;
  const truncated =
    typeof summary === 'string' && summary.length > max ? `${summary.slice(0, max)}…` : summary;

  return {
    id: repo.id,
    full_name: repo.full_name,
    name: repo.name,
    html_url: repo.html_url,
    description: repo.description,
    language: repo.language,
    stargazers_count: repo.stargazers_count,
    topics: repo.topics ?? [],
    ai_summary: truncated,
    ai_tags: repo.ai_tags ?? [],
    ai_platforms: repo.ai_platforms ?? [],
    custom_description: repo.custom_description,
    custom_alias: repo.custom_alias ?? null,
    custom_notes: repo.custom_notes ?? null,
    custom_tags: repo.custom_tags,
    custom_category: repo.custom_category,
    adoption_status: repo.adoption_status ?? null,
    analyzed_at: repo.analyzed_at,
    subscribed_to_releases: !!repo.subscribed_to_releases,
    starred_at: repo.starred_at,
    updated_at: repo.updated_at,
    pushed_at: repo.pushed_at,
    license: repo.license ?? null,
  };
}
