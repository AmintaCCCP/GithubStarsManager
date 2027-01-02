import type { EmbeddingConfig, Repository, VectorSearchConfig } from '../types';
import { createAbortError } from '../utils/abortUtils';
import { getCurrentAppLanguage } from '../i18n';
import {
  AIService,
  buildDeterministicMatchReasonsMap,
  buildDeterministicSearchOverview,
  isAbortError,
} from './aiService';
import type { EmbeddingProvider, VectorQueryResult, VectorStore } from './vectorSearchService';
import {
  BuiltinOnnxCrossEncoderReranker,
  buildCrossEncoderDocument,
  CrossEncoderReranker,
  deriveRepoKind,
  type CrossEncoderResult,
  type Reranker,
} from './crossEncoderReranker';
import { logger } from './logger';

export interface VectorQueryAnalysis {
  intent: string;
  keywords: string[];
  idealDescription: string;
  facets: {
    artifact: string[];
    action: string[];
    domain: string[];
    platform: string[];
  };
  highPrecisionTerms: string[];
  lowConfidenceFacets: string[];
}

export interface RankedChannel {
  repo: Repository;
  score: number;
  rank: number;
}

export interface FusedCandidate {
  repo: Repository;
  fusedScore: number;
  denseScore: number;
  lexicalScore: number;
  structuredScore: number;
  denseRank: number | null;
  lexicalRank: number | null;
  structuredRank: number | null;
}

export type RelevanceGrade = 0 | 1 | 2;

export type GradedRerankResult =
  | { status: 'complete'; grades: Map<number, RelevanceGrade> }
  | { status: 'empty'; grades: Map<number, RelevanceGrade> }
  | { status: 'invalid'; grades: Map<number, RelevanceGrade> };

export type VectorSearchDegradationReason =
  'embedding_failed' | 'dense_recall_failed' | 'empty_recall';

export interface VectorSearchDegradation {
  degraded: boolean;
  fallbackToKeyword: boolean;
  reason: VectorSearchDegradationReason | null;
  rawEmbeddingFailed: boolean;
  idealEmbeddingFailed: boolean;
  rawDenseFailed: boolean;
  idealDenseFailed: boolean;
  emptyFusedRecall: boolean;
}

export interface VectorSearchPipelineResult {
  repositories: Repository[];
  scoreMap: Map<string, number>;
  /** 面向用户的一句话搜索结果总览（可选，向后兼容） */
  overview?: string;
  /** 按仓库 ID 索引的简短命中理由（≤30 字，可选） */
  matchReasons?: Record<number, string>;
  diagnostics: {
    analysisUsed: boolean;
    rawDenseCount: number;
    idealDenseCount: number;
    lexicalCount: number;
    structuredCount: number;
    fusedCount: number;
    crossEncoderUsed: boolean;
    crossEncoderPartial: boolean;
    llmStatus: 'complete' | 'empty' | 'invalid' | 'skipped';
    fallback: 'none' | 'cross-encoder' | 'fusion' | 'empty-guard';
    timingsMs: Partial<
      Record<
        | 'analysis'
        | 'rawEmbedding'
        | 'rawDense'
        | 'idealEmbedding'
        | 'idealDense'
        | 'crossEncoder'
        | 'llm',
        number
      >
    >;
  };
  degradation?: VectorSearchDegradation;
}

export const RECALL_TOP_K = 50;
export const LLM_CANDIDATE_LIMIT = 15;
export const RRF_K = 60;
export const RELATIVE_FUSION_CUTOFF = 0.65;

export const ANALYSIS_TIMEOUT_MS = 3500;
export const EMBEDDING_TIMEOUT_MS = 5000;
export const WORKER_TIMEOUT_MS = 4000;
export const CROSS_ENCODER_TIMEOUT_MS = 3000;
export const LOCAL_ONNX_CROSS_ENCODER_TIMEOUT_MS = 15000;
export const LLM_TIMEOUT_MS = 8000;

const ARTIFACT_ALIASES: Record<string, string> = {
  技能: 'skill',
  skills: 'skill',
  插件: 'plugin',
  plugins: 'plugin',
  命令行: 'cli',
  桌面: 'desktop',
  网页: 'web',
  库: 'library',
  清单: 'awesome-list',
  awesome: 'awesome-list',
  'awesome list': 'awesome-list',
};

