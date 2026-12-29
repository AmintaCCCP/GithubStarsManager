import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useRepositoryCompare } from './useRepositoryCompare';
import { setExcludePersonalNotesFromRemoteAI } from '../../../services/aiPrivacySettings';
import type { AIConfig, Repository } from '../../../types';

const { generateChatTextStreamMock, toastMock, storeLanguageRef } = vi.hoisted(() => ({
  generateChatTextStreamMock: vi.fn(),
  toastMock: vi.fn(),
  storeLanguageRef: { current: 'en' as string },
}));

const aiConfig: AIConfig = {
  id: 'ai-1',
  name: 'Test AI',
  apiType: 'openai',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: 'sk-test',
  model: 'gpt-4o-mini',
  isActive: true,
};

vi.mock('../../../store/useAppStore', () => ({
  useAppStore: (
    selector: (state: {
      aiConfigs: AIConfig[];
      activeAIConfig: string;
      language: string;
      releases: never[];
      user: { id: number; login: string };
    }) => unknown,
  ) =>
    selector({
      aiConfigs: [aiConfig],
      activeAIConfig: aiConfig.id,
      language: storeLanguageRef.current,
      releases: [],
      user: { id: 1, login: 'tester' },
    }),
}));

vi.mock('../../../hooks/useDialog', () => ({
  useDialog: () => ({ toast: toastMock }),
}));

vi.mock('../../../services/aiService', () => ({
  AIService: class MockAIService {
    generateChatTextStream = generateChatTextStreamMock;
    generateChatText = vi.fn();
  },
  AIStreamUnsupportedError: class AIStreamUnsupportedError extends Error {},
  isAbortError: (err: unknown) => err instanceof Error && err.name === 'AbortError',
}));

const makeRepo = (id: number, fullName: string, notes?: string): Repository => ({
  id,
  name: fullName.split('/')[1] || fullName,
  full_name: fullName,
  description: `Repo ${fullName}`,
  html_url: `https://github.com/${fullName}`,
  stargazers_count: 100 * id,
  forks_count: 10 * id,
  forks: 10 * id,
  language: 'TypeScript',
  topics: [],
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  pushed_at: '2026-01-01T00:00:00Z',
  owner: { login: 'org', avatar_url: 'https://example.com/a.png' },
  custom_notes: notes,
});

