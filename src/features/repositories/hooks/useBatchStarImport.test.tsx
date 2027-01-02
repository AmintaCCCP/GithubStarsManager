import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useBatchStarImport } from './useBatchStarImport';
import {
  GitHubArchivedRepositoryError,
  GitHubTokenPermissionError,
} from '../../../services/githubApi';
import { createRepositorySlice } from '../../../store/slices/repositorySlice';
import { initialSearchFilters } from '../../../store/schema';
import type { Repository } from '../../../types';

const mocks = vi.hoisted(() => ({
  token: 'token',
  language: 'zh',
  addRepositories: vi.fn(),
  getRepositoryDetails: vi.fn(),
  isRepositoryStarred: vi.fn(),
  starRepository: vi.fn(),
  forceSyncToBackend: vi.fn(),
  translateBatch: vi.fn(),
}));
vi.mock('../../../store/useAppStore', () => ({
  useAppStore: (selector: (state: unknown) => unknown) =>
    selector({
      githubToken: mocks.token,
      language: mocks.language,
      addRepositories: mocks.addRepositories,
    }),
}));
vi.mock('../../../services/githubApiFactory', () => ({ createGitHubApiService: () => mocks }));
vi.mock('../../../services/autoSync', () => ({ forceSyncToBackend: mocks.forceSyncToBackend }));
vi.mock('../../../services/translateService', () => ({ translateBatch: mocks.translateBatch }));

const detail = (owner: string, name: string) => ({
  id: 1,
  name,
  full_name: `${owner}/${name}`,
  description: 'A repository',
  html_url: `https://github.com/${owner}/${name}`,
  stargazers_count: 10,
  forks_count: 0,
  forks: 0,
  language: 'TypeScript',
  topics: [],
  license: 'MIT',
  owner: { login: owner, avatar_url: '' },
  created_at: '',
  updated_at: '',
  pushed_at: '',
});

