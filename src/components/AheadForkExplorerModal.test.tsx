import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.unmock('../store/useAppStore');

import { AheadForkExplorerModal } from './AheadForkExplorerModal';
import { TooltipProvider } from './ui/tooltip';
import { DialogProvider } from '../hooks/useDialog';
import { useAppStore } from '../store/useAppStore';
import type { Repository } from '../types';

const githubApiMocks = vi.hoisted(() => ({
  getRepositoryWithUpstream: vi.fn(),
  getRepositoryForksPage: vi.fn(),
  compareRepositoryRefs: vi.fn(),
  getRepositoryTags: vi.fn(),
  starRepository: vi.fn(),
  getRateLimitSnapshot: vi.fn(),
}));

const aiMocks = vi.hoisted(() => ({
  generateChatTextDetailed: vi.fn(),
}));

vi.mock('../services/githubApiFactory', () => ({
  createGitHubApiService: () => githubApiMocks,
}));

vi.mock('../services/aiService', () => ({
  AIService: class {
    generateChatTextDetailed = aiMocks.generateChatTextDetailed;
  },
  isAbortError: (err: unknown) => err instanceof Error && err.name === 'AbortError',
}));

function makeRepo(overrides: Partial<Repository> = {}): Repository {
  return {
    id: 100,
    name: 'legacy-tool',
    full_name: 'acme/legacy-tool',
    description: 'An archived base repo',
    html_url: 'https://github.com/acme/legacy-tool',
    stargazers_count: 1200,
    forks_count: 45,
    forks: 45,
    language: 'TypeScript',
    created_at: '2020-01-01T00:00:00Z',
    updated_at: '2023-01-01T00:00:00Z',
    pushed_at: '2023-01-01T00:00:00Z',
    default_branch: 'main',
    archived: true,
    fork: false,
    owner: { login: 'acme', avatar_url: '' },
    topics: [],
    ...overrides,
  };
}

