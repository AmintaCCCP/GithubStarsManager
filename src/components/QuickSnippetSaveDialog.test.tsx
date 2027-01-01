import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  DeepLinkSnippetRequest,
  QuickSnippetPrefillResult,
} from '../features/repositories/hooks/useDesktopDeepLink';
import { QuickSnippetSaveDialog } from './QuickSnippetSaveDialog';

vi.mock('../store/useAppStore', () => ({
  useAppStore: (selector?: (s: { language: string }) => unknown) => {
    const state = { language: 'zh' };
    return selector ? selector(state) : state;
  },
}));

const baseRequest: DeepLinkSnippetRequest = {
  id: 'req-1',
  gistUrl: 'https://gist.github.com/octocat/abc123',
  gistId: 'abc123',
  title: '',
  filename: 'snippet.txt',
  content: '',
  isPublic: false,
};

describe('QuickSnippetSaveDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows inline error with Retry on fetch failure, unlocks inputs for manual save, and retries successfully', async () => {
    const user = userEvent.setup();
    const onFetchGist = vi
      .fn<(gistId: string) => Promise<QuickSnippetPrefillResult>>()
      .mockResolvedValueOnce({
        ok: false,
        errorCode: 'permission',
        errorMessage: 'GitHub 拒绝了此 Token（403），需开启 Gists 读写权限。',
      })
      .mockResolvedValueOnce({
        ok: true,
        description: 'Recovered Gist',
        filename: 'hello.ts',
        content: 'console.log("hi");',
        isPublic: true,
        files: [{ filename: 'hello.ts', content: 'console.log("hi");', truncated: false }],
        totalFiles: 1,
      });
    const onSave = vi.fn().mockResolvedValue(true);

    render(
      <QuickSnippetSaveDialog
        request={baseRequest}
        onFetchGist={onFetchGist}
        onSave={onSave}
        onClose={vi.fn()}
      />,
    );

    const errorAlert = await screen.findByTestId('quick-snippet-fetch-error');
    expect(within(errorAlert).getByText(/403/)).toBeInTheDocument();

    // Inputs are unlocked after fetch failure so user can manually paste and submit
    const contentArea = screen.getByLabelText('代码内容');
    expect(contentArea).not.toBeDisabled();

    // Click Retry before typing -> re-fetches and populates form
    await user.click(within(errorAlert).getByRole('button', { name: '重试拉取' }));

    await waitFor(() => {
      expect(screen.queryByTestId('quick-snippet-fetch-error')).toBeNull();
    });
    expect(screen.getByLabelText('文件名')).toHaveValue('hello.ts');
    expect(contentArea).toHaveValue('console.log("hi");');
    expect(screen.getByRole('button', { name: '保存为 Gist' })).not.toBeDisabled();
  });

  it('allows manual input and submission immediately after fetch failure', async () => {
    const user = userEvent.setup();
    const onFetchGist = vi.fn().mockResolvedValue({
      ok: false,
      errorCode: 'not-found',
      errorMessage: '未找到该 Gist（404）',
    });
    const onSave = vi.fn().mockResolvedValue(true);

    render(
      <QuickSnippetSaveDialog
        request={baseRequest}
        onFetchGist={onFetchGist}
        onSave={onSave}
        onClose={vi.fn()}
      />,
    );

    await screen.findByTestId('quick-snippet-fetch-error');
    const contentArea = screen.getByLabelText('代码内容');
    await user.type(contentArea, 'echo hello');

    const saveButton = screen.getByRole('button', { name: '保存为 Gist' });
    expect(saveButton).not.toBeDisabled();
    await user.click(saveButton);

    expect(onSave).toHaveBeenCalledWith({
      description: '',
      filename: 'snippet.txt',
      content: 'echo hello',
      isPublic: false,
    });
  });

  it('displays multi-file selector, switches files, and guards manually edited content against silent overwrite', async () => {
    const user = userEvent.setup();
    const onFetchGist = vi.fn().mockResolvedValue({
      ok: true,
      description: 'Multi',
      filename: 'first.sh',
      content: 'echo 1',
      isPublic: false,
      files: [
        { filename: 'first.sh', content: 'echo 1', truncated: false },
        { filename: 'second.py', content: 'print(2)', truncated: false },
      ],
      totalFiles: 2,
    });

    render(
      <QuickSnippetSaveDialog
        request={baseRequest}
        onFetchGist={onFetchGist}
        onSave={vi.fn().mockResolvedValue(true)}
        onClose={vi.fn()}
      />,
    );

    const multiBar = await screen.findByTestId('quick-snippet-multi-file-bar');
    expect(within(multiBar).getByText(/2 个文件/)).toBeInTheDocument();

    const select = screen.getByLabelText('选择要保存的文件');
    const filenameInput = screen.getByLabelText('文件名');
    const contentArea = screen.getByLabelText('代码内容');

    // Unedited switch updates immediately
    await user.selectOptions(select, '1');
    expect(filenameInput).toHaveValue('second.py');
    expect(contentArea).toHaveValue('print(2)');

    // Manually edit content, then try switching back to file 0 -> shows overwrite confirmation
    await user.type(contentArea, '\n# user edit');
    await user.selectOptions(select, '0');

    const confirmBar = await screen.findByTestId('quick-snippet-overwrite-confirm');
    expect(contentArea).toHaveValue('print(2)\n# user edit');

    // Canceling keeps edits
    await user.click(within(confirmBar).getByRole('button', { name: '保留当前内容' }));
    expect(screen.queryByTestId('quick-snippet-overwrite-confirm')).toBeNull();
    expect(contentArea).toHaveValue('print(2)\n# user edit');

    // Confirming overwrites with selected file
    await user.selectOptions(select, '0');
    const confirmBar2 = await screen.findByTestId('quick-snippet-overwrite-confirm');
    await user.click(within(confirmBar2).getByRole('button', { name: '确认覆盖' }));
    expect(filenameInput).toHaveValue('first.sh');
    expect(contentArea).toHaveValue('echo 1');
  });
});
