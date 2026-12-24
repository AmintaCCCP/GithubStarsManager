import { StrictMode, type ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repository } from '../../../types';
import { useRepositoryAnalysisJob } from './useRepositoryAnalysisJob';
import { aiAnalysisJobController } from '../../../hooks/aiAnalysisJobController';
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
  aiConfigs: [
    {
      id: 'ai-config',
      baseUrl: 'https://ai.example.com/v1',
      apiKey: 'ai-key',
      model: 'test-model',
      concurrency: 1,
    },
  ],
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
    storeState = createStoreState();
    mockUseAppStore.mockImplementation(((selector?: (state: typeof storeState) => unknown) =>
      selector ? selector(storeState) : storeState) as typeof useAppStore);
    mocks.confirm.mockResolvedValue(true);
    mocks.forceSyncToBackend.mockResolvedValue(undefined);
  });

  afterEach(() => {
    aiAnalysisJobController.abortAllJobs();
    vi.restoreAllMocks();
  });

  it('blocks selected-repository bulk AI analysis before confirmation when AI key is empty, undecryptable, or config is incomplete', async () => {
    const target = repository(1);
    const aiSettingsAction = expect.objectContaining({
      action: expect.objectContaining({
        label: '打开 AI 设置',
        onClick: expect.any(Function),
      }),
    });

    const invalidConfigs = [
      {
        config: {
          id: 'ai-config',
          baseUrl: 'https://ai.example.com/v1',
          apiKey: '',
          model: 'test-model',
          concurrency: 1,
          apiKeyStatus: 'empty' as const,
        },
        expectedMessage: 'AI服务的API密钥无法解密或为空，请在设置中重新输入并保存该配置。',
      },
      {
        config: {
          id: 'ai-config',
          baseUrl: 'https://ai.example.com/v1',
          apiKey: '',
          model: 'test-model',
          concurrency: 1,
          apiKeyStatus: 'decrypt_failed' as const,
        },
        expectedMessage: 'AI服务的API密钥无法解密或为空，请在设置中重新输入并保存该配置。',
      },
      {
        config: {
          id: 'ai-config',
          baseUrl: '',
          apiKey: 'ai-key',
          model: 'test-model',
          concurrency: 1,
        },
        expectedMessage: 'AI服务配置不完整，请检查API端点、密钥和模型名称。',
      },
    ];

    for (const { config, expectedMessage } of invalidConfigs) {
      vi.clearAllMocks();
      storeState = {
        ...createStoreState(),
        aiConfigs: [config],
      };
      const { result } = renderJob();
      let started = true;
      await act(async () => {
        started = await result.current.run({
          repositories: [target],
          scope: 'selected',
          syncOnComplete: false,
        });
      });

      expect(started).toBe(false);
      expect(mocks.toast).toHaveBeenCalledWith(expectedMessage, 'error', aiSettingsAction);
      expect(mocks.confirm).not.toHaveBeenCalled();
      expect(mocks.analyzeRepositoriesPipelined).not.toHaveBeenCalled();
    }
  });

  it('stores successful analysis results and flushes backend sync when at least one repository completes', async () => {
    const target = repository(1, { custom_description: 'Keep me' });
    mocks.analyzeRepositoriesPipelined.mockImplementation(async (...args: unknown[]) => {
      const onProgress = args[5] as (current: number, total: number, concurrency: number) => void;
      const onResult = args[6] as (result: Record<string, unknown>) => void;
      onProgress(1, 1, 1);
      onResult({
        success: true,
        repo: target,
        summary: 'AI summary',
        tags: ['ai'],
        platforms: ['web'],
      });
    });
    const { result } = renderJob();

    await act(async () => {
      await result.current.run(runOptions([target]));
    });

    expect(storeState.updateRepository).toHaveBeenCalledWith(
      expect.objectContaining({
        id: target.id,
        ai_summary: 'AI summary',
        ai_tags: ['ai'],
        custom_description: 'Keep me',
        analysis_failed: false,
      }),
    );
    expect(mocks.forceSyncToBackend).toHaveBeenCalledTimes(1);
    expect(mocks.confirm).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining('前台运行'),
      { type: 'warning' },
    );
    expect(result.current).toMatchObject({
      isRunning: false,
      isPaused: false,
      progress: { current: 0, total: 0 },
    });
  });

  it('skips forceSyncToBackend when syncOnComplete is false and no repositories completed', async () => {
    const target = repository(1);
    mocks.analyzeRepositoriesPipelined.mockResolvedValue(undefined);
    const { result } = renderJob();

    await act(async () => {
      await result.current.run(runOptions([target], false));
    });

    expect(mocks.forceSyncToBackend).not.toHaveBeenCalled();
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
    expect(storeState.updateRepository).toHaveBeenCalledWith(
      expect.objectContaining({
        id: failed.id,
        analysis_failed: true,
        analysis_error: 'model unavailable',
        custom_tags: ['user-tag'],
      }),
    );
    expect(mocks.forceSyncToBackend).toHaveBeenCalledTimes(1);
  });

  it('pauses and resumes the active optimizer without starting a second job', async () => {
    const target = repository(1);
    let finishPipeline: (() => void) | undefined;
    mocks.analyzeRepositoriesPipelined.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishPipeline = resolve;
        }),
    );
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
      onResult({
        success: true,
        repo: target,
        summary: 'Completed before stop',
        tags: [],
        platforms: [],
      });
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
    expect(mocks.forceSyncToBackend).toHaveBeenCalledTimes(1);
    expect(storeState.updateRepository).toHaveBeenCalledWith(
      expect.objectContaining({
        id: target.id,
        ai_summary: 'Completed before stop',
        custom_description: 'User value',
      }),
    );
    expect(result.current).toMatchObject({ isRunning: false, isPaused: false });
  });

  it('flushes completed repositories on pause and toggles foreground guard on pause and resume', async () => {
    const sentinel = {
      released: false,
      release: vi.fn(async () => {
        sentinel.released = true;
      }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    const requestWakeLock = vi.fn().mockResolvedValue(sentinel);
    const originalWakeLockDescriptor = Object.getOwnPropertyDescriptor(navigator, 'wakeLock');
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request: requestWakeLock },
    });

    try {
      const target = repository(1);
      let finishPipeline: (() => void) | undefined;
      mocks.analyzeRepositoriesPipelined.mockImplementation((...args: unknown[]) => {
        const onResult = args[6] as (result: Record<string, unknown>) => void;
        onResult({
          success: true,
          repo: target,
          summary: 'Done before pause',
          tags: [],
          platforms: [],
        });
        return new Promise<void>((resolve) => {
          finishPipeline = resolve;
        });
      });
      const { result } = renderJob();
      let runningJob!: Promise<boolean>;

      act(() => {
        runningJob = result.current.run(runOptions([target]));
      });
      await waitFor(() => expect(result.current.isRunning).toBe(true));
      await waitFor(() => expect(requestWakeLock).toHaveBeenCalledTimes(1));

      const runningEvent = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(runningEvent);
      expect(runningEvent.defaultPrevented).toBe(true);

      act(() => result.current.pause());
      expect(mocks.forceSyncToBackend).toHaveBeenCalledTimes(1);
      expect(sentinel.release).toHaveBeenCalledTimes(1);

      const pausedEvent = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(pausedEvent);
      expect(pausedEvent.defaultPrevented).toBe(false);

      act(() => result.current.resume());
      await waitFor(() => expect(requestWakeLock).toHaveBeenCalledTimes(2));

      await act(async () => {
        finishPipeline?.();
        await runningJob;
      });
      expect(mocks.forceSyncToBackend).toHaveBeenCalledTimes(1);
    } finally {
      if (originalWakeLockDescriptor) {
        Object.defineProperty(navigator, 'wakeLock', originalWakeLockDescriptor);
      } else {
        delete (navigator as unknown as { wakeLock?: unknown }).wakeLock;
      }
    }
  });

  it('does not abort or change task state when stop confirmation is cancelled', async () => {
    const target = repository(1);
    let finishPipeline: (() => void) | undefined;
    mocks.analyzeRepositoriesPipelined.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishPipeline = resolve;
        }),
    );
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
    expect(result.current).toMatchObject({
      isRunning: false,
      isPaused: false,
      progress: { current: 0, total: 0 },
    });
  });

  it('re-enables result writes after StrictMode rehearses the lifecycle cleanup', async () => {
    const target = repository(1);
    mocks.analyzeRepositoriesPipelined.mockImplementation(async (...args: unknown[]) => {
      const onResult = args[6] as (result: Record<string, unknown>) => void;
      onResult({
        success: true,
        repo: target,
        summary: 'StrictMode result',
        tags: [],
        platforms: [],
      });
    });

    const { result } = renderHook(() => useRepositoryAnalysisJob({ allCategories: [] }), {
      wrapper: ({ children }: { children: ReactNode }) => <StrictMode>{children}</StrictMode>,
    });

    await act(async () => {
      await result.current.run(runOptions([target]));
    });

    expect(storeState.updateRepository).toHaveBeenCalledWith(
      expect.objectContaining({
        id: target.id,
        ai_summary: 'StrictMode result',
      }),
    );
  });

  it('keeps an active job running across hook unmount and aborts cleanly on account-switch/logout reset', async () => {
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

    // Switching away / unmounting the view hook must NOT abort the app-scoped job
    expect(mocks.abort).not.toHaveBeenCalled();
    onResult?.({
      success: true,
      repo: target,
      summary: 'background result',
      tags: [],
      platforms: [],
    });
    expect(storeState.updateRepository).toHaveBeenCalledWith(
      expect.objectContaining({
        id: target.id,
        ai_summary: 'background result',
      }),
    );

    // Logout or account switch aborts the active app-scoped job and blocks further writes
    storeState.updateRepository.mockClear();
    aiAnalysisJobController.abortAllJobs();
    expect(mocks.abort).toHaveBeenCalledTimes(1);
    onResult?.({
      success: true,
      repo: target,
      summary: 'post-abort result',
      tags: [],
      platforms: [],
    });
    expect(storeState.updateRepository).not.toHaveBeenCalled();
  });
});
