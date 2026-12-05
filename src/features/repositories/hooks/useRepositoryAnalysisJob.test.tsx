import { StrictMode, type ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repository } from '../../../types';
import { useRepositoryAnalysisJob } from './useRepositoryAnalysisJob';
import { useAppStore } from '../../../store/useAppStore';

const mocks = vi.hoisted(() => ({
  useAppStore: vi.fn(),
  toast: vi.fn(),
  confirm: vi.fn(),
  analyzeRepositoriesPipelined: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  abort: vi.fn(),
  getStats: vi.fn(() => ({ averageResponseTime: 12 })),
  forceSyncToBackend: vi.fn(),
  syncFromBackend: vi.fn(),
  shouldBypassBackend: vi.fn(() => false),
  backend: {
    isAvailable: false,
    getBatchAnalysisStatus: vi.fn(),
    startBatchAnalysis: vi.fn(),
    pauseBatchAnalysis: vi.fn(),
    resumeBatchAnalysis: vi.fn(),
    stopBatchAnalysis: vi.fn(),
  },
}));

vi.mock('../../../store/useAppStore', () => ({
  useAppStore: mocks.useAppStore,
}));

vi.mock('../../../hooks/useDialog', () => ({
  useDialog: () => ({ toast: mocks.toast, confirm: mocks.confirm }),
}));

vi.mock('../../../services/aiAnalysisOptimizer', () => ({
  AIAnalysisOptimizer: vi.fn(function AIAnalysisOptimizer() {
    return {
      analyzeRepositoriesPipelined: mocks.analyzeRepositoriesPipelined,
      pause: mocks.pause,
      resume: mocks.resume,
      abort: mocks.abort,
      isPaused: vi.fn(() => false),
      getStats: mocks.getStats,
    };
  }),
}));

vi.mock('../../../services/aiService', () => ({
  AIService: vi.fn(),
}));

vi.mock('../../../services/githubApi', () => ({
  GitHubApiService: vi.fn(),
}));

vi.mock('../../../services/autoSync', () => ({
  forceSyncToBackend: mocks.forceSyncToBackend,
  syncFromBackend: mocks.syncFromBackend,
}));

vi.mock('../../../services/backendAdapter', () => ({
  backend: mocks.backend,
}));

vi.mock('../../../services/routeMode', () => ({
  shouldBypassBackend: mocks.shouldBypassBackend,
}));

const repository = (id: number, overrides: Partial<Repository> = {}): Repository => ({
  id,
  name: `repository-${id}`,
  full_name: `owner/repository-${id}`,
  description: 'Repository description',
  html_url: `https://github.com/owner/repository-${id}`,
  stargazers_count: 10,
  forks_count: 1,
  forks: 1,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  pushed_at: '2026-01-03T00:00:00.000Z',
  owner: { login: 'owner', avatar_url: 'https://example.com/avatar.png' },
  topics: [],
  ...overrides,
});

const createStoreState = () => ({
  githubToken: 'github-token',
  aiConfigs: [{
    id: 'ai-config',
    baseUrl: 'https://ai.example.com/v1',
    apiKey: 'ai-key',
    model: 'test-model',
    concurrency: 1,
  }],
  activeAIConfig: 'ai-config',
  language: 'zh' as const,
  updateRepository: vi.fn(),
  setLoading: vi.fn(),
  setAnalysisProgress: vi.fn(),
});

let storeState = createStoreState();
const mockUseAppStore = vi.mocked(useAppStore);
const runOptions = (repositories: Repository[], syncOnComplete = false) => ({
  repositories,
  scope: 'all' as const,
  syncOnComplete,
});

const renderJob = () => renderHook(() => useRepositoryAnalysisJob({ allCategories: [] }));

