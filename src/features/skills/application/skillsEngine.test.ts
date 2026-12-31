import { describe, expect, it } from 'vitest';
import {
  collectAvailableSkillTags,
  computeGitBlobSha1,
  computeSkillLineDiff,
  filterUnifiedSkills,
  groupRemoteSkillAssets,
  isRemoteSkillAssetPath,
  parseSkillFrontmatter,
  reconcileSkills,
} from './skillsEngine';
import type { LocalDiscoveredSkill, RemoteDiscoveredSkill } from '../../../types/aiSkills';

describe('skillsEngine', () => {
  it('detects supported remote AI skill asset paths', () => {
    expect(isRemoteSkillAssetPath('SKILL.md')).toBe(true);
    expect(isRemoteSkillAssetPath('skills/review/SKILL.md')).toBe(true);
    expect(isRemoteSkillAssetPath('.claude/skills/deploy/SKILL.md')).toBe(true);
    expect(isRemoteSkillAssetPath('.claude/skills/deploy/scripts/run.sh')).toBe(true);
    expect(isRemoteSkillAssetPath('AGENTS.md')).toBe(true);
    expect(isRemoteSkillAssetPath('CLAUDE.md')).toBe(true);
    expect(isRemoteSkillAssetPath('.cursorrules')).toBe(true);
    expect(isRemoteSkillAssetPath('mcp.json')).toBe(true);
    expect(isRemoteSkillAssetPath('src/index.ts')).toBe(false);
    expect(isRemoteSkillAssetPath('../SKILL.md')).toBe(false);
  });

  it('parses YAML frontmatter name and description', () => {
    const parsed = parseSkillFrontmatter(`---
name: "Release Helper"
description: Helps ship releases safely
---
# Body`);
    expect(parsed.name).toBe('Release Helper');
    expect(parsed.description).toBe('Helps ship releases safely');
  });

  it('groups .claude/skills/<slug> files into a single remote skill bundle', () => {
    const grouped = groupRemoteSkillAssets({
      repoFullName: 'acme/agent-skills',
      repoHtmlUrl: 'https://github.com/acme/agent-skills',
      defaultBranch: 'main',
      commitSha: 'abc123',
      entries: [
        { path: '.claude/skills/reviewer/SKILL.md', type: 'blob', sha: '1' },
        { path: '.claude/skills/reviewer/prompt.txt', type: 'blob', sha: '2' },
        { path: 'AGENTS.md', type: 'blob', sha: '3' },
        { path: 'README.md', type: 'blob', sha: '4' },
      ],
    });
    expect(grouped).toHaveLength(2);
    const claudeSkill = grouped.find((g) => g.slug === 'reviewer');
    expect(claudeSkill?.files).toHaveLength(2);
    expect(claudeSkill?.entryPath).toBe('.claude/skills/reviewer/SKILL.md');
  });

  it('reconciles all five bidirectional sync statuses accurately', () => {
    const localSkills: LocalDiscoveredSkill[] = [
      {
        id: 'local:claude:synced',
        name: 'Synced Skill',
        slug: 'synced',
        description: 'Synced',
        rootId: 'claude',
        rootLabel: 'Claude',
        dirPath: '/tmp/synced',
        entryFilePath: '/tmp/synced/SKILL.md',
        entryFileName: 'SKILL.md',
        contentHash: 'hash-same',
        isManaged: true,
        files: ['SKILL.md'],
        meta: {
          source_repo: 'acme/skills',
          source_path: '.claude/skills/synced',
          remote_sha: 'sha-1',
          content_hash: 'hash-same',
        },
        updatedAt: '2026-01-01T00:00:00Z',
      },
      {
        id: 'local:claude:outdated',
        name: 'Outdated Skill',
        slug: 'outdated',
        description: 'Outdated',
        rootId: 'claude',
        rootLabel: 'Claude',
        dirPath: '/tmp/outdated',
        entryFilePath: '/tmp/outdated/SKILL.md',
        entryFileName: 'SKILL.md',
        contentHash: 'hash-1',
        isManaged: true,
        files: ['SKILL.md'],
        meta: {
          source_repo: 'acme/skills',
          source_path: '.claude/skills/outdated',
          remote_sha: 'sha-old',
          content_hash: 'hash-1',
        },
        updatedAt: '2026-01-01T00:00:00Z',
      },
      {
        id: 'local:claude:modified',
        name: 'Modified Skill',
        slug: 'modified',
        description: 'Modified',
        rootId: 'claude',
        rootLabel: 'Claude',
        dirPath: '/tmp/modified',
        entryFilePath: '/tmp/modified/SKILL.md',
        entryFileName: 'SKILL.md',
        contentHash: 'hash-edited-locally',
        isManaged: true,
        files: ['SKILL.md'],
        meta: {
          source_repo: 'acme/skills',
          source_path: '.claude/skills/modified',
          remote_sha: 'sha-1',
          content_hash: 'hash-original',
        },
        updatedAt: '2026-01-01T00:00:00Z',
      },
      {
        id: 'local:codex:local-only',
        name: 'Local Only',
        slug: 'local-only',
        description: 'Only on disk',
        rootId: 'codex',
        rootLabel: 'Codex',
        dirPath: '/tmp/local-only',
        entryFilePath: '/tmp/local-only/SKILL.md',
        entryFileName: 'SKILL.md',
        contentHash: 'hash-local',
        isManaged: false,
        files: ['SKILL.md'],
        meta: null,
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];

    const remoteSkills: RemoteDiscoveredSkill[] = [
      {
        id: 'remote:acme/skills:.claude/skills/synced',
        name: 'Synced Skill',
        slug: 'synced',
        description: 'Synced remote',
        repoFullName: 'acme/skills',
        repoHtmlUrl: 'https://github.com/acme/skills',
        defaultBranch: 'main',
        commitSha: 'sha-1',
        kind: 'claude_skill',
        rootPath: '.claude/skills/synced',
        entryPath: '.claude/skills/synced/SKILL.md',
        files: [],
      },
      {
        id: 'remote:acme/skills:.claude/skills/outdated',
        name: 'Outdated Skill',
        slug: 'outdated',
        description: 'Newer remote',
        repoFullName: 'acme/skills',
        repoHtmlUrl: 'https://github.com/acme/skills',
        defaultBranch: 'main',
        commitSha: 'sha-new',
        kind: 'claude_skill',
        rootPath: '.claude/skills/outdated',
        entryPath: '.claude/skills/outdated/SKILL.md',
        files: [],
      },
      {
        id: 'remote:acme/skills:.claude/skills/modified',
        name: 'Modified Skill',
        slug: 'modified',
        description: 'Remote',
        repoFullName: 'acme/skills',
        repoHtmlUrl: 'https://github.com/acme/skills',
        defaultBranch: 'main',
        commitSha: 'sha-1',
        kind: 'claude_skill',
        rootPath: '.claude/skills/modified',
        entryPath: '.claude/skills/modified/SKILL.md',
        files: [],
      },
      {
        id: 'remote:acme/skills:.claude/skills/remote-only',
        name: 'Remote Only',
        slug: 'remote-only',
        description: 'Not installed locally',
        repoFullName: 'acme/skills',
        repoHtmlUrl: 'https://github.com/acme/skills',
        defaultBranch: 'main',
        commitSha: 'sha-r',
        kind: 'claude_skill',
        rootPath: '.claude/skills/remote-only',
        entryPath: '.claude/skills/remote-only/SKILL.md',
        files: [],
      },
    ];

    const reconciled = reconcileSkills(localSkills, remoteSkills, {
      'remote:acme/skills:.claude/skills/synced': {
        skillId: 'remote:acme/skills:.claude/skills/synced',
        description: '中文 AI 摘要',
        tags: ['代码审查', 'Git'],
        language: 'zh',
        analyzedAt: '2026-01-02T00:00:00Z',
      },
    });

    const bySlug = new Map(reconciled.map((item) => [item.slug, item]));
    expect(bySlug.get('synced')?.status).toBe('synced');
    expect(bySlug.get('synced')?.description).toBe('中文 AI 摘要');
    expect(bySlug.get('outdated')?.status).toBe('update_available');
    expect(bySlug.get('modified')?.status).toBe('local_modified');
    expect(bySlug.get('local-only')?.status).toBe('local_only');
    expect(bySlug.get('remote-only')?.status).toBe('remote_only');

    const tags = collectAvailableSkillTags(reconciled);
    expect(tags.map((t) => t.tag)).toContain('代码审查');

    const filtered = filterUnifiedSkills(reconciled, {
      status: 'all',
      tag: '代码审查',
      query: '',
    });
    expect(filtered).toHaveLength(1);
    expect(filtered[0].slug).toBe('synced');
  });

  it('matches source_repo skills only within the same repository and never falls back across repos', () => {
    const localSkills: LocalDiscoveredSkill[] = [
      {
        id: 'local:review',
        name: 'Review',
        slug: 'review',
        description: '',
        rootId: 'claude',
        rootLabel: 'Claude',
        dirPath: '/tmp/review',
        entryFilePath: '/tmp/review/SKILL.md',
        entryFileName: 'SKILL.md',
        contentHash: 'hash-1',
        isManaged: true,
        files: ['SKILL.md'],
        meta: {
          source_repo: 'acme/skills',
          source_path: '.claude/skills/review',
          remote_sha: 'sha-1',
          content_hash: 'hash-1',
        },
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];
    const remoteSkills: RemoteDiscoveredSkill[] = [
      {
        id: 'remote:other/skills:.claude/skills/review',
        name: 'Review',
        slug: 'review',
        description: 'Same slug, different repo',
        repoFullName: 'other/skills',
        repoHtmlUrl: 'https://github.com/other/skills',
        defaultBranch: 'main',
        commitSha: 'sha-2',
        kind: 'claude_skill',
        rootPath: '.claude/skills/review',
        entryPath: '.claude/skills/review/SKILL.md',
        files: [],
      },
    ];

    const reconciled = reconcileSkills(localSkills, remoteSkills);
    expect(reconciled.find((item) => item.local)?.status).toBe('local_only');
    expect(reconciled.find((item) => item.remote)?.status).toBe('remote_only');
  });

  it('allows same-repo slug matching when source_path is stale', () => {
    const localSkills: LocalDiscoveredSkill[] = [
      {
        id: 'local:review',
        name: 'Review',
        slug: 'review',
        description: '',
        rootId: 'claude',
        rootLabel: 'Claude',
        dirPath: '/tmp/review',
        entryFilePath: '/tmp/review/SKILL.md',
        entryFileName: 'SKILL.md',
        contentHash: 'hash-1',
        isManaged: true,
        files: ['SKILL.md'],
        meta: {
          source_repo: 'acme/skills',
          source_path: '.claude/skills/old-location',
          remote_sha: 'sha-old',
          content_hash: 'hash-1',
        },
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];
    const remoteSkills: RemoteDiscoveredSkill[] = [
      {
        id: 'remote:acme/skills:.claude/skills/review',
        name: 'Review',
        slug: 'review',
        description: 'Moved within repo',
        repoFullName: 'acme/skills',
        repoHtmlUrl: 'https://github.com/acme/skills',
        defaultBranch: 'main',
        commitSha: 'sha-new',
        kind: 'claude_skill',
        rootPath: '.claude/skills/review',
        entryPath: '.claude/skills/review/SKILL.md',
        files: [],
      },
    ];

    const reconciled = reconcileSkills(localSkills, remoteSkills);
    expect(reconciled).toHaveLength(1);
    expect(reconciled[0].status).toBe('update_available');
    expect(reconciled[0].remote?.id).toBe('remote:acme/skills:.claude/skills/review');
  });

  it('matches no-source_repo local skills by slug only when the slug is unique remotely', () => {
    const createLocal = (id: string, slug: string): LocalDiscoveredSkill => ({
      id,
      name: slug,
      slug,
      description: '',
      rootId: 'claude',
      rootLabel: 'Claude',
      dirPath: `/tmp/${slug}`,
      entryFilePath: `/tmp/${slug}/SKILL.md`,
      entryFileName: 'SKILL.md',
      contentHash: 'hash-local',
      isManaged: false,
      files: ['SKILL.md'],
      meta: null,
      updatedAt: '2026-01-01T00:00:00Z',
    });
    const createRemote = (repo: string, slug: string): RemoteDiscoveredSkill => ({
      id: `remote:${repo}:${slug}`,
      name: slug,
      slug,
      description: '',
      repoFullName: repo,
      repoHtmlUrl: `https://github.com/${repo}`,
      defaultBranch: 'main',
      commitSha: 'sha-1',
      kind: 'claude_skill',
      rootPath: `.claude/skills/${slug}`,
      entryPath: `.claude/skills/${slug}/SKILL.md`,
      files: [],
    });

    const unique = reconcileSkills(
      [createLocal('local:unique', 'unique-skill')],
      [createRemote('acme/skills', 'unique-skill')],
    );
    expect(unique).toHaveLength(1);
    expect(unique[0].status).toBe('synced');

    const ambiguous = reconcileSkills(
      [createLocal('local:duplicate', 'duplicate-skill')],
      [
        createRemote('acme/skills', 'duplicate-skill'),
        createRemote('other/skills', 'duplicate-skill'),
      ],
    );
    expect(ambiguous.find((item) => item.local)?.status).toBe('local_only');
    expect(ambiguous.filter((item) => item.remote)).toHaveLength(2);
  });

  it('treats remote_sha changes as update_available and content_hash changes as local_modified', () => {
    const localBase: LocalDiscoveredSkill = {
      id: 'local:review',
      name: 'Review',
      slug: 'review',
      description: '',
      rootId: 'claude',
      rootLabel: 'Claude',
      dirPath: '/tmp/review',
      entryFilePath: '/tmp/review/SKILL.md',
      entryFileName: 'SKILL.md',
      contentHash: 'hash-base',
      isManaged: true,
      files: ['SKILL.md'],
      meta: {
        source_repo: 'acme/skills',
        source_path: '.claude/skills/review',
        remote_sha: 'sha-1',
        content_hash: 'hash-base',
      },
      updatedAt: '2026-01-01T00:00:00Z',
    };
    const remote: RemoteDiscoveredSkill = {
      id: 'remote:acme/skills:.claude/skills/review',
      name: 'Review',
      slug: 'review',
      description: '',
      repoFullName: 'acme/skills',
      repoHtmlUrl: 'https://github.com/acme/skills',
      defaultBranch: 'main',
      commitSha: 'sha-2',
      kind: 'claude_skill',
      rootPath: '.claude/skills/review',
      entryPath: '.claude/skills/review/SKILL.md',
      files: [],
    };

    expect(reconcileSkills([localBase], [remote])[0].status).toBe('update_available');
    expect(
      reconcileSkills([{ ...localBase, contentHash: 'hash-edited' }], [remote])[0].status,
    ).toBe('local_modified');
  });

  it('computes line diffs between local and remote content', () => {
    const diff = computeSkillLineDiff('line1\nold\nline3', 'line1\nnew\nline3');
    expect(diff.some((l) => l.type === 'remove' && l.text === 'old')).toBe(true);
    expect(diff.some((l) => l.type === 'add' && l.text === 'new')).toBe(true);
  });

  it('computes exact Git Blob SHA-1 matching git hash-object for ASCII and UTF-8 content', () => {
    // git printf "hello world\n" | git hash-object --stdin => 3b18e512dba79e4c8300dd08aeb37f8e728b8dad
    expect(computeGitBlobSha1('hello world\n')).toBe('3b18e512dba79e4c8300dd08aeb37f8e728b8dad');
    // Multi-byte UTF-8 content produces stable 40-char lowercase hex SHA-1
    const zhSha = computeGitBlobSha1('# 技能说明\n');
    expect(zhSha).toMatch(/^[0-9a-f]{40}$/);
  });

  it('detects update_available for unmanaged local skills via Git Blob SHA-1 comparison', () => {
    const v1Content = '# Unmanaged Skill v1\n';
    const v2Content = '# Unmanaged Skill v2\n';
    const v1Sha = computeGitBlobSha1(v1Content);
    const v2Sha = computeGitBlobSha1(v2Content);

    const local: LocalDiscoveredSkill = {
      id: 'local:unmanaged',
      name: 'Unmanaged Skill',
      slug: 'unmanaged-skill',
      description: '',
      rootId: 'claude',
      rootLabel: 'Claude',
      dirPath: '/tmp/unmanaged-skill',
      entryFilePath: '/tmp/unmanaged-skill/SKILL.md',
      entryFileName: 'SKILL.md',
      contentHash: 'hash-v1',
      content: v1Content,
      isManaged: false,
      files: ['SKILL.md'],
      meta: null,
      updatedAt: '2026-01-01T00:00:00Z',
    };

    const makeRemote = (entrySha: string): RemoteDiscoveredSkill => ({
      id: 'remote:acme/skills:.claude/skills/unmanaged-skill',
      name: 'Unmanaged Skill',
      slug: 'unmanaged-skill',
      description: '',
      repoFullName: 'acme/skills',
      repoHtmlUrl: 'https://github.com/acme/skills',
      defaultBranch: 'main',
      commitSha: 'commit-1',
      kind: 'claude_skill',
      rootPath: '.claude/skills/unmanaged-skill',
      entryPath: '.claude/skills/unmanaged-skill/SKILL.md',
      files: [
        {
          path: '.claude/skills/unmanaged-skill/SKILL.md',
          relativePath: 'SKILL.md',
          sha: entrySha,
        },
      ],
    });

    // Matching blob SHA-1 => synced
    expect(reconcileSkills([local], [makeRemote(v1Sha)])[0].status).toBe('synced');
    // Different blob SHA-1 => update_available
    expect(reconcileSkills([local], [makeRemote(v2Sha)])[0].status).toBe('update_available');

    // Unmanaged local skill with frontmatter source_repo (no remote_sha) also uses SHA-1 comparison
    const localWithSourceRepo: LocalDiscoveredSkill = {
      ...local,
      meta: { source_repo: 'acme/skills' },
    };
    expect(reconcileSkills([localWithSourceRepo], [makeRemote(v2Sha)])[0].status).toBe(
      'update_available',
    );
  });

  it('matches TextEncoder byte semantics for lone UTF-16 surrogates in Git Blob SHA-1', () => {
    const expectedLoneHigh = computeGitBlobSha1('prefix \uFFFD suffix');
    const expectedLoneLow = computeGitBlobSha1('low \uFFFD end');
    const expectedEmoji = computeGitBlobSha1('emoji 🚀');
    expect(computeGitBlobSha1('prefix \uD800 suffix')).toBe(expectedLoneHigh);
    expect(computeGitBlobSha1('low \uDC00 end')).toBe(expectedLoneLow);

    // Exercise the manual UTF-8 fallback used when TextEncoder is unavailable
    const originalTextEncoder = globalThis.TextEncoder;
    try {
      // @ts-expect-error simulate environments without TextEncoder
      globalThis.TextEncoder = undefined;
      expect(computeGitBlobSha1('prefix \uD800 suffix')).toBe(expectedLoneHigh);
      expect(computeGitBlobSha1('low \uDC00 end')).toBe(expectedLoneLow);
      expect(computeGitBlobSha1('emoji 🚀')).toBe(expectedEmoji);
    } finally {
      globalThis.TextEncoder = originalTextEncoder;
    }
  });

  it('keeps duplicate local skills matching the same remote under unique IDs', () => {
    const remote: RemoteDiscoveredSkill = {
      id: 'remote:acme/skills:.claude/skills/review',
      name: 'Review',
      slug: 'review',
      description: 'Remote review skill',
      repoFullName: 'acme/skills',
      repoHtmlUrl: 'https://github.com/acme/skills',
      defaultBranch: 'main',
      commitSha: 'commit-1',
      kind: 'claude_skill',
      rootPath: '.claude/skills/review',
      entryPath: '.claude/skills/review/SKILL.md',
      files: [],
    };
    const baseLocal: LocalDiscoveredSkill = {
      id: 'local:claude:review',
      name: 'Review',
      slug: 'review',
      description: '',
      rootId: 'claude',
      rootLabel: 'Claude',
      dirPath: '/tmp/claude/review',
      entryFilePath: '/tmp/claude/review/SKILL.md',
      entryFileName: 'SKILL.md',
      contentHash: 'hash-a',
      content: '# Review',
      isManaged: false,
      files: ['SKILL.md'],
      meta: { source_repo: 'acme/skills', source_path: '.claude/skills/review' },
      updatedAt: '2026-01-01T00:00:00Z',
    };
    const secondLocal: LocalDiscoveredSkill = {
      ...baseLocal,
      id: 'local:codex:review',
      rootId: 'codex',
      rootLabel: 'Codex',
      dirPath: '/tmp/codex/review',
      entryFilePath: '/tmp/codex/review/SKILL.md',
    };

    const analysis = {
      skillId: remote.id,
      description: 'AI summary',
      tags: ['Review'],
      language: 'en',
      analyzedAt: '2026-01-01T00:00:00Z',
    };
    const unified = reconcileSkills([baseLocal, secondLocal], [remote], {
      [remote.id]: analysis,
    });

    expect(unified).toHaveLength(2);
    const ids = unified.map((item) => item.id);
    expect(new Set(ids).size).toBe(2);
    expect(ids[0]).toBe(remote.id);
    expect(ids[1]).toContain('::');
    expect(unified.every((item) => item.aiAnalysis?.description === 'AI summary')).toBe(true);
  });
});
