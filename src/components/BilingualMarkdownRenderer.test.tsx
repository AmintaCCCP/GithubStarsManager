import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import BilingualMarkdownRenderer, {
  type BilingualMarkdownRendererHandle,
  type TranslationStatus,
} from './BilingualMarkdownRenderer';

const translateBatchMock = vi.fn();

vi.mock('../features/settings/hooks/useTranslationActions', () => ({
  useTranslationActions: () => ({
    translateBatch: translateBatchMock,
    isTranslating: false,
    progress: { current: 0, total: 0 },
    canTranslate: true,
    isConfigured: true,
    activeProviderLabel: 'Test Provider',
  }),
}));

describe('BilingualMarkdownRenderer error recovery', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('renders InlineErrorState with localized copy and retries translation on click', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const user = userEvent.setup();
    const ref = createRef<BilingualMarkdownRendererHandle>();

    translateBatchMock
      .mockRejectedValueOnce(new Error('Request timed out after 30000ms'))
      .mockResolvedValueOnce([
        {
          original: '你好世界，这是一段测试文本。',
          translated: 'Hello world, this is a test text.',
          fromCache: false,
        },
      ]);

    try {
      render(
        <BilingualMarkdownRenderer
          ref={ref}
          markdown="你好世界，这是一段测试文本。"
          language="en"
        />,
      );

      await act(async () => {
        await ref.current?.translate();
      });

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('The request timed out');
      expect(alert).not.toHaveTextContent('30000ms');
      expect(consoleErrorSpy).toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: /Retry|重试/ }));

      expect(translateBatchMock).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it('resets silently to idle on AbortError without rendering an error alert', async () => {
    const ref = createRef<BilingualMarkdownRendererHandle>();
    const statuses: TranslationStatus[] = [];

    translateBatchMock.mockRejectedValueOnce(
      new DOMException('The operation was aborted.', 'AbortError'),
    );

    render(
      <BilingualMarkdownRenderer
        ref={ref}
        markdown="你好世界，这是一段测试文本。"
        language="en"
        onStatusChange={(status) => statuses.push(status)}
      />,
    );

    await act(async () => {
      await ref.current?.translate();
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(statuses[statuses.length - 1]).toBe('idle');
  });
});
