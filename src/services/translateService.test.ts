import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { mockStoreState } = vi.hoisted(() => ({
  mockStoreState: {
    translationEngine: 'microsoft' as 'microsoft' | 'google' | 'ai',
    aiConfigs: [] as Array<{ id: string; name: string }>,
    activeAIConfig: null as string | null,
    language: 'zh' as 'zh' | 'en',
  },
}));

vi.mock('../store/useAppStore', () => ({
  useAppStore: { getState: () => mockStoreState },
}));

vi.mock('./aiService', () => ({
  AIService: vi.fn(),
}));

import { translateText, translateBatch } from './translateService';

interface MockFetchOptions {
  /** 模拟响应体：json() 的返回值（针对微软引擎）。 */
  msBody?: Array<{ translations?: Array<{ text?: string }> }>;
  /** 模拟响应体：json() 的返回值（针对 Google 引擎，直接透传）。 */
  rawBody?: unknown;
  /** json() 挂起直到 signal 中止（模拟慢速 body 读取）。 */
  hangBody?: boolean;
  status?: number;
}

const createMockResponse = (init: RequestInit, options: MockFetchOptions) => {
  const signal = init.signal as AbortSignal;
  const ok = (options.status ?? 200) < 400;
  const json = (): Promise<unknown> => {
    if (options.hangBody) {
      // 模拟真实 fetch 行为：读取 body 期间 signal 中止会以 AbortError 拒绝
      return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
          once: true,
        });
      });
    }
    return Promise.resolve(options.msBody ?? options.rawBody ?? []);
  };
  return { ok, status: options.status ?? 200, json } as unknown as Response;
};

