import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Repository } from '../types';
import type { RemoteDiscoveredSkill } from '../types/aiSkills';

const mocks = vi.hoisted(() => ({
  createGitHubApiService: vi.fn(),
  generateChatTextDetailed: vi.fn(),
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
    generateChatTextDetailed = mocks.generateChatTextDetailed;
  },
}));

import {
  analyzeSkillWithAi,
  computeSkillContentFingerprint,
  loadCachedRemoteSkills,
  loadRemoteSkillFiles,
  probeStarredRepositoriesForSkills,
  SKILL_AI_PROMPT_VERSION,
} from './skillsService';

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
        concurrency: 1,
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
    getRepositoryFile.mockResolvedValue({
      content: '---\nname: Review\ndescription: Code review skill\n---\n# Review\n',
      sha: 'file-1',
    });

    const discovered = await probeStarredRepositoriesForSkills({
      repositories: [createRepository('acme/skills')],
      githubToken: 'ghp_test_token',
    });

    expect(discovered).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem(REMOTE_SKILLS_CACHE_KEY) || '[]')).toHaveLength(1);
  });

  it('skips remote skill candidates when getRepositoryFile returns no content', async () => {
    getRepositoryTree.mockResolvedValue({
      sha: 'tree-sha',
      entries: [{ path: '.claude/skills/review/SKILL.md', type: 'blob', sha: 'file-1' }],
    });
    getRepositoryFile.mockResolvedValue(null);

    const discovered = await probeStarredRepositoriesForSkills({
      repositories: [createRepository('acme/skills')],
      githubToken: 'ghp_test_token',
    });

    expect(discovered).toHaveLength(0);
  });

  it('keeps tree-derived skills when entry file fetch fails transiently', async () => {
    getRepositoryTree.mockResolvedValue({
      sha: 'tree-sha',
      entries: [{ path: '.claude/skills/review/SKILL.md', type: 'blob', sha: 'file-1' }],
    });
    getRepositoryFile.mockRejectedValueOnce(new Error('429 Too Many Requests'));

    const discovered = await probeStarredRepositoriesForSkills({
      repositories: [createRepository('acme/skills')],
      githubToken: 'ghp_test_token',
    });

    expect(discovered).toHaveLength(1);
    expect(discovered[0].slug).toBe('review');
  });

  it('probes more than 40 repositories by default and supports offset/limit pagination', async () => {
    getRepositoryTree.mockResolvedValue({ sha: 'tree-sha', entries: [] });
    const repos = Array.from({ length: 45 }, (_, idx) => createRepository(`acme/repo-${idx}`));

    await probeStarredRepositoriesForSkills({
      repositories: repos,
      githubToken: 'ghp_test_token',
    });
    expect(getRepositoryTree).toHaveBeenCalledTimes(45);

    getRepositoryTree.mockClear();
    // Incremental probe skips unchanged repos when forceFull is false
    await probeStarredRepositoriesForSkills({
      repositories: repos,
      githubToken: 'ghp_test_token',
      offset: 10,
      limit: 5,
    });
    expect(getRepositoryTree).toHaveBeenCalledTimes(0);

    // forceFull re-probes the paginated slice
    await probeStarredRepositoriesForSkills({
      repositories: repos,
      githubToken: 'ghp_test_token',
      offset: 10,
      limit: 5,
      forceFull: true,
    });
    expect(getRepositoryTree).toHaveBeenCalledTimes(5);
  });

  it('retries silently on 429 rate-limit errors and records contentHash and promptVersion', async () => {
    mocks.generateChatTextDetailed.mockReset();
    mocks.generateChatTextDetailed
      .mockRejectedValueOnce(Object.assign(new Error('429 Too Many Requests'), { status: 429 }))
      .mockResolvedValueOnce({
        text: JSON.stringify({ description: '摘要', tags: ['Security', 'PR'] }),
      });

    const analysis = await analyzeSkillWithAi({
      skill: {
        id: 'skill-retry',
        name: 'Retry Skill',
        slug: 'retry-skill',
        description: 'desc',
        status: 'local_only',
      },
      content: '# Retry Skill content',
      aiConfig: { id: 'ai-1' } as never,
      language: 'zh',
      baseDelayMs: 1,
      maxRetries: 2,
    });

    expect(mocks.generateChatTextDetailed).toHaveBeenCalledTimes(2);
    expect(analysis.description).toBe('摘要');
    expect(analysis.promptVersion).toBe(SKILL_AI_PROMPT_VERSION);
    expect(analysis.contentHash).toMatch(/^[0-9a-f]{16}$/);
  });

  it('computes identical remote_only contentHash regardless of contentOverride or description changes', () => {
    const remote = createRemoteSkill({ commitSha: 'commit-aaa' });
    const skillBefore = {
      id: remote.id,
      name: remote.name,
      slug: remote.slug,
      description: 'initial description',
      status: 'remote_only' as const,
      remote,
    };
    const skillAfterAi = {
      ...skillBefore,
      description: 'AI updated description',
    };

    const hashWhenWriting = computeSkillContentFingerprint(skillBefore, '# Loaded Remote Markdown');
    const hashWhenChecking = computeSkillContentFingerprint(skillAfterAi);
    expect(hashWhenWriting).toBe(hashWhenChecking);

    const hashWhenRemoteChanged = computeSkillContentFingerprint({
      ...skillAfterAi,
      remote: { ...remote, commitSha: 'commit-bbb' },
    });
    expect(hashWhenRemoteChanged).not.toBe(hashWhenChecking);
  });

  it('locks local skill fingerprint and AI analysis content to canonical SKILL.md even when subfile content is passed', async () => {
    mocks.generateChatTextDetailed.mockReset();
    mocks.generateChatTextDetailed.mockResolvedValueOnce({
      text: JSON.stringify({ description: 'Canonical summary', tags: ['Review'] }),
    });

    const localSkill = {
      id: 'local:canonical-review',
      name: 'Canonical Review',
      slug: 'canonical-review',
      description: 'Reviews code',
      status: 'local_only' as const,
      local: {
        id: 'local:canonical-review',
        name: 'Canonical Review',
        slug: 'canonical-review',
        description: 'Reviews code',
        rootId: 'claude',
        rootLabel: 'Claude',
        dirPath: '/tmp/canonical-review',
        entryFilePath: '/tmp/canonical-review/SKILL.md',
        entryFileName: 'SKILL.md',
        contentHash: 'canonical-entry-hash',
        content: '# Canonical Entry SKILL.md',
        isManaged: false,
        enabled: true,
        files: ['SKILL.md', 'references/guide.md'],
        updatedAt: '2026-01-01T00:00:00Z',
      },
    };

    const canonicalHash = computeSkillContentFingerprint(localSkill);
    const subfileOverrideHash = computeSkillContentFingerprint(
      localSkill,
      '# Some completely different subfile reference',
    );
    expect(subfileOverrideHash).toBe(canonicalHash);

    const analysis = await analyzeSkillWithAi({
      skill: localSkill,
      content: '# Subfile reference that must not poison fingerprint',
      aiConfig: { id: 'ai-1' } as never,
      language: 'en',
      baseDelayMs: 1,
      maxRetries: 1,
    });

    expect(analysis.contentHash).toBe(canonicalHash);
    const promptPayload = JSON.stringify(mocks.generateChatTextDetailed.mock.calls[0]);
    expect(promptPayload).toContain('# Canonical Entry SKILL.md');
    expect(promptPayload).not.toContain('Subfile reference that must not poison fingerprint');
  });

  it('merges paginated probe results into existing cache without overwriting prior entries', async () => {
    getRepositoryTree.mockImplementation(async (_owner: string, name: string) => ({
      sha: `sha-${name}`,
      entries: [{ path: `.claude/skills/${name}/SKILL.md`, type: 'blob', sha: `blob-${name}` }],
    }));
    getRepositoryFile.mockImplementation(async (_owner: string, name: string) => ({
      content: `---\nname: ${name}\ndescription: Valid skill for ${name}\n---\n# ${name}\n`,
      sha: `blob-${name}`,
    }));

    const repos = [createRepository('acme/skill-one'), createRepository('acme/skill-two')];

    // Page 1 (offset 0, limit 1)
    await probeStarredRepositoriesForSkills({
      repositories: repos,
      githubToken: 'ghp_test_token',
      offset: 0,
      limit: 1,
    });
    expect(loadCachedRemoteSkills()).toHaveLength(1);

    // Page 2 (offset 1, limit 1) -> merges with page 1 instead of wiping it
    await probeStarredRepositoriesForSkills({
      repositories: repos,
      githubToken: 'ghp_test_token',
      offset: 1,
      limit: 1,
    });
    const cached = loadCachedRemoteSkills();
    expect(cached).toHaveLength(2);
    expect(cached.map((s) => s.slug).sort()).toEqual(['skill-one', 'skill-two']);
  });

  it('preserves previously cached remote skills when a fresh probe is paused or stopped midway', async () => {
    // Seed cache with an already-known remote skill from acme/skill-two
    localStorage.setItem(
      'gsm:ai-skills-remote-cache:v1',
      JSON.stringify([
        createRemoteSkill({
          id: 'remote:acme/skill-two:.claude/skills/skill-two',
          name: 'Skill Two',
          slug: 'skill-two',
          repoFullName: 'acme/skill-two',
          rootPath: '.claude/skills/skill-two',
          entryPath: '.claude/skills/skill-two/SKILL.md',
        }),
      ]),
    );

    getRepositoryTree.mockImplementation(async (_owner: string, name: string) => ({
      sha: `sha-${name}`,
      entries: [{ path: `.claude/skills/${name}/SKILL.md`, type: 'blob', sha: `blob-${name}` }],
    }));

    const repos = [createRepository('acme/skill-one'), createRepository('acme/skill-two')];
    getRepositoryFile.mockImplementation(async (_owner: string, name: string) => ({
      content: `---\nname: ${name}\ndescription: Valid skill for ${name}\n---\n# ${name}\n`,
      sha: `blob-${name}`,
    }));
    let probedCount = 0;

    // Fresh probe (no checkpoint) paused after the first repo
    const pausedResult = await probeStarredRepositoriesForSkills({
      repositories: repos,
      githubToken: 'ghp_test_token',
      concurrency: 1,
      shouldPause: () => probedCount >= 1,
      onProgress: (p) => {
        probedCount = p.completed;
      },
    });

    expect(pausedResult.map((s) => s.slug).sort()).toEqual(['skill-one', 'skill-two']);
    expect(
      loadCachedRemoteSkills()
        .map((s) => s.slug)
        .sort(),
    ).toEqual(['skill-one', 'skill-two']);
  });
});
