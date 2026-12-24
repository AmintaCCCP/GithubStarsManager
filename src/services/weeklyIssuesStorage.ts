/**
 * 阮一峰周刊频道持久化层（独立 IndexedDB，仿 discoveryAnalysisStorage）。
 *
 * 发现频道的 discoveryRepos 是会话级数据不持久化，但周刊数据集的构建成本高
 * （首次全量同步要遍历 ruanyf/weekly 的上万个 issue 并批量补全仓库详情），
 * 所以落在这里跨会话复用，refreshChannel 只做增量同步。
 */

import type { GitHubRepoDetailRead } from './githubApi';
import { canUseIndexedDB, createIndexedDbClient } from './indexedDbClient';
import { scopedKey } from './profileStorage';

/** 命中"开源"标题且正文含仓库链接的投稿 issue（正文缓存供"查看原贴"离线渲染）。 */
export interface WeeklyStoredIssue {
  number: number;
  title: string;
  body: string | null;
  labels: string[];
  state: 'open' | 'closed';
  createdAt: string;
  updatedAt: string;
  htmlUrl: string;
  /** 正文中提取到的仓库 full_name（小写键，对应 repos store） */
  repoFullNames: string[];
}

/**
 * 投稿涉及的 GitHub 仓库（按 full_name 小写去重，一仓库一条）。
 * detail 为 null 且 lastFetchedAt 非空表示仓库不可用（删除/私有），到期重试。
 */
export interface WeeklyStoredRepo {
  /** 展示用 full_name（来自投稿链接或 API 返回的 canonical 大小写） */
  fullName: string;
  detail: GitHubRepoDetailRead | null;
  lastFetchedAt: string;
  /** 原贴 = 投稿时间最新的 issue */
  sourceIssueNumber: number;
  issueLabels: string[];
  issueCreatedAt: string;
}

export interface WeeklySyncMeta {
  lastSyncedAt: string | null;
  /** 深度分页游标：全量（无 since）updated 倒序遍历已消费到的下一页（1 起） */
  deepNextPage: number;
  /** 全量历史是否已取尽（深度遍历遇到不足一页/空页） */
  historyComplete: boolean;
}

const DEFAULT_META: WeeklySyncMeta = {
  lastSyncedAt: null,
  deepNextPage: 1,
  historyComplete: false,
};

const normalizeMeta = (meta: WeeklySyncMeta | null | undefined): WeeklySyncMeta => ({
  lastSyncedAt: meta?.lastSyncedAt ?? null,
  deepNextPage:
    typeof meta?.deepNextPage === 'number' &&
    Number.isFinite(meta.deepNextPage) &&
    meta.deepNextPage >= 1
      ? Math.floor(meta.deepNextPage)
      : 1,
  historyComplete: meta?.historyComplete === true,
});

// Same name as before for the default profile; suffixed per profile otherwise.
const DB_NAME = scopedKey('github-stars-weekly');
const DB_VERSION = 1;
const ISSUES_STORE = 'issues';
const REPOS_STORE = 'repos';
const META_STORE = 'meta';

const dbClient = createIndexedDbClient({
  dbName: DB_NAME,
  version: DB_VERSION,
  stores: [ISSUES_STORE, REPOS_STORE, META_STORE],
  timeoutLabel: 'weeklyIssuesStorage',
});

