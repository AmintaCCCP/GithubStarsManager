import { describe, expect, it, vi } from 'vitest';
import { beforeEach } from 'vitest';
import type { Category, Repository } from '../../types';
import { defaultCategories, initialSearchFilters } from '../schema';
import { createRepositorySlice } from './repositorySlice';
import { logger } from '../../services/logger';
import { GITHUB_LISTS_MAX_COUNT, GITHUB_LISTS_NAME_MAX_LENGTH } from '../helpers/listsPushPlan';

vi.mock('../../services/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), errorFromError: vi.fn() },
}));

interface HarnessState {
  listsPush: {
    isRunning: boolean;
    total: number;
    done: number;
    currentLabel: string | null;
    message: string | null;
    error: string | null;
  };
  categoryListIdMap: Record<string, string>;
  [key: string]: unknown;
}

type MockListsApi = {
  getUserLists: ReturnType<typeof vi.fn>;
  createUserList: ReturnType<typeof vi.fn>;
  updateUserList: ReturnType<typeof vi.fn>;
  updateUserListsForItem: ReturnType<typeof vi.fn>;
  resolveRepositoryNodeIds: ReturnType<typeof vi.fn>;
};

function makeRepo(overrides: Partial<Repository> = {}): Repository {
  return {
    id: 1,
    name: 'my-cli-app',
    full_name: 'owner/my-cli-app',
    description: null,
    html_url: 'https://github.com/owner/my-cli-app',
    stargazers_count: 1,
    forks_count: 0,
    forks: 0,
    language: null,
    created_at: '2024-01-01T00:00:00Z',
    updated_at: '2024-01-01T00:00:00Z',
    pushed_at: '2024-01-01T00:00:00Z',
    owner: { login: 'owner', avatar_url: '' },
    topics: ['cli'],
    ...overrides,
  };
}

/**
 * 最小化 slice 测试装置：仅提供 pushCategoriesToLists 读取/写入的状态字段。
 * 仓库 my-cli-app（topics: ['cli']）经 devtools 分类关键词 'cli' 命中，
 * 使推送流程完整走到最终 set()，从而可断言 categoryListIdMap 的持久化。
 */
function makeSliceHarness(options: {
  currentLists: Array<{ id: string; name: string; items: string[] }>;
  categoryListIdMap?: Record<string, string>;
  repositories?: Repository[];
  customCategories?: Category[];
  nodeIdMap?: Map<string, string>;
  hiddenDefaultCategoryIds?: string[];
}) {
  const state: HarnessState = {
    listsPush: {
      isRunning: false,
      total: 0,
      done: 0,
      currentLabel: null,
      message: null,
      error: null,
    },
    githubToken: 'token',
    user: { login: 'octocat' },
    repositories: options.repositories ?? [makeRepo()],
    customCategories: options.customCategories ?? [],
    language: 'en',
    hiddenDefaultCategoryIds:
      options.hiddenDefaultCategoryIds ??
      defaultCategories.filter((c) => c.id !== 'devtools').map((c) => c.id),
    defaultCategoryOverrides: {},
    categoryListIdMap: options.categoryListIdMap ?? {},
  };
  const set = (partial: unknown) => {
    const next =
      typeof partial === 'function'
        ? (partial as (s: HarnessState) => Partial<HarnessState>)(state)
        : partial;
    Object.assign(state, next);
  };
  const get = () => state;
  const api: MockListsApi = {
    getUserLists: vi.fn().mockResolvedValue(options.currentLists),
    createUserList: vi.fn().mockResolvedValue('L_new'),
    updateUserList: vi.fn().mockResolvedValue(undefined),
    updateUserListsForItem: vi.fn().mockResolvedValue(undefined),
    resolveRepositoryNodeIds: vi.fn().mockResolvedValue(options.nodeIdMap ?? new Map()),
  };
  const slice = createRepositorySlice(set as never, get as never);
  const push = (categoryIds?: string[]) => slice.pushCategoriesToLists(api as never, categoryIds);
  return { push, api, state };
}