function finiteScore(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

export function withBudget<T>(
  task: (stageSignal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  outerSignal: AbortSignal,
  timeoutValue: T,
  onTimeout?: () => void,
): Promise<T> {
  if (outerSignal.aborted) return Promise.reject(createAbortError('Search aborted'));

  return new Promise<T>((resolve, reject) => {
    const controller = new AbortController();
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      outerSignal.removeEventListener('abort', onOuterAbort);
    };
    const settle = (callback: () => void) => {
      if (settled) return;
      settled = true;
      cleanup();
      callback();
    };
    const onOuterAbort = () => {
      controller.abort();
      settle(() => reject(createAbortError('Search aborted')));
    };
    const timer = setTimeout(() => {
      controller.abort();
      onTimeout?.();
      settle(() => resolve(timeoutValue));
    }, timeoutMs);

    outerSignal.addEventListener('abort', onOuterAbort, { once: true });
    let taskPromise: Promise<T>;
    try {
      taskPromise = task(controller.signal);
    } catch (error) {
      settle(() => reject(error));
      return;
    }
    taskPromise.then(
      (value) => settle(() => resolve(value)),
      (error) => settle(() => reject(error)),
    );
    // A timed-out task may reject after the budget already resolved.
    void taskPromise.catch(() => undefined);
  });
}

// 会话级去重：buildRepoIndex 每次搜索都会执行，同一重复 id 整个会话只记录一次 debug。
const reportedDuplicateIds = new Set<string>();

function buildRepoIndex(repositories: Repository[]): Map<string, Repository> {
  const repoById = new Map<string, Repository>();
  for (const repo of repositories) {
    const id = String(repo.id);
    if (repoById.has(id)) {
      if (!reportedDuplicateIds.has(id)) {
        reportedDuplicateIds.add(id);
        logger.debug('vector-search', 'Duplicate local repository ID ignored', { id });
      }
      continue;
    }
    repoById.set(id, repo);
  }
  return repoById;
}

export function hydrateMatches(
  matches: VectorQueryResult[],
  repoById: Map<string, Repository>,
  options: {
    excludeSource?: Repository;
    excludeForks?: boolean;
  } = {},
): RankedChannel[] {
  const best = new Map<string, { repo: Repository; score: number }>();
  const sourceId = options.excludeSource ? String(options.excludeSource.id) : '';
  const sourceFullName = options.excludeSource?.full_name.trim().toLowerCase() || '';
  matches.forEach((match) => {
    const repo = repoById.get(String(match.id));
    if (!repo || !Number.isFinite(match.score) || match.score <= 0) return;
    const id = String(repo.id);
    if (
      id === sourceId ||
      (sourceFullName && repo.full_name.trim().toLowerCase() === sourceFullName) ||
      (options.excludeForks && repo.fork === true)
    ) {
      return;
    }
    const previous = best.get(id);
    if (!previous || match.score > previous.score) {
      best.set(id, { repo, score: match.score });
    }
  });
  return [...best.values()]
    .sort((a, b) => b.score - a.score || a.repo.id - b.repo.id)
    .map((item, index) => ({ repo: item.repo, score: item.score, rank: index + 1 }));
}

function normalizeArtifact(value: string): string {
  const normalized = value.trim().toLowerCase();
  return ARTIFACT_ALIASES[normalized] || normalized;
}

interface PreparedStructuredFacet {
  facet: keyof VectorQueryAnalysis['facets'];
  weight: number;
  multiplier: number;
  values: string[];
}

interface PreparedStructuredQuery {
  facets: PreparedStructuredFacet[];
  highPrecisionTerms: string[];
  fallbackTerms: Array<{ term: string; normalizedArtifact: string }>;
  isEmpty: boolean;
}

const STRUCTURED_FACET_WEIGHTS: ReadonlyArray<
  readonly [keyof VectorQueryAnalysis['facets'], number]
> = [
  ['artifact', 2.4],
  ['action', 1.2],
  ['domain', 1.6],
  ['platform', 1.2],
];

function prepareStructuredQuery(
  analysis: VectorQueryAnalysis | null,
  rawQuery: string,
): PreparedStructuredQuery {
  const lowConfidence = new Set(
    (analysis?.lowConfidenceFacets || []).map((value) => value.toLowerCase()),
  );
  const facets: PreparedStructuredFacet[] = [];
  let hasAnyFacetValue = false;

  for (const [facet, weight] of STRUCTURED_FACET_WEIGHTS) {
    const multiplier = lowConfidence.has(facet) ? 0.5 : 1;
    const values: string[] = [];
    for (const rawValue of analysis?.facets[facet] || []) {
      const normalizedValue =
        facet === 'artifact' ? normalizeArtifact(rawValue) : rawValue.trim().toLowerCase();
      if (normalizedValue) values.push(normalizedValue);
    }
    if (values.length > 0) hasAnyFacetValue = true;
    facets.push({ facet, weight, multiplier, values });
  }

  const highPrecisionTerms: string[] = [];
  for (const term of analysis?.highPrecisionTerms || []) {
    const normalized = term.trim().toLowerCase();
    if (normalized) highPrecisionTerms.push(normalized);
  }

  const fallbackTerms = analysis
    ? []
    : rawQuery
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean)
        .map((term) => ({
          term,
          normalizedArtifact: normalizeArtifact(term),
        }));

  return {
    facets,
    highPrecisionTerms,
    fallbackTerms,
    isEmpty: !hasAnyFacetValue && highPrecisionTerms.length === 0 && fallbackTerms.length === 0,
  };
}

