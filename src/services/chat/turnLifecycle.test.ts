import { describe, expect, it, vi } from 'vitest';
import type { AIConfig, Repository } from '../../types';
import type { RepositoryChatAgentBudget, RepositoryChatSession } from '../../types/repositoryChat';
import type { AIService } from '../aiService';
import {
  formatUnmetRequirementsNote,
  runRepositoryChatTurnLifecycle,
  type EvidenceToolbox,
  type RepositoryChatTurnInput,
} from './turnLifecycle';

const repository: Repository = {
  id: 1,
  name: 'demo',
  full_name: 'owner/demo',
  description: 'Demo repo',
  html_url: 'https://github.com/owner/demo',
  stargazers_count: 1,
  forks_count: 0,
  forks: 0,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  pushed_at: '2026-01-01T00:00:00.000Z',
  owner: { login: 'owner', avatar_url: 'https://example.com/avatar.png' },
  topics: [],
};

const session: RepositoryChatSession = {
  id: 's1',
  repoId: 1,
  repoFullName: 'owner/demo',
  sourceRefSha: 'abc123456789',
  title: 'Chat',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const aiConfig: AIConfig = {
  id: 'ai-1',
  name: 'Test',
  apiType: 'openai',
  baseUrl: 'https://example.com/v1',
  apiKey: 'key',
  model: 'model',
  isActive: true,
};

const budget: RepositoryChatAgentBudget = {
  maxTurns: 4,
  maxToolCalls: 12,
  maxReadFiles: 8,
  maxCodeReads: 3,
  maxNoProgressRounds: 2,
  maxDurationMs: 90_000,
};

const makeInput = (overrides: Partial<RepositoryChatTurnInput> = {}): RepositoryChatTurnInput => ({
  repository,
  session,
  messages: [],
  question: 'How does it work?',
  githubToken: 'token',
  aiConfig,
  language: 'en',
  maxToolsPerTurn: 12,
  ...overrides,
});

const makeToolbox = () => {
  const emitTurnMetrics = vi.fn();
  const toolbox = {
    budget,
    toolErrors: [],
    emit: vi.fn(),
    hasTime: () => true,
    remainingMs: () => 90_000,
    failBudget: vi.fn(),
    invokeTool: vi.fn(),
    callModelWithRetry: vi.fn(),
    recordLlmCall: vi.fn(),
    recordFirstToken: vi.fn(),
    emitTurnMetrics,
  } as unknown as EvidenceToolbox;
  return { toolbox, emitTurnMetrics };
};

describe('runRepositoryChatTurnLifecycle', () => {
  it('validates sourceRefSha, githubToken, and question before creating toolbox', async () => {
    const createEvidenceToolbox = vi.fn();
    const resolveTurnLimits = vi.fn(() => ({ budget, answerMaxTokens: 2048 }));
    const runLoop = vi.fn();

    await expect(
      runRepositoryChatTurnLifecycle(
        makeInput({ session: { ...session, sourceRefSha: '' } }),
        { resolveTurnLimits, createEvidenceToolbox },
        runLoop,
      ),
    ).rejects.toThrow('A pinned source SHA is required before asking this repository');

    await expect(
      runRepositoryChatTurnLifecycle(
        makeInput({ githubToken: '', language: 'zh' }),
        { resolveTurnLimits, createEvidenceToolbox },
        runLoop,
      ),
    ).rejects.toThrow('请先配置 GitHub token。');

    await expect(
      runRepositoryChatTurnLifecycle(
        makeInput({ question: '   ', language: 'en' }),
        { resolveTurnLimits, createEvidenceToolbox },
        runLoop,
      ),
    ).rejects.toThrow('Enter a question.');

    expect(createEvidenceToolbox).not.toHaveBeenCalled();
    expect(runLoop).not.toHaveBeenCalled();
  });

  it('initializes dependencies, runs the loop, and emits fallback turn_metrics in finally', async () => {
    const { toolbox, emitTurnMetrics } = makeToolbox();
    const fakeAi = {} as AIService;
    const result = await runRepositoryChatTurnLifecycle(
      makeInput(),
      {
        resolveTurnLimits: () => ({ budget, answerMaxTokens: 4096 }),
        createEvidenceToolbox: () => toolbox,
        createAIService: () => fakeAi,
      },
      async (_input, deps) => {
        expect(deps.ai).toBe(fakeAi);
        expect(deps.answerMaxTokens).toBe(4096);
        deps.state.rounds = 2;
        return { content: 'Answer', evidences: [] };
      },
    );

    expect(result).toEqual({ content: 'Answer', evidences: [] });
    expect(emitTurnMetrics).toHaveBeenCalledWith({
      fastPath: false,
      endReason: 'error',
      rounds: 2,
    });
  });

  it('records endReason=aborted when caller signal is aborted on throw', async () => {
    const { toolbox, emitTurnMetrics } = makeToolbox();
    const controller = new AbortController();
    controller.abort(new Error('user aborted'));

    await expect(
      runRepositoryChatTurnLifecycle(
        makeInput({ signal: controller.signal }),
        {
          resolveTurnLimits: () => ({ budget, answerMaxTokens: 4096 }),
          createEvidenceToolbox: () => toolbox,
          createAIService: () => ({}) as AIService,
        },
        async (_input, deps) => {
          deps.state.rounds = 3;
          throw new Error('aborted');
        },
      ),
    ).rejects.toThrow('aborted');

    expect(emitTurnMetrics).toHaveBeenCalledWith({
      fastPath: false,
      endReason: 'aborted',
      rounds: 3,
    });
  });
});

describe('formatUnmetRequirementsNote', () => {
  it('returns empty string when no requirements are unmet', () => {
    expect(formatUnmetRequirementsNote([], 'en')).toBe('');
    expect(formatUnmetRequirementsNote([], 'zh')).toBe('');
  });

  it('formats zh and non-zh unmet requirement notes consistently', () => {
    expect(formatUnmetRequirementsNote(['Windows support', 'CLI flags'], 'zh')).toBe(
      '\n\n未满足的回答要求（不得当作事实）：Windows support；CLI flags。请明确标注仍未证实的内容。',
    );
    expect(formatUnmetRequirementsNote(['Windows support', 'CLI flags'], 'en')).toBe(
      '\n\nUnmet answer requirements (do not present as facts): Windows support; CLI flags. Explicitly mark what remains unverified.',
    );
    expect(formatUnmetRequirementsNote(['CLI flags'], 'ja')).toBe(
      '\n\nUnmet answer requirements (do not present as facts): CLI flags. Explicitly mark what remains unverified.',
    );
  });
});
