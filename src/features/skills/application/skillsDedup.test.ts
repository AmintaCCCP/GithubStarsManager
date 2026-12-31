import { describe, expect, it } from 'vitest';
import { deduplicateAndReconcileSkills, normalizeSkillDedupKey } from './skillsDedup';
import { computeGitBlobSha1, slugifySkillName } from './skillsEngine';
import type { LocalDiscoveredSkill, RemoteDiscoveredSkill } from '../../../types/aiSkills';

const DEDUP_OPTS = { computeGitBlobSha1, slugifySkillName };

function makeLocal(overrides: Partial<LocalDiscoveredSkill> = {}): LocalDiscoveredSkill {
  return {
    id: 'local:claude:pr-review',
    name: 'PR Review',
    slug: 'pr-review',
    description: 'Local PR reviewer',
    rootId: 'claude',
    rootLabel: 'Claude Code',
    dirPath: '/home/user/.claude/skills/pr-review',
    entryFilePath: '/home/user/.claude/skills/pr-review/SKILL.md',
    entryFileName: 'SKILL.md',
    contentHash: 'hash-1',
    content: '# PR Review',
    isManaged: true,
    enabled: true,
    files: ['SKILL.md'],
    meta: { source_repo: 'acme/skills', source_path: '.claude/skills/pr-review' },
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeRemote(overrides: Partial<RemoteDiscoveredSkill> = {}): RemoteDiscoveredSkill {
  return {
    id: 'remote:acme/skills:.claude/skills/pr-review',
    name: 'PR Review',
    slug: 'pr-review',
    description: 'Remote PR reviewer',
    repoFullName: 'acme/skills',
    repoHtmlUrl: 'https://github.com/acme/skills',
    defaultBranch: 'main',
    commitSha: 'sha-1',
    kind: 'claude_skill',
    rootPath: '.claude/skills/pr-review',
    entryPath: '.claude/skills/pr-review/SKILL.md',
    files: [],
    stargazersCount: 100,
    ...overrides,
  };
}

describe('skillsDedup', () => {
  it('normalizes dedup keys across case, spaces, and punctuation', () => {
    expect(normalizeSkillDedupKey('Code Review', 'code-review', slugifySkillName)).toBe(
      'code-review',
    );
    expect(normalizeSkillDedupKey('Code_Review', '', slugifySkillName)).toBe('code-review');
    expect(normalizeSkillDedupKey('  My Skill!! ', '', slugifySkillName)).toBe('my-skill');
  });

  it('merges multi-directory local duplicates into one UnifiedSkillItem with localInstances', () => {
    const claudeLocal = makeLocal({
      id: 'local:claude:pr-review',
      rootId: 'claude',
      rootLabel: 'Claude Code',
      dirPath: '/home/u/.claude/skills/pr-review',
    });
    const windsurfLocal = makeLocal({
      id: 'local:windsurf:pr-review',
      rootId: 'windsurf',
      rootLabel: 'Windsurf',
      dirPath: '/home/u/.codeium/windsurf/skills/pr-review',
      isSymlink: true,
    });

    const unified = deduplicateAndReconcileSkills([claudeLocal, windsurfLocal], [], {}, DEDUP_OPTS);
    expect(unified).toHaveLength(1);
    expect(unified[0].localInstances).toHaveLength(2);
    expect(unified[0].localInstances?.map((i) => i.rootId)).toEqual(['claude', 'windsurf']);
    expect(unified[0].localInstances?.[1].isSymlink).toBe(true);
  });

  it('merges multi-repo remote duplicates and picks highest stargazersCount when none installed', () => {
    const lowStars = makeRemote({
      id: 'remote:small/repo:skills/pr-review',
      repoFullName: 'small/repo',
      stargazersCount: 12,
    });
    const highStars = makeRemote({
      id: 'remote:big/repo:skills/pr-review',
      repoFullName: 'big/repo',
      stargazersCount: 540,
    });

    const unified = deduplicateAndReconcileSkills([], [lowStars, highStars], {}, DEDUP_OPTS);
    expect(unified).toHaveLength(1);
    expect(unified[0].remote?.repoFullName).toBe('big/repo');
    expect(unified[0].remoteSources).toHaveLength(2);
  });

  it('prefers the installed remote source over higher-star duplicate when merging local + remote', () => {
    const local = makeLocal({
      meta: {
        source_repo: 'small/repo',
        source_path: 'skills/pr-review',
        remote_sha: 'sha-1',
        content_hash: 'hash-1',
      },
    });
    const installedRemote = makeRemote({
      id: 'remote:small/repo:skills/pr-review',
      repoFullName: 'small/repo',
      rootPath: 'skills/pr-review',
      stargazersCount: 5,
    });
    const popularRemote = makeRemote({
      id: 'remote:big/repo:skills/pr-review',
      repoFullName: 'big/repo',
      rootPath: 'skills/pr-review',
      stargazersCount: 999,
    });

    const unified = deduplicateAndReconcileSkills(
      [local],
      [popularRemote, installedRemote],
      {},
      DEDUP_OPTS,
    );
    expect(unified).toHaveLength(1);
    expect(unified[0].remote?.repoFullName).toBe('small/repo');
    expect(unified[0].remoteSources).toHaveLength(2);
    expect(unified[0].status).toBe('synced');
  });

  it('aggregates sibling remote mirrors when local display slug differs from remote directory slug', () => {
    const local = makeLocal({
      id: 'local:claude:code-review-pro',
      name: 'Code Review Pro',
      slug: 'code-review-pro',
      meta: {
        source_repo: 'acme/claude-skills',
        source_path: '.claude/skills/code-review',
        remote_sha: 'sha-old',
        content_hash: 'hash-1',
      },
    });
    const primaryRemote = makeRemote({
      id: 'remote:acme/claude-skills:.claude/skills/code-review',
      name: 'Code Review Pro',
      slug: 'code-review',
      repoFullName: 'acme/claude-skills',
      rootPath: '.claude/skills/code-review',
      commitSha: 'sha-new',
      stargazersCount: 420,
    });
    const mirrorRemote = makeRemote({
      id: 'remote:community/ai-skills:.claude/skills/code-review',
      name: 'Code Review Pro',
      slug: 'code-review',
      repoFullName: 'community/ai-skills',
      rootPath: '.claude/skills/code-review',
      commitSha: 'sha-comm',
      stargazersCount: 180,
    });

    const unified = deduplicateAndReconcileSkills(
      [local],
      [primaryRemote, mirrorRemote],
      {},
      DEDUP_OPTS,
    );
    expect(unified).toHaveLength(1);
    expect(unified[0].remote?.repoFullName).toBe('acme/claude-skills');
    expect(unified[0].remoteSources).toHaveLength(2);
    expect(unified[0].remoteSources?.map((r) => r.repoFullName)).toEqual([
      'acme/claude-skills',
      'community/ai-skills',
    ]);
  });
});
