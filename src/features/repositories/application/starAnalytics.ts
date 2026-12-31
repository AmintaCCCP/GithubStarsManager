import {
  ADOPTION_STATUSES,
  type AdoptionStatus,
  type Category,
  type Repository,
} from '../../../types';
import { getAICategory, getDefaultCategory } from '../../../utils/categoryUtils';

export interface DistributionBucket {
  key: string;
  label: string;
  count: number;
  ratio: number;
}

export interface MonthlyStarPoint {
  /** YYYY-MM */
  month: string;
  count: number;
}

export interface StarCoverageSummary {
  totalActive: number;
  aiSummarizedCount: number;
  aiCoverageRatio: number;
  vectorIndexedCount: number;
  vectorCoverageRatio: number;
  categorizedCount: number;
  uncategorizedCount: number;
  archivedCount: number;
  staleCount: number;
  missingRemoteCount: number;
  localArchivedCount: number;
}

export type StarHygieneReason = 'archived' | 'stale' | 'both';

export interface StarHygieneCandidate {
  repo: Repository;
  reason: StarHygieneReason;
  monthsSincePush: number;
  hasLocalAssets: boolean;
  preselected: boolean;
}

export interface StarAnalyticsSummary {
  coverage: StarCoverageSummary;
  languages: DistributionBucket[];
  topics: DistributionBucket[];
  licenses: DistributionBucket[];
  categories: DistributionBucket[];
  adoptionDistribution: DistributionBucket[];
  monthlyGrowth: MonthlyStarPoint[];
  tombstones: Repository[];
  hygieneCandidates: StarHygieneCandidate[];
}

const MS_PER_MONTH = 1000 * 60 * 60 * 24 * 30.4375;
export const STALE_REPOSITORY_MONTHS = 12;

export function isTombstonedRepository(repo: Pick<Repository, 'star_status'>): boolean {
  return repo.star_status === 'missing_remote' || repo.star_status === 'local_archived_unstarred';
}

export function isActiveStarredRepository(repo: Pick<Repository, 'star_status'>): boolean {
  return !isTombstonedRepository(repo);
}

/**
 * 解析仓库的 GitHub 页面地址：优先使用有效的 html_url（http/https），
 * 缺失或无效时回退到由 full_name 构造的标准 https://github.com/{full_name}。
 */
export function resolveRepositoryGitHubUrl(
  repo: Pick<Repository, 'html_url' | 'full_name'>,
): string | null {
  const rawUrl = typeof repo.html_url === 'string' ? repo.html_url.trim() : '';
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return rawUrl;
      }
    } catch {
      // Fall back to full_name when html_url is malformed
    }
  }
  const fullName =
    typeof repo.full_name === 'string' ? repo.full_name.trim().replace(/^\/+|\/+$/g, '') : '';
  const parts = fullName.split('/').filter(Boolean);
  if (parts.length === 2) {
    return `https://github.com/${parts[0]}/${parts[1]}`;
  }
  return null;
}

/**
 * 判断仓库是否包含值得墓碑保护的本地知识资产（笔记、别名、自定义标签、自定义描述或 AI 总结）。
 */
export function hasLocalRepositoryAssets(repo: Repository): boolean {
  if ((repo.custom_notes || '').trim().length > 0) return true;
  if ((repo.custom_alias || '').trim().length > 0) return true;
  if ((repo.custom_description || '').trim().length > 0) return true;
  if ((repo.custom_tags?.length ?? 0) > 0) return true;
  if ((repo.ai_summary || '').trim().length > 0) return true;
  return false;
}

function buildTopBuckets(
  counts: Map<string, number>,
  total: number,
  limit: number,
  labelResolver?: (key: string) => string,
): DistributionBucket[] {
  if (total <= 0) return [];
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([key, count]) => ({
      key,
      label: labelResolver ? labelResolver(key) : key,
      count,
      ratio: count / total,
    }));
}