describe('useRepositoryAnalysisJob', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.backend.isAvailable = false;
    mocks.shouldBypassBackend.mockReturnValue(false);
    mocks.backend.getBatchAnalysisStatus.mockResolvedValue({ supported: true, job: null });
    mocks.backend.startBatchAnalysis.mockResolvedValue({ supported: false, job: null });
    mocks.backend.pauseBatchAnalysis.mockResolvedValue(null);
    mocks.backend.resumeBatchAnalysis.mockResolvedValue(null);
    mocks.backend.stopBatchAnalysis.mockResolvedValue(null);
    mocks.syncFromBackend.mockResolvedValue(undefined);
    storeState = createStoreState();
    mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) => (
      selector ? selector(storeState) : storeState
    )) as typeof useAppStore);
    mocks.confirm.mockResolvedValue(true);
    mocks.forceSyncToBackend.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('stores successful analysis results without syncing toolbar jobs', async () => {
    const target = repository(1, { custom_description: 'Keep me' });
    mocks.analyzeRepositoriesPipelined.mockImplementation(async (...args: unknown[]) => {
      const onProgress = args[5] as (current: number, total: number, concurrency: number) => void;
      const onResult = args[6] as (result: Record<string, unknown>) => void;
      onProgress(1, 1, 1);
      onResult({ success: true, repo: target, summary: 'AI summary', tags: ['ai'], platforms: ['web'] });
    });
    const { result } = renderJob();

    await act(async () => {
      await result.current.run(runOptions([target]));
    });

    expect(storeState.updateRepository).toHaveBeenCalledWith(expect.objectContaining({
      id: target.id,
      ai_summary: 'AI summary',
      ai_tags: ['ai'],
      custom_description: 'Keep me',
      analysis_failed: false,
    }));
    expect(mocks.forceSyncToBackend).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({ isRunning: false, isPaused: false, progress: { current: 0, total: 0 } });
  });

  it('stores both successful and failed results from a partially failing job and syncs once when requested', async () => {
    const successful = repository(1);
    const failed = repository(2, { custom_tags: ['user-tag'] });
    mocks.analyzeRepositoriesPipelined.mockImplementation(async (...args: unknown[]) => {
      const onResult = args[6] as (result: Record<string, unknown>) => void;
      onResult({ success: true, repo: successful, summary: 'done', tags: [], platforms: [] });
      onResult({ success: false, repo: failed, error: new Error('model unavailable') });
    });
    const { result } = renderJob();

    await act(async () => {
      await result.current.run(runOptions([successful, failed], true));
    });

    expect(storeState.updateRepository).toHaveBeenCalledTimes(2);
    expect(storeState.updateRepository).toHaveBeenCalledWith(expect.objectContaining({ id: failed.id, analysis_failed: true, analysis_error: 'model unavailable', custom_tags: ['user-tag'] }));
    expect(mocks.forceSyncToBackend).toHaveBeenCalledTimes(1);
  });

  it('pauses and resumes the active optimizer without starting a second job', async () => {
    const target = repository(1);
    let finishPipeline: (() => void) | undefined;
    mocks.analyzeRepositoriesPipelined.mockImplementation(() => new Promise<void>((resolve) => {
      finishPipeline = resolve;
    }));
    const { result } = renderJob();
    let runningJob!: Promise<boolean>;

    act(() => {
      runningJob = result.current.run(runOptions([target]));
    });
    await waitFor(() => expect(result.current.isRunning).toBe(true));

    act(() => result.current.pause());
    expect(mocks.pause).toHaveBeenCalledTimes(1);
    expect(result.current.isPaused).toBe(true);

    act(() => result.current.resume());
    expect(mocks.resume).toHaveBeenCalledTimes(1);
    expect(result.current.isPaused).toBe(false);

    await act(async () => {
      finishPipeline?.();
      await runningJob;
    });
    expect(mocks.analyzeRepositoriesPipelined).toHaveBeenCalledTimes(1);
  });

  it('leaves results written before a confirmed stop intact and resets task state', async () => {
    const target = repository(1, { custom_description: 'User value' });
    let finishPipeline: (() => void) | undefined;
    mocks.analyzeRepositoriesPipelined.mockImplementation((...args: unknown[]) => {
      const onResult = args[6] as (result: Record<string, unknown>) => void;
      onResult({ success: true, repo: target, summary: 'Completed before stop', tags: [], platforms: [] });
      return new Promise<void>((resolve) => {
        finishPipeline = resolve;
      });
    });
    mocks.abort.mockImplementation(() => finishPipeline?.());
    const { result } = renderJob();
    let runningJob!: Promise<boolean>;

    act(() => {
      runningJob = result.current.run(runOptions([target]));
    });
    await waitFor(() => expect(storeState.updateRepository).toHaveBeenCalledTimes(1));

    await act(async () => {
      await result.current.requestStop();
      await runningJob;
    });

    expect(mocks.abort).toHaveBeenCalledTimes(1);
    expect(storeState.updateRepository).toHaveBeenCalledWith(expect.objectContaining({ id: target.id, ai_summary: 'Completed before stop', custom_description: 'User value' }));
    expect(result.current).toMatchObject({ isRunning: false, isPaused: false });
  });

  it('does not abort or change task state when stop confirmation is cancelled', async () => {
    const target = repository(1);
    let finishPipeline: (() => void) | undefined;
    mocks.analyzeRepositoriesPipelined.mockImplementation(() => new Promise<void>((resolve) => {
      finishPipeline = resolve;
    }));
    const { result } = renderJob();
    let runningJob!: Promise<boolean>;

    act(() => {
      runningJob = result.current.run(runOptions([target]));
    });
    await waitFor(() => expect(result.current.isRunning).toBe(true));
    mocks.confirm.mockResolvedValueOnce(false);

    await act(async () => {
      await result.current.requestStop();
    });
    expect(mocks.abort).not.toHaveBeenCalled();
    expect(result.current.isRunning).toBe(true);

    await act(async () => {
      finishPipeline?.();
      await runningJob;
    });
  });

  it('reports optimizer exceptions and resets state', async () => {
    mocks.analyzeRepositoriesPipelined.mockRejectedValue(new Error('network unavailable'));
    const { result } = renderJob();

    await act(async () => {
      await result.current.run(runOptions([repository(1)]));
    });

    expect(mocks.toast).toHaveBeenCalledWith('AI分析失败，请检查AI配置和网络连接。', 'error');
    expect(result.current).toMatchObject({ isRunning: false, isPaused: false, progress: { current: 0, total: 0 } });
  });

  it('re-enables result writes after StrictMode rehearses the lifecycle cleanup', async () => {
    const target = repository(1);
    mocks.analyzeRepositoriesPipelined.mockImplementation(async (...args: unknown[]) => {
      const onResult = args[6] as (result: Record<string, unknown>) => void;
      onResult({ success: true, repo: target, summary: 'StrictMode result', tags: [], platforms: [] });
    });

    const { result } = renderHook(
      () => useRepositoryAnalysisJob({ allCategories: [] }),
      { wrapper: ({ children }: { children: ReactNode }) => <StrictMode>{children}</StrictMode> },
    );

    await act(async () => {
      await result.current.run(runOptions([target]));
    });

    expect(storeState.updateRepository).toHaveBeenCalledWith(expect.objectContaining({
      id: target.id,
      ai_summary: 'StrictMode result',
    }));
  });

  it('aborts an active job on unmount and prevents further result writes', async () => {
    const target = repository(1);
    let onResult: ((result: Record<string, unknown>) => void) | undefined;
    mocks.analyzeRepositoriesPipelined.mockImplementation((...args: unknown[]) => {
      onResult = args[6] as (result: Record<string, unknown>) => void;
      return new Promise<void>(() => undefined);
    });
    const { result, unmount } = renderJob();

    act(() => {
      void result.current.run(runOptions([target]));
    });
    await waitFor(() => expect(mocks.analyzeRepositoriesPipelined).toHaveBeenCalledTimes(1));
    unmount();
    onResult?.({ success: true, repo: target, summary: 'late result', tags: [], platforms: [] });

    expect(mocks.abort).toHaveBeenCalledTimes(1);
    expect(storeState.updateRepository).not.toHaveBeenCalled();
  });

  it('shows sleep/keep-open warning and guards beforeunload during foreground local analysis', async () => {
    const addSpy = vi.spyOn(window, 'addEventListener');
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    let finishPipeline: (() => void) | undefined;
    mocks.analyzeRepositoriesPipelined.mockImplementation(() => new Promise<void>((resolve) => {
      finishPipeline = resolve;
    }));
    const { result } = renderJob();
    let runningJob!: Promise<boolean>;

    act(() => {
      runningJob = result.current.run(runOptions([repository(1)]));
    });
    await waitFor(() => expect(result.current.isRunning).toBe(true));

    expect(mocks.confirm).toHaveBeenCalledWith(
      'AI分析确认',
      expect.stringContaining('设备不休眠'),
      { type: 'warning' },
    );
    expect(result.current.executionMode).toBe('local');
    expect(addSpy).toHaveBeenCalledWith('beforeunload', expect.any(Function));

    await act(async () => {
      finishPipeline?.();
      await runningJob;
    });
    expect(removeSpy).toHaveBeenCalledWith('beforeunload', expect.any(Function));
  });

  it('runs async backend batch job without beforeunload guard and keeps job running on unmount', async () => {
    vi.useFakeTimers();
    try {
      mocks.backend.isAvailable = true;
      const addSpy = vi.spyOn(window, 'addEventListener');
      const runningJobSnapshot = {
        jobId: 'job-1',
        status: 'running' as const,
        scope: 'all' as const,
        configId: 'ai-config',
        language: 'zh',
        total: 2,
        completed: 0,
        succeeded: 0,
        failed: 0,
        concurrency: 1,
        currentRepoFullName: 'owner/repository-1',
        startedAt: '2026-12-03T00:00:00.000Z',
        updatedAt: '2026-12-03T00:00:00.000Z',
        finishedAt: null,
        lastError: null,
      };
      mocks.backend.startBatchAnalysis.mockResolvedValue({ supported: true, job: runningJobSnapshot });
      mocks.backend.getBatchAnalysisStatus
        .mockResolvedValueOnce({ supported: true, job: null }) // initial mount check
        .mockResolvedValueOnce({ supported: true, job: null }) // check again before syncing
        .mockResolvedValueOnce({
          supported: true,
          job: { ...runningJobSnapshot, completed: 1, succeeded: 1 },
        })
        .mockResolvedValueOnce({
          supported: true,
          job: { ...runningJobSnapshot, status: 'completed', completed: 2, succeeded: 2, finishedAt: '2026-12-03T00:01:00.000Z' },
        });

      const { result, unmount } = renderJob();
      await act(async () => {
        await result.current.run(runOptions([repository(1), repository(2)]));
      });

      expect(mocks.confirm).toHaveBeenCalledWith(
        'AI分析确认',
        expect.stringContaining('关闭网页或设备休眠不会中断任务'),
        { type: 'warning' },
      );
      expect(mocks.forceSyncToBackend).toHaveBeenCalledWith({ reportFailures: true });
      expect(mocks.analyzeRepositoriesPipelined).not.toHaveBeenCalled();
      expect(result.current.executionMode).toBe('backend');
      expect(result.current.isRunning).toBe(true);
      expect(addSpy).not.toHaveBeenCalledWith('beforeunload', expect.any(Function));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(result.current.progress).toEqual({ current: 1, total: 2 });
      expect(mocks.syncFromBackend).toHaveBeenCalledTimes(1);

      act(() => result.current.pause());
      expect(mocks.backend.pauseBatchAnalysis).toHaveBeenCalledWith('job-1');
      act(() => result.current.resume());
      expect(mocks.backend.resumeBatchAnalysis).toHaveBeenCalledWith('job-1');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(result.current.isRunning).toBe(false);
      expect(mocks.syncFromBackend).toHaveBeenCalledTimes(2);
      expect(mocks.toast).toHaveBeenCalledWith('后端 AI 分析完成！成功: 2, 失败: 0', 'success');

      unmount();
      expect(mocks.backend.stopBatchAnalysis).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reattaches to an active backend job on mount and falls back to local when backend returns unsupported (404)', async () => {
    mocks.backend.isAvailable = true;
    const activeJob = {
      jobId: 'job-existing',
      status: 'paused' as const,
      scope: 'unanalyzed' as const,
      configId: 'ai-config',
      language: 'zh',
      total: 5,
      completed: 3,
      succeeded: 3,
      failed: 0,
      concurrency: 2,
      currentRepoFullName: null,
      startedAt: '2026-12-03T00:00:00.000Z',
      updatedAt: '2026-12-03T00:00:10.000Z',
      finishedAt: null,
      lastError: null,
    };
    mocks.backend.getBatchAnalysisStatus.mockResolvedValue({ supported: true, job: activeJob });

    const { result, unmount } = renderJob();
    await waitFor(() => expect(result.current.isRunning).toBe(true));
    expect(result.current.executionMode).toBe('backend');
    expect(result.current.isPaused).toBe(true);
    expect(result.current.progress).toEqual({ current: 3, total: 5 });

    unmount();
    expect(mocks.backend.stopBatchAnalysis).not.toHaveBeenCalled();

    // Now test 404 fallback to local optimizer: requires foreground re-confirmation
    mocks.backend.getBatchAnalysisStatus.mockResolvedValue({ supported: true, job: null });
    mocks.backend.startBatchAnalysis.mockResolvedValue({ supported: false, job: null });
    mocks.analyzeRepositoriesPipelined.mockResolvedValue(undefined);

    // 1) User declines foreground fallback -> stays idle, does not run local optimizer
    mocks.confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const { result: resultDecline } = renderJob();
    await act(async () => {
      const started = await resultDecline.current.run(runOptions([repository(1)]));
      expect(started).toBe(false);
    });
    expect(mocks.confirm).toHaveBeenLastCalledWith(
      'AI分析确认',
      expect.stringContaining('设备不休眠'),
      { type: 'warning' },
    );
    expect(mocks.analyzeRepositoriesPipelined).not.toHaveBeenCalled();

    // 2) User confirms foreground fallback -> runs local optimizer
    mocks.confirm.mockResolvedValue(true);
    const { result: result2 } = renderJob();
    await act(async () => {
      const started = await result2.current.run(runOptions([repository(1)]));
      expect(started).toBe(true);
    });
    expect(mocks.analyzeRepositoriesPipelined).toHaveBeenCalledTimes(1);
  });

  it('recovers a running backend job after its start response is lost', async () => {
    mocks.backend.isAvailable = true;
    mocks.backend.getBatchAnalysisStatus
      .mockResolvedValueOnce({ supported: true, job: null })
      .mockResolvedValueOnce({ supported: true, job: null })
      .mockResolvedValueOnce({
        supported: true,
        job: { jobId: 'accepted-job', status: 'running', completed: 0, total: 1 },
      });
    mocks.backend.startBatchAnalysis.mockRejectedValueOnce(new Error('Response lost'));
    const { result } = renderJob();
    await act(async () => {
      expect(await result.current.run(runOptions([repository(1)]))).toBe(true);
    });
    expect(result.current.executionMode).toBe('backend');
    expect(mocks.backend.startBatchAnalysis).toHaveBeenCalledTimes(1);
  });

  it('keeps the job controllable when the start response and the status query both fail', async () => {
    vi.useFakeTimers();
    try {
      mocks.backend.isAvailable = true;
      let statusCalls = 0;
      mocks.backend.getBatchAnalysisStatus.mockImplementation(async () => {
        statusCalls += 1;
        // 前两次：挂载时的恢复检查与 run() 启动前查询，均无活跃任务
        if (statusCalls <= 2) return { supported: true, job: null };
        // 之后两次：启动响应丢失后的重查与首次自动重连都不可达
        if (statusCalls <= 4) throw new Error('status unreachable');
        // 第二次自动重连找到已接受的任务
        return { supported: true, job: { jobId: 'late-job', status: 'running', completed: 0, total: 1 } };
      });
      mocks.backend.startBatchAnalysis.mockRejectedValueOnce(new Error('Response lost'));

      const { result } = renderJob();
      await act(async () => {
        expect(await result.current.run(runOptions([repository(1)]))).toBe(true);
      });
      expect(result.current.isRunning).toBe(true);
      expect(result.current.backendConnectionLost).toBe(true);
      expect(mocks.backend.startBatchAnalysis).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      expect(result.current.backendConnectionLost).toBe(false);
      expect(result.current.isRunning).toBe(true);
      expect(mocks.backend.startBatchAnalysis).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['completed', 'running'] as const)('ignores the previous job and handles a recovered %s job', async (status) => {
    vi.useFakeTimers();
    try {
      const previousJob = { jobId: 'old-job', status: 'completed', completed: 1, total: 1 };
      const recoveredJob = { jobId: 'new-job', status, completed: 1, total: 1 };
      mocks.backend.isAvailable = true;
      mocks.backend.getBatchAnalysisStatus
        .mockResolvedValue({ supported: true, job: previousJob })
        .mockResolvedValueOnce({ supported: true, job: previousJob })
        .mockResolvedValueOnce({ supported: true, job: previousJob })
        .mockRejectedValueOnce(new Error('Status unreachable'))
        .mockResolvedValueOnce({ supported: true, job: previousJob })
        .mockResolvedValueOnce({ supported: true, job: recoveredJob });
      mocks.backend.startBatchAnalysis.mockRejectedValueOnce(new Error('Response lost'));
      mocks.backend.stopBatchAnalysis.mockResolvedValueOnce({ ...recoveredJob, status: 'stopped' });

      const { result } = renderJob();
      await act(async () => {
        expect(await result.current.run(runOptions([repository(1)]))).toBe(true);
      });
      if (status === 'running') {
        await act(async () => { expect(await result.current.requestStop()).toBe(true); });
      }
      await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
      expect(result.current.isRunning).toBe(true);
      expect(mocks.syncFromBackend).not.toHaveBeenCalled();
      expect(mocks.backend.stopBatchAnalysis).not.toHaveBeenCalled();

      await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
      expect(result.current.isRunning).toBe(false);
      expect(mocks.syncFromBackend).toHaveBeenCalledTimes(1);
      expect(mocks.backend.startBatchAnalysis).toHaveBeenCalledTimes(1);
      if (status === 'running') {
        expect(mocks.backend.stopBatchAnalysis).toHaveBeenCalledExactlyOnceWith('new-job');
      }
    } finally {
      mocks.backend.stopBatchAnalysis.mockReset();
      vi.useRealTimers();
    }
  });

  it('asks before falling back on an older backend without pushing a snapshot', async () => {
    mocks.backend.isAvailable = true;
    mocks.backend.getBatchAnalysisStatus.mockResolvedValue({ supported: false, job: null });
    mocks.confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const { result } = renderJob();
    await act(async () => {
      expect(await result.current.run(runOptions([repository(1)]))).toBe(false);
    });
    expect(mocks.confirm).toHaveBeenCalledTimes(2);
    expect(mocks.forceSyncToBackend).not.toHaveBeenCalled();
    expect(mocks.backend.startBatchAnalysis).not.toHaveBeenCalled();
  });

  it('reattaches before pushing a snapshot when another client has started a batch', async () => {
    mocks.backend.isAvailable = true;
    mocks.backend.getBatchAnalysisStatus
      .mockResolvedValueOnce({ supported: true, job: null })
      .mockResolvedValueOnce({
        supported: true,
        job: { jobId: 'remote-job', status: 'running', completed: 1, total: 3 },
      });
    const { result } = renderJob();
    await act(async () => {
      expect(await result.current.run(runOptions([repository(1)]))).toBe(true);
    });
    expect(result.current.progress).toEqual({ current: 1, total: 3 });
    expect(mocks.forceSyncToBackend).not.toHaveBeenCalled();
    expect(mocks.backend.startBatchAnalysis).not.toHaveBeenCalled();
  });

  it('aborts backend startup if forceSyncToBackend fails or stop is requested during pre-sync', async () => {
    mocks.backend.isAvailable = true;

    // 1) Pre-sync failure aborts startup without calling startBatchAnalysis
    mocks.forceSyncToBackend.mockRejectedValueOnce(new Error('sync failed'));
    const { result } = renderJob();
    await act(async () => {
      const started = await result.current.run(runOptions([repository(1)]));
      expect(started).toBe(false);
    });
    expect(mocks.backend.startBatchAnalysis).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith('AI分析失败，请检查AI配置和网络连接。', 'error');

    // 2) Stop requested while forceSyncToBackend is still in flight cancels submission
    let resolveSync!: () => void;
    mocks.forceSyncToBackend.mockImplementationOnce(() => new Promise<void>((res) => {
      resolveSync = res;
    }));
    let runPromise!: Promise<boolean>;
    act(() => {
      runPromise = result.current.run(runOptions([repository(1)]));
    });
    await waitFor(() => expect(result.current.isRunning).toBe(true));

    await act(async () => {
      const stopped = await result.current.requestStop();
      expect(stopped).toBe(true);
    });
    expect(mocks.abort).not.toHaveBeenCalled();

    await act(async () => {
      resolveSync();
      const started = await runPromise;
      expect(started).toBe(false);
    });
    expect(mocks.backend.startBatchAnalysis).not.toHaveBeenCalled();
    expect(result.current.isRunning).toBe(false);
  });

  it('keeps a newly submitted job controllable when stopping it fails', async () => {
    mocks.backend.isAvailable = true;
    const job = { jobId: 'job-1', status: 'running', completed: 0, total: 1, succeeded: 0, failed: 0 };
    let finishStart!: () => void;
    mocks.backend.startBatchAnalysis.mockImplementationOnce(() => new Promise<{ supported: boolean; job: typeof job }>((resolve) => {
      finishStart = () => resolve({ supported: true, job });
    }));
    mocks.backend.stopBatchAnalysis
      .mockRejectedValueOnce(new Error('connection lost'))
      .mockResolvedValueOnce({ ...job, status: 'stopped' });

    const { result } = renderJob();
    let running!: Promise<boolean>;
    act(() => { running = result.current.run(runOptions([repository(1)])); });
    await waitFor(() => expect(mocks.backend.startBatchAnalysis).toHaveBeenCalled());
    await act(async () => { await result.current.requestStop(); });
    await act(async () => { finishStart(); await running; });

    expect(result.current.isRunning).toBe(true);
    expect(mocks.toast).not.toHaveBeenCalledWith(expect.stringContaining('AI分析已停止'), 'success');

    await act(async () => { await result.current.requestStop(); });
    expect(mocks.backend.stopBatchAnalysis).toHaveBeenCalledTimes(2);
    expect(result.current.isRunning).toBe(false);
  });

  it('does not restore loading when a backend start returns after unmount', async () => {
    mocks.backend.isAvailable = true;
    const job = { jobId: 'job-1', status: 'running', completed: 0, total: 1 };
    let finishStart!: () => void;
    mocks.backend.startBatchAnalysis.mockImplementationOnce(() => new Promise<{ supported: boolean; job: typeof job }>((resolve) => {
      finishStart = () => resolve({ supported: true, job });
    }));
    const { result, unmount } = renderJob();
    let running!: Promise<boolean>;
    act(() => { running = result.current.run(runOptions([repository(1)])); });
    await waitFor(() => expect(mocks.backend.startBatchAnalysis).toHaveBeenCalled());
    unmount();
    await act(async () => { finishStart(); await running; });
    expect(storeState.setLoading).toHaveBeenLastCalledWith(false);
    expect(storeState.setAnalysisProgress).toHaveBeenLastCalledWith({ current: 0, total: 0 });
    expect(mocks.backend.stopBatchAnalysis).not.toHaveBeenCalled();
  });

  it('keeps running guard locked while finishBackendJob syncs and surfaces poll connection loss', async () => {
    vi.useFakeTimers();
    try {
      mocks.backend.isAvailable = true;
      const baseJob = {
        jobId: 'job-poll',
        status: 'running' as const,
        scope: 'all' as const,
        configId: 'ai-config',
        language: 'zh',
        total: 1,
        completed: 0,
        succeeded: 0,
        failed: 0,
        concurrency: 1,
        currentRepoFullName: 'owner/repository-1',
        startedAt: '2026-12-03T00:00:00.000Z',
        updatedAt: '2026-12-03T00:00:00.000Z',
        finishedAt: null,
        lastError: null,
      };
      mocks.backend.startBatchAnalysis.mockResolvedValue({ supported: true, job: baseJob });
      let resolveFinalSync!: () => void;
      mocks.syncFromBackend.mockImplementationOnce(() => new Promise<void>((res) => {
        resolveFinalSync = res;
      }));

      mocks.backend.getBatchAnalysisStatus
        .mockResolvedValueOnce({ supported: true, job: null })
        .mockResolvedValueOnce({ supported: true, job: null })
        .mockRejectedValueOnce(new Error('network 1'))
        .mockRejectedValueOnce(new Error('network 2'))
        .mockResolvedValueOnce({
          supported: true,
          job: { ...baseJob, status: 'completed', completed: 1, succeeded: 1 },
        });

      const { result } = renderJob();
      await act(async () => {
        await result.current.run(runOptions([repository(1)]));
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(result.current.backendConnectionLost).toBe(false);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(result.current.backendConnectionLost).toBe(true);
      expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('无法连接后端'), 'warning');

      // Recovers on third poll -> enters finishBackendJob while syncFromBackend is pending
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(result.current.backendConnectionLost).toBe(false);
      // Duplicate run() must still be rejected while final sync is settling
      await act(async () => {
        const dup = await result.current.run(runOptions([repository(1)]));
        expect(dup).toBe(false);
      });

      await act(async () => {
        resolveFinalSync();
        await Promise.resolve();
      });
      expect(result.current.isRunning).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