function repositorySignalText(
  repo: Repository,
  repoKind: string = deriveRepoKind(repo),
): {
  text: string;
  tags: Set<string>;
  highPrecisionText: string;
} {
  const tags = [
    ...(repo.topics || []),
    ...(repo.ai_tags || []),
    ...(repo.custom_tags || []),
    ...(repo.ai_platforms || []),
    repo.language || '',
    repo.custom_category || '',
  ]
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  return {
    text: [
      repo.full_name,
      repo.name,
      repo.description || '',
      repo.ai_summary || '',
      repo.custom_description || '',
      ...tags,
      repoKind,
    ]
      .join(' ')
      .toLowerCase(),
    tags: new Set(tags),
    highPrecisionText: [
      repo.full_name,
      repo.name,
      ...(repo.topics || []),
      ...(repo.ai_tags || []),
      ...(repo.custom_tags || []),
      repo.custom_category || '',
    ]
      .join(' ')
      .toLowerCase(),
  };
}

function scorePreparedStructuredSignals(
  repo: Repository,
  prepared: PreparedStructuredQuery,
): number {
  if (prepared.isEmpty) return 0;
  const repoKind = deriveRepoKind(repo);
  const signals = repositorySignalText(repo, repoKind);
  let score = 0;

  for (const { facet, weight, multiplier, values } of prepared.facets) {
    if (values.length === 0) continue;
    let facetSum = 0;
    for (const normalizedValue of values) {
      if (facet === 'artifact' && repoKind === normalizedValue) {
        facetSum += weight;
      } else if (signals.tags.has(normalizedValue)) {
        facetSum += weight;
      } else if (signals.text.includes(normalizedValue)) {
        facetSum += weight * 0.5;
      }
    }
    score += facetSum * multiplier;
  }

  for (const normalized of prepared.highPrecisionTerms) {
    if (signals.highPrecisionText.includes(normalized)) score += 0.9;
    else if (signals.text.includes(normalized)) score += 0.3;
  }

  for (const { term, normalizedArtifact } of prepared.fallbackTerms) {
    if (signals.tags.has(term)) score += 0.8;
    else if (repoKind === normalizedArtifact) score += 1.2;
  }

  return finiteScore(score);
}

export function scoreStructuredSignals(
  repo: Repository,
  analysis: VectorQueryAnalysis | null,
  rawQuery: string,
): number {
  return scorePreparedStructuredSignals(repo, prepareStructuredQuery(analysis, rawQuery));
}

export function rankStructuredCandidates(
  repositories: Repository[],
  analysis: VectorQueryAnalysis | null,
  rawQuery: string,
): RankedChannel[] {
  const prepared = prepareStructuredQuery(analysis, rawQuery);
  if (prepared.isEmpty) return [];
  const scored: Array<{ repo: Repository; score: number }> = [];
  for (const repo of repositories) {
    const score = scorePreparedStructuredSignals(repo, prepared);
    if (score > 0) scored.push({ repo, score });
  }
  scored.sort((a, b) => b.score - a.score || a.repo.id - b.repo.id);
  return scored.map((item, index) => ({ ...item, rank: index + 1 }));
}