describe('pushCategoriesToLists 语言切换自动重命名', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('persistedId 映射的中文 list 在英文语言下被重命名为分类名，不新建 list', async () => {
    const { push, api, state } = makeSliceHarness({
      currentLists: [{ id: 'L_zh', name: '开发工具', items: [] }],
      categoryListIdMap: { devtools: 'L_zh' },
    });

    await push();

    expect(api.updateUserList).toHaveBeenCalledTimes(1);
    expect(api.updateUserList).toHaveBeenCalledWith('L_zh', 'Development Tools');
    expect(api.createUserList).not.toHaveBeenCalled();
    expect(state.categoryListIdMap.devtools).toBe('L_zh');
    expect(state.listsPush.error).toBeNull();
  });

  it('无映射时按名称变体匹配既有中文 list：重命名并写入映射', async () => {
    const { push, api, state } = makeSliceHarness({
      currentLists: [{ id: 'L_legacy', name: '开发工具', items: [] }],
    });

    await push();

    expect(api.updateUserList).toHaveBeenCalledWith('L_legacy', 'Development Tools');
    expect(api.createUserList).not.toHaveBeenCalled();
    expect(state.categoryListIdMap.devtools).toBe('L_legacy');
  });

  it('list 名称已与分类名一致时不调用 updateUserList', async () => {
    const { push, api } = makeSliceHarness({
      currentLists: [{ id: 'L_en', name: 'Development Tools', items: [] }],
      categoryListIdMap: { devtools: 'L_en' },
    });

    await push();

    expect(api.updateUserList).not.toHaveBeenCalled();
    expect(api.createUserList).not.toHaveBeenCalled();
  });

  it('重命名失败时保留映射并继续推送（best-effort，下轮重试）', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { push, api, state } = makeSliceHarness({
      currentLists: [{ id: 'L_zh', name: '开发工具', items: [] }],
      categoryListIdMap: { devtools: 'L_zh' },
    });
    api.updateUserList.mockRejectedValue(new Error('network down'));

    await expect(push()).resolves.toBeUndefined();

    expect(api.createUserList).not.toHaveBeenCalled();
    expect(state.categoryListIdMap.devtools).toBe('L_zh');
    expect(state.listsPush.error).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(
      'githubLists',
      'Some lists failed to rename, will retry next push',
      { failures: ['开发工具 -> Development Tools'] },
    );
    warnSpy.mockRestore();
  });

  it('新建 list 使用当前语言的分类名（而非规范中文名）', async () => {
    const { push, api, state } = makeSliceHarness({
      currentLists: [],
    });

    await push();

    expect(api.createUserList).toHaveBeenCalledWith('Development Tools', true);
    expect(state.categoryListIdMap.devtools).toBe('L_new');
  });
});

