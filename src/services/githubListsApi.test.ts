import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitHubListsApiService, mapPool } from './githubListsApi';

function makeJsonResponse(
  status: number,
  body: unknown,
  statusText = '',
  headers: Record<string, string> = {},
): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    json: async () => body,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
  } as unknown as Response;
}

const DIRECT_URL = 'https://api.github.com/graphql';
const PROXY_URL = 'http://backend.test/api/proxy/github/graphql';
const BACKEND_URL = 'http://backend.test/api';

const SUCCESS_DATA = {
  data: { createUserList: { list: { id: 'L_1', name: 't' } } },
};

const EMPTY_LISTS_DATA = {
  data: {
    user: {
      lists: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
    },
  },
};

const UPDATE_ITEM_DATA = {
  data: { updateUserListsForItem: { clientMutationId: 'c1' } },
};

const UPDATE_LIST_DATA = {
  data: { updateUserList: { list: { id: 'L_1', name: 'renamed' } } },
};

const VIEWER_LISTS_DATA = {
  data: {
    viewer: {
      lists: {
        pageInfo: { hasNextPage: false, endCursor: null },
        nodes: [{ id: 'L_99', name: 't' }],
      },
    },
  },
};

function makeService(backendUrl: string | null = null): GitHubListsApiService {
  const api = new GitHubListsApiService('gh_token');
  if (backendUrl) {
    api.setBackendUrl(backendUrl);
    api.setBackendAuthToken('backend_secret');
  }
  return api;
}

