import { describe, expect, it, vi } from 'vitest';
import { Repository } from '../types';
import {
  looksLikeLengthError,
  looksLikeSplitRetryError,
  truncateForRetry,
  embedWithFallback,
  indexAllRepos,
  isFatalEmbeddingEnvironmentError,
  needsReindex,
  sanitizeEmbeddingText,
  selectIndexableRepos,
  EmbeddingClient,
  EMBEDDING_FORMAT_VERSION,
  MAX_EMBEDDING_TEXT_CHARS,
  WorkerApiError,
  reconcileRemoteVectorIndexState,
} from './vectorSearchService';

// Minimal mock: only the `.embed` method is used by embedWithFallback.
// Signature mirrors EmbeddingClient.embed; helpers only pass the args they use.
const makeClient = (embedImpl: (texts: string[]) => Promise<number[][]>) => {
  const embed = vi.fn(embedImpl);
  return { embed } as Parameters<typeof embedWithFallback>[1] & { embed: typeof embed };
};

const vec = (n: number) => [n, n + 1, n + 2];

const makeRepository = (id: number, overrides: Partial<Repository> = {}): Repository => ({
  id,
  name: `repo-${id}`,
  full_name: `owner/repo-${id}`,
  description: `Repository ${id}`,
  html_url: `https://github.com/owner/repo-${id}`,
  stargazers_count: 10,
  forks_count: 1,
  forks: 1,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  pushed_at: '2026-01-03T00:00:00.000Z',
  owner: {
    login: 'owner',
    avatar_url: 'https://github.com/avatar.png',
  },
  topics: ['test'],
  analyzed_at: '2026-01-04T00:00:00.000Z',
  vector_indexed_at: '2026-01-05T00:00:00.000Z',
  ...overrides,
});

const makeIndexClient = () =>
  ({
    embed: vi.fn(async (texts: string[]) => texts.map((_, i) => vec(i))),
  }) as unknown as Parameters<typeof indexAllRepos>[1];

const makeVectorService = () =>
  ({
    upsert: vi.fn(async (vectors: Array<{ id: string }>) => ({ upserted: vectors.length })),
  }) as unknown as Parameters<typeof indexAllRepos>[2];

// 硅基流动真实的长度超限 payload（code 20015）
const LENGTH_ERROR = () =>
  new Error(
    'Embedding API error 400: {"code":20015,"message":"The parameter is invalid.","data":null}',
  );

describe('needsReindex', () => {
  // 共享：未索引 / 内容更新 / license 变化 / 格式升级——权威谓词，UI 与 indexAllRepos 共用。
  const indexed = (overrides: Partial<Repository> = {}): Repository =>
    makeRepository(1, {
      vector_indexed_at: '2026-01-10T00:00:00.000Z',
      vector_indexed_license: 'MIT',
      license: 'MIT',
      analyzed_at: '2026-01-04T00:00:00.000Z',
      ...overrides,
    });

  it('needs reindex when a repo was never indexed', () => {
    expect(needsReindex({ ...indexed(), vector_indexed_at: undefined }, false)).toBe(true);
  });

  it('needs reindex when content time is newer than vector_indexed_at', () => {
    expect(needsReindex(indexed({ last_edited: '2026-01-12T00:00:00.000Z' }), false)).toBe(true);
  });

  it('needs reindex when license changed (normalized drift)', () => {
    expect(needsReindex(indexed({ license: 'Apache-2.0' }), false)).toBe(true);
  });

  it('needs reindex when format version changed regardless of content', () => {
    expect(needsReindex(indexed(), true)).toBe(true);
  });

  it('does NOT need reindex when content and license are unchanged', () => {
    expect(needsReindex(indexed(), false)).toBe(false);
  });

  it('needs reindex when the stored index identity differs from the current identity', () => {
    expect(
      needsReindex(indexed({ vector_indexed_identity: 'local|model-a' }), false, 'local|model-b'),
    ).toBe(true);
    expect(
      needsReindex(indexed({ vector_indexed_identity: 'local|model-a' }), false, 'local|model-a'),
    ).toBe(false);
  });

  it('does not force a reindex for legacy repos missing an identity', () => {
    expect(needsReindex(indexed(), false, 'local|model-b')).toBe(false);
  });

  it('isolates indexed state per identity via vector_index_states across config switches', () => {
    const repo = indexed({
      vector_indexed_at: '2026-01-12T00:00:00.000Z',
      vector_indexed_identity: 'local|model-b',
      vector_index_states: {
        'cloudflare|openai': {
          indexedAt: '2026-01-10T00:00:00.000Z',
          license: 'MIT',
          formatVersion: EMBEDDING_FORMAT_VERSION,
        },
        'local|model-b': {
          indexedAt: '2026-01-12T00:00:00.000Z',
          license: 'MIT',
          formatVersion: EMBEDDING_FORMAT_VERSION,
        },
      },
    });

    expect(needsReindex(repo, false, 'cloudflare|openai')).toBe(false);
    expect(needsReindex(repo, false, 'local|model-b')).toBe(false);
    expect(needsReindex(repo, false, 'local|model-c')).toBe(true);
  });

  it('evaluates formatVersion per identity in vector_index_states', () => {
    const repo = indexed({
      vector_index_states: {
        'cloudflare|openai': {
          indexedAt: '2026-01-10T00:00:00.000Z',
          license: 'MIT',
          formatVersion: 2,
        },
        'local|model-b': {
          indexedAt: '2026-01-12T00:00:00.000Z',
          license: 'MIT',
          formatVersion: EMBEDDING_FORMAT_VERSION,
        },
      },
    });

    expect(needsReindex(repo, false, 'cloudflare|openai')).toBe(true);
    expect(needsReindex(repo, false, 'local|model-b')).toBe(false);
  });

  it('treats null vs NOASSERTION sentinel as equal (no reindex)', () => {
    // Both normalize to NO_LICENSE_SENTINEL, so null fingerprint ↔ no-assertion license is a match.
    expect(needsReindex(indexed({ vector_indexed_license: null, license: null }), false)).toBe(
      false,
    );
    expect(
      needsReindex(indexed({ vector_indexed_license: null, license: 'NOASSERTION' }), false),
    ).toBe(false);
  });
});