describe('useBatchStarImport', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.token = 'token';
    mocks.language = 'zh';
    mocks.getRepositoryDetails.mockImplementation(async (owner, name) => detail(owner, name));
    mocks.isRepositoryStarred.mockResolvedValue(false);
    mocks.starRepository.mockResolvedValue(undefined);
    mocks.forceSyncToBackend.mockResolvedValue(undefined);
    mocks.translateBatch.mockResolvedValue([]);
  });

  it('extracts seven unique repositories from a video summary without starring on preview', async () => {
    const names = [
      'hypit-ai/hypit',
      'oraen/oraenView',
      'Vincentwei1021/anything2explainer',
      'lanxiuyun/Catrace',
      'CialloKing/ba-click-fx',
      'CialloKing/ba-click-fx-desktop',
      'jslxxgyy/EarthQuakeWarning',
    ];
    const text = `本期视频中提到的一些内容： [anything2explainer](https://search.bilibili.com/all?keyword=anything2explainer)\n${names
      .map((name) => `项目说明 [https://github.com/${name}](https://github.com/${name})`)
      .join('\n')}`;
    const { result } = renderHook(() => useBatchStarImport());
    await act(() => result.current.preview(text));
    expect(result.current.rows.map((row) => row.detail?.full_name)).toEqual(names);
    expect(result.current.duplicateCount).toBe(7);
    expect(result.current.rows.every((row) => row.selected)).toBe(true);
    expect(mocks.starRepository).not.toHaveBeenCalled();
  });

  it('keeps already-starred and inaccessible repositories out of the selection', async () => {
    mocks.isRepositoryStarred.mockResolvedValue(true);
    mocks.getRepositoryDetails.mockRejectedValueOnce(new Error('GitHub API error: 404 Not Found'));
    const { result } = renderHook(() => useBatchStarImport());
    await act(() =>
      result.current.preview('https://github.com/owner/missing https://github.com/owner/existing'),
    );
    expect(result.current.rows.map((row) => row.status)).toEqual([
      'unavailable',
      'already-starred',
    ]);
    await act(() => result.current.starSelected());
    expect(mocks.starRepository).not.toHaveBeenCalled();
  });

  it('explains a token permission failure during preview', async () => {
    mocks.isRepositoryStarred.mockRejectedValueOnce(new GitHubTokenPermissionError());
    const { result } = renderHook(() => useBatchStarImport());
    await act(() => result.current.preview('https://github.com/owner/repo'));
    expect(result.current.rows[0].status).toBe('unavailable');
    expect(result.current.rows[0].error).toMatch(/Starring|starring/i);
  });

  it('explains a token permission failure during starring', async () => {
    mocks.starRepository.mockRejectedValueOnce(new GitHubTokenPermissionError());
    const { result } = renderHook(() => useBatchStarImport());
    await act(() => result.current.preview('https://github.com/owner/repo'));
    await act(() => result.current.starSelected());
    expect(result.current.rows[0].status).toBe('failed');
    expect(result.current.rows[0].error).toMatch(/Starring|starring/i);
  });

  it('explains an archived repository restriction when starring rejects with GitHubArchivedRepositoryError', async () => {
    mocks.starRepository.mockRejectedValueOnce(new GitHubArchivedRepositoryError());
    const { result } = renderHook(() => useBatchStarImport());
    await act(() =>
      result.current.preview('https://github.com/owner/archived https://github.com/owner/active'),
    );
    await act(() => result.current.starSelected());
    expect(result.current.rows[0].status).toBe('failed');
    expect(result.current.rows[0].selected).toBe(false);
    expect(result.current.rows[0].error).toBe(
      '该仓库已归档，GitHub 限制了对其的 Star/Unstar 操作。',
    );
    expect(result.current.rows[1].status).toBe('starred');
  });

  it('pre-guards archived repositories during starSelected without calling starRepository', async () => {
    mocks.getRepositoryDetails.mockImplementationOnce(async (owner, name) => ({
      ...detail(owner, name),
      archived: true,
    }));
    const { result } = renderHook(() => useBatchStarImport());
    await act(() => result.current.preview('https://github.com/owner/archived-repo'));
    await act(() => result.current.starSelected());
    expect(mocks.starRepository).not.toHaveBeenCalled();
    expect(result.current.rows[0].status).toBe('failed');
    expect(result.current.rows[0].error).toBe(
      '该仓库已归档，GitHub 限制了对其的 Star/Unstar 操作。',
    );
  });

  it('requires selection for bare names and renamed repositories, and deduplicates canonical names', async () => {
    mocks.getRepositoryDetails.mockImplementation(async (_owner, name) =>
      detail('new-owner', name),
    );
    const { result } = renderHook(() => useBatchStarImport());
    await act(() => result.current.preview('old-owner/repo https://github.com/new-owner/repo'));
    expect(result.current.rows).toHaveLength(1);
    expect(result.current.rows[0].selected).toBe(false);
    expect(result.current.duplicateCount).toBe(1);
    act(() => result.current.toggleRow(0));
    await act(() => result.current.starSelected());
    expect(mocks.starRepository).toHaveBeenCalledWith('new-owner', 'repo', expect.any(AbortSignal));
  });

  it('records partial success and syncs only successfully starred repositories', async () => {
    mocks.starRepository.mockRejectedValueOnce(new Error('Forbidden'));
    const { result } = renderHook(() => useBatchStarImport());
    await act(() =>
      result.current.preview('https://github.com/owner/first https://github.com/owner/second'),
    );
    await act(() => result.current.starSelected());
    expect(result.current.rows.map((row) => row.status)).toEqual(['failed', 'starred']);
    expect(mocks.addRepositories).toHaveBeenCalledTimes(1);
    expect(mocks.addRepositories.mock.calls[0][0]).toHaveLength(1);
    expect(mocks.addRepositories.mock.calls[0][0][0].full_name).toBe('owner/second');
    expect(mocks.forceSyncToBackend).toHaveBeenCalledWith({ reportFailures: true });
    expect(mocks.forceSyncToBackend).toHaveBeenCalledTimes(1);
  });

  it('does not report a successful GitHub star as failed when backend sync fails', async () => {
    mocks.forceSyncToBackend.mockRejectedValueOnce(new Error('Offline'));
    const { result } = renderHook(() => useBatchStarImport());
    await act(() => result.current.preview('https://github.com/owner/repo'));
    await act(() => result.current.starSelected());
    expect(result.current.rows[0].status).toBe('starred');
    expect(result.current.syncError).toBe('网络连接失败，请检查网络设置后重试。');
  });

  it('rejects empty extraction and oversized batches before network requests', async () => {
    const { result } = renderHook(() => useBatchStarImport());
    await act(() => result.current.preview('https://search.bilibili.com/all'));
    expect(result.current.inputError).toBe('no-repositories');
    await act(() =>
      result.current.preview(
        Array.from({ length: 501 }, (_, i) => `https://github.com/owner/repo${i}`).join('\n'),
      ),
    );
    expect(result.current.inputError).toBe('too-many-repositories');
    expect(mocks.getRepositoryDetails).not.toHaveBeenCalled();
  });

  it('resets stale duplicateCount when a later preview fails validation', async () => {
    const { result } = renderHook(() => useBatchStarImport());
    await act(() =>
      result.current.preview('https://github.com/owner/repo https://github.com/owner/repo'),
    );
    expect(result.current.duplicateCount).toBe(1);

    await act(() => result.current.preview('no repositories here'));
    expect(result.current.inputError).toBe('no-repositories');
    expect(result.current.duplicateCount).toBe(0);
  });

  it('selects and inverts only repositories that can still be starred', async () => {
    mocks.isRepositoryStarred.mockResolvedValueOnce(true);
    const { result } = renderHook(() => useBatchStarImport());
    await act(() =>
      result.current.preview('https://github.com/owner/first https://github.com/owner/second'),
    );
    expect(result.current.rows.map((row) => row.status)).toEqual(['already-starred', 'ready']);

    act(() => result.current.selectAll());
    expect(result.current.rows.map((row) => row.selected)).toEqual([false, true]);
    act(() => result.current.invertSelection());
    expect(result.current.rows.map((row) => row.selected)).toEqual([false, false]);
    act(() => result.current.invertSelection());
    expect(result.current.rows.map((row) => row.selected)).toEqual([false, true]);
  });

  it('translates descriptions into the interface language and reverts by toggling', async () => {
    mocks.translateBatch.mockResolvedValue([{ translatedText: '一个仓库', detectedLanguage: '' }]);
    const { result } = renderHook(() => useBatchStarImport());
    await act(() => result.current.preview('https://github.com/owner/repo'));

    await act(() => result.current.toggleTranslations());
    expect(mocks.translateBatch).toHaveBeenCalledWith(
      ['A repository'],
      'zh',
      undefined,
      undefined,
      'plain',
    );
    expect(result.current.translations).toEqual({ 'owner/repo': '一个仓库' });
    expect(result.current.translationsVisible).toBe(true);
    expect(result.current.translationError).toBe('');

    await act(() => result.current.toggleTranslations());
    expect(result.current.translationsVisible).toBe(false);

    await act(() => result.current.toggleTranslations());
    expect(result.current.translationsVisible).toBe(true);
    expect(mocks.translateBatch).toHaveBeenCalledTimes(1);
  });

  it('keeps same-language descriptions original without a translation request', async () => {
    mocks.getRepositoryDetails.mockImplementation(async (owner, name) => ({
      ...detail(owner, name),
      description: '中文描述',
    }));
    const { result } = renderHook(() => useBatchStarImport());
    await act(() => result.current.preview('https://github.com/owner/repo'));

    await act(() => result.current.toggleTranslations());
    expect(mocks.translateBatch).not.toHaveBeenCalled();
    expect(result.current.translations).toEqual({});
    expect(result.current.translationsVisible).toBe(true);
  });

  it('reports translation failures and stays on the original descriptions', async () => {
    mocks.translateBatch.mockRejectedValue(new Error('Translation failed: 429'));
    const { result } = renderHook(() => useBatchStarImport());
    await act(() => result.current.preview('https://github.com/owner/repo'));

    await act(() => result.current.toggleTranslations());
    expect(result.current.translationsVisible).toBe(false);
    expect(result.current.translations).toEqual({});
    expect(result.current.translationError).toBe('请求过于频繁，已触发限流，请稍后再试。');
  });

  it('resets translation state when the preview is re-run or cleared', async () => {
    mocks.translateBatch.mockResolvedValue([{ translatedText: '一个仓库', detectedLanguage: '' }]);
    const { result } = renderHook(() => useBatchStarImport());
    await act(() => result.current.preview('https://github.com/owner/repo'));
    await act(() => result.current.toggleTranslations());
    expect(result.current.translationsVisible).toBe(true);

    await act(() => result.current.preview('https://github.com/owner/other'));
    expect(result.current.translations).toEqual({});
    expect(result.current.translationsVisible).toBe(false);

    await act(() => result.current.toggleTranslations());
    act(() => result.current.clearPreview());
    expect(result.current.translations).toEqual({});
    expect(result.current.translationsVisible).toBe(false);
  });

  it('supersedes an in-flight preview when called with supersede: true', async () => {
    let resolveFirst!: (value: ReturnType<typeof detail>) => void;
    mocks.getRepositoryDetails
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(async (owner, name) => detail(owner, name));

    const { result } = renderHook(() => useBatchStarImport());
    let firstPromise!: Promise<void>;
    act(() => {
      firstPromise = result.current.preview('https://github.com/owner/first');
    });

    expect(result.current.isResolving).toBe(true);

    await act(() => result.current.preview('https://github.com/owner/second', { supersede: true }));
    expect(result.current.isResolving).toBe(false);
    expect(result.current.rows.map((row) => row.detail?.full_name)).toEqual(['owner/second']);

    await act(async () => {
      resolveFirst(detail('owner', 'first'));
      await firstPromise;
    });

    expect(result.current.isResolving).toBe(false);
    expect(result.current.rows.map((row) => row.detail?.full_name)).toEqual(['owner/second']);
  });

  it('stars 30 selected repositories with bounded concurrency (<= 3), >= 2.5x speedup, error isolation, and a single Zustand repositories write', async () => {
    const LATENCY_MS = 20;
    const ITEM_COUNT = 30;
    const links = Array.from(
      { length: ITEM_COUNT },
      (_, i) => `https://github.com/owner/repo-${i + 1}`,
    ).join('\n');

    mocks.getRepositoryDetails.mockImplementation(async (owner: string, name: string) => ({
      ...detail(owner, name),
      id: Number(name.split('-')[1]),
    }));

    // Wire addRepositories to a real repositorySlice to count exact Zustand state writes
    const sliceState: Record<string, unknown> = {
      repositories: [] as Repository[],
      searchResults: [] as Repository[],
      searchFilters: { ...initialSearchFilters },
    };
    let storeWriteCount = 0;
    const set = (partial: unknown) => {
      const next =
        typeof partial === 'function'
          ? (partial as (s: Record<string, unknown>) => Record<string, unknown>)(sliceState)
          : (partial as Record<string, unknown>);
      if (next !== sliceState) {
        storeWriteCount += 1;
        Object.assign(sliceState, next);
      }
    };
    const slice = createRepositorySlice(set as never, (() => sliceState) as never);
    mocks.addRepositories.mockImplementation((repos: Repository[]) => slice.addRepositories(repos));

    let inFlight = 0;
    let peakInFlight = 0;
    mocks.starRepository.mockImplementation(async (_owner: string, name: string) => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      try {
        await new Promise((resolve) => setTimeout(resolve, LATENCY_MS));
        if (name === 'repo-4') throw new GitHubArchivedRepositoryError();
        if (name === 'repo-9') throw new GitHubTokenPermissionError();
        if (name === 'repo-15') throw new Error('network timeout');
      } finally {
        inFlight -= 1;
      }
    });

    const { result } = renderHook(() => useBatchStarImport());
    await act(() => result.current.preview(links));
    expect(result.current.rows).toHaveLength(ITEM_COUNT);

    const start = performance.now();
    await act(() => result.current.starSelected());
    const elapsedMs = performance.now() - start;
    const serialBaselineMs = ITEM_COUNT * LATENCY_MS;

    expect(peakInFlight).toBeGreaterThan(1);
    expect(peakInFlight).toBeLessThanOrEqual(3);
    expect(elapsedMs).toBeLessThan(serialBaselineMs / 2.5);

    // Exactly 1 batched store commit for all 27 succeeded repositories
    expect(mocks.addRepositories).toHaveBeenCalledTimes(1);
    expect(storeWriteCount).toBe(1);
    expect(sliceState.repositories as Repository[]).toHaveLength(ITEM_COUNT - 3);
    expect(mocks.forceSyncToBackend).toHaveBeenCalledTimes(1);

    // Verify per-item error classifications are preserved
    expect(result.current.rows[3]).toMatchObject({
      status: 'failed',
      error: '该仓库已归档，GitHub 限制了对其的 Star/Unstar 操作。',
    });
    expect(result.current.rows[8].status).toBe('failed');
    expect(result.current.rows[8].error).toMatch(/Starring|starring/i);
    expect(result.current.rows[14]).toMatchObject({
      status: 'failed',
      error: '请求超时，请检查网络连接后重试。',
    });
    expect(result.current.rows.filter((r) => r.status === 'starred')).toHaveLength(ITEM_COUNT - 3);
  });

  it('aborts remaining starSelected requests on external AbortError without recording raw Aborted failure errors', async () => {
    const links = Array.from(
      { length: 6 },
      (_, i) => `https://github.com/owner/cancel-repo-${i + 1}`,
    ).join('\n');
    mocks.getRepositoryDetails.mockImplementation(async (owner: string, name: string) => ({
      ...detail(owner, name),
      id: 100 + Number(name.split('-')[2]),
    }));

    const signals: Array<AbortSignal | undefined> = [];
    mocks.starRepository.mockImplementation(
      async (_owner: string, name: string, signal?: AbortSignal) => {
        signals.push(signal);
        if (name === 'cancel-repo-1') return;
        if (name === 'cancel-repo-2') {
          const abortErr = new Error('Aborted');
          abortErr.name = 'AbortError';
          throw abortErr;
        }
        await new Promise<void>((_resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () => {
              const abortErr = new Error('Aborted');
              abortErr.name = 'AbortError';
              reject(abortErr);
            },
            { once: true },
          );
        });
      },
    );

    const { result } = renderHook(() => useBatchStarImport());
    await act(() => result.current.preview(links));
    await act(() => result.current.starSelected());

    expect(mocks.starRepository).toHaveBeenCalledTimes(3);
    expect(signals.every((signal) => signal?.aborted)).toBe(true);
    expect(mocks.addRepositories).toHaveBeenCalledTimes(1);
    expect(mocks.addRepositories.mock.calls[0][0]).toHaveLength(1);
    expect(mocks.forceSyncToBackend).toHaveBeenCalledTimes(1);
    expect(result.current.rows.filter((r) => r.status === 'starred')).toHaveLength(1);
    expect(result.current.rows.filter((r) => r.status === 'failed')).toHaveLength(0);
    expect(result.current.rows.filter((r) => r.status === 'ready')).toHaveLength(5);
  });
});