describe('GitHubListsApiService 后端代理回退直连', () => {
  beforeEach(() => {
    // 退避等待直接完成，避免测试被 1→2→4s 背压拖慢
    vi.spyOn(
      GitHubListsApiService.prototype as unknown as { sleep: () => Promise<void> },
      'sleep',
    ).mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.mocked(window.fetch).mockReset();
    vi.restoreAllMocks();
  });

  it('查询（getUserLists）代理 502 后回退直连并成功', async () => {
    const api = makeService(BACKEND_URL);
    vi.mocked(window.fetch)
      .mockResolvedValueOnce(
        makeJsonResponse(
          502,
          {
            error: 'Bad Gateway',
            code: 'BAD_GATEWAY',
            details: 'getaddrinfo ENOTFOUND api.github.com',
          },
          'Bad Gateway',
        ),
      )
      .mockResolvedValueOnce(makeJsonResponse(200, EMPTY_LISTS_DATA));

    const lists = await api.getUserLists('cgy141514');

    expect(lists).toEqual([]);
    const calls = vi.mocked(window.fetch).mock.calls;
    expect(calls).toHaveLength(2);
    expect(String(calls[0][0])).toBe(PROXY_URL);
    expect(String(calls[1][0])).toBe(DIRECT_URL);
  });

  it('代理 400 GITHUB_TOKEN_NOT_CONFIGURED 后回退直连并成功（无需退避，mutation 确定未执行）', async () => {
    const api = makeService(BACKEND_URL);
    vi.mocked(window.fetch)
      .mockResolvedValueOnce(
        makeJsonResponse(400, {
          error: 'GitHub token not configured',
          code: 'GITHUB_TOKEN_NOT_CONFIGURED',
        }),
      )
      .mockResolvedValueOnce(makeJsonResponse(200, SUCCESS_DATA));

    const id = await api.createUserList('t');

    expect(id).toBe('L_1');
    const calls = vi.mocked(window.fetch).mock.calls;
    expect(calls).toHaveLength(2);
    expect(String(calls[0][0])).toBe(PROXY_URL);
    expect(String(calls[1][0])).toBe(DIRECT_URL);
  });

  it('代理成功时保持代理，不发起直连', async () => {
    const api = makeService(BACKEND_URL);
    vi.mocked(window.fetch).mockResolvedValueOnce(makeJsonResponse(200, SUCCESS_DATA));

    const id = await api.createUserList('t');

    expect(id).toBe('L_1');
    const calls = vi.mocked(window.fetch).mock.calls;
    expect(calls).toHaveLength(1);
    expect(String(calls[0][0])).toBe(PROXY_URL);
  });

  it('回退后同实例后续查询请求直接直连，不再撞击代理', async () => {
    const api = makeService(BACKEND_URL);
    vi.mocked(window.fetch)
      .mockResolvedValueOnce(
        makeJsonResponse(502, { error: 'Bad Gateway', code: 'BAD_GATEWAY' }, 'Bad Gateway'),
      )
      .mockResolvedValue(makeJsonResponse(200, EMPTY_LISTS_DATA));

    await api.getUserLists('first');
    await api.getUserLists('second');

    const calls = vi.mocked(window.fetch).mock.calls;
    expect(calls).toHaveLength(3);
    expect(String(calls[0][0])).toBe(PROXY_URL);
    expect(String(calls[1][0])).toBe(DIRECT_URL);
    expect(String(calls[2][0])).toBe(DIRECT_URL);
  });

  it('代理返回 401 时抛权限错误，不触发回退直连', async () => {
    const api = makeService(BACKEND_URL);
    vi.mocked(window.fetch).mockResolvedValueOnce(
      makeJsonResponse(401, { data: null, errors: [{ message: '401 Unauthorized' }] }),
    );

    await expect(api.createUserList('t')).rejects.toThrow(/缺少操作星标列表/);
    expect(vi.mocked(window.fetch).mock.calls).toHaveLength(1);
  });

  it('5xx 错误文本含鉴权关键词时仍按瞬时错误走代理重试，而非误判权限不足', async () => {
    const api = makeService(BACKEND_URL);
    vi.mocked(window.fetch)
      .mockResolvedValueOnce(
        makeJsonResponse(
          502,
          {
            data: null,
            errors: [
              { message: 'Something went wrong while processing a permission-authorized request' },
            ],
          },
          'Bad Gateway',
        ),
      )
      .mockResolvedValueOnce(makeJsonResponse(200, EMPTY_LISTS_DATA));

    const lists = await api.getUserLists('cgy141514');

    expect(lists).toEqual([]);
    const calls = vi.mocked(window.fetch).mock.calls;
    expect(calls).toHaveLength(2);
    // 该 502 无后端 code/details（健康代理透明转发），不切直连，重试仍走代理
    expect(String(calls[0][0])).toBe(PROXY_URL);
    expect(String(calls[1][0])).toBe(PROXY_URL);
  });

  it('代理透传上游 GitHub 5xx（无 code/details）时不切直连，走代理重试', async () => {
    const api = makeService(BACKEND_URL);
    vi.mocked(window.fetch)
      .mockResolvedValueOnce(
        makeJsonResponse(
          502,
          { data: null, errors: [{ message: 'Something went wrong' }] },
          'Bad Gateway',
        ),
      )
      .mockResolvedValueOnce(makeJsonResponse(200, EMPTY_LISTS_DATA));

    const lists = await api.getUserLists('cgy141514');

    expect(lists).toEqual([]);
    const calls = vi.mocked(window.fetch).mock.calls;
    expect(calls).toHaveLength(2);
    expect(String(calls[0][0])).toBe(PROXY_URL);
    expect(String(calls[1][0])).toBe(PROXY_URL);
  });

  it('代理透传 GitHub 限流（403 x-ratelimit-remaining=0）时不切直连，走代理重试', async () => {
    const api = makeService(BACKEND_URL);
    vi.mocked(window.fetch)
      .mockResolvedValueOnce(
        makeJsonResponse(403, { data: null, errors: [{ message: 'rate limit' }] }, 'Forbidden', {
          'x-ratelimit-remaining': '0',
        }),
      )
      .mockResolvedValueOnce(makeJsonResponse(200, EMPTY_LISTS_DATA));

    const lists = await api.getUserLists('cgy141514');

    expect(lists).toEqual([]);
    const calls = vi.mocked(window.fetch).mock.calls;
    expect(calls).toHaveLength(2);
    expect(String(calls[0][0])).toBe(PROXY_URL);
    expect(String(calls[1][0])).toBe(PROXY_URL);
  });

  it('mutation（createUserList）代理 502 未知结果时抛错，不自动重放直连', async () => {
    const api = makeService(BACKEND_URL);
    vi.mocked(window.fetch)
      .mockResolvedValueOnce(
        makeJsonResponse(
          502,
          {
            error: 'Bad Gateway',
            code: 'BAD_GATEWAY',
            details: 'getaddrinfo ENOTFOUND api.github.com',
          },
          'Bad Gateway',
        ),
      )
      // 核对查询（viewer）失败时保留原始错误
      .mockResolvedValue(
        makeJsonResponse(
          502,
          { data: null, errors: [{ message: 'Something went wrong' }] },
          'Bad Gateway',
        ),
      );

    await expect(api.createUserList('t')).rejects.toThrow(/后端代理：BAD_GATEWAY/);
    expect(String(vi.mocked(window.fetch).mock.calls[0][0])).toBe(PROXY_URL);
    // 检测直连路径是否重放了 createUserList mutation（读 body 而非 String(c[1])）
    expect(
      vi
        .mocked(window.fetch)
        .mock.calls.some(
          (c) =>
            String(c[0]) === DIRECT_URL &&
            String((c[1] as RequestInit)?.body ?? '').includes('createUserList'),
        ),
    ).toBe(false);
  });

  it('mutation（createUserList）代理网络失败后按名核对复用已有 list，不重复创建', async () => {
    const api = makeService(BACKEND_URL);
    vi.mocked(window.fetch)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(makeJsonResponse(200, VIEWER_LISTS_DATA));

    const id = await api.createUserList('t');

    expect(id).toBe('L_99');
    const calls = vi.mocked(window.fetch).mock.calls;
    expect(calls).toHaveLength(2);
    expect(String(calls[0][0])).toBe(PROXY_URL);
    expect(String(calls[1][0])).toBe(DIRECT_URL);
    // 第二次是 viewer 核对查询，而非重放 createUserList mutation
    const secondBody = String((calls[1][1] as RequestInit).body ?? '');
    expect(secondBody).toContain('viewer');
    expect(secondBody).not.toContain('createUserList');
  });

  it('mutation（updateUserListsForItem）整集替换语义幂等，代理 502 后回退直连并成功', async () => {
    const api = makeService(BACKEND_URL);
    vi.mocked(window.fetch)
      .mockResolvedValueOnce(
        makeJsonResponse(502, { error: 'Bad Gateway', code: 'BAD_GATEWAY' }, 'Bad Gateway'),
      )
      .mockResolvedValueOnce(makeJsonResponse(200, UPDATE_ITEM_DATA));

    await api.updateUserListsForItem('node_1', ['L_1', 'L_2']);

    const calls = vi.mocked(window.fetch).mock.calls;
    expect(calls).toHaveLength(2);
    expect(String(calls[0][0])).toBe(PROXY_URL);
    expect(String(calls[1][0])).toBe(DIRECT_URL);
  });

  describe('updateUserList', () => {
    function lastVariables(): Record<string, unknown> {
      const calls = vi.mocked(window.fetch).mock.calls;
      return JSON.parse(String((calls[calls.length - 1][1] as RequestInit).body ?? '{}')).variables;
    }

    it('省略 description 时变量表不含 description 键（重命名保留已有描述，不被显式 null 清空）', async () => {
      const api = makeService(null);
      vi.mocked(window.fetch).mockResolvedValueOnce(makeJsonResponse(200, UPDATE_LIST_DATA));

      await api.updateUserList('L_1', 'Development Tools');

      const variables = lastVariables();
      expect(variables).toEqual({ listId: 'L_1', name: 'Development Tools' });
      // toEqual 会忽略值为 undefined 的键，这里显式断言键确实不存在
      expect('description' in variables).toBe(false);
    });

    it('显式传 null 时发送 description: null（保留清空描述的能力）', async () => {
      const api = makeService(null);
      vi.mocked(window.fetch).mockResolvedValueOnce(makeJsonResponse(200, UPDATE_LIST_DATA));

      await api.updateUserList('L_1', 'Development Tools', null);

      expect(lastVariables()).toEqual({
        listId: 'L_1',
        name: 'Development Tools',
        description: null,
      });
    });

    it('显式传描述字符串时原样发送', async () => {
      const api = makeService(null);
      vi.mocked(window.fetch).mockResolvedValueOnce(makeJsonResponse(200, UPDATE_LIST_DATA));

      await api.updateUserList('L_1', 'Development Tools', 'curated tools');

      expect(lastVariables()).toEqual({
        listId: 'L_1',
        name: 'Development Tools',
        description: 'curated tools',
      });
    });

    it('未知结果（内部超时）时抛错，不自动重放、不回退直连', async () => {
      const api = makeService(BACKEND_URL);
      vi.mocked(window.fetch).mockRejectedValueOnce(
        new DOMException('The operation was aborted.', 'AbortError'),
      );

      await expect(api.updateUserList('L_1', 'Development Tools')).rejects.toThrow(/请求超时/);
      const calls = vi.mocked(window.fetch).mock.calls;
      expect(calls).toHaveLength(1);
      expect(String(calls[0][0])).toBe(PROXY_URL);
    });
  });

  it('代理请求内部超时（AbortError）后回退直连并成功', async () => {
    const api = makeService(BACKEND_URL);
    vi.mocked(window.fetch)
      .mockRejectedValueOnce(new DOMException('The operation was aborted.', 'AbortError'))
      .mockResolvedValueOnce(makeJsonResponse(200, EMPTY_LISTS_DATA));

    const lists = await api.getUserLists('cgy141514');

    expect(lists).toEqual([]);
    const calls = vi.mocked(window.fetch).mock.calls;
    expect(calls).toHaveLength(2);
    expect(String(calls[0][0])).toBe(PROXY_URL);
    expect(String(calls[1][0])).toBe(DIRECT_URL);
  });

  it('mutation 内部超时（AbortError）未知结果时抛错，不自动重放', async () => {
    const api = makeService(BACKEND_URL);
    vi.mocked(window.fetch)
      .mockRejectedValueOnce(new DOMException('The operation was aborted.', 'AbortError'))
      .mockResolvedValueOnce(makeJsonResponse(200, SUCCESS_DATA));

    await expect(api.createUserList('t')).rejects.toThrow(/请求超时/);
    const calls = vi.mocked(window.fetch).mock.calls;
    // mutation 超时后做了一次 viewer 核对查询（非重放），随后抛出原始超时错误
    expect(calls).toHaveLength(2);
    expect(String(calls[0][0])).toBe(PROXY_URL);
    const secondBody = String((calls[1][1] as RequestInit).body ?? '');
    expect(secondBody).toContain('viewer');
    expect(secondBody).not.toContain('createUserList');
  });

  it('调用方取消（父信号中止）时传播 AbortError，不重试不回退', async () => {
    const api = makeService(BACKEND_URL);
    const controller = new AbortController();
    // 模拟请求进行中调用方取消：先中止父信号，fetch 随即以 AbortError 失败
    vi.mocked(window.fetch).mockImplementationOnce(() => {
      controller.abort();
      return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
    });

    await expect(api.getUserLists('cgy141514', controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(vi.mocked(window.fetch).mock.calls).toHaveLength(1);
  });

  it('未配置后端时直接直连', async () => {
    const api = makeService(null);
    vi.mocked(window.fetch).mockResolvedValueOnce(makeJsonResponse(200, SUCCESS_DATA));

    const id = await api.createUserList('t');

    expect(id).toBe('L_1');
    expect(String(vi.mocked(window.fetch).mock.calls[0][0])).toBe(DIRECT_URL);
  });

  it('代理与直连都持续 5xx 时，查询重试耗尽后抛出', async () => {
    const api = makeService(BACKEND_URL);
    vi.mocked(window.fetch)
      .mockResolvedValueOnce(
        makeJsonResponse(502, { error: 'Bad Gateway', code: 'BAD_GATEWAY' }, 'Bad Gateway'),
      )
      .mockResolvedValue(
        makeJsonResponse(
          502,
          { data: null, errors: [{ message: 'Something went wrong' }] },
          'Bad Gateway',
        ),
      );

    await expect(api.getUserLists('cgy141514')).rejects.toThrow(/Something went wrong/);
  });

  it('透传后端代理错误 code/details 到错误信息', async () => {
    const api = makeService(BACKEND_URL);
    vi.mocked(window.fetch)
      .mockResolvedValueOnce(
        makeJsonResponse(
          502,
          {
            error: 'Bad Gateway',
            code: 'BAD_GATEWAY',
            details: 'getaddrinfo ENOTFOUND api.github.com',
          },
          'Bad Gateway',
        ),
      )
      .mockResolvedValue(
        makeJsonResponse(
          502,
          {
            error: 'Bad Gateway',
            code: 'BAD_GATEWAY',
            details: 'getaddrinfo ENOTFOUND api.github.com',
          },
          'Bad Gateway',
        ),
      );

    await expect(api.createUserList('t')).rejects.toThrow(
      /后端代理：BAD_GATEWAY：getaddrinfo ENOTFOUND/,
    );
  });

  it('5xx 的 errors 分支也透传 code/details 诊断', async () => {
    const api = makeService(BACKEND_URL);
    vi.mocked(window.fetch)
      .mockResolvedValueOnce(
        makeJsonResponse(
          502,
          {
            data: null,
            errors: [{ message: 'Something went wrong' }],
            code: 'BAD_GATEWAY',
            details: 'getaddrinfo ENOTFOUND',
          },
          'Bad Gateway',
        ),
      )
      .mockResolvedValue(
        makeJsonResponse(
          502,
          {
            data: null,
            errors: [{ message: 'Something went wrong' }],
            code: 'BAD_GATEWAY',
            details: 'getaddrinfo ENOTFOUND',
          },
          'Bad Gateway',
        ),
      );

    await expect(api.createUserList('t')).rejects.toThrow(
      /Something went wrong.*后端代理：BAD_GATEWAY：getaddrinfo ENOTFOUND/,
    );
  });

  it('5xx 仅有 details 无 code 时也透传诊断', async () => {
    const api = makeService(BACKEND_URL);
    vi.mocked(window.fetch)
      .mockResolvedValueOnce(
        makeJsonResponse(502, { error: 'Bad Gateway', details: 'ECONNREFUSED' }, 'Bad Gateway'),
      )
      .mockResolvedValue(
        makeJsonResponse(502, { error: 'Bad Gateway', details: 'ECONNREFUSED' }, 'Bad Gateway'),
      );

    await expect(api.createUserList('t')).rejects.toThrow(/后端代理：ECONNREFUSED/);
  });
});

describe('GitHubListsApiService.resolveRepositoryNodeIds', () => {
  afterEach(() => {
    vi.mocked(window.fetch).mockReset();
    vi.restoreAllMocks();
  });

  function makePairs(count: number) {
    return Array.from({ length: count }, (_, i) => ({ owner: 'OctoOrg', name: `Repo-${i}` }));
  }

  function buildResolveResponse(
    variables: Record<string, string>,
    nullAliases: Set<string> = new Set(),
  ) {
    const data: Record<string, { id: string; nameWithOwner: string } | null> = {};
    for (const varName of Object.keys(variables)) {
      if (varName.endsWith('Owner')) {
        const alias = varName.slice(0, -'Owner'.length);
        if (nullAliases.has(alias)) {
          data[alias] = null;
        } else {
          const owner = variables[varName];
          const name = variables[`${alias}Name`];
          data[alias] = { id: `NODE_${name}`, nameWithOwner: `${owner}/${name}` };
        }
      }
    }
    return data;
  }

  it('将超过 50 个仓库分批并发解析，默认并发度 > 1 且 <= 3，并合并小写 key 映射', async () => {
    const api = makeService(null);
    const pairs = makePairs(250); // 5 个 50 仓库批次
    let inFlight = 0;
    let peakInFlight = 0;

    vi.mocked(window.fetch).mockImplementation(async (_input, init) => {
      inFlight++;
      peakInFlight = Math.max(peakInFlight, inFlight);
      try {
        await new Promise((resolve) => setTimeout(resolve, 15));
        const { variables } = JSON.parse(String((init as RequestInit)?.body ?? '{}')) as {
          variables: Record<string, string>;
        };
        return makeJsonResponse(200, { data: buildResolveResponse(variables) });
      } finally {
        inFlight--;
      }
    });

    const resolved = await api.resolveRepositoryNodeIds(pairs);

    expect(vi.mocked(window.fetch)).toHaveBeenCalledTimes(5);
    expect(peakInFlight).toBeGreaterThan(1);
    expect(peakInFlight).toBeLessThanOrEqual(3);
    expect(resolved.size).toBe(250);
    expect(resolved.get('octoorg/repo-0')).toBe('NODE_Repo-0');
    expect(resolved.get('octoorg/repo-249')).toBe('NODE_Repo-249');
  });

  it('支持通过 options.concurrency 覆盖默认并发度', async () => {
    const api = makeService(null);
    const pairs = makePairs(200); // 4 批
    let inFlight = 0;
    let peakInFlight = 0;

    vi.mocked(window.fetch).mockImplementation(async (_input, init) => {
      inFlight++;
      peakInFlight = Math.max(peakInFlight, inFlight);
      try {
        await new Promise((resolve) => setTimeout(resolve, 15));
        const { variables } = JSON.parse(String((init as RequestInit)?.body ?? '{}')) as {
          variables: Record<string, string>;
        };
        return makeJsonResponse(200, { data: buildResolveResponse(variables) });
      } finally {
        inFlight--;
      }
    });

    const resolved = await api.resolveRepositoryNodeIds(pairs, undefined, { concurrency: 2 });

    expect(vi.mocked(window.fetch)).toHaveBeenCalledTimes(4);
    expect(peakInFlight).toBe(2);
    expect(resolved.size).toBe(200);
  });

  it('容忍部分仓库解析失败（toleratePartialErrors），保留同批及其他批次已解析的仓库', async () => {
    const api = makeService(null);
    const pairs = makePairs(75); // 2 批：50 + 25

    vi.mocked(window.fetch).mockImplementation(async (_input, init) => {
      const { variables } = JSON.parse(String((init as RequestInit)?.body ?? '{}')) as {
        variables: Record<string, string>;
      };
      const data = buildResolveResponse(variables, new Set(['r0']));
      return makeJsonResponse(200, {
        data,
        errors: [{ type: 'NOT_FOUND', message: 'Could not resolve to a Repository' }],
      });
    });

    const resolved = await api.resolveRepositoryNodeIds(pairs);

    expect(vi.mocked(window.fetch)).toHaveBeenCalledTimes(2);
    expect(resolved.size).toBe(73);
    expect(resolved.has('octoorg/repo-0')).toBe(false);
    expect(resolved.has('octoorg/repo-50')).toBe(false);
    expect(resolved.get('octoorg/repo-1')).toBe('NODE_Repo-1');
    expect(resolved.get('octoorg/repo-74')).toBe('NODE_Repo-74');
  });

  it('尊重 AbortSignal：已中止信号直接抛 AbortError 且不发请求，途中取消中止后续批次', async () => {
    const api = makeService(null);
    const preAborted = new AbortController();
    preAborted.abort();

    await expect(
      api.resolveRepositoryNodeIds(makePairs(10), preAborted.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(vi.mocked(window.fetch)).not.toHaveBeenCalled();

    const midController = new AbortController();
    vi.mocked(window.fetch).mockImplementationOnce(() => {
      midController.abort();
      return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
    });

    await expect(
      api.resolveRepositoryNodeIds(makePairs(200), midController.signal, { concurrency: 1 }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(vi.mocked(window.fetch)).toHaveBeenCalledTimes(1);
  });

  it('任一批次失败时中止其余在途批次，并抛出原始错误而非兄弟批次的 AbortError', async () => {
    const api = makeService(null);
    let calls = 0;
    let siblingAborted = false;

    vi.mocked(window.fetch).mockImplementation((_input, init) => {
      const call = calls++;
      if (call === 0) {
        return Promise.resolve(makeJsonResponse(403, { errors: [{ message: 'Forbidden' }] }));
      }
      return new Promise((_resolve, reject) => {
        const signal = (init as RequestInit)?.signal;
        const onAbort = () => {
          siblingAborted = true;
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        };
        if (signal?.aborted) {
          onAbort();
        } else {
          signal?.addEventListener('abort', onAbort, { once: true });
        }
      });
    });

    await expect(
      api.resolveRepositoryNodeIds(makePairs(100), undefined, { concurrency: 2 }),
    ).rejects.toThrow(/缺少操作星标列表/);

    expect(calls).toBe(2);
    expect(siblingAborted).toBe(true);
  });

  it('concurrency 为非整数或 NaN 时不会超出上限或启动 0 个 worker', async () => {
    const results = await mapPool(
      [1, 2, 3, 4, 5, 6],
      async (item) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return item * 2;
      },
      2.9,
    );
    expect(results).toEqual([2, 4, 6, 8, 10, 12]);

    let inFlight = 0;
    let peakInFlight = 0;
    const nanResults = await mapPool(
      [1, 2, 3],
      async (item) => {
        inFlight++;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight--;
        return item;
      },
      Number.NaN,
    );
    expect(nanResults).toEqual([1, 2, 3]);
    expect(peakInFlight).toBe(1);
  });

  it('失败后停止派发新元素，并等待在途任务结束再抛出首个错误', async () => {
    const started: number[] = [];
    let releaseSibling!: () => void;
    const siblingDeferred = new Promise<void>((resolve) => {
      releaseSibling = resolve;
    });
    const pool = mapPool(
      [0, 1, 2],
      async (item) => {
        started.push(item);
        if (item === 0) {
          await new Promise((resolve) => setTimeout(resolve, 5));
          throw new Error('first failure');
        }
        if (item === 1) await siblingDeferred;
        return item;
      },
      2,
    );

    let settled = false;
    pool.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(started).toEqual([0, 1]);
    expect(settled).toBe(false);

    releaseSibling();
    await expect(pool).rejects.toThrow('first failure');
  });
});
