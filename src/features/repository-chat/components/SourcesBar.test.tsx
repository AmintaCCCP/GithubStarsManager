import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { SourcesBar } from './SourcesBar';
import type { CitationSource } from '../utils/citationUtils';
import { expectLabelInAccessibleName } from '../../../test/accessibleNameHelpers';

function makeSource(index: number): CitationSource {
  return {
    key: `file-${index}.ts:1-10`,
    number: index,
    path: `src/file-${index}.ts`,
    lineStart: 1,
    lineEnd: 10,
    isRepoCitation: false,
    evidence: {
      id: `ev-${index}`,
      source: 'github',
      repoFullName: 'owner/repo',
      path: `src/file-${index}.ts`,
      url: `https://github.com/owner/repo/blob/main/src/file-${index}.ts`,
      lineStart: 1,
      lineEnd: 10,
      excerpt: 'const example = true;',
      retrievedAt: '2026-12-28T00:00:00.000Z',
    },
  };
}

describe('SourcesBar', () => {
  it('exposes WCAG 2.5.3 Label-in-Name on overflow count toggle button and toggles panel', async () => {
    const user = userEvent.setup();
    const sources = [1, 2, 3, 4, 5].map(makeSource);

    render(<SourcesBar sources={sources} />);

    const overflowButton = screen.getByRole('button', { name: /\+2/ });
    expect(overflowButton).toHaveAttribute('aria-expanded', 'false');
    expectLabelInAccessibleName(overflowButton, '+2');

    await user.click(overflowButton);
    expect(overflowButton).toHaveAttribute('aria-expanded', 'true');
  });
});
