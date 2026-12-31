import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repository } from '../types';
import type { RemoteDiscoveredSkill } from '../types/aiSkills';

const mocks = vi.hoisted(() => ({
  createGitHubApiService: vi.fn(),
  repositoryChatCache: {
    getTree: vi.fn(),
    putTree: vi.fn(),
    getFile: vi.fn(),
    putFile: vi.fn(),
  },
}));

vi.mock('./githubApiFactory', () => ({
  createGitHubApiService: mocks.createGitHubApiService,
}));

vi.mock('./repositoryChatCache', () => ({
  repositoryChatCache: mocks.repositoryChatCache,
}));

vi.mock('./aiService', () => ({
  AIService: class {
    generateChatTextDetailed = vi.fn();
  },
}));

import { loadRemoteSkillFiles, probeStarredRepositoriesForSkills } from './skillsService';

const REMOTE_SKILLS_CACHE_KEY = 'gsm:ai-skills-remote-cache:v1';

function createRepository(fullName: string): Repository {
  return {
    id: fullName.length,
    full_name: fullName,
    html_url: `https://github.com/${fullName}`,
    description: 'claude skills repository',
    stargazers_count: 10,
    default_branch: 'main',
    pushed_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  } as unknown as Repository;
}

function createRemoteSkill(overrides: Partial<RemoteDiscoveredSkill> = {}): RemoteDiscoveredSkill {
  return {
    id: 'remote:acme/skills:.claude/skills/review',
    name: 'review',
    slug: 'review',
    description: 'acme/skills (.claude/skills/review/SKILL.md)',
    repoFullName: 'acme/skills',
    repoHtmlUrl: 'https://github.com/acme/skills',
    defaultBranch: 'main',
    commitSha: 'sha-1',
    kind: 'claude_skill',
    rootPath: '.claude/skills/review',
    entryPath: '.claude/skills/review/SKILL.md',
    files: [
      {
        path: '.claude/skills/review/SKILL.md',
        relativePath: 'SKILL.md',
        sha: 'file-1',
      },
      {
        path: '.claude/skills/review/scripts/run.sh',
        relativePath: 'scripts/run.sh',
        sha: 'file-2',
      },
    ],
    ...overrides,
  };
}

describe('skillsService', () => {
  let getRepositoryFile: ReturnType<typeof vi.fn>;
  let getRepositoryTree: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    localStorage.clear();
    mocks.createGitHubApiService.mockReset();
    mocks.repositoryChatCache.getTree.mockReset().mockResolvedValue(null);
    mocks.repositoryChatCache.putTree.mockReset().mockResolvedValue(undefined);
    mocks.repositoryChatCache.getFile.mockReset().mockResolvedValue(null);
    mocks.repositoryChatCache.putFile.mockReset().mockResolvedValue(undefined);
    getRepositoryFile = vi.fn();
    getRepositoryTree = vi.fn();
    mocks.createGitHubApiService.mockReturnValue({
      getRepositoryFile,
      getRepositoryTree,
    });
  });

  it('rejects with a clear error when any remote skill file fails to load', async () => {
    getRepositoryFile
      .mockResolvedValueOnce({ content: '# Review', sha: 'file-1' })
      .mockRejectedValueOnce(new Error('network boom'));

    await expect(
      loadRemoteSkillFiles({
        skill: createRemoteSkill(),
        githubToken: 'ghp_test_token',
      }),
    ).rejects.toThrow(/Failed to load 1 skill file\(s\): scripts\/run\.sh: network boom/);
  });

  it('throws AbortError and returns no partial files when already aborted', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      loadRemoteSkillFiles({
        skill: createRemoteSkill(),
        githubToken: 'ghp_test_token',
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(getRepositoryFile).not.toHaveBeenCalled();
  });

  it('throws AbortError when aborted mid-load instead of returning partial files', async () => {
    const controller = new AbortController();
    getRepositoryFile.mockImplementationOnce(async () => {
      controller.abort();
      return { content: '# Review', sha: 'file-1' };
    });

    await expect(
      loadRemoteSkillFiles({
        skill: createRemoteSkill(),
        githubToken: 'ghp_test_token',
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('does not probe or write cache when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      probeStarredRepositoriesForSkills({
        repositories: [createRepository('acme/skills')],
        githubToken: 'ghp_test_token',
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(mocks.createGitHubApiService).not.toHaveBeenCalled();
    expect(localStorage.getItem(REMOTE_SKILLS_CACHE_KEY)).toBeNull();
  });

  it('throws AbortError mid-probe and never writes partial discoveries to cache', async () => {
    const controller = new AbortController();
    getRepositoryTree.mockResolvedValue({
      sha: 'tree-sha',
      entries: [{ path: '.claude/skills/review/SKILL.md', type: 'blob', sha: 'file-1' }],
    });

    await expect(
      probeStarredRepositoriesForSkills({
        repositories: [createRepository('acme/skills'), createRepository('acme/other-skills')],
        githubToken: 'ghp_test_token',
        signal: controller.signal,
        onProgress: ({ completed }) => {
          if (completed === 1) controller.abort();
        },
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(getRepositoryTree).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(REMOTE_SKILLS_CACHE_KEY)).toBeNull();
  });

  it('caches complete discoveries after a successful probe', async () => {
    getRepositoryTree.mockResolvedValue({
      sha: 'tree-sha',
      entries: [{ path: '.claude/skills/review/SKILL.md', type: 'blob', sha: 'file-1' }],
    });

    const discovered = await probeStarredRepositoriesForSkills({
      repositories: [createRepository('acme/skills')],
      githubToken: 'ghp_test_token',
    });

    expect(discovered).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem(REMOTE_SKILLS_CACHE_KEY) || '[]')).toHaveLength(1);
  });
});