describe('selectIndexableRepos identity filtering', () => {
  it('reindexes only repos whose stored identity differs while keeping legacy repos', () => {
    const repos = [
      makeRepository(1, {
        analyzed_at: '2026-01-04T00:00:00.000Z',
        vector_indexed_at: '2026-01-10T00:00:00.000Z',
        vector_indexed_identity: 'local|model-a',
      }),
      makeRepository(2, {
        analyzed_at: '2026-01-04T00:00:00.000Z',
        vector_indexed_at: '2026-01-10T00:00:00.000Z',
        vector_indexed_identity: 'local|model-b',
      }),
      makeRepository(3, {
        analyzed_at: '2026-01-04T00:00:00.000Z',
        vector_indexed_at: '2026-01-10T00:00:00.000Z',
      }),
    ];

    const selected = selectIndexableRepos(repos, {
      incremental: true,
      formatVersion: EMBEDDING_FORMAT_VERSION,
      currentFormatVersion: EMBEDDING_FORMAT_VERSION,
      currentIdentity: 'local|model-b',
    });

    expect(selected.map((repo) => repo.id).sort()).toEqual([1]);
  });
});

describe('looksLikeLengthError', () => {
  it('detects SiliconFlow 20015 length errors', () => {
    expect(looksLikeLengthError(LENGTH_ERROR())).toBe(true);
  });

  it('detects explicit length/token phrases', () => {
    expect(looksLikeLengthError(new Error('input length exceeds the model maximum'))).toBe(true);
    expect(looksLikeLengthError(new Error('maximum token limit reached'))).toBe(true);
    expect(looksLikeLengthError(new Error('text too long for model'))).toBe(true);
  });

  it('does NOT treat generic 400 / "parameter is invalid" as length errors', () => {
    // 纯 400 状态码不一定是长度问题（可能是配置/参数缺失）
    expect(looksLikeLengthError(new Error('400 Bad Request'))).toBe(false);
    // 只有 "parameter is invalid" 而无 20015 也可能是配置错误
    expect(looksLikeLengthError(new Error('parameter is invalid'))).toBe(false);
  });

  it('rejects non-length errors', () => {
    expect(looksLikeLengthError(new Error('Unauthorized'))).toBe(false);
    expect(looksLikeLengthError(new Error('Internal server error 500'))).toBe(false);
    expect(looksLikeLengthError(new Error('rate limit 429'))).toBe(false);
  });
});

describe('sanitizeEmbeddingText', () => {
  it('drops lone surrogates that make the JSON body invalid', () => {
    // 孤立高/低代理无法编码为合法 UTF-8，是 400 invalid_json 的典型原因
    expect(sanitizeEmbeddingText('a\ud800b')).toBe('ab');
    expect(sanitizeEmbeddingText('a\udc00b')).toBe('ab');
  });

  it('keeps valid surrogate pairs (emoji/CJK ext)', () => {
    const text = 'rocket 🚀 测试';
    expect(sanitizeEmbeddingText(text)).toBe(text);
  });

  it('replaces control characters but keeps newlines and tabs', () => {
    expect(sanitizeEmbeddingText('a\u0000b\u0007c\nline\ttab')).toBe('a b c\nline\ttab');
    expect(sanitizeEmbeddingText('x\u009fy')).toBe('x y');
  });

  it('caps very long text at MAX_EMBEDDING_TEXT_CHARS', () => {
    const long = 'x'.repeat(MAX_EMBEDDING_TEXT_CHARS + 500);
    expect(sanitizeEmbeddingText(long).length).toBe(MAX_EMBEDDING_TEXT_CHARS);
  });

  it('does not leave a lone high surrogate when truncating', () => {
    // 截断点落在 emoji 的代理对中间时必须丢掉高代理，否则又会产出非法 JSON
    const text = 'a'.repeat(MAX_EMBEDDING_TEXT_CHARS - 1) + '🚀';
    const out = sanitizeEmbeddingText(text);
    expect(out.length).toBeLessThanOrEqual(MAX_EMBEDDING_TEXT_CHARS);
    expect(out).toBe('a'.repeat(MAX_EMBEDDING_TEXT_CHARS - 1));
  });

  it('leaves normal text unchanged', () => {
    expect(sanitizeEmbeddingText('Repository: owner/repo\nREADME:\nhello')).toBe(
      'Repository: owner/repo\nREADME:\nhello',
    );
  });
});

describe('looksLikeSplitRetryError', () => {
  it('matches invalid_json bodies (EN + ZH gateway messages)', () => {
    expect(
      looksLikeSplitRetryError(new Error('Embedding API error 400: {"code":"invalid_json"}')),
    ).toBe(true);
    expect(
      looksLikeSplitRetryError(
        new Error('Embedding API error 400: {"message":"请求体不是有效的 JSON"}'),
      ),
    ).toBe(true);
  });

  it('does not match unrelated 400s', () => {
    expect(looksLikeSplitRetryError(new Error('400 Bad Request: model not found'))).toBe(false);
  });
});

describe('truncateForRetry', () => {
  it('returns text unchanged when within limit', () => {
    expect(truncateForRetry('short', 6000)).toBe('short');
  });

  it('leaves text unchanged when shorter than maxChars', () => {
    const long = 'x'.repeat(1000);
    const result = truncateForRetry(long, 6000);
    // 6000 > 1000, so no truncation needed actually
    expect(result.length).toBe(1000);
  });

  it('truncates oversized text to maxChars', () => {
    const long = 'x'.repeat(10000);
    const result = truncateForRetry(long, 6000);
    expect(result.length).toBe(6000);
  });

  it('stops halving at 256 floor', () => {
    const long = 'x'.repeat(10000);
    const result = truncateForRetry(long, 256);
    expect(result.length).toBe(256);
  });
});