function buildLast12MonthsSeries(
  repositories: readonly Repository[],
  now: Date,
): MonthlyStarPoint[] {
  const counts = new Map<string, number>();
  const months: string[] = [];

  for (let offset = 11; offset >= 0; offset -= 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1));
    const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    months.push(key);
    counts.set(key, 0);
  }

  for (const repo of repositories) {
    const rawDate = repo.starred_at || repo.created_at;
    if (!rawDate) continue;
    const parsed = new Date(rawDate);
    if (Number.isNaN(parsed.getTime())) continue;
    const key = `${parsed.getUTCFullYear()}-${String(parsed.getUTCMonth() + 1).padStart(2, '0')}`;
    if (counts.has(key)) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }

  return months.map((month) => ({
    month,
    count: counts.get(month) ?? 0,
  }));
}

export function getStarHygieneCandidates(
  repositories: readonly Repository[],
  now: Date = new Date(),
  staleMonths: number = STALE_REPOSITORY_MONTHS,
): StarHygieneCandidate[] {
  const nowMs = now.getTime();
  const candidates: StarHygieneCandidate[] = [];

  for (const repo of repositories) {
    if (isTombstonedRepository(repo)) continue;
    const pushedMs = repo.pushed_at ? new Date(repo.pushed_at).getTime() : Number.NaN;
    const monthsSincePush = Number.isNaN(pushedMs)
      ? 0
      : Math.max(0, Math.floor((nowMs - pushedMs) / MS_PER_MONTH));
    const isArchived = repo.archived === true;
    const isStale = !Number.isNaN(pushedMs) && monthsSincePush >= staleMonths;

    if (!isArchived && !isStale) continue;

    const reason: StarHygieneReason =
      isArchived && isStale ? 'both' : isArchived ? 'archived' : 'stale';
    candidates.push({
      repo,
      reason,
      monthsSincePush,
      hasLocalAssets: hasLocalRepositoryAssets(repo),
      preselected: isArchived,
    });
  }

  return candidates.sort((a, b) => {
    const weight = (r: StarHygieneReason) => (r === 'both' ? 0 : r === 'archived' ? 1 : 2);
    const byReason = weight(a.reason) - weight(b.reason);
    if (byReason !== 0) return byReason;
    return b.monthsSincePush - a.monthsSincePush;
  });
}