describe('useBatchStarImport GraphQL batch preview', () => {
  const graphqlFetchRepositories = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.token = 'token';
    mocks.language = 'zh';
    mocks.getRepositoryDetails.mockImplementation(async (owner, name) => detail(owner, name));
    mocks.isRepositoryStarred.mockResolvedValue(false);
    mocks.starRepository.mockResolvedValue(undefined);
    mocks.forceSyncToBackend.mockResolvedValue(undefined);
    mocks.translateBatch.mockResolvedValue([]);
    (mocks as Record<string, unknown>).graphqlFetchRepositories = graphqlFetchRepositories;
  });

  it('resolves 50 valid repositories in a single GraphQL batch call with zero REST calls', async () => {
    const names = Array.from({ length: 50 }, (_, i) => `owner/repo-${i + 1}`);
    graphqlFetchRepositories.mockImplementationOnce(async (fullNames: string[]) => {
      const map = new Map();
      fullNames.forEach((fullName, idx) => {
        const [owner, name] = fullName.split('/');
        map.set(fullName.toLowerCase(), {
          ...detail(owner, name),
          id: idx + 1,
          viewer_has_starred: idx % 10 === 0,
        });
      });
      return map;
    });

    const { result } = renderHook(() => useBatchStarImport());
    await act(() =>
      result.current.preview(names.map((name) => `https://github.com/${name}`).join('\n')),
    );

    expect(graphqlFetchRepositories).toHaveBeenCalledTimes(1);
    expect(graphqlFetchRepositories).toHaveBeenCalledWith(names, {
      includeViewerHasStarred: true,
      signal: expect.any(AbortSignal),
    });
    expect(mocks.getRepositoryDetails).not.toHaveBeenCalled();
    expect(mocks.isRepositoryStarred).not.toHaveBeenCalled();
    expect(result.current.rows).toHaveLength(50);
    expect(result.current.rows[0].status).toBe('already-starred');
    expect(result.current.rows[0].selected).toBe(false);
    expect(result.current.rows[1].status).toBe('ready');
    expect(result.current.rows[1].selected).toBe(true);
  });

  it('marks null GraphQL nodes unavailable without REST retry, deduplicates renamed repos, and falls back to isRepositoryStarred only when viewer_has_starred is absent', async () => {
    graphqlFetchRepositories.mockResolvedValueOnce(
      new Map([
        ['owner/missing', null],
        [
          'old-owner/repo',
          {
            ...detail('new-owner', 'repo'),
            viewer_has_starred: false,
          },
        ],
        [
          'new-owner/repo',
          {
            ...detail('new-owner', 'repo'),
            viewer_has_starred: false,
          },
        ],
        [
          'owner/no-star-flag',
          {
            ...detail('owner', 'no-star-flag'),
          },
        ],
      ]),
    );
    mocks.isRepositoryStarred.mockResolvedValueOnce(true);

    const { result } = renderHook(() => useBatchStarImport());
    await act(() =>
      result.current.preview(
        [
          'https://github.com/owner/missing',
          'https://github.com/old-owner/repo',
          'https://github.com/new-owner/repo',
          'https://github.com/owner/no-star-flag',
        ].join('\n'),
      ),
    );

    expect(graphqlFetchRepositories).toHaveBeenCalledTimes(1);
    expect(mocks.getRepositoryDetails).not.toHaveBeenCalled();
    expect(mocks.isRepositoryStarred).toHaveBeenCalledTimes(1);
    expect(mocks.isRepositoryStarred).toHaveBeenCalledWith('owner', 'no-star-flag');
    expect(result.current.rows).toHaveLength(3);
    expect(result.current.rows[0]).toMatchObject({ status: 'unavailable', selected: false });
    expect(result.current.rows[1]).toMatchObject({ status: 'ready', selected: false });
    expect(result.current.rows[2]).toMatchObject({ status: 'already-starred', selected: false });
    expect(result.current.duplicateCount).toBe(1);
  });

  it('falls back to REST batch resolution and preserves token permission errors when GraphQL fails', async () => {
    graphqlFetchRepositories.mockRejectedValueOnce(new Error('GraphQL endpoint unavailable'));
    mocks.isRepositoryStarred.mockRejectedValueOnce(new GitHubTokenPermissionError());

    const { result } = renderHook(() => useBatchStarImport());
    await act(() => result.current.preview('https://github.com/owner/repo'));

    expect(graphqlFetchRepositories).toHaveBeenCalledTimes(1);
    expect(mocks.getRepositoryDetails).toHaveBeenCalledWith(
      'owner',
      'repo',
      expect.any(AbortSignal),
    );
    expect(result.current.rows[0].status).toBe('unavailable');
    expect(result.current.rows[0].error).toMatch(/Starring|starring/i);
  });

  it('discards stale GraphQL preview results and aborts the previous signal when superseded or unmounted', async () => {
    let resolveFirst!: (value: Map<string, ReturnType<typeof detail> | null>) => void;
    let firstSignal: AbortSignal | undefined;
    graphqlFetchRepositories
      .mockImplementationOnce(
        (_names: string[], opts?: { signal?: AbortSignal }) =>
          new Promise((resolve) => {
            firstSignal = opts?.signal;
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce(
        new Map([
          [
            'owner/second',
            {
              ...detail('owner', 'second'),
              viewer_has_starred: false,
            },
          ],
        ]),
      );

    const { result } = renderHook(() => useBatchStarImport());
    let firstPromise!: Promise<void>;
    act(() => {
      firstPromise = result.current.preview('https://github.com/owner/first');
    });
    expect(firstSignal?.aborted).toBe(false);

    await act(() => result.current.preview('https://github.com/owner/second', { supersede: true }));
    expect(firstSignal?.aborted).toBe(true);
    expect(result.current.rows.map((row) => row.detail?.full_name)).toEqual(['owner/second']);

    await act(async () => {
      resolveFirst(
        new Map([['owner/first', { ...detail('owner', 'first'), viewer_has_starred: false }]]),
      );
      await firstPromise;
    });
    expect(result.current.rows.map((row) => row.detail?.full_name)).toEqual(['owner/second']);

    let unmountSignal: AbortSignal | undefined;
    let rejectUnmount!: (err: Error) => void;
    graphqlFetchRepositories.mockImplementationOnce(
      (_names: string[], opts?: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          unmountSignal = opts?.signal;
          rejectUnmount = reject;
        }),
    );

    const secondHook = renderHook(() => useBatchStarImport());
    let unmountPromise!: Promise<void>;
    act(() => {
      unmountPromise = secondHook.result.current.preview('https://github.com/owner/third');
    });
    expect(unmountSignal?.aborted).toBe(false);
    secondHook.unmount();
    expect(unmountSignal?.aborted).toBe(true);

    await act(async () => {
      const abortErr = new Error('Aborted');
      abortErr.name = 'AbortError';
      rejectUnmount(abortErr);
      await unmountPromise;
    });
    expect(mocks.getRepositoryDetails).not.toHaveBeenCalled();
  });

  it('resolves 75 repositories across two 50-item GraphQL batches and updates progress', async () => {
    const names = Array.from({ length: 75 }, (_, i) => `owner/repo-${i + 1}`);
    graphqlFetchRepositories.mockImplementation(async (batch: string[]) => {
      const map = new Map<string, ReturnType<typeof detail> & { viewer_has_starred: boolean }>();
      for (const fullName of batch) {
        const [owner, repo] = fullName.split('/');
        map.set(fullName.toLowerCase(), {
          ...detail(owner, repo),
          viewer_has_starred: false,
        });
      }
      return map;
    });

    const { result } = renderHook(() => useBatchStarImport());
    await act(() => result.current.preview(names.map((n) => `https://github.com/${n}`).join('\n')));

    expect(graphqlFetchRepositories).toHaveBeenCalledTimes(2);
    expect((graphqlFetchRepositories.mock.calls[0][0] as string[]).length).toBe(50);
    expect((graphqlFetchRepositories.mock.calls[1][0] as string[]).length).toBe(25);
    expect(result.current.rows).toHaveLength(75);
    expect(result.current.resolveProgress).toBeNull();
  });

  it('supports toggleGroupSelection and single category assignment on starSelected', async () => {
    graphqlFetchRepositories.mockResolvedValueOnce(
      new Map([
        ['owner/a', { ...detail('owner', 'a'), viewer_has_starred: false }],
        ['owner/b', { ...detail('owner', 'b'), viewer_has_starred: false }],
      ]),
    );

    const { result } = renderHook(() => useBatchStarImport());
    await act(() =>
      result.current.preview(
        '## Group A\n- [A](https://github.com/owner/a)\n## Group B\n- [B](https://github.com/owner/b)',
      ),
    );

    expect(result.current.rows.map((r) => [r.detail?.full_name, r.groupName])).toEqual([
      ['owner/a', 'Group A'],
      ['owner/b', 'Group B'],
    ]);

    act(() => result.current.toggleGroupSelection('Group A'));
    expect(result.current.rows.map((r) => r.selected)).toEqual([false, true]);

    await act(() => result.current.starSelected({ mode: 'single', categoryName: 'Custom Cat' }));
    expect(mocks.starRepository).toHaveBeenCalledTimes(1);
    expect(mocks.addRepositories).toHaveBeenCalledWith([
      expect.objectContaining({ full_name: 'owner/b', custom_category: 'Custom Cat' }),
    ]);
  });
});