export function fuseCandidates(input: {
  rawMatches: RankedChannel[];
  idealMatches: RankedChannel[];
  lexical: Array<{ repo: Repository; score: number }>;
  structured: RankedChannel[];
  tieBreak?: 'default' | 'similarity';
}): FusedCandidate[] {
  const byId = new Map<string, FusedCandidate>();
  const dedupeRanked = (items: RankedChannel[]): RankedChannel[] => {
    const best = new Map<string, RankedChannel>();
    for (const item of items) {
      if (!Number.isFinite(item.score) || item.score <= 0) continue;
      const id = String(item.repo.id);
      const previous = best.get(id);
      if (
        !previous ||
        item.score > previous.score ||
        (item.score === previous.score && item.rank < previous.rank)
      ) {
        best.set(id, item);
      }
    }
    return [...best.values()]
      .sort((a, b) => b.score - a.score || a.repo.id - b.repo.id)
      .map((item, index) => ({ ...item, rank: index + 1 }));
  };
  const addChannel = (
    channel: RankedChannel[],
    kind: 'raw' | 'ideal' | 'lexical' | 'structured',
  ) => {
    for (const item of channel) {
      const id = String(item.repo.id);
      let candidate = byId.get(id);
      if (!candidate) {
        candidate = {
          repo: item.repo,
          fusedScore: 0,
          denseScore: 0,
          lexicalScore: 0,
          structuredScore: 0,
          denseRank: null,
          lexicalRank: null,
          structuredRank: null,
        };
        byId.set(id, candidate);
      }
      if (kind === 'raw') candidate.denseRank = item.rank;
      else if (kind === 'ideal') candidate.denseRank = candidate.denseRank ?? item.rank;
      else if (kind === 'lexical') {
        candidate.lexicalRank = item.rank;
      } else {
        candidate.structuredRank = item.rank;
      }
    }
  };

  const rawMatches = dedupeRanked(input.rawMatches);
  const idealMatches = dedupeRanked(input.idealMatches);
  addChannel(rawMatches, 'raw');
  addChannel(idealMatches, 'ideal');
  const lexicalRanks = dedupeRanked(
    input.lexical.map((item, index) => ({
      repo: item.repo,
      score: item.score,
      rank: index + 1,
    })),
  );
  addChannel(lexicalRanks, 'lexical');
  addChannel(dedupeRanked(input.structured), 'structured');

  const rawById = new Map(rawMatches.map((item) => [String(item.repo.id), item]));
  const idealById = new Map(idealMatches.map((item) => [String(item.repo.id), item]));
  const hasIdeal = idealMatches.length > 0 ? 1 : 0;
  for (const [id, candidate] of byId) {
    const raw = rawById.get(id);
    const ideal = idealById.get(id);
    const rawScore = raw ? 1 / (RRF_K + raw.rank) : 0;
    const idealScore = ideal ? 1 / (RRF_K + ideal.rank) : 0;
    candidate.denseRank = raw?.rank ?? ideal?.rank ?? null;
    candidate.denseScore = (rawScore + 0.9 * idealScore) / (1 + 0.9 * hasIdeal);
    candidate.lexicalScore = candidate.lexicalRank ? 1 / (RRF_K + candidate.lexicalRank) : 0;
    candidate.structuredScore = candidate.structuredRank
      ? 1 / (RRF_K + candidate.structuredRank)
      : 0;
    candidate.fusedScore = finiteScore(
      candidate.denseScore + 0.55 * candidate.lexicalScore + 0.25 * candidate.structuredScore,
    );
  }

  return [...byId.values()].sort((a, b) => {
    const similarityTieBreak =
      input.tieBreak === 'similarity' ? a.repo.full_name.localeCompare(b.repo.full_name) : 0;
    return (
      b.fusedScore - a.fusedScore ||
      b.lexicalScore - a.lexicalScore ||
      b.structuredScore - a.structuredScore ||
      (input.tieBreak === 'similarity'
        ? similarityTieBreak
        : (b.repo.stargazers_count || 0) - (a.repo.stargazers_count || 0)) ||
      a.repo.id - b.repo.id
    );
  });
}

export function applyRelativeCutoff(fused: FusedCandidate[], topK: number): FusedCandidate[] {
  if (fused.length === 0) return [];
  const cutoff = fused[0].fusedScore * RELATIVE_FUSION_CUTOFF;
  const filtered = fused.filter((item) => item.fusedScore >= cutoff).slice(0, topK);
  const minimum = Math.min(5, fused.length);
  return filtered.length >= minimum ? filtered : fused.slice(0, Math.min(minimum, topK));
}