export const weeklyIssuesStorage = {
  /** 批量 upsert issue（键为 issue number）。写失败不抛出（不影响同步流程）。 */
  async saveIssues(issues: WeeklyStoredIssue[]): Promise<void> {
    if (issues.length === 0) return;
    try {
      await dbClient.runWriteTx(ISSUES_STORE, 15_000, (store) => {
        for (const issue of issues) store.put(issue, issue.number);
      });
    } catch (e) {
      console.warn('[weeklyIssuesStorage] saveIssues failed:', e);
    }
  },

  /**
   * 读取失败向上抛出（不返回半量快照）：调用方会把它当作权威内存状态，
   * 缺失的键会让已知条目被当作新条目重建，进而用空详情覆盖已落盘数据。
   */
  async getAllIssues(): Promise<Map<number, WeeklyStoredIssue>> {
    const result = new Map<number, WeeklyStoredIssue>();
    if (!canUseIndexedDB()) return result;
    await dbClient.runCursorTx(ISSUES_STORE, 20_000, (value) => {
      const issue = value as WeeklyStoredIssue;
      if (issue && typeof issue.number === 'number') result.set(issue.number, issue);
    });
    return result;
  },

  async getIssue(issueNumber: number): Promise<WeeklyStoredIssue | null> {
    if (!canUseIndexedDB()) return null;
    try {
      const issue = await dbClient.withTimeout(
        dbClient.runGetTx<WeeklyStoredIssue>(ISSUES_STORE, 5000, issueNumber),
        6000,
      );
      return issue ?? null;
    } catch (e) {
      console.warn('[weeklyIssuesStorage] getIssue failed:', e);
      return null;
    }
  },

  /** 批量 upsert 仓库（键为 full_name 小写）。写失败不抛出（不影响同步流程）。 */
  async saveRepos(repos: WeeklyStoredRepo[]): Promise<void> {
    if (repos.length === 0) return;
    try {
      await dbClient.runWriteTx(REPOS_STORE, 15_000, (store) => {
        for (const repo of repos) store.put(repo, repo.fullName.toLowerCase());
      });
    } catch (e) {
      console.warn('[weeklyIssuesStorage] saveRepos failed:', e);
    }
  },

  /** 读取失败向上抛出（同 getAllIssues：不返回半量快照）。 */
  async getAllRepos(): Promise<Map<string, WeeklyStoredRepo>> {
    const result = new Map<string, WeeklyStoredRepo>();
    if (!canUseIndexedDB()) return result;
    await dbClient.runCursorTx(REPOS_STORE, 15_000, (value, key) => {
      const repo = value as WeeklyStoredRepo;
      if (repo && typeof repo.fullName === 'string') result.set(String(key), repo);
    });
    return result;
  },

  async getSyncMeta(): Promise<WeeklySyncMeta> {
    if (!canUseIndexedDB()) return { ...DEFAULT_META };
    try {
      const meta = await dbClient.withTimeout(
        dbClient.runGetTx<WeeklySyncMeta>(META_STORE, 5000, 'sync'),
        6000,
      );
      return normalizeMeta(meta);
    } catch (e) {
      console.warn('[weeklyIssuesStorage] getSyncMeta failed:', e);
      return { ...DEFAULT_META };
    }
  },

  async saveSyncMeta(meta: WeeklySyncMeta): Promise<void> {
    try {
      await dbClient.runWriteTx(META_STORE, 5000, (store) => {
        store.put(meta, 'sync');
      });
    } catch (e) {
      console.warn('[weeklyIssuesStorage] saveSyncMeta failed:', e);
    }
  },

  /**
   * 遍历分页的原子落盘：issues + repos + meta（deepNextPage/historyComplete）
   * 在同一个跨 store 读写事务中写入，任一失败整体回滚并抛出——调用方据此
   * 不推进内存游标，下轮同步会重新拉取该页，避免 historyComplete 跳过未
   * 持久化的数据。
   */
  async saveWalkPage(payload: {
    issues: WeeklyStoredIssue[];
    repos: WeeklyStoredRepo[];
    meta: WeeklySyncMeta;
  }): Promise<void> {
    await dbClient.runWriteTx([ISSUES_STORE, REPOS_STORE, META_STORE], 15_000, (tx) => {
      const issueStore = tx.objectStore(ISSUES_STORE);
      for (const issue of payload.issues) issueStore.put(issue, issue.number);
      const repoStore = tx.objectStore(REPOS_STORE);
      for (const repo of payload.repos) repoStore.put(repo, repo.fullName.toLowerCase());
      tx.objectStore(META_STORE).put(payload.meta, 'sync');
    });
  },

  /**
   * 清空全部周刊数据（设置页"删除发现页缓存/删除全部数据"调用）。
   * 错误向上抛出（调用方据此决定是否提示成功）；先清 meta：即使后续
   * store 清理失败，同步水位已移除，下次同步退化为全量重扫可自愈。
   */
  async clearAll(): Promise<void> {
    if (!canUseIndexedDB()) return;
    await dbClient.runWriteTx(META_STORE, 5000, (store) => store.clear());
    await dbClient.runWriteTx(ISSUES_STORE, 15_000, (store) => store.clear());
    await dbClient.runWriteTx(REPOS_STORE, 15_000, (store) => store.clear());
  },
};
