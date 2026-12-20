import { describe, expect, it } from 'vitest';
import type { Repository } from '../types';
import {
  SYNTHETIC_REPOSITORY_ID_FLOOR,
  assignIdentityMatches,
  findIdentityMatch,
  getDiscoveryRepoKey,
  getDiscoveryRepoKeys,
  isLegacySyntheticIdRecord,
  isValidGitHubRepositoryId,
  matchesDiscoveryRepoIdentity,
  matchesLegacyNameFallback,
  matchesSameGitHubId,
  normalizeRepositoryFullName,
} from './repositoryIdentity';

const repo = (
  id: number,
  full_name: string,
  overrides: Partial<Repository> = {},
): Repository => ({
  id,
  full_name,
  name: full_name.split('/')[1] ?? 'repo',
  description: null,
  html_url: `https://github.com/${full_name}`,
  stargazers_count: 0,
  forks_count: 0,
  forks: 0,
  language: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  pushed_at: '2026-01-01T00:00:00.000Z',
  owner: { login: 'owner', avatar_url: '' },
  topics: [],
  ...overrides,
});

/** 批量 Star 遗留合成 id 的样例（时间戳型）。 */
const SYNTHETIC_ID = 1_700_000_000_123;

describe('repositoryIdentity helpers', () => {
  it('validates GitHub repository ids', () => {
    expect(isValidGitHubRepositoryId(1)).toBe(true);
    expect(isValidGitHubRepositoryId(987_654_321)).toBe(true);
    expect(isValidGitHubRepositoryId(0)).toBe(false);
    expect(isValidGitHubRepositoryId(-1)).toBe(false);
    expect(isValidGitHubRepositoryId(1.5)).toBe(false);
    expect(isValidGitHubRepositoryId(Number.NaN)).toBe(false);
    expect(isValidGitHubRepositoryId('1')).toBe(false);
    expect(isValidGitHubRepositoryId(undefined)).toBe(false);
  });

  it('separates synthetic ids from real GitHub ids', () => {
    expect(isLegacySyntheticIdRecord({ id: SYNTHETIC_ID })).toBe(true);
    expect(isLegacySyntheticIdRecord({ id: 5 })).toBe(false);
    // 边界：阈值本身视为合成
    expect(isLegacySyntheticIdRecord({ id: SYNTHETIC_REPOSITORY_ID_FLOOR })).toBe(true);
    expect(isLegacySyntheticIdRecord({ id: SYNTHETIC_REPOSITORY_ID_FLOOR - 1 })).toBe(false);
  });

  it('matches identity by id even when the name changed (rename)', () => {
    expect(matchesSameGitHubId(repo(5, 'owner/new'), repo(5, 'owner/old'))).toBe(true);
    expect(matchesSameGitHubId(repo(5, 'owner/old'), repo(999, 'owner/old'))).toBe(false);
    // 入参 id 无效时不按 id 匹配（避免 0/NaN 误命中）
    expect(matchesSameGitHubId(repo(0, 'owner/x'), repo(0, 'owner/x'))).toBe(false);
  });

  it('falls back to name only for legacy synthetic records, case-insensitively', () => {
    const legacy = repo(SYNTHETIC_ID, 'Owner/Legacy');
    expect(matchesLegacyNameFallback(repo(42, 'owner/legacy'), legacy)).toBe(true);
    // 带真实 id 的记录不参与名称兜底（否则复用旧名的新仓库会错误继承）
    expect(matchesLegacyNameFallback(repo(42, 'owner/legacy'), repo(5, 'owner/legacy'))).toBe(false);
    expect(matchesLegacyNameFallback(repo(42, 'owner/other'), legacy)).toBe(false);
    expect(matchesLegacyNameFallback(repo(42, ''), legacy)).toBe(false);
  });

  it('prefers the id match over the name fallback', () => {
    const legacy = repo(SYNTHETIC_ID, 'owner/keep');
    const renamed = repo(42, 'owner/renamed');
    // 入参 id 42 命中 renamed；名称 owner/keep 又命中 legacy ⇒ 必须取 id 命中
    const match = findIdentityMatch(repo(42, 'owner/keep'), [legacy, renamed]);
    expect(match?.id).toBe(42);
  });

  it('returns undefined when nothing matches (new repository)', () => {
    expect(findIdentityMatch(repo(42, 'owner/new'), [repo(5, 'owner/old')])).toBeUndefined();
    expect(findIdentityMatch(repo(42, 'owner/old'), [])).toBeUndefined();
  });

  it('assigns each candidate at most once across a batch', () => {
    const legacy = repo(SYNTHETIC_ID, 'owner/legacy');
    const assignments = assignIdentityMatches(
      [repo(201, 'owner/legacy'), repo(202, 'OWNER/LEGACY')],
      [legacy],
    );
    expect(assignments[0]).toBe(legacy);
    expect(assignments[1]).toBeUndefined();
  });

  it('does not let a renamed repo and a name-reusing repo share one candidate', () => {
    const old = repo(1, 'owner/old');
    const assignments = assignIdentityMatches(
      [repo(1, 'owner/new'), repo(2, 'owner/old')],
      [old],
    );
    // 改名的仓库按 id 认领；复用旧名的是新增
    expect(assignments[0]).toBe(old);
    expect(assignments[1]).toBeUndefined();
  });

  it('is order-independent when resolving name fallbacks', () => {
    const old = repo(1, 'owner/old');
    const forward = assignIdentityMatches([repo(1, 'owner/new'), repo(2, 'owner/old')], [old]);
    const reversed = assignIdentityMatches([repo(2, 'owner/old'), repo(1, 'owner/new')], [old]);
    // 按 id 对齐后结果一致：id 1 认领旧记录，id 2 为新增
    expect(forward[0]).toBe(old);
    expect(forward[1]).toBeUndefined();
    expect(reversed[0]).toBeUndefined();
    expect(reversed[1]).toBe(old);
  });

  it('records real-id candidates so a name-reusing repo never inherits them', () => {
    // 带真实 id 的旧记录（原仓库已改名/删除），其旧名被新仓库复用
    const stale = repo(5, 'owner/old');
    const assignments = assignIdentityMatches([repo(999, 'owner/old')], [stale]);
    expect(assignments[0]).toBeUndefined();
  });

  it('handles empty inputs', () => {
    expect(assignIdentityMatches([], [repo(1, 'owner/x')])).toEqual([]);
    expect(assignIdentityMatches([repo(1, 'owner/x')], [])).toEqual([undefined]);
  });

  it('picks the first candidate in array order when duplicate valid ids exist', () => {
    const first = repo(42, 'owner/first');
    const second = repo(42, 'owner/second');
    const candidates = [first, second];

    expect(findIdentityMatch(repo(42, 'owner/incoming'), candidates)).toBe(first);
    const assignments = assignIdentityMatches([repo(42, 'owner/incoming')], candidates);
    expect(assignments[0]).toBe(first);
  });

  it('resolves multiple legacy synthetic-id candidates with the same lowercased name in array order', () => {
    const firstLegacy = repo(SYNTHETIC_ID, 'Owner/Dup');
    const secondLegacy = repo(SYNTHETIC_ID + 1, 'owner/dup');
    const candidates = [firstLegacy, secondLegacy];

    // findIdentityMatch 取数组顺序第一条
    expect(findIdentityMatch(repo(100, 'OWNER/DUP'), candidates)).toBe(firstLegacy);

    // assignIdentityMatches 依次一对一认领，超出的入参返回 undefined
    const assignments = assignIdentityMatches(
      [repo(101, 'owner/dup'), repo(102, 'OWNER/DUP'), repo(103, 'Owner/Dup')],
      candidates,
    );
    expect(assignments).toEqual([firstLegacy, secondLegacy, undefined]);

    // 若第一遍按合成 id 占用了 firstLegacy，第二遍名称兜底应跳过它并认领 secondLegacy
    const mixedAssignments = assignIdentityMatches(
      [repo(200, 'owner/dup'), repo(SYNTHETIC_ID, 'owner/other-name')],
      candidates,
    );
    expect(mixedAssignments).toEqual([secondLegacy, firstLegacy]);
  });

  it('invalidates cached lookups when given a new candidates array reference', () => {
    const repoA = repo(1, 'owner/a');
    const repoB = repo(2, 'owner/b');
    const legacyC = repo(SYNTHETIC_ID, 'owner/c');

    const snapshot1 = [repoA];
    expect(findIdentityMatch(repo(1, 'owner/a'), snapshot1)).toBe(repoA);
    expect(findIdentityMatch(repo(2, 'owner/b'), snapshot1)).toBeUndefined();
    expect(findIdentityMatch(repo(3, 'owner/c'), snapshot1)).toBeUndefined();

    // 新增条目产生新数组引用，缓存不得返回旧快照的 miss
    const snapshot2 = [...snapshot1, repoB, legacyC];
    expect(findIdentityMatch(repo(2, 'owner/b'), snapshot2)).toBe(repoB);
    expect(findIdentityMatch(repo(3, 'OWNER/C'), snapshot2)).toBe(legacyC);

    // 删除条目产生新数组引用，缓存不得返回已删除的旧记录
    const snapshot3 = snapshot2.filter(item => item.id !== repoA.id);
    expect(findIdentityMatch(repo(1, 'owner/a'), snapshot3)).toBeUndefined();
    expect(findIdentityMatch(repo(2, 'owner/b'), snapshot3)).toBe(repoB);
  });
});