function hasStrongEvidence(item: FusedCandidate, analysis: VectorQueryAnalysis | null): boolean {
  if (item.lexicalScore > 0 && item.structuredScore > 0) return true;
  const signals = repositorySignalText(item.repo);
  return (analysis?.highPrecisionTerms || []).some((term) => {
    const normalized = term.trim().toLowerCase();
    return Boolean(normalized) && signals.highPrecisionText.includes(normalized);
  });
}

function orderByGrades(
  ordered: FusedCandidate[],
  grades: Map<number, RelevanceGrade>,
): FusedCandidate[] {
  const rankById = new Map(ordered.map((item, index) => [String(item.repo.id), index]));
  return ordered
    .filter((item) => (grades.get(item.repo.id) || 0) > 0)
    .sort(
      (a, b) =>
        (grades.get(b.repo.id) || 0) - (grades.get(a.repo.id) || 0) ||
        (rankById.get(String(a.repo.id)) || 0) - (rankById.get(String(b.repo.id)) || 0),
    );
}

export function chooseFinalOrder(options: {
  ceOrdered: FusedCandidate[];
  fused: FusedCandidate[];
  graded: GradedRerankResult | null;
  topK: number;
  analysis: VectorQueryAnalysis | null;
  crossEncoderUsed: boolean;
  noPositiveGradesPolicy?: 'fallback' | 'empty';
}): FusedCandidate[] {
  const { ceOrdered, fused, graded, analysis, crossEncoderUsed } = options;
  const baseOrder = crossEncoderUsed ? ceOrdered : fused;
  const noPositiveGradesPolicy = options.noPositiveGradesPolicy ?? 'fallback';

  if (graded?.status === 'complete') {
    const ordered = orderByGrades(baseOrder, graded.grades);
    if (ordered.length > 0) return ordered.slice(0, options.topK);
    if (noPositiveGradesPolicy === 'empty') return [];
    if (crossEncoderUsed) return ceOrdered.slice(0, Math.min(options.topK, 10));
    return fused.some((item) => hasStrongEvidence(item, analysis))
      ? fused.slice(0, Math.min(5, options.topK))
      : [];
  }

  if (graded?.status === 'empty') {
    if (noPositiveGradesPolicy === 'empty') return [];
    if (crossEncoderUsed) return ceOrdered.slice(0, Math.min(options.topK, 10));
    return fused.some((item) => hasStrongEvidence(item, analysis))
      ? fused.slice(0, Math.min(5, options.topK))
      : [];
  }

  if (crossEncoderUsed) return ceOrdered.slice(0, options.topK);
  return applyRelativeCutoff(fused, options.topK);
}

export interface FinishRankedCandidatesOptions {
  fused: FusedCandidate[];
  vectorConfig: VectorSearchConfig;
  signal: AbortSignal;
  analysis: VectorQueryAnalysis | null;
  ceQuery: string;
  crossEncoder: Reranker | null;
  rerankCandidates:
    | ((
        candidates: Repository[],
        query: string,
        analysis: VectorQueryAnalysis | null,
        signal: AbortSignal,
      ) => Promise<GradedRerankResult | null>)
    | null;
  noPositiveGradesPolicy?: 'fallback' | 'empty';
  onPhase?: (phase: 'reranking') => void;
}

export interface FinishRankedCandidatesResult {
  candidates: FusedCandidate[];
  diagnostics: Pick<
    VectorSearchPipelineResult['diagnostics'],
    'crossEncoderUsed' | 'crossEncoderPartial' | 'llmStatus' | 'fallback'
  > & {
    timingsMs: Pick<VectorSearchPipelineResult['diagnostics']['timingsMs'], 'crossEncoder' | 'llm'>;
  };
}

