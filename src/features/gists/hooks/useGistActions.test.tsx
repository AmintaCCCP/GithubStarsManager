import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Gist } from '../../../types';
import {
  applyGistAnalysisFailure,
  applyGistAnalysisSuccess,
  useGistActions,
} from './useGistActions';

const mocks = vi.hoisted(() => ({
  useAppStore: vi.fn(),
  toast: vi.fn(),
  confirm: vi.fn(),
  forceSyncToBackend: vi.fn(),
  useForegroundTaskGuard: vi.fn(),
  retainForegroundGuard: vi.fn(),
  releaseForegroundGuard: vi.fn(),
  getAllGists: vi.fn(),
  getAllStarredGists: vi.fn(),
  getGist: vi.fn(),
  getGistForAnalysis: vi.fn(),
  getGistContentPreview: vi.fn(),
  unstarGist: vi.fn(),
  deleteGist: vi.fn(),
  getGistFileRaw: vi.fn(),
  getGistCommits: vi.fn(),
  createGist: vi.fn(),
  updateGist: vi.fn(),
  analyzeGist: vi.fn(),
  searchGistsWithReranking: vi.fn(),
  safeWriteText: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock('../../../utils/clipboardUtils', () => ({
  safeWriteText: mocks.safeWriteText,
}));

vi.mock('../../../store/useAppStore', () => ({
  useAppStore: mocks.useAppStore,
}));

vi.mock('../../../hooks/useDialog', () => ({
  useDialog: () => ({ toast: mocks.toast, confirm: mocks.confirm }),
}));

vi.mock('../../../hooks/useForegroundTaskGuard', () => ({
  useForegroundTaskGuard: mocks.useForegroundTaskGuard,
  retainForegroundGuard: (...args: unknown[]) => {
    mocks.retainForegroundGuard(...args);
    return mocks.releaseForegroundGuard;
  },
}));

vi.mock('../../../services/autoSync', () => ({
  forceSyncToBackend: mocks.forceSyncToBackend,
}));

vi.mock('../../../services/githubApiFactory', () => ({
  createGitHubApiService: () => ({
    getAllGists: mocks.getAllGists,
    getAllStarredGists: mocks.getAllStarredGists,
    getGist: mocks.getGist,
    getGistForAnalysis: mocks.getGistForAnalysis,
    getGistContentPreview: mocks.getGistContentPreview,
    unstarGist: mocks.unstarGist,
    deleteGist: mocks.deleteGist,
    getGistFileRaw: mocks.getGistFileRaw,
    getGistCommits: mocks.getGistCommits,
    createGist: mocks.createGist,
    updateGist: mocks.updateGist,
  }),
}));

vi.mock('../../../services/aiService', () => ({
  AIService: class {
    analyzeGist = mocks.analyzeGist;
    searchGistsWithReranking = mocks.searchGistsWithReranking;
  },
}));

const createStoreState = () => ({
  user: { login: 'me', avatar_url: 'https://example.com/me.png' },
  githubToken: 'github-token' as string | null,
  gists: [],
  starredGists: [],
  gistSearchFilters: {
    query: '',
    sortBy: 'updated' as const,
    sortOrder: 'desc' as const,
    isAnalyzed: undefined as boolean | undefined,
  },
  gistSearchResults: [],
  selectedGistCategory: 'all' as const,
  aiConfigs: [
    {
      id: 'ai-config',
      name: 'Test AI',
      baseUrl: 'https://example.com/v1',
      apiKey: 'ai-key',
      model: 'ai-model',
    },
  ],
  activeAIConfig: 'ai-config',
  language: 'zh' as const,
  setGists: vi.fn(),
  setStarredGists: vi.fn(),
  updateGist: vi.fn(),
  deleteGist: vi.fn(),
  setGistSearchFilters: vi.fn(),
  setGistSearchResults: vi.fn(),
  setSelectedGistCategory: vi.fn(),
  setAnalyzingGist: vi.fn(),
  analyzingGistIds: new Set<string>(),
});

let storeState = createStoreState();
const mockUseAppStore = vi.mocked(mocks.useAppStore);
mockUseAppStore.mockImplementation((selector?: (state: typeof storeState) => unknown) =>
  selector ? selector(storeState) : storeState,
);
(mockUseAppStore as unknown as { getState: () => typeof storeState }).getState = () => storeState;

const gist: Gist = {
  id: 'gist-1',
  description: 'A gist',
  public: true,
  html_url: 'https://gist.github.com/me/gist-1',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  comments: 0,
  owner: { login: 'me', avatar_url: 'https://example.com/me.png' },
  files: {
    'a.ts': {
      filename: 'a.ts',
      type: 'text/plain',
      language: 'TypeScript',
      size: 10,
      content: 'const a = 1;',
    },
  },
};

const gistDetail: Gist = {
  ...gist,
  files: {
    'a.ts': {
      filename: 'a.ts',
      type: 'text/plain',
      language: 'TypeScript',
      size: 20,
      content: 'const a = 1; // full',
    },
  },
};

describe('useGistActions card actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeState = createStoreState();
  });

  describe('analyzeOne', () => {
    it('validates token, config presence and completeness in order before analyzing', async () => {
      storeState.githubToken = null;
      const { result, rerender } = renderHook(() => useGistActions());
      await act(async () => {
        await result.current.analyzeOne(gist);
      });
      expect(mocks.toast).toHaveBeenCalledTimes(1);
      expect(mocks.toast).toHaveBeenCalledWith('GitHub token 未找到，请重新登录。', 'error');

      const aiSettingsAction = expect.objectContaining({
        action: expect.objectContaining({
          label: '打开 AI 设置',
          onClick: expect.any(Function),
        }),
      });
      storeState.githubToken = 'github-token';
      storeState.aiConfigs = [];
      rerender();
      await act(async () => {
        await result.current.analyzeOne(gist);
      });
      expect(mocks.toast).toHaveBeenLastCalledWith(
        '请先在设置中配置AI服务。',
        'error',
        aiSettingsAction,
      );

      storeState.aiConfigs = [
        { id: 'ai-config', name: 'Broken', baseUrl: '', apiKey: '', model: '' },
      ];
      rerender();
      await act(async () => {
        await result.current.analyzeOne(gist);
      });
      expect(mocks.toast).toHaveBeenLastCalledWith(
        'AI服务配置不完整，请检查API端点、密钥和模型名称。',
        'error',
        aiSettingsAction,
      );
      expect(mocks.getGistForAnalysis).not.toHaveBeenCalled();
    });

    it('asks for confirmation when the gist was analyzed before and aborts on cancel', async () => {
      storeState.gists = [];
      const analyzedGist = { ...gist, analyzed_at: '2026-01-03T00:00:00.000Z' };
      mocks.confirm.mockResolvedValue(false);
      const { result } = renderHook(() => useGistActions());
      await act(async () => {
        await result.current.analyzeOne(analyzedGist);
      });
      expect(mocks.confirm).toHaveBeenCalledWith(
        '重新分析确认',
        '此 gist 已经分析过，是否覆盖现有摘要？',
        { type: 'warning' },
      );
      expect(mocks.getGistForAnalysis).not.toHaveBeenCalled();
      expect(storeState.setAnalyzingGist).not.toHaveBeenCalled();
    });

    it('patches the success fields from the fetched detail and does not force sync', async () => {
      mocks.getGistForAnalysis.mockResolvedValue(gistDetail);
      mocks.getGistContentPreview.mockReturnValue('preview');
      mocks.analyzeGist.mockResolvedValue('  summary text  ');
      const { result } = renderHook(() => useGistActions());
      await act(async () => {
        await result.current.analyzeOne(gist);
      });

      expect(mocks.confirm).not.toHaveBeenCalled();
      expect(storeState.setAnalyzingGist).toHaveBeenCalledWith('gist-1', true);
      expect(storeState.setAnalyzingGist).toHaveBeenLastCalledWith('gist-1', false);
      expect(storeState.updateGist).toHaveBeenCalledTimes(1);
      const patch = storeState.updateGist.mock.calls[0][0] as Gist;
      expect(patch.ai_summary).toBe('summary text');
      expect(patch.analyzed_at).toEqual(expect.any(String));
      expect(patch.analysis_failed).toBe(false);
      expect(patch.analysis_error).toBeUndefined();
      // 成功 patch 以拉取到的 detail 为底（内容比列表缓存更完整）
      expect(patch.files['a.ts'].content).toBe('const a = 1; // full');
      expect(mocks.toast).toHaveBeenCalledWith('Gist AI分析完成', 'success');
      expect(mocks.forceSyncToBackend).not.toHaveBeenCalled();
    });

    it('patches failure fields and toasts on analysis error', async () => {
      mocks.getGistForAnalysis.mockRejectedValue(new Error('boom'));
      const { result } = renderHook(() => useGistActions());
      await act(async () => {
        await result.current.analyzeOne(gist);
      });

      expect(storeState.updateGist).toHaveBeenCalledTimes(1);
      const patch = storeState.updateGist.mock.calls[0][0] as Gist;
      expect(patch.analyzed_at).toEqual(expect.any(String));
      expect(patch.analysis_failed).toBe(true);
      expect(patch.analysis_error).toBe('操作失败，请稍后重试。');
      expect(mocks.toast).toHaveBeenCalledWith('Gist AI分析失败', 'error');
      expect(storeState.setAnalyzingGist).toHaveBeenLastCalledWith('gist-1', false);
    });
  });

  describe('unstarGist', () => {
    it('aborts silently without token and when confirm is declined', async () => {
      storeState.githubToken = null;
      const { result, rerender } = renderHook(() => useGistActions());
      await act(async () => {
        await result.current.unstarGist(gist, vi.fn());
      });
      expect(mocks.confirm).not.toHaveBeenCalled();
      expect(mocks.unstarGist).not.toHaveBeenCalled();

      storeState.githubToken = 'github-token';
      rerender();
      mocks.confirm.mockResolvedValue(false);
      await act(async () => {
        await result.current.unstarGist(gist, vi.fn());
      });
      expect(mocks.confirm).toHaveBeenCalledTimes(1);
      expect(mocks.unstarGist).not.toHaveBeenCalled();
    });

    it('calls onUnstarred before the store update and toasts success', async () => {
      mocks.confirm.mockResolvedValue(true);
      const onUnstarred = vi.fn();
      const { result } = renderHook(() => useGistActions());
      await act(async () => {
        await result.current.unstarGist(gist, onUnstarred);
      });

      expect(mocks.unstarGist).toHaveBeenCalledWith('gist-1');
      const onUnstarredOrder = onUnstarred.mock.invocationCallOrder[0];
      const updateOrder = storeState.updateGist.mock.invocationCallOrder[0];
      expect(onUnstarredOrder).toBeLessThan(updateOrder);
      expect(storeState.updateGist).toHaveBeenCalledWith({ ...gist, starred: false });
      expect(mocks.toast).toHaveBeenCalledWith('已取消收藏', 'success');
    });

    it('toasts failure without store update when the api call rejects', async () => {
      mocks.confirm.mockResolvedValue(true);
      mocks.unstarGist.mockRejectedValue(new Error('network'));
      const onUnstarred = vi.fn();
      const { result } = renderHook(() => useGistActions());
      await act(async () => {
        await result.current.unstarGist(gist, onUnstarred);
      });

      expect(onUnstarred).not.toHaveBeenCalled();
      expect(storeState.updateGist).not.toHaveBeenCalled();
      expect(mocks.toast).toHaveBeenCalledWith('取消收藏失败', 'error');
    });
  });

  describe('deleteGist', () => {
    it('skips silently without token or when the gist is not owned by the user', async () => {
      storeState.githubToken = null;
      const { result, rerender } = renderHook(() => useGistActions());
      await act(async () => {
        await result.current.deleteGist(gist, vi.fn());
      });
      expect(mocks.deleteGist).not.toHaveBeenCalled();

      storeState.githubToken = 'github-token';
      rerender();
      const foreignGist = { ...gist, owner: { login: 'someone-else', avatar_url: '' } };
      await act(async () => {
        await result.current.deleteGist(foreignGist, vi.fn());
      });
      expect(mocks.confirm).not.toHaveBeenCalled();
      expect(mocks.deleteGist).not.toHaveBeenCalled();
    });

    it('aborts when confirm is declined', async () => {
      mocks.confirm.mockResolvedValue(false);
      const { result } = renderHook(() => useGistActions());
      await act(async () => {
        await result.current.deleteGist(gist, vi.fn());
      });
      expect(mocks.confirm).toHaveBeenCalledWith(
        '删除 Gist',
        '确定要删除这个 gist 吗？此操作不可撤销。',
        { type: 'danger', confirmText: '删除' },
      );
      expect(mocks.deleteGist).not.toHaveBeenCalled();
    });

    it('removes the store record, then calls onDeleted, then toasts success', async () => {
      mocks.confirm.mockResolvedValue(true);
      const onDeleted = vi.fn();
      const { result } = renderHook(() => useGistActions());
      await act(async () => {
        await result.current.deleteGist(gist, onDeleted);
      });

      expect(mocks.deleteGist).toHaveBeenCalledWith('gist-1');
      const storeDeleteOrder = storeState.deleteGist.mock.invocationCallOrder[0];
      const onDeletedOrder = onDeleted.mock.invocationCallOrder[0];
      expect(storeDeleteOrder).toBeLessThan(onDeletedOrder);
      expect(mocks.toast).toHaveBeenCalledWith('Gist 已删除', 'success');
    });

    it('maps permission errors into the scoped hint toast', async () => {
      mocks.confirm.mockResolvedValue(true);
      mocks.deleteGist.mockRejectedValue(new Error('403 forbidden'));
      const { result } = renderHook(() => useGistActions());
      await act(async () => {
        await result.current.deleteGist(gist, vi.fn());
      });

      expect(mocks.toast).toHaveBeenCalledWith(
        '删除 Gist 失败：身份验证失败或权限不足，请检查令牌或 API 密钥后重试。（请确认 token 已勾选 gist 权限，并在设置中重新输入 token 登录）',
        'error',
      );
    });
  });

  describe('fetchGistFileRaw', () => {
    it('throws the verbatim no-token message', async () => {
      storeState.githubToken = null;
      const { result } = renderHook(() => useGistActions());
      await expect(result.current.fetchGistFileRaw('https://raw.example/x')).rejects.toThrow(
        '未配置 GitHub token，无法加载文件内容',
      );
      expect(mocks.getGistFileRaw).not.toHaveBeenCalled();
    });

    it('passes the raw url and signal through to the api service', async () => {
      mocks.getGistFileRaw.mockResolvedValue('file body');
      const { result } = renderHook(() => useGistActions());
      const controller = new AbortController();
      await act(async () => {
        await expect(
          result.current.fetchGistFileRaw('https://raw.example/x', controller.signal),
        ).resolves.toBe('file body');
      });
      expect(mocks.getGistFileRaw).toHaveBeenCalledWith('https://raw.example/x', controller.signal);
    });
  });

  describe('submitGist', () => {
    it('returns a localized missing-token error without calling the API when githubToken is absent', async () => {
      storeState.githubToken = null;
      const { result } = renderHook(() => useGistActions());
      let submitResult: Awaited<ReturnType<typeof result.current.submitGist>> | undefined;
      await act(async () => {
        submitResult = await result.current.submitGist(
          { description: 'New', public: false, files: [{ filename: 'a.ts', content: '1' }] },
          null,
        );
      });

      expect(submitResult).toEqual({
        ok: false,
        error: 'GitHub token 未找到，请重新登录。',
      });
      expect(mocks.createGist).not.toHaveBeenCalled();
      expect(mocks.updateGist).not.toHaveBeenCalled();
      expect(storeState.updateGist).not.toHaveBeenCalled();
    });

    it('creates a gist, updates the store, shows a success toast, and returns ok: true', async () => {
      mocks.createGist.mockResolvedValue(gist);
      const { result } = renderHook(() => useGistActions());
      let submitResult: Awaited<ReturnType<typeof result.current.submitGist>> | undefined;
      await act(async () => {
        submitResult = await result.current.submitGist(
          {
            description: 'A gist',
            public: true,
            files: [{ filename: 'a.ts', content: 'const a = 1;' }],
          },
          null,
        );
      });

      expect(submitResult).toEqual({ ok: true });
      expect(mocks.createGist).toHaveBeenCalledTimes(1);
      expect(storeState.updateGist).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'gist-1',
          last_edited: expect.any(String),
        }),
      );
      expect(mocks.toast).toHaveBeenCalledWith('Gist 已创建', 'success');
    });

    it('updates an existing gist, updates the store, shows a success toast, and returns ok: true', async () => {
      mocks.updateGist.mockResolvedValue({ ...gist, description: 'Updated' });
      const { result } = renderHook(() => useGistActions());
      let submitResult: Awaited<ReturnType<typeof result.current.submitGist>> | undefined;
      await act(async () => {
        submitResult = await result.current.submitGist(
          {
            description: 'Updated',
            files: [{ filename: 'a.ts', previousFilename: 'a.ts', content: 'const a = 2;' }],
          },
          gist,
        );
      });

      expect(submitResult).toEqual({ ok: true });
      expect(mocks.updateGist).toHaveBeenCalledWith(
        'gist-1',
        {
          description: 'Updated',
          files: [{ filename: 'a.ts', previousFilename: 'a.ts', content: 'const a = 2;' }],
        },
        gist,
      );
      expect(storeState.updateGist).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'gist-1',
          description: 'Updated',
          last_edited: expect.any(String),
        }),
      );
      expect(mocks.toast).toHaveBeenCalledWith('Gist 已更新', 'success');
    });

    it('returns a localized create failure result without throwing or updating the store', async () => {
      mocks.createGist.mockRejectedValue(new Error('Network down'));
      const { result } = renderHook(() => useGistActions());
      let submitResult: Awaited<ReturnType<typeof result.current.submitGist>> | undefined;
      await act(async () => {
        submitResult = await result.current.submitGist(
          { description: 'New', public: false, files: [{ filename: 'a.ts', content: '1' }] },
          null,
        );
      });

      expect(submitResult).toEqual({
        ok: false,
        error: 'Gist 创建失败：未知错误',
      });
      expect(storeState.updateGist).not.toHaveBeenCalled();
      expect(mocks.toast).not.toHaveBeenCalled();
    });

    it('returns a localized update failure result with permission guidance on 403 errors', async () => {
      mocks.updateGist.mockRejectedValue(new Error('403 Forbidden'));
      const { result } = renderHook(() => useGistActions());
      let submitResult: Awaited<ReturnType<typeof result.current.submitGist>> | undefined;
      await act(async () => {
        submitResult = await result.current.submitGist(
          {
            description: 'Edited',
            files: [{ filename: 'a.ts', previousFilename: 'a.ts', content: '2' }],
          },
          gist,
        );
      });

      expect(submitResult).toEqual({
        ok: false,
        error:
          'Gist 更新失败：身份验证失败或权限不足，请检查令牌或 API 密钥后重试。（请确认 token 已勾选 gist 权限，并在设置中重新输入 token 登录）',
      });
      expect(storeState.updateGist).not.toHaveBeenCalled();
      expect(mocks.toast).not.toHaveBeenCalled();
    });
  });

  describe('isAnalyzingGist', () => {
    it('reflects the store analyzing set', () => {
      storeState.analyzingGistIds = new Set(['gist-1']);
      const { result } = renderHook(() => useGistActions());
      expect(result.current.isAnalyzingGist('gist-1')).toBe(true);
      expect(result.current.isAnalyzingGist('gist-2')).toBe(false);
    });
  });
});

