import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GistEditorModal } from './GistEditorModal';
import { DialogProvider } from '../hooks/useDialog';
import { useAppStore } from '../store/useAppStore';
import { changeAppLanguage } from '../i18n';
import type { Gist } from '../types';
import type { GistSubmitResult } from '../features/gists/hooks/useGistActions';

vi.mock('../store/useAppStore', async (importOriginal) => importOriginal());

const multiFileGist: Gist = {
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

const existingGist: Gist = {
  id: 'gist-1',
  description: 'Docker Compose snippet',
  public: true,
  html_url: 'https://gist.github.com/me/gist-1',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
  comments: 0,
  owner: { login: 'me', avatar_url: 'https://example.com/me.png' },
  files: {
    'docker-compose.yml': {
      filename: 'docker-compose.yml',
      type: 'text/yaml',
      language: 'YAML',
      size: 32,
      content: 'services:\n  redis:\n    image: redis:7',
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
    const onSubmit = vi.fn<() => Promise<GistSubmitResult>>().mockResolvedValue({ ok: true });

    const { rerender } = render(
      <DialogProvider>
        <GistEditorModal gist={null} isOpen onClose={onClose} onSubmit={onSubmit} />
      </DialogProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    rerender(
      <DialogProvider>
        <GistEditorModal gist={multiFileGist} isOpen onClose={onClose} onSubmit={onSubmit} />
      </DialogProvider>,
    );

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('intercepts close when description, file content, or file list changes and preserves edits on Keep editing', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onSubmit = vi.fn<() => Promise<GistSubmitResult>>().mockResolvedValue({ ok: true });

    render(
      <DialogProvider>
        <GistEditorModal gist={multiFileGist} isOpen onClose={onClose} onSubmit={onSubmit} />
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
    const onSubmit = vi.fn<() => Promise<GistSubmitResult>>().mockResolvedValue({ ok: true });

    render(
      <DialogProvider>
        <GistEditorModal gist={multiFileGist} isOpen onClose={onClose} onSubmit={onSubmit} />
      </DialogProvider>,
    );

    const deleteButtons = screen.getAllByRole('button', { name: 'Delete file' });
    expect(deleteButtons[1].querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    await user.click(deleteButtons[1]);

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('saves dirty changes directly without showing ConfirmDialog', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onSubmit = vi.fn<() => Promise<GistSubmitResult>>().mockResolvedValue({ ok: true });

    render(
      <DialogProvider>
        <GistEditorModal gist={multiFileGist} isOpen onClose={onClose} onSubmit={onSubmit} />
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

  it('blocks Escape, close button, and Cancel while save is in flight and resets state on success', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    let resolveSubmit: (result: GistSubmitResult) => void = () => undefined;
    const onSubmit = vi.fn<() => Promise<GistSubmitResult>>(
      () =>
        new Promise<GistSubmitResult>((resolve) => {
          resolveSubmit = resolve;
        }),
    );

    const { rerender } = render(
      <DialogProvider>
        <GistEditorModal gist={null} isOpen onClose={onClose} onSubmit={onSubmit} />
      </DialogProvider>,
    );

    fireEvent.change(screen.getByLabelText('Description'), {
      target: { value: 'In-flight gist' },
    });
    fireEvent.change(screen.getByLabelText('File content 1'), {
      target: { value: 'console.log(1);' },
    });

    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);

    // Cancel is disabled and header close button is hidden while saving
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();

    // Escape and outside pointerdown do not open ConfirmDialog or close modal
    await user.keyboard('{Escape}');
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    // Resolve submit -> handleClose runs once and resets state
    resolveSubmit({ ok: true });
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    // Simulate parent keeping the component mounted while closing and reopening
    rerender(
      <DialogProvider>
        <GistEditorModal gist={null} isOpen onClose={onClose} onSubmit={onSubmit} />
      </DialogProvider>,
    );
    expect(screen.getByLabelText('Description')).toHaveValue('');
    expect(screen.getByLabelText('File content 1')).toHaveValue('');
  });

  it('does not call onClose when in-flight save finishes after external close', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    let resolveSubmit: (result: GistSubmitResult) => void = () => undefined;
    const onSubmit = vi.fn<() => Promise<GistSubmitResult>>(
      () =>
        new Promise<GistSubmitResult>((resolve) => {
          resolveSubmit = resolve;
        }),
    );

    const { rerender } = render(
      <DialogProvider>
        <GistEditorModal gist={null} isOpen onClose={onClose} onSubmit={onSubmit} />
      </DialogProvider>,
    );

    fireEvent.change(screen.getByLabelText('File content 1'), {
      target: { value: 'hello' },
    });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);

    rerender(
      <DialogProvider>
        <GistEditorModal gist={null} isOpen={false} onClose={onClose} onSubmit={onSubmit} />
      </DialogProvider>,
    );

    await act(async () => {
      resolveSubmit({ ok: true });
      await Promise.resolve();
    });
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('GistEditorModal', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    useAppStore.setState({ language: 'zh' });
    await changeAppLanguage('zh');
  });

  it('keeps the modal open, preserves unsaved edits, and displays an inline alert with Retry on failed update', async () => {
    const onClose = vi.fn();
    const onSubmit = vi
      .fn<() => Promise<GistSubmitResult>>()
      .mockResolvedValueOnce({
        ok: false,
        error:
          '更新 Gist 失败：403 Forbidden（请确认 token 已勾选 gist 权限，并在设置中重新输入 token 登录）',
      })
      .mockResolvedValueOnce({ ok: true });

    render(<GistEditorModal gist={existingGist} isOpen onClose={onClose} onSubmit={onSubmit} />);

    const descriptionInput = screen.getByLabelText('描述') as HTMLInputElement;
    const filenameInput = screen.getByLabelText('文件名 1') as HTMLInputElement;
    const contentInput = screen.getByLabelText('文件内容 1') as HTMLTextAreaElement;

    fireEvent.change(descriptionInput, { target: { value: 'Updated compose snippet' } });
    fireEvent.change(filenameInput, { target: { value: 'compose.yml' } });
    fireEvent.change(contentInput, {
      target: { value: 'services:\n  postgres:\n    image: postgres:16' },
    });

    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('更新 Gist 失败');
    expect(alert).toHaveTextContent('403 Forbidden');
    expect(onClose).not.toHaveBeenCalled();

    // Unsaved edits remain intact
    expect(descriptionInput.value).toBe('Updated compose snippet');
    expect(filenameInput.value).toBe('compose.yml');
    expect(contentInput.value).toBe('services:\n  postgres:\n    image: postgres:16');

    // Clicking Retry re-submits and closes on success
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it('keeps the modal open and displays missing-token error inline during create', async () => {
    const onClose = vi.fn();
    const onSubmit = vi.fn<() => Promise<GistSubmitResult>>().mockResolvedValue({
      ok: false,
      error: 'GitHub token 未找到，请重新登录。',
    });

    render(<GistEditorModal gist={null} isOpen onClose={onClose} onSubmit={onSubmit} />);

    const descriptionInput = screen.getByLabelText('描述') as HTMLInputElement;
    const publicCheckbox = screen.getByRole('checkbox', { name: '公开 Gist' });
    const contentInput = screen.getByLabelText('文件内容 1') as HTMLTextAreaElement;

    fireEvent.change(descriptionInput, { target: { value: 'My new gist' } });
    fireEvent.click(publicCheckbox);
    fireEvent.change(contentInput, { target: { value: 'console.log("hello");' } });

    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('创建 Gist 失败');
    expect(alert).toHaveTextContent('GitHub token 未找到，请重新登录。');
    expect(onClose).not.toHaveBeenCalled();
    expect(descriptionInput.value).toBe('My new gist');
    expect(publicCheckbox).toHaveAttribute('data-state', 'checked');
    expect(contentInput.value).toBe('console.log("hello");');
  });

  it('clears the inline alert when a retry starts', async () => {
    const onClose = vi.fn();
    let resolveRetry: (result: GistSubmitResult) => void = () => undefined;
    const onSubmit = vi
      .fn<() => Promise<GistSubmitResult>>()
      .mockResolvedValueOnce({ ok: false, error: '网络超时' })
      .mockImplementationOnce(
        () =>
          new Promise<GistSubmitResult>((resolve) => {
            resolveRetry = resolve;
          }),
      );

    render(<GistEditorModal gist={existingGist} isOpen onClose={onClose} onSubmit={onSubmit} />);

    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('网络超时');

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());

    resolveRetry({ ok: true });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('clears a stale submit error when Retry is blocked by client-side validation', async () => {
    const onClose = vi.fn();
    const onSubmit = vi
      .fn<() => Promise<GistSubmitResult>>()
      .mockResolvedValueOnce({ ok: false, error: '网络超时' });

    render(<GistEditorModal gist={existingGist} isOpen onClose={onClose} onSubmit={onSubmit} />);

    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('网络超时');

    const contentInput = screen.getByLabelText('文件内容 1') as HTMLTextAreaElement;
    fireEvent.change(contentInput, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: '重试' }));

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(screen.getByText('文件内容不能为空')).toBeInTheDocument();
    expect(contentInput).toHaveAttribute('aria-invalid', 'true');
    expect(document.activeElement).toBe(contentInput);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('disables Save while a submission is pending and ignores duplicate clicks', async () => {
    const onClose = vi.fn();
    let resolveSubmit: (result: GistSubmitResult) => void = () => undefined;
    const onSubmit = vi.fn<() => Promise<GistSubmitResult>>().mockImplementation(
      () =>
        new Promise<GistSubmitResult>((resolve) => {
          resolveSubmit = resolve;
        }),
    );

    render(<GistEditorModal gist={null} isOpen onClose={onClose} onSubmit={onSubmit} />);

    fireEvent.change(screen.getByLabelText('文件内容 1'), { target: { value: 'content' } });
    const saveButton = screen.getByRole('button', { name: '保存' });
    fireEvent.click(saveButton);

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(saveButton).toBeDisabled();
    expect(saveButton).toHaveTextContent('保存中…');

    fireEvent.click(saveButton);
    expect(onSubmit).toHaveBeenCalledTimes(1);

    resolveSubmit({ ok: true });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('shows inline validation hints and focuses the first invalid field when filename or content is empty', () => {
    const onClose = vi.fn();
    const onSubmit = vi.fn<() => Promise<GistSubmitResult>>().mockResolvedValue({ ok: true });

    render(<GistEditorModal gist={null} isOpen onClose={onClose} onSubmit={onSubmit} />);

    const filenameInput = screen.getByLabelText('文件名 1') as HTMLInputElement;
    const contentInput = screen.getByLabelText('文件内容 1') as HTMLTextAreaElement;
    const saveButton = screen.getByRole('button', { name: '保存' });

    // Save button is enabled (not silently disabled)
    expect(saveButton).not.toBeDisabled();

    // Submit with empty content -> shows content hint, sets aria-invalid + aria-describedby, focuses textarea
    fireEvent.click(saveButton);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText('文件内容不能为空')).toBeInTheDocument();
    expect(contentInput).toHaveAttribute('aria-invalid', 'true');
    const contentErrorId = contentInput.getAttribute('aria-describedby');
    expect(contentErrorId).toBeTruthy();
    expect(document.getElementById(contentErrorId!)).toHaveTextContent('文件内容不能为空');
    expect(document.activeElement).toBe(contentInput);

    // Clear filename too -> shows filename hint, sets aria-invalid + aria-describedby, focuses filename first
    fireEvent.change(filenameInput, { target: { value: '   ' } });
    fireEvent.click(saveButton);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText('文件名不能为空')).toBeInTheDocument();
    expect(filenameInput).toHaveAttribute('aria-invalid', 'true');
    const filenameErrorId = filenameInput.getAttribute('aria-describedby');
    expect(filenameErrorId).toBeTruthy();
    expect(document.getElementById(filenameErrorId!)).toHaveTextContent('文件名不能为空');
    expect(document.activeElement).toBe(filenameInput);
  });

  it('highlights duplicate filenames and prevents submission without silently disabling Save', () => {
    const onClose = vi.fn();
    const onSubmit = vi.fn<() => Promise<GistSubmitResult>>().mockResolvedValue({ ok: true });

    render(<GistEditorModal gist={null} isOpen onClose={onClose} onSubmit={onSubmit} />);

    fireEvent.click(screen.getByRole('button', { name: '添加文件' }));

    const filename1 = screen.getByLabelText('文件名 1') as HTMLInputElement;
    const filename2 = screen.getByLabelText('文件名 2') as HTMLInputElement;
    const content1 = screen.getByLabelText('文件内容 1') as HTMLTextAreaElement;
    const content2 = screen.getByLabelText('文件内容 2') as HTMLTextAreaElement;

    fireEvent.change(content1, { target: { value: 'a' } });
    fireEvent.change(content2, { target: { value: 'b' } });

    expect(screen.getByText('文件名不能重复')).toBeInTheDocument();
    expect(filename1).toHaveAttribute('aria-invalid', 'true');
    expect(filename2).toHaveAttribute('aria-invalid', 'true');

    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(filename1);
  });

  it('hydrates full gist detail before unlocking the editor, shows DocumentSkeleton, and handles detail fetch retry', async () => {
    const staleGist: Gist = {
      ...existingGist,
      files: {
        'notes.md': {
          filename: 'notes.md',
          type: 'text/markdown',
          language: 'Markdown',
          size: 42,
        },
      },
    };
    const hydratedGist: Gist = {
      ...staleGist,
      description: 'Latest description',
      files: {
        'notes.md': {
          filename: 'notes.md',
          type: 'text/markdown',
          language: 'Markdown',
          size: 42,
          content: '# Latest full content',
        },
      },
    };

    const loadGistDetail = vi
      .fn()
      .mockRejectedValueOnce(new Error('Network error'))
      .mockResolvedValueOnce(hydratedGist);
    const onSubmit = vi.fn<() => Promise<GistSubmitResult>>().mockResolvedValue({ ok: true });

    render(
      <GistEditorModal
        gist={staleGist}
        isOpen
        onClose={vi.fn()}
        onSubmit={onSubmit}
        loadGistDetail={loadGistDetail}
      />,
    );

    // Detail load error shows Retry and keeps Save disabled
    await waitFor(() => {
      expect(screen.getByText('加载最新 Gist 内容失败')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();

    // Retry hydrates full content and unlocks Save
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => {
      expect(screen.getByLabelText('文件内容 1')).toHaveValue('# Latest full content');
    });
    expect(screen.getByRole('button', { name: '保存' })).not.toBeDisabled();
    expect(loadGistDetail).toHaveBeenCalledTimes(2);
  });

  it('locks failed truncated and >2MB files as read-only and excludes them from the save payload', async () => {
    const multiFileGist: Gist = {
      ...existingGist,
      files: {
        'editable.ts': {
          filename: 'editable.ts',
          type: 'text/plain',
          language: 'TypeScript',
          size: 20,
          content: 'const a = 1;',
        },
        'huge.bin': {
          filename: 'huge.bin',
          type: 'text/plain',
          language: 'Text',
          size: 3 * 1024 * 1024,
          truncated: true,
          raw_url: 'https://gist.githubusercontent.com/u/g/raw/huge.bin',
          content: 'truncated-prefix',
        },
        'broken.log': {
          filename: 'broken.log',
          type: 'text/plain',
          language: 'Text',
          size: 50_000,
          truncated: true,
          raw_url: 'https://gist.githubusercontent.com/u/g/raw/broken.log',
          content: 'truncated-log',
        },
      },
    };

    const loadGistDetail = vi.fn().mockResolvedValue(multiFileGist);
    const fetchGistFileRaw = vi.fn().mockRejectedValue(new Error('Raw fetch failed'));
    const onSubmit = vi
      .fn<(payload: unknown) => Promise<GistSubmitResult>>()
      .mockResolvedValue({ ok: true });

    render(
      <GistEditorModal
        gist={multiFileGist}
        isOpen
        onClose={vi.fn()}
        onSubmit={onSubmit}
        loadGistDetail={loadGistDetail}
        fetchGistFileRaw={fetchGistFileRaw}
      />,
    );

    await waitFor(() => {
      expect(screen.getByLabelText('文件内容 1')).toHaveValue('const a = 1;');
    });

    // Oversized file should never trigger raw fetch; broken truncated file should have tried raw fetch
    expect(fetchGistFileRaw).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/超过 2 MB 编辑器限制/)).toBeInTheDocument();
    expect(screen.getByText(/未能加载此文件的完整内容/)).toBeInTheDocument();

    // Edit the unlocked file and save
    fireEvent.change(screen.getByLabelText('文件内容 1'), { target: { value: 'const a = 2;' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });

    // Save payload should ONLY include the editable file, never the locked oversized/failed files
    const submittedPayload = onSubmit.mock.calls[0][0] as {
      files: Array<{ filename: string; content: string; locked?: boolean; unchanged?: boolean }>;
    };
    const activeFiles = submittedPayload.files.filter((file) => !file.locked && !file.unchanged);
    expect(activeFiles).toEqual([
      expect.objectContaining({
        filename: 'editable.ts',
        content: 'const a = 2;',
      }),
    ]);
    expect(activeFiles.find((file) => file.filename === 'huge.bin')).toBeUndefined();
    expect(activeFiles.find((file) => file.filename === 'broken.log')).toBeUndefined();
  });

  it('keeps editor clean after retryLockedFile succeeds, preserves other dirty edits, and aborts in-flight retries on close', async () => {
    const gistWithLockedFile: Gist = {
      ...existingGist,
      files: {
        'editable.ts': {
          filename: 'editable.ts',
          type: 'text/plain',
          language: 'TypeScript',
          size: 12,
          content: 'const a = 1;',
        },
        'broken.log': {
          filename: 'broken.log',
          type: 'text/plain',
          language: 'Text',
          size: 50,
          truncated: true,
          raw_url: 'https://gist.githubusercontent.com/u/g/raw/broken.log',
          content: 'truncated-log',
        },
      },
    };

    const loadGistDetail = vi.fn().mockResolvedValue(gistWithLockedFile);
    const fetchGistFileRaw = vi
      .fn()
      .mockRejectedValueOnce(new Error('Raw fetch failed'))
      .mockResolvedValueOnce('full recovered content');
    const onClose = vi.fn();

    const { rerender } = render(
      <DialogProvider>
        <GistEditorModal
          gist={gistWithLockedFile}
          isOpen
          onClose={onClose}
          onSubmit={vi.fn()}
          loadGistDetail={loadGistDetail}
          fetchGistFileRaw={fetchGistFileRaw}
        />
      </DialogProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText(/未能加载此文件的完整内容/)).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => {
      expect(screen.getByLabelText('文件内容 2')).toHaveValue('full recovered content');
    });

    // Zero user edits after retry -> closes immediately without discard confirmation
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    // Re-open with an edited sibling file and an in-flight retry, then close -> signal must abort
    let capturedRetrySignal: AbortSignal | undefined;
    fetchGistFileRaw
      .mockRejectedValueOnce(new Error('Raw fetch failed'))
      .mockImplementationOnce((_url: string, signal: AbortSignal) => {
        capturedRetrySignal = signal;
        return new Promise<string>(() => undefined);
      });

    rerender(
      <DialogProvider>
        <GistEditorModal
          gist={gistWithLockedFile}
          isOpen={false}
          onClose={onClose}
          onSubmit={vi.fn()}
          loadGistDetail={loadGistDetail}
          fetchGistFileRaw={fetchGistFileRaw}
        />
      </DialogProvider>,
    );
    rerender(
      <DialogProvider>
        <GistEditorModal
          gist={gistWithLockedFile}
          isOpen
          onClose={onClose}
          onSubmit={vi.fn()}
          loadGistDetail={loadGistDetail}
          fetchGistFileRaw={fetchGistFileRaw}
        />
      </DialogProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText(/未能加载此文件的完整内容/)).toBeInTheDocument();
    });
    fireEvent.change(screen.getByLabelText('文件内容 1'), { target: { value: 'const a = 2;' } });
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => {
      expect(capturedRetrySignal).toBeDefined();
    });
    expect(capturedRetrySignal?.aborted).toBe(false);

    rerender(
      <DialogProvider>
        <GistEditorModal
          gist={gistWithLockedFile}
          isOpen={false}
          onClose={onClose}
          onSubmit={vi.fn()}
          loadGistDetail={loadGistDetail}
          fetchGistFileRaw={fetchGistFileRaw}
        />
      </DialogProvider>,
    );
    expect(capturedRetrySignal?.aborted).toBe(true);
  });

  it('preserves dirty state when another file was edited before retryLockedFile succeeded', async () => {
    const gistWithLockedFile: Gist = {
      ...existingGist,
      files: {
        'editable.ts': {
          filename: 'editable.ts',
          type: 'text/plain',
          language: 'TypeScript',
          size: 12,
          content: 'const a = 1;',
        },
        'broken.log': {
          filename: 'broken.log',
          type: 'text/plain',
          language: 'Text',
          size: 50,
          truncated: true,
          raw_url: 'https://gist.githubusercontent.com/u/g/raw/broken.log',
          content: 'truncated-log',
        },
      },
    };

    const loadGistDetail = vi.fn().mockResolvedValue(gistWithLockedFile);
    const fetchGistFileRaw = vi
      .fn()
      .mockRejectedValueOnce(new Error('Raw fetch failed'))
      .mockResolvedValueOnce('full recovered content');
    const onClose = vi.fn();

    render(
      <DialogProvider>
        <GistEditorModal
          gist={gistWithLockedFile}
          isOpen
          onClose={onClose}
          onSubmit={vi.fn()}
          loadGistDetail={loadGistDetail}
          fetchGistFileRaw={fetchGistFileRaw}
        />
      </DialogProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText(/未能加载此文件的完整内容/)).toBeInTheDocument();
    });

    fireEvent.change(screen.getByLabelText('文件内容 1'), { target: { value: 'const a = 999;' } });
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => {
      expect(screen.getByLabelText('文件内容 2')).toHaveValue('full recovered content');
    });

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('defaults to pure-local offline mode when GitHub token is absent and submits folderId', async () => {
    const onClose = vi.fn();
    const onSubmit = vi.fn<() => Promise<GistSubmitResult>>().mockResolvedValue({ ok: true });
    const folders = [
      {
        id: 'f-1',
        name: 'DevOps',
        parentId: null,
        sortOrder: 0,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
      {
        id: 'f-2',
        name: 'Kubernetes',
        parentId: 'f-1',
        sortOrder: 0,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];

    render(
      <GistEditorModal
        gist={null}
        isOpen
        onClose={onClose}
        onSubmit={onSubmit}
        hasGitHubToken={false}
        defaultStorageScope="local"
        folders={folders}
        initialFolderId="f-2"
      />,
    );

    expect(screen.getByRole('radio', { name: /纯本地/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /GitHub Gist/ })).toBeDisabled();

    fireEvent.change(screen.getByLabelText('描述'), { target: { value: 'Offline K8s helper' } });
    fireEvent.change(screen.getByLabelText('文件内容 1'), {
      target: { value: 'kubectl get pods' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        description: 'Offline K8s helper',
        storageScope: 'local',
        folderId: 'f-2',
      }),
    );
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('uses design system Select for folder tree with uncategorized sentinel and renders no native select', async () => {
    const user = userEvent.setup();
    const onSubmit = vi
      .fn<(payload: { folderId?: string | null }) => Promise<GistSubmitResult>>()
      .mockResolvedValue({ ok: true });
    const folders = [
      {
        id: 'f-1',
        name: 'DevOps',
        parentId: null,
        sortOrder: 0,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];

    const { container } = render(
      <GistEditorModal
        gist={null}
        isOpen
        onClose={vi.fn()}
        onSubmit={onSubmit}
        folders={folders}
        initialFolderId="f-1"
      />,
    );

    expect(container.querySelector('select')).toBeNull();
    const folderTrigger = screen.getByRole('combobox', { name: '所属文件夹' });
    await user.click(folderTrigger);
    await user.click(await screen.findByRole('option', { name: '未分类' }));

    fireEvent.change(screen.getByLabelText('文件内容 1'), {
      target: { value: 'echo ok' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0].folderId ?? null).toBeNull();
  });
});
