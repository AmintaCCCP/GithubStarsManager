import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repository } from '../types';
import { BackgroundAIAnalysisIndicator } from './BackgroundAIAnalysisIndicator';
import { FloatingOverlayDock } from './FloatingOverlayDock';
import { aiAnalysisJobController } from '../hooks/aiAnalysisJobController';

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  confirm: vi.fn(),
  setCurrentView: vi.fn(),
  analyzeRepositoriesPipelined: vi.fn(),
  prefetchReadmes: vi.fn(),
  analyzeRepositories: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  abort: vi.fn(),
  getStats: vi.fn(() => ({ averageResponseTime: 10 })),
  forceSyncToBackend: vi.fn(),
  getGistForAnalysis: vi.fn(),
  analyzeGist: vi.fn(),
}));

let mockStoreState = {
  currentView: 'releases' as
    'repositories' | 'gists' | 'releases' | 'forks' | 'settings' | 'subscription',
  language: 'en' as const,
  customCategories: [] as unknown[],
  setCurrentView: mocks.setCurrentView,
  setLoading: vi.fn(),
  setAnalysisProgress: vi.fn(),
};

vi.mock('../store/useAppStore', () => ({
  useAppStore: Object.assign(
    vi.fn((selector?: (state: typeof mockStoreState) => unknown) =>
      selector ? selector(mockStoreState) : mockStoreState,
    ),
    {
      getState: () => mockStoreState,
    },
  ),
  getAllCategories: () => [],
  getOrderedCategories: () => [],
}));

vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({ toast: mocks.toast, confirm: mocks.confirm }),
}));

vi.mock('../services/aiAnalysisOptimizer', () => ({
  AIAnalysisOptimizer: vi.fn(function AIAnalysisOptimizer() {
    return {
      analyzeRepositoriesPipelined: mocks.analyzeRepositoriesPipelined,
      prefetchReadmes: mocks.prefetchReadmes,
      analyzeRepositories: mocks.analyzeRepositories,
      pause: mocks.pause,
      resume: mocks.resume,
      abort: mocks.abort,
      isAborted: vi.fn(() => false),
      getStats: mocks.getStats,
    };
  }),
  AIRateLimiter: vi.fn(function AIRateLimiter() {
    return {
      waitIfNeeded: vi.fn().mockResolvedValue(undefined),
    };
  }),
}));

vi.mock('../services/aiService', () => ({
  AIService: vi.fn(function AIService() {
    return {
      analyzeGist: mocks.analyzeGist,
    };
  }),
}));

vi.mock('../services/githubApiFactory', () => ({
  createGitHubApiService: vi.fn(() => ({
    getGistForAnalysis: mocks.getGistForAnalysis,
    getGistContentPreview: () => 'preview',
  })),
}));

vi.mock('../services/autoSync', () => ({
  forceSyncToBackend: mocks.forceSyncToBackend,
}));

const sampleRepo = (id: number, fullName: string): Repository => ({
  id,
  name: fullName.split('/')[1] || `repo-${id}`,
  full_name: fullName,
  description: 'Sample repo',
  html_url: `https://github.com/${fullName}`,
  stargazers_count: 100,
  forks_count: 10,
  forks: 10,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  pushed_at: '2026-01-03T00:00:00.000Z',
  owner: { login: 'facebook', avatar_url: 'https://example.com/a.png' },
  topics: [],
});