describe('AheadForkExplorerModal', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.clearAllMocks();
    useAppStore.setState({
      githubToken: 'test-token',
      language: 'zh',
      repositories: [makeRepo()],
      aiConfigs: [],
      activeAIConfig: null,
    });
    githubApiMocks.getRepositoryTags.mockResolvedValue(new Map<string, string>());
    githubApiMocks.starRepository.mockResolvedValue(undefined);
    githubApiMocks.getRateLimitSnapshot.mockReturnValue({
      remaining: 4900,
      limit: null,
      resetAt: null,
    });
  });

  it('scans active forks, filters empty shells, displays baseline & community relay, and syncs star to local store', async () => {
    const baseRepo = makeRepo();
    githubApiMocks.getRepositoryWithUpstream.mockResolvedValue({
      context: {
        currentRepo: {
          ...baseRepo,
          default_branch: 'main',
          archived: true,
          fork: false,
        },
        parent: null,
        source: null,
      },
      rateLimit: { remaining: 4950, limit: 5000, resetAt: null },
    });

    githubApiMocks.getRepositoryForksPage.mockResolvedValue({
      forks: [
        {
          id: 201,
          name: 'legacy-tool',
          full_name: 'empty-user/legacy-tool',
          description: null,
          html_url: 'https://github.com/empty-user/legacy-tool',
          stargazers_count: 0,
          forks_count: 0,
          forks: 0,
          language: 'TypeScript',
          created_at: '2025-01-01T00:00:00Z',
          updated_at: '2025-01-01T00:00:00Z',
          pushed_at: '2025-01-01T00:00:00Z',
          default_branch: 'main',
          archived: false,
          fork: true,
          owner: { login: 'empty-user', avatar_url: '' },
          topics: [],
        },
        {
          id: 202,
          name: 'legacy-tool',
          full_name: 'community-maintainer/legacy-tool',
          description: 'Actively maintained continuation fork',
          html_url: 'https://github.com/community-maintainer/legacy-tool',
          stargazers_count: 85,
          forks_count: 12,
          forks: 12,
          language: 'TypeScript',
          created_at: '2024-01-01T00:00:00Z',
          updated_at: '2026-12-01T00:00:00Z',
          pushed_at: '2026-12-01T00:00:00Z',
          default_branch: 'main',
          archived: false,
          fork: true,
          owner: { login: 'community-maintainer', avatar_url: '' },
          topics: [],
        },
      ],
      rateLimit: { remaining: 4949, limit: 5000, resetAt: null },
    });

    githubApiMocks.compareRepositoryRefs.mockResolvedValue({
      status: 'ahead',
      aheadBy: 16,
      behindBy: 3,
      totalCommits: 16,
      htmlUrl: 'https://github.com/acme/legacy-tool/compare/main...community-maintainer:main',
      headSha: 'abcdef1234567890',
      baseSha: '1234567890abcdef',
      mergeBaseCommit: { sha: 'a1b2c3d4e5f60000', date: '2024-08-15T00:00:00Z' },
      commits: [
        {
          sha: 'abcdef1234567890',
          shortSha: 'abcdef1',
          message: 'feat: add Wayland support',
          firstLine: 'feat: add Wayland support',
          authorName: 'Maintainer',
          date: '2026-12-01T00:00:00Z',
          htmlUrl: 'https://github.com/community-maintainer/legacy-tool/commit/abcdef1234567890',
        },
      ],
      rateLimit: { remaining: 4948, limit: 5000, resetAt: null },
    });

    render(
      <DialogProvider>
        <TooltipProvider>
          <AheadForkExplorerModal isOpen repository={baseRepo} onClose={vi.fn()} />
        </TooltipProvider>
      </DialogProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('ahead-fork-item-202')).toBeInTheDocument();
    });

    // Empty shell fork was filtered out locally
    expect(screen.queryByTestId('ahead-fork-item-201')).not.toBeInTheDocument();
    expect(screen.getByTestId('ahead-fork-base-warning-banner')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId('ahead-fork-baseline-card')).toHaveTextContent('a1b2c3d');
    });
    expect(screen.getByTestId('ahead-fork-ai-unconfigured-guide')).toBeInTheDocument();

    // Star the fork and verify immediate local store sync
    fireEvent.click(screen.getByTestId('ahead-fork-star-btn'));
    await waitFor(() => {
      expect(githubApiMocks.starRepository).toHaveBeenCalledWith(
        'community-maintainer',
        'legacy-tool',
      );
    });
    expect(useAppStore.getState().repositories.some((r) => r.id === 202)).toBe(true);
    // Opening a non-fork repository must only call getRepositoryWithUpstream once
    expect(githubApiMocks.getRepositoryWithUpstream).toHaveBeenCalledTimes(1);
  });

  it('supports perspective switching when current repository itself is a fork', async () => {
    const forkRepo = makeRepo({
      id: 300,
      name: 'my-fork',
      full_name: 'dev/my-fork',
      fork: true,
      archived: false,
      pushed_at: '2026-12-10T00:00:00Z',
    });

    githubApiMocks.getRepositoryWithUpstream.mockResolvedValue({
      context: {
        currentRepo: { ...forkRepo, default_branch: 'main', archived: false, fork: true },
        parent: {
          ...makeRepo({ id: 10, full_name: 'upstream/orig', name: 'orig' }),
          default_branch: 'main',
          archived: false,
          fork: false,
        },
        source: {
          ...makeRepo({ id: 10, full_name: 'upstream/orig', name: 'orig' }),
          default_branch: 'main',
          archived: false,
          fork: false,
        },
      },
      rateLimit: { remaining: 4990, limit: 5000, resetAt: null },
    });

    githubApiMocks.compareRepositoryRefs.mockResolvedValue({
      status: 'diverged',
      aheadBy: 4,
      behindBy: 1,
      totalCommits: 4,
      htmlUrl: 'https://github.com/upstream/orig/compare/main...dev:main',
      headSha: 'ffff1111',
      baseSha: '0000aaaa',
      mergeBaseCommit: { sha: '0000aaaa1111', date: '2026-01-10T00:00:00Z' },
      commits: [],
      rateLimit: { remaining: 4989, limit: 5000, resetAt: null },
    });

    githubApiMocks.getRepositoryForksPage.mockResolvedValue({
      forks: [],
      rateLimit: { remaining: 4988, limit: 5000, resetAt: null },
    });

    render(
      <DialogProvider>
        <TooltipProvider>
          <AheadForkExplorerModal isOpen repository={forkRepo} onClose={vi.fn()} />
        </TooltipProvider>
      </DialogProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('ahead-fork-perspective-switcher')).toBeInTheDocument();
    });

    // Initially in vs-upstream perspective
    expect(screen.getByTestId('ahead-fork-item-300')).toBeInTheDocument();

    // Switch to siblings perspective
    const siblingsBtn = screen.getByRole('button', { name: '探索同源兄弟 Fork' });
    fireEvent.click(siblingsBtn);

    await waitFor(() => {
      expect(githubApiMocks.getRepositoryForksPage).toHaveBeenCalledWith(
        'upstream',
        'orig',
        expect.objectContaining({ perPage: 50 }),
        expect.any(AbortSignal),
      );
    });
  });

  it('does not issue duplicate getRepositoryWithUpstream when switching from a fork repo to a non-fork repo', async () => {
    const forkRepo = makeRepo({
      id: 301,
      name: 'my-fork',
      full_name: 'dev/my-fork',
      fork: true,
      archived: false,
      pushed_at: '2026-12-10T00:00:00Z',
    });
    const normalRepo = makeRepo({
      id: 302,
      name: 'plain-repo',
      full_name: 'org/plain-repo',
      fork: false,
      archived: false,
      pushed_at: '2026-12-10T00:00:00Z',
    });

    githubApiMocks.getRepositoryWithUpstream.mockImplementation(
      async (owner: string, repo: string) => {
        if (repo === 'my-fork') {
          return {
            context: {
              currentRepo: { ...forkRepo, default_branch: 'main', archived: false, fork: true },
              parent: {
                ...makeRepo({ id: 10, full_name: 'upstream/orig', name: 'orig' }),
                default_branch: 'main',
                archived: false,
                fork: false,
              },
              source: null,
            },
            rateLimit: { remaining: 4990, limit: 5000, resetAt: null },
          };
        }
        return {
          context: {
            currentRepo: {
              ...normalRepo,
              owner: { login: owner, avatar_url: '' },
              default_branch: 'main',
              archived: false,
              fork: false,
            },
            parent: null,
            source: null,
          },
          rateLimit: { remaining: 4989, limit: 5000, resetAt: null },
        };
      },
    );

    githubApiMocks.compareRepositoryRefs.mockResolvedValue({
      status: 'ahead',
      aheadBy: 2,
      behindBy: 0,
      totalCommits: 2,
      htmlUrl: 'https://github.com/upstream/orig/compare/main...dev:main',
      headSha: 'aaaa1111',
      baseSha: 'bbbb2222',
      commitsTruncated: false,
      mergeBaseCommit: { sha: 'bbbb2222', date: '2026-01-10T00:00:00Z' },
      commits: [],
      rateLimit: { remaining: 4988, limit: 5000, resetAt: null },
    });

    githubApiMocks.getRepositoryForksPage.mockResolvedValue({
      forks: [],
      rateLimit: { remaining: 4987, limit: 5000, resetAt: null },
    });

    const { rerender } = render(
      <DialogProvider>
        <TooltipProvider>
          <AheadForkExplorerModal isOpen repository={forkRepo} onClose={vi.fn()} />
        </TooltipProvider>
      </DialogProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('ahead-fork-item-301')).toBeInTheDocument();
    });
    expect(githubApiMocks.getRepositoryWithUpstream).toHaveBeenCalledTimes(1);

    rerender(
      <DialogProvider>
        <TooltipProvider>
          <AheadForkExplorerModal isOpen repository={normalRepo} onClose={vi.fn()} />
        </TooltipProvider>
      </DialogProvider>,
    );

    await waitFor(() => {
      expect(githubApiMocks.getRepositoryForksPage).toHaveBeenCalledWith(
        'org',
        'plain-repo',
        expect.any(Object),
        expect.any(AbortSignal),
      );
    });

    // Total calls: 1 for forkRepo + 1 for normalRepo (no double scan on non-fork switch)
    expect(githubApiMocks.getRepositoryWithUpstream).toHaveBeenCalledTimes(2);
  });

  it('aborts in-flight single AI summary on refresh and ignores stale generation responses', async () => {
    const baseRepo = makeRepo({ id: 400, full_name: 'acme/ai-test', name: 'ai-test' });
    useAppStore.setState({
      githubToken: 'test-token',
      language: 'zh',
      repositories: [baseRepo],
      aiConfigs: [
        {
          id: 'cfg-1',
          name: 'OpenAI',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: 'sk-test-key',
          model: 'gpt-4o-mini',
          isActive: true,
        },
      ],
      activeAIConfig: 'cfg-1',
    });

    githubApiMocks.getRepositoryWithUpstream.mockResolvedValue({
      context: {
        currentRepo: { ...baseRepo, default_branch: 'main', archived: true, fork: false },
        parent: null,
        source: null,
      },
      rateLimit: { remaining: 4950, limit: 5000, resetAt: null },
    });

    githubApiMocks.getRepositoryForksPage.mockResolvedValue({
      forks: [
        {
          id: 401,
          name: 'ai-test',
          full_name: 'dev/ai-test',
          description: 'Active fork',
          html_url: 'https://github.com/dev/ai-test',
          stargazers_count: 25,
          forks_count: 2,
          forks: 2,
          language: 'TypeScript',
          created_at: '2024-01-01T00:00:00Z',
          updated_at: '2026-12-01T00:00:00Z',
          pushed_at: '2026-12-01T00:00:00Z',
          default_branch: 'main',
          archived: false,
          fork: true,
          owner: { login: 'dev', avatar_url: '' },
          topics: [],
        },
      ],
      rateLimit: { remaining: 4949, limit: 5000, resetAt: null },
    });

    githubApiMocks.compareRepositoryRefs.mockResolvedValue({
      status: 'ahead',
      aheadBy: 6,
      behindBy: 0,
      totalCommits: 6,
      htmlUrl: 'https://github.com/acme/ai-test/compare/main...dev:main',
      headSha: 'head401',
      baseSha: 'base400',
      commitsTruncated: false,
      mergeBaseCommit: { sha: 'base400', date: '2024-08-15T00:00:00Z' },
      commits: [
        {
          sha: 'head401',
          shortSha: 'head401',
          message: 'feat: new parser',
          firstLine: 'feat: new parser',
          authorName: 'Dev',
          date: '2026-12-01T00:00:00Z',
          htmlUrl: 'https://github.com/dev/ai-test/commit/head401',
        },
      ],
      rateLimit: { remaining: 4948, limit: 5000, resetAt: null },
    });

    let capturedSignal: AbortSignal | undefined;
    let resolveStaleAI!: (value: { text: string }) => void;
    aiMocks.generateChatTextDetailed.mockImplementation(
      (params: { signal?: AbortSignal }) =>
        new Promise<{ text: string }>((resolve) => {
          capturedSignal = params.signal;
          resolveStaleAI = resolve;
        }),
    );

    render(
      <DialogProvider>
        <TooltipProvider>
          <AheadForkExplorerModal isOpen repository={baseRepo} onClose={vi.fn()} />
        </TooltipProvider>
      </DialogProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('ahead-fork-generate-ai-btn')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('ahead-fork-generate-ai-btn'));
    await waitFor(() => {
      expect(aiMocks.generateChatTextDetailed).toHaveBeenCalledTimes(1);
    });
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(false);

    // Trigger refresh -> aborts in-flight single AI controller and bumps generation
    fireEvent.click(screen.getByTestId('ahead-fork-refresh-btn'));

    await waitFor(() => {
      expect(capturedSignal?.aborted).toBe(true);
    });

    // Even if the stale promise resolves after abort/generation bump, it must NOT dirty state
    resolveStaleAI({
      text: JSON.stringify({
        oneLiner: 'Stale summary from previous session',
        coreFeatures: ['Should not render'],
        bugFixesAndCompatibility: [],
        dependencyAndArchitecture: [],
      }),
    });

    await waitFor(() => {
      expect(githubApiMocks.getRepositoryWithUpstream).toHaveBeenCalledTimes(2);
    });
    expect(screen.queryByText('Stale summary from previous session')).not.toBeInTheDocument();
  });

  it('trips Stage 2 circuit breaker on 403/429 rate limit, refreshes quota snapshot, and shows banner', async () => {
    const baseRepo = makeRepo({
      id: 500,
      full_name: 'acme/rate-limit-repo',
      name: 'rate-limit-repo',
    });
    const resetAtMs = Date.parse('2026-12-29T15:00:00Z');

    githubApiMocks.getRepositoryWithUpstream.mockResolvedValue({
      context: {
        currentRepo: { ...baseRepo, default_branch: 'main', archived: true, fork: false },
        parent: null,
        source: null,
      },
      rateLimit: { remaining: 2, limit: 5000, resetAt: resetAtMs },
    });

    // 10 candidate forks (> COMPARE_CONCURRENCY = 4)
    const forks = Array.from({ length: 10 }, (_, idx) => ({
      id: 501 + idx,
      name: 'rate-limit-repo',
      full_name: `forker${idx}/rate-limit-repo`,
      description: `Fork ${idx}`,
      html_url: `https://github.com/forker${idx}/rate-limit-repo`,
      stargazers_count: 10 + idx,
      forks_count: 0,
      forks: 0,
      language: 'TypeScript',
      created_at: '2024-01-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
      pushed_at: '2026-12-01T00:00:00Z',
      default_branch: 'main',
      archived: false,
      fork: true,
      owner: { login: `forker${idx}`, avatar_url: '' },
      topics: [],
    }));

    githubApiMocks.getRepositoryForksPage.mockResolvedValue({
      forks,
      rateLimit: { remaining: 1, limit: 5000, resetAt: resetAtMs },
    });

    githubApiMocks.getRateLimitSnapshot.mockReturnValue({
      remaining: 0,
      limit: null,
      resetAt: resetAtMs,
    });

    githubApiMocks.compareRepositoryRefs.mockImplementation(async () => {
      const err = new Error('GitHub API error: 429 Too Many Requests') as Error & {
        status?: number;
      };
      err.status = 429;
      throw err;
    });

    render(
      <DialogProvider>
        <TooltipProvider>
          <AheadForkExplorerModal isOpen repository={baseRepo} onClose={vi.fn()} />
        </TooltipProvider>
      </DialogProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('ahead-fork-rate-limit-banner')).toBeInTheDocument();
    });

    // At most COMPARE_CONCURRENCY (4) in-flight calls should have been made, never all 10
    expect(githubApiMocks.compareRepositoryRefs.mock.calls.length).toBeLessThanOrEqual(4);
    expect(githubApiMocks.getRateLimitSnapshot).toHaveBeenCalled();
    expect(screen.getByTestId('ahead-fork-scan-status')).toHaveTextContent('0');
  });

  it('invalidates cached AI summary for >250 commits truncated forks when pushed_at advances', async () => {
    const baseRepo = makeRepo({
      id: 600,
      full_name: 'acme/long-fork-base',
      name: 'long-fork-base',
    });
    useAppStore.setState({
      githubToken: 'test-token',
      language: 'zh',
      repositories: [baseRepo],
      aiConfigs: [
        {
          id: 'cfg-1',
          name: 'OpenAI',
          baseUrl: 'https://api.openai.com/v1',
          apiKey: 'sk-test-key',
          model: 'gpt-4o-mini',
          isActive: true,
        },
      ],
      activeAIConfig: 'cfg-1',
    });

    let currentPushedAt = '2026-12-01T00:00:00Z';
    let currentAheadBy = 320;

    githubApiMocks.getRepositoryWithUpstream.mockResolvedValue({
      context: {
        currentRepo: { ...baseRepo, default_branch: 'main', archived: true, fork: false },
        parent: null,
        source: null,
      },
      rateLimit: { remaining: 4950, limit: 5000, resetAt: null },
    });

    githubApiMocks.getRepositoryForksPage.mockImplementation(async () => ({
      forks: [
        {
          id: 601,
          name: 'long-fork-base',
          full_name: 'heavy-dev/long-fork-base',
          description: 'Long running fork',
          html_url: 'https://github.com/heavy-dev/long-fork-base',
          stargazers_count: 50,
          forks_count: 3,
          forks: 3,
          language: 'TypeScript',
          created_at: '2024-01-01T00:00:00Z',
          updated_at: currentPushedAt,
          pushed_at: currentPushedAt,
          default_branch: 'main',
          archived: false,
          fork: true,
          owner: { login: 'heavy-dev', avatar_url: '' },
          topics: [],
        },
      ],
      rateLimit: { remaining: 4949, limit: 5000, resetAt: null },
    }));

    // GitHub Compare API caps commits at 250 so headSha stays at the 250th commit SHA
    githubApiMocks.compareRepositoryRefs.mockImplementation(async () => ({
      status: 'ahead',
      aheadBy: currentAheadBy,
      behindBy: 0,
      totalCommits: currentAheadBy,
      htmlUrl: 'https://github.com/acme/long-fork-base/compare/main...heavy-dev:main',
      headSha: 'same-250th-commit-sha',
      baseSha: 'base600',
      commitsTruncated: true,
      mergeBaseCommit: { sha: 'base600', date: '2024-08-15T00:00:00Z' },
      commits: [
        {
          sha: 'same-250th-commit-sha',
          shortSha: 'same250',
          message: 'feat: 250th commit',
          firstLine: 'feat: 250th commit',
          authorName: 'HeavyDev',
          date: '2026-11-01T00:00:00Z',
          htmlUrl: 'https://github.com/heavy-dev/long-fork-base/commit/same-250th-commit-sha',
        },
      ],
      rateLimit: { remaining: 4948, limit: 5000, resetAt: null },
    }));

    aiMocks.generateChatTextDetailed
      .mockResolvedValueOnce({
        text: JSON.stringify({
          oneLiner: 'Summary v1 before new push',
          coreFeatures: ['Feature v1'],
          bugFixesAndCompatibility: [],
          dependencyAndArchitecture: [],
        }),
      })
      .mockResolvedValueOnce({
        text: JSON.stringify({
          oneLiner: 'Summary v2 after new push',
          coreFeatures: ['Feature v2'],
          bugFixesAndCompatibility: [],
          dependencyAndArchitecture: [],
        }),
      });

    render(
      <DialogProvider>
        <TooltipProvider>
          <AheadForkExplorerModal isOpen repository={baseRepo} onClose={vi.fn()} />
        </TooltipProvider>
      </DialogProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('ahead-fork-generate-ai-btn')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('ahead-fork-generate-ai-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('ahead-fork-ai-summary-card')).toHaveTextContent(
        'Summary v1 before new push',
      );
    });

    // Fork receives a new push; 250th commit SHA is unchanged, but pushed_at & aheadBy changed
    currentPushedAt = '2026-12-20T08:00:00Z';
    currentAheadBy = 325;

    fireEvent.click(screen.getByTestId('ahead-fork-refresh-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('ahead-fork-baseline-card')).toHaveTextContent('+325');
    });

    // Cache key must have missed (not hydrated Summary v1), so Generate button is active for fresh v2
    fireEvent.click(screen.getByTestId('ahead-fork-generate-ai-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('ahead-fork-ai-summary-card')).toHaveTextContent(
        'Summary v2 after new push',
      );
    });
    expect(aiMocks.generateChatTextDetailed).toHaveBeenCalledTimes(2);
  });

  it('pauses remaining comparisons when the global rate-limit wait is cancelled', async () => {
    const baseRepo = makeRepo({
      id: 700,
      full_name: 'acme/wait-cancel-repo',
      name: 'wait-cancel-repo',
    });
    const forks = Array.from({ length: 6 }, (_, idx) => ({
      id: 701 + idx,
      name: 'wait-cancel-repo',
      full_name: `forker${idx}/wait-cancel-repo`,
      description: `Fork ${idx}`,
      html_url: `https://github.com/forker${idx}/wait-cancel-repo`,
      stargazers_count: 10 + idx,
      forks_count: 0,
      forks: 0,
      language: 'TypeScript',
      created_at: '2024-01-01T00:00:00Z',
      updated_at: '2026-12-01T00:00:00Z',
      pushed_at: '2026-12-01T00:00:00Z',
      default_branch: 'main',
      archived: false,
      fork: true,
      owner: { login: `forker${idx}`, avatar_url: '' },
      topics: [],
    }));

    githubApiMocks.getRepositoryWithUpstream.mockResolvedValue({
      context: {
        currentRepo: { ...baseRepo, default_branch: 'main', archived: true, fork: false },
        parent: null,
        source: null,
      },
      rateLimit: { remaining: 99, limit: 5000, resetAt: null },
    });
    githubApiMocks.getRepositoryForksPage.mockResolvedValue({
      forks,
      rateLimit: { remaining: 99, limit: 5000, resetAt: null },
    });
    githubApiMocks.getRateLimitSnapshot.mockReturnValue({
      remaining: 99,
      limit: null,
      resetAt: null,
    });
    const abortError = new Error('Aborted');
    abortError.name = 'AbortError';
    githubApiMocks.compareRepositoryRefs.mockRejectedValue(abortError);

    render(
      <DialogProvider>
        <TooltipProvider>
          <AheadForkExplorerModal isOpen repository={baseRepo} onClose={vi.fn()} />
        </TooltipProvider>
      </DialogProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('ahead-fork-rate-limit-banner')).toBeInTheDocument();
    });
    expect(githubApiMocks.compareRepositoryRefs.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it('drops summaries rendered in the previous language after switching language', async () => {
    const baseRepo = makeRepo({ id: 800, full_name: 'acme/lang-repo', name: 'lang-repo' });
    useAppStore.setState({
      githubToken: 'test-token',
      language: 'zh',
      repositories: [baseRepo],
      aiConfigs: [
        {
          id: 'cfg-1',
          name: 'OpenAI',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'sk-test',
          model: 'gpt-4o-mini',
          isActive: true,
        },
      ],
      activeAIConfig: 'cfg-1',
    });
    githubApiMocks.getRepositoryWithUpstream.mockResolvedValue({
      context: {
        currentRepo: { ...baseRepo, default_branch: 'main', archived: true, fork: false },
        parent: null,
        source: null,
      },
      rateLimit: { remaining: 4950, limit: 5000, resetAt: null },
    });
    githubApiMocks.getRepositoryForksPage.mockResolvedValue({
      forks: [
        {
          id: 801,
          name: 'lang-repo',
          full_name: 'dev/lang-repo',
          description: 'Active fork',
          html_url: 'https://github.com/dev/lang-repo',
          stargazers_count: 25,
          forks_count: 2,
          forks: 2,
          language: 'TypeScript',
          created_at: '2024-01-01T00:00:00Z',
          updated_at: '2026-12-01T00:00:00Z',
          pushed_at: '2026-12-01T00:00:00Z',
          default_branch: 'main',
          archived: false,
          fork: true,
          owner: { login: 'dev', avatar_url: '' },
          topics: [],
        },
      ],
      rateLimit: { remaining: 4949, limit: 5000, resetAt: null },
    });
    githubApiMocks.compareRepositoryRefs.mockResolvedValue({
      status: 'ahead',
      aheadBy: 6,
      behindBy: 0,
      totalCommits: 6,
      htmlUrl: 'https://github.com/acme/lang-repo/compare/main...dev:main',
      headSha: 'head801',
      baseSha: 'base800',
      commitsTruncated: false,
      mergeBaseCommit: { sha: 'base800', date: '2024-08-15T00:00:00Z' },
      commits: [],
      rateLimit: { remaining: 4948, limit: 5000, resetAt: null },
    });
    aiMocks.generateChatTextDetailed.mockResolvedValue({
      text: JSON.stringify({
        oneLiner: '中文摘要：提供 Wayland 支持',
        coreFeatures: ['Wayland'],
        bugFixesAndCompatibility: [],
        dependencyAndArchitecture: [],
      }),
    });

    render(
      <DialogProvider>
        <TooltipProvider>
          <AheadForkExplorerModal isOpen repository={baseRepo} onClose={vi.fn()} />
        </TooltipProvider>
      </DialogProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('ahead-fork-generate-ai-btn')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('ahead-fork-generate-ai-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('ahead-fork-ai-summary-card')).toHaveTextContent(
        '中文摘要：提供 Wayland 支持',
      );
    });

    useAppStore.setState({ language: 'en' });

    await waitFor(() => {
      expect(screen.getByTestId('ahead-fork-ai-summary-card')).not.toHaveTextContent(
        '中文摘要：提供 Wayland 支持',
      );
    });
  });
});
