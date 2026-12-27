import { describe, expect, it, vi } from 'vitest';
import {
  buildGlobalChatPrompt,
  normalizeGlobalCitations,
  recallLocalStarredCandidates,
  runGlobalChatTurn,
} from './globalChatRunner';
import type { AIConfig, Repository } from '../../../types';

const { generateChatTextStreamMock, generateChatTextMock } = vi.hoisted(() => ({
  generateChatTextStreamMock: vi.fn(),
  generateChatTextMock: vi.fn(),
}));

vi.mock('../../../services/aiService', () => ({
  AIService: class MockAIService {
    generateChatTextStream = generateChatTextStreamMock;
    generateChatText = generateChatTextMock;
  },
  AIStreamUnsupportedError: class AIStreamUnsupportedError extends Error {},
}));

const makeRepo = (overrides: Partial<Repository>): Repository => ({
  id: 1,
  name: 'prometheus-lite',
  full_name: 'ops/prometheus-lite',
  description: 'Lightweight self-hosted monitoring and alerting stack',
  html_url: 'https://github.com/ops/prometheus-lite',
  stargazers_count: 4200,
  forks_count: 310,
  forks: 310,
  language: 'Go',
  topics: ['monitoring', 'self-hosted', 'docker'],
  created_at: '2025-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  pushed_at: '2026-01-01T00:00:00Z',
  owner: { login: 'ops', avatar_url: 'https://example.com/ops.png' },
  custom_notes: 'PRIVATE_NOTE_ALPHA',
  ...overrides,
});

const aiConfig: AIConfig = {
  id: 'ai-1',
  name: 'Test AI',
  apiType: 'openai',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: 'sk-test',
  model: 'gpt-4o-mini',
  isActive: true,
};

describe('globalChatRunner', () => {
  it('recalls relevant starred repositories locally', () => {
    const repos = [
      makeRepo({ id: 1, name: 'prometheus-lite', full_name: 'ops/prometheus-lite' }),
      makeRepo({
        id: 2,
        name: 'react-table',
        full_name: 'ui/react-table',
        description: 'Headless UI table library',
        language: 'TypeScript',
        topics: ['react', 'ui'],
      }),
    ];

    const candidates = recallLocalStarredCandidates('self-hosted monitoring', repos, { limit: 5 });
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates[0]?.repository.full_name).toBe('ops/prometheus-lite');
  });

  it('omits personal notes from prompt when excludePersonalNotes is true', () => {
    const repository = makeRepo({});
    const candidates = [
      {
        repository,
        source: 'local-library' as const,
        score: 1,
        excerpt: repository.description ?? '',
      },
    ];

    const included = buildGlobalChatPrompt({
      question: 'Which monitoring tool?',
      candidates,
      history: [],
      language: 'en',
      excludePersonalNotes: false,
    });
    expect(included.user).toContain('PRIVATE_NOTE_ALPHA');

    const excluded = buildGlobalChatPrompt({
      question: 'Which monitoring tool?',
      candidates,
      history: [],
      language: 'en',
      excludePersonalNotes: true,
    });
    expect(excluded.user).not.toContain('PRIVATE_NOTE_ALPHA');
  });

  it('normalizes numeric citations like [1] to inline repo citations', () => {
    const candidates = [
      {
        repository: makeRepo({ id: 1, full_name: 'ops/prometheus-lite' }),
        source: 'local-library' as const,
        score: 1,
        excerpt: 'Monitoring',
      },
      {
        repository: makeRepo({ id: 2, full_name: 'ops/loki-mini' }),
        source: 'local-library' as const,
        score: 0.9,
        excerpt: 'Logging',
      },
    ];
    expect(normalizeGlobalCitations('Use [1] with [2] for logs.', candidates)).toBe(
      'Use `ops/prometheus-lite` with `ops/loki-mini` for logs.',
    );
  });

  it('runs a global chat turn, emits turn_metrics, and returns cross-repo evidence without README.md path', async () => {
    generateChatTextStreamMock.mockImplementationOnce(
      async ({ onChunk }: { onChunk?: (delta: string) => void }) => {
        onChunk?.('Try [1]');
        return 'Try [1] for monitoring.';
      },
    );

    const onAnswerChunk = vi.fn();
    const onToolEvent = vi.fn();
    const result = await runGlobalChatTurn({
      question: 'monitoring tools',
      repositories: [
        makeRepo({}),
        makeRepo({
          id: 2,
          name: 'bare-monitor',
          full_name: 'ops/bare-monitor',
          description: null,
          ai_summary: undefined,
          custom_description: undefined,
          topics: ['monitoring'],
        }),
      ],
      messages: [],
      aiConfig,
      language: 'en',
      excludePersonalNotes: true,
      signal: new AbortController().signal,
      onAnswerChunk,
      onToolEvent,
    });

    expect(result.content).toContain('`ops/prometheus-lite`');
    expect(result.evidences).toHaveLength(2);
    expect(result.evidences[0]?.repoFullName).toBe('ops/prometheus-lite');
    expect(result.evidences[0]?.source).toBe('local-library');
    expect(result.evidences[0]?.path).toBeUndefined();
    expect(result.evidences[0]?.sourceLabel).toBe('local-summary');
    expect(result.evidences[1]?.path).toBeUndefined();
    expect(result.evidences[1]?.sourceLabel).toBe('local-metadata');
    expect(onAnswerChunk).toHaveBeenCalled();

    const metricsEvent = onToolEvent.mock.calls
      .map((call) => call[0] as { toolName: string; detail?: string; resultSize?: number })
      .find((event) => event.toolName === 'turn_metrics');
    expect(metricsEvent).toBeDefined();
    expect(metricsEvent?.resultSize).toBe(2);
    const parsedMetrics = JSON.parse(metricsEvent?.detail ?? '{}') as {
      llmCalls: number;
      toolCalls: number;
      rounds: number;
      ttftMs?: number;
      totalMs: number;
      endReason: string;
    };
    expect(parsedMetrics.llmCalls).toBe(1);
    expect(parsedMetrics.toolCalls).toBe(1);
    expect(parsedMetrics.rounds).toBe(1);
    expect(typeof parsedMetrics.ttftMs).toBe('number');
    expect(parsedMetrics.totalMs).toBeGreaterThanOrEqual(0);
    expect(parsedMetrics.endReason).toBe('global_recall_complete');
  });
});
