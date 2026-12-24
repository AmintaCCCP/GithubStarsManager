import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AIConfig, Repository } from '../../types';
import type { RepositoryChatSession, ToolEvidence } from '../../types/repositoryChat';
import type { AIService } from '../aiService';
import type { GitHubApiService } from '../githubApi';
import { META_TARGETS } from '../repositoryChatMetaSources';
import { runPreflightAndLoadTree } from './preflight';
import type {
  EvidenceCoverageResult,
  EvidenceToolbox,
  RepositoryChatTurnInput,
} from './turnLifecycle';

const mockReadRepositoryTreeWithCache = vi.fn();

vi.mock('./cache', () => ({
  readRepositoryTreeWithCache: (...args: unknown[]) => mockReadRepositoryTreeWithCache(...args),
}));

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

const sampleEvidence: ToolEvidence = {
  id: 'ev-1',
  source: 'github',
  repoFullName: 'owner/demo',
  refSha: session.sourceRefSha,
  path: 'README.md',
  lineStart: 1,
  lineEnd: 5,
  url: 'https://github.com/owner/demo/blob/abc123456789/README.md#L1-L5',
  excerpt: '# Demo',
  retrievedAt: '2026-01-01T00:00:00.000Z',
};

const approvedCoverage: EvidenceCoverageResult = {
  gate: {
    sufficient: true,
    confidence: 0.9,
    reason: 'Covered by prior evidence',
    requirements: [],
    missing: [],
    nextAction: 'answer',
    recommendedTargets: [],
  },
  requirements: [
    {
      requirementId: 'explicit-1',
      kind: 'explicit',
      requirement: 'question',
      status: 'verified',
      evidence: ['/README.md - 1-5'],
    },
  ],
  missing: [],
};

const makeInput = (question = 'How does it work?'): RepositoryChatTurnInput => ({
  repository,
  session,
  messages: [],
  question,
  githubToken: 'token',
  aiConfig,
  language: 'en',
  maxToolsPerTurn: 12,
});

const makeCtx = () => {
  const emit = vi.fn();
  const emitTurnMetrics = vi.fn();
  const invokeTool = vi.fn(
    async (
      _name,
      _params,
      _summary,
      _stage,
      _round,
      _detail,
      action: (signal: AbortSignal) => Promise<unknown>,
    ) => {
      try {
        return { ok: true as const, value: await action(new AbortController().signal) };
      } catch (error) {
        return {
          ok: false as const,
          errorCode: 'tool_error' as const,
          message: (error as Error).message,
        };
      }
    },
  );
  const ctx = {
    budget: {
      maxTurns: 4,
      maxToolCalls: 12,
      maxReadFiles: 8,
      maxCodeReads: 3,
      maxNoProgressRounds: 2,
      maxDurationMs: 90_000,
    },
    toolErrors: [],
    emit,
    hasTime: () => true,
    remainingMs: () => 90_000,
    failBudget: vi.fn(),
    invokeTool,
    callModelWithRetry: vi.fn(),
    recordLlmCall: vi.fn(),
    recordFirstToken: vi.fn(),
    emitTurnMetrics,
  } as unknown as EvidenceToolbox;
  return { ctx, emit, emitTurnMetrics, invokeTool };
};