export async function finishRankedCandidates(
  options: FinishRankedCandidatesOptions,
): Promise<FinishRankedCandidatesResult> {
  const { fused, vectorConfig, signal, analysis } = options;
  let crossEncoderUsed = false;
  let crossEncoderPartial = false;
  let ceOrdered = fused;
  const timingsMs: FinishRankedCandidatesResult['diagnostics']['timingsMs'] = {};

  const ceStarted = Date.now();
  const crossEncoderTimeoutMs =
    options.crossEncoder instanceof BuiltinOnnxCrossEncoderReranker
      ? LOCAL_ONNX_CROSS_ENCODER_TIMEOUT_MS
      : CROSS_ENCODER_TIMEOUT_MS;
  const remoteRerankDisabled =
    vectorConfig.enableReranking === false && options.crossEncoder instanceof CrossEncoderReranker;
  const ce =
    !remoteRerankDisabled && options.crossEncoder?.isAvailable()
      ? await withBudget(
          (stageSignal) =>
            options.crossEncoder!.rerank(
              options.ceQuery,
              fused.map((item) => ({
                id: String(item.repo.id),
                text: buildCrossEncoderDocument(item.repo),
              })),
              stageSignal,
            ),
          crossEncoderTimeoutMs,
          signal,
          null,
        ).catch((error) => {
          if (isAbortError(error)) throw error;
          logger.warn(
            'vector-search',
            'Cross-encoder rerank failed, continuing with fusion order',
            {
              error,
            },
          );
          return null;
        })
      : null;
  timingsMs.crossEncoder = Date.now() - ceStarted;
  if (ce && ce.length > 0) {
    crossEncoderUsed = true;
    crossEncoderPartial = ce.length < fused.length;
    ceOrdered = orderByCrossEncoder(fused, ce);
  }

  const llmCandidates = ceOrdered.slice(0, LLM_CANDIDATE_LIMIT);
  let graded: GradedRerankResult | null = null;
  let llmStatus: VectorSearchPipelineResult['diagnostics']['llmStatus'] = 'skipped';
  const llmStarted = Date.now();
  if (
    options.rerankCandidates &&
    vectorConfig.enableReranking !== false &&
    llmCandidates.length >= 3
  ) {
    options.onPhase?.('reranking');
    graded = await withBudget(
      (stageSignal) =>
        options.rerankCandidates!(
          llmCandidates.map((item) => item.repo),
          options.ceQuery,
          analysis,
          stageSignal,
        ),
      LLM_TIMEOUT_MS,
      signal,
      null,
    ).catch((error) => {
      if (isAbortError(error)) throw error;
      logger.warn('vector-search', 'Graded LLM rerank failed, continuing with CE/fusion order', {
        error,
      });
      return null;
    });
    llmStatus = graded?.status ?? 'invalid';
  }
  timingsMs.llm = Date.now() - llmStarted;
  if (signal.aborted) throw createAbortError('Search aborted');

  const candidates = chooseFinalOrder({
    ceOrdered,
    fused,
    graded,
    topK: vectorConfig.searchTopK ?? 30,
    analysis,
    crossEncoderUsed,
    noPositiveGradesPolicy: options.noPositiveGradesPolicy,
  });
  const llmSelected =
    graded?.status === 'complete' &&
    candidates.some((item) => (graded.grades.get(item.repo.id) || 0) > 0);
  const fallback: VectorSearchPipelineResult['diagnostics']['fallback'] =
    candidates.length === 0
      ? 'empty-guard'
      : llmSelected
        ? 'none'
        : crossEncoderUsed
          ? 'cross-encoder'
          : 'fusion';

  return {
    candidates,
    diagnostics: {
      crossEncoderUsed,
      crossEncoderPartial,
      llmStatus,
      fallback,
      timingsMs,
    },
  };
}

export function toSyntheticScoreMap(repositories: Repository[]): Map<string, number> {
  const total = repositories.length;
  return new Map(repositories.map((repo, index) => [String(repo.id), (total - index) / total]));
}

export function orderByCrossEncoder(
  fused: FusedCandidate[],
  results: CrossEncoderResult[],
): FusedCandidate[] {
  const byId = new Map(fused.map((item) => [String(item.repo.id), item]));
  const ordered: FusedCandidate[] = [];
  const seen = new Set<string>();
  for (const result of [...results].sort((a, b) => a.rank - b.rank)) {
    const item = byId.get(String(result.id));
    if (!item || seen.has(String(item.repo.id))) continue;
    seen.add(String(item.repo.id));
    ordered.push(item);
  }
  for (const item of fused) {
    if (!seen.has(String(item.repo.id))) ordered.push(item);
  }
  return ordered;
}

export interface RunVectorSearchPipelineOptions {
  query: string;
  repositories: Repository[];
  vectorConfig: VectorSearchConfig;
  embeddingConfig?: EmbeddingConfig | null;
  aiService: AIService | null;
  embeddingClient: EmbeddingProvider;
  vectorService: VectorStore;
  crossEncoder: Reranker | null;
  signal: AbortSignal;
  onPhase?: (phase: 'analyzing' | 'embedding' | 'recalling' | 'reranking') => void;
}