describe('similar repository view sorting', () => {
  it('preserves the user sort while clearing filters when entering and exiting similar view', () => {
    const state: Record<string, unknown> = {
      searchFilters: {
        ...initialSearchFilters,
        query: 'react',
        languages: ['TypeScript'],
        sortBy: 'updated',
        sortOrder: 'asc',
      },
      searchResults: [makeRepo({ id: 2 })],
      similarView: null,
    };
    const set = (partial: unknown) => {
      const next =
        typeof partial === 'function'
          ? (partial as (current: Record<string, unknown>) => Record<string, unknown>)(state)
          : (partial as Record<string, unknown>);
      Object.assign(state, next);
    };
    const slice = createRepositorySlice(set as never, (() => state) as never);

    slice.enterSimilarView([makeRepo()], makeRepo());

    expect(state.searchFilters).toMatchObject({
      query: '',
      languages: [],
      sortBy: 'updated',
      sortOrder: 'asc',
    });

    slice.exitSimilarView();

    expect(state.searchFilters).toMatchObject({
      sortBy: 'updated',
      sortOrder: 'asc',
    });
  });

  it('transitions loading -> ready/error and ignores stale requestId after reset or superseding search', () => {
    const initialRepo = makeRepo({ id: 2, name: 'initial', full_name: 'owner/initial' });
    const anchorA = makeRepo({ id: 10, name: 'anchor-a', full_name: 'owner/anchor-a' });
    const anchorB = makeRepo({ id: 11, name: 'anchor-b', full_name: 'owner/anchor-b' });
    const peerA = makeRepo({ id: 20, name: 'peer-a', full_name: 'owner/peer-a' });
    const peerB = makeRepo({ id: 21, name: 'peer-b', full_name: 'owner/peer-b' });
    const state: Record<string, unknown> = {
      repositories: [initialRepo, anchorA, anchorB, peerA, peerB],
      searchFilters: { ...initialSearchFilters, query: 'keep-me' },
      searchResults: [initialRepo],
      similarView: null,
    };
    const set = (partial: unknown) => {
      const next =
        typeof partial === 'function'
          ? (partial as (current: Record<string, unknown>) => Record<string, unknown>)(state)
          : (partial as Record<string, unknown>);
      Object.assign(state, next);
    };
    const slice = createRepositorySlice(set as never, (() => state) as never);

    // 1. startSimilarView immediately activates loading state with original snapshot
    slice.startSimilarView(anchorA, 'req-1');
    expect(state.similarView).toMatchObject({
      active: true,
      status: 'loading',
      requestId: 'req-1',
      anchorRepoFullName: 'owner/anchor-a',
      similarResults: [],
      error: null,
      originalSearchResults: [initialRepo],
    });

    // 2. A newer search supersedes req-1 and preserves original snapshot
    slice.startSimilarView(anchorB, 'req-2');
    expect(state.similarView).toMatchObject({
      status: 'loading',
      requestId: 'req-2',
      anchorRepoFullName: 'owner/anchor-b',
      originalSearchResults: [initialRepo],
    });

    // 3. Stale req-1 completion & error are both ignored
    slice.enterSimilarView([peerA], anchorA, 'req-1');
    slice.failSimilarView('stale error', 'req-1');
    expect(state.similarView).toMatchObject({
      status: 'loading',
      requestId: 'req-2',
      similarResults: [],
      error: null,
    });

    // 4. Matching req-2 failure transitions to error state
    slice.failSimilarView('Worker unavailable', 'req-2');
    expect(state.similarView).toMatchObject({
      status: 'error',
      requestId: 'req-2',
      error: 'Worker unavailable',
      similarResults: [],
    });

    // 5. Reset restores original search state and ignores any late completion
    slice.resetSimilarView();
    expect(state.similarView).toBeNull();
    expect(state.searchResults).toEqual([initialRepo]);
    expect((state.searchFilters as { query: string }).query).toBe('keep-me');

    slice.enterSimilarView([peerB], anchorB, 'req-2');
    expect(state.similarView).toBeNull();
  });

  it('restores a captured similar view snapshot reconciled with current repositories', () => {
    const staleAnchor = makeRepo({ id: 10, name: 'anchor-old', full_name: 'owner/anchor' });
    const currentAnchor = makeRepo({ id: 10, name: 'anchor-new', full_name: 'owner/anchor' });
    const stalePeer = makeRepo({ id: 20, name: 'peer-old', full_name: 'owner/peer' });
    const currentPeer = makeRepo({ id: 20, name: 'peer-new', full_name: 'owner/peer' });
    const deletedPeer = makeRepo({ id: 21, name: 'gone', full_name: 'owner/gone' });
    const state: Record<string, unknown> = {
      repositories: [currentAnchor, currentPeer],
      similarView: null,
    };
    const set = (partial: unknown) => {
      const next =
        typeof partial === 'function'
          ? (partial as (current: Record<string, unknown>) => Record<string, unknown>)(state)
          : (partial as Record<string, unknown>);
      Object.assign(state, next);
    };
    const slice = createRepositorySlice(set as never, (() => state) as never);

    slice.restoreSimilarView({
      active: true,
      status: 'ready',
      anchorRepo: staleAnchor,
      anchorRepoFullName: 'owner/anchor',
      anchorRepoName: 'anchor',
      similarResults: [stalePeer, deletedPeer],
      originalSearchResults: [stalePeer, deletedPeer],
      originalSearchFilters: { ...initialSearchFilters },
    });

    expect(state.similarView).toMatchObject({
      active: true,
      anchorRepo: currentAnchor,
      anchorRepoName: 'anchor',
      similarResults: [currentPeer],
      originalSearchResults: [currentPeer],
    });

    slice.restoreSimilarView(null);
    expect(state.similarView).toBeNull();
  });
});

