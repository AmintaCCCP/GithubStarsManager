import { describe, expect, it } from 'vitest';
import {
  cleanAiAnalysesCache,
  cleanBatchCheckpoint,
  cleanRemoteSkillsCache,
  cleanScenariosCache,
  isValidCachedRemoteSkill,
} from './skillsCleanup';
import { isJunkSkillPath, validateSkillFrontmatter } from './skillsEngine';
import type { RemoteDiscoveredSkill, SkillAiAnalysis } from '../../../types/aiSkills';
import type { SkillScenario } from './skillScenarios';

function makeRemote(overrides: Partial<RemoteDiscoveredSkill> = {}): RemoteDiscoveredSkill {
  return {
    id: 'remote:acme/skills:.claude/skills/code-review',
    name: 'Code Review',
    slug: 'code-review',
    description: 'Reviews pull requests for quality and bugs',
    repoFullName: 'acme/skills',
    repoHtmlUrl: 'https://github.com/acme/skills',
    defaultBranch: 'main',
    commitSha: 'sha-1',
    kind: 'claude_skill',
    rootPath: '.claude/skills/code-review',
    entryPath: '.claude/skills/code-review/SKILL.md',
    files: [{ path: '.claude/skills/code-review/SKILL.md', relativePath: 'SKILL.md' }],
    ...overrides,
  };
}

describe('skillsCleanup & junk filtering', () => {
  it('flags version directories, fixtures, tests, build dirs, and non-whitelisted hidden dirs as junk', () => {
    expect(isJunkSkillPath('skills/1.0.0/SKILL.md')).toBe(true);
    expect(isJunkSkillPath('skills/v2.3.4/SKILL.md')).toBe(true);
    expect(isJunkSkillPath('packages/app/__fixtures__/demo/SKILL.md')).toBe(true);
    expect(isJunkSkillPath('testdata/sample/SKILL.md')).toBe(true);
    expect(isJunkSkillPath('node_modules/pkg/SKILL.md')).toBe(true);
    expect(isJunkSkillPath('.github/workflows/SKILL.md')).toBe(true);
    expect(isJunkSkillPath('.vscode/SKILL.md')).toBe(true);

    // Valid whitelisted hidden roots & regular skill paths
    expect(isJunkSkillPath('.claude/skills/code-review/SKILL.md')).toBe(false);
    expect(isJunkSkillPath('.codex/skills/refactor/SKILL.md')).toBe(false);
    expect(isJunkSkillPath('.cursor/rules/style.mdc')).toBe(false);
    expect(isJunkSkillPath('.agents/skills/helper/SKILL.md')).toBe(false);
    expect(isJunkSkillPath('skills/code-review/SKILL.md')).toBe(false);
  });

  it('validates frontmatter requiring non-empty non-placeholder name and description', () => {
    expect(
      validateSkillFrontmatter('---\nname: Real Skill\ndescription: Does real work\n---\n# Body')
        .valid,
    ).toBe(true);
    expect(validateSkillFrontmatter('---\nname: TODO\ndescription: Real desc\n---\n').valid).toBe(
      false,
    );
    expect(validateSkillFrontmatter('---\nname: Real Skill\ndescription: ...\n---\n').valid).toBe(
      false,
    );
    expect(validateSkillFrontmatter('# No frontmatter at all').valid).toBe(false);
  });

  it('cleans invalid cached remote skills, orphan AI analyses, broken scenarios, and batch checkpoints', () => {
    const valid = makeRemote();
    const junkVersion = makeRemote({
      id: 'remote:acme/skills:1.0.0',
      slug: '1.0.0',
      rootPath: '1.0.0',
      entryPath: '1.0.0/SKILL.md',
    });
    const junkFixture = makeRemote({
      id: 'remote:acme/skills:__fixtures__/demo',
      rootPath: '__fixtures__/demo',
      entryPath: '__fixtures__/demo/SKILL.md',
    });
    const emptyDesc = makeRemote({
      id: 'remote:acme/skills:skills/empty',
      slug: 'empty',
      description: 'TODO',
      rootPath: 'skills/empty',
      entryPath: 'skills/empty/SKILL.md',
    });

    expect(isValidCachedRemoteSkill(valid)).toBe(true);
    expect(isValidCachedRemoteSkill(junkVersion)).toBe(false);

    const remoteRes = cleanRemoteSkillsCache([valid, junkVersion, junkFixture, emptyDesc]);
    expect(remoteRes.cleaned).toHaveLength(1);
    expect(remoteRes.removedCount).toBe(3);

    const analyses: Record<string, SkillAiAnalysis> = {
      [valid.id]: {
        skillId: valid.id,
        description: 'Valid summary',
        tags: ['Review'],
        language: 'zh',
        analyzedAt: '2026-01-01T00:00:00Z',
      },
      [junkVersion.id]: {
        skillId: junkVersion.id,
        description: 'Orphan',
        tags: [],
        language: 'zh',
        analyzedAt: '2026-01-01T00:00:00Z',
      },
    };
    const validIdSet = new Set([valid.id]);
    const aiRes = cleanAiAnalysesCache(analyses, validIdSet);
    expect(Object.keys(aiRes.cleaned)).toEqual([valid.id]);
    expect(aiRes.removedCount).toBe(1);

    const scenarios: SkillScenario[] = [
      {
        id: 'sc-1',
        name: 'Dev',
        description: '',
        skillIds: [valid.id, junkVersion.id],
        enabled: true,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];
    const scRes = cleanScenariosCache(scenarios, validIdSet);
    expect(scRes.cleaned[0].skillIds).toEqual([valid.id]);
    expect(scRes.removedRefs).toBe(1);

    const bpRes = cleanBatchCheckpoint(
      {
        pendingIds: [valid.id, junkVersion.id],
        failedIds: [junkFixture.id],
        total: 2,
        completed: 0,
        language: 'zh',
      },
      validIdSet,
    );
    expect(bpRes.cleaned?.pendingIds).toEqual([valid.id]);
    expect(bpRes.cleaned?.failedIds).toEqual([]);
    expect(bpRes.removedCount).toBe(2);
  });
});