const incrementalFilteringRepos = () => [
  makeRepository(1),
  makeRepository(2, { vector_indexed_at: undefined }),
  makeRepository(3, {
    vector_indexed_at: '2026-01-05T00:00:00.000Z',
    last_edited: '2026-01-06T00:00:00.000Z',
  }),
  makeRepository(4, { analyzed_at: undefined, vector_indexed_at: undefined }),
  makeRepository(5, { analysis_failed: true, vector_indexed_at: undefined }),
];

describe('indexAllRepos incremental filtering', () => {
  // formatVersion / expected：当前版本只索引新增/更新；旧版本或缺省（#234 回归路径）触发全量重建
  it.each([
    {
      formatVersion: EMBEDDING_FORMAT_VERSION,
      expected: [2, 3],
      expectation: 'current format version skips indexed unchanged repos',
    },
    {
      formatVersion: EMBEDDING_FORMAT_VERSION - 1,
      expected: [1, 2, 3],
      expectation: 'old format version reindexes all indexable repos',
    },
    {
      formatVersion: undefined,
      expected: [1, 2, 3],
      expectation: 'missing format version is treated as legacy and reindexes all indexable repos',
    },
  ])('$expectation', async ({ formatVersion, expected }) => {
    const client = makeIndexClient();
    const vectorService = makeVectorService();
    const indexedIds: number[] = [];
    const result = await indexAllRepos(incrementalFilteringRepos(), client, vectorService, {
      incremental: true,
      formatVersion,
      currentFormatVersion: EMBEDDING_FORMAT_VERSION,
      indexMode: 'description',
      onRepoIndexed: (repoId) => indexedIds.push(repoId),
    });

    expect(client.embed).toHaveBeenCalledTimes(1);
    expect(vectorService.upsert).toHaveBeenCalledTimes(1);
    expect(indexedIds).toEqual(expected);
    expect(result.indexedRepoIds).toEqual(expected);
    expect(result.indexed).toBe(expected.length);
  });
});

describe('indexAllRepos incremental filtering — license change invalidation', () => {
  it('reindexes an indexed repo whose license changed even when content timestamps are unchanged', async () => {
    // Repo was indexed under MIT; its vector_indexed_at is newer than content, so without
    // the license fingerprint check it would be skipped. GitHub sync then changes the
    // license to Apache-2.0 — the incremental predicate must reindex to refresh metadata.
    const repos = [
      makeRepository(1, {
        vector_indexed_at: '2026-01-10T00:00:00.000Z',
        vector_indexed_license: 'MIT',
        license: 'Apache-2.0',
        analyzed_at: '2026-01-04T00:00:00.000Z',
        // No last_edited / newer analyzed_at => content time predates vector_indexed_at.
      }),
    ];

    const client = makeIndexClient();
    const vectorService = makeVectorService();
    const indexedRepoIds: number[] = [];
    const result = await indexAllRepos(repos, client, vectorService, {
      incremental: true,
      formatVersion: EMBEDDING_FORMAT_VERSION,
      currentFormatVersion: EMBEDDING_FORMAT_VERSION,
      indexMode: 'description',
      onRepoIndexed: (repoId) => indexedRepoIds.push(repoId),
    });

    // License differs from the indexed fingerprint => reindex, despite no content-time change.
    expect(indexedRepoIds).toEqual([1]);
    expect(result.indexedRepoIds).toEqual([1]);
  });

  it('treats a null-vs-no-assertion drift as a license change and reindexes', async () => {
    // normalizeLicense collapses both null and 'NOASSERTION' to the sentinel, so an indexed
    // repo whose stored license was null (fingerprint not yet captured) must reindex once to
    // capture the fingerprint, then settle on subsequent runs.
    const repos = [
      makeRepository(1, {
        vector_indexed_at: '2026-01-10T00:00:00.000Z',
        vector_indexed_license: null,
        license: 'MIT',
        analyzed_at: '2026-01-04T00:00:00.000Z',
      }),
    ];

    const client = makeIndexClient();
    const vectorService = makeVectorService();
    const indexedRepoIds: number[] = [];
    const result = await indexAllRepos(repos, client, vectorService, {
      incremental: true,
      formatVersion: EMBEDDING_FORMAT_VERSION,
      currentFormatVersion: EMBEDDING_FORMAT_VERSION,
      indexMode: 'description',
      onRepoIndexed: (repoId) => indexedRepoIds.push(repoId),
    });

    // null fingerprint vs MIT license => mismatch => reindex.
    expect(indexedRepoIds).toEqual([1]);
    expect(result.indexedRepoIds).toEqual([1]);
  });

  it('skips an indexed repo whose license is unchanged', async () => {
    const repos = [
      makeRepository(1, {
        vector_indexed_at: '2026-01-10T00:00:00.000Z',
        vector_indexed_license: 'MIT',
        license: 'MIT',
        analyzed_at: '2026-01-04T00:00:00.000Z',
      }),
    ];

    const client = makeIndexClient();
    const vectorService = makeVectorService();
    const indexedRepoIds: number[] = [];
    const result = await indexAllRepos(repos, client, vectorService, {
      incremental: true,
      formatVersion: EMBEDDING_FORMAT_VERSION,
      currentFormatVersion: EMBEDDING_FORMAT_VERSION,
      indexMode: 'description',
      onRepoIndexed: (repoId) => indexedRepoIds.push(repoId),
    });

    // No content change and license fingerprint matches => nothing to index.
    expect(indexedRepoIds).toEqual([]);
    expect(result.indexedRepoIds).toEqual([]);
    expect(result.indexed).toBe(0);
  });
});

