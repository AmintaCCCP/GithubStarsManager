import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GistDetailModal } from './GistDetailModal';
import type { Gist } from '../types';

const mocks = vi.hoisted(() => ({
  fetchGistFileRaw: vi.fn(),
  fetchGistCommits: vi.fn(),
  fetchGistCommitsPage: vi.fn(),
  fetchGistRevision: vi.fn(),
  updateGist: vi.fn(),
  toast: vi.fn(),
}));

vi.mock('../store/useAppStore', () => {
  const state = {
    language: 'en' as const,
    updateGist: mocks.updateGist,
    gists: [] as Gist[],
    starredGists: [] as Gist[],
    gistSearchResults: [] as Gist[],
  };
  const useAppStore = (selector: (s: typeof state) => unknown) => selector(state);
  useAppStore.getState = () => state;
  return { useAppStore };
});

vi.mock('../features/gists/hooks/useGistActions', () => ({
  useGistActions: () => ({
    fetchGistFileRaw: mocks.fetchGistFileRaw,
    fetchGistCommits: mocks.fetchGistCommits,
    fetchGistCommitsPage: mocks.fetchGistCommitsPage,
    fetchGistRevision: mocks.fetchGistRevision,
  }),
}));

vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({
    toast: mocks.toast,
  }),
}));

vi.mock('./Modal', () => ({
  Modal: ({
    isOpen,
    scrollable,
    closeDisabled,
    children,
  }: {
    isOpen: boolean;
    scrollable?: boolean;
    closeDisabled?: boolean;
    children: React.ReactNode;
  }) =>
    isOpen ? (
      <div
        data-testid="gist-detail-modal"
        data-scrollable={scrollable ? 'true' : 'false'}
        data-close-disabled={closeDisabled ? 'true' : 'false'}
      >
        {children}
      </div>
    ) : null,
}));

vi.mock('../lib/highlightCore', () => ({
  highlightCodeSync: () => null,
  highlightCode: vi.fn(async (code: string) => ({
    html: code.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
  })),
}));

vi.mock('./MarkdownRenderer', () => ({
  default: ({ content }: { content: string }) => (
    <div data-testid="markdown-preview">{content}</div>
  ),
}));

vi.mock('./MermaidBlock', () => ({
  default: ({ code }: { code: string }) => <div data-testid="mermaid-preview">{code}</div>,
}));