describe('pushCategoriesToLists GitHub Lists 硬限制预校验', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('分类名称超过 32 字符时中止推送、零写入，并在错误中列出该名称', async () => {
    const longName = 'x'.repeat(GITHUB_LISTS_NAME_MAX_LENGTH + 1);
    const { push, api, state } = makeSliceHarness({
      currentLists: [],
      customCategories: [{ id: 'custom-long', name: longName, icon: '📦', keywords: [] }],
    });

    await push();

    expect(api.createUserList).not.toHaveBeenCalled();
    expect(api.updateUserList).not.toHaveBeenCalled();
    expect(api.updateUserListsForItem).not.toHaveBeenCalled();
    expect(state.listsPush.error).toContain(longName);
    expect(state.listsPush.error).toContain(String(GITHUB_LISTS_NAME_MAX_LENGTH));
  });

  it('远端已有 32 个 list 且还需新建时中止推送（数量上限）', async () => {
    const currentLists = Array.from({ length: GITHUB_LISTS_MAX_COUNT }, (_, i) => ({
      id: `L_${i}`,
      name: `Unrelated List ${i}`,
      items: [] as string[],
    }));
    const { push, api, state } = makeSliceHarness({ currentLists });

    await push();

    expect(api.createUserList).not.toHaveBeenCalled();
    expect(api.updateUserListsForItem).not.toHaveBeenCalled();
    expect(state.listsPush.error).not.toBeNull();
  });

  it('远端已有 32 个 list 但分类全部可复用时正常推送（复用不占额度）', async () => {
    const currentLists = [
      ...Array.from({ length: GITHUB_LISTS_MAX_COUNT - 1 }, (_, i) => ({
        id: `L_${i}`,
        name: `Unrelated List ${i}`,
        items: [] as string[],
      })),
      { id: 'L_devtools', name: 'Development Tools', items: [] },
    ];
    const { push, api, state } = makeSliceHarness({
      currentLists,
      categoryListIdMap: { devtools: 'L_devtools' },
    });

    await push();

    expect(api.createUserList).not.toHaveBeenCalled();
    expect(state.listsPush.error).toBeNull();
  });
});

describe('pushCategoriesToLists 隐藏分类不参与回写', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('隐藏分类既有映射原样保留，不做改名/新建', async () => {
    const { push, api, state } = makeSliceHarness({
      currentLists: [{ id: 'L_web', name: 'Web应用', items: [] }],
      categoryListIdMap: { web: 'L_web' },
    });

    await push();

    expect(api.updateUserList).not.toHaveBeenCalled();
    expect(api.createUserList).toHaveBeenCalledWith('Development Tools', true);
    expect(state.categoryListIdMap.web).toBe('L_web');
  });

  it('仓库在隐藏分类 list 中的既有成员关系不被移除（保留为非托管成员）', async () => {
    const { push, api } = makeSliceHarness({
      currentLists: [{ id: 'L_web', name: 'Web应用', items: ['owner/my-cli-app'] }],
      categoryListIdMap: { web: 'L_web' },
      nodeIdMap: new Map([['owner/my-cli-app', 'node_1']]),
    });

    await push();

    // 仓库加入 devtools list 的同时，保留其在隐藏分类 list（L_web）中的成员关系
    expect(api.updateUserListsForItem).toHaveBeenCalledWith('node_1', ['L_web', 'L_new']);
  });
});

describe('pushCategoriesToLists 仅推送选中分类', () => {
  const alpha: Category = {
    id: 'custom-alpha',
    name: 'Alpha',
    icon: '📁',
    keywords: ['alpha'],
    isCustom: true,
  };

  const thingRepo = (topics: string[]) =>
    makeRepo({
      name: 'thing',
      full_name: 'owner/thing',
      html_url: 'https://github.com/owner/thing',
      topics,
    });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('只为选中分类新建 list，并保留仓库在未选中托管 list 中的成员关系', async () => {
    const { push, api, state } = makeSliceHarness({
      currentLists: [{ id: 'L_dev', name: 'Development Tools', items: ['owner/thing'] }],
      categoryListIdMap: { devtools: 'L_dev' },
      customCategories: [alpha],
      repositories: [thingRepo(['alpha'])],
      nodeIdMap: new Map([['owner/thing', 'node_1']]),
    });

    await push(['custom-alpha']);

    expect(api.createUserList).toHaveBeenCalledTimes(1);
    expect(api.createUserList).toHaveBeenCalledWith('Alpha', true);
    expect(api.updateUserList).not.toHaveBeenCalled();
    expect(api.updateUserListsForItem).toHaveBeenCalledWith('node_1', ['L_dev', 'L_new']);
    expect(state.categoryListIdMap).toEqual({ devtools: 'L_dev', 'custom-alpha': 'L_new' });
    expect(state.listsPush.error).toBeNull();
  });

  it('过期成员清理仅作用于选中分类的 list', async () => {
    const { push, api } = makeSliceHarness({
      currentLists: [
        { id: 'L_dev', name: 'Development Tools', items: ['owner/thing'] },
        { id: 'L_alpha', name: 'Alpha', items: ['owner/thing'] },
      ],
      categoryListIdMap: { devtools: 'L_dev', 'custom-alpha': 'L_alpha' },
      customCategories: [alpha],
      repositories: [thingRepo([])],
      nodeIdMap: new Map([['owner/thing', 'node_1']]),
    });

    await push(['custom-alpha']);

    expect(api.updateUserListsForItem).toHaveBeenCalledTimes(1);
    expect(api.updateUserListsForItem).toHaveBeenCalledWith('node_1', ['L_dev']);
  });

  it('选中分类与未选分类共享同一 list 时，共享 list 的成员关系不被清理', async () => {
    // 历史映射重叠：devtools（未选）与 custom-alpha（选中）指向同一个 list。
    // thing 仅因 devtools 而在 L_shared 中，不命中选中的 alpha，
    // 若共享 list 被当作选中分类的托管 list 清空，thing 的成员关系会被误删。
    const { push, api, state } = makeSliceHarness({
      currentLists: [{ id: 'L_shared', name: 'Alpha', items: ['owner/thing'] }],
      categoryListIdMap: { devtools: 'L_shared', 'custom-alpha': 'L_shared' },
      customCategories: [alpha],
      repositories: [thingRepo([])],
      nodeIdMap: new Map([['owner/thing', 'node_1']]),
    });

    await push(['custom-alpha']);

    expect(api.updateUserListsForItem).not.toHaveBeenCalled();
    expect(api.updateUserList).not.toHaveBeenCalled();
    expect(api.createUserList).not.toHaveBeenCalled();
    expect(state.listsPush.error).toBeNull();
  });

  it.each([
    ['空数组', [] as string[]],
    ['未知/隐藏分类 id', ['missing', 'web']],
  ])('选中集合为%s时报错且不发起任何请求', async (_label, ids) => {
    const { push, api, state } = makeSliceHarness({ currentLists: [] });

    await push(ids);

    expect(api.getUserLists).not.toHaveBeenCalled();
    expect(state.listsPush.isRunning).toBe(false);
    expect(state.listsPush.error).toBe('No categories selected to push');
  });
});

