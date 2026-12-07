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
  syncBatchAnalysisPrerequisites: vi.fn(),
  syncFromBackend: vi.fn(),
  shouldBypassBackend: vi.fn(() => false),
  availabilityListeners: new Set<() => void>(),
  backend: {
    isAvailable: false,
    subscribeAvailability: vi.fn((listener: () => void) => {
      mocks.availabilityListeners.add(listener);
      return () => {
        mocks.availabilityListeners.delete(listener);
      };
    }),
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
  syncBatchAnalysisPrerequisites: mocks.syncBatchAnalysisPrerequisites,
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
    mocks.availabilityListeners.clear();
    mocks.backend.isAvailable = false;
    mocks.shouldBypassBackend.mockReset().mockReturnValue(false);
    mocks.backend.getBatchAnalysisStatus.mockReset().mockResolvedValue({ supported: true, job: null });
    mocks.backend.startBatchAnalysis.mockReset().mockResolvedValue({ supported: false, job: null });
    mocks.backend.pauseBatchAnalysis.mockReset().mockResolvedValue(null);
    mocks.backend.resumeBatchAnalysis.mockReset().mockResolvedValue(null);
    mocks.backend.stopBatchAnalysis.mockReset().mockResolvedValue(null);
    mocks.syncFromBackend.mockReset().mockResolvedValue({ repositoriesSynced: true, applied: true });
    storeState = createStoreState();
    mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) => (
      selector ? selector(storeState) : storeState
    )) as typeof useAppStore);
    mocks.confirm.mockReset().mockResolvedValue(true);
    mocks.forceSyncToBackend.mockReset().mockResolvedValue(undefined);
    mocks.syncBatchAnalysisPrerequisites.mockReset().mockResolvedValue(undefined);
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
    let runningJob!: Promise<unknown>;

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
    let runningJob!: Promise<unknown>;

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
    let runningJob!: Promise<unknown>;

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
    let runningJob!: Promise<unknown>;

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

  it('guards beforeunload while submitting and drops it once backend confirms job, then handles pause/resume and terminal sync', async () => {
    vi.useFakeTimers();
    try {
      mocks.backend.isAvailable = true;
      const addSpy = vi.spyOn(window, 'addEventListener');
      const removeSpy = vi.spyOn(window, 'removeEventListener');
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
      let resolveStart!: (value: { supported: boolean; job: typeof runningJobSnapshot }) => void;
      mocks.backend.startBatchAnalysis.mockImplementationOnce(() => new Promise((resolve) => {
        resolveStart = resolve;
      }));
      mocks.backend.pauseBatchAnalysis.mockResolvedValue({ ...runningJobSnapshot, status: 'paused', completed: 1, succeeded: 1 });
      mocks.backend.resumeBatchAnalysis.mockResolvedValue({ ...runningJobSnapshot, status: 'running', completed: 1, succeeded: 1 });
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

      const { result } = renderJob();
      let runPromise!: Promise<unknown>;
      act(() => {
        runPromise = result.current.run(runOptions([repository(1), repository(2)]));
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(mocks.backend.startBatchAnalysis).toHaveBeenCalledTimes(1);
      // While startBatchAnalysis is still in flight, executionMode is 'submitting' and beforeunload is active
      expect(result.current.executionMode).toBe('submitting');
      expect(addSpy).toHaveBeenCalledWith('beforeunload', expect.any(Function));

      await act(async () => {
        resolveStart({ supported: true, job: runningJobSnapshot });
        expect(await runPromise).toBe('started');
      });

      expect(mocks.confirm).toHaveBeenCalledWith(
        'AI分析确认',
        expect.stringMatching(/关闭.*不会中断任务/),
        { type: 'warning' },
      );
      expect(mocks.syncBatchAnalysisPrerequisites).toHaveBeenCalledWith([repository(1), repository(2)]);
      expect(mocks.forceSyncToBackend).not.toHaveBeenCalled();
      expect(mocks.analyzeRepositoriesPipelined).not.toHaveBeenCalled();
      expect(result.current.executionMode).toBe('backend');
      expect(result.current.isRunning).toBe(true);
      expect(removeSpy).toHaveBeenCalledWith('beforeunload', expect.any(Function));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(result.current.progress).toEqual({ current: 1, total: 2 });
      expect(mocks.syncFromBackend).toHaveBeenCalledTimes(1);

      await act(async () => {
        result.current.pause();
        await Promise.resolve();
      });
      expect(mocks.backend.pauseBatchAnalysis).toHaveBeenCalledWith('job-1');
      expect(result.current.isPaused).toBe(true);

      await act(async () => {
        result.current.resume();
        await Promise.resolve();
      });
      expect(mocks.backend.resumeBatchAnalysis).toHaveBeenCalledWith('job-1');
      expect(result.current.isPaused).toBe(false);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(result.current.isRunning).toBe(false);
      expect(mocks.syncFromBackend).toHaveBeenCalledWith({ waitForInFlight: true });
      expect(mocks.syncFromBackend).toHaveBeenCalledTimes(2);
      expect(mocks.toast).toHaveBeenCalledWith('后端 AI 分析完成！成功: 2, 失败: 0', 'success');
      expect(mocks.backend.stopBatchAnalysis).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps backend job running when unmounted while status is still running', async () => {
    vi.useFakeTimers();
    try {
      mocks.backend.isAvailable = true;
      const runningJobSnapshot = {
        jobId: 'job-unmount-running',
        status: 'running' as const,
        scope: 'all' as const,
        configId: 'ai-config',
        language: 'zh',
        total: 3,
        completed: 1,
        succeeded: 1,
        failed: 0,
        concurrency: 1,
        currentRepoFullName: 'owner/repository-2',
        startedAt: '2026-12-03T00:00:00.000Z',
        updatedAt: '2026-12-03T00:00:05.000Z',
        finishedAt: null,
        lastError: null,
      };
      mocks.backend.startBatchAnalysis.mockResolvedValue({ supported: true, job: runningJobSnapshot });
      mocks.backend.getBatchAnalysisStatus
        .mockResolvedValueOnce({ supported: true, job: null })
        .mockResolvedValueOnce({ supported: true, job: null })
        .mockResolvedValue({ supported: true, job: runningJobSnapshot });

      const { result, unmount } = renderJob();
      await act(async () => {
        expect(await result.current.run(runOptions([repository(1), repository(2), repository(3)]))).toBe('started');
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(result.current.isRunning).toBe(true);
      expect(result.current.executionMode).toBe('backend');

      const statusCallsBeforeUnmount = mocks.backend.getBatchAnalysisStatus.mock.calls.length;
      unmount();
      expect(mocks.backend.stopBatchAnalysis).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      expect(mocks.backend.getBatchAnalysisStatus).toHaveBeenCalledTimes(statusCallsBeforeUnmount);
      expect(mocks.backend.stopBatchAnalysis).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not report pause as succeeded when backend pause returns null and keeps controls retryable', async () => {
    mocks.backend.isAvailable = true;
    const runningJobSnapshot = {
      jobId: 'job-null-pause',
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
    mocks.backend.pauseBatchAnalysis
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...runningJobSnapshot, status: 'paused' });

    const { result } = renderJob();
    await act(async () => {
      expect(await result.current.run(runOptions([repository(1), repository(2)]))).toBe('started');
    });

    await act(async () => {
      result.current.pause();
      await Promise.resolve();
    });
    expect(result.current.isPaused).toBe(false);
    expect(result.current.isPausePending).toBe(false);
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.stringMatching(/暂停后端分析任务失败|backend-pause-failed/),
      'error',
    );

    // Retryable after null / failure response
    await act(async () => {
      result.current.pause();
      await Promise.resolve();
    });
    expect(mocks.backend.pauseBatchAnalysis).toHaveBeenCalledTimes(2);
    expect(result.current.isPaused).toBe(true);
  });

  it('keeps confirmed pause state until server confirms and serializes rapid pause -> resume in order', async () => {
    mocks.backend.isAvailable = true;
    const baseJob: {
      jobId: string;
      status: 'running' | 'paused';
      scope: 'all';
      configId: string;
      language: string;
      total: number;
      completed: number;
      succeeded: number;
      failed: number;
      concurrency: number;
      currentRepoFullName: string | null;
      startedAt: string;
      updatedAt: string;
      finishedAt: string | null;
      lastError: string | null;
    } = {
      jobId: 'job-serialize',
      status: 'running',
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
    let resolvePause!: (job: typeof baseJob) => void;
    let resolveResume!: (job: typeof baseJob) => void;
    const callOrder: string[] = [];

    mocks.backend.startBatchAnalysis.mockResolvedValue({ supported: true, job: baseJob });
    mocks.backend.pauseBatchAnalysis.mockImplementationOnce(() => {
      callOrder.push('pause');
      return new Promise((res) => { resolvePause = res; });
    });
    mocks.backend.resumeBatchAnalysis.mockImplementationOnce(() => {
      callOrder.push('resume');
      return new Promise((res) => { resolveResume = res; });
    });

    const { result } = renderJob();
    await act(async () => {
      await result.current.run(runOptions([repository(1), repository(2)]));
    });

    await act(async () => {
      result.current.pause();
      result.current.resume();
      await Promise.resolve();
    });

    // Neither optimistically flipped nor overlapped before pause settles
    expect(result.current.isPaused).toBe(false);
    expect(result.current.isPausePending).toBe(true);
    expect(callOrder).toEqual(['pause']);
    expect(mocks.backend.resumeBatchAnalysis).not.toHaveBeenCalled();

    await act(async () => {
      resolvePause({ ...baseJob, status: 'paused' });
      await Promise.resolve();
    });
    await waitFor(() => expect(callOrder).toEqual(['pause', 'resume']));
    expect(result.current.isPaused).toBe(true);
    expect(result.current.isPausePending).toBe(true);

    await act(async () => {
      resolveResume({ ...baseJob, status: 'running' });
      await Promise.resolve();
    });
    expect(result.current.isPaused).toBe(false);
    expect(result.current.isPausePending).toBe(false);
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
      expect(started).toBe('cancelled');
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
      expect(started).toBe('started');
    });
    expect(mocks.analyzeRepositoriesPipelined).toHaveBeenCalledTimes(1);
  });

  it('recovers a running backend job after its start response is lost when clientRequestId matches', async () => {
    mocks.backend.isAvailable = true;
    let capturedClientRequestId: string | undefined;
    mocks.backend.startBatchAnalysis.mockImplementationOnce((payload: { clientRequestId?: string }) => {
      capturedClientRequestId = payload.clientRequestId;
      return Promise.reject(new Error('Response lost'));
    });
    mocks.backend.getBatchAnalysisStatus
      .mockResolvedValueOnce({ supported: true, job: null })
      .mockResolvedValueOnce({ supported: true, job: null })
      .mockImplementationOnce(async () => ({
        supported: true,
        job: { jobId: 'accepted-job', clientRequestId: capturedClientRequestId, status: 'running', completed: 0, total: 1 },
      }));
    const { result } = renderJob();
    await act(async () => {
      expect(await result.current.run(runOptions([repository(1)]))).toBe('started');
    });
    expect(result.current.executionMode).toBe('backend');
    expect(mocks.backend.startBatchAnalysis).toHaveBeenCalledTimes(1);
    expect(capturedClientRequestId).toBeTruthy();
  });

  it('keeps the job controllable when the start response and the status query both fail', async () => {
    vi.useFakeTimers();
    try {
      mocks.backend.isAvailable = true;
      let statusCalls = 0;
      let capturedClientRequestId: string | undefined;
      mocks.backend.getBatchAnalysisStatus.mockImplementation(async () => {
        statusCalls += 1;
        // 前两次：挂载时的恢复检查与 run() 启动前查询，均无活跃任务
        if (statusCalls <= 2) return { supported: true, job: null };
        // 之后两次：启动响应丢失后的重查与首次自动重连都不可达
        if (statusCalls <= 4) throw new Error('status unreachable');
        // 第二次自动重连找到已接受的任务
        return { supported: true, job: { jobId: 'late-job', clientRequestId: capturedClientRequestId, status: 'running', completed: 0, total: 1 } };
      });
      mocks.backend.startBatchAnalysis.mockImplementationOnce((payload: { clientRequestId?: string }) => {
        capturedClientRequestId = payload.clientRequestId;
        return Promise.reject(new Error('Response lost'));
      });

      const { result } = renderJob();
      await act(async () => {
        expect(await result.current.run(runOptions([repository(1)]))).toBe('uncertain');
      });
      expect(result.current.isRunning).toBe(true);
      expect(result.current.executionMode).toBe('submitting');
      expect(result.current.backendConnectionLost).toBe(true);
      expect(mocks.backend.startBatchAnalysis).toHaveBeenCalledTimes(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(4000);
      });
      expect(result.current.backendConnectionLost).toBe(false);
      expect(result.current.executionMode).toBe('backend');
      expect(result.current.isRunning).toBe(true);
      expect(mocks.backend.startBatchAnalysis).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['completed', 'running'] as const)('ignores the previous job and handles a recovered %s job matching clientRequestId', async (status) => {
    vi.useFakeTimers();
    try {
      const previousJob = { jobId: 'old-job', status: 'completed', completed: 1, total: 1 };
      let capturedClientRequestId: string | undefined;
      const recoveredJobBase = { jobId: 'new-job', status, completed: 1, total: 1 };
      mocks.backend.isAvailable = true;
      mocks.backend.getBatchAnalysisStatus
        .mockResolvedValue({ supported: true, job: previousJob })
        .mockResolvedValueOnce({ supported: true, job: previousJob })
        .mockResolvedValueOnce({ supported: true, job: previousJob })
        .mockRejectedValueOnce(new Error('Status unreachable'))
        .mockResolvedValueOnce({ supported: true, job: previousJob })
        .mockImplementationOnce(async () => ({
          supported: true,
          job: { ...recoveredJobBase, clientRequestId: capturedClientRequestId },
        }));
      mocks.backend.startBatchAnalysis.mockImplementationOnce((payload: { clientRequestId?: string }) => {
        capturedClientRequestId = payload.clientRequestId;
        return Promise.reject(new Error('Response lost'));
      });
      mocks.backend.stopBatchAnalysis.mockResolvedValueOnce({ ...recoveredJobBase, status: 'stopped' });

      const { result } = renderJob();
      await act(async () => {
        expect(await result.current.run(runOptions([repository(1)]))).toBe('uncertain');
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
      expect(await result.current.run(runOptions([repository(1)]))).toBe('cancelled');
    });
    expect(mocks.confirm).toHaveBeenCalledTimes(2);
    expect(mocks.forceSyncToBackend).not.toHaveBeenCalled();
    expect(mocks.backend.startBatchAnalysis).not.toHaveBeenCalled();
  });

  it('reattaches before pushing a snapshot and returns attached when another client has started a batch', async () => {
    mocks.backend.isAvailable = true;
    mocks.backend.getBatchAnalysisStatus
      .mockResolvedValueOnce({ supported: true, job: null })
      .mockResolvedValueOnce({
        supported: true,
        job: { jobId: 'remote-job', status: 'running', completed: 1, total: 3 },
      });
    const { result } = renderJob();
    await act(async () => {
      expect(await result.current.run(runOptions([repository(1)]))).toBe('attached');
    });
    expect(result.current.progress).toEqual({ current: 1, total: 3 });
    expect(mocks.forceSyncToBackend).not.toHaveBeenCalled();
    expect(mocks.backend.startBatchAnalysis).not.toHaveBeenCalled();
  });

  it('returns attached on 409 alreadyRunning from startBatchAnalysis', async () => {
    mocks.backend.isAvailable = true;
    mocks.backend.startBatchAnalysis.mockResolvedValueOnce({
      supported: true,
      alreadyRunning: true,
      job: { jobId: 'conflict-job', status: 'running', completed: 1, total: 4 },
    });
    const { result } = renderJob();
    await act(async () => {
      expect(await result.current.run(runOptions([repository(1)]))).toBe('attached');
    });
    expect(result.current.isRunning).toBe(true);
    expect(result.current.progress).toEqual({ current: 1, total: 4 });
  });

  it('aborts backend startup if syncBatchAnalysisPrerequisites fails or stop is requested during pre-sync', async () => {
    mocks.backend.isAvailable = true;

    // 1) Pre-sync failure aborts startup without calling startBatchAnalysis
    mocks.syncBatchAnalysisPrerequisites.mockRejectedValueOnce(new Error('sync failed'));
    const { result } = renderJob();
    await act(async () => {
      const started = await result.current.run(runOptions([repository(1)]));
      expect(started).toBe('cancelled');
    });
    expect(mocks.backend.startBatchAnalysis).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith('AI分析失败，请检查AI配置和网络连接。', 'error');

    // 2) Stop requested while syncBatchAnalysisPrerequisites is still in flight cancels submission
    let resolveSync!: () => void;
    mocks.syncBatchAnalysisPrerequisites.mockImplementationOnce(() => new Promise<void>((res) => {
      resolveSync = res;
    }));
    let runPromise!: Promise<unknown>;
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
      expect(started).toBe('cancelled');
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
    let running!: Promise<unknown>;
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
    let running!: Promise<unknown>;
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
        expect(dup).toBe('cancelled');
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

  it('reattaches when backend availability flips to available after mount', async () => {
    mocks.backend.isAvailable = false;
    const { result } = renderJob();
    expect(result.current.isRunning).toBe(false);

    mocks.backend.isAvailable = true;
    mocks.backend.getBatchAnalysisStatus.mockResolvedValueOnce({
      supported: true,
      job: { jobId: 'late-avail-job', status: 'running', completed: 2, total: 5 },
    });

    await act(async () => {
      mocks.availabilityListeners.forEach((listener) => listener());
      await Promise.resolve();
    });

    await waitFor(() => expect(result.current.isRunning).toBe(true));
    expect(result.current.executionMode).toBe('backend');
    expect(result.current.progress).toEqual({ current: 2, total: 5 });
  });

  it('treats explicit 404 business errors and 503 rejections without new job as explicit failures rather than submitUnknown', async () => {
    mocks.backend.isAvailable = true;
    const err404 = Object.assign(new Error('AI config not found'), { statusCode: 404, code: 'AI_CONFIG_NOT_FOUND' });
    mocks.backend.startBatchAnalysis.mockRejectedValueOnce(err404);

    const { result } = renderJob();
    await act(async () => {
      expect(await result.current.run(runOptions([repository(1)]))).toBe('cancelled');
    });
    expect(result.current.isRunning).toBe(false);
    expect(result.current.needsReconnect).toBe(false);
    expect(mocks.toast).toHaveBeenCalledWith('AI分析失败，请检查AI配置和网络连接。', 'error');

    const err503 = Object.assign(new Error('Shutting down'), { statusCode: 503, code: 'SERVER_SHUTTING_DOWN' });
    mocks.backend.startBatchAnalysis.mockRejectedValueOnce(err503);
    mocks.backend.getBatchAnalysisStatus
      .mockResolvedValueOnce({ supported: true, job: null })
      .mockResolvedValueOnce({ supported: true, job: null });

    await act(async () => {
      expect(await result.current.run(runOptions([repository(1)]))).toBe('cancelled');
    });
    expect(result.current.isRunning).toBe(false);
    expect(result.current.needsReconnect).toBe(false);
  });

  it('surfaces an explicit reconnect entry after unknown-submit recovery exhausts retries without auto-resubmitting', async () => {
    vi.useFakeTimers();
    try {
      mocks.backend.isAvailable = true;
      mocks.backend.getBatchAnalysisStatus.mockRejectedValue(new Error('network down'));
      mocks.backend.getBatchAnalysisStatus
        .mockResolvedValueOnce({ supported: true, job: null })
        .mockResolvedValueOnce({ supported: true, job: null });
      mocks.backend.startBatchAnalysis.mockRejectedValueOnce(new Error('Response lost'));

      const { result } = renderJob();
      await act(async () => {
        expect(await result.current.run(runOptions([repository(1)]))).toBe('uncertain');
      });
      expect(result.current.isRunning).toBe(true);
      expect(result.current.needsReconnect).toBe(false);

      // Advance through all 15 recovery attempts (15 * 2000ms = 30000ms)
      for (let i = 0; i < 15; i++) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(2000);
        });
      }

      expect(result.current.isRunning).toBe(false);
      expect(result.current.needsReconnect).toBe(true);
      expect(mocks.backend.startBatchAnalysis).toHaveBeenCalledTimes(1);
      expect(mocks.toast).toHaveBeenCalledWith(
        expect.stringMatching(/无法确认后端批量分析任务是否已启动|backend-submit-recovery-exhausted/),
        'error',
      );

      // Explicit reconnect finds the recovered active job without resubmitting startBatchAnalysis
      mocks.backend.getBatchAnalysisStatus.mockResolvedValueOnce({
        supported: true,
        job: { jobId: 'recovered-after-manual', status: 'running', completed: 1, total: 2 },
      });
      await act(async () => {
        expect(await result.current.reconnect()).toBe(true);
      });
      expect(result.current.needsReconnect).toBe(false);
      expect(result.current.isRunning).toBe(true);
      expect(result.current.progress).toEqual({ current: 1, total: 2 });
      expect(mocks.backend.startBatchAnalysis).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('warns and allows retry when backend job finishes but result sync fails', async () => {
    vi.useFakeTimers();
    try {
      mocks.backend.isAvailable = true;
      const baseJob = {
        jobId: 'job-sync-fail',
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
      mocks.backend.getBatchAnalysisStatus
        .mockResolvedValueOnce({ supported: true, job: null })
        .mockResolvedValueOnce({ supported: true, job: null })
        .mockResolvedValueOnce({
          supported: true,
          job: { ...baseJob, status: 'completed', completed: 1, succeeded: 1 },
        });
      mocks.syncFromBackend
        .mockResolvedValueOnce({ repositoriesSynced: false, applied: false, reason: 'error' })
        .mockResolvedValueOnce({ repositoriesSynced: true, applied: true });

      const { result } = renderJob();
      await act(async () => {
        await result.current.run(runOptions([repository(1)]));
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });

      expect(result.current.isRunning).toBe(false);
      expect(result.current.pendingResultSync).toBe(true);
      expect(mocks.toast).not.toHaveBeenCalledWith('后端 AI 分析完成！成功: 1, 失败: 0', 'success');
      expect(mocks.toast).toHaveBeenCalledWith(
        expect.stringMatching(/同步最新结果失败|backend-sync-results-failed/),
        'warning',
      );

      await act(async () => {
        expect(await result.current.retryResultSync()).toBe(true);
      });
      expect(result.current.pendingResultSync).toBe(false);
      expect(mocks.syncFromBackend).toHaveBeenCalledTimes(2);
      expect(mocks.syncFromBackend).toHaveBeenLastCalledWith({ waitForInFlight: true, flushPendingFirst: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('reattaches to replacement active job B and pulls saved results when tracked job disappears during polling', async () => {
    vi.useFakeTimers();
    try {
      mocks.backend.isAvailable = true;
      const jobA = {
        jobId: 'job-a',
        status: 'running' as const,
        scope: 'all' as const,
        configId: 'ai-config',
        language: 'zh',
        total: 2,
        completed: 0,
        succeeded: 0,
        failed: 0,
        concurrency: 1,
        currentRepoFullName: null,
        startedAt: '2026-12-03T00:00:00.000Z',
        updatedAt: '2026-12-03T00:00:00.000Z',
        finishedAt: null,
        lastError: null,
      };
      const jobB = { ...jobA, jobId: 'job-b', completed: 1, total: 3 };
      mocks.backend.startBatchAnalysis.mockResolvedValue({ supported: true, job: jobA });
      mocks.backend.getBatchAnalysisStatus
        .mockResolvedValueOnce({ supported: true, job: null })
        .mockResolvedValueOnce({ supported: true, job: null })
        .mockResolvedValueOnce({ supported: true, job: jobB })
        .mockResolvedValueOnce({ supported: true, job: null });

      const { result } = renderJob();
      await act(async () => {
        await result.current.run(runOptions([repository(1), repository(2)]));
      });

      // Poll 1: replacement job B returned -> attaches to B instead of clearing controls
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(result.current.isRunning).toBe(true);
      expect(result.current.progress).toEqual({ current: 1, total: 3 });

      // Poll 2: job disappeared (null) -> notifies user, pulls saved results, clears controls
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(result.current.isRunning).toBe(false);
      expect(mocks.syncFromBackend).toHaveBeenCalledWith({ waitForInFlight: true });
      expect(mocks.toast).toHaveBeenCalledWith(
        expect.stringMatching(/已不存在|backend-job-missing/),
        'warning',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not stop a different active job Y when stop was requested during uncertain recovery', async () => {
    vi.useFakeTimers();
    try {
      mocks.backend.isAvailable = true;
      let capturedClientRequestId: string | undefined;
      const otherJob = {
        jobId: 'other-client-job',
        clientRequestId: 'different-client-req',
        status: 'running' as const,
        completed: 1,
        total: 4,
      };
      mocks.backend.getBatchAnalysisStatus
        .mockResolvedValueOnce({ supported: true, job: null })
        .mockResolvedValueOnce({ supported: true, job: null })
        .mockRejectedValueOnce(new Error('submit lost'))
        .mockResolvedValueOnce({ supported: true, job: otherJob });
      mocks.backend.startBatchAnalysis.mockImplementationOnce((payload: { clientRequestId?: string }) => {
        capturedClientRequestId = payload.clientRequestId;
        return Promise.reject(new Error('Response lost'));
      });

      const { result } = renderJob();
      await act(async () => {
        expect(await result.current.run(runOptions([repository(1)]))).toBe('uncertain');
      });
      expect(capturedClientRequestId).toBeTruthy();

      await act(async () => {
        expect(await result.current.requestStop()).toBe(true);
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(result.current.isRunning).toBe(true);
      expect(result.current.executionMode).toBe('backend');
      expect(mocks.backend.stopBatchAnalysis).not.toHaveBeenCalled();
      expect(mocks.toast).toHaveBeenCalledWith(
        expect.stringMatching(/未对其执行停止操作|backend-other-job-active-not-stopped/),
        'warning',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('persists pendingSubmission across exhausted recovery and auto-stops matching job on manual reconnect', async () => {
    vi.useFakeTimers();
    try {
      mocks.backend.isAvailable = true;
      let capturedClientRequestId: string | undefined;
      mocks.backend.getBatchAnalysisStatus.mockRejectedValue(new Error('network down'));
      mocks.backend.getBatchAnalysisStatus
        .mockResolvedValueOnce({ supported: true, job: null })
        .mockResolvedValueOnce({ supported: true, job: null });
      mocks.backend.startBatchAnalysis.mockImplementationOnce((payload: { clientRequestId?: string }) => {
        capturedClientRequestId = payload.clientRequestId;
        return Promise.reject(new Error('Response lost'));
      });

      const { result } = renderJob();
      await act(async () => {
        expect(await result.current.run(runOptions([repository(1)]))).toBe('uncertain');
      });
      await act(async () => {
        expect(await result.current.requestStop()).toBe(true);
      });

      for (let i = 0; i < 15; i++) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(2000);
        });
      }
      expect(result.current.needsReconnect).toBe(true);
      expect(result.current.isRunning).toBe(false);

      // Manual reconnect fails first -> pendingSubmissionRef must remain intact
      mocks.backend.getBatchAnalysisStatus.mockRejectedValueOnce(new Error('still offline'));
      await act(async () => {
        expect(await result.current.reconnect()).toBe(false);
      });

      // Manual reconnect now finds the job matching clientRequestId -> automatically stops it
      const matchingJob = {
        jobId: 'own-recovered-job',
        clientRequestId: capturedClientRequestId,
        status: 'running' as const,
        completed: 0,
        total: 1,
        succeeded: 0,
        failed: 0,
      };
      mocks.backend.getBatchAnalysisStatus.mockResolvedValueOnce({ supported: true, job: matchingJob });
      mocks.backend.stopBatchAnalysis.mockResolvedValueOnce({ ...matchingJob, status: 'stopped' });

      await act(async () => {
        expect(await result.current.reconnect()).toBe(true);
      });
      expect(mocks.backend.stopBatchAnalysis).toHaveBeenCalledExactlyOnceWith('own-recovered-job');
      expect(result.current.needsReconnect).toBe(false);
      expect(result.current.isRunning).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('warns and attaches without stopping when manual reconnect after exhausted stop finds a different job', async () => {
    vi.useFakeTimers();
    try {
      mocks.backend.isAvailable = true;
      mocks.backend.getBatchAnalysisStatus.mockRejectedValue(new Error('network down'));
      mocks.backend.getBatchAnalysisStatus
        .mockResolvedValueOnce({ supported: true, job: null })
        .mockResolvedValueOnce({ supported: true, job: null });
      mocks.backend.startBatchAnalysis.mockRejectedValueOnce(new Error('Response lost'));

      const { result } = renderJob();
      await act(async () => {
        expect(await result.current.run(runOptions([repository(1)]))).toBe('uncertain');
      });
      await act(async () => {
        expect(await result.current.requestStop()).toBe(true);
      });

      for (let i = 0; i < 15; i++) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(2000);
        });
      }
      expect(result.current.needsReconnect).toBe(true);

      mocks.backend.getBatchAnalysisStatus.mockResolvedValueOnce({
        supported: true,
        job: { jobId: 'other-job', clientRequestId: 'other-client', status: 'running', completed: 2, total: 5 },
      });
      await act(async () => {
        expect(await result.current.reconnect()).toBe(true);
      });
      expect(mocks.backend.stopBatchAnalysis).not.toHaveBeenCalled();
      expect(result.current.isRunning).toBe(true);
      expect(result.current.executionMode).toBe('backend');
      expect(mocks.toast).toHaveBeenCalledWith(
        expect.stringMatching(/未对其执行停止操作|backend-other-job-active-not-stopped/),
        'warning',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('aborts stale reconnect state writes when operationVersion changes or another job attaches while awaiting status', async () => {
    mocks.backend.isAvailable = true;
    let resolveReconnectStatus!: (val: { supported: boolean; job: Record<string, unknown> }) => void;
    mocks.backend.getBatchAnalysisStatus
      .mockResolvedValueOnce({ supported: true, job: null }) // mount
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveReconnectStatus = resolve;
      })) // reconnect() awaiting
      .mockResolvedValueOnce({ supported: true, job: null }); // run() status check
    mocks.backend.startBatchAnalysis.mockResolvedValueOnce({
      supported: true,
      job: { jobId: 'newer-job', status: 'running', completed: 0, total: 1 },
    });

    const { result } = renderJob();
    let reconnectPromise!: Promise<boolean>;
    act(() => {
      reconnectPromise = result.current.reconnect();
    });

    // While reconnect() is awaiting, start a new run() (increments operationVersionRef and attaches newer-job)
    await act(async () => {
      expect(await result.current.run(runOptions([repository(1)]))).toBe('started');
    });
    expect(result.current.isRunning).toBe(true);

    // Stale reconnect resolves with a different job -> must abort without overwriting newer-job
    await act(async () => {
      resolveReconnectStatus({
        supported: true,
        job: { jobId: 'stale-reconnect-job', status: 'running', completed: 5, total: 9 },
      });
      expect(await reconnectPromise).toBe(false);
    });
    expect(result.current.progress).toEqual({ current: 0, total: 1 });
  });

  it('reports push_failed guidance when retryResultSync fails to flush pending local changes', async () => {
    mocks.backend.isAvailable = true;
    mocks.syncFromBackend.mockResolvedValueOnce({
      repositoriesSynced: false,
      applied: false,
      reason: 'push_failed',
    });

    const { result } = renderJob();
    await act(async () => {
      expect(await result.current.retryResultSync()).toBe(false);
    });
    expect(mocks.syncFromBackend).toHaveBeenCalledWith({ waitForInFlight: true, flushPendingFirst: true });
    expect(result.current.pendingResultSync).toBe(true);
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.stringMatching(/无法将本地待同步的修改推送到后端|backend-sync-results-push-failed/),
      'warning',
    );
  });

  it('aborts 409 fallback attach when unmounted while getBatchAnalysisStatus resolves', async () => {
    mocks.backend.isAvailable = true;
    let resolveFallback!: (val: { supported: boolean; job: Record<string, unknown> }) => void;
    mocks.backend.getBatchAnalysisStatus
      .mockResolvedValueOnce({ supported: true, job: null }) // mount
      .mockResolvedValueOnce({ supported: true, job: null }) // pre-start check
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveFallback = resolve;
      }));
    mocks.backend.startBatchAnalysis.mockResolvedValueOnce({
      supported: true,
      alreadyRunning: true,
      job: null,
    });

    const { result, unmount } = renderJob();
    let runPromise!: Promise<string>;
    act(() => {
      runPromise = result.current.run(runOptions([repository(1)]));
    });
    await waitFor(() => expect(resolveFallback).toBeDefined());
    unmount();

    await act(async () => {
      resolveFallback({
        supported: true,
        job: { jobId: 'late-409-job', status: 'running', completed: 1, total: 2 },
      });
      expect(await runPromise).toBe('cancelled');
    });
    expect(mocks.toast).not.toHaveBeenCalledWith(
      expect.stringContaining('已自动恢复进度显示'),
      'info',
    );
  });

  it('aborts legacy local fallback if a backend job attaches while the fallback confirm dialog is open', async () => {
    mocks.backend.isAvailable = true;
    mocks.backend.getBatchAnalysisStatus
      .mockResolvedValueOnce({ supported: true, job: null }) // mount
      .mockResolvedValueOnce({ supported: false, job: null }); // pre-start check -> unsupported

    let resolveFallbackConfirm!: (ok: boolean) => void;
    mocks.confirm
      .mockResolvedValueOnce(true) // initial start confirm
      .mockImplementationOnce(() => new Promise<boolean>((resolve) => {
        resolveFallbackConfirm = resolve;
      }));

    const { result } = renderJob();
    let runPromise!: Promise<string>;
    act(() => {
      runPromise = result.current.run(runOptions([repository(1)]));
    });
    await waitFor(() => expect(resolveFallbackConfirm).toBeDefined());

    // While fallback confirm is open, availability flips and attaches a running backend job
    mocks.backend.getBatchAnalysisStatus.mockResolvedValueOnce({
      supported: true,
      job: { jobId: 'concurrent-attached-job', status: 'running', completed: 1, total: 3 },
    });
    await act(async () => {
      mocks.availabilityListeners.forEach((listener) => listener());
      await Promise.resolve();
    });
    expect(result.current.isRunning).toBe(true);
    expect(result.current.executionMode).toBe('backend');

    await act(async () => {
      resolveFallbackConfirm(true);
      expect(await runPromise).toBe('cancelled');
    });
    expect(mocks.analyzeRepositoriesPipelined).not.toHaveBeenCalled();
  });
});
