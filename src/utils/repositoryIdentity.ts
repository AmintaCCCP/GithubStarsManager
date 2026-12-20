import type { Repository } from '../types';

/**
 * 仓库身份判定的唯一权威实现。
 *
 * ## 不变量
 *
 * **`id` 是权威的 GitHub 身份；`full_name` 仅在身份缺失时作兜底线索。**
 *
 * 历史教训：本模块出现之前，这条规则被分别写在 `addRepository`、
 * `mergeStarredRepositories`、发现页三处，且三处实现不一致（有的要求
 * full_name 同时命中、有的只比名称、有的大小写敏感），导致「改名」「复用旧名」
 * 「历史合成 id」三类场景反复互相干扰，修一处冒一处。所有身份判断一律走本模块。
 *
 * ## 合成 id
 *
 * 批量从链接 Star 的早期版本会给新仓库分配时间戳型合成 id
 * （`Date.now() + random`，约 1.8e12），这类记录没有权威 GitHub 身份。
 * 真实 GitHub 仓库 id 远小于该阈值（当前量级 < 1e10），故用下界即可区分。
 */
export const SYNTHETIC_REPOSITORY_ID_FLOOR = 1e11;

/** 入参是否带有可用的 GitHub 仓库 id（正整数）。 */
export const isValidGitHubRepositoryId = (id: unknown): id is number =>
  typeof id === 'number' && Number.isInteger(id) && id > 0;

/**
 * 该记录是否为「批量 Star 遗留的合成 id 记录」。
 *
 * 只有这类记录允许按名称认领：它们本就没有 GitHub id，名称是唯一线索。
 * 反之，带真实 id 的记录身份是权威的 —— id 对不上说明该仓库已被改名或删除，
 * 此时按名称认领会让复用旧名的新仓库错误继承旧仓库的 AI 分析与分类。
 */
export const isLegacySyntheticIdRecord = (repo: Pick<Repository, 'id'>): boolean =>
  repo.id >= SYNTHETIC_REPOSITORY_ID_FLOOR;

/** 身份判定所需的入参形状。 */
export type RepositoryIdentity = Pick<Repository, 'id' | 'full_name'>;

/** 归一化仓库 full_name（去首尾空白并转小写），用于发现页键与未补全条目匹配。 */
export const normalizeRepositoryFullName = (fullName?: string | null): string =>
  typeof fullName === 'string' ? fullName.trim().toLowerCase() : '';

/**
 * 发现页列表行的稳定 React key：优先使用归一化 full_name，
 * 避免未补全的 Trending 条目全部共享 id: 0 时发生键冲突；
 * 仅在 full_name 为空时回退到有效 id 或索引。
 */
export const getDiscoveryRepoKey = (
  repo: RepositoryIdentity,
  index?: number,
): string => {
  const normalized = normalizeRepositoryFullName(repo.full_name);
  if (normalized) return normalized;
  if (isValidGitHubRepositoryId(repo.id)) return String(repo.id);
  return index !== undefined ? `idx:${index}` : String(repo.id);
};

/**
 * 为整份发现页列表生成唯一且稳定的 React key。
 *
 * full_name 在 GitHub 内唯一，但列表里仍可能出现同一仓库的多个副本
 * （例如分页结果漂移、外部 feed 重复条目）。此时仅用 full_name 仍会撞 key：
 * 首次出现的条目保持基准 key，重复项依次追加 `#n`，既不改写正常条目的 key，
 * 也保证同一列表内不出现重复 key。
 */
export const getDiscoveryRepoKeys = (repos: readonly RepositoryIdentity[]): string[] => {
  const seen = new Map<string, number>();
  return repos.map((repo, index) => {
    const base = getDiscoveryRepoKey(repo, index);
    const occurrence = seen.get(base) ?? 0;
    seen.set(base, occurrence + 1);
    return occurrence === 0 ? base : `${base}#${occurrence}`;
  });
};

/**
 * 发现页仓库匹配：双方均有有效正整数 GitHub id 时严格按 id 匹配；
 * 任一方 id 为 0（未补全）时按归一化 full_name 匹配，避免 id: 0 条目互相覆盖。
 */
export const matchesDiscoveryRepoIdentity = (
  a: RepositoryIdentity,
  b: RepositoryIdentity,
): boolean => {
  if (isValidGitHubRepositoryId(a.id) && isValidGitHubRepositoryId(b.id)) {
    return a.id === b.id;
  }
  const aName = normalizeRepositoryFullName(a.full_name);
  const bName = normalizeRepositoryFullName(b.full_name);
  return Boolean(aName && bName && aName === bName);
};

/** 同一 GitHub 身份：入参 id 有效且与候选记录相同（改名不影响，因为只比 id）。 */
export const matchesSameGitHubId = (
  incoming: RepositoryIdentity,
  candidate: RepositoryIdentity,
): boolean => isValidGitHubRepositoryId(incoming.id) && candidate.id === incoming.id;

/**
 * 名称兜底：入参名称与候选记录相同，**且**候选记录是合成 id 的历史记录。
 * 大小写不敏感 —— GitHub 的 owner/repo 名称本身不区分大小写，
 * 本地缓存的大小写可能与上游不一致。
 */