describe('pushCategoriesToLists 预 diff 与受控并发写入', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('成员关系无变更时跳过 resolveRepositoryNodeIds 与 updateUserListsForItem，但持久化 categoryListIdMap 并报告 0 更新', async () => {
    const repos = Array.from({ length: 5 }, (_, i) =>
      makeRepo({ id: i + 1, name: `cli-${i}`, full_name: `owner/cli-${i}` }),
    );
    const { push, api, state } = makeSliceHarness({
      // 通过名称匹配既有 list，验证即使无成员变更也会持久化新写入的 categoryListIdMap
      currentLists: [
        { id: 'L_dev', name: 'Development Tools', items: repos.map((r) => r.full_name) },
      ],
      repositories: repos,
    });

    await push();

    expect(api.resolveRepositoryNodeIds).not.toHaveBeenCalled();
    expect(api.updateUserListsForItem).not.toHaveBeenCalled();
    expect(state.listsPush.isRunning).toBe(false);
    expect(state.listsPush.error).toBeNull();
    expect(state.listsPush.message).toContain('0');
    expect(state.categoryListIdMap).toEqual({ devtools: 'L_dev' });
  });

  it('2500 个命中仓库中仅 1 个变更时，只解析该 1 个仓库的 node id 并执行 1 次写入', async () => {
    const repos = Array.from({ length: 2500 }, (_, i) =>
      makeRepo({ id: i + 1, name: `cli-${i}`, full_name: `owner/cli-${i}` }),
    );
    const unchangedItems = repos.slice(0, 2499).map((r) => r.full_name);
    const { push, api, state } = makeSliceHarness({
      currentLists: [{ id: 'L_dev', name: 'Development Tools', items: unchangedItems }],
      categoryListIdMap: { devtools: 'L_dev' },
      repositories: repos,
      nodeIdMap: new Map([['owner/cli-2499', 'node_2499']]),
    });

    await push();

    expect(api.resolveRepositoryNodeIds).toHaveBeenCalledTimes(1);
    expect(api.resolveRepositoryNodeIds).toHaveBeenCalledWith([
      { owner: 'owner', name: 'cli-2499' },
    ]);
    expect(api.updateUserListsForItem).toHaveBeenCalledTimes(1);
    expect(api.updateUserListsForItem).toHaveBeenCalledWith('node_2499', ['L_dev']);
    expect(state.listsPush.isRunning).toBe(false);
    expect(state.listsPush.error).toBeNull();
    expect(state.listsPush.total).toBe(1);
    expect(state.listsPush.done).toBe(1);
  });

  it('并发执行 updateUserListsForItem 时峰值并发 > 1 且 <= 3，进度单调递增并跳过缺失 nodeId 的仓库', async () => {
    const repos = Array.from({ length: 10 }, (_, i) =>
      makeRepo({ id: i + 1, name: `cli-${i}`, full_name: `owner/cli-${i}` }),
    );
    // 省略 cli-9 的 nodeId，验证 skipped 不计入 updatedCount 但计入 done
    const nodeIdMap = new Map(
      repos.slice(0, 9).map((r, i) => [r.full_name.toLowerCase(), `node_${i}`]),
    );

    const state: HarnessState = {
      listsPush: {
        isRunning: false,
        total: 0,
        done: 0,
        currentLabel: null,
        message: null,
        error: null,
      },
      githubToken: 'token',
      user: { login: 'octocat' },
      repositories: repos,
      customCategories: [],
      language: 'en',
      hiddenDefaultCategoryIds: defaultCategories
        .filter((c) => c.id !== 'devtools')
        .map((c) => c.id),
      defaultCategoryOverrides: {},
      categoryListIdMap: { devtools: 'L_dev' },
    };

    const doneSnapshots: number[] = [];
    const set = (partial: unknown) => {
      const next =
        typeof partial === 'function'
          ? (partial as (s: HarnessState) => Partial<HarnessState>)(state)
          : (partial as Partial<HarnessState>);
      Object.assign(state, next);
      if (next.listsPush && next.listsPush.isRunning && next.listsPush.total > 0) {
        doneSnapshots.push(next.listsPush.done);
      }
    };
    const get = () => state;

    let inFlight = 0;
    let peakInFlight = 0;
    const api: MockListsApi = {
      getUserLists: vi
        .fn()
        .mockResolvedValue([{ id: 'L_dev', name: 'Development Tools', items: [] }]),
      createUserList: vi.fn().mockResolvedValue('L_new'),
      updateUserList: vi.fn().mockResolvedValue(undefined),
      resolveRepositoryNodeIds: vi.fn().mockResolvedValue(nodeIdMap),
      updateUserListsForItem: vi.fn().mockImplementation(async () => {
        inFlight++;
        peakInFlight = Math.max(peakInFlight, inFlight);
        try {
          await new Promise((resolve) => setTimeout(resolve, 15));
        } finally {
          inFlight--;
        }
      }),
    };

    const slice = createRepositorySlice(set as never, get as never);
    await slice.pushCategoriesToLists(api as never);

    expect(peakInFlight).toBeGreaterThan(1);
    expect(peakInFlight).toBeLessThanOrEqual(3);
    expect(api.updateUserListsForItem).toHaveBeenCalledTimes(9);
    // 进度从 0 单调递增到 10
    expect(doneSnapshots).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(state.listsPush.isRunning).toBe(false);
    expect(state.listsPush.error).toBeNull();
    expect(state.listsPush.total).toBe(10);
    expect(state.listsPush.done).toBe(10);
    expect(state.listsPush.message).toContain('9');
  });

  it('并发写入任一任务失败时传播错误、重置 isRunning 为 false，且在途任务完成不会覆盖错误状态', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const repos = Array.from({ length: 6 }, (_, i) =>
      makeRepo({ id: i + 1, name: `cli-${i}`, full_name: `owner/cli-${i}` }),
    );
    const nodeIdMap = new Map(repos.map((r, i) => [r.full_name.toLowerCase(), `node_${i}`]));
    const { push, api, state } = makeSliceHarness({
      currentLists: [{ id: 'L_dev', name: 'Development Tools', items: [] }],
      categoryListIdMap: { devtools: 'L_dev' },
      repositories: repos,
      nodeIdMap,
    });

    let resolveSibling!: () => void;
    const siblingDeferred = new Promise<void>((resolve) => {
      resolveSibling = resolve;
    });

    api.updateUserListsForItem.mockImplementation(async (itemId: string) => {
      if (itemId === 'node_0') {
        await new Promise((resolve) => setTimeout(resolve, 5));
        throw new Error('boom mutation failure');
      }
      await siblingDeferred;
    });

    const pushPromise = push();
    // 等 node_0 的失败发生，此时仍有兄弟任务在途：整体仍应保持 isRunning，不能提前放行重入
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(state.listsPush.isRunning).toBe(true);

    // 在途兄弟任务随后 resolve（mapPool 需等其结束后再抛出错误），且不应覆盖错误状态
    resolveSibling();
    await pushPromise;

    expect(state.listsPush.isRunning).toBe(false);
    expect(state.listsPush.error).toContain('boom mutation failure');
    errorSpy.mockRestore();
  });
});

