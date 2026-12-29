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
});