const clipboardMocks = vi.hoisted(() => ({
  safeWriteText: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock('../utils/clipboardUtils', () => ({
  safeWriteText: clipboardMocks.safeWriteText,
}));

const rawGist: Gist = {
  id: 'gist-raw-1',
  description: 'Raw gist',
  public: true,
  html_url: 'https://gist.github.com/owner/gist-raw-1',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  comments: 0,
  owner: {
    login: 'owner',
    avatar_url: 'https://example.com/avatar.png',
  },
  files: {
    'notes.ts': {
      filename: 'notes.ts',
      type: 'text/plain',
      language: 'TypeScript',
      raw_url: 'https://gist.githubusercontent.com/owner/gist-raw-1/raw/notes.ts',
      size: 64,
    },
  },
};

describe('GistDetailModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fetchGistCommitsPage.mockImplementation(
      async (gistId: string, page?: number, signal?: AbortSignal, forceRefresh?: boolean) => ({
        commits: (await mocks.fetchGistCommits(gistId, page, signal, forceRefresh)) ?? [],
        hasMore: false,
      }),
    );
  });

  it('renders DocumentSkeleton while loading raw gist file content', async () => {
    let resolveRaw!: (value: string) => void;
    mocks.fetchGistFileRaw.mockReturnValue(
      new Promise<string>((resolve) => {
        resolveRaw = resolve;
      }),
    );

    const { container } = render(<GistDetailModal gist={rawGist} isOpen onClose={vi.fn()} />);

    const status = await screen.findByRole('status');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status).toHaveTextContent('Loading file content…');
    expect(status.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(4);
    expect(container.querySelector('svg.animate-spin')).toBeNull();

    resolveRaw('export const ready = true;');
    await waitFor(() => {
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });
  });

  it('renders optional workspace actions for owned and starred gists and invokes callbacks', () => {
    const onAnalyze = vi.fn();
    const onEdit = vi.fn();
    const onUnstar = vi.fn();
    const onDelete = vi.fn();
    const gistWithContent: Gist = {
      ...rawGist,
      starred: true,
      files: {
        'notes.ts': {
          ...rawGist.files['notes.ts'],
          content: 'export const x = 1;',
        },
      },
    };

    const { rerender } = render(
      <GistDetailModal
        gist={gistWithContent}
        isOpen
        onClose={vi.fn()}
        isMine={true}
        aiConfigStatus={{ isConfigured: true, reason: 'ready', activeConfig: null }}
        onAnalyze={onAnalyze}
        onEdit={onEdit}
        onUnstar={onUnstar}
        onDelete={onDelete}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'AI analyze' }));
    expect(onAnalyze).toHaveBeenCalledWith(gistWithContent);

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(onEdit).toHaveBeenCalledWith(gistWithContent);

    fireEvent.click(screen.getByRole('button', { name: 'Unstar' }));
    expect(onUnstar).toHaveBeenCalledWith(gistWithContent);

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onDelete).toHaveBeenCalledWith(gistWithContent);

    rerender(
      <GistDetailModal
        gist={gistWithContent}
        isOpen
        onClose={vi.fn()}
        isMine={false}
        onEdit={onEdit}
        onDelete={onDelete}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  it('clears sticky diffError when switching back to a cached commit, refetches on updated_at change, and supports manual Refresh history', async () => {
    const gistWithContent: Gist = {
      ...rawGist,
      files: {
        'notes.ts': {
          ...rawGist.files['notes.ts'],
          content: 'export const x = 2;',
        },
      },
    };
    const commit1 = {
      version: 'sha-1111111',
      committed_at: '2026-01-02T00:00:00.000Z',
      user: { login: 'owner', avatar_url: '' },
      change_status: { total: 2, additions: 1, deletions: 1 },
    };
    const commit2 = {
      version: 'sha-2222222',
      committed_at: '2026-01-01T12:00:00.000Z',
      user: { login: 'owner', avatar_url: '' },
      change_status: { total: 1, additions: 1, deletions: 0 },
    };
    const commit3 = {
      version: 'sha-3333333',
      committed_at: '2026-01-01T00:00:00.000Z',
      user: { login: 'owner', avatar_url: '' },
      change_status: { total: 1, additions: 1, deletions: 0 },
    };

    mocks.fetchGistCommits.mockResolvedValue([commit1, commit2, commit3]);
    mocks.fetchGistRevision.mockImplementation(async (_gistId: string, sha: string) => {
      if (sha === commit3.version) {
        throw new Error('Unexpected revision failure');
      }
      return {
        version: sha,
        committed_at: '2026-01-02T00:00:00.000Z',
        files: {
          'notes.ts': {
            filename: 'notes.ts',
            type: 'text/plain',
            language: 'TypeScript',
            size: 20,
            content: sha === commit1.version ? 'const v = 2;' : 'const v = 1;',
          },
        },
      };
    });

    const { rerender } = render(
      <GistDetailModal gist={gistWithContent} isOpen onClose={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'History' }));

    // Initial commit (sha-1111111) and its parent (sha-2222222) load and render diff
    await waitFor(() => {
      expect(screen.getByText('const v = 2;')).toBeInTheDocument();
    });
    expect(mocks.fetchGistCommits).toHaveBeenCalledWith(
      gistWithContent.id,
      1,
      expect.any(AbortSignal),
      false,
    );

    // Click commit2 whose parent is commit3 (which fails to fetch) -> diffError shown
    fireEvent.click(screen.getByRole('button', { name: /sha-222/ }));
    expect(await screen.findByText('Failed to load revision snapshot')).toBeInTheDocument();

    // Switch back to commit1 (both commit1 and commit2 are already cached -> neededShas.length === 0)
    fireEvent.click(screen.getByRole('button', { name: /sha-111/ }));
    await waitFor(() => {
      expect(screen.queryByText('Failed to load revision snapshot')).not.toBeInTheDocument();
      expect(screen.getByText('const v = 2;')).toBeInTheDocument();
    });

    // Click Refresh history -> calls fetchGistCommits with forceRefresh = true
    const refreshButton = screen.getByRole('button', { name: 'Refresh history' });
    fireEvent.click(refreshButton);
    await waitFor(() => {
      expect(mocks.fetchGistCommits).toHaveBeenLastCalledWith(
        gistWithContent.id,
        1,
        expect.any(AbortSignal),
        true,
      );
    });

    // Updating gist.updated_at for the same gist.id resets and force-refetches commits
    const updatedCommit = {
      version: 'sha-4444444',
      committed_at: '2026-01-03T00:00:00.000Z',
      user: { login: 'owner', avatar_url: '' },
      change_status: { total: 1, additions: 1, deletions: 0 },
    };
    mocks.fetchGistCommits.mockResolvedValueOnce([updatedCommit, commit1]);
    mocks.fetchGistRevision.mockResolvedValueOnce({
      version: updatedCommit.version,
      committed_at: updatedCommit.committed_at,
      files: {
        'notes.ts': {
          filename: 'notes.ts',
          type: 'text/plain',
          language: 'TypeScript',
          size: 20,
          content: 'const v = 3;',
        },
      },
    });

    rerender(
      <GistDetailModal
        gist={{ ...gistWithContent, updated_at: '2026-01-03T00:00:00.000Z' }}
        isOpen
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('sha-444')).toBeInTheDocument();
    });
    expect(mocks.fetchGistCommits).toHaveBeenLastCalledWith(
      gistWithContent.id,
      1,
      expect.any(AbortSignal),
      true,
    );
  });

  it('applies automatic line-wrapping classes to gist preview container and diff views', async () => {
    const longLine = 'const payload = "' + 'a'.repeat(300) + '";';
    const gistWithLongLine: Gist = {
      ...rawGist,
      files: {
        'notes.ts': {
          ...rawGist.files['notes.ts'],
          content: longLine,
        },
      },
    };
    const commit1 = {
      version: 'sha-wrap-1',
      committed_at: '2026-01-02T00:00:00.000Z',
      user: { login: 'owner', avatar_url: '' },
      change_status: { total: 1, additions: 1, deletions: 0 },
    };
    mocks.fetchGistCommits.mockResolvedValue([commit1]);
    mocks.fetchGistRevision.mockResolvedValue({
      version: commit1.version,
      committed_at: commit1.committed_at,
      files: {
        'notes.ts': {
          filename: 'notes.ts',
          type: 'text/plain',
          language: 'TypeScript',
          size: longLine.length,
          content: longLine,
        },
      },
    });

    const { container } = render(
      <GistDetailModal gist={gistWithLongLine} isOpen onClose={vi.fn()} />,
    );

    const pre = container.querySelector('pre');
    const code = container.querySelector('pre > code');
    expect(pre).not.toBeNull();
    expect(code).not.toBeNull();
    expect(pre).toHaveClass('whitespace-pre-wrap', 'wrap-anywhere');
    expect(code).toHaveClass('whitespace-pre-wrap', 'wrap-anywhere');

    // Also verify history diff views (split and unified) wrap long lines
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    const splitCell = await screen.findByText(longLine);
    expect(splitCell).toHaveClass('whitespace-pre-wrap', 'wrap-anywhere');

    fireEvent.click(screen.getByRole('button', { name: 'Unified' }));
    const unifiedCell = await screen.findByText(longLine);
    expect(unifiedCell).toHaveClass('whitespace-pre-wrap', 'wrap-anywhere');
    expect(unifiedCell.closest('table')).toHaveClass('table-fixed');
  });

  it('defaults to raw source view preserving unfilled placeholders, supports filled preview switching, dirty reset, and copies raw vs filled accurately', async () => {
    const templateGist: Gist = {
      ...rawGist,
      id: 'gist-tpl-1',
      files: {
        'connect.sh': {
          filename: 'connect.sh',
          type: 'application/x-sh',
          language: 'Shell',
          size: 64,
          content: 'psql -h {{host:localhost}} -U {{token}}',
        },
      },
    };

    const { container } = render(<GistDetailModal gist={templateGist} isOpen onClose={vi.fn()} />);

    expect(screen.getByText('Template variables (2)')).toBeInTheDocument();
    const rawBtn = screen.getByRole('button', { name: 'Raw source' });
    const filledBtn = screen.getByRole('button', { name: 'Filled preview' });
    const resetBtn = screen.getByRole('button', { name: 'Reset defaults' });

    // Defaults to Raw source with literal placeholders intact and Reset defaults disabled
    expect(rawBtn).toHaveAttribute('aria-pressed', 'true');
    expect(filledBtn).toHaveAttribute('aria-pressed', 'false');
    expect(resetBtn).toBeDisabled();
    await waitFor(() => {
      expect(container.querySelector('pre > code')).toHaveTextContent(
        'psql -h {{host:localhost}} -U {{token}}',
      );
    });

    // Open link uses outline variant while Copy filled is the sole primary button
    const openLink = screen.getByRole('link', { name: 'Open' });
    expect(openLink).toHaveAttribute('data-ui-variant', 'outline');
    expect(screen.getByRole('button', { name: 'Copy filled' })).toHaveAttribute(
      'data-ui-variant',
      'primary',
    );

    // Switching to Filled preview substitutes defaults while preserving unfilled {{token}}
    fireEvent.click(filledBtn);
    expect(filledBtn).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => {
      expect(container.querySelector('pre > code')).toHaveTextContent(
        'psql -h localhost -U {{token}}',
      );
    });

    const hostInput = screen.getByLabelText('host') as HTMLInputElement;
    const tokenInput = screen.getByLabelText('token') as HTMLInputElement;
    expect(hostInput.value).toBe('localhost');
    expect(tokenInput.value).toBe('');

    fireEvent.change(hostInput, { target: { value: '10.0.1.24' } });
    expect(resetBtn).toBeEnabled();
    await waitFor(() => {
      expect(container.querySelector('pre > code')).toHaveTextContent(
        'psql -h 10.0.1.24 -U {{token}}',
      );
    });

    fireEvent.change(tokenInput, { target: { value: 'admin' } });
    await waitFor(() => {
      expect(container.querySelector('pre > code')).toHaveTextContent('psql -h 10.0.1.24 -U admin');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Copy filled' }));
    await waitFor(() => {
      expect(clipboardMocks.safeWriteText).toHaveBeenCalledWith('psql -h 10.0.1.24 -U admin');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Copy file' }));
    await waitFor(() => {
      expect(clipboardMocks.safeWriteText).toHaveBeenCalledWith(
        'psql -h {{host:localhost}} -U {{token}}',
      );
    });

    // Switching back to Raw source restores raw template regardless of variable bar collapse state
    fireEvent.click(rawBtn);
    fireEvent.click(screen.getByRole('button', { name: /Template variables/ }));
    await waitFor(() => {
      expect(container.querySelector('pre > code')).toHaveTextContent(
        'psql -h {{host:localhost}} -U {{token}}',
      );
    });

    // Reset defaults restores values, disables button, and shows toast feedback
    fireEvent.click(resetBtn);
    expect(resetBtn).toBeDisabled();
    expect(mocks.toast).toHaveBeenCalledWith('Defaults restored', 'info');
    fireEvent.click(screen.getByRole('button', { name: /Template variables/ }));
    expect((screen.getByLabelText('host') as HTMLInputElement).value).toBe('localhost');
    expect((screen.getByLabelText('token') as HTMLInputElement).value).toBe('');
  });

  it('ignores framework double-brace syntax like {{user.name}} and {{.ID}} without triggering template variables', async () => {
    const frameworkGist: Gist = {
      ...rawGist,
      id: 'gist-vue-1',
      files: {
        'template.vue': {
          filename: 'template.vue',
          type: 'text/plain',
          language: 'Vue',
          size: 64,
          content: '<div>{{user.name}} - {{.ID}}</div>',
        },
      },
    };

    const { container } = render(<GistDetailModal gist={frameworkGist} isOpen onClose={vi.fn()} />);

    expect(screen.queryByText(/Template variables/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Filled preview' })).not.toBeInTheDocument();
    await waitFor(() => {
      expect(container.querySelector('pre > code')).toHaveTextContent(
        '<div>{{user.name}} - {{.ID}}</div>',
      );
    });
  });

  it('passes scrollable and closeDisabled={isMutating} to Modal and guards tag Enter submission during IME composition', () => {
    const onAddTag = vi.fn();
    const gistWithContent: Gist = {
      ...rawGist,
      files: {
        'notes.ts': {
          ...rawGist.files['notes.ts'],
          content: 'export const x = 1;',
        },
      },
    };

    render(
      <GistDetailModal
        gist={gistWithContent}
        isOpen
        isMutating
        onClose={vi.fn()}
        onAddTag={onAddTag}
      />,
    );

    const modal = screen.getByTestId('gist-detail-modal');
    expect(modal).toHaveAttribute('data-scrollable', 'true');
    expect(modal).toHaveAttribute('data-close-disabled', 'true');

    const tagInput = screen.getByPlaceholderText('Add local tag...');
    fireEvent.change(tagInput, { target: { value: 'zhongwen' } });
    fireEvent.keyDown(tagInput, { key: 'Enter', isComposing: true });
    expect(onAddTag).not.toHaveBeenCalled();

    fireEvent.keyDown(tagInput, { key: 'Enter', isComposing: false });
    expect(onAddTag).toHaveBeenCalledWith(gistWithContent.id, 'zhongwen');
  });

  it('hides template variable bar for ordinary code without placeholders', () => {
    const plainGist: Gist = {
      ...rawGist,
      id: 'gist-plain-1',
      files: {
        'plain.ts': {
          filename: 'plain.ts',
          type: 'text/plain',
          language: 'TypeScript',
          size: 32,
          content: 'const obj = { a: 1 };',
        },
      },
    };

    render(<GistDetailModal gist={plainGist} isOpen onClose={vi.fn()} />);
    expect(screen.queryByText(/Template variables/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy filled' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Preview' })).not.toBeInTheDocument();
  });

  it('renders a single-line input for variables whose names collide with Object prototype keys', () => {
    const protoGist: Gist = {
      ...rawGist,
      id: 'gist-proto-1',
      files: {
        'template.txt': {
          filename: 'template.txt',
          type: 'text/plain',
          language: 'Text',
          size: 24,
          content: 'value={{toString:default}}',
        },
      },
    };

    render(<GistDetailModal gist={protoGist} isOpen onClose={vi.fn()} />);

    const field = screen.getByLabelText('toString');
    expect(field.tagName).toBe('INPUT');
    expect(field).toHaveValue('default');
  });

  it('switches between Source and Preview for Markdown, Mermaid, and sandboxed SVG files', () => {
    const multiFormatGist: Gist = {
      ...rawGist,
      id: 'gist-preview-1',
      files: {
        'guide.md': {
          filename: 'guide.md',
          type: 'text/markdown',
          language: 'Markdown',
          size: 48,
          content: '# Hello {{name:World}}',
        },
        'diagram.mermaid': {
          filename: 'diagram.mermaid',
          type: 'text/plain',
          language: 'Mermaid',
          size: 32,
          content: 'graph LR; A-->B;',
        },
        'badge.svg': {
          filename: 'badge.svg',
          type: 'image/svg+xml',
          language: 'SVG',
          size: 64,
          content: '<svg><script>alert(1)</script><circle r="5"/></svg>',
        },
      },
    };

    render(<GistDetailModal gist={multiFormatGist} isOpen onClose={vi.fn()} />);

    // Markdown preview with template variable substitution
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(screen.getByTestId('markdown-preview')).toHaveTextContent('# Hello World');

    // Switch to Mermaid file
    fireEvent.click(screen.getByRole('button', { name: 'diagram.mermaid' }));
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(screen.getByTestId('mermaid-preview')).toHaveTextContent('graph LR; A-->B;');

    // Switch to SVG file
    fireEvent.click(screen.getByRole('button', { name: 'badge.svg' }));
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    const iframe = screen.getByTitle('Sandboxed SVG preview for badge.svg');
    expect(iframe).toHaveAttribute('sandbox', '');
  });

  it('paginates revision history, guards page boundaries against fake diffs, and hydrates truncated revision files before copy/preview', async () => {
    const page1Commits = [
      {
        version: 'sha-newest',
        committed_at: '2026-05-03T00:00:00Z',
        change_status: { total: 2, additions: 2, deletions: 0 },
        user: { login: 'octocat' },
      },
      {
        version: 'sha-boundary',
        committed_at: '2026-05-02T00:00:00Z',
        change_status: { total: 3, additions: 2, deletions: 1 },
        user: { login: 'octocat' },
      },
    ];
    const page2Commits = [
      {
        version: 'sha-oldest',
        committed_at: '2026-05-01T00:00:00Z',
        change_status: { total: 1, additions: 1, deletions: 0 },
        user: { login: 'octocat' },
      },
    ];

    mocks.fetchGistCommitsPage
      .mockResolvedValueOnce({ commits: page1Commits, hasMore: true })
      .mockResolvedValueOnce({ commits: page2Commits, hasMore: false });

    mocks.fetchGistRevision.mockImplementation(async (_gistId: string, sha: string) => {
      if (sha === 'sha-newest') {
        return {
          id: 'gist-raw-1',
          version: sha,
          files: {
            'big.txt': {
              filename: 'big.txt',
              type: 'text/plain',
              language: 'Text',
              raw_url: 'https://gist.githubusercontent.com/raw/sha-newest/big.txt',
              size: 1_500_000,
              content: 'truncated-partial',
              truncated: true,
            },
          },
        };
      }
      return {
        id: 'gist-raw-1',
        version: sha,
        files: {
          'big.txt': {
            filename: 'big.txt',
            type: 'text/plain',
            language: 'Text',
            size: 20,
            content: `content-${sha}`,
            truncated: false,
          },
        },
      };
    });

    const gistWithContent: Gist = {
      ...rawGist,
      files: {
        'notes.ts': {
          ...rawGist.files['notes.ts'],
          content: 'export const x = 1;',
        },
      },
    };

    render(<GistDetailModal gist={gistWithContent} isOpen onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'History' }));

    // Page 1 loaded with hasMore: true -> no false "Initial revision" badge, Load earlier visible
    await screen.findByText('sha-new');
    expect(screen.queryByText(/Initial revision/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Load earlier revisions' })).toBeInTheDocument();

    // Truncated revision file shows actionable card with Read-only preview + GitHub link
    const truncatedCard = await screen.findByTestId('gist-history-truncated-card');
    expect(truncatedCard).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View on GitHub' })).toHaveAttribute(
      'href',
      `${gistWithContent.html_url}/sha-newest`,
    );

    // Failed raw hydration on copy must NOT copy truncated content
    mocks.fetchGistFileRaw.mockRejectedValueOnce(new Error('network error'));
    fireEvent.click(screen.getByRole('button', { name: 'Copy revision' }));
    await waitFor(() => {
      expect(mocks.toast).toHaveBeenCalledWith(expect.any(String), 'error');
    });
    expect(clipboardMocks.safeWriteText).not.toHaveBeenCalled();

    // Successful raw hydration on Read-only preview displays full text, and subsequent copy uses full text
    mocks.fetchGistFileRaw.mockResolvedValueOnce('FULL_UNTRUNCATED_CONTENT');
    fireEvent.click(screen.getByRole('button', { name: 'Read-only preview' }));
    await screen.findByText('FULL_UNTRUNCATED_CONTENT');

    fireEvent.click(screen.getByRole('button', { name: 'Copy revision' }));
    await waitFor(() => {
      expect(clipboardMocks.safeWriteText).toHaveBeenCalledWith('FULL_UNTRUNCATED_CONTENT');
    });

    // Selecting last commit on page 1 while hasMore is true shows boundary card instead of fake diff
    fireEvent.click(screen.getByText('sha-bou'));
    expect(await screen.findByTestId('gist-history-boundary-card')).toBeInTheDocument();

    // Loading page 2 resolves boundary and shows real Initial revision badge on sha-oldest
    fireEvent.click(screen.getByRole('button', { name: 'Load earlier revisions to compare diff' }));
    await screen.findByText('sha-old');
    expect(screen.queryByTestId('gist-history-boundary-card')).not.toBeInTheDocument();
    expect(screen.getByText(/Initial revision/)).toBeInTheDocument();
  });

  it('opens collapsible AI Assistant drawer on Files tab', () => {
    const gistWithContent: Gist = {
      ...rawGist,
      files: {
        'notes.ts': {
          ...rawGist.files['notes.ts'],
          content: 'export const x = 1;',
        },
      },
    };

    render(<GistDetailModal gist={gistWithContent} isOpen onClose={vi.fn()} />);

    expect(screen.queryByTestId('gist-inline-ai-drawer')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'AI Assistant' }));
    expect(screen.getByTestId('gist-inline-ai-drawer')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Explain code' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refactor' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Convert language' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Usage examples' })).toBeInTheDocument();
  });
});
