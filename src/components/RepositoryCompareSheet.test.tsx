import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Repository } from '../types';
import { RepositoryCompareSheet } from './RepositoryCompareSheet';

vi.mock('../store/useAppStore', () => ({
  useAppStore: (selector: (state: { language: string; repositories: Repository[] }) => unknown) =>
    selector({ language: 'en', repositories: [] }),
}));

vi.mock('../hooks/useAIConfigStatus', () => ({
  useAIConfigStatus: () => ({ isConfigured: false, activeConfig: null }),
}));

vi.mock('../features/repositories/hooks/useRepositoryCompare', () => ({
  useRepositoryCompare: () => ({
    columns: [
      {
        repo: {
          id: 1,
          name: 'alpha',
          full_name: 'org/alpha',
          description: 'Alpha library',
          html_url: 'https://github.com/org/alpha',
          language: 'TypeScript',
          stargazers_count: 1200,
          forks_count: 100,
          open_issues_count: 12,
          pushed_at: '2026-01-15T00:00:00Z',
          updated_at: '2026-01-15T00:00:00Z',
          created_at: '2024-01-01T00:00:00Z',
          topics: ['react'],
          archived: false,
          owner: { login: 'org', avatar_url: 'https://example.com/a.png' },
        },
        alias: null,
        language: 'TypeScript',
        stars: 1200,
        forks: 100,
        pushedAt: '2026-01-15T00:00:00Z',
        license: 'MIT',
        healthSnapshot: { level: 'active', daysSinceLastPush: 10, reasons: [] },
        healthFacts: { activity: 'active', license: 'declared', archive: 'active' },
        aiSummary: 'Summary for alpha',
        description: 'Alpha library',
        notes: 'Personal note for alpha',
      },
      {
        repo: {
          id: 2,
          name: 'beta',
          full_name: 'org/beta',
          description: 'Beta library',
          html_url: 'https://github.com/org/beta',
          language: 'Rust',
          stargazers_count: 3400,
          forks_count: 250,
          open_issues_count: 5,
          pushed_at: '2026-02-01T00:00:00Z',
          updated_at: '2026-02-01T00:00:00Z',
          created_at: '2023-01-01T00:00:00Z',
          topics: ['cli'],
          archived: false,
          owner: { login: 'org', avatar_url: 'https://example.com/b.png' },
        },
        alias: null,
        language: 'Rust',
        stars: 3400,
        forks: 250,
        pushedAt: '2026-02-01T00:00:00Z',
        license: 'Apache-2.0',
        healthSnapshot: { level: 'active', daysSinceLastPush: 5, reasons: [] },
        healthFacts: { activity: 'active', license: 'declared', archive: 'active' },
        aiSummary: null,
        description: 'Beta library',
        notes: null,
      },
    ],
    turns: [],
    streamingText: '',
    isGenerating: false,
    error: null,
    generateSummary: vi.fn(),
    askFollowUp: vi.fn(),
    stopGeneration: vi.fn(),
    retryTurn: vi.fn(),
    restoreFailedTurn: vi.fn(),
    resetConversation: vi.fn(),
    copyMarkdownReport: vi.fn(),
  }),
}));

const sampleRepos = [
  { id: 1, name: 'alpha', full_name: 'org/alpha' },
  { id: 2, name: 'beta', full_name: 'org/beta' },
] as unknown as Repository[];

describe('RepositoryCompareSheet', () => {
  it('renders a keyboard-scrollable semantic comparison table with col/row headers and scrollable personal notes', () => {
    render(<RepositoryCompareSheet isOpen={true} repositories={sampleRepos} onClose={vi.fn()} />);

    const regions = screen.getAllByRole('region');
    expect(regions.length).toBeGreaterThanOrEqual(2);
    for (const region of regions) {
      expect(region).toHaveAttribute('tabindex', '0');
    }

    const table = screen.getByRole('table');
    expect(table.querySelector('caption')).toBeTruthy();

    const colHeaders = screen.getAllByRole('columnheader');
    expect(colHeaders).toHaveLength(3);
    for (const header of colHeaders) {
      expect(header).toHaveAttribute('scope', 'col');
    }

    const rowHeaders = screen.getAllByRole('rowheader');
    expect(rowHeaders).toHaveLength(7);
    for (const header of rowHeaders) {
      expect(header).toHaveAttribute('scope', 'row');
    }
  });
});