describe('useGistActions bulk cancellation races', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeState = createStoreState();
    mocks.confirm.mockResolvedValue(true);
  });

  it('keeps the newer bulk operation state when a superseded run unwinds', async () => {
    const gist1: Gist = { ...gist, id: 'gist-1', starred: true };
    const gist2: Gist = { ...gist, id: 'gist-2', starred: true };
    storeState.gists = [gist1, gist2] as unknown as never[];
    storeState.starredGists = [gist1, gist2] as unknown as never[];

    let resolveSecond!: () => void;
    let call = 0;
    mocks.unstarGist.mockImplementation((_id: string, signal?: AbortSignal) => {
      call += 1;
      if (call === 1) {
        return new Promise<void>((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            const abortErr = new Error('Aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        });
      }
      return new Promise<void>((resolve) => {
        resolveSecond = resolve;
      });
    });

    const { result } = renderHook(() => useGistActions());

    let firstPromise!: Promise<{ succeeded: number; failed: number; skipped: number }>;
    let secondPromise!: Promise<{ succeeded: number; failed: number; skipped: number }>;
    await act(async () => {
      firstPromise = result.current.bulkUnstarGists([gist1]);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      secondPromise = result.current.bulkUnstarGists([gist2]);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      await firstPromise;
    });
    expect(result.current.isMutating).toBe(true);
    expect(result.current.bulkProgress?.action).toBe('unstar');

    await act(async () => {
      resolveSecond();
      await secondPromise;
    });
    expect(result.current.isMutating).toBe(false);
    expect(result.current.bulkProgress).toBeNull();
  });
});

describe('useGistActions AI search', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeState = createStoreState();
  });

  it('reapplies the latest analysis filter without reordering AI-ranked results', async () => {
    const analyzed: Gist = { ...gist, id: 'analyzed', analyzed_at: '2026-01-03T00:00:00.000Z' };
    const pending: Gist = { ...gist, id: 'pending' };
    const ranked: Gist[] = [analyzed, pending];
    let resolveRanking: (gists: Gist[]) => void = () => undefined;
    mocks.searchGistsWithReranking.mockReturnValue(
      new Promise<Gist[]>((resolve) => {
        resolveRanking = resolve;
      }),
    );
    const { result } = renderHook(() => useGistActions());
    const onReranked = vi.fn();

    let searchPromise: Promise<boolean>;
    await act(async () => {
      searchPromise = result.current.aiSearch('query', [gist], onReranked);
      await Promise.resolve();
    });

    storeState.gistSearchFilters = {
      ...storeState.gistSearchFilters,
      isAnalyzed: false,
    };
    await act(async () => {
      resolveRanking(ranked);
      await searchPromise;
    });

    expect(storeState.setGistSearchResults).toHaveBeenCalledWith([pending]);
    expect(onReranked).toHaveBeenCalledWith(ranked);
  });

  it('shows a warning toast before falling back to keyword filtering when AI reranking throws', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.searchGistsWithReranking.mockRejectedValue(new Error('AI provider unreachable'));
    const { result } = renderHook(() => useGistActions());
    const onReranked = vi.fn();

    await act(async () => {
      await result.current.aiSearch('docker', [gist], onReranked);
    });

    consoleErrorSpy.mockRestore();

    expect(mocks.toast).toHaveBeenCalledWith('AI 搜索失败，已降级为关键词筛选结果。', 'warning');
    expect(storeState.setGistSearchFilters).toHaveBeenCalledWith({ query: 'docker' });
    expect(onReranked).not.toHaveBeenCalled();
  });

  it('notifies user and returns false without calling onReranked when AI config is missing', async () => {
    storeState.aiConfigs = [];
    (storeState as { activeAIConfig: string | null }).activeAIConfig = null;
    const { result } = renderHook(() => useGistActions());
    const onReranked = vi.fn();

    let ranAi = true;
    await act(async () => {
      ranAi = await result.current.aiSearch('docker', [gist], onReranked);
    });

    expect(ranAi).toBe(false);
    expect(onReranked).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith('请先在设置中配置AI服务。', 'info');
    expect(storeState.setGistSearchFilters).toHaveBeenCalledWith({ query: 'docker' });
  });

  it('aborts in-flight AI search cleanly via cancelAiSearch without fallback toast or state overwrite', async () => {
    let receivedSignal: AbortSignal | undefined;
    mocks.searchGistsWithReranking.mockImplementation(
      (_gists: Gist[], _query: string, signal?: AbortSignal) => {
        receivedSignal = signal;
        return new Promise<Gist[]>((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            const abortErr = new Error('Aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        });
      },
    );

    const { result } = renderHook(() => useGistActions());
    const onReranked = vi.fn();

    let searchPromise!: Promise<boolean>;
    await act(async () => {
      searchPromise = result.current.aiSearch('docker', [gist], onReranked);
      await Promise.resolve();
    });

    expect(result.current.isSearching).toBe(true);
    expect(receivedSignal?.aborted).toBe(false);

    let searchOutcome = true;
    await act(async () => {
      result.current.cancelAiSearch();
      searchOutcome = await searchPromise;
    });

    expect(searchOutcome).toBe(false);
    expect(receivedSignal?.aborted).toBe(true);
    expect(result.current.isSearching).toBe(false);
    expect(mocks.toast).not.toHaveBeenCalled();
    expect(onReranked).not.toHaveBeenCalled();
    expect(storeState.setGistSearchFilters).not.toHaveBeenCalled();
    expect(storeState.setGistSearchResults).not.toHaveBeenCalled();
  });

  it('discards stale AI search responses and errors when superseded by a newer search', async () => {
    const firstGist: Gist = { ...gist, id: 'first' };
    const secondGist: Gist = { ...gist, id: 'second' };
    let resolveFirst!: (value: Gist[]) => void;
    let resolveSecond!: (value: Gist[]) => void;
    let firstSignal: AbortSignal | undefined;

    mocks.searchGistsWithReranking
      .mockImplementationOnce((_gists: Gist[], _query: string, signal?: AbortSignal) => {
        firstSignal = signal;
        return new Promise<Gist[]>((resolve) => {
          resolveFirst = resolve;
        });
      })
      .mockImplementationOnce(
        () =>
          new Promise<Gist[]>((resolve) => {
            resolveSecond = resolve;
          }),
      );

    const { result } = renderHook(() => useGistActions());
    const onFirstReranked = vi.fn();
    const onSecondReranked = vi.fn();

    let firstPromise!: Promise<boolean>;
    let secondPromise!: Promise<boolean>;
    await act(async () => {
      firstPromise = result.current.aiSearch('first-query', [firstGist], onFirstReranked);
      await Promise.resolve();
    });

    await act(async () => {
      secondPromise = result.current.aiSearch('second-query', [secondGist], onSecondReranked);
      await Promise.resolve();
    });

    expect(firstSignal?.aborted).toBe(true);
    expect(result.current.isSearching).toBe(true);

    // Late resolution of first request must be ignored and must not clear isSearching
    let firstOutcome = true;
    await act(async () => {
      resolveFirst([firstGist]);
      firstOutcome = await firstPromise;
    });
    expect(firstOutcome).toBe(false);
    expect(result.current.isSearching).toBe(true);
    expect(onFirstReranked).not.toHaveBeenCalled();

    let secondOutcome = false;
    await act(async () => {
      resolveSecond([secondGist]);
      secondOutcome = await secondPromise;
    });
    expect(secondOutcome).toBe(true);
    expect(result.current.isSearching).toBe(false);
    expect(onSecondReranked).toHaveBeenCalledWith([secondGist]);
    expect(storeState.setGistSearchFilters).toHaveBeenCalledWith({ query: 'second-query' });
    expect(storeState.setGistSearchResults).toHaveBeenCalledWith([secondGist]);
  });

  it('invalidates commits cache after submitGist updates a gist and supports forceRefresh in fetchGistCommits', async () => {
    const initialCommits = [
      {
        version: 'sha-1',
        committed_at: '2026-01-01T00:00:00.000Z',
        user: { login: 'me', avatar_url: '' },
        change_status: { total: 1, additions: 1, deletions: 0 },
      },
    ];
    const updatedCommits = [
      {
        version: 'sha-2',
        committed_at: '2026-01-02T00:00:00.000Z',
        user: { login: 'me', avatar_url: '' },
        change_status: { total: 2, additions: 1, deletions: 1 },
      },
      ...initialCommits,
    ];
    const forcedCommits = [
      {
        version: 'sha-3',
        committed_at: '2026-01-03T00:00:00.000Z',
        user: { login: 'me', avatar_url: '' },
        change_status: { total: 1, additions: 1, deletions: 0 },
      },
      ...updatedCommits,
    ];

    mocks.getGistCommits
      .mockResolvedValueOnce(initialCommits)
      .mockResolvedValueOnce(updatedCommits)
      .mockResolvedValueOnce(forcedCommits);
    mocks.updateGist.mockResolvedValue({ ...gist, updated_at: '2026-01-02T00:00:00.000Z' });

    const { result } = renderHook(() => useGistActions());

    // First fetch populates cache; second fetch hits cache
    const first = await result.current.fetchGistCommits(gist.id);
    const cached = await result.current.fetchGistCommits(gist.id);
    expect(first).toEqual(initialCommits);
    expect(cached).toEqual(initialCommits);
    expect(mocks.getGistCommits).toHaveBeenCalledTimes(1);

    // Updating the gist invalidates commits cache for that gist
    await act(async () => {
      await result.current.submitGist(
        {
          description: 'Updated',
          files: [{ filename: 'a.ts', previousFilename: 'a.ts', content: 'const a = 2;' }],
        },
        gist,
      );
    });

    const afterUpdate = await result.current.fetchGistCommits(gist.id);
    expect(afterUpdate).toEqual(updatedCommits);
    expect(mocks.getGistCommits).toHaveBeenCalledTimes(2);

    // Passing forceRefresh = true bypasses cache
    const afterForce = await result.current.fetchGistCommits(gist.id, 1, undefined, true);
    expect(afterForce).toEqual(forcedCommits);
    expect(mocks.getGistCommits).toHaveBeenCalledTimes(3);
  });
});

describe('useGistActions batch analysis progress and stop', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    storeState = createStoreState();
    storeState.language = 'en' as unknown as 'zh';
    mocks.confirm.mockResolvedValue(true);
    mocks.getGistContentPreview.mockReturnValue('preview');
  });

  it('tracks progress, propagates AbortSignal, stops remaining chunks, keeps completed summaries, and releases foreground guard', async () => {
    const gist1: Gist = { ...gist, id: 'gist-1' };
    const gist2: Gist = { ...gist, id: 'gist-2' };
    const gist3: Gist = { ...gist, id: 'gist-3' };
    storeState.gistSearchResults = [gist1, gist2, gist3] as unknown as never[];
    storeState.aiConfigs = [
      {
        ...storeState.aiConfigs[0],
        concurrency: 1,
      } as (typeof storeState.aiConfigs)[0],
    ];

    let resolveSecondSummary!: (summary: string) => void;
    let receivedSignal: AbortSignal | undefined;

    mocks.getGistForAnalysis.mockImplementation(
      async (id: string, existing: Gist, signal?: AbortSignal) => {
        receivedSignal = signal;
        return { ...existing, id };
      },
    );
    mocks.analyzeGist
      .mockResolvedValueOnce('Summary for gist 1')
      .mockImplementationOnce((_detail: Gist, _preview: string, signal?: AbortSignal) => {
        receivedSignal = signal;
        return new Promise<string>((resolve, reject) => {
          resolveSecondSummary = resolve;
          signal?.addEventListener('abort', () => {
            const abortErr = new Error('Aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        });
      });

    const { result } = renderHook(() => useGistActions());

    let batchPromise!: Promise<void>;
    await act(async () => {
      batchPromise = result.current.analyzeVisibleGists();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.isAnalyzingAll).toBe(true);
    expect(result.current.analysisProgress.total).toBe(3);
    expect(result.current.analysisProgress.current).toBeGreaterThanOrEqual(1);
    expect(mocks.retainForegroundGuard).toHaveBeenCalledTimes(1);

    // Stop while gist-2 is in-flight
    await act(async () => {
      result.current.requestStopAnalysis();
      await batchPromise;
    });

    void resolveSecondSummary;
    expect(receivedSignal?.aborted).toBe(true);
    expect(result.current.isAnalyzingAll).toBe(false);
    expect(result.current.analysisProgress).toEqual({ current: 0, total: 0 });
    expect(mocks.releaseForegroundGuard).toHaveBeenCalledTimes(1);

    // gist-1 summary is retained, gist-2 was aborted (not marked failed)
    expect(storeState.updateGist).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'gist-1',
        ai_summary: 'Summary for gist 1',
        analysis_failed: false,
      }),
    );
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.stringContaining('AI analysis stopped: 1 succeeded, 0 failed'),
      'warning',
    );
  });

  it('cancels gist sync silently without clearing existing gists', async () => {
    storeState.gists = [gist] as unknown as never[];
    let receivedSignal: AbortSignal | undefined;
    mocks.getAllGists.mockImplementation((_existing: Gist[], signal?: AbortSignal) => {
      receivedSignal = signal;
      return new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    });
    mocks.getAllStarredGists.mockResolvedValue([]);

    const { result } = renderHook(() => useGistActions());

    let syncPromise!: Promise<void>;
    await act(async () => {
      syncPromise = result.current.refreshGists();
      await Promise.resolve();
    });

    expect(result.current.isRefreshing).toBe(true);

    await act(async () => {
      result.current.cancelRefreshGists();
      await syncPromise;
    });

    expect(receivedSignal?.aborted).toBe(true);
    expect(result.current.isRefreshing).toBe(false);
    expect(storeState.setGists).not.toHaveBeenCalled();
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it('shows an Update token toast action on HTTP 401 during gist sync', async () => {
    mocks.getAllGists.mockRejectedValue(new Error('GitHub token expired or invalid'));
    mocks.getAllStarredGists.mockResolvedValue([]);

    const { result } = renderHook(() => useGistActions());

    await act(async () => {
      await result.current.refreshGists();
    });

    expect(storeState.setGists).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(
      'GitHub token is invalid or expired. Please update your token in Settings.',
      'error',
      expect.objectContaining({
        action: expect.objectContaining({
          label: 'Update token',
        }),
      }),
    );
  });

  it('shows a rate-limit toast when gist sync hits GitHub rate limits', async () => {
    mocks.getAllGists.mockRejectedValue(new Error('GitHub API rate limit exceeded.'));
    mocks.getAllStarredGists.mockResolvedValue([]);

    const { result } = renderHook(() => useGistActions());

    await act(async () => {
      await result.current.refreshGists();
    });

    expect(mocks.toast).toHaveBeenCalledWith(
      'GitHub API rate limit reached. Please wait a moment and try again.',
      'error',
    );
  });

  it('keeps isRefreshing true when a cancelled first sync settles after a second sync started', async () => {
    let rejectFirst!: (err: Error) => void;
    let resolveSecond!: (value: Gist[]) => void;

    mocks.getAllGists
      .mockImplementationOnce(
        () =>
          new Promise<Gist[]>((_resolve, reject) => {
            rejectFirst = reject;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise<Gist[]>((resolve) => {
            resolveSecond = resolve;
          }),
      );
    mocks.getAllStarredGists.mockResolvedValue([]);

    const { result } = renderHook(() => useGistActions());

    let firstPromise!: Promise<void>;
    let secondPromise!: Promise<void>;
    await act(async () => {
      firstPromise = result.current.refreshGists();
      await Promise.resolve();
    });
    expect(result.current.isRefreshing).toBe(true);

    await act(async () => {
      result.current.cancelRefreshGists();
      secondPromise = result.current.refreshGists();
      await Promise.resolve();
    });
    expect(result.current.isRefreshing).toBe(true);

    // Late rejection from the aborted first request must not clear isRefreshing
    await act(async () => {
      const abortErr = new Error('Aborted');
      abortErr.name = 'AbortError';
      rejectFirst(abortErr);
      await firstPromise;
    });
    expect(result.current.isRefreshing).toBe(true);

    await act(async () => {
      resolveSecond([gist]);
      await secondPromise;
    });
    expect(result.current.isRefreshing).toBe(false);
  });
});

describe('gist analysis patch helpers', () => {
  it('applyGistAnalysisSuccess trims the summary and resets failure state on the detail', () => {
    const patched = applyGistAnalysisSuccess(gistDetail, '  trimmed  ', '2026-09-05T00:00:00.000Z');
    expect(patched).toEqual({
      ...gistDetail,
      ai_summary: 'trimmed',
      analyzed_at: '2026-09-05T00:00:00.000Z',
      analysis_failed: false,
      analysis_error: undefined,
    });
  });

  it('applyGistAnalysisFailure marks failure on the original gist', () => {
    const patched = applyGistAnalysisFailure(gist, 'boom', '2026-09-05T00:00:00.000Z');
    expect(patched).toEqual({
      ...gist,
      analyzed_at: '2026-09-05T00:00:00.000Z',
      analysis_failed: true,
      analysis_error: 'boom',
    });
  });
});

describe('copyGistPrimaryContent and async bulk exportGists', () => {
  const createExportMocks = () => {
    let capturedBlob: Blob | null = null;
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockImplementation((obj) => {
      capturedBlob = obj as Blob;
      return 'blob:mock-export';
    });
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    return {
      getCapturedText: async () => (capturedBlob ? capturedBlob.text() : null),
      restore: () => {
        createObjectURL.mockRestore();
        revokeObjectURL.mockRestore();
        clickSpy.mockRestore();
      },
    };
  };

  beforeEach(() => {
    vi.clearAllMocks();
    storeState = createStoreState();
    mocks.safeWriteText.mockResolvedValue({ success: true });
  });

  it('copyGistPrimaryContent copies cached content directly without network requests', async () => {
    const cachedGist: Gist = {
      ...gist,
      files: {
        'run.sh': {
          filename: 'run.sh',
          type: 'application/x-sh',
          language: 'Shell',
          raw_url: 'https://gist.githubusercontent.com/me/gist-1/raw/run.sh',
          size: 16,
          content: 'echo cached',
        },
      },
    };

    const { result } = renderHook(() => useGistActions());
    await act(async () => {
      await result.current.copyGistPrimaryContent(cachedGist);
    });

    expect(mocks.getGistFileRaw).not.toHaveBeenCalled();
    expect(mocks.safeWriteText).toHaveBeenCalledWith('echo cached');
    expect(mocks.toast).toHaveBeenCalledWith('正文已复制', 'success');
  });

  it('copyGistPrimaryContent fetches raw_url on demand when content is missing and caches it back', async () => {
    const uncachedGist: Gist = {
      ...gist,
      files: {
        'run.sh': {
          filename: 'run.sh',
          type: 'application/x-sh',
          language: 'Shell',
          raw_url: 'https://gist.githubusercontent.com/me/gist-1/raw/run.sh',
          size: 16,
        },
      },
    };
    mocks.getGistFileRaw.mockResolvedValue('echo fetched');

    const { result } = renderHook(() => useGistActions());
    await act(async () => {
      await result.current.copyGistPrimaryContent(uncachedGist);
    });

    expect(mocks.getGistFileRaw).toHaveBeenCalledWith(
      'https://gist.githubusercontent.com/me/gist-1/raw/run.sh',
      undefined,
    );
    expect(mocks.safeWriteText).toHaveBeenCalledWith('echo fetched');
    expect(storeState.updateGist).toHaveBeenCalledWith(
      expect.objectContaining({
        id: uncachedGist.id,
        files: expect.objectContaining({
          'run.sh': expect.objectContaining({ content: 'echo fetched', truncated: false }),
        }),
      }),
    );
  });

  it('copyGistPrimaryContent refuses to copy truncated content without a raw_url', async () => {
    const truncatedGist: Gist = {
      ...gist,
      files: {
        'large.txt': {
          filename: 'large.txt',
          type: 'text/plain',
          language: 'Text',
          size: 2000000,
          content: 'partial content',
          truncated: true,
        },
      },
    };

    const { result } = renderHook(() => useGistActions());
    await act(async () => {
      await result.current.copyGistPrimaryContent(truncatedGist);
    });

    expect(mocks.getGistFileRaw).not.toHaveBeenCalled();
    expect(mocks.safeWriteText).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith('拉取正文失败，无法复制', 'error');
  });

  it('exportGists hydrates missing and truncated files, caches them, and skips network for already-cached gists', async () => {
    const exportSpies = createExportMocks();
    try {
      const uncachedGist: Gist = {
        ...gist,
        id: 'g-uncached',
        description: 'Uncached Gist',
        files: {
          'app.ts': {
            filename: 'app.ts',
            type: 'text/plain',
            language: 'TypeScript',
            raw_url: 'https://gist.githubusercontent.com/me/g-uncached/raw/app.ts',
            size: 32,
          },
        },
      };
      const truncatedGist: Gist = {
        ...gist,
        id: 'g-trunc',
        description: 'Truncated Gist',
        files: {
          'large.txt': {
            filename: 'large.txt',
            type: 'text/plain',
            language: 'Text',
            raw_url: 'https://gist.githubusercontent.com/me/g-trunc/raw/large.txt',
            size: 2000000,
            content: 'partial...',
            truncated: true,
          },
        },
      };
      const cachedGist: Gist = {
        ...gist,
        id: 'g-cached',
        description: 'Cached Gist',
        files: {
          'ok.sh': {
            filename: 'ok.sh',
            type: 'application/x-sh',
            language: 'Shell',
            size: 12,
            content: 'echo ok',
          },
        },
      };

      mocks.getGistForAnalysis.mockImplementation(async (id: string, existing: Gist) => {
        if (id === 'g-uncached') {
          return {
            ...existing,
            files: {
              'app.ts': { ...existing.files['app.ts'], content: 'export const x = 42;' },
            },
          };
        }
        return existing;
      });
      mocks.getGistFileRaw.mockResolvedValue('full-untruncated-content');

      const { result } = renderHook(() => useGistActions());
      await act(async () => {
        await result.current.exportGists([uncachedGist, truncatedGist, cachedGist], 'markdown');
      });

      // Cached gist skipped detail API
      expect(mocks.getGistForAnalysis).toHaveBeenCalledTimes(2);
      expect(mocks.getGistFileRaw).toHaveBeenCalledWith(
        'https://gist.githubusercontent.com/me/g-trunc/raw/large.txt',
        expect.any(AbortSignal),
      );
      expect(storeState.updateGist).toHaveBeenCalledTimes(2);

      const exported = await exportSpies.getCapturedText();
      expect(exported).toContain('export const x = 42;');
      expect(exported).toContain('full-untruncated-content');
      expect(exported).toContain('echo ok');
      expect(mocks.toast).toHaveBeenCalledWith('已导出 3 个 Gist（MARKDOWN）', 'success');
    } finally {
      exportSpies.restore();
    }
  });

  it('exportGists cancels cleanly without downloading when cancelBulkOperation is called', async () => {
    const exportSpies = createExportMocks();
    try {
      const slowGist: Gist = {
        ...gist,
        id: 'g-slow',
        files: {
          'slow.sh': {
            filename: 'slow.sh',
            type: 'application/x-sh',
            language: 'Shell',
            raw_url: 'https://gist.githubusercontent.com/me/g-slow/raw/slow.sh',
            size: 10,
          },
        },
      };
      let rejectPending!: (err: Error) => void;
      mocks.getGistForAnalysis.mockImplementation(
        () =>
          new Promise((_resolve, reject) => {
            rejectPending = reject;
          }),
      );

      const { result } = renderHook(() => useGistActions());
      let exportPromise!: Promise<void>;
      await act(async () => {
        exportPromise = result.current.exportGists([slowGist], 'json');
        await Promise.resolve();
      });

      expect(result.current.bulkProgress?.action).toBe('export');

      await act(async () => {
        result.current.cancelBulkOperation();
        const abortErr = new Error('Aborted');
        abortErr.name = 'AbortError';
        rejectPending(abortErr);
        await exportPromise;
      });

      expect(await exportSpies.getCapturedText()).toBeNull();
      expect(result.current.bulkProgress).toBeNull();
      expect(mocks.toast).toHaveBeenCalledWith('已取消批量导出', 'info');
    } finally {
      exportSpies.restore();
    }
  });

  it('exportGists shows warning toast and explicit missing markers when some gists fail to fetch', async () => {
    const exportSpies = createExportMocks();
    try {
      const failGist: Gist = {
        ...gist,
        id: 'g-fail',
        files: {
          'broken.ts': {
            filename: 'broken.ts',
            type: 'text/plain',
            language: 'TypeScript',
            raw_url: 'https://gist.githubusercontent.com/me/g-fail/raw/broken.ts',
            size: 10,
          },
        },
      };
      const okGist: Gist = {
        ...gist,
        id: 'g-ok',
        files: {
          'good.ts': {
            filename: 'good.ts',
            type: 'text/plain',
            language: 'TypeScript',
            size: 10,
            content: 'const ok = true;',
          },
        },
      };
      mocks.getGistForAnalysis.mockRejectedValue(new Error('404 Not Found'));
      mocks.getGistFileRaw.mockRejectedValue(new Error('404 Not Found'));

      const { result } = renderHook(() => useGistActions());
      await act(async () => {
        await result.current.exportGists([failGist, okGist], 'json');
      });

      const exported = await exportSpies.getCapturedText();
      const parsed = JSON.parse(exported!);
      expect(parsed[0].content_fetch_failed_files).toEqual(['broken.ts']);
      expect(parsed[0].files['broken.ts'].content_missing).toBe(true);
      expect(parsed[0].files['broken.ts'].content_fetch_failed).toBe(true);
      expect(parsed[1].files['good.ts'].content).toBe('const ok = true;');
      expect(mocks.toast).toHaveBeenCalledWith(
        '已导出 2 个 Gist（JSON），其中 1 个正文拉取失败，已保留 Raw 链接',
        'warning',
      );
    } finally {
      exportSpies.restore();
    }
  });
});
