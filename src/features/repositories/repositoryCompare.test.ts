import { describe, expect, it } from 'vitest';
import type { Repository } from '../../types';
import {
  buildCompareMarkdownReport,
  buildRepositoryCompareColumns,
  isCompareCountValid,
} from './application/repositoryCompare';
import { mergeRepositoriesPreservingLocalMetadata } from '../../utils/repositoryMerge';
import { isRepoCustomized } from '../../utils/repoUtils';
import { performBasicTextSearch } from '../../utils/repoSearch';
import { buildEmbeddingText } from '../../services/vectorSearchService';
import { buildCrossEncoderDocument } from '../../services/crossEncoderReranker';

function makeRepo(overrides: Partial<Repository> = {}): Repository {
  return {
    id: 101,
    name: 'star-router',
    full_name: 'acme/star-router',
    description: 'Fast router library',
    html_url: 'https://github.com/acme/star-router',
    stargazers_count: 1200,
    forks: 140,
    forks_count: 140,
    language: 'TypeScript',
    topics: ['router', 'web'],
    created_at: '2024-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    pushed_at: '2026-12-01T00:00:00Z',
    archived: false,
    license: 'MIT',
    owner: {
      login: 'acme',
      avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4',
    },
    ...overrides,
  };
}

describe('Feature 1: Notes, Alias & Side-by-Side Comparison', () => {
  it('validates comparison repository count strictly within 2..5', () => {
    expect(isCompareCountValid(0)).toBe(false);
    expect(isCompareCountValid(1)).toBe(false);
    expect(isCompareCountValid(2)).toBe(true);
    expect(isCompareCountValid(5)).toBe(true);
    expect(isCompareCountValid(6)).toBe(false);
  });

  it('preserves custom_alias and custom_notes independently during GitHub sync merge', () => {
    const existing = makeRepo({
      custom_alias: '主力路由库',
      custom_notes: '## 选型备注\n- 零依赖\n- 适合 SSR',
      custom_description: 'Custom desc',
      ai_summary: 'AI summary',
    });
    const incoming = makeRepo({
      stargazers_count: 1500,
      description: 'Updated upstream description',
    });

    const [merged] = mergeRepositoriesPreservingLocalMetadata([incoming], [existing]);
    expect(merged.stargazers_count).toBe(1500);
    expect(merged.custom_alias).toBe('主力路由库');
    expect(merged.custom_notes).toBe('## 选型备注\n- 零依赖\n- 适合 SSR');
    expect(merged.custom_description).toBe('Custom desc');
    expect(merged.ai_summary).toBe('AI summary');
  });

  it('counts custom_alias and custom_notes in isRepoCustomized and indexes them in search & embeddings', () => {
    const plain = makeRepo();
    expect(isRepoCustomized(plain, [])).toBe(false);

    const withAlias = makeRepo({ custom_alias: '自托管网关' });
    expect(isRepoCustomized(withAlias, [])).toBe(true);

    const withNotes = makeRepo({ custom_notes: '支持 docker compose 一键部署' });
    expect(isRepoCustomized(withNotes, [])).toBe(true);

    expect(performBasicTextSearch([withAlias, plain], '自托管网关').map((r) => r.id)).toEqual([
      withAlias.id,
    ]);
    expect(performBasicTextSearch([withNotes, plain], 'docker compose').map((r) => r.id)).toEqual([
      withNotes.id,
    ]);

    const embeddingText = buildEmbeddingText(
      makeRepo({ custom_alias: 'EdgeProxy', custom_notes: 'zero-copy streaming' }),
    );
    expect(embeddingText).toContain('EdgeProxy');
    expect(embeddingText).toContain('zero-copy streaming');

    const rerankDoc = buildCrossEncoderDocument(
      makeRepo({ custom_alias: 'EdgeProxy', custom_notes: 'zero-copy streaming' }),
    );
    expect(rerankDoc).toContain('EdgeProxy');
    expect(rerankDoc).toContain('zero-copy streaming');
  });

  it('builds comparison columns with objective health facts and exports a Markdown report', () => {
    const now = new Date('2026-12-25T00:00:00Z').getTime();
    const repoA = makeRepo({
      id: 1,
      name: 'alpha',
      full_name: 'org/alpha',
      custom_alias: '首选方案',
      custom_notes: '支持插件系统',
      ai_summary: 'Lightweight TypeScript framework',
      pushed_at: '2026-12-10T00:00:00Z',
    });
    const repoB = makeRepo({
      id: 2,
      name: 'beta',
      full_name: 'org/beta',
      archived: true,
      license: null,
      pushed_at: '2024-01-01T00:00:00Z',
      ai_summary: 'Legacy tool',
    });

    const columns = buildRepositoryCompareColumns([repoA, repoB], [], now);
    expect(columns).toHaveLength(2);
    expect(columns[0].alias).toBe('首选方案');
    expect(columns[0].healthFacts).toEqual({
      activity: 'active',
      license: 'declared',
      archive: 'active',
    });
    expect(columns[1].healthFacts).toEqual({
      activity: 'inactive',
      license: 'missing',
      archive: 'archived',
    });

    const markdown = buildCompareMarkdownReport(
      columns,
      [
        {
          id: 'turn-1',
          role: 'assistant',
          content: 'Recommend **org/alpha** for active maintenance.',
          createdAt: '2026-12-25T00:00:00Z',
        },
      ],
      {
        title: 'Repository Comparison Report',
        dimension: 'Dimension',
        alias: 'Alias',
        language: 'Language',
        starsForks: 'Stars / Forks',
        lastPushed: 'Last pushed',
        license: 'License',
        healthFacts: 'Objective health facts',
        aiSummary: 'AI summary',
        notes: 'Personal notes',
        aiConclusion: 'AI Selection Conclusion',
        none: '—',
        formatHealthFacts: (facts) => `${facts.activity}/${facts.license}/${facts.archive}`,
        formatDate: (iso) => iso?.slice(0, 10) ?? '—',
      },
    );

    expect(markdown).toContain('# Repository Comparison Report');
    expect(markdown).toContain('org/alpha');
    expect(markdown).toContain('首选方案');
    expect(markdown).toContain('支持插件系统');
    expect(markdown).toContain('Recommend **org/alpha**');
  });

  it('escapes backslashes and pipes in markdown table cells', () => {
    const repoA = makeRepo({
      id: 1,
      full_name: 'org/one',
      name: 'one',
      custom_alias: 'a\\b|c',
      custom_notes: 'escape \\| sequence\nline2',
    });
    const repoB = makeRepo({ id: 2, full_name: 'org/two', name: 'two' });
    const columns = buildRepositoryCompareColumns([repoA, repoB], [], Date.now());
    const markdown = buildCompareMarkdownReport(columns, [], {
      title: 'Compare',
      dimension: 'Dimension',
      alias: 'Alias',
      language: 'Language',
      starsForks: 'Stars / Forks',
      lastPushed: 'Last pushed',
      license: 'License',
      healthFacts: 'Health',
      aiSummary: 'Summary',
      notes: 'Notes',
      aiConclusion: 'AI',
      none: '—',
      formatHealthFacts: () => 'ok',
      formatDate: () => '2026-01-01',
    });

    expect(markdown).toContain('a\\\\b\\|c');
    expect(markdown).toContain('escape \\\\\\| sequence line2');
  });
});
