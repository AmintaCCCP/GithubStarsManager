import { describe, expect, it, vi } from 'vitest';
import type { Repository } from '../types';
import { AIService } from './aiService';
import * as crossEncoderReranker from './crossEncoderReranker';
import { BuiltinOnnxCrossEncoderReranker, CrossEncoderReranker } from './crossEncoderReranker';
import { logger } from './logger';
import type { GradedRerankResult } from './vectorSearchPipeline';
import type { EmbeddingClient, VectorSearchService } from './vectorSearchService';
import {
  applyRelativeCutoff,
  chooseFinalOrder,
  finishRankedCandidates,
  fuseCandidates,
  orderByCrossEncoder,
  rankStructuredCandidates,
  runVectorSearchPipeline,
  scoreStructuredSignals,
  toSyntheticScoreMap,
  withBudget,
  type FusedCandidate,
  type VectorQueryAnalysis,
} from './vectorSearchPipeline';
import { fixturePath, readFixture } from '../test/fixtureIo';

const makeRepo = (
  partial: Partial<Repository> & Pick<Repository, 'id' | 'full_name'>,
): Repository => ({
  name: partial.full_name.split('/')[1] || partial.full_name,
  description: '',
  html_url: `https://github.com/${partial.full_name}`,
  stargazers_count: 1,
  forks_count: 0,
  forks: 0,
  language: 'TypeScript',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
  pushed_at: '2026-01-03T00:00:00Z',
  owner: { login: 'owner', avatar_url: '' },
  topics: [],
  ...partial,
});

const analysis: VectorQueryAnalysis = {
  intent: 'find a README skill',
  keywords: ['readme', 'skill'],
  idealDescription: 'An agent skill that improves GitHub README files.',
  facets: {
    artifact: ['skill'],
    action: ['optimize'],
    domain: ['github readme'],
    platform: ['codex'],
  },
  highPrecisionTerms: ['readme', 'skill'],
  lowConfidenceFacets: [],
};

const fusedItem = (
  repo: Repository,
  fusedScore: number,
  lexicalScore = 0,
  structuredScore = 0,
): FusedCandidate => ({
  repo,
  fusedScore,
  denseScore: fusedScore,
  lexicalScore,
  structuredScore,
  denseRank: 1,
  lexicalRank: lexicalScore > 0 ? 1 : null,
  structuredRank: structuredScore > 0 ? 1 : null,
});

