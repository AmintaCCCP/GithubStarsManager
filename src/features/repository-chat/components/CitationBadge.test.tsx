import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { CitationBadge } from './CitationBadge';
import type { ToolEvidence } from '../../../types/repositoryChat';

const makeCrossRepoEvidence = (overrides: Partial<ToolEvidence> = {}): ToolEvidence => ({
  id: 'ev-1',
  source: 'existing-vector',
  repoId: 101,
  repoFullName: 'ops/prometheus-lite',
  sourceLabel: 'vector-summary',
  url: 'https://github.com/ops/prometheus-lite',
  excerpt: 'Lightweight self-hosted monitoring stack.',
  retrievedAt: '2026-08-26T00:00:00.000Z',
  ...overrides,
});

describe('CitationBadge', () => {
  it('shows localized vector summary source label and never README.md for cross-repo evidence', async () => {
    const user = userEvent.setup();
    render(
      <CitationBadge
        index={1}
        language="zh"
        target={{
          evidence: makeCrossRepoEvidence(),
          path: 'metadata',
          lineStart: 0,
          lineEnd: 0,
          isRepoCitation: true,
        }}
      />,
    );

    await user.hover(screen.getByRole('link', { name: /ops\/prometheus-lite/ }));

    expect(
      await screen.findByText(/向量检索 · 本地摘要|Vector search · Local summary/),
    ).toBeInTheDocument();
    expect(screen.queryByText('README.md')).not.toBeInTheDocument();
  });

  it('suppresses legacy hardcoded README.md path on historical cross-repo evidence', async () => {
    const user = userEvent.setup();
    render(
      <CitationBadge
        index={2}
        language="zh"
        target={{
          evidence: makeCrossRepoEvidence({
            source: 'local-library',
            path: 'README.md',
            sourceLabel: 'Metadata',
          }),
          path: 'README.md',
          lineStart: 0,
          lineEnd: 0,
          isRepoCitation: true,
        }}
      />,
    );

    await user.hover(screen.getByRole('link', { name: /ops\/prometheus-lite/ }));

    expect(await screen.findByText(/本地元数据|Local metadata/)).toBeInTheDocument();
    expect(screen.queryByText('README.md')).not.toBeInTheDocument();
  });

  it('preserves file path and line range display for single-repo citations', async () => {
    const user = userEvent.setup();
    render(
      <CitationBadge
        index={1}
        language="zh"
        target={{
          evidence: {
            id: 'ev-code',
            source: 'github',
            repoFullName: 'owner/repo',
            path: 'src/index.ts',
            refSha: 'abcdef1234567890',
            lineStart: 10,
            lineEnd: 20,
            url: 'https://github.com/owner/repo/blob/abcdef1234567890/src/index.ts',
            excerpt: 'export const answer = 42;',
            retrievedAt: '2026-08-26T00:00:00.000Z',
          },
          path: 'src/index.ts',
          lineStart: 10,
          lineEnd: 20,
        }}
      />,
    );

    await user.hover(screen.getByRole('link', { name: /src\/index\.ts/ }));

    expect(await screen.findByText('[1] /src/index.ts')).toBeInTheDocument();
    expect(screen.getByText('L10-L20')).toBeInTheDocument();
  });
});
