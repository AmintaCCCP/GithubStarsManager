import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GistEditorModal } from './GistEditorModal';
import { DialogProvider } from '../hooks/useDialog';
import { useAppStore } from '../store/useAppStore';
import { changeAppLanguage } from '../i18n';
import type { Gist } from '../types';

vi.mock('../store/useAppStore', async (importOriginal) => importOriginal());

const existingGist: Gist = {
  id: 'gist-1',
  description: 'Initial gist description',
  public: false,
  html_url: 'https://gist.github.com/owner/gist-1',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
  comments: 0,
  owner: {
    login: 'owner',
    avatar_url: 'https://example.com/avatar.png',
  },
  files: {
    'index.ts': {
      filename: 'index.ts',
      type: 'text/typescript',
      language: 'TypeScript',
      size: 21,
      content: 'console.log("hello");',
    },
    'helper.ts': {
      filename: 'helper.ts',
      type: 'text/typescript',
      language: 'TypeScript',
      size: 19,
      content: 'export const x = 1;',
    },
  },
};

describe('GistEditorModal unsaved-changes guard', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    useAppStore.setState({ language: 'en' });
    await changeAppLanguage('en');
  });

  it('closes immediately when unmodified in both create and edit modes', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    const { rerender } = render(
      <DialogProvider>
        <GistEditorModal gist={null} isOpen onClose={onClose} onSubmit={vi.fn()} />
      </DialogProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    rerender(
      <DialogProvider>
        <GistEditorModal gist={existingGist} isOpen onClose={onClose} onSubmit={vi.fn()} />
      </DialogProvider>,
    );

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('intercepts close when description, file content, or file list changes and preserves edits on Keep editing', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <DialogProvider>
        <GistEditorModal gist={existingGist} isOpen onClose={onClose} onSubmit={vi.fn()} />
      </DialogProvider>,
    );

    fireEvent.change(screen.getByLabelText('Description'), {
      target: { value: 'Updated gist description' },
    });
    await user.click(screen.getByRole('button', { name: /Add File/i }));

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText('Discard unsaved changes?')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
    expect(screen.getByLabelText('Description')).toHaveValue('Updated gist description');
    expect(screen.getAllByLabelText(/Filename/)).toHaveLength(3);

    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Discard changes' }));
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('detects file deletion as an unsaved change', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();

    render(
      <DialogProvider>
        <GistEditorModal gist={existingGist} isOpen onClose={onClose} onSubmit={vi.fn()} />
      </DialogProvider>,
    );

    const deleteButtons = screen.getAllByTitle('Delete file');
    await user.click(deleteButtons[1]);

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('saves dirty changes directly without showing ConfirmDialog', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onSubmit = vi.fn().mockResolvedValue(undefined);

    render(
      <DialogProvider>
        <GistEditorModal gist={existingGist} isOpen onClose={onClose} onSubmit={onSubmit} />
      </DialogProvider>,
    );

    fireEvent.change(screen.getByLabelText('Description'), {
      target: { value: 'Saved description' },
    });
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});
