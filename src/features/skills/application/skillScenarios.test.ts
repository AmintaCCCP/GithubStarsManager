import { describe, expect, it } from 'vitest';
import {
  buildDefaultHeuristicScenarios,
  computeContextBudget,
  normalizeSkillTags,
  parseScenarioClassificationResponse,
  pickCardTags,
  searchSkillsByIntent,
} from './skillScenarios';
import type { UnifiedSkillItem } from '../../../types/aiSkills';

function makeSkill(
  overrides: Partial<UnifiedSkillItem> & { id: string; name: string },
): UnifiedSkillItem {
  return {
    slug: overrides.name.toLowerCase().replace(/\s+/g, '-'),
    description: '',
    status: 'local_only',
    ...overrides,
  };
}

describe('skillScenarios', () => {
  it('normalizes tags case-insensitively and limits card tags to 3', () => {
    const items: UnifiedSkillItem[] = [
      makeSkill({
        id: '1',
        name: 'Skill A',
        aiAnalysis: {
          skillId: '1',
          description: 'A',
          tags: ['#React', 'react', 'Testing', 'Security', 'Git'],
          language: 'en',
          analyzedAt: '2026-01-01T00:00:00Z',
        },
      }),
      makeSkill({
        id: '2',
        name: 'Skill B',
        aiAnalysis: {
          skillId: '2',
          description: 'B',
          tags: ['REACT', 'CI'],
          language: 'en',
          analyzedAt: '2026-01-01T00:00:00Z',
        },
      }),
    ];

    const normalized = normalizeSkillTags(items);
    expect(normalized[0]).toEqual({ tag: 'React', count: 2 });
    expect(pickCardTags(items[0].aiAnalysis?.tags, 3)).toEqual(['React', 'Testing', 'Security']);
  });

  it('computes active/total local skills and context savings percentage', () => {
    const items: UnifiedSkillItem[] = [
      makeSkill({
        id: 'a',
        name: 'Active Skill',
        local: {
          id: 'a',
          name: 'Active Skill',
          slug: 'active',
          description: '',
          rootId: 'claude',
          rootLabel: 'Claude',
          dirPath: '/tmp/a',
          entryFilePath: '/tmp/a/SKILL.md',
          entryFileName: 'SKILL.md',
          contentHash: 'h1',
          content: 'a'.repeat(3200),
          isManaged: false,
          enabled: true,
          files: ['SKILL.md'],
          updatedAt: '2026-01-01T00:00:00Z',
        },
      }),
      makeSkill({
        id: 'b',
        name: 'Disabled Skill',
        local: {
          id: 'b',
          name: 'Disabled Skill',
          slug: 'disabled',
          description: '',
          rootId: 'claude',
          rootLabel: 'Claude',
          dirPath: '/tmp/b',
          entryFilePath: '/tmp/b/SKILL.md',
          entryFileName: 'SKILL.md',
          contentHash: 'h2',
          content: 'b'.repeat(3200),
          isManaged: false,
          enabled: false,
          files: ['SKILL.md'],
          updatedAt: '2026-01-01T00:00:00Z',
        },
      }),
    ];

    const budget = computeContextBudget(items);
    expect(budget.activeCount).toBe(1);
    expect(budget.totalCount).toBe(2);
    expect(budget.savedPercent).toBe(50);
  });

  it('recalls English skills from Chinese natural language task intent', () => {
    const items: UnifiedSkillItem[] = [
      makeSkill({
        id: 'sec',
        name: 'PR Security Auditor',
        slug: 'pr-security-auditor',
        description: 'Audits pull requests for security vulnerabilities and auth bugs',
      }),
      makeSkill({
        id: 'react',
        name: 'React Perf Optimizer',
        slug: 'react-perf',
        description: 'Profiles React rendering performance and CSS layout',
      }),
      makeSkill({
        id: 'docker',
        name: 'Docker Deployer',
        slug: 'docker-deploy',
        description: 'Builds container images for production release',
      }),
    ];

    const results = searchSkillsByIntent(items, '帮我审查 PR 安全漏洞或优化 React 性能');
    const ids = results.map((r) => r.id);
    expect(ids).toContain('sec');
    expect(ids).toContain('react');
    expect(ids).not.toContain('docker');
  });

  it('clusters skills into heuristic scenarios and parses AI scenario JSON safely', () => {
    const items: UnifiedSkillItem[] = [
      makeSkill({ id: 's1', name: 'React UI Helper', description: 'Tailwind CSS frontend' }),
      makeSkill({ id: 's2', name: 'Security Reviewer', description: 'PR vulnerability audit' }),
    ];

    const heuristic = buildDefaultHeuristicScenarios(items);
    expect(heuristic.length).toBeGreaterThanOrEqual(2);
    expect(heuristic.some((s) => s.name === 'Frontend & UI')).toBe(true);

    const heuristicZh = buildDefaultHeuristicScenarios(items, undefined, 'zh');
    expect(heuristicZh.some((s) => s.name === '前端与界面')).toBe(true);
    expect(heuristicZh.some((s) => s.name === '代码审查与安全')).toBe(true);

    const aiParsed = parseScenarioClassificationResponse(
      JSON.stringify({
        scenarios: [{ name: '前端开发', skillIds: ['s1', 'unknown-id'] }],
      }),
      items,
    );
    expect(aiParsed).toHaveLength(1);
    expect(aiParsed[0].name).toBe('前端开发');
    expect(aiParsed[0].skillIds).toEqual(['s1']);
  });

  it('uses word boundaries for short heuristic keywords so "cider" does not match CI', () => {
    const cider = makeSkill({
      id: 'cider',
      name: 'Cider Helper',
      description: 'Cider recipes and cloud notes',
    });
    const scenarios = buildDefaultHeuristicScenarios([cider]);
    expect(scenarios.some((s) => s.id === 'scenario-ci-release')).toBe(false);
    expect(scenarios[0].id).toBe('scenario-general');

    const deploy = makeSkill({
      id: 'deploy',
      name: 'CI Deployer',
      description: 'Runs CI and deployment workflows',
    });
    const deployScenarios = buildDefaultHeuristicScenarios([deploy]);
    expect(deployScenarios.some((s) => s.id === 'scenario-ci-release')).toBe(true);
  });
});