describe('BackgroundAIAnalysisIndicator', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    aiAnalysisJobController.abortAllJobs();
    mockStoreState = {
      currentView: 'releases',
      language: 'en',
      customCategories: [],
      setCurrentView: mocks.setCurrentView,
      setLoading: vi.fn(),
      setAnalysisProgress: vi.fn(),
    };
    mocks.confirm.mockResolvedValue(true);
    mocks.forceSyncToBackend.mockResolvedValue(undefined);
  });

  afterEach(() => {
    aiAnalysisJobController.abortAllJobs();
  });

  it('renders live progress, pause/resume toggle, confirmed stop, and return-to-origin controls on non-origin views', async () => {
    let finishPipeline: (() => void) | undefined;
    let onProgress: ((current: number, total: number, concurrency: number) => void) | undefined;
    let onItemStart: ((repo: Repository) => void) | undefined;

    mocks.analyzeRepositoriesPipelined.mockImplementation((...args: unknown[]) => {
      onProgress = args[5] as (current: number, total: number, concurrency: number) => void;
      onItemStart = args[7] as (repo: Repository) => void;
      return new Promise<void>((resolve) => {
        finishPipeline = resolve;
      });
    });
    mocks.abort.mockImplementation(() => finishPipeline?.());

    const repos = [sampleRepo(1, 'facebook/react'), sampleRepo(2, 'vitejs/vite')];

    const { rerender } = render(
      <FloatingOverlayDock>
        <BackgroundAIAnalysisIndicator />
      </FloatingOverlayDock>,
    );

    // Idle: nothing rendered
    expect(document.querySelector('[data-overlay-item="ai-analysis-repositories"]')).toBeNull();

    // Start job
    let jobPromise!: Promise<boolean>;
    act(() => {
      jobPromise = aiAnalysisJobController.runRepositoryJob({
        repositories: repos,
        scope: 'all',
        syncOnComplete: false,
        allCategories: [],
        githubToken: 'token-1',
        aiConfigs: [
          {
            id: 'cfg-1',
            name: 'OpenAI',
            baseUrl: 'https://api.example.com/v1',
            apiKey: 'secret',
            model: 'gpt-4o-mini',
            isActive: true,
          },
        ],
        activeAIConfig: 'cfg-1',
        language: 'en',
        updateRepository: vi.fn(),
        setLoading: mockStoreState.setLoading,
        setAnalysisProgress: mockStoreState.setAnalysisProgress,
        toast: mocks.toast,
        confirm: mocks.confirm,
        tRepo: (key: string) => key,
      });
    });

    await waitFor(() => {
      expect(
        document.querySelector('[data-overlay-item="ai-analysis-repositories"]'),
      ).not.toBeNull();
    });

    act(() => {
      onItemStart?.(repos[0]);
      onProgress?.(1, 2, 1);
    });

    expect(screen.getByText('1 / 2')).toBeInTheDocument();
    expect(screen.getByText(/facebook\/react/)).toBeInTheDocument();

    // Foreground guard stays active on Releases while job runs
    const unloadRunning = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unloadRunning);
    expect(unloadRunning.defaultPrevented).toBe(true);

    // Pause toggles to Resume and releases beforeunload guard
    fireEvent.click(screen.getByRole('button', { name: /Pause|暂停/ }));
    expect(mocks.pause).toHaveBeenCalledTimes(1);
    const resumeButton = screen.getByRole('button', { name: /Resume|继续/ });
    expect(resumeButton).toBeInTheDocument();

    const card = document.querySelector(
      '[data-overlay-item="ai-analysis-repositories"]',
    ) as HTMLElement;
    expect(card.className).toContain('w-96');
    expect(card.className).toContain('max-w-full');
    expect(card.className).not.toContain('w-80');

    const controlGroup = resumeButton.parentElement as HTMLElement;
    const actionRow = controlGroup.parentElement as HTMLElement;
    expect(controlGroup.className).toContain('shrink-0');
    expect(actionRow.className).toContain('flex-wrap');

    const returnButton = screen.getByRole('button', { name: /Return to|返回/ });
    expect(returnButton.className).toContain('min-w-0');
    expect(returnButton.className).toContain('max-w-full');
    expect(returnButton.className).toContain('truncate');
    expect(returnButton.className).not.toContain('whitespace-nowrap');
    expect(returnButton).toHaveAttribute('title', returnButton.textContent);

    const unloadPaused = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unloadPaused);
    expect(unloadPaused.defaultPrevented).toBe(false);

    // Resume toggles back to Pause
    fireEvent.click(screen.getByRole('button', { name: /Resume|继续/ }));
    expect(mocks.resume).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /Pause|暂停/ })).toBeInTheDocument();

    // Return button jumps back to origin view
    fireEvent.click(screen.getByRole('button', { name: /Return to|返回/ }));
    expect(mocks.setCurrentView).toHaveBeenCalledWith('repositories');

    // Hidden when on the origin view
    mockStoreState.currentView = 'repositories';
    rerender(
      <FloatingOverlayDock>
        <BackgroundAIAnalysisIndicator />
      </FloatingOverlayDock>,
    );
    expect(document.querySelector('[data-overlay-item="ai-analysis-repositories"]')).toBeNull();

    // Visible again on Settings, then Stop with confirmation aborts the job
    mockStoreState.currentView = 'settings';
    rerender(
      <FloatingOverlayDock>
        <BackgroundAIAnalysisIndicator />
      </FloatingOverlayDock>,
    );
    expect(document.querySelector('[data-overlay-item="ai-analysis-repositories"]')).not.toBeNull();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Stop|停止/ }));
      await jobPromise;
    });

    expect(mocks.abort).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-overlay-item="ai-analysis-repositories"]')).toBeNull();
  });

  it('hides a paused discovery job on its origin view', async () => {
    let finishAnalysis: (() => void) | undefined;
    mocks.prefetchReadmes.mockResolvedValue(new Map());
    mocks.analyzeRepositories.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishAnalysis = resolve;
        }),
    );

    mockStoreState.currentView = 'releases';
    const { rerender } = render(
      <FloatingOverlayDock>
        <BackgroundAIAnalysisIndicator />
      </FloatingOverlayDock>,
    );

    let jobPromise!: Promise<void>;
    act(() => {
      jobPromise = aiAnalysisJobController.runDiscoveryJob({
        githubToken: 'token-1',
        aiConfigs: [
          {
            id: 'cfg-1',
            name: 'OpenAI',
            baseUrl: 'https://api.example.com/v1',
            apiKey: 'secret',
            model: 'gpt-4o-mini',
            isActive: true,
          },
        ],
        activeAIConfig: 'cfg-1',
        language: 'en',
        selectedDiscoveryChannel: 'trending',
        discoveryPlatform: 'All',
        discoveryRepos: {
          trending: [
            {
              ...sampleRepo(1, 'facebook/react'),
              rank: 1,
              channel: 'trending',
              platform: 'All',
            },
          ],
        },
        updateDiscoveryRepo: vi.fn(),
        setAnalysisProgress: vi.fn(),
        toast: mocks.toast,
        tDiscovery: (key: string) => key,
      });
    });

    await waitFor(() =>
      expect(document.querySelector('[data-overlay-item="ai-analysis-discovery"]')).not.toBeNull(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(mocks.pause).toHaveBeenCalledTimes(1);

    mockStoreState.currentView = 'subscription';
    rerender(
      <FloatingOverlayDock>
        <BackgroundAIAnalysisIndicator />
      </FloatingOverlayDock>,
    );
    expect(document.querySelector('[data-overlay-item="ai-analysis-discovery"]')).toBeNull();

    finishAnalysis?.();
    await act(async () => {
      await jobPromise;
    });
  });

  it('shows a running gists job on other views and hides it on the gists view', async () => {
    let releaseGist!: () => void;
    mocks.confirm.mockResolvedValue(true);
    mocks.analyzeGist.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          releaseGist = () => resolve('Summary');
        }),
    );
    mocks.getGistForAnalysis.mockResolvedValue({
      id: 'gist-1',
      description: 'My Gist',
      public: true,
      html_url: 'https://gist.github.com/u/gist-1',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
      comments: 0,
      owner: { login: 'u', avatar_url: '' },
      files: {
        'a.ts': { filename: 'a.ts', type: 'text/plain', language: 'TS', size: 10, content: 'x' },
      },
    });

    mockStoreState.currentView = 'repositories';
    const { rerender } = render(
      <FloatingOverlayDock>
        <BackgroundAIAnalysisIndicator />
      </FloatingOverlayDock>,
    );

    let gistsJobPromise!: Promise<boolean>;
    act(() => {
      gistsJobPromise = aiAnalysisJobController.runGistsJob({
        githubToken: 'token-1',
        aiConfigs: [
          {
            id: 'cfg-1',
            name: 'OpenAI',
            baseUrl: 'https://api.example.com/v1',
            apiKey: 'secret',
            model: 'gpt-4o-mini',
            isActive: true,
          },
        ],
        activeAIConfig: 'cfg-1',
        language: 'en',
        gists: [
          {
            id: 'gist-1',
            description: 'My Gist',
            public: true,
            html_url: 'https://gist.github.com/u/gist-1',
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-01T00:00:00Z',
            comments: 0,
            owner: { login: 'u', avatar_url: '' },
            files: {
              'a.ts': {
                filename: 'a.ts',
                type: 'text/plain',
                language: 'TS',
                size: 10,
                content: 'x',
              },
            },
          },
        ],
        updateGist: vi.fn(),
        setAnalyzingGist: vi.fn(),
        toast: mocks.toast,
        confirm: mocks.confirm,
        tGists: (key: string) => key,
      });
    });

    await waitFor(() =>
      expect(document.querySelector('[data-overlay-item="ai-analysis-gists"]')).not.toBeNull(),
    );
    expect(screen.getByRole('button', { name: /Return to/ })).toBeTruthy();

    mockStoreState.currentView = 'gists';
    rerender(
      <FloatingOverlayDock>
        <BackgroundAIAnalysisIndicator />
      </FloatingOverlayDock>,
    );
    expect(document.querySelector('[data-overlay-item="ai-analysis-gists"]')).toBeNull();

    releaseGist?.();
    await act(async () => {
      await gistsJobPromise;
    });
  });
});