describe('batched repository slice mutations', () => {
  it('updateRepositoriesMetadata preserves unchanged searchResults and similarView references', () => {
    const repo1 = makeRepo({ id: 1, name: 'one', full_name: 'owner/one' });
    const repo2 = makeRepo({ id: 2, name: 'two', full_name: 'owner/two' });
    const searchResults = [repo2];
    const similarResults = [repo2];
    const similarView = {
      active: true,
      anchorRepoFullName: 'owner/anchor',
      anchorRepoName: 'anchor',
      similarResults,
      originalSearchResults: searchResults,
      originalSearchFilters: initialSearchFilters,
    };

    const state: Record<string, unknown> = {
      repositories: [repo1, repo2],
      searchResults,
      similarView,
    };
    const set = (partial: unknown) => {
      const next =
        typeof partial === 'function'
          ? (partial as (current: Record<string, unknown>) => Record<string, unknown>)(state)
          : (partial as Record<string, unknown>);
      if (next !== state) {
        Object.assign(state, next);
      }
    };
    const slice = createRepositorySlice(set as never, (() => state) as never);

    slice.updateRepositoriesMetadata([{ id: 1, patch: { custom_category: 'Tools' } }]);

    expect((state.repositories as Repository[])[0].custom_category).toBe('Tools');
    expect(state.searchResults).toBe(searchResults);
    expect(state.similarView).toBe(similarView);
    expect((state.similarView as typeof similarView).similarResults).toBe(similarResults);
  });

  it('deleteRepositories filters all slices in one pass and is a no-op for empty input', () => {
    const repo1 = makeRepo({ id: 1, name: 'one', full_name: 'owner/one' });
    const repo2 = makeRepo({ id: 2, name: 'two', full_name: 'owner/two' });
    const repo3 = makeRepo({ id: 3, name: 'three', full_name: 'owner/three' });
    const release1 = { id: 101, repository: { id: 1, full_name: 'owner/one', name: 'one' } };
    const release2 = { id: 102, repository: { id: 2, full_name: 'owner/two', name: 'two' } };
    const release3 = { id: 103, repository: { id: 3, full_name: 'owner/three', name: 'three' } };

    const state: Record<string, unknown> = {
      repositories: [repo1, repo2, repo3],
      searchResults: [repo1, repo3],
      similarView: {
        active: true,
        anchorRepoFullName: 'owner/anchor',
        anchorRepoName: 'anchor',
        similarResults: [repo2, repo3],
        originalSearchResults: [repo1, repo3],
        originalSearchFilters: initialSearchFilters,
      },
      releases: [release1, release2, release3],
      releaseSubscriptions: new Set([1, 2, 3]),
      readReleases: new Set([101, 102, 103]),
    };

    let transitions = 0;
    const set = (partial: unknown) => {
      const next =
        typeof partial === 'function'
          ? (partial as (current: Record<string, unknown>) => Record<string, unknown>)(state)
          : (partial as Record<string, unknown>);
      if (next !== state) {
        transitions++;
        Object.assign(state, next);
      }
    };
    const slice = createRepositorySlice(set as never, (() => state) as never);

    slice.deleteRepositories([]);
    expect(transitions).toBe(0);

    slice.deleteRepositories([1, 2]);
    expect(transitions).toBe(1);
    expect((state.repositories as Repository[]).map((r) => r.id)).toEqual([3]);
    expect((state.searchResults as Repository[]).map((r) => r.id)).toEqual([3]);
    expect(
      (state.similarView as { similarResults: Repository[] }).similarResults.map((r) => r.id),
    ).toEqual([3]);
    expect((state.releases as Array<{ id: number }>).map((r) => r.id)).toEqual([103]);
    expect(Array.from(state.releaseSubscriptions as Set<number>)).toEqual([3]);
    expect(Array.from(state.readReleases as Set<number>)).toEqual([103]);
  });

  it('addRepositories merges a batch in one store transition with addRepository parity', () => {
    const existingWithMetadata = makeRepo({
      id: 10,
      name: 'existing-repo',
      full_name: 'owner/existing-repo',
      description: 'old description',
      custom_description: 'My custom note',
      custom_tags: ['favorite'],
      custom_category: 'Tools',
      category_locked: true,
      last_edited: '2026-01-05T00:00:00Z',
      subscribed_to_releases: true,
      ai_summary: 'Existing AI summary',
      ai_tags: ['cli'],
      ai_platforms: ['macOS'],
      analyzed_at: '2026-01-06T00:00:00Z',
      analysis_failed: false,
      analysis_error: undefined,
    });
    const syntheticRepo = makeRepo({
      id: 1_700_000_000_000,
      name: 'synthetic-repo',
      full_name: 'owner/synthetic-repo',
      custom_category: 'SyntheticCat',
      ai_summary: 'Synthetic AI summary',
    });

    const state: Record<string, unknown> = {
      repositories: [existingWithMetadata, syntheticRepo],
      searchResults: [existingWithMetadata, syntheticRepo],
      searchFilters: { ...initialSearchFilters },
    };

    let transitions = 0;
    const set = (partial: unknown) => {
      const next =
        typeof partial === 'function'
          ? (partial as (current: Record<string, unknown>) => Record<string, unknown>)(state)
          : (partial as Record<string, unknown>);
      if (next !== state) {
        transitions++;
        Object.assign(state, next);
      }
    };
    const slice = createRepositorySlice(set as never, (() => state) as never);

    // Empty batch is a no-op
    slice.addRepositories([]);
    expect(transitions).toBe(0);

    const updatedExisting = makeRepo({
      id: 10,
      name: 'renamed-repo',
      full_name: 'owner/renamed-repo',
      description: 'fresh description',
    });
    const matchedSynthetic = makeRepo({
      id: 20,
      name: 'synthetic-repo',
      full_name: 'owner/synthetic-repo',
      description: 'resolved from GitHub',
      ai_summary: 'Updated AI summary',
    });
    const brandNew = makeRepo({
      id: 30,
      name: 'brand-new',
      full_name: 'owner/brand-new',
    });
    const intraBatchDuplicate = makeRepo({
      id: 30,
      name: 'brand-new',
      full_name: 'owner/brand-new',
      description: 'latest in batch',
    });
    const fallbackA = makeRepo({ id: 0, name: 'fallback-a', full_name: 'owner/fallback-a' });
    const fallbackB = makeRepo({ id: 0, name: 'fallback-b', full_name: 'owner/fallback-b' });

    slice.addRepositories([
      updatedExisting,
      matchedSynthetic,
      brandNew,
      intraBatchDuplicate,
      fallbackA,
      fallbackB,
    ]);

    expect(transitions).toBe(1);
    const repos = state.repositories as Repository[];
    expect(repos).toHaveLength(5);
    expect(state.searchResults).toBe(repos);

    // Existing repo updated by ID while preserving custom & AI fields
    expect(repos[0]).toMatchObject({
      id: 10,
      full_name: 'owner/renamed-repo',
      description: 'fresh description',
      custom_description: 'My custom note',
      custom_tags: ['favorite'],
      custom_category: 'Tools',
      category_locked: true,
      last_edited: '2026-01-05T00:00:00Z',
      subscribed_to_releases: true,
      ai_summary: 'Existing AI summary',
      ai_tags: ['cli'],
      ai_platforms: ['macOS'],
      analyzed_at: '2026-01-06T00:00:00Z',
    });

    // Synthetic-ID repo matched by full_name, retains custom fields and accepts explicit new AI summary
    expect(repos[1]).toMatchObject({
      id: 1_700_000_000_000,
      custom_category: 'SyntheticCat',
      ai_summary: 'Updated AI summary',
    });

    // Intra-batch duplicate merged into single entry
    expect(repos[2]).toMatchObject({
      id: 30,
      full_name: 'owner/brand-new',
      description: 'latest in batch',
    });

    // Multiple fallback-ID repos receive distinct valid numeric IDs
    expect(repos[3].id).toBeGreaterThan(0);
    expect(repos[4].id).toBeGreaterThan(0);
    expect(repos[3].id).not.toBe(repos[4].id);
  });

  it('addRepositories preserves filtered searchResults when search filters are active', () => {
    const existing = makeRepo({ id: 1, name: 'one', full_name: 'owner/one' });
    const filteredResults = [existing];
    const state: Record<string, unknown> = {
      repositories: [existing],
      searchResults: filteredResults,
      searchFilters: { ...initialSearchFilters, query: 'one' },
    };
    const set = (partial: unknown) => {
      const next =
        typeof partial === 'function'
          ? (partial as (current: Record<string, unknown>) => Record<string, unknown>)(state)
          : (partial as Record<string, unknown>);
      if (next !== state) {
        Object.assign(state, next);
      }
    };
    const slice = createRepositorySlice(set as never, (() => state) as never);

    slice.addRepositories([
      makeRepo({ id: 2, name: 'two', full_name: 'owner/two' }),
      makeRepo({ id: 3, name: 'three', full_name: 'owner/three' }),
    ]);

    expect((state.repositories as Repository[]).map((r) => r.id)).toEqual([1, 2, 3]);
    expect(state.searchResults).toBe(filteredResults);
  });
});