export const matchesLegacyNameFallback = (
  incoming: RepositoryIdentity,
  candidate: RepositoryIdentity,
): boolean => Boolean(incoming.full_name)
  && Boolean(candidate.full_name)
  && isLegacySyntheticIdRecord(candidate)
  && candidate.full_name.toLowerCase() === incoming.full_name.toLowerCase();

interface RepositoryIdentityIndex {
  byId: Map<number, Repository>;
  legacyByLowerName: Map<string, Repository[]>;
}

// 按 candidates 数组引用缓存索引：Zustand store 的 repositories 每次变更都产生新数组引用，
// WeakMap 随旧数组 GC 自动回收，避免内存泄漏，并让同一次渲染周期内多张卡片的查找均摊 O(1)。
const identityIndexCache = new WeakMap<readonly Repository[], RepositoryIdentityIndex>();

const getRepositoryIdentityIndex = (
  candidates: readonly Repository[],
): RepositoryIdentityIndex => {
  const cached = identityIndexCache.get(candidates);
  if (cached) return cached;

  const byId = new Map<number, Repository>();
  const legacyByLowerName = new Map<string, Repository[]>();

  for (const candidate of candidates) {
    if (isValidGitHubRepositoryId(candidate.id) && !byId.has(candidate.id)) {
      byId.set(candidate.id, candidate);
    }
    if (candidate.full_name && isLegacySyntheticIdRecord(candidate)) {
      const lowerName = candidate.full_name.toLowerCase();
      const bucket = legacyByLowerName.get(lowerName);
      if (bucket) {
        bucket.push(candidate);
      } else {
        legacyByLowerName.set(lowerName, [candidate]);
      }
    }
  }

  const index: RepositoryIdentityIndex = { byId, legacyByLowerName };
  identityIndexCache.set(candidates, index);
  return index;
};

/**
 * 为一条入参选取对应的本地记录，未命中返回 `undefined`（视为新增）。
 *
 * 选取顺序即不变量：**id 优先，合成 id 的名称兜底其次**。
 */
export const findIdentityMatch = (
  incoming: RepositoryIdentity,
  candidates: readonly Repository[],
): Repository | undefined => {
  if (candidates.length === 0) return undefined;
  const index = getRepositoryIdentityIndex(candidates);
  if (isValidGitHubRepositoryId(incoming.id)) {
    const idMatch = index.byId.get(incoming.id);
    if (idMatch) return idMatch;
  }
  if (!incoming.full_name) return undefined;
  return index.legacyByLowerName.get(incoming.full_name.toLowerCase())?.[0];
};

/**
 * 为**整批**入参分配本地记录，结果与 `incoming` 一一对齐（`undefined` = 新增）。
 *
 * 两遍分配，第二遍一对一：
 * 1. 先用 id 匹配整批入参，把命中的本地记录全部标记为「已占用」；
 * 2. 再对剩余未匹配入参做名称兜底，跳过已被占用的候选。
 *
 * 为什么必须分两遍：GitHub 允许新仓库复用刚改完名的旧仓库名。若本地是
 * `{ id: 1, full_name: 'owner/old' }`，而本批入参同时包含改名的
 * `{ id: 1, full_name: 'owner/new' }` 与复用旧名的 `{ id: 2, full_name: 'owner/old' }`，
 * 单遍匹配会让两条入参都命中同一条本地记录 → 产出两条 `id: 1` 的记录，
 * 并把旧仓库的 AI 分析与分类复制到新仓库上。分两遍后结果也与入参顺序无关。
 */
export const assignIdentityMatches = (
  incoming: readonly Repository[],
  candidates: readonly Repository[],
): Array<Repository | undefined> => {
  const assignments: Array<Repository | undefined> = new Array(incoming.length).fill(undefined);
  if (incoming.length === 0 || candidates.length === 0) return assignments;

  const index = getRepositoryIdentityIndex(candidates);

  // 已占用的候选记录，按对象引用登记，保证「同一份本地记录只被用一次」。
  const claimed = new Set<Repository>();

  // 第一遍：整批 id 匹配，先把命中的本地记录全部占住。
  incoming.forEach((repo, indexPos) => {
    if (!isValidGitHubRepositoryId(repo.id)) return;
    const match = index.byId.get(repo.id);
    if (!match) return;
    assignments[indexPos] = match;
    claimed.add(match);
  });

  // 第二遍：仅对未匹配入参做名称兜底，跳过已被占用的记录。
  const legacyCursors = new Map<string, number>();
  incoming.forEach((repo, indexPos) => {
    if (assignments[indexPos] || !repo.full_name) return;
    const lowerName = repo.full_name.toLowerCase();
    const legacyCandidates = index.legacyByLowerName.get(lowerName);
    if (!legacyCandidates) return;

    let cursor = legacyCursors.get(lowerName) ?? 0;
    while (cursor < legacyCandidates.length && claimed.has(legacyCandidates[cursor])) {
      cursor += 1;
    }
    if (cursor >= legacyCandidates.length) {
      legacyCursors.set(lowerName, cursor);
      return;
    }

    const match = legacyCandidates[cursor];
    legacyCursors.set(lowerName, cursor + 1);
    assignments[indexPos] = match;
    claimed.add(match);
  });

  return assignments;
};
