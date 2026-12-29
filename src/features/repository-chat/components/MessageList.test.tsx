import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MessageList } from './MessageList';
import type { Repository } from '../../../types';
import type { RepositoryChatMessage } from '../../../types/repositoryChat';
import type { RepositoryChatErrorKind } from '../hooks/useRepositoryChat';

const repository = {
  full_name: 'owner/repo',
  html_url: 'https://github.com/owner/repo',
} as Repository;

const answer = (
  content = 'Answer',
  overrides: Partial<RepositoryChatMessage> = {},
): RepositoryChatMessage => ({
  id: 'answer-1',
  sessionId: 'session-1',
  role: 'assistant',
  content,
  status: 'complete',
  evidenceIds: [],
  createdAt: '2026-11-01T00:00:00.000Z',
  ...overrides,
});

const renderMessages = (
  isAnswerCopyable: (message: RepositoryChatMessage) => boolean,
  options: {
    messages?: RepositoryChatMessage[];
    errorMessage?: string | null;
    errorKind?: RepositoryChatErrorKind | null;
    canRegenerate?: boolean;
    onCopy?: (message: RepositoryChatMessage) => void;
    onRetry?: () => void;
    onUpdateGitHubToken?: () => void;
  } = {},
) =>
  render(
    <MessageList
      repository={repository}
      messages={options.messages ?? [answer()]}
      toolEvents={[]}
      evidenceById={{}}
      feedbackById={{}}
      language="zh"
      isSending={false}
      canRegenerate={options.canRegenerate ?? true}
      errorMessage={options.errorMessage ?? null}
      errorKind={options.errorKind ?? null}
      onUpdateGitHubToken={options.onUpdateGitHubToken}
      isAnswerCopyable={isAnswerCopyable}
      onCopy={options.onCopy ?? vi.fn()}
      onEdit={vi.fn()}
      onRegenerate={vi.fn()}
      onRetry={options.onRetry ?? vi.fn()}
      onFeedback={vi.fn()}
    />,
  );

describe('MessageList', () => {
  it('hides copy for answers rejected by the copyability rule', () => {
    renderMessages(() => false);

    expect(screen.queryByLabelText('复制回答')).not.toBeInTheDocument();
  });

  it('shows copy for copyable answers', () => {
    renderMessages(() => true);

    expect(screen.getByLabelText('复制回答')).toBeInTheDocument();
  });

  it('renders aborted partial replies as remended Markdown with muted Stopped badge and Copy/Retry actions', () => {
    const onCopy = vi.fn();
    const onRetry = vi.fn();
    const abortedMessage = answer('### Partial heading\n\n```ts\nconst answer = 42;', {
      status: 'aborted',
    });

    const { container } = renderMessages(() => true, {
      messages: [abortedMessage],
      onCopy,
      onRetry,
    });

    expect(screen.getByText('Partial heading')).toBeInTheDocument();
    expect(container.querySelector('pre code')).toHaveTextContent('const answer = 42;');
    expect(container.textContent).not.toContain('▍');
    expect(screen.getByText('已停止')).toBeInTheDocument();
    expect(
      container.querySelector('.text-destructive.border-destructive\\/25'),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('复制回答'));
    expect(onCopy).toHaveBeenCalledWith(abortedMessage);

    fireEvent.click(screen.getByLabelText('重试'));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('renders a neutral stopped notice with Retry when aborted before any text arrived', () => {
    const onRetry = vi.fn();
    const emptyAborted = answer('', { status: 'aborted' });

    const { container } = renderMessages(() => false, {
      messages: [emptyAborted],
      onRetry,
    });

    const article = container.querySelector<HTMLElement>('article[data-message-role="assistant"]')!;
    expect(within(article).getByText('已停止生成。')).toBeInTheDocument();
    expect(container.querySelector('[aria-live="polite"]')).toHaveTextContent('已停止生成。');
    expect(container.querySelector('.lucide-circle-stop')).toBeInTheDocument();
    expect(container.querySelector('.border-destructive\\/25')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('复制回答')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('falls back to the neutral stopped notice when aborted content only has an unclosed inline token', () => {
    for (const raw of ['`', '[docs](https://example.com']) {
      const onRetry = vi.fn();
      const { container, unmount } = renderMessages(() => true, {
        messages: [answer(raw, { status: 'aborted' })],
        onRetry,
      });

      const article = container.querySelector<HTMLElement>(
        'article[data-message-role="assistant"]',
      )!;
      expect(within(article).getByText('已停止生成。')).toBeInTheDocument();
      expect(container.querySelector('.lucide-circle-stop')).toBeInTheDocument();
      expect(screen.queryByText('已停止')).not.toBeInTheDocument();
      expect(screen.queryByLabelText('复制回答')).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: '重试' }));
      expect(onRetry).toHaveBeenCalledOnce();
      unmount();
    }
  });

  it('preserves destructive error banner and shows Update token recovery action on GitHub auth error', () => {
    const onUpdateGitHubToken = vi.fn();
    const onRetry = vi.fn();
    const errored = answer('回答生成失败，请重试。', { status: 'error' });

    const { container } = renderMessages(() => false, {
      messages: [errored],
      errorMessage: 'GitHub Token 已过期或无效。请在通用设置中更新 Token 后重试。',
      errorKind: 'github_auth',
      onRetry,
      onUpdateGitHubToken,
    });

    const article = container.querySelector<HTMLElement>('article[data-message-role="assistant"]')!;
    expect(container.querySelector('.text-destructive')).toBeInTheDocument();
    expect(
      within(article).getByText('GitHub Token 已过期或无效。请在通用设置中更新 Token 后重试。'),
    ).toBeInTheDocument();
    expect(container.querySelector('[aria-live="assertive"]')).toHaveTextContent(
      'GitHub Token 已过期或无效。请在通用设置中更新 Token 后重试。',
    );

    fireEvent.click(screen.getByRole('button', { name: '更新 Token' }));
    expect(onUpdateGitHubToken).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('announces generating state once via polite LiveStatusRegion without spamming per-token updates', () => {
    const { container, rerender } = renderMessages(() => true, {
      messages: [answer('', { status: 'streaming' })],
    });

    const politeRegion = container.querySelector<HTMLElement>('[aria-live="polite"]')!;
    expect(politeRegion).not.toHaveAttribute('role');
    expect(politeRegion).toHaveTextContent('正在生成');

    // Streaming token updates keep the same status text rather than announcing every chunk
    rerender(
      <MessageList
        repository={repository}
        messages={[answer('Hello world', { status: 'streaming' })]}
        toolEvents={[]}
        evidenceById={{}}
        feedbackById={{}}
        language="zh"
        isSending
        canRegenerate={false}
        errorMessage={null}
        errorKind={null}
        isAnswerCopyable={() => true}
        onCopy={vi.fn()}
        onEdit={vi.fn()}
        onRegenerate={vi.fn()}
        onRetry={vi.fn()}
        onFeedback={vi.fn()}
      />,
    );
    expect(politeRegion).toHaveTextContent('正在生成');
    expect(politeRegion.textContent).not.toContain('Hello world');
  });
});