describe('indexAllRepos duplicate id handling', () => {
  it('indexes duplicate ids only once in full mode (first record wins)', async () => {
    const repos = [
      makeRepository(1, { description: 'first' }),
      makeRepository(1, { description: 'second' }),
    ];
    const embed = vi.fn(async (texts: string[]) => texts.map((_, i) => vec(i)));
    const indexClient = { embed } as unknown as Parameters<typeof indexAllRepos>[1];
    const vectorService = makeVectorService();
    const indexedIds: number[] = [];
    const result = await indexAllRepos(repos, indexClient, vectorService, {
      indexMode: 'description',
      onRepoIndexed: (repoId) => indexedIds.push(repoId),
    });

    expect(vectorService.upsert).toHaveBeenCalledTimes(1);
    const uploaded = (vectorService.upsert as ReturnType<typeof vi.fn>).mock.calls[0][0] as Array<{
      metadata: { description: string };
    }>;
    expect(uploaded).toHaveLength(1);
    expect(uploaded[0].metadata.description).toBe('first');
    const embeddedText = embed.mock.calls.flatMap(([texts]) => texts).join('\n');
    expect(embeddedText).toContain('first');
    expect(embeddedText).not.toContain('second');
    expect(indexedIds).toEqual([1]);
    expect(result.indexedRepoIds).toEqual([1]);
    expect(result.skipped).toBe(1);
  });

  it('lets an updated duplicate survive incremental filtering instead of being shadowed by an unchanged duplicate', async () => {
    // 同一 id 出现两条记录：首条已索引且未变化，第二条是更新后的副本。
    // 去重必须发生在增量过滤之后，否则未变化的首条会遮蔽需要重索引的第二条。
    const repos = [
      makeRepository(1, { vector_indexed_at: '2026-01-10T00:00:00.000Z' }),
      makeRepository(1, { vector_indexed_at: undefined, updated_at: '2026-01-12T00:00:00.000Z' }),
    ];
    const vectorService = makeVectorService();
    const indexedIds: number[] = [];
    const result = await indexAllRepos(repos, makeIndexClient(), vectorService, {
      incremental: true,
      formatVersion: EMBEDDING_FORMAT_VERSION,
      currentFormatVersion: EMBEDDING_FORMAT_VERSION,
      indexMode: 'description',
      onRepoIndexed: (repoId) => indexedIds.push(repoId),
    });

    expect(indexedIds).toEqual([1]);
    expect(result.indexedRepoIds).toEqual([1]);
  });

  it('tags uploaded vectors with the current index identity and format version', async () => {
    const identity = 'cloudflare|model-a|1536';
    const repos = [makeRepository(1, { vector_indexed_at: undefined })];
    const vectorService = makeVectorService();

    await indexAllRepos(repos, makeIndexClient(), vectorService, {
      indexMode: 'description',
      currentIdentity: identity,
    });

    const uploaded = (vectorService.upsert as ReturnType<typeof vi.fn>).mock.calls[0][0] as Array<{
      metadata: { index_identity?: string; format_version?: number };
    }>;
    expect(uploaded[0].metadata).toMatchObject({
      index_identity: identity,
      format_version: EMBEDDING_FORMAT_VERSION,
    });
  });
});

describe('embedWithFallback', () => {
  it('uses fast batch path on success', async () => {
    const client = makeClient(async (texts) => texts.map((_, i) => vec(i)));
    const result = await embedWithFallback(['a', 'b', 'c'], client, undefined, 6000);
    expect(client.embed).toHaveBeenCalledTimes(1);
    expect(result).toHaveLength(3);
    expect(result.every((v) => Array.isArray(v))).toBe(true);
  });

  it('isolates single oversized item on 20015 length error', async () => {
    // Batch call throws 20015; per-item: only the long one fails, short ones succeed.
    const client = makeClient(async (texts) => {
      if (texts.length > 1) {
        // batch path
        throw LENGTH_ERROR();
      }
      const t = texts[0];
      if (t.length > 100) {
        throw LENGTH_ERROR();
      }
      return [vec(t.length)];
    });
    const result = await embedWithFallback(
      ['short', 'x'.repeat(500), 'ok'],
      client,
      undefined,
      6000,
    );
    // First item succeeds, second oversized fails (null), third succeeds
    expect(result[0]).not.toBeNull();
    expect(result[1]).toBeNull();
    expect(result[2]).not.toBeNull();
  });

  it('does NOT fall back to per-item on generic 400 errors', async () => {
    // 通用 400（非长度类）应整批失败，不降级为逐条
    const client = makeClient(async () => {
      throw new Error('400 Bad Request: model not found');
    });
    await expect(embedWithFallback(['a', 'b'], client, undefined, 6000)).rejects.toThrow('400');
  });

  it('rescues oversized item via truncation retry', async () => {
    // Per-item: full text fails but truncated version succeeds.
    // With retryMaxChars=6000 and 10000-char text:
    //   candidate lengths: [10000, 5000, 2500]
    // Model accepts < 2000 chars → only the 3rd candidate (2500) fails too → null.
    // But with retryMaxChars=6000 and 8000-char text:
    //   candidate lengths: [8000, 4000, 2000] → 3rd succeeds.
    const client = makeClient(async (texts) => {
      if (texts.length > 1) throw LENGTH_ERROR();
      const t = texts[0];
      if (t.length > 2000) throw new Error('too long: input length exceeds maximum token limit');
      return [vec(t.length)];
    });
    const longText = 'y'.repeat(8000);
    const result = await embedWithFallback([longText], client, undefined, 6000);
    expect(result[0]).not.toBeNull();
    // 4 calls: 1 batch attempt + 3 per-item candidates [8000, 4000, 2000]
    expect(client.embed.mock.calls.length).toBe(4);
    // Verify per-item candidate lengths (calls 1-3, call 0 is the batch)
    const call1 = client.embed.mock.calls[1][0] as string[];
    const call2 = client.embed.mock.calls[2][0] as string[];
    const call3 = client.embed.mock.calls[3][0] as string[];
    expect(call1[0].length).toBe(8000); // original
    expect(call2[0].length).toBe(4000); // firstLimit = min(6000, 8000/2) = 4000
    expect(call3[0].length).toBe(2000); // secondLimit = max(256, 4000/2) = 2000
  });

  it('rethrows non-length errors', async () => {
    const client = makeClient(async () => {
      throw new Error('Internal server error 500');
    });
    await expect(embedWithFallback(['a', 'b'], client, undefined, 6000)).rejects.toThrow('500');
  });

  it('propagates abort', async () => {
    const controller = new AbortController();
    controller.abort();
    const client = makeClient(async () => [vec(1)]);
    await expect(embedWithFallback(['a'], client, controller.signal, 6000)).rejects.toThrow(
      'Aborted',
    );
  });

  it('rethrows rate-limit errors instead of splitting or swallowing them', async () => {
    // 429 的响应体也可能含 invalid_json 字样，不能被当成脏数据拆分/吞掉
    const client = makeClient(async () => {
      throw new Error('Embedding API error 429: {"error":{"code":"invalid_json"}}');
    });
    await expect(embedWithFallback(['a', 'b'], client, undefined, 6000)).rejects.toThrow(/429/);
  });

  it('bisects a batch on invalid_json and skips only the dirty item', async () => {
    const client = makeClient(async (texts) => {
      if (texts.some((text) => text.includes('DIRTY'))) {
        throw new Error('Embedding API error 400: {"error":{"code":"invalid_json"}}');
      }
      return texts.map((_, i) => vec(i));
    });
    const result = await embedWithFallback(['a', 'DIRTY', 'c', 'd'], client, undefined, 6000);
    expect(result[1]).toBeNull();
    expect(result[0]).not.toBeNull();
    expect(result[2]).not.toBeNull();
    expect(result[3]).not.toBeNull();
  });
});