describe('useRepositoryCompare', () => {
  const repos = [makeRepo(1, 'org/a', 'PRIVATE_COMPARE_NOTE'), makeRepo(2, 'org/b')];

  beforeEach(() => {
    localStorage.clear();
    storeLanguageRef.current = 'en';
    setExcludePersonalNotesFromRemoteAI(false);
    generateChatTextStreamMock.mockReset();
    toastMock.mockReset();
  });

  it('resets old turns on regenerateSummary and omits notes when privacy switch is enabled', async () => {
    setExcludePersonalNotesFromRemoteAI(true);
    generateChatTextStreamMock
      .mockResolvedValueOnce('First summary')
      .mockResolvedValueOnce('Follow-up answer')
      .mockResolvedValueOnce('Fresh summary');

    const { result } = renderHook(() => useRepositoryCompare(repos, true));

    await act(async () => {
      await result.current.generateSummary();
    });
    expect(generateChatTextStreamMock.mock.calls[0]?.[0]?.user).not.toContain(
      'PRIVATE_COMPARE_NOTE',
    );

    await act(async () => {
      await result.current.askFollowUp('Which is faster?');
    });
    expect(result.current.turns).toHaveLength(3);

    await act(async () => {
      await result.current.generateSummary();
    });
    expect(result.current.turns).toHaveLength(1);
    expect(result.current.turns[0]?.content).toBe('Fresh summary');
    expect(result.current.turns[0]?.kind).toBe('summary');
  });

  it('preserves partial streamed text as a stopped turn on stopGeneration', async () => {
    let resolveStream!: (value: string) => void;
    generateChatTextStreamMock.mockImplementationOnce(
      ({ onChunk }: { onChunk?: (delta: string) => void }) =>
        new Promise<string>((resolve) => {
          onChunk?.('Partial streaming');
          onChunk?.(' content');
          resolveStream = resolve;
        }),
    );

    const { result } = renderHook(() => useRepositoryCompare(repos, true));

    let runPromise!: Promise<void>;
    act(() => {
      runPromise = result.current.generateSummary();
    });

    expect(result.current.isGenerating).toBe(true);
    expect(result.current.streamingText).toBe('Partial streaming content');

    act(() => {
      result.current.stopGeneration();
    });

    expect(result.current.isGenerating).toBe(false);
    expect(result.current.turns).toHaveLength(1);
    expect(result.current.turns[0]?.status).toBe('stopped');
    expect(result.current.turns[0]?.content).toBe('Partial streaming content');

    resolveStream('Late chunk ignored');
    await act(async () => {
      await runPromise;
    });
    expect(result.current.turns).toHaveLength(1);
  });

  it('records failed follow-ups in place, retries without duplicating user turn, and restores to input', async () => {
    generateChatTextStreamMock
      .mockRejectedValueOnce(new Error('Network timeout'))
      .mockResolvedValueOnce('Recovered answer')
      .mockRejectedValueOnce(new Error('Rate limited'));

    const { result } = renderHook(() => useRepositoryCompare(repos, true));

    await act(async () => {
      await result.current.askFollowUp('Compare licenses');
    });

    expect(result.current.turns).toHaveLength(2);
    expect(result.current.turns[0]?.role).toBe('user');
    expect(result.current.turns[1]?.status).toBe('error');
    expect(result.current.turns[1]?.errorMessage).toBe(
      'The request timed out. Check your network connection and try again.',
    );

    const failedId = result.current.turns[1]!.id;
    await act(async () => {
      await result.current.retryTurn(failedId);
    });

    // No duplicate user turn!
    expect(result.current.turns).toHaveLength(2);
    expect(result.current.turns[0]?.content).toBe('Compare licenses');
    expect(result.current.turns[1]?.status).toBe('completed');
    expect(result.current.turns[1]?.content).toBe('Recovered answer');

    // Trigger another failure and restore to input
    await act(async () => {
      await result.current.askFollowUp('Compare maintenance');
    });
    expect(result.current.turns).toHaveLength(4);
    const secondFailedId = result.current.turns[3]!.id;

    let restored: string | null = null;
    act(() => {
      restored = result.current.restoreFailedTurn(secondFailedId);
    });
    expect(restored).toBe('Compare maintenance');
    expect(result.current.turns).toHaveLength(2);
  });

  it('uses Simplified Chinese system and user prompts for summary and follow-ups when UI language is zh', async () => {
    storeLanguageRef.current = 'zh';
    generateChatTextStreamMock
      .mockResolvedValueOnce('中文对比总结')
      .mockResolvedValueOnce('中文追问回答');

    const { result } = renderHook(() => useRepositoryCompare(repos, true));

    await act(async () => {
      await result.current.generateSummary();
    });

    const summaryCall = generateChatTextStreamMock.mock.calls[0]?.[0];
    expect(summaryCall?.system).toContain('简体中文');
    expect(summaryCall?.user).toContain('参与对比的仓库信息');
    expect(summaryCall?.user).toContain('选型对比总结');

    await act(async () => {
      await result.current.askFollowUp('哪个更适合生产环境？');
    });

    const followUpCall = generateChatTextStreamMock.mock.calls[1]?.[0];
    expect(followUpCall?.system).toContain('简体中文');
    expect(followUpCall?.user).toContain('历史对话');
    expect(followUpCall?.user).toContain('助手：中文对比总结');
    expect(followUpCall?.user).toContain('追问问题：哪个更适合生产环境？');
  });

  it('explicitly enforces English output when UI language is en and target language directive for other locales', async () => {
    storeLanguageRef.current = 'en';
    generateChatTextStreamMock.mockResolvedValueOnce('English summary');

    const { result: enResult } = renderHook(() => useRepositoryCompare(repos, true));
    await act(async () => {
      await enResult.current.generateSummary();
    });

    const enCall = generateChatTextStreamMock.mock.calls[0]?.[0];
    expect(enCall?.system).toContain('Write ALL user-facing output in English');
    expect(enCall?.user).toContain('Repositories under comparison:');

    storeLanguageRef.current = 'ja';
    generateChatTextStreamMock.mockResolvedValueOnce('日本語サマリー');

    const { result: jaResult } = renderHook(() => useRepositoryCompare(repos, true));
    await act(async () => {
      await jaResult.current.generateSummary();
    });

    const jaCall = generateChatTextStreamMock.mock.calls[1]?.[0];
    expect(jaCall?.system).toContain('Japanese (日本語)');
  });
});
