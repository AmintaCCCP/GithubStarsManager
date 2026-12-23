import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GistDetailModal } from './GistDetailModal';
import type { Gist } from '../types';

const mocks = vi.hoisted(() => ({
  fetchGistFileRaw: vi.fn(),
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
  }),
}));

vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({
    toast: mocks.toast,
  }),
}));

vi.mock('./Modal', () => ({
  Modal: ({ isOpen, children }: { isOpen: boolean; children: React.ReactNode }) =>
    isOpen ? <div data-testid="gist-detail-modal">{children}</div> : null,
}));

vi.mock('../lib/highlightCore', () => ({
  highlightCodeSync: () => null,
  highlightCode: vi.fn().mockResolvedValue({ html: '<span>const x = 1;</span>' }),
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
  });

  it('renders DocumentSkeleton while loading raw gist file content', async () => {
    let resolveRaw!: (value: string) => void;
    mocks.fetchGistFileRaw.mockReturnValue(
      new Promise<string>((resolve) => {
        resolveRaw = resolve;
      }),
    );

    const { container } = render(
      <GistDetailModal gist={rawGist} isOpen onClose={vi.fn()} />,
    );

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
});