describe('EmbeddingClient 429 backoff', () => {
  const makeConfig = () => ({
    id: 'test',
    name: 'test',
    apiType: 'openai-compatible' as const,
    baseUrl: 'https://example.com/v1/embeddings',
    apiKey: 'k',
    model: 'm',
    dimensions: 3,
    isActive: true,
  });

  it('waits for Retry-After and retries the request', async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        headers: { get: () => '3' },
        text: async () => '{"error":{"code":"pool_exhausted"}}',
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: { get: () => null },
        json: async () => ({ data: [{ index: 0, embedding: [1, 2, 3] }] }),
      });
    vi.stubGlobal('fetch', fetchMock);

    try {
      const client = new EmbeddingClient(makeConfig());
      const pending = client.embed(['a\ud800b']);
      await vi.advanceTimersByTimeAsync(3100);
      await expect(pending).resolves.toEqual([[1, 2, 3]]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      const body = JSON.parse((fetchMock.mock.calls[1][1] as RequestInit).body as string);
      // 孤立代理已在发送前清除
      expect(body.input).toEqual(['ab']);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});

describe('indexAllRepos rate-limit circuit breaker', () => {
  it('stops sending batches after a 429 and counts the remaining repos as errors', async () => {
    const embed = vi.fn(async () => {
      throw new Error('Embedding API error 429: {"error":{"code":"pool_exhausted"}}');
    });
    const client = { embed } as unknown as Parameters<typeof indexAllRepos>[1];
    const repos = Array.from({ length: 10 }, (_, i) => makeRepository(i + 1));

    const result = await indexAllRepos(repos, client, makeVectorService(), {
      batchSize: 2,
      embedConcurrency: 1,
      indexMode: 'description',
    });

    // 只有第一批被发送，后续批次被熔断，避免 429 雪崩
    expect(embed).toHaveBeenCalledTimes(1);
    expect(result.errors).toBe(10);
  });

  it('stops immediately on fatal local ONNX environment/initialization errors without repeating across all batches', async () => {
    const sharpError =
      'Could not load the "sharp" module using the darwin-arm64 runtime Possible solutions: - Ensure optional dependencies can be installed';
    expect(isFatalEmbeddingEnvironmentError(new Error(sharpError))).toBe(true);
    expect(
      isFatalEmbeddingEnvironmentError(
        new Error('ONNX model "bge-small-zh-v1.5" is not downloaded'),
      ),
    ).toBe(true);
    expect(
      isFatalEmbeddingEnvironmentError(new Error('ONNX worker exited unexpectedly (code 1)')),
    ).toBe(true);
    expect(isFatalEmbeddingEnvironmentError(new Error('Temporary network timeout'))).toBe(false);

    const embed = vi.fn(async () => {
      throw new Error(sharpError);
    });
    const readmeBatchFetcher = vi.fn(async (fullNames: string[]) => {
      return new Map(fullNames.map((name) => [name, `# ${name}`]));
    });
    const client = { embed } as unknown as Parameters<typeof indexAllRepos>[1];
    const repos = Array.from({ length: 10 }, (_, i) => makeRepository(i + 1));

    const result = await indexAllRepos(repos, client, makeVectorService(), {
      batchSize: 2,
      embedConcurrency: 1,
      indexMode: 'readme',
      readmeBatchFetcher,
    });

    expect(embed).toHaveBeenCalledTimes(1);
    expect(readmeBatchFetcher).toHaveBeenCalledTimes(1);
    expect(result.indexed).toBe(0);
    expect(result.errors).toBe(10);
    expect(result.error).toContain('Could not load the "sharp" module');
    expect(result.error).toContain('indexing stopped due to initialization error');
    expect(result.error).not.toContain('rate limit');
  });
});

describe('indexAllRepos streaming per-batch README fetches', () => {
  it('embeds and upserts batch 1 immediately after batch 1 READMEs finish, before fetching batch 2 (regression guard against whole-collection pre-fetch)', async () => {
    const repos = Array.from({ length: 6 }, (_, i) =>
      makeRepository(i + 1, { vector_indexed_at: undefined }),
    );
    const events: string[] = [];

    const readmeBatchFetcher = vi.fn(async (fullNames: string[]) => {
      events.push(`readme-batch:${fullNames.join(',')}`);
      return new Map(fullNames.map((name) => [name, `# README for ${name}`]));
    });
    const embed = vi.fn(async (texts: string[]) => {
      events.push(`embed:${texts.length}`);
      return texts.map((_, i) => vec(i));
    });
    const upsert = vi.fn(async (vectors: Array<{ id: string }>) => {
      events.push(`upsert:${vectors.map((v) => v.id).join(',')}`);
      return { upserted: vectors.length };
    });

    const progressPhases: string[] = [];
    const result = await indexAllRepos(
      repos,
      { embed } as unknown as Parameters<typeof indexAllRepos>[1],
      { upsert } as unknown as Parameters<typeof indexAllRepos>[2],
      {
        batchSize: 2,
        embedConcurrency: 1,
        indexMode: 'readme',
        readmeBatchFetcher,
        onProgress: (p) => progressPhases.push(`${p.phase}:${p.done}/${p.total}`),
      },
    );

    expect(result.indexed).toBe(6);
    expect(result.errors).toBe(0);
    expect(readmeBatchFetcher).toHaveBeenCalledTimes(3);
    // Batch 1 must embed & upsert BEFORE batch 2 README fetch starts
    expect(events.slice(0, 6)).toEqual([
      'readme-batch:owner/repo-1,owner/repo-2',
      'embed:2',
      'upsert:1,2',
      'readme-batch:owner/repo-3,owner/repo-4',
      'embed:2',
      'upsert:3,4',
    ]);
    // Embedded texts include README content
    expect(embed.mock.calls[0][0][0]).toContain('README:\n# README for owner/repo-1');
    // Progress reports readme, uploading, and embedding phases
    expect(progressPhases.some((p) => p.startsWith('readme:'))).toBe(true);
    expect(progressPhases.some((p) => p.startsWith('uploading:'))).toBe(true);
    expect(progressPhases.some((p) => p.startsWith('embedding:'))).toBe(true);
  });

  it('falls back to readmeFetcher when readmeBatchFetcher fails and produces identical buildEmbeddingText inputs', async () => {
    const repos = Array.from({ length: 3 }, (_, i) =>
      makeRepository(i + 1, { vector_indexed_at: undefined }),
    );
    const readmeByFullName = new Map(repos.map((r) => [r.full_name, `# Doc for ${r.full_name}`]));

    const batchEmbed = vi.fn(async (texts: string[]) => texts.map((_, i) => vec(i)));
    await indexAllRepos(
      repos,
      { embed: batchEmbed } as unknown as Parameters<typeof indexAllRepos>[1],
      makeVectorService(),
      {
        batchSize: 3,
        indexMode: 'readme',
        readmeBatchFetcher: vi.fn(async () => readmeByFullName),
      },
    );

    const fallbackEmbed = vi.fn(async (texts: string[]) => texts.map((_, i) => vec(i)));
    const readmeFetcher = vi.fn(
      async (owner: string, repo: string) => readmeByFullName.get(`${owner}/${repo}`) ?? '',
    );
    await indexAllRepos(
      repos,
      { embed: fallbackEmbed } as unknown as Parameters<typeof indexAllRepos>[1],
      makeVectorService(),
      {
        batchSize: 3,
        indexMode: 'readme',
        readmeBatchFetcher: vi.fn(async () => {
          throw new Error('GraphQL unavailable');
        }),
        readmeFetcher,
      },
    );

    expect(readmeFetcher).toHaveBeenCalledTimes(3);
    expect(fallbackEmbed.mock.calls[0][0]).toEqual(batchEmbed.mock.calls[0][0]);
  });

  it('stops further README fetches and embedding batches immediately on abort while preserving onRepoIndexed stamps for completed batches', async () => {
    const repos = Array.from({ length: 6 }, (_, i) =>
      makeRepository(i + 1, { vector_indexed_at: undefined }),
    );
    const controller = new AbortController();
    const indexedIds: number[] = [];

    const readmeBatchFetcher = vi.fn(async (fullNames: string[], signal?: AbortSignal) => {
      if (signal?.aborted) throw new Error('Aborted');
      return new Map(fullNames.map((name) => [name, `# ${name}`]));
    });
    const embed = vi.fn(async (texts: string[]) => texts.map((_, i) => vec(i)));
    const upsert = vi.fn(async (vectors: Array<{ id: string }>) => {
      // Abort right after batch 1 completes upsert
      controller.abort();
      return { upserted: vectors.length };
    });

    await expect(
      indexAllRepos(
        repos,
        { embed } as unknown as Parameters<typeof indexAllRepos>[1],
        { upsert } as unknown as Parameters<typeof indexAllRepos>[2],
        {
          batchSize: 2,
          embedConcurrency: 1,
          indexMode: 'readme',
          signal: controller.signal,
          readmeBatchFetcher,
          onRepoIndexed: (id) => indexedIds.push(id),
        },
      ),
    ).rejects.toThrow('Aborted');

    expect(readmeBatchFetcher).toHaveBeenCalledTimes(1);
    expect(embed).toHaveBeenCalledTimes(1);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(indexedIds).toEqual([1, 2]);
  });

  it('defaults embedConcurrency to 3, caps concurrent GraphQL README batches at 2, and prevents phase regression back to readme', async () => {
    const repos = Array.from({ length: 12 }, (_, i) =>
      makeRepository(i + 1, { vector_indexed_at: undefined }),
    );
    let activeReadmeFetches = 0;
    let maxConcurrentReadmeFetches = 0;
    let activeEmbeds = 0;
    let maxConcurrentEmbeds = 0;

    const readmeBatchFetcher = vi.fn(async (fullNames: string[]) => {
      activeReadmeFetches += 1;
      maxConcurrentReadmeFetches = Math.max(maxConcurrentReadmeFetches, activeReadmeFetches);
      await new Promise((r) => setTimeout(r, 15));
      activeReadmeFetches -= 1;
      return new Map(fullNames.map((name) => [name, `# ${name}`]));
    });

    const embed = vi.fn(async (texts: string[]) => {
      activeEmbeds += 1;
      maxConcurrentEmbeds = Math.max(maxConcurrentEmbeds, activeEmbeds);
      await new Promise((r) => setTimeout(r, 25));
      activeEmbeds -= 1;
      return texts.map((_, i) => vec(i));
    });

    const upsert = vi.fn(async (vectors: Array<{ id: string }>) => {
      return { upserted: vectors.length };
    });

    const phases: Array<{ phase: string; done: number; total: number }> = [];
    const result = await indexAllRepos(
      repos,
      { embed } as unknown as Parameters<typeof indexAllRepos>[1],
      { upsert } as unknown as Parameters<typeof indexAllRepos>[2],
      {
        batchSize: 2,
        // Omit embedConcurrency to verify default = 3
        indexMode: 'readme',
        readmeBatchFetcher,
        onProgress: (p) => phases.push({ phase: p.phase, done: p.done, total: p.total }),
      },
    );

    expect(result.indexed).toBe(12);
    expect(result.errors).toBe(0);
    // Bounded README semaphore allows 2 concurrent GraphQL README batches (no longer serialized to 1)
    expect(maxConcurrentReadmeFetches).toBe(2);
    // Default embedConcurrency = 3 allows 3 concurrent embed workers
    expect(maxConcurrentEmbeds).toBe(3);

    // Initial readme 0/12 emitted exactly once
    const initialReadmeEvents = phases.filter((p) => p.phase === 'readme' && p.done === 0);
    expect(initialReadmeEvents).toHaveLength(1);

    // No readme progress event may occur after uploading has begun
    const firstUploadIndex = phases.findIndex((p) => p.phase === 'uploading');
    expect(firstUploadIndex).toBeGreaterThan(0);
    expect(phases.slice(firstUploadIndex).some((p) => p.phase === 'readme')).toBe(false);
  });

  it('caps global REST README fallback concurrency at 5 across multiple concurrent workers', async () => {
    const repos = Array.from({ length: 24 }, (_, i) =>
      makeRepository(i + 1, { vector_indexed_at: undefined }),
    );
    let activeRest = 0;
    let maxActiveRest = 0;

    const readmeBatchFetcher = vi.fn(async () => {
      throw new Error('GraphQL unavailable');
    });
    const readmeFetcher = vi.fn(async (owner: string, repo: string) => {
      activeRest += 1;
      maxActiveRest = Math.max(maxActiveRest, activeRest);
      await new Promise((r) => setTimeout(r, 10));
      activeRest -= 1;
      return `# ${owner}/${repo}`;
    });
    const embed = vi.fn(async (texts: string[]) => texts.map((_, i) => vec(i)));

    const result = await indexAllRepos(
      repos,
      { embed } as unknown as Parameters<typeof indexAllRepos>[1],
      makeVectorService(),
      {
        batchSize: 6,
        embedConcurrency: 4,
        indexMode: 'readme',
        readmeBatchFetcher,
        readmeFetcher,
      },
    );

    expect(result.indexed).toBe(24);
    expect(result.errors).toBe(0);
    expect(readmeFetcher).toHaveBeenCalledTimes(24);
    // Shared global REST semaphore caps total concurrent REST requests at 5 (never 5 * 4 = 20)
    expect(maxActiveRest).toBeLessThanOrEqual(5);
    expect(maxActiveRest).toBeGreaterThan(1);
  });

  it('immediately aborts workers queued on the README semaphore while preserving completed batch stamps', async () => {
    const repos = Array.from({ length: 12 }, (_, i) =>
      makeRepository(i + 1, { vector_indexed_at: undefined }),
    );
    const controller = new AbortController();
    const indexedIds: number[] = [];

    let releaseHeld!: () => void;
    const heldGate = new Promise<void>((resolve) => {
      releaseHeld = resolve;
    });

    const readmeBatchFetcher = vi.fn(async (fullNames: string[], signal?: AbortSignal) => {
      if (signal?.aborted) throw new Error('Aborted');
      // Hold both semaphore slots (batches 2 & 3) so worker 4 stays queued on readmeBatchSemaphore
      if (fullNames[0] === 'owner/repo-3' || fullNames[0] === 'owner/repo-5') {
        await heldGate;
      }
      if (signal?.aborted) throw new Error('Aborted');
      return new Map(fullNames.map((name) => [name, `# ${name}`]));
    });
    const embed = vi.fn(async (texts: string[]) => texts.map((_, i) => vec(i)));
    const upsert = vi.fn(async (vectors: Array<{ id: string }>) => {
      controller.abort();
      releaseHeld();
      return { upserted: vectors.length };
    });

    await expect(
      indexAllRepos(
        repos,
        { embed } as unknown as Parameters<typeof indexAllRepos>[1],
        { upsert } as unknown as Parameters<typeof indexAllRepos>[2],
        {
          batchSize: 2,
          embedConcurrency: 4,
          indexMode: 'readme',
          signal: controller.signal,
          readmeBatchFetcher,
          onRepoIndexed: (id) => indexedIds.push(id),
        },
      ),
    ).rejects.toThrow('Aborted');

    // Batch 1 completed upsert and stamped [1, 2]; queued worker 4 aborted immediately without calling readmeBatchFetcher
    expect(indexedIds).toEqual([1, 2]);
    expect(readmeBatchFetcher).toHaveBeenCalledTimes(3);
  });

  it('significantly speeds up 1,000-repo simulated indexing with default concurrency (3) vs serial (1)', async () => {
    const repos = Array.from({ length: 1024 }, (_, i) =>
      makeRepository(i + 1, { vector_indexed_at: undefined }),
    );

    const runBench = async (embedConcurrency?: number) => {
      const readmeBatchFetcher = vi.fn(async (fullNames: string[]) => {
        await new Promise((r) => setTimeout(r, 4));
        return new Map(fullNames.map((name) => [name, `# ${name}`]));
      });
      const embed = vi.fn(async (texts: string[]) => {
        await new Promise((r) => setTimeout(r, 6));
        return texts.map((_, i) => vec(i));
      });
      const upsert = vi.fn(async (vectors: Array<{ id: string }>) => {
        await new Promise((r) => setTimeout(r, 2));
        return { upserted: vectors.length };
      });
      const start = performance.now();
      const result = await indexAllRepos(
        repos,
        { embed } as unknown as Parameters<typeof indexAllRepos>[1],
        { upsert } as unknown as Parameters<typeof indexAllRepos>[2],
        {
          batchSize: 32,
          embedConcurrency,
          indexMode: 'readme',
          readmeBatchFetcher,
        },
      );
      return { elapsedMs: performance.now() - start, result };
    };

    const serial = await runBench(1);
    const concurrent = await runBench(undefined); // default = 3

    expect(serial.result.indexed).toBe(1024);
    expect(concurrent.result.indexed).toBe(1024);
    expect(concurrent.elapsedMs).toBeLessThan(serial.elapsedMs * 0.65);
  });
});

describe('reconcileRemoteVectorIndexState', () => {
  const cfIdentity = 'cloudflare|openai|1536';

  it('recovers missing local index state from remote Vectorize without touching already-tracked edited repos', async () => {
    const repos: Repository[] = [
      // Repo 1: wiped local state, exists remotely (legacy v2/v3 metadata without indexed_at)
      makeRepository(1, {
        vector_indexed_at: undefined,
        vector_index_states: undefined,
        license: 'MIT',
      }),
      // Repo 2: already has local state AND was edited after indexing — must NOT be overwritten
      makeRepository(2, {
        vector_indexed_at: '2026-01-05T00:00:00.000Z',
        vector_indexed_identity: cfIdentity,
        vector_index_states: {
          [cfIdentity]: {
            indexedAt: '2026-01-05T00:00:00.000Z',
            license: 'MIT',
            formatVersion: EMBEDDING_FORMAT_VERSION,
          },
        },
        last_edited: '2026-02-01T00:00:00.000Z',
      }),
      // Repo 3: wiped local state, does NOT exist remotely
      makeRepository(3, {
        vector_indexed_at: undefined,
        vector_index_states: undefined,
      }),
    ];

    const getByIds = vi.fn(async (ids: string[]) => {
      // Only missing-state repos (1, 3) should be queried; repo 2 already has local state
      expect(ids).toEqual(['1', '3']);
      return [
        {
          id: '1',
          metadata: {
            full_name: 'owner/repo-1',
            description: 'Repository 1',
            language: 'TypeScript',
            stars: 10,
            tags: [],
            license: 'MIT',
          },
        },
      ];
    });

    const result = await reconcileRemoteVectorIndexState(
      repos,
      {
        getStatus: vi.fn().mockResolvedValue({ vectorCount: 2, dimensions: 1536 }),
        getByIds,
      },
      {
        currentIdentity: cfIdentity,
        expectedDimensions: 1536,
        now: '2026-08-27T00:00:00.000Z',
      },
    );

    expect(result.status).toBe('recovered');
    expect(result.recoveredCount).toBe(1);
    expect(result.patches).toHaveLength(1);
    expect(result.patches[0].id).toBe(1);
    expect(result.patches[0].patch.vector_index_states?.[cfIdentity]).toEqual({
      indexedAt: '2026-08-27T00:00:00.000Z',
      license: 'MIT',
      formatVersion: EMBEDDING_FORMAT_VERSION,
    });
  });

  it('returns worker-outdated when /get-by-ids responds with 404', async () => {
    const repos = [
      makeRepository(1, { vector_indexed_at: undefined, vector_index_states: undefined }),
    ];

    const result = await reconcileRemoteVectorIndexState(
      repos,
      {
        getStatus: vi.fn().mockResolvedValue({ vectorCount: 3000, dimensions: 1536 }),
        getByIds: vi.fn().mockRejectedValue(new WorkerApiError('Worker error 404: Not Found', 404)),
      },
      {
        currentIdentity: cfIdentity,
        expectedDimensions: 1536,
      },
    );

    expect(result.status).toBe('worker-outdated');
    expect(result.remoteVectorCount).toBe(3000);
    expect(result.patches).toEqual([]);
  });

  it('returns dimension-mismatch and refuses to recover when remote dimensions differ', async () => {
    const repos = [
      makeRepository(1, { vector_indexed_at: undefined, vector_index_states: undefined }),
    ];
    const getByIds = vi.fn();

    const result = await reconcileRemoteVectorIndexState(
      repos,
      {
        getStatus: vi.fn().mockResolvedValue({ vectorCount: 500, dimensions: 1024 }),
        getByIds,
      },
      {
        currentIdentity: cfIdentity,
        expectedDimensions: 1536,
      },
    );

    expect(result.status).toBe('dimension-mismatch');
    expect(result.remoteDimensions).toBe(1024);
    expect(getByIds).not.toHaveBeenCalled();
  });

  it('uses the stored format version when legacy remote metadata has no format_version', async () => {
    const repos = [
      makeRepository(1, { vector_indexed_at: undefined, vector_index_states: undefined }),
    ];

    const result = await reconcileRemoteVectorIndexState(
      repos,
      {
        getStatus: vi.fn().mockResolvedValue({ vectorCount: 1, dimensions: 1536 }),
        getByIds: vi.fn().mockResolvedValue([
          {
            id: '1',
            metadata: {
              full_name: 'owner/repo-1',
              description: 'Repository 1',
              language: 'TypeScript',
              stars: 10,
              tags: [],
              license: 'MIT',
            },
          },
        ]),
      },
      {
        currentIdentity: cfIdentity,
        expectedDimensions: 1536,
        currentFormatVersion: 2,
        now: '2026-08-27T00:00:00.000Z',
      },
    );

    expect(result.status).toBe('recovered');
    expect(result.patches[0].patch.vector_index_states?.[cfIdentity]?.formatVersion).toBe(2);
  });

  it('does not recover remote vectors tagged for a different index identity', async () => {
    const repos = [
      makeRepository(1, { vector_indexed_at: undefined, vector_index_states: undefined }),
    ];

    const result = await reconcileRemoteVectorIndexState(
      repos,
      {
        getStatus: vi.fn().mockResolvedValue({ vectorCount: 1, dimensions: 1536 }),
        getByIds: vi.fn().mockResolvedValue([
          {
            id: '1',
            metadata: {
              full_name: 'owner/repo-1',
              description: 'Repository 1',
              language: 'TypeScript',
              stars: 10,
              tags: [],
              index_identity: 'cloudflare|model-b|1536',
            },
          },
        ]),
      },
      {
        currentIdentity: cfIdentity,
        expectedDimensions: 1536,
      },
    );

    expect(result.status).toBe('remote-empty');
    expect(result.recoveredCount).toBe(0);
    expect(result.patches).toEqual([]);
  });
});
