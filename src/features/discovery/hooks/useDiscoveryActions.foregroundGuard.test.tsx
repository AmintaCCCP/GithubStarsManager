import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RefObject } from 'react';
import type { DiscoveryRepo } from '../../../types';
import { useAppStore } from '../../../store/useAppStore';
import { useDiscoveryActions } from './useDiscoveryActions';

vi.mock(
  '../../../store/useAppStore',
  async () => await vi.importActual('../../../store/useAppStore'),
);

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  confirm: vi.fn(),
  prefetchReadmes: vi.fn(),
  analyzeRepositories: vi.fn(),
  abort: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  loadAllAnalyses: vi.fn(),
  purgeExpired: vi.fn(),
  saveAnalysis: vi.fn(),
}));

vi.mock('../../../hooks/useDialog', () => ({
  useDialog: () => ({ toast: mocks.toast, confirm: mocks.confirm }),
}));

vi.mock('../../../services/githubApiFactory', () => ({
  createGitHubApiService: () => ({}),
}));

vi.mock('../../../services/aiService', () => ({
  AIService: class {},
  isAbortError: (error: unknown) => error instanceof Error && error.name === 'AbortError',
}));

vi.mock('../../../services/discoveryAnalysisStorage', () => ({
  discoveryAnalysisStorage: {
    loadAllAnalyses: mocks.loadAllAnalyses,
    purgeExpired: mocks.purgeExpired,
    saveAnalysis: mocks.saveAnalysis,
  },
}));

vi.mock('../../../services/aiAnalysisOptimizer', () => ({
  AIAnalysisOptimizer: class {
    abort = mocks.abort;
    pause = mocks.pause;
    resume = mocks.resume;
    isAborted = () => false;
    prefetchReadmes = mocks.prefetchReadmes;
    analyzeRepositories = mocks.analyzeRepositories;
  },
}));

const sampleDiscoveryRepo: DiscoveryRepo = {
  id: 101,
  name: 'sample-discovery',
  full_name: 'owner/sample-discovery',
  description: 'A discovery project',
  html_url: 'https://github.com/owner/sample-discovery',
  stargazers_count: 50,
  forks_count: 5,
  forks: 5,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  pushed_at: '2026-01-03T00:00:00.000Z',
  owner: { login: 'owner', avatar_url: 'https://example.com/avatar.png' },
  topics: [],
  rank: 1,
  channel: 'trending',
  platform: 'All',
};

describe('useDiscoveryActions — foreground task guard', () => {
  let originalWakeLockDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    originalWakeLockDescriptor = Object.getOwnPropertyDescriptor(navigator, 'wakeLock');
    mocks.loadAllAnalyses.mockResolvedValue(new Map());
    mocks.purgeExpired.mockResolvedValue(0);
    mocks.saveAnalysis.mockResolvedValue(undefined);
    mocks.prefetchReadmes.mockResolvedValue(new Map());
    useAppStore.setState({
      githubToken: 'token-test',
      selectedDiscoveryChannel: 'trending',
      discoveryPlatform: 'All',
      discoveryRepos: {
        ...useAppStore.getState().discoveryRepos,
        trending: [sampleDiscoveryRepo],
      },
      activeAIConfig: 'cfg-1',
      aiConfigs: [
        {
          id: 'cfg-1',
          name: 'cfg',
          baseUrl: 'https://api.example.test',
          apiKey: 'key',
          model: 'model-x',
          isActive: true,
        },
      ],
    });
  });

  afterEach(() => {
    if (originalWakeLockDescriptor) {
      Object.defineProperty(navigator, 'wakeLock', originalWakeLockDescriptor);
    } else {
      delete (navigator as unknown as { wakeLock?: unknown }).wakeLock;
    }
  });

  it('activates beforeunload and Wake Lock while handleAnalyzePage is running and releases them on completion', async () => {
    const sentinel = {
      released: false,
      release: vi.fn(async () => {
        sentinel.released = true;
      }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    const requestWakeLock = vi.fn().mockResolvedValue(sentinel);
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: { request: requestWakeLock },
    });

    let finishAnalysis!: () => void;
    mocks.analyzeRepositories.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishAnalysis = () => resolve([]);
        }),
    );

    const { result } = renderHook(() =>
      useDiscoveryActions({ current: null } as RefObject<HTMLDivElement | null>),
    );

    let runPromise!: Promise<void>;
    act(() => {
      runPromise = result.current.handleAnalyzePage();
    });

    await waitFor(() => expect(result.current.isAnalyzing).toBe(true));
    await waitFor(() => expect(requestWakeLock).toHaveBeenCalledWith('screen'));

    const activeEvent = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(activeEvent);
    expect(activeEvent.defaultPrevented).toBe(true);

    await act(async () => {
      finishAnalysis();
      await runPromise;
    });

    expect(result.current.isAnalyzing).toBe(false);
    expect(sentinel.release).toHaveBeenCalledTimes(1);

    const idleEvent = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(idleEvent);
    expect(idleEvent.defaultPrevented).toBe(false);
  });

  it('pauses, resumes, and requires confirmation before stopping a running Discovery AI job', async () => {
    let finishAnalysis!: () => void;
    mocks.analyzeRepositories.mockImplementation(
      () =>
        new Promise((resolve) => {
          finishAnalysis = () => resolve([]);
        }),
    );
    mocks.confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    const { result } = renderHook(() =>
      useDiscoveryActions({ current: null } as RefObject<HTMLDivElement | null>),
    );

    let runPromise!: Promise<void>;
    act(() => {
      runPromise = result.current.handleAnalyzePage();
    });

    await waitFor(() => expect(result.current.isAnalyzing).toBe(true));

    // Pause
    act(() => {
      result.current.handleTogglePauseAnalysis();
    });
    expect(mocks.pause).toHaveBeenCalledTimes(1);
    expect(result.current.isAnalysisPaused).toBe(true);

    // Resume
    act(() => {
      result.current.handleTogglePauseAnalysis();
    });
    expect(mocks.resume).toHaveBeenCalledTimes(1);
    expect(result.current.isAnalysisPaused).toBe(false);

    // Stop rejected by user confirmation -> does NOT abort
    await act(async () => {
      result.current.handleAbortAnalysis();
      await Promise.resolve();
    });
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(mocks.abort).not.toHaveBeenCalled();

    // Stop confirmed by user -> aborts optimizer
    await act(async () => {
      result.current.handleAbortAnalysis();
      await Promise.resolve();
    });
    expect(mocks.confirm).toHaveBeenCalledTimes(2);
    expect(mocks.abort).toHaveBeenCalledTimes(1);

    await act(async () => {
      finishAnalysis();
      await runPromise;
    });
  });
});