export async function runVectorSearchPipeline(
  options: RunVectorSearchPipelineOptions,
): Promise<VectorSearchPipelineResult | null> {
  const { query, repositories, vectorConfig, signal } = options;
  if (!query.trim()) return null;

  const timingsMs: VectorSearchPipelineResult['diagnostics']['timingsMs'] = {};
  const threshold = vectorConfig.searchThreshold ?? 0.35;
  const analysisEnabled = Boolean(
    options.aiService &&
    (vectorConfig.enableHyDE !== false || vectorConfig.enableReranking !== false),
  );

  if (analysisEnabled) options.onPhase?.('analyzing');
  const analysisStarted = Date.now();
  const analysisPromise = analysisEnabled
    ? withBudget(
        (stageSignal) => options.aiService!.analyzeVectorSearchQuery(query, stageSignal),
        ANALYSIS_TIMEOUT_MS,
        signal,
        null,
      ).catch((error) => {
        if (isAbortError(error)) throw error;
        logger.warn('vector-search', 'Query analysis failed, continuing without analysis', {
          error,
        });
        return null;
      })
    : Promise.resolve(null);

  options.onPhase?.('embedding');
  let rawEmbeddingFailed = false;
  let rawDenseFailed = false;
  let idealEmbeddingFailed = false;
  let idealDenseFailed = false;

  const rawEmbeddingStarted = Date.now();
  const rawEmbeddingPromise = withBudget(
    (stageSignal) => options.embeddingClient.embed([query], 'query', stageSignal),
    EMBEDDING_TIMEOUT_MS,
    signal,
    [],
    () => {
      rawEmbeddingFailed = true;
    },
  )
    .finally(() => {
      timingsMs.rawEmbedding = Date.now() - rawEmbeddingStarted;
    })
    .catch((error) => {
      if (isAbortError(error)) throw error;
      rawEmbeddingFailed = true;
      logger.warn('vector-search', 'Raw embedding or dense recall failed, continuing without it', {
        error,
      });
      return [];
    });

  let rawDenseStarted = 0;
  const rawDensePromise = rawEmbeddingPromise
    .then((vectors) => {
      if (!vectors[0]) return [];
      rawDenseStarted = Date.now();
      return withBudget(
        (stageSignal) =>
          options.vectorService.query(vectors[0], { topK: RECALL_TOP_K, threshold }, stageSignal),
        WORKER_TIMEOUT_MS,
        signal,
        [],
        () => {
          rawDenseFailed = true;
        },
      );
    })
    .finally(() => {
      if (rawDenseStarted) timingsMs.rawDense = Date.now() - rawDenseStarted;
    })
    .catch((error) => {
      if (isAbortError(error)) throw error;
      rawDenseFailed = true;
      logger.warn('vector-search', 'Raw embedding or dense recall failed, continuing without it', {
        error,
      });
      return [];
    });
  // Analysis may reject first on cancellation; keep the in-flight dense promise handled.
  void rawDensePromise.catch(() => undefined);

  const analysis = await analysisPromise;
  timingsMs.analysis = Date.now() - analysisStarted;

  let idealEmbeddingStarted = 0;
  const idealDensePromise =
    analysis?.idealDescription && vectorConfig.enableHyDE !== false
      ? (() => {
          idealEmbeddingStarted = Date.now();
          return withBudget(
            (stageSignal) =>
              options.embeddingClient.embed([analysis.idealDescription], 'query', stageSignal),
            EMBEDDING_TIMEOUT_MS,
            signal,
            [],
            () => {
              idealEmbeddingFailed = true;
            },
          )
            .finally(() => {
              timingsMs.idealEmbedding = Date.now() - idealEmbeddingStarted;
            })
            .catch((error) => {
              if (isAbortError(error)) throw error;
              idealEmbeddingFailed = true;
              logger.warn(
                'vector-search',
                'Ideal embedding or dense recall failed, continuing without it',
                { error },
              );
              return [];
            });
        })()
          .then((vectors) => {
            if (!vectors[0]) return [];
            const started = Date.now();
            return withBudget(
              (stageSignal) =>
                options.vectorService.query(
                  vectors[0],
                  { topK: RECALL_TOP_K, threshold },
                  stageSignal,
                ),
              WORKER_TIMEOUT_MS,
              signal,
              [],
              () => {
                idealDenseFailed = true;
              },
            ).finally(() => {
              timingsMs.idealDense = Date.now() - started;
            });
          })
          .catch((error) => {
            if (isAbortError(error)) throw error;
            idealDenseFailed = true;
            logger.warn(
              'vector-search',
              'Ideal embedding or dense recall failed, continuing without it',
              { error },
            );
            return [];
          })
      : Promise.resolve([]);

  const [rawMatchResults, idealMatchResults] = await Promise.all([
    rawDensePromise,
    idealDensePromise,
  ]);
  if (signal.aborted) throw createAbortError('Search aborted');

  options.onPhase?.('recalling');
  const repoById = buildRepoIndex(repositories);
  const rawMatches = hydrateMatches(rawMatchResults, repoById);
  const idealMatches = hydrateMatches(idealMatchResults, repoById);
  const lexical = AIService.rankLexicalCandidates(
    repositories,
    query,
    analysis?.keywords ?? [],
  ).filter((item) => item.score > 0);
  const structured = rankStructuredCandidates(repositories, analysis, query);
  const fused = fuseCandidates({ rawMatches, idealMatches, lexical, structured }).slice(
    0,
    RECALL_TOP_K,
  );

  const embeddingFailed = rawEmbeddingFailed || idealEmbeddingFailed;
  const denseFailed = rawDenseFailed || idealDenseFailed;
  const emptyDenseRecall = rawMatches.length === 0 && idealMatches.length === 0;
  const emptyFusedRecall = fused.length === 0;
  const degraded = embeddingFailed || denseFailed || emptyDenseRecall || emptyFusedRecall;
  const reason: VectorSearchDegradationReason | null = embeddingFailed
    ? 'embedding_failed'
    : denseFailed
      ? 'dense_recall_failed'
      : emptyDenseRecall || emptyFusedRecall
        ? 'empty_recall'
        : null;
  const degradation: VectorSearchDegradation = {
    degraded,
    fallbackToKeyword: emptyFusedRecall,
    reason,
    rawEmbeddingFailed,
    idealEmbeddingFailed,
    rawDenseFailed,
    idealDenseFailed,
    emptyFusedRecall,
  };

  if (emptyFusedRecall) {
    return {
      repositories: [],
      scoreMap: new Map(),
      diagnostics: {
        analysisUsed: Boolean(analysis),
        rawDenseCount: rawMatches.length,
        idealDenseCount: idealMatches.length,
        lexicalCount: lexical.length,
        structuredCount: structured.length,
        fusedCount: 0,
        crossEncoderUsed: false,
        crossEncoderPartial: false,
        llmStatus: 'skipped',
        fallback: 'none',
        timingsMs,
      },
      degradation,
    };
  }

  const finished = await finishRankedCandidates({
    fused,
    vectorConfig,
    signal,
    analysis,
    ceQuery: query,
    crossEncoder: options.crossEncoder,
    rerankCandidates: options.aiService
      ? (candidates, ignoredQuery, rerankAnalysis, stageSignal) =>
          options.aiService!.rerankRepositoriesGraded(
            candidates,
            ignoredQuery,
            rerankAnalysis,
            stageSignal,
          )
      : null,
    onPhase: options.onPhase,
  });
  timingsMs.crossEncoder = finished.diagnostics.timingsMs.crossEncoder;
  timingsMs.llm = finished.diagnostics.timingsMs.llm;
  const finalCandidates = finished.candidates;
  const finalRepos = finalCandidates.map((item) => item.repo);
  const explanationLanguage = getCurrentAppLanguage();
  const overview = analysis?.intent?.trim()
    ? analysis.intent.trim().slice(0, 60)
    : buildDeterministicSearchOverview(query, finalRepos, explanationLanguage);
  const matchReasons = buildDeterministicMatchReasonsMap(
    finalRepos,
    query,
    explanationLanguage,
    analysis?.keywords ?? [],
  );

  return {
    repositories: finalRepos,
    scoreMap: toSyntheticScoreMap(finalRepos),
    overview,
    matchReasons,
    diagnostics: {
      analysisUsed: Boolean(analysis),
      rawDenseCount: rawMatches.length,
      idealDenseCount: idealMatches.length,
      lexicalCount: lexical.length,
      structuredCount: structured.length,
      fusedCount: fused.length,
      ...finished.diagnostics,
      timingsMs,
    },
    degradation,
  };
}