describe('runPreflightAndLoadTree', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('skips preflight when priorEvidences is empty and emits truncation warning when enabled', async () => {
    const { ctx, emit } = makeCtx();
    const resolvePreflightQuestion = vi.fn();
    const evaluateCoverage = vi.fn();
    mockReadRepositoryTreeWithCache.mockResolvedValue({
      ref: session.sourceRefSha,
      truncated: true,
      entries: [{ path: 'README.md', type: 'blob' }],
    });

    const result = await runPreflightAndLoadTree({
      input: makeInput(),
      ai: {} as AIService,
      ctx,
      github: {} as GitHubApiService,
      owner: 'owner',
      repo: 'demo',
      answerMaxTokens: 2048,
      priorEvidences: [],
      evidences: [],
      documents: new Map(),
      metaSet: new Set(META_TARGETS),
      metaFetched: new Set(),
      resolvePreflightQuestion,
      evaluateCoverage,
      isCoverageApproved: () => true,
      synthesizeAnswer: vi.fn(),
      insufficientResponse: vi.fn(),
      formatCoverageEvent: () => ({ paramSummary: 'check', detail: 'ok' }),
      warnOnTreeTruncated: true,
    });

    expect(resolvePreflightQuestion).not.toHaveBeenCalled();
    expect(evaluateCoverage).not.toHaveBeenCalled();
    expect(result).toEqual({
      kind: 'tree_loaded',
      tree: {
        ref: session.sourceRefSha,
        truncated: true,
        entries: [{ path: 'README.md', type: 'blob' }],
      },
    });
    expect(emit).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: 'read_repo_tree',
        paramSummary: 'Read pinned-SHA file tree (truncated by GitHub)',
      }),
    );
  });

  it('synthesizes an early answer on approved prior-evidence coverage and calls onCoverage before emit', async () => {
    const { ctx, emit, emitTurnMetrics } = makeCtx();
    const callOrder: string[] = [];
    emit.mockImplementation(() => callOrder.push('emit'));
    const onCoverage = vi.fn(() => callOrder.push('onCoverage'));
    const synthesizeAnswer = vi.fn(async () => 'Verified early answer `/README.md - 1-5`');

    const result = await runPreflightAndLoadTree({
      input: makeInput(),
      ai: {} as AIService,
      ctx,
      github: {} as GitHubApiService,
      owner: 'owner',
      repo: 'demo',
      answerMaxTokens: 2048,
      priorEvidences: [sampleEvidence],
      evidences: [sampleEvidence],
      documents: new Map(),
      metaSet: new Set(META_TARGETS),
      metaFetched: new Set(),
      resolvePreflightQuestion: async () => 'How does demo work?',
      evaluateCoverage: async () => approvedCoverage,
      isCoverageApproved: () => true,
      synthesizeAnswer,
      insufficientResponse: vi.fn(),
      onCoverage,
      formatCoverageEvent: () => ({ paramSummary: 'prior check', detail: 'confirmed' }),
    });

    expect(callOrder).toEqual(['onCoverage', 'emit']);
    expect(synthesizeAnswer).toHaveBeenCalledTimes(1);
    expect(emitTurnMetrics).toHaveBeenCalledWith({
      fastPath: false,
      endReason: 'prior_evidence',
      rounds: 0,
    });
    expect(result).toEqual({
      kind: 'early_return',
      result: { content: 'Verified early answer `/README.md - 1-5`', evidences: [sampleEvidence] },
    });
    expect(mockReadRepositoryTreeWithCache).not.toHaveBeenCalled();
  });

  it('falls through to tree loading when meta intent targets have not been fetched yet', async () => {
    const { ctx } = makeCtx();
    const synthesizeAnswer = vi.fn();
    mockReadRepositoryTreeWithCache.mockResolvedValue({
      ref: session.sourceRefSha,
      truncated: false,
      entries: [{ path: 'README.md', type: 'blob' }],
    });

    const result = await runPreflightAndLoadTree({
      input: makeInput('What changed in the latest release?'),
      ai: {} as AIService,
      ctx,
      github: {} as GitHubApiService,
      owner: 'owner',
      repo: 'demo',
      answerMaxTokens: 2048,
      priorEvidences: [sampleEvidence],
      evidences: [sampleEvidence],
      documents: new Map(),
      metaSet: new Set(META_TARGETS),
      metaFetched: new Set(),
      evaluateCoverage: async () => approvedCoverage,
      isCoverageApproved: () => true,
      synthesizeAnswer,
      insufficientResponse: vi.fn(),
      formatCoverageEvent: () => ({ paramSummary: 'prior check', detail: 'confirmed' }),
    });

    expect(synthesizeAnswer).not.toHaveBeenCalled();
    expect(result.kind).toBe('tree_loaded');
  });

  it('returns early_return with insufficientResponse and tree_read_failed metrics on tree error', async () => {
    const { ctx, emitTurnMetrics } = makeCtx();
    mockReadRepositoryTreeWithCache.mockRejectedValue(new Error('tree unavailable'));

    const result = await runPreflightAndLoadTree({
      input: makeInput(),
      ai: {} as AIService,
      ctx,
      github: {} as GitHubApiService,
      owner: 'owner',
      repo: 'demo',
      answerMaxTokens: 2048,
      priorEvidences: [],
      evidences: [],
      documents: new Map(),
      metaSet: new Set(META_TARGETS),
      metaFetched: new Set(),
      evaluateCoverage: vi.fn(),
      isCoverageApproved: () => false,
      synthesizeAnswer: vi.fn(),
      insufficientResponse: (_lang, reason, hadToolError) =>
        `insufficient:${reason}:${hadToolError}`,
      formatCoverageEvent: () => ({ paramSummary: 'check', detail: 'ok' }),
    });

    expect(emitTurnMetrics).toHaveBeenCalledWith({
      fastPath: false,
      endReason: 'tree_read_failed',
      rounds: 0,
    });
    expect(result).toEqual({
      kind: 'early_return',
      result: { content: 'insufficient:tree unavailable:true', evidences: [] },
    });
  });
});
