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

describe('BilingualMarkdownRenderer concurrent scheduling', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('dispatches html and plain sub-batches concurrently within a slice and reports monotonic progress', async () => {
    const ref = createRef<BilingualMarkdownRendererHandle>();
    const progressEvents: Array<{ current: number; total: number }> = [];
    const startedTypes: string[] = [];

    let resolveHtml!: (value: Array<{ translatedText: string; detectedLanguage: string }>) => void;
    let resolvePlain!: (value: Array<{ translatedText: string; detectedLanguage: string }>) => void;

    translateBatchMock.mockImplementation(
      (
        _texts: string[],
        _to: string,
        _from: string | undefined,
        _signal: AbortSignal | undefined,
        textType?: 'html' | 'plain',
      ) => {
        startedTypes.push(textType ?? 'plain');
        if (textType === 'html') {
          return new Promise((resolve) => {
            resolveHtml = resolve;
          });
        }
        return new Promise((resolve) => {
          resolvePlain = resolve;
        });
      },
    );

    const markdown = [
      'Run `npm install` to install all project dependencies quickly.',
      '',
      'This is a plain English paragraph without any inline code blocks.',
    ].join('\n');

    render(
      <BilingualMarkdownRenderer
        ref={ref}
        markdown={markdown}
        language="zh"
        onProgress={(current, total) => progressEvents.push({ current, total })}
      />,
    );

    let translatePromise!: Promise<void>;
    await act(async () => {
      translatePromise = ref.current!.translate();
      // 让微任务队列启动两个子批次的 translateBatch 调用
      await Promise.resolve();
    });

    // 同一切片内 html 与 plain 在彼此未完成前即已同时发起
    expect(startedTypes).toEqual(['html', 'plain']);
    expect(translateBatchMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      // 故意让 plain 先于 html 返回，验证进度单调递增且译文正确落位
      resolvePlain([
        { translatedText: '这是一个不含行内代码的普通英文段落。', detectedLanguage: '' },
      ]);
      await Promise.resolve();
      resolveHtml([
        {
          translatedText: '运行 <code>npm install</code> 以快速安装全部项目依赖。',
          detectedLanguage: '',
        },
      ]);
      await translatePromise;
    });

    expect(ref.current?.getStatus()).toBe('translated');
    expect(progressEvents.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < progressEvents.length; i++) {
      expect(progressEvents[i].current).toBeGreaterThanOrEqual(progressEvents[i - 1].current);
    }
    expect(progressEvents[progressEvents.length - 1]).toEqual({ current: 2, total: 2 });
  });

  it('schedules outer slices with bounded concurrency across more than 10 segments', async () => {
    const ref = createRef<BilingualMarkdownRendererHandle>();
    const progressEvents: Array<{ current: number; total: number }> = [];
    const resolvers: Array<() => void> = [];
    let notifyThirdStarted!: () => void;
    const thirdStarted = new Promise<void>((resolve) => {
      notifyThirdStarted = resolve;
    });
    let inFlight = 0;
    let maxInFlight = 0;

    translateBatchMock.mockImplementation(async (texts: string[]) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      if (resolvers.length === 2) {
        notifyThirdStarted();
      }
      await new Promise<void>((resolve) => {
        resolvers.push(resolve);
      });
      inFlight -= 1;
      return texts.map((text) => ({ translatedText: `译:${text}`, detectedLanguage: '' }));
    });

    // 25 个纯文本段落 -> 3 个切片（10 + 10 + 5），外层切片并发上限为 2
    const markdown = Array.from(
      { length: 25 },
      (_, i) => `English documentation paragraph number ${i + 1} for concurrency verification.`,
    ).join('\n\n');

    render(
      <BilingualMarkdownRenderer
        ref={ref}
        markdown={markdown}
        language="zh"
        onProgress={(current, total) => progressEvents.push({ current, total })}
      />,
    );

    let translatePromise!: Promise<void>;
    await act(async () => {
      translatePromise = ref.current!.translate();
      await Promise.resolve();
    });

    expect(translateBatchMock).toHaveBeenCalledTimes(2);
    expect(maxInFlight).toBe(2);

    await act(async () => {
      // 先完成第 2 个切片，等待第 3 个切片真正启动
      resolvers[1]();
      await thirdStarted;
      expect(translateBatchMock).toHaveBeenCalledTimes(3);
      expect(maxInFlight).toBe(2);

      resolvers[0]();
      resolvers[2]();
      await translatePromise;
    });

    expect(ref.current?.getStatus()).toBe('translated');
    for (let i = 1; i < progressEvents.length; i++) {
      expect(progressEvents[i].current).toBeGreaterThanOrEqual(progressEvents[i - 1].current);
    }
    expect(progressEvents[progressEvents.length - 1]).toEqual({ current: 25, total: 25 });
  });
});
