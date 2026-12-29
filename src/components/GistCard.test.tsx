import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GistCard } from './GistCard';
import { assertContinuousHeadingHierarchy } from '../test/landmarkHeadingHelpers';
import { useAppStore } from '../store/useAppStore';
import type { Gist } from '../types';

vi.mock('../store/useAppStore', () => ({
  useAppStore: vi.fn(),
}));

vi.mock('../hooks/useDialog', () => ({
  useDialog: () => ({
    toast: vi.fn(),
  }),
}));

const baseGist: Gist = {
  id: 'abcdef123456',
  description: 'Helpful snippet',
  public: true,
  html_url: 'https://gist.github.com/tamina/abcdef123456',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  comments: 0,
  owner: {
    login: 'tamina',
    avatar_url: 'https://github.com/tamina.png',
  },
  files: {
    'waits.md': {
      filename: 'waits.md',
      type: 'text/markdown',
      language: 'Markdown',
      size: 120,
      content: '# waits',
    },
  },
};

const mockUseAppStore = vi.mocked(useAppStore);

describe('GistCard body fallback deduplication', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const state = { language: 'zh' as const };
    mockUseAppStore.mockImplementation(((selector?: (s: typeof state) => unknown) =>
      selector ? selector(state) : state) as unknown as typeof useAppStore);
  });

  it('renders description in title and trimmed ai_summary in body for analyzed gists', () => {
    const gist: Gist = {
      ...baseGist,
      description: 'Playwright helper utilities',
      ai_summary: '  Reusable wait helpers for flaky selectors  ',
    };

    const { container } = render(
      <GistCard gist={gist} isMine onOpen={vi.fn()} onEdit={vi.fn()} onUnstarred={vi.fn()} />,
    );

    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(
      'Playwright helper utilities',
    );
    assertContinuousHeadingHierarchy(container, { parentLevel: 1 });
    const body = container.querySelector('.app-list-row-description');
    expect(body).toHaveTextContent('Reusable wait helpers for flaky selectors');
  });

  it('falls back to filenames instead of repeating description for unanalyzed gists with description', () => {
    const gist: Gist = {
      ...baseGist,
      description: 'Playwright wait cheatsheet',
      ai_summary: undefined,
    };

    const { container } = render(
      <GistCard gist={gist} isMine onOpen={vi.fn()} onEdit={vi.fn()} onUnstarred={vi.fn()} />,
    );

    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(
      'Playwright wait cheatsheet',
    );
    expect(screen.getAllByText('Playwright wait cheatsheet')).toHaveLength(1);
    const body = container.querySelector('.app-list-row-description');
    expect(body).toHaveTextContent('waits.md');
  });

  it('omits the body paragraph for no-description single-file gists instead of repeating the filename', () => {
    const gist: Gist = {
      ...baseGist,
      description: '',
      ai_summary: undefined,
      files: {
        'idb-wrapper.ts': {
          filename: 'idb-wrapper.ts',
          type: 'text/plain',
          language: 'TypeScript',
          size: 80,
          content: 'export {};',
        },
      },
    };

    const { container } = render(
      <GistCard gist={gist} isMine onOpen={vi.fn()} onEdit={vi.fn()} onUnstarred={vi.fn()} />,
    );

    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('idb-wrapper.ts');
    expect(screen.getAllByText('idb-wrapper.ts')).toHaveLength(1);
    expect(container.querySelector('.app-list-row-description')).toBeNull();
  });

  it('renders comma-separated filenames in body for no-description multi-file gists', () => {
    const gist: Gist = {
      ...baseGist,
      description: '',
      ai_summary: undefined,
      files: {
        'theme-toggle.tsx': {
          filename: 'theme-toggle.tsx',
          type: 'text/plain',
          language: 'TSX',
          size: 100,
          content: 'export {};',
        },
        'tailwind.config.js': {
          filename: 'tailwind.config.js',
          type: 'text/plain',
          language: 'JavaScript',
          size: 60,
          content: 'export default {};',
        },
      },
    };

    const { container } = render(
      <GistCard gist={gist} isMine onOpen={vi.fn()} onEdit={vi.fn()} onUnstarred={vi.fn()} />,
    );

    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('theme-toggle.tsx');
    const body = container.querySelector('.app-list-row-description');
    expect(body).toHaveTextContent('theme-toggle.tsx, tailwind.config.js');
  });

  it('shows no-description placeholder only when neither description nor filenames exist', () => {
    const gist: Gist = {
      ...baseGist,
      description: '',
      ai_summary: undefined,
      files: {},
    };

    const { container } = render(
      <GistCard gist={gist} isMine onOpen={vi.fn()} onEdit={vi.fn()} onUnstarred={vi.fn()} />,
    );

    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('gist:abcdef12');
    const body = container.querySelector('.app-list-row-description');
    expect(body).toHaveTextContent('暂无描述');
  });

  it('activates onOpen via keyboard Enter and Space on the CardPrimaryTrigger without triggering from sibling actions', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    const onEdit = vi.fn();

    render(
      <GistCard gist={baseGist} isMine onOpen={onOpen} onEdit={onEdit} onUnstarred={vi.fn()} />,
    );

    const heading = screen.getByRole('heading', { level: 2 });
    const primaryButton = heading.querySelector('button');
    expect(primaryButton).not.toBeNull();
    expect(primaryButton).toHaveTextContent('Helpful snippet');

    primaryButton!.focus();
    await user.keyboard('{Enter}');
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith(baseGist);

    await user.keyboard(' ');
    expect(onOpen).toHaveBeenCalledTimes(2);

    const editButton = screen.getByRole('button', { name: '编辑' });
    await user.click(editButton);
    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it('invokes onCopyContent without opening detail modal and shows loading state while pending', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    let resolveCopy!: () => void;
    const onCopyContent = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveCopy = resolve;
        }),
    );

    render(
      <GistCard
        gist={baseGist}
        isMine
        onOpen={onOpen}
        onEdit={vi.fn()}
        onUnstarred={vi.fn()}
        onCopyContent={onCopyContent}
      />,
    );

    const copyContentBtn = screen.getByRole('button', { name: '复制正文' });
    await user.click(copyContentBtn);

    expect(onCopyContent).toHaveBeenCalledTimes(1);
    expect(onCopyContent).toHaveBeenCalledWith(baseGist);
    expect(onOpen).not.toHaveBeenCalled();
    expect(copyContentBtn).toBeDisabled();

    resolveCopy();
    await vi.waitFor(() => {
      expect(copyContentBtn).not.toBeDisabled();
    });
  });
});