describe('discovery list identity helpers', () => {
  it('normalizes full_name for case-insensitive keys and matching', () => {
    expect(normalizeRepositoryFullName('  Owner/Repo  ')).toBe('owner/repo');
    expect(normalizeRepositoryFullName(undefined)).toBe('');
    expect(normalizeRepositoryFullName(null)).toBe('');
  });

  it('keys rows by normalized full_name, then valid id, then index', () => {
    // 大小写不同的同一仓库必须得到同一个 key（GitHub owner/repo 不区分大小写）
    expect(getDiscoveryRepoKey(repo(0, ' Owner/Repo '))).toBe('owner/repo');
    // fork / 同名不同 owner 必须是不同的 key
    expect(getDiscoveryRepoKey(repo(0, 'fork-owner/repo'))).not.toBe(getDiscoveryRepoKey(repo(0, 'owner/repo')));
    // 缺失 full_name 时回退到有效 id，再回退到索引
    expect(getDiscoveryRepoKey(repo(42, ''))).toBe('42');
    expect(getDiscoveryRepoKey(repo(0, ''), 3)).toBe('idx:3');
  });

  it('gives duplicate full_name rows distinct keys without disturbing unique rows', () => {
    const keys = getDiscoveryRepoKeys([
      repo(0, 'a/x'),
      repo(0, 'A/X'),
      repo(0, 'b/x'),
      repo(0, 'a/x'),
    ]);
    expect(new Set(keys).size).toBe(4);
    expect(keys[0]).toBe('a/x');
    expect(keys[1]).toBe('a/x#1');
    expect(keys[2]).toBe('b/x');
    expect(keys[3]).toBe('a/x#2');
  });

  it('matches by id when both sides have valid ids, otherwise by normalized full_name', () => {
    // 改名不影响：双方真实 id 相同即同一仓库
    expect(matchesDiscoveryRepoIdentity(repo(7, 'old/name'), repo(7, 'new/name'))).toBe(true);
    // 同名但真实 id 不同（旧仓库改名后名字被复用）不能匹配
    expect(matchesDiscoveryRepoIdentity(repo(7, 'x/y'), repo(8, 'x/y'))).toBe(false);
    // 任一方是未补全的 id: 0，按归一化名称匹配
    expect(matchesDiscoveryRepoIdentity(repo(0, 'Owner/Repo'), repo(0, ' owner/repo '))).toBe(true);
    expect(matchesDiscoveryRepoIdentity(repo(9, 'owner/repo'), repo(0, 'Owner/Repo'))).toBe(true);
    expect(matchesDiscoveryRepoIdentity(repo(0, 'a/x'), repo(0, 'b/x'))).toBe(false);
    // 双方都没有名称时不得互相匹配
    expect(matchesDiscoveryRepoIdentity(repo(0, ''), repo(0, ''))).toBe(false);
  });
});
