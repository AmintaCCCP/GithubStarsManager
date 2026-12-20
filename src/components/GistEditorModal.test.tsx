import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Gist } from '../types';
import type { GistSubmitResult } from '../features/gists/hooks/useGistActions';
import { GistEditorModal } from './GistEditorModal';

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

describe('GistEditorModal', () => {
  it('keeps the modal open, preserves unsaved edits, and displays an inline alert with Retry on failed update', async () => {
    const onClose = vi.fn();
    const onSubmit = vi.fn<() => Promise<GistSubmitResult>>()
      .mockResolvedValueOnce({
        ok: false,
        error: '更新 Gist 失败：403 Forbidden（请确认 token 已勾选 gist 权限，并在设置中重新输入 token 登录）',
      })
      .mockResolvedValueOnce({ ok: true });

    render(
      <GistEditorModal
        gist={existingGist}
        isOpen
        onClose={onClose}
        onSubmit={onSubmit}
      />,
    );

    const descriptionInput = screen.getByLabelText('描述') as HTMLInputElement;
    const filenameInput = screen.getByLabelText('文件名 1') as HTMLInputElement;
    const contentInput = screen.getByLabelText('文件内容 1') as HTMLTextAreaElement;

    fireEvent.change(descriptionInput, { target: { value: 'Updated compose snippet' } });
    fireEvent.change(filenameInput, { target: { value: 'compose.yml' } });
    fireEvent.change(contentInput, { target: { value: 'services:\n  postgres:\n    image: postgres:16' } });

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

    render(
      <GistEditorModal
        gist={null}
        isOpen
        onClose={onClose}
        onSubmit={onSubmit}
      />,
    );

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
    const onSubmit = vi.fn<() => Promise<GistSubmitResult>>()
      .mockResolvedValueOnce({ ok: false, error: '网络超时' })
      .mockImplementationOnce(() => new Promise<GistSubmitResult>(resolve => {
        resolveRetry = resolve;
      }));

    render(
      <GistEditorModal
        gist={existingGist}
        isOpen
        onClose={onClose}
        onSubmit={onSubmit}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('网络超时');

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());

    resolveRetry({ ok: true });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('clears a stale submit error when Retry is blocked by client-side validation', async () => {
    const onClose = vi.fn();
    const onSubmit = vi.fn<() => Promise<GistSubmitResult>>()
      .mockResolvedValueOnce({ ok: false, error: '网络超时' });

    render(
      <GistEditorModal
        gist={existingGist}
        isOpen
        onClose={onClose}
        onSubmit={onSubmit}
      />,
    );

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
    const onSubmit = vi.fn<() => Promise<GistSubmitResult>>()
      .mockImplementation(() => new Promise<GistSubmitResult>(resolve => {
        resolveSubmit = resolve;
      }));

    render(
      <GistEditorModal
        gist={null}
        isOpen
        onClose={onClose}
        onSubmit={onSubmit}
      />,
    );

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

    render(
      <GistEditorModal
        gist={null}
        isOpen
        onClose={onClose}
        onSubmit={onSubmit}
      />,
    );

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

    render(
      <GistEditorModal
        gist={null}
        isOpen
        onClose={onClose}
        onSubmit={onSubmit}
      />,
    );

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
});
