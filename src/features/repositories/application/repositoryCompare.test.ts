import { describe, expect, it } from 'vitest';
import {
  buildCompareMarkdownReport,
  buildComparePromptContext,
  buildRepositoryCompareColumns,
  filterValidCompareHistoryTurns,
  type CompareChatTurn,
} from './repositoryCompare';
import type { Repository } from '../../../types';

const makeRepo = (id: number, fullName: string, notes?: string): Repository => ({
  id,
  name: fullName.split('/')[1] || fullName,
  full_name: fullName,
  description: `Description for ${fullName}`,
  html_url: `https://github.com/${fullName}`,
  stargazers_count: 500 * id,
  forks_count: 50 * id,
  forks: 50 * id,
  language: 'TypeScript',
  topics: [],
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  pushed_at: '2026-01-01T00:00:00Z',
  owner: { login: fullName.split('/')[0] || 'org', avatar_url: 'https://example.com/a.png' },
  custom_notes: notes,
});

describe('repositoryCompare', () => {
  it('omits personal notes from buildComparePromptContext when excludePersonalNotes is true', () => {
    const columns = buildRepositoryCompareColumns([
      makeRepo(1, 'org/alpha', 'SENSITIVE_PERSONAL_NOTE'),
      makeRepo(2, 'org/beta'),
    ]);

    expect(buildComparePromptContext(columns)).toContain('SENSITIVE_PERSONAL_NOTE');
    expect(buildComparePromptContext(columns, { excludePersonalNotes: true })).not.toContain(
      'SENSITIVE_PERSONAL_NOTE',
    );
  });

  it('excludes failed turns and their paired user questions from valid history and markdown report', () => {
    const columns = buildRepositoryCompareColumns([
      makeRepo(1, 'org/alpha'),
      makeRepo(2, 'org/beta'),
    ]);
    const turns: CompareChatTurn[] = [
      {
        id: 'a1',
        role: 'assistant',
        content: 'Initial summary',
        createdAt: '2026-01-01T00:00:00Z',
        kind: 'summary',
        status: 'completed',
      },
      {
        id: 'u1',
        role: 'user',
        content: 'Failed follow-up question',
        createdAt: '2026-01-01T00:01:00Z',
        kind: 'followup',
        status: 'completed',
      },
      {
        id: 'a2',
        role: 'assistant',
        content: '',
        createdAt: '2026-01-01T00:01:05Z',
        kind: 'followup',
        status: 'error',
        errorMessage: '500 Internal Server Error',
      },
      {
        id: 'u2',
        role: 'user',
        content: 'Partial follow-up question',
        createdAt: '2026-01-01T00:02:00Z',
        kind: 'followup',
        status: 'completed',
      },
      {
        id: 'a3',
        role: 'assistant',
        content: 'Partial stopped answer',
        createdAt: '2026-01-01T00:02:05Z',
        kind: 'followup',
        status: 'stopped',
      },
    ];

    const valid = filterValidCompareHistoryTurns(turns);
    expect(valid.map((turn) => turn.id)).toEqual(['a1', 'u2', 'a3']);

    const markdown = buildCompareMarkdownReport(columns, turns, {
      title: 'Compare',
      dimension: 'Dimension',
      alias: 'Alias',
      language: 'Language',
      starsForks: 'Stars / Forks',
      lastPushed: 'Last Pushed',
      license: 'License',
      healthFacts: 'Health',
      aiSummary: 'Summary',
      notes: 'Notes',
      aiConclusion: 'AI Conclusion',
      none: '-',
      formatHealthFacts: () => 'Active',
      formatDate: () => '2026-01-01',
    });

    expect(markdown).toContain('Initial summary');
    expect(markdown).toContain('Partial stopped answer');
    expect(markdown).not.toContain('Failed follow-up question');
    expect(markdown).not.toContain('500 Internal Server Error');
  });
});