export function computeStarAnalytics(
  repositories: readonly Repository[],
  allCategories: readonly Category[],
  now: Date = new Date(),
): StarAnalyticsSummary {
  const activeRepos: Repository[] = [];
  const tombstones: Repository[] = [];

  let missingRemoteCount = 0;
  let localArchivedCount = 0;

  for (const repo of repositories) {
    if (isTombstonedRepository(repo)) {
      tombstones.push(repo);
      if (repo.star_status === 'missing_remote') missingRemoteCount += 1;
      if (repo.star_status === 'local_archived_unstarred') localArchivedCount += 1;
    } else {
      activeRepos.push(repo);
    }
  }

  const languageCounts = new Map<string, number>();
  const topicCounts = new Map<string, number>();
  const licenseCounts = new Map<string, number>();
  const categoryCounts = new Map<string, number>();
  const adoptionCounts = new Map<AdoptionStatus, number>(
    ADOPTION_STATUSES.map((status) => [status, 0]),
  );
  const categoryIdByName = new Map<string, Category>();
  for (const cat of allCategories) {
    if (cat.id !== 'all') {
      categoryIdByName.set(cat.name, cat);
    }
  }

  let aiSummarizedCount = 0;
  let vectorIndexedCount = 0;
  let categorizedCount = 0;
  let archivedCount = 0;

  const categoriesList = allCategories as Category[];

  for (const repo of activeRepos) {
    if (repo.language) {
      languageCounts.set(repo.language, (languageCounts.get(repo.language) ?? 0) + 1);
    }
    for (const topic of repo.topics ?? []) {
      const normalized = topic.trim();
      if (!normalized) continue;
      topicCounts.set(normalized, (topicCounts.get(normalized) ?? 0) + 1);
    }
    if (repo.license) {
      licenseCounts.set(repo.license, (licenseCounts.get(repo.license) ?? 0) + 1);
    }
    if ((repo.ai_summary || '').trim().length > 0 || Boolean(repo.analyzed_at)) {
      aiSummarizedCount += 1;
    }
    if (repo.vector_indexed_at) {
      vectorIndexedCount += 1;
    }
    if (repo.archived === true) {
      archivedCount += 1;
    }
    const adoptionStatus: AdoptionStatus = repo.adoption_status ?? 'inbox';
    adoptionCounts.set(adoptionStatus, (adoptionCounts.get(adoptionStatus) ?? 0) + 1);

    const resolvedCategoryName =
      repo.custom_category && repo.custom_category.trim() !== ''
        ? repo.custom_category
        : (getAICategory(repo, categoriesList) ?? getDefaultCategory(repo, categoriesList));

    if (resolvedCategoryName) {
      categorizedCount += 1;
      const matched = categoryIdByName.get(resolvedCategoryName);
      const bucketKey = matched ? matched.id : resolvedCategoryName;
      categoryCounts.set(bucketKey, (categoryCounts.get(bucketKey) ?? 0) + 1);
    }
  }

  const hygieneCandidates = getStarHygieneCandidates(activeRepos, now);
  const staleCount = hygieneCandidates.filter(
    (c) => c.reason === 'stale' || c.reason === 'both',
  ).length;
  const totalActive = activeRepos.length;

  const categoryNameById = new Map(allCategories.map((c) => [c.id, c.name]));

  return {
    coverage: {
      totalActive,
      aiSummarizedCount,
      aiCoverageRatio: totalActive > 0 ? aiSummarizedCount / totalActive : 0,
      vectorIndexedCount,
      vectorCoverageRatio: totalActive > 0 ? vectorIndexedCount / totalActive : 0,
      categorizedCount,
      uncategorizedCount: Math.max(0, totalActive - categorizedCount),
      archivedCount,
      staleCount,
      missingRemoteCount,
      localArchivedCount,
    },
    languages: buildTopBuckets(languageCounts, totalActive, 8),
    topics: buildTopBuckets(topicCounts, totalActive, 10),
    licenses: buildTopBuckets(licenseCounts, totalActive, 6),
    categories: buildTopBuckets(
      categoryCounts,
      totalActive,
      8,
      (key) => categoryNameById.get(key) ?? key,
    ),
    adoptionDistribution: ADOPTION_STATUSES.map((status) => {
      const count = adoptionCounts.get(status) ?? 0;
      return {
        key: status,
        label: status,
        count,
        ratio: totalActive > 0 ? count / totalActive : 0,
      };
    }),
    monthlyGrowth: buildLast12MonthsSeries(activeRepos, now),
    tombstones: tombstones.sort((a, b) =>
      (b.tombstoned_at || '').localeCompare(a.tombstoned_at || ''),
    ),
    hygieneCandidates,
  };
}

/**
 * 将失联墓碑或本地归档仓库的笔记、别名、标签与 AI 总结导出为可读 Markdown。
 */
export function formatTombstoneNotesMarkdown(repositories: readonly Repository[]): string {
  const sections = repositories.map((repo) => {
    const lines: string[] = [`## ${repo.full_name}`];
    if (repo.custom_alias) lines.push(`- Alias: ${repo.custom_alias}`);
    if (repo.html_url) lines.push(`- URL: ${repo.html_url}`);
    if (repo.star_status) lines.push(`- Status: ${repo.star_status}`);
    if (repo.tombstoned_at) lines.push(`- Archived At: ${repo.tombstoned_at}`);
    if (repo.custom_tags && repo.custom_tags.length > 0) {
      lines.push(`- Tags: ${repo.custom_tags.join(', ')}`);
    }
    if (repo.ai_summary) {
      lines.push('', '### AI Summary', repo.ai_summary);
    }
    if (repo.custom_notes) {
      lines.push('', '### Notes', repo.custom_notes);
    }
    return lines.join('\n');
  });

  return `# Archived & Missing Starred Repositories\n\n${sections.join('\n\n---\n\n')}\n`;
}