describe('vectorSearchPipeline', () => {
  it('withBudget returns the timeout value and aborts the stage signal', async () => {
    vi.useFakeTimers();
    try {
      let stageSignal: AbortSignal | undefined;
      const onTimeout = vi.fn();
      const result = withBudget(
        (signal) => {
          stageSignal = signal;
          return new Promise<string>(() => undefined);
        },
        100,
        new AbortController().signal,
        'timeout',
        onTimeout,
      );
      await vi.advanceTimersByTimeAsync(100);

      await expect(result).resolves.toBe('timeout');
      expect(stageSignal?.aborted).toBe(true);
      expect(onTimeout).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('withBudget rejects immediately when the outer signal is cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      withBudget(() => Promise.resolve('late'), 1000, controller.signal, 'timeout'),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('runs analysis, raw/ideal dense, local recall and returns synthetic scores', async () => {
    const repos = [
      makeRepo({
        id: 1,
        full_name: 'acme/readme-skill',
        description: 'Agent skill to optimize GitHub README files',
        ai_tags: ['skill'],
        stargazers_count: 5,
      }),
      makeRepo({
        id: 2,
        full_name: 'acme/random-tool',
        description: 'Unrelated utility',
        stargazers_count: 500,
      }),
      makeRepo({
        id: 3,
        full_name: 'acme/diagram-skill',
        description: 'Agent skill for architecture diagrams',
        ai_tags: ['skill'],
        stargazers_count: 10,
      }),
    ];
    const embed = vi
      .fn()
      .mockResolvedValueOnce([[0.1]])
      .mockResolvedValueOnce([[0.2]]);
    const query = vi
      .fn()
      .mockResolvedValueOnce([{ id: '1', score: 0.9, metadata: {} }])
      .mockResolvedValueOnce([{ id: '1', score: 0.8, metadata: {} }]);
    const aiService = {
      analyzeVectorSearchQuery: vi.fn().mockResolvedValue(analysis),
      rerankRepositoriesGraded: vi.fn(),
    } as unknown as AIService;

    const result = await runVectorSearchPipeline({
      query: 'github readme skill',
      repositories: repos,
      vectorConfig: {
        enabled: true,
        workerUrl: 'https://worker',
        authToken: 'token',
        embeddingConfigId: 'emb',
        indexMode: 'description',
        readmeMaxChars: 6000,
      },
      embeddingConfig: {
        id: 'emb',
        name: 'emb',
        apiType: 'openai-compatible',
        baseUrl: 'https://emb',
        apiKey: 'key',
        model: 'model',
        dimensions: 2,
        isActive: true,
      },
      aiService,
      embeddingClient: { embed } as unknown as EmbeddingClient,
      vectorService: { query } as unknown as VectorSearchService,
      crossEncoder: null,
      signal: new AbortController().signal,
    });

    expect(embed).toHaveBeenNthCalledWith(
      1,
      ['github readme skill'],
      'query',
      expect.any(AbortSignal),
    );
    expect(embed).toHaveBeenNthCalledWith(
      2,
      [analysis.idealDescription],
      'query',
      expect.any(AbortSignal),
    );
    expect(query).toHaveBeenNthCalledWith(
      1,
      [0.1],
      { topK: 50, threshold: 0.35 },
      expect.any(AbortSignal),
    );
    expect(result?.repositories[0].id).toBe(1);
    expect(result?.scoreMap.get('1')).toBe(1);
    expect(result?.diagnostics.analysisUsed).toBe(true);
    expect(result?.diagnostics.rawDenseCount).toBe(1);
    expect(result?.diagnostics.idealDenseCount).toBe(1);
  });

  it('warns and keeps local recall when raw and ideal embedding fail', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    try {
      const result = await runVectorSearchPipeline({
        query: 'readme skill',
        repositories: [makeRepo({ id: 1, full_name: 'acme/readme-skill', ai_tags: ['skill'] })],
        vectorConfig: {
          enabled: true,
          workerUrl: 'https://worker',
          authToken: 'token',
          embeddingConfigId: 'emb',
          indexMode: 'description',
          readmeMaxChars: 6000,
        },
        embeddingConfig: {} as never,
        aiService: {
          analyzeVectorSearchQuery: vi.fn().mockResolvedValue(analysis),
          rerankRepositoriesGraded: vi.fn(),
        } as unknown as AIService,
        embeddingClient: {
          embed: vi.fn().mockRejectedValue(new Error('embed down')),
        } as unknown as EmbeddingClient,
        vectorService: { query: vi.fn() } as unknown as VectorSearchService,
        crossEncoder: null,
        signal: new AbortController().signal,
      });

      expect(warn).toHaveBeenCalledWith(
        'vector-search',
        expect.stringContaining('Raw embedding'),
        expect.objectContaining({ error: expect.any(Error) }),
      );
      expect(warn).toHaveBeenCalledWith(
        'vector-search',
        expect.stringContaining('Ideal embedding'),
        expect.objectContaining({ error: expect.any(Error) }),
      );
      expect(result?.repositories.map((repo) => repo.id)).toEqual([1]);
      expect(result?.diagnostics.rawDenseCount).toBe(0);
    } finally {
      warn.mockRestore();
    }
  });

  it('does not call the LLM when both optional switches are off', async () => {
    const analyze = vi.fn();
    const rerank = vi.fn();
    const result = await runVectorSearchPipeline({
      query: 'readme skill',
      repositories: [makeRepo({ id: 1, full_name: 'acme/readme-skill', ai_tags: ['skill'] })],
      vectorConfig: {
        enabled: true,
        workerUrl: 'https://worker',
        authToken: 'token',
        embeddingConfigId: 'emb',
        indexMode: 'description',
        readmeMaxChars: 6000,
        enableHyDE: false,
        enableReranking: false,
      },
      embeddingConfig: {} as never,
      aiService: {
        analyzeVectorSearchQuery: analyze,
        rerankRepositoriesGraded: rerank,
      } as unknown as AIService,
      embeddingClient: { embed: vi.fn().mockResolvedValue([]) } as unknown as EmbeddingClient,
      vectorService: { query: vi.fn() } as unknown as VectorSearchService,
      crossEncoder: null,
      signal: new AbortController().signal,
    });

    expect(analyze).not.toHaveBeenCalled();
    expect(rerank).not.toHaveBeenCalled();
    expect(result?.repositories.map((repo) => repo.id)).toEqual([1]);
  });

  it('keeps query analysis but skips ideal dense when enableHyDE is false', async () => {
    const analyze = vi.fn().mockResolvedValue(analysis);
    const embed = vi.fn().mockResolvedValue([]);
    const result = await runVectorSearchPipeline({
      query: 'readme skill',
      repositories: [makeRepo({ id: 1, full_name: 'acme/readme-skill', ai_tags: ['skill'] })],
      vectorConfig: {
        enabled: true,
        workerUrl: 'https://worker',
        authToken: 'token',
        embeddingConfigId: 'emb',
        indexMode: 'description',
        readmeMaxChars: 6000,
        enableHyDE: false,
        enableReranking: true,
      },
      embeddingConfig: {} as never,
      aiService: {
        analyzeVectorSearchQuery: analyze,
        rerankRepositoriesGraded: vi.fn(),
      } as unknown as AIService,
      embeddingClient: { embed } as unknown as EmbeddingClient,
      vectorService: { query: vi.fn() } as unknown as VectorSearchService,
      crossEncoder: null,
      signal: new AbortController().signal,
    });

    expect(analyze).toHaveBeenCalledTimes(1);
    expect(embed).toHaveBeenCalledTimes(1);
    expect(embed).toHaveBeenCalledWith(['readme skill'], 'query', expect.any(AbortSignal));
    expect(result?.diagnostics.idealDenseCount).toBe(0);
  });

  it('fuses grouped RRF deterministically and keeps one candidate per repository', () => {
    const a = makeRepo({ id: 1, full_name: 'acme/a', stargazers_count: 10 });
    const b = makeRepo({ id: 2, full_name: 'acme/b', stargazers_count: 200 });
    const c = makeRepo({ id: 3, full_name: 'acme/c', stargazers_count: 20 });
    const input = {
      rawMatches: [
        { repo: a, score: 0.9, rank: 1 },
        { repo: b, score: 0.8, rank: 2 },
      ],
      idealMatches: [{ repo: a, score: 0.7, rank: 1 }],
      lexical: [
        { repo: b, score: 3 },
        { repo: a, score: 2 },
      ],
      structured: [{ repo: c, score: 2, rank: 1 }],
    };
    const first = fuseCandidates(input);
    const second = fuseCandidates(input);

    expect(first).toEqual(second);
    expect(first.map((item) => item.repo.id)).toEqual([1, 2, 3]);
    expect(first[0].denseScore).toBeCloseTo((1 / 61 + 0.9 / 61) / 1.9);
    expect(first[0].fusedScore).toBeGreaterThan(first[1].fusedScore);
  });

  it('deduplicates duplicate IDs within each recall channel', () => {
    const repo = makeRepo({ id: 1, full_name: 'acme/a' });
    const fused = fuseCandidates({
      rawMatches: [
        { repo, score: 0.7, rank: 2 },
        { repo, score: 0.9, rank: 1 },
      ],
      idealMatches: [],
      lexical: [
        { repo, score: 2 },
        { repo, score: 5 },
      ],
      structured: [
        { repo, score: 1, rank: 2 },
        { repo, score: 3, rank: 1 },
      ],
    });

    expect(fused).toHaveLength(1);
    expect(fused[0]).toMatchObject({
      denseRank: 1,
      lexicalRank: 1,
      structuredRank: 1,
      lexicalScore: 1 / 61,
      structuredScore: 1 / 61,
    });
  });

  it('uses structured signals as soft boosts and halves low-confidence facets', () => {
    const repo = makeRepo({
      id: 1,
      full_name: 'acme/readme-skill',
      description: 'Skill for optimizing GitHub README',
      ai_tags: ['skill', 'readme'],
      topics: ['github'],
    });
    const high = scoreStructuredSignals(repo, analysis, 'readme skill');
    const low = scoreStructuredSignals(
      repo,
      { ...analysis, lowConfidenceFacets: ['artifact', 'domain'] },
      'readme skill',
    );
    const candidates = rankStructuredCandidates(
      [repo, makeRepo({ id: 2, full_name: 'acme/unrelated', description: 'A chat client' })],
      analysis,
      'readme skill',
    );

    expect(high).toBeGreaterThan(0);
    expect(low).toBeGreaterThan(0);
    expect(low).toBeLessThan(high);
    expect(candidates.map((item) => item.repo.id)).toEqual([1]);
  });

  it('applies the relative cutoff and always keeps at least five candidates', () => {
    const fused = [100, 90, 80, 70, 60, 20].map((score, index) =>
      fusedItem(makeRepo({ id: index + 1, full_name: `acme/${index}` }), score),
    );

    expect(applyRelativeCutoff(fused, 30).map((item) => item.repo.id)).toEqual([1, 2, 3, 4, 5]);
    expect(applyRelativeCutoff(fused, 2).map((item) => item.repo.id)).toEqual([1, 2]);
  });

  it('follows the CE/LLM decision matrix without padding low-relevance candidates', () => {
    const repos = [1, 2, 3].map((id) => makeRepo({ id, full_name: `acme/${id}` }));
    const ceOrdered = repos.map((repo, index) => fusedItem(repo, 10 - index, 1, 1));
    const fused = [...ceOrdered].reverse();
    const complete = {
      status: 'complete' as const,
      grades: new Map<number, 0 | 1 | 2>([
        [1, 0],
        [2, 1],
        [3, 2],
      ]),
    };

    expect(
      chooseFinalOrder({
        ceOrdered,
        fused,
        graded: complete,
        topK: 1,
        analysis,
        crossEncoderUsed: true,
      }).map((item) => item.repo.id),
    ).toEqual([3]);
    expect(
      chooseFinalOrder({
        ceOrdered,
        fused,
        graded: { status: 'empty', grades: new Map() },
        topK: 30,
        analysis,
        crossEncoderUsed: true,
      }).map((item) => item.repo.id),
    ).toEqual([1, 2, 3]);
    expect(
      chooseFinalOrder({
        ceOrdered,
        fused: fused.map((item) => ({ ...item, lexicalScore: 0, structuredScore: 0 })),
        graded: { status: 'empty', grades: new Map() },
        topK: 30,
        analysis: null,
        crossEncoderUsed: false,
      }),
    ).toEqual([]);
  });

  it('builds strictly decreasing synthetic scores for only the final results', () => {
    const repos = [
      makeRepo({ id: 4, full_name: 'acme/4' }),
      makeRepo({ id: 9, full_name: 'acme/9' }),
    ];
    const scores = toSyntheticScoreMap(repos);
    expect([...scores.entries()]).toEqual([
      ['4', 1],
      ['9', 0.5],
    ]);
  });

  it('orders by cross-encoder ranks and appends unranked candidates in fusion order', () => {
    const repos = [1, 2, 3].map((id) => makeRepo({ id, full_name: `acme/${id}` }));
    const fused = repos.map((repo, index) => fusedItem(repo, 10 - index));

    expect(
      orderByCrossEncoder(fused, [
        { id: '3', score: 0.9, rank: 1 },
        { id: '1', score: 0.1, rank: 2 },
      ]).map((item) => item.repo.id),
    ).toEqual([3, 1, 2]);
  });

  interface AcceptanceCase {
    name: string;
    query: string;
    analysis: VectorQueryAnalysis;
    denseMatches: Array<{
      id: string;
      score: number;
      full_name: string;
      description: string;
      tags: string[];
    }>;
    llmResponse: string;
    expectedTopIds: string[];
  }
  const acceptanceCases = (
    readFixture(fixturePath(import.meta.url, '__fixtures__/vector-search-cases.json')) as {
      cases: AcceptanceCase[];
    }
  ).cases;

  it.each(acceptanceCases)(
    'runs acceptance case $name end to end through the pipeline',
    async (item) => {
      const repos = item.denseMatches.map((match) =>
        makeRepo({
          id: Number(match.id),
          full_name: match.full_name,
          description: match.description,
          topics: match.tags,
          ai_tags: match.tags,
          stargazers_count: 10,
        }),
      );
      const aiService = {
        analyzeVectorSearchQuery: vi.fn().mockResolvedValue(item.analysis),
        rerankRepositoriesGraded: vi
          .fn()
          .mockImplementation(
            async (candidates: Repository[]): Promise<GradedRerankResult | null> => {
              const parser = new AIService(
                {
                  id: 'parser',
                  name: 'parser',
                  apiType: 'openai',
                  baseUrl: 'http://localhost:0',
                  apiKey: '',
                  model: 'gpt-test',
                  isActive: true,
                } as never,
                'en',
              );
              return parser.parseGradedRerankResult(item.llmResponse, candidates);
            },
          ),
      } as unknown as AIService;

      const result = await runVectorSearchPipeline({
        query: item.query,
        repositories: repos,
        vectorConfig: {
          enabled: true,
          workerUrl: 'https://worker',
          authToken: 'token',
          embeddingConfigId: 'emb',
          indexMode: 'description',
          readmeMaxChars: 6000,
        },
        embeddingConfig: {
          id: 'emb',
          name: 'emb',
          apiType: 'openai-compatible',
          baseUrl: 'https://emb',
          apiKey: 'key',
          model: 'model',
          dimensions: 2,
          isActive: true,
        },
        aiService,
        embeddingClient: {
          embed: vi.fn().mockResolvedValue([[0.1]]),
        } as unknown as EmbeddingClient,
        vectorService: {
          query: vi.fn().mockResolvedValue(
            item.denseMatches.map((match) => ({
              id: match.id,
              score: match.score,
              metadata: {},
            })),
          ),
        } as unknown as VectorSearchService,
        crossEncoder: null,
        signal: new AbortController().signal,
      });

      const rerankMock = aiService.rerankRepositoriesGraded as ReturnType<typeof vi.fn>;
      if (item.denseMatches.length >= 3) expect(rerankMock).toHaveBeenCalledTimes(1);
      else expect(rerankMock).not.toHaveBeenCalled();
      expect(result?.repositories.map((repo) => String(repo.id))).toEqual(item.expectedTopIds);
      expect(result?.degradation).toMatchObject({
        degraded: false,
        fallbackToKeyword: false,
        reason: null,
      });
    },
  );

  it('returns structured degradation metadata when raw embedding fails and fused recall is empty', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    try {
      const result = await runVectorSearchPipeline({
        query: 'nonexistent-query-xyz',
        repositories: [makeRepo({ id: 1, full_name: 'acme/other', description: 'unrelated' })],
        vectorConfig: {
          enabled: true,
          workerUrl: 'https://worker',
          authToken: 'token',
          embeddingConfigId: 'emb',
          indexMode: 'description',
          readmeMaxChars: 6000,
          enableHyDE: false,
          enableReranking: false,
        },
        embeddingConfig: {} as never,
        aiService: null,
        embeddingClient: {
          embed: vi.fn().mockRejectedValue(new Error('embed 503')),
        } as unknown as EmbeddingClient,
        vectorService: { query: vi.fn() } as unknown as VectorSearchService,
        crossEncoder: null,
        signal: new AbortController().signal,
      });

      expect(result).not.toBeNull();
      expect(result?.repositories).toEqual([]);
      expect(result?.degradation).toEqual({
        degraded: true,
        fallbackToKeyword: true,
        reason: 'embedding_failed',
        rawEmbeddingFailed: true,
        idealEmbeddingFailed: false,
        rawDenseFailed: false,
        idealDenseFailed: false,
        emptyFusedRecall: true,
      });
    } finally {
      warn.mockRestore();
    }
  });

  it('returns dense_recall_failed degradation metadata when vector worker query throws', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    try {
      const result = await runVectorSearchPipeline({
        query: 'readme skill',
        repositories: [makeRepo({ id: 1, full_name: 'acme/readme-skill', ai_tags: ['skill'] })],
        vectorConfig: {
          enabled: true,
          workerUrl: 'https://worker',
          authToken: 'token',
          embeddingConfigId: 'emb',
          indexMode: 'description',
          readmeMaxChars: 6000,
          enableHyDE: false,
          enableReranking: false,
        },
        embeddingConfig: {} as never,
        aiService: null,
        embeddingClient: {
          embed: vi.fn().mockResolvedValue([[0.1, 0.2]]),
        } as unknown as EmbeddingClient,
        vectorService: {
          query: vi.fn().mockRejectedValue(new Error('worker unreachable')),
        } as unknown as VectorSearchService,
        crossEncoder: null,
        signal: new AbortController().signal,
      });

      expect(result?.repositories.map((repo) => repo.id)).toEqual([1]);
      expect(result?.degradation).toEqual({
        degraded: true,
        fallbackToKeyword: false,
        reason: 'dense_recall_failed',
        rawEmbeddingFailed: false,
        idealEmbeddingFailed: false,
        rawDenseFailed: true,
        idealDenseFailed: false,
        emptyFusedRecall: false,
      });
    } finally {
      warn.mockRestore();
    }
  });

  it('returns empty_recall degradation metadata when dense recall and fused recall are empty', async () => {
    const result = await runVectorSearchPipeline({
      query: 'nonexistent-query-xyz',
      repositories: [makeRepo({ id: 1, full_name: 'acme/other', description: 'unrelated' })],
      vectorConfig: {
        enabled: true,
        workerUrl: 'https://worker',
        authToken: 'token',
        embeddingConfigId: 'emb',
        indexMode: 'description',
        readmeMaxChars: 6000,
        enableHyDE: false,
        enableReranking: false,
      },
      embeddingConfig: {} as never,
      aiService: null,
      embeddingClient: {
        embed: vi.fn().mockResolvedValue([[0.1, 0.2]]),
      } as unknown as EmbeddingClient,
      vectorService: { query: vi.fn().mockResolvedValue([]) } as unknown as VectorSearchService,
      crossEncoder: null,
      signal: new AbortController().signal,
    });

    expect(result?.repositories).toEqual([]);
    expect(result?.degradation).toEqual({
      degraded: true,
      fallbackToKeyword: true,
      reason: 'empty_recall',
      rawEmbeddingFailed: false,
      idealEmbeddingFailed: false,
      rawDenseFailed: false,
      idealDenseFailed: false,
      emptyFusedRecall: true,
    });
  });

  it('calls deriveRepoKind at most once per repository in scoreStructuredSignals and rankStructuredCandidates', () => {
    const repos = [
      makeRepo({
        id: 1,
        full_name: 'acme/readme-skill',
        description: 'Agent skill to optimize GitHub README files',
        ai_tags: ['skill', 'codex'],
      }),
      makeRepo({
        id: 2,
        full_name: 'acme/cli-tool',
        description: 'Command line utility for markdown linting',
        ai_tags: ['cli'],
      }),
      makeRepo({
        id: 3,
        full_name: 'acme/mcp-server',
        description: 'MCP server for repository automation',
        ai_tags: ['mcp'],
      }),
    ];

    const deriveSpy = vi.spyOn(crossEncoderReranker, 'deriveRepoKind');
    try {
      const singleScore = scoreStructuredSignals(repos[0], analysis, 'github readme skill');
      expect(singleScore).toBeGreaterThan(0);
      expect(deriveSpy).toHaveBeenCalledTimes(1);

      deriveSpy.mockClear();
      const ranked = rankStructuredCandidates(repos, analysis, 'github readme skill');
      expect(deriveSpy).toHaveBeenCalledTimes(repos.length);

      // Exact score parity with per-repo scoreStructuredSignals
      const expected = repos
        .map((repo) => ({
          repo,
          score: scoreStructuredSignals(repo, analysis, 'github readme skill'),
        }))
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score || a.repo.id - b.repo.id)
        .map((item, index) => ({ ...item, rank: index + 1 }));
      expect(ranked).toEqual(expected);
    } finally {
      deriveSpy.mockRestore();
    }
  });

  it('matches scoreStructuredSignals parity for lowConfidenceFacets, null analysis fallback, and empty queries', () => {
    const repos = [
      makeRepo({
        id: 10,
        full_name: 'acme/readme-skill',
        description: 'Optimize GitHub README files',
        topics: ['readme', 'codex'],
        ai_tags: ['skill'],
      }),
      makeRepo({
        id: 11,
        full_name: 'acme/prompt-pack',
        description: 'Prompt templates for codex workflows',
        topics: ['prompt'],
      }),
    ];

    const lowConfAnalysis: VectorQueryAnalysis = {
      ...analysis,
      facets: {
        artifact: ['skills'], // alias -> 'skill'
        action: ['optimize'],
        domain: ['readme'],
        platform: ['codex'],
      },
      lowConfidenceFacets: ['PLATFORM', 'domain'],
    };

    const withAnalysis = rankStructuredCandidates(repos, lowConfAnalysis, 'readme');
    expect(withAnalysis).toEqual(
      repos
        .map((repo) => ({ repo, score: scoreStructuredSignals(repo, lowConfAnalysis, 'readme') }))
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score || a.repo.id - b.repo.id)
        .map((item, index) => ({ ...item, rank: index + 1 })),
    );

    const withNullAnalysis = rankStructuredCandidates(repos, null, 'readme skills');
    expect(withNullAnalysis).toEqual(
      repos
        .map((repo) => ({ repo, score: scoreStructuredSignals(repo, null, 'readme skills') }))
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score || a.repo.id - b.repo.id)
        .map((item, index) => ({ ...item, rank: index + 1 })),
    );

    expect(rankStructuredCandidates(repos, null, '   ')).toEqual([]);
  });

  it('executes cross-encoder even when enableReranking (cloud LLM) is false', async () => {
    const repos = [
      makeRepo({ id: 1, full_name: 'acme/first', description: 'First repo' }),
      makeRepo({ id: 2, full_name: 'acme/second', description: 'Second repo' }),
    ];
    const llmRerank = vi.fn();
    const ceRerank = vi.fn().mockResolvedValue([
      { id: '2', score: 0.95, rank: 1 },
      { id: '1', score: 0.4, rank: 2 },
    ]);

    const result = await runVectorSearchPipeline({
      query: 'second repo',
      repositories: repos,
      vectorConfig: {
        enabled: true,
        workerUrl: 'https://worker',
        authToken: 'token',
        embeddingConfigId: 'emb',
        indexMode: 'description',
        readmeMaxChars: 6000,
        enableHyDE: false,
        enableReranking: false,
        rerankEnabled: true,
      },
      embeddingConfig: {
        id: 'emb',
        name: 'emb',
        apiType: 'openai-compatible',
        baseUrl: 'https://emb',
        apiKey: 'key',
        model: 'model',
        dimensions: 2,
        isActive: true,
      },
      aiService: {
        analyzeVectorSearchQuery: vi.fn(),
        rerankRepositoriesGraded: llmRerank,
      } as unknown as AIService,
      embeddingClient: {
        embed: vi.fn().mockResolvedValue([[0.1]]),
      } as unknown as EmbeddingClient,
      vectorService: {
        query: vi.fn().mockResolvedValue([
          { id: '1', score: 0.9, metadata: {} },
          { id: '2', score: 0.8, metadata: {} },
        ]),
      } as unknown as VectorSearchService,
      crossEncoder: {
        isAvailable: () => true,
        rerank: ceRerank,
      },
      signal: new AbortController().signal,
    });

    expect(ceRerank).toHaveBeenCalledOnce();
    expect(llmRerank).not.toHaveBeenCalled();
    expect(result?.diagnostics.crossEncoderUsed).toBe(true);
    expect(result?.diagnostics.llmStatus).toBe('skipped');
    expect(result?.repositories.map((repo) => repo.id)).toEqual([2, 1]);
  });

  it('runs local ONNX reranker but skips remote cross-encoder reranking when enableReranking is false', async () => {
    const repos = [
      makeRepo({ id: 1, full_name: 'acme/first', description: 'First repo' }),
      makeRepo({ id: 2, full_name: 'acme/second', description: 'Second repo' }),
    ];
    const fused = repos.map((repo, index) => fusedItem(repo, 10 - index));
    const vectorConfig = {
      enabled: true,
      workerUrl: '',
      authToken: '',
      embeddingConfigId: 'emb',
      indexMode: 'description' as const,
      readmeMaxChars: 6000,
      enableHyDE: false,
      enableReranking: false,
    };
    const originalElectronAPI = window.electronAPI;
    const rerank = vi.fn().mockResolvedValue({
      ok: true,
      results: [
        { id: '2', score: 0.9 },
        { id: '1', score: 0.2 },
      ],
    });
    Object.defineProperty(window, 'electronAPI', {
      value: {
        onnxModels: {
          rerank,
          cancelInference: vi.fn().mockResolvedValue(undefined),
        },
      },
      writable: true,
      configurable: true,
    });

    try {
      const local = new BuiltinOnnxCrossEncoderReranker({
        modelId: 'ms-marco-MiniLM-L-6-v2',
        enabled: true,
      });
      const localResult = await finishRankedCandidates({
        fused,
        vectorConfig,
        signal: new AbortController().signal,
        analysis: null,
        ceQuery: 'second repo',
        crossEncoder: local,
        rerankCandidates: vi.fn(),
      });

      expect(rerank).toHaveBeenCalledOnce();
      expect(localResult.diagnostics.crossEncoderUsed).toBe(true);
      expect(localResult.diagnostics.llmStatus).toBe('skipped');
      expect(localResult.candidates.map((item) => item.repo.id)).toEqual([2, 1]);

      const remote = new CrossEncoderReranker({
        id: 'emb',
        name: 'siliconflow',
        apiType: 'siliconflow',
        baseUrl: 'https://api.siliconflow.cn',
        apiKey: 'secret',
        model: 'embedding',
        dimensions: 2,
        isActive: true,
      });
      const remoteRerankSpy = vi.spyOn(remote, 'rerank');
      const remoteResult = await finishRankedCandidates({
        fused,
        vectorConfig,
        signal: new AbortController().signal,
        analysis: null,
        ceQuery: 'second repo',
        crossEncoder: remote,
        rerankCandidates: vi.fn(),
      });

      expect(remoteRerankSpy).not.toHaveBeenCalled();
      expect(remoteResult.diagnostics.crossEncoderUsed).toBe(false);
      expect(remoteResult.diagnostics.llmStatus).toBe('skipped');
      expect(remoteResult.candidates.map((item) => item.repo.id)).toEqual([1, 2]);
    } finally {
      Object.defineProperty(window, 'electronAPI', {
        value: originalElectronAPI,
        writable: true,
        configurable: true,
      });
    }
  });

  it('runs cross-encoder followed by LLM reranking when both are enabled', async () => {
    const repos = [
      makeRepo({ id: 1, full_name: 'acme/first', description: 'First repo' }),
      makeRepo({ id: 2, full_name: 'acme/second', description: 'Second repo' }),
      makeRepo({ id: 3, full_name: 'acme/third', description: 'Third repo' }),
    ];
    const order: string[] = [];
    const ceRerank = vi.fn().mockImplementation(async () => {
      order.push('ce');
      return [
        { id: '2', score: 0.95, rank: 1 },
        { id: '1', score: 0.4, rank: 2 },
        { id: '3', score: 0.2, rank: 3 },
      ];
    });
    const llmRerank = vi.fn().mockImplementation(async () => {
      order.push('llm');
      return {
        status: 'complete',
        grades: new Map([
          [1, 2],
          [2, 1],
          [3, 0],
        ]),
      } satisfies GradedRerankResult;
    });

    const result = await runVectorSearchPipeline({
      query: 'first repo',
      repositories: repos,
      vectorConfig: {
        enabled: true,
        workerUrl: 'https://worker',
        authToken: 'token',
        embeddingConfigId: 'emb',
        indexMode: 'description',
        readmeMaxChars: 6000,
        enableHyDE: false,
        enableReranking: true,
        rerankEnabled: true,
      },
      embeddingConfig: {
        id: 'emb',
        name: 'emb',
        apiType: 'openai-compatible',
        baseUrl: 'https://emb',
        apiKey: 'key',
        model: 'model',
        dimensions: 2,
        isActive: true,
      },
      aiService: {
        analyzeVectorSearchQuery: vi.fn(),
        rerankRepositoriesGraded: llmRerank,
      } as unknown as AIService,
      embeddingClient: {
        embed: vi.fn().mockResolvedValue([[0.1]]),
      } as unknown as EmbeddingClient,
      vectorService: {
        query: vi.fn().mockResolvedValue([
          { id: '1', score: 0.9, metadata: {} },
          { id: '2', score: 0.8, metadata: {} },
          { id: '3', score: 0.7, metadata: {} },
        ]),
      } as unknown as VectorSearchService,
      crossEncoder: {
        isAvailable: () => true,
        rerank: ceRerank,
      },
      signal: new AbortController().signal,
    });

    expect(order).toEqual(['ce', 'llm']);
    expect(result?.diagnostics.crossEncoderUsed).toBe(true);
    expect(result?.diagnostics.llmStatus).toBe('complete');
  });
});
