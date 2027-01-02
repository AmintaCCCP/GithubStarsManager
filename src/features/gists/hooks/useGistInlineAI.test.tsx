import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { extractCodeBlockFromAIResponse, useGistInlineAI } from './useGistInlineAI';
import { MAX_TEMPLATE_CONTENT_LENGTH } from '../application/gistTemplate';

const { streamMock, chatMock, MockAIStreamUnsupportedError } = vi.hoisted(() => {
  class HoistedAIStreamUnsupportedError extends Error {
    constructor(message = 'stream unsupported') {
      super(message);
      this.name = 'AIStreamUnsupportedError';
    }
  }
  return {
    streamMock: vi.fn(),
    chatMock: vi.fn(),
    MockAIStreamUnsupportedError: HoistedAIStreamUnsupportedError,
  };
});

vi.mock('../../../services/aiService', () => ({
  AIService: vi.fn().mockImplementation(function MockAIService() {
    return {
      generateChatTextStream: streamMock,
      generateChatText: chatMock,
    };
  }),
  AIStreamUnsupportedError: MockAIStreamUnsupportedError,
}));

const mockStoreState = {
  language: 'zh',
  aiConfigs: [
    {
      id: 'ai-1',
      name: 'OpenAI',
      apiType: 'openai' as const,
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test-key',
      model: 'gpt-4o-mini',
      isActive: true,
    },
  ],
  activeAIConfig: 'ai-1' as string | null,
};

vi.mock('../../../store/useAppStore', () => ({
  useAppStore: Object.assign(
    (selector: (state: typeof mockStoreState) => unknown) => selector(mockStoreState),
    {
      getState: () => mockStoreState,
    },
  ),
}));

describe('useGistInlineAI', () => {
  beforeEach(() => {
    streamMock.mockReset();
    chatMock.mockReset();
    mockStoreState.activeAIConfig = 'ai-1';
  });

  it('extracts fenced code blocks and strips unclosed leading fences in fallbackRaw mode', () => {
    expect(
      extractCodeBlockFromAIResponse('Here is the fix:\n```ts\nconst x = 1;\n```\nDone.'),
    ).toBe('const x = 1;');
    expect(extractCodeBlockFromAIResponse('No code block here')).toBeNull();
    expect(extractCodeBlockFromAIResponse('```ts\nconst partial = 2;', true)).toBe(
      'const partial = 2;',
    );
  });

  it('streams chunks into assistant message and preserves partial content on stop()', async () => {
    let resolveStream!: (text: string) => void;
    streamMock.mockImplementation(
      ({ onChunk, signal }: { onChunk: (d: string) => void; signal: AbortSignal }) =>
        new Promise<string>((resolve, reject) => {
          onChunk('Hello ');
          onChunk('world');
          signal.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
          resolveStream = resolve;
        }),
    );

    const { result } = renderHook(() =>
      useGistInlineAI({
        fileKey: 'g1:demo.ts',
        filename: 'demo.ts',
        language: 'TypeScript',
        content: 'const a = 1;',
      }),
    );

    let promise!: Promise<string | null>;
    act(() => {
      promise = result.current.runPreset('explain');
    });

    expect(result.current.isStreaming).toBe(true);
    expect(result.current.latestAssistantMessage?.content).toBe('Hello world');

    act(() => {
      result.current.stop();
    });

    await act(async () => {
      await promise;
    });

    expect(result.current.isStreaming).toBe(false);
    expect(result.current.latestAssistantMessage?.content).toBe('Hello world');
    expect(result.current.latestAssistantMessage?.isStopped).toBe(true);
    expect(typeof resolveStream).toBe('function');
  });

  it('falls back to generateChatText when provider throws AIStreamUnsupportedError', async () => {
    streamMock.mockRejectedValue(new MockAIStreamUnsupportedError());
    chatMock.mockResolvedValue('Fallback full answer');

    const { result } = renderHook(() =>
      useGistInlineAI({
        fileKey: 'g1:demo.ts',
        filename: 'demo.ts',
        content: 'const a = 1;',
      }),
    );

    await act(async () => {
      await result.current.askCustom('Summarize this');
    });

    expect(chatMock).toHaveBeenCalledTimes(1);
    expect(result.current.latestAssistantMessage?.content).toBe('Fallback full answer');
    expect(result.current.error).toBeNull();
  });

  it('resets messages when fileKey changes and blocks files exceeding 512 KiB', async () => {
    streamMock.mockResolvedValue('Answer');

    const { result, rerender } = renderHook(
      ({ fileKey, content }: { fileKey: string; content: string }) =>
        useGistInlineAI({
          fileKey,
          filename: 'demo.ts',
          content,
        }),
      { initialProps: { fileKey: 'g1:a.ts', content: 'const a = 1;' } },
    );

    await act(async () => {
      await result.current.runPreset('explain');
    });
    expect(result.current.messages).toHaveLength(2);

    rerender({ fileKey: 'g1:b.ts', content: 'x'.repeat(MAX_TEMPLATE_CONTENT_LENGTH + 1) });
    expect(result.current.messages).toHaveLength(0);
    expect(result.current.isTooLarge).toBe(true);

    await act(async () => {
      const res = await result.current.runPreset('explain');
      expect(res).toBeNull();
    });
    expect(streamMock).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBeTruthy();
  });
});
