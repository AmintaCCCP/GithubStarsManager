import { describe, expect, it } from 'vitest';
import {
  collectAvailableSkillTags,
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

  it('computes line diffs between local and remote content', () => {
    const diff = computeSkillLineDiff('line1\nold\nline3', 'line1\nnew\nline3');
    expect(diff.some((l) => l.type === 'remove' && l.text === 'old')).toBe(true);
    expect(diff.some((l) => l.type === 'add' && l.text === 'new')).toBe(true);
  });
});