const installFetch = (
  options: MockFetchOptions | ((url: string, init: RequestInit) => MockFetchOptions),
) => {
  const fetchMock = vi.fn(async (_url: string | URL, init: RequestInit = {}) => {
    const resolved = typeof options === 'function' ? options(String(_url), init) : options;
    return createMockResponse(init, resolved);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

describe('translateService', () => {
  beforeEach(() => {
    mockStoreState.translationEngine = 'microsoft';
    mockStoreState.aiConfigs = [];
    mockStoreState.activeAIConfig = null;
    mockStoreState.language = 'zh';
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('microsoft engine: requests the new auth-free endpoint and maps the response', async () => {
    const fetchMock = installFetch({
      msBody: [{ translations: [{ text: '你好，世界' }] }],
    });

    const result = await translateText({ text: 'Hello world', to: 'zh', from: 'en' });

    expect(result.translatedText).toBe('你好，世界');
    const [calledUrl, callInit] = fetchMock.mock.calls[0];
    const init = callInit as RequestInit;
    expect(String(calledUrl)).toContain('https://edge.microsoft.com/translate/translatetext');
    expect(String(calledUrl)).toContain('from=en');
    expect(String(calledUrl)).toContain('to=zh-Hans');
    expect(String(calledUrl)).toContain('isEnterpriseClient=false');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual(['Hello world']);
    // 新端点无需鉴权头
    expect((init.headers as Record<string, string>)['Authorization']).toBeUndefined();
  });

  it('microsoft engine: leaves from empty for auto-detection', async () => {
    const fetchMock = installFetch({ msBody: [{ translations: [{ text: '你好' }] }] });

    await translateText({ text: 'Hello', to: 'zh' });

    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain('from=&');
    expect(url).toContain('to=zh-Hans');
  });

  it('google engine: posts to dict-chrome-ex and normalizes both response shapes', async () => {
    mockStoreState.translationEngine = 'google';

    const pairs = installFetch({ rawBody: [['你好世界', 'en']] });
    const r1 = await translateText({ text: 'Hello world', to: 'zh' });
    expect(r1.translatedText).toBe('你好世界');
    expect(String(pairs.mock.calls[0][0])).toContain('client=dict-chrome-ex');
    expect(String(pairs.mock.calls[0][0])).toContain('sl=auto&tl=zh-CN');
    // body 为 q=… 表单
    const googleInit = pairs.mock.calls[0][1] as RequestInit;
    expect(String(googleInit.body)).toBe('q=Hello+world');

    // 显式 sl 时接口返回裸字符串数组，同样要能归一化
    const flat = installFetch({ rawBody: ['你好世界'] });
    const r2 = await translateText({ text: 'Hello world', to: 'zh', from: 'en' });
    expect(r2.translatedText).toBe('你好世界');
    expect(String(flat.mock.calls[0][0])).toContain('sl=en');
  });

  it('google engine: chunks large batches into multiple requests', async () => {
    mockStoreState.translationEngine = 'google';
    const texts = Array.from({ length: 25 }, (_, i) => `text ${i}`);
    const fetchMock = installFetch({
      rawBody: [['translated', 'en']],
    });
    // 每次请求返回与该请求条数相同的译文
    fetchMock.mockImplementation(async (_url: string | URL, init: RequestInit = {}) => {
      const count = String(init.body)
        .split('&')
        .filter((p) => p.startsWith('q=')).length;
      return createMockResponse(init, {
        rawBody: Array.from({ length: count }, () => ['translated', 'en']),
      });
    });

    const results = await translateBatch(texts, 'zh', 'en');

    expect(results).toHaveLength(25);
    // 20 条上限 → 至少 2 个请求
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('html textType: protects inline <code> with placeholders and restores them', async () => {
    const fetchMock = installFetch({
      msBody: [{ translations: [{ text: '运行 {0} 以安装依赖' }] }],
    });

    const result = await translateText({
      text: 'Run <code>npm install</code> to install dependencies',
      to: 'zh',
      from: 'en',
      textType: 'html',
    });

    // 请求里是占位符而非代码标签
    const protectInit = fetchMock.mock.calls[0][1] as RequestInit;
    expect(JSON.parse(String(protectInit.body))).toEqual(['Run {0} to install dependencies']);
    // 译文中占位符被还原回 <code>
    expect(result.translatedText).toBe('运行 <code>npm install</code> 以安装依赖');
  });

  it('html textType: falls back to the original text when a placeholder is lost', async () => {
    installFetch({ msBody: [{ translations: [{ text: '运行 以安装依赖' }] }] });

    const original = 'Run <code>npm install</code> to install dependencies';
    const result = await translateText({ text: original, to: 'zh', from: 'en', textType: 'html' });

    expect(result.translatedText).toBe(original);
  });

  it('html textType: inserts code containing $ sequences verbatim on restore', async () => {
    installFetch({ msBody: [{ translations: [{ text: '运行 {0} 处理文本' }] }] });

    const result = await translateText({
      text: "Run <code>sed 's/a/$&/' file</code> to process text",
      to: 'zh',
      from: 'en',
      textType: 'html',
    });

    // $& 不能被解释为"整个匹配"，必须原样还原
    expect(result.translatedText).toBe("运行 <code>sed 's/a/$&/' file</code> 处理文本");
  });

  it('timeout during a delayed body read is classified as a transient error and retried, then surfaced as timeout', async () => {
    vi.useFakeTimers();
    const fetchMock = installFetch({ hangBody: true });

    const promise = translateText({ text: 'Hello world', to: 'zh', from: 'en' });
    const assertion = expect(promise).rejects.toThrow('Request timed out after 20000ms');

    // 3 次尝试 × 20s 超时 + 两次退避 sleep（1s + 2s）
    await vi.advanceTimersByTimeAsync(3 * 20_000 + 3_000);
    await assertion;

    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('caller abort is rethrown as AbortError and not retried', async () => {
    const fetchMock = installFetch({ msBody: [{ translations: [{ text: 'x' }] }] });
    fetchMock.mockImplementation(async (_url: string | URL, init: RequestInit = {}) => {
      const signal = init.signal as AbortSignal;
      if (signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      return createMockResponse(init, { msBody: [{ translations: [{ text: 'x' }] }] });
    });

    const controller = new AbortController();
    controller.abort();

    await expect(
      translateText({ text: 'Hello', to: 'zh', from: 'en', signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('transient HTTP errors (5xx) are retried, non-transient (4xx) are not', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const fetchMock = vi.fn(async (_url: string | URL, init: RequestInit = {}) => {
      calls += 1;
      if (calls <= 2) return createMockResponse(init, { status: 500 });
      return createMockResponse(init, { status: 400 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const promise = translateText({ text: 'Hello', to: 'zh', from: 'en' });
    const assertion = expect(promise).rejects.toThrow('Translation failed: 400');
    await vi.advanceTimersByTimeAsync(3_000);
    await assertion;

    // 500 → 重试；400 → 立即抛出
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('ai engine without an active AI config fails with a setup hint', async () => {
    vi.useFakeTimers();
    mockStoreState.translationEngine = 'ai';
    const fetchMock = installFetch({ msBody: [] });

    const promise = translateText({ text: 'Hello', to: 'zh', from: 'en' });
    const assertion = expect(promise).rejects.toThrow('AI 翻译引擎未就绪');
    await vi.advanceTimersByTimeAsync(3_000);
    await assertion;

    // AI 引擎不走直连接口
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('empty batch returns immediately without any request', async () => {
    const fetchMock = installFetch({ msBody: [] });
    expect(await translateBatch([], 'zh')).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('google engine: executes chunks with bounded concurrency and preserves order on out-of-order responses', async () => {
    mockStoreState.translationEngine = 'google';
    // 100 条文本 -> Google 每批 20 条，共 5 个分块（并发上限 4）
    const texts = Array.from({ length: 100 }, (_, i) => `item-${i}`);
    const resolvers: Array<() => void> = [];
    let notifyFifthStarted!: () => void;
    const fifthStarted = new Promise<void>((resolve) => {
      notifyFifthStarted = resolve;
    });
    let inFlight = 0;
    let maxInFlight = 0;

    const fetchMock = vi.fn(async (_url: string | URL, init: RequestInit = {}) => {
      const params = new URLSearchParams(String(init.body));
      const queries = params.getAll('q');
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      if (resolvers.length === 4) {
        notifyFifthStarted();
      }
      await new Promise<void>((resolve) => {
        resolvers.push(resolve);
      });
      inFlight -= 1;
      return createMockResponse(init, {
        rawBody: queries.map((q) => [`zh:${q}`, 'en']),
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const pending = translateBatch(texts, 'zh', 'en');
    // 初始最多并发启动 4 个分块，第 5 个在队列等待
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(maxInFlight).toBe(4);

    // 乱序完成：先完成第 4 个，等待第 5 个分块真正启动
    resolvers[3]();
    await fifthStarted;
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(maxInFlight).toBe(4);

    resolvers[1]();
    resolvers[4]();
    resolvers[0]();
    resolvers[2]();

    const results = await pending;
    expect(results.map((r) => r.translatedText)).toEqual(texts.map((t) => `zh:${t}`));
  });

  it('ai engine: executes chunks with bounded concurrency and preserves order on out-of-order responses', async () => {
    mockStoreState.translationEngine = 'ai';
    mockStoreState.aiConfigs = [{ id: 'cfg-1', name: 'Test AI' }];
    mockStoreState.activeAIConfig = 'cfg-1';

    // 45 条文本 -> AI 每批 10 条，共 5 个分块（并发上限 3）
    const texts = Array.from({ length: 45 }, (_, i) => `para-${i}`);
    const resolvers: Array<() => void> = [];
    const startedSignals = Array.from({ length: 5 }, () => {
      let notify!: () => void;
      const promise = new Promise<void>((resolve) => {
        notify = resolve;
      });
      return { promise, notify };
    });
    let inFlight = 0;
    let maxInFlight = 0;

    const { AIService } = await import('./aiService');
    const translateTextsMock = vi.fn(async (chunk: string[]) => {
      const idx = resolvers.length;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      startedSignals[idx]?.notify();
      await new Promise<void>((resolve) => {
        resolvers.push(resolve);
      });
      inFlight -= 1;
      return chunk.map((t) => `ai:${t}`);
    });
    vi.mocked(AIService).mockImplementation(function () {
      return { translateTexts: translateTextsMock } as unknown as InstanceType<typeof AIService>;
    } as unknown as typeof AIService);

    const pending = translateBatch(texts, 'zh', 'en');
    expect(translateTextsMock).toHaveBeenCalledTimes(3);
    expect(maxInFlight).toBe(3);

    // 乱序完成前 3 个分块中的第 2 个，触发第 4 个分块启动
    resolvers[1]();
    await startedSignals[3].promise;
    expect(translateTextsMock).toHaveBeenCalledTimes(4);

    resolvers[2]();
    await startedSignals[4].promise;
    expect(translateTextsMock).toHaveBeenCalledTimes(5);
    expect(maxInFlight).toBe(3);

    resolvers[0]();
    resolvers[3]();
    resolvers[4]();

    const results = await pending;
    expect(results.map((r) => r.translatedText)).toEqual(texts.map((t) => `ai:${t}`));
  });

  it('ai engine: isolates oversized split chunks into separate single-item requests', async () => {
    mockStoreState.translationEngine = 'ai';
    mockStoreState.aiConfigs = [{ id: 'cfg-1', name: 'Test AI' }];
    mockStoreState.activeAIConfig = 'cfg-1';

    const oversized = `${'a'.repeat(40_000)}\n${'b'.repeat(20_000)}`;
    const receivedChunkSizes: number[] = [];

    const { AIService } = await import('./aiService');
    const translateTextsMock = vi.fn(async (chunk: string[]) => {
      receivedChunkSizes.push(chunk.length);
      return chunk.map((t) => `ai:${t.length}`);
    });
    vi.mocked(AIService).mockImplementation(function () {
      return { translateTexts: translateTextsMock } as unknown as InstanceType<typeof AIService>;
    } as unknown as typeof AIService);

    const results = await translateBatch(['short-1', oversized, 'short-2'], 'zh', 'en');

    // short-1 -> [short-1], oversized -> 2 个独立 [chunk], short-2 -> [short-2]
    expect(receivedChunkSizes).toEqual([1, 1, 1, 1]);
    expect(results.map((r) => r.translatedText)).toEqual(['ai:7', 'ai:40000', 'ai:20000', 'ai:7']);
  });

  it('google engine: aborts in-flight chunks and stops launching remaining chunks when signal aborts', async () => {
    mockStoreState.translationEngine = 'google';
    // 120 条文本 -> 6 个分块（并发上限 4），中止后第 5、6 块不应启动
    const texts = Array.from({ length: 120 }, (_, i) => `seg-${i}`);
    const controller = new AbortController();
    let started = 0;

    const fetchMock = vi.fn(async (_url: string | URL, init: RequestInit = {}) => {
      started += 1;
      const signal = init.signal as AbortSignal;
      return await new Promise<Response>((_, reject) => {
        if (signal.aborted) {
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {
          once: true,
        });
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const promise = translateBatch(texts, 'zh', 'en', controller.signal);
    expect(started).toBe(4);
    controller.abort();

    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    expect(started).toBe(4);
  });

  it('microsoft engine: schedules multiple outer batches with bounded concurrency and preserves order', async () => {
    mockStoreState.translationEngine = 'microsoft';
    // 250 条文本 -> 外层每批 100 条，共 3 个分块（并发上限 3）
    const texts = Array.from({ length: 250 }, (_, i) => `ms-${i}`);
    const resolvers: Array<() => void> = [];
    let inFlight = 0;
    let maxInFlight = 0;

    const fetchMock = vi.fn(async (_url: string | URL, init: RequestInit = {}) => {
      const payload = JSON.parse(String(init.body)) as string[];
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise<void>((resolve) => {
        resolvers.push(resolve);
      });
      inFlight -= 1;
      return createMockResponse(init, {
        msBody: payload.map((text) => ({ translations: [{ text: `zh:${text}` }] })),
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const pending = translateBatch(texts, 'zh', 'en');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(maxInFlight).toBe(3);

    // 乱序完成
    resolvers[1]();
    resolvers[2]();
    resolvers[0]();

    const results = await pending;
    expect(results.map((r) => r.translatedText)).toEqual(texts.map((t) => `zh:${t}`));
  });
});
