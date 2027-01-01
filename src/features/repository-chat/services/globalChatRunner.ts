import type { AIConfig, EmbeddingConfig, Repository, VectorSearchConfig } from '../../../types';
import type {
  RepositoryChatMessage,
  RepositoryChatToolEvent,
  RepositoryChatTurnMetrics,
  ToolEvidence,
} from '../../../types/repositoryChat';
import type { AppLanguage } from '../../../i18n/languages';
import { getOutputLanguageDirective } from '../../../i18n/aiLanguage';
import { AIService, AIStreamUnsupportedError, isAbortError } from '../../../services/aiService';
import { getExcludePersonalNotesFromRemoteAI } from '../../../services/aiPrivacySettings';
import { createCrossEncoderReranker } from '../../../services/crossEncoderReranker';
import {
  rankStructuredCandidates,
  runVectorSearchPipeline,
} from '../../../services/vectorSearchPipeline';
import { createEmbeddingClient, createVectorStore } from '../../../services/vectorSearchService';
import {
  resolveEmbeddingModelId,
  resolveEmbeddingProvider,
  resolveVectorStorageBackend,
} from '../../../constants/builtinOnnxModels';
import { createSecureId } from '../../../utils/cryptoRandom';
import { NO_LICENSE_SENTINEL, normalizeLicense } from '../../../utils/licenseFilter';

export interface GlobalChatCandidate {
  repository: Repository;
  source: 'existing-vector' | 'local-library';
  score: number;
  excerpt: string;
}

export interface GlobalChatRecallOptions {
  query: string;
  repositories: Repository[];
  vectorSearchConfig?: VectorSearchConfig | null;
  embeddingConfig?: EmbeddingConfig | null;
  aiConfig?: AIConfig | null;
  language: AppLanguage;
  excludePersonalNotes?: boolean;
  limit?: number;
  signal: AbortSignal;
}

export interface GlobalChatTurnOptions {
  repositories: Repository[];
  messages: RepositoryChatMessage[];
  question: string;
  aiConfig: AIConfig;
  vectorSearchConfig?: VectorSearchConfig | null;
  embeddingConfig?: EmbeddingConfig | null;
  language: AppLanguage;
  excludePersonalNotes?: boolean;
  streaming?: boolean;
  signal: AbortSignal;
  priorEvidence?: ToolEvidence[];
  onToolEvent?: (
    event: Omit<RepositoryChatToolEvent, 'id' | 'sessionId' | 'messageId' | 'createdAt'> & {
      toolName: string;
    },
  ) => void;
  onEvidence?: (evidences: ToolEvidence[]) => void;
  onAnswerChunk?: (fullText: string) => void;
}

export interface GlobalChatTurnResult {
  content: string;
  evidences: ToolEvidence[];
}

const DEFAULT_CANDIDATE_LIMIT = 10;

function tokenizeQuery(query: string): string[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];
  const rawTokens = normalized.split(/[\s,，。！？；：、/|()[\]{}<>"'`]+/).filter(Boolean);
  const tokens = new Set<string>();
  for (const token of rawTokens) {
    if (token.length >= 2) tokens.add(token);
    // Split CJK runs into bigrams as well so Chinese queries match local descriptions/tags
    if (/[\p{Script=Han}]/u.test(token) && token.length > 2) {
      for (let i = 0; i < token.length - 1; i += 1) {
        tokens.add(token.slice(i, i + 2));
      }
    }
  }
  return [...tokens];
}

function buildRepositoryExcerpt(repo: Repository, excludePersonalNotes: boolean): string {
  const parts: string[] = [];
  if (repo.ai_summary?.trim()) {
    parts.push(repo.ai_summary.trim());
  } else if (repo.description?.trim()) {
    parts.push(repo.description.trim());
  } else if (repo.custom_description?.trim()) {
    parts.push(repo.custom_description.trim());
  }
  if (!excludePersonalNotes && repo.custom_notes?.trim()) {
    const cleaned = repo.custom_notes.replace(/\s+/g, ' ').trim().slice(0, 240);
    if (cleaned) parts.push(`Notes: ${cleaned}`);
  }
  const tags = [
    ...new Set([...(repo.topics || []), ...(repo.ai_tags || []), ...(repo.custom_tags || [])]),
  ]
    .filter(Boolean)
    .slice(0, 8);
  if (tags.length > 0) {
    parts.push(`Tags: ${tags.join(', ')}`);
  }
  return parts.join('\n').slice(0, 600) || repo.full_name;
}

/**
 * Local lexical + structured metadata recall fallback when vector search is not enabled
 * or returns no candidates. Respects excludePersonalNotes strictly.
 */
export function recallLocalStarredCandidates(
  query: string,
  repositories: Repository[],
  options: { excludePersonalNotes?: boolean; limit?: number } = {},
): GlobalChatCandidate[] {
  const excludePersonalNotes =
    options.excludePersonalNotes ?? getExcludePersonalNotesFromRemoteAI();
  const limit = options.limit ?? DEFAULT_CANDIDATE_LIMIT;
  if (repositories.length === 0) return [];

  const tokens = tokenizeQuery(query);
  const structured = rankStructuredCandidates(repositories, null, query);
  const structuredScoreById = new Map<number, number>(
    structured.map((item) => [item.repo.id, item.score]),
  );

  const scored: Array<{ repo: Repository; score: number }> = [];

  for (const repo of repositories) {
    const tags = [
      ...(repo.topics || []),
      ...(repo.ai_tags || []),
      ...(repo.custom_tags || []),
      ...(repo.ai_platforms || []),
      repo.custom_category || '',
      repo.language || '',
    ]
      .join(' ')
      .toLowerCase();
    const nameText = `${repo.full_name} ${repo.name} ${repo.custom_alias || ''}`.toLowerCase();
    const bodyText = [
      repo.description || '',
      repo.ai_summary || '',
      repo.custom_description || '',
      !excludePersonalNotes ? repo.custom_notes || '' : '',
    ]
      .join(' ')
      .toLowerCase();

    let score = structuredScoreById.get(repo.id) ?? 0;
    for (const token of tokens) {
      if (nameText.includes(token)) score += 3.0;
      if (tags.includes(token)) score += 2.2;
      if (bodyText.includes(token)) score += 1.2;
    }

    if (score > 0) {
      scored.push({ repo, score });
    }
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      (b.repo.stargazers_count || 0) - (a.repo.stargazers_count || 0) ||
      a.repo.id - b.repo.id,
  );

  const selected =
    scored.length > 0
      ? scored.slice(0, limit)
      : [...repositories]
          .sort((a, b) => (b.stargazers_count || 0) - (a.stargazers_count || 0))
          .slice(0, Math.min(limit, 8))
          .map((repo, idx) => ({ repo, score: 1 / (idx + 1) }));

  return selected.map(({ repo, score }) => ({
    repository: repo,
    source: 'local-library',
    score,
    excerpt: buildRepositoryExcerpt(repo, excludePersonalNotes),
  }));
}

/**
 * Two-stage recall across the starred library: uses vectorSearchPipeline when enabled
 * and configured, and automatically falls back to local keyword + metadata recall.
 */
export async function recallGlobalChatCandidates(
  options: GlobalChatRecallOptions,
): Promise<{ candidates: GlobalChatCandidate[]; usedVectorSearch: boolean }> {
  const {
    query,
    repositories,
    vectorSearchConfig,
    embeddingConfig,
    aiConfig,
    language,
    signal,
    limit = DEFAULT_CANDIDATE_LIMIT,
  } = options;
  const excludePersonalNotes =
    options.excludePersonalNotes ?? getExcludePersonalNotesFromRemoteAI();

  const storageBackend = resolveVectorStorageBackend(vectorSearchConfig);
  const embeddingProvider = resolveEmbeddingProvider(vectorSearchConfig);
  const storageReady =
    storageBackend === 'local' ||
    Boolean(vectorSearchConfig?.workerUrl?.trim() && vectorSearchConfig?.authToken?.trim());
  const embeddingReady =
    embeddingProvider === 'builtin-onnx' ||
    Boolean(embeddingConfig?.baseUrl?.trim() && embeddingConfig?.model?.trim());
  const canUseVector = Boolean(vectorSearchConfig?.enabled && storageReady && embeddingReady);

  if (canUseVector && vectorSearchConfig) {
    try {
      const embeddingClient = createEmbeddingClient(vectorSearchConfig, embeddingConfig, {
        priority: 'high',
      });
      if (!embeddingClient) {
        throw new Error('Embedding provider is not configured');
      }
      const vectorService = createVectorStore(vectorSearchConfig, {
        modelId: resolveEmbeddingModelId(vectorSearchConfig, embeddingConfig),
      });
      const crossEncoder = createCrossEncoderReranker(vectorSearchConfig, embeddingConfig) ?? null;
      const aiService = aiConfig ? new AIService(aiConfig, language) : null;

      const pipelineResult = await runVectorSearchPipeline({
        query,
        repositories,
        vectorConfig: vectorSearchConfig,
        embeddingConfig,
        aiService,
        embeddingClient,
        vectorService,
        crossEncoder,
        signal,
      });

      if (pipelineResult && pipelineResult.repositories.length > 0) {
        const candidates: GlobalChatCandidate[] = pipelineResult.repositories
          .slice(0, limit)
          .map((repo) => ({
            repository: repo,
            source: 'existing-vector',
            score: pipelineResult.scoreMap.get(String(repo.id)) ?? 0.5,
            excerpt: buildRepositoryExcerpt(repo, excludePersonalNotes),
          }));
        return { candidates, usedVectorSearch: true };
      }
    } catch (error) {
      if (isAbortError(error) || signal.aborted) throw error;
      console.warn('[global-chat] vector recall failed, falling back to local recall', error);
    }
  }

  return {
    candidates: recallLocalStarredCandidates(query, repositories, {
      excludePersonalNotes,
      limit,
    }),
    usedVectorSearch: false,
  };
}

/**
 * Builds the system and user prompts for global starred-library RAG Q&A.
 * Strictly omits custom_notes when excludePersonalNotes is true.
 */
export function buildGlobalChatPrompt(options: {
  question: string;
  candidates: GlobalChatCandidate[];
  history: RepositoryChatMessage[];
  language: AppLanguage;
  excludePersonalNotes?: boolean;
}): { system: string; user: string } {
  const excludePersonalNotes =
    options.excludePersonalNotes ?? getExcludePersonalNotesFromRemoteAI();
  const langDirective = getOutputLanguageDirective(options.language);

  const system = [
    "You are StarVault AI, a technical advisor answering questions across the user's starred GitHub repositories.",
    langDirective,
    'Base your recommendations strictly on the recalled starred repositories provided below.',
    'Whenever you recommend or reference a repository, cite it inline using its exact full name inside backticks, e.g. `owner/repo`.',
    'Compare trade-offs concisely and clearly. Do not fabricate repositories that are not in the provided list.',
  ].join(' ');

  const candidateBlocks = options.candidates.map((item, index) => {
    const repo = item.repository;
    const lic = normalizeLicense(repo.license);
    const tags = [
      ...new Set([...(repo.topics || []), ...(repo.ai_tags || []), ...(repo.custom_tags || [])]),
    ].filter(Boolean);
    const lines = [
      `[${index + 1}] ${repo.full_name}`,
      repo.custom_alias?.trim() ? `- Alias: ${repo.custom_alias.trim()}` : null,
      `- Language: ${repo.language || 'Unknown'} | Stars: ${repo.stargazers_count || 0}`,
      lic !== NO_LICENSE_SENTINEL ? `- License: ${lic}` : null,
      repo.description?.trim() ? `- Description: ${repo.description.trim()}` : null,
      repo.ai_summary?.trim() ? `- AI Summary: ${repo.ai_summary.trim()}` : null,
      repo.custom_description?.trim()
        ? `- Custom Description: ${repo.custom_description.trim()}`
        : null,
      !excludePersonalNotes && repo.custom_notes?.trim()
        ? `- Personal Notes: ${repo.custom_notes.replace(/\s+/g, ' ').trim().slice(0, 600)}`
        : null,
      tags.length > 0 ? `- Tags: ${tags.slice(0, 12).join(', ')}` : null,
      `- URL: ${repo.html_url}`,
    ].filter((line): line is string => Boolean(line));
    return lines.join('\n');
  });

  const priorTurns = options.history
    .filter((msg) => (msg.role === 'user' || msg.role === 'assistant') && msg.content.trim())
    .slice(-8)
    .map(
      (msg) =>
        `${msg.role === 'user' ? 'User' : 'Assistant'}: ${msg.content.trim().slice(0, 1200)}`,
    )
    .join('\n\n');

  const user = [
    `Recalled starred repositories (${options.candidates.length}):`,
    candidateBlocks.length > 0
      ? candidateBlocks.join('\n\n')
      : '(No matching starred repositories found.)',
    priorTurns ? `\nPrevious conversation:\n${priorTurns}` : '',
    `\nUser question: ${options.question.trim()}`,
  ]
    .filter(Boolean)
    .join('\n');

  return { system, user };
}

/**
 * Normalizes bare numeric citations like `[1]` in global chat answers into backticked
 * `owner/repo` tokens (outside fenced code blocks) so CitationBadge renders them inline.
 */
export function normalizeGlobalCitations(
  content: string,
  candidates: GlobalChatCandidate[],
): string {
  if (!content || candidates.length === 0) return content;
  let inFence = false;
  return content
    .split('\n')
    .map((line) => {
      if (/^\s{0,3}(?:```|~~~)/.test(line)) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      return line.replace(/(?<!`)\[(\d+)\](?!\()/g, (match, digits: string) => {
        const index = Number(digits) - 1;
        const candidate = candidates[index];
        return candidate ? `\`${candidate.repository.full_name}\`` : match;
      });
    })
    .join('\n');
}

export async function runGlobalChatTurn(
  options: GlobalChatTurnOptions,
): Promise<GlobalChatTurnResult> {
  const {
    repositories,
    messages,
    question,
    aiConfig,
    vectorSearchConfig,
    embeddingConfig,
    language,
    streaming = true,
    signal,
    onToolEvent,
    onEvidence,
    onAnswerChunk,
  } = options;
  const excludePersonalNotes =
    options.excludePersonalNotes ?? getExcludePersonalNotesFromRemoteAI();

  const startedAt = Date.now();
  onToolEvent?.({
    toolName: 'recall_starred_repositories',
    status: 'running',
    stage: 'retrieval',
    round: 1,
    paramSummary: question.slice(0, 80),
  });

  const { candidates, usedVectorSearch } = await recallGlobalChatCandidates({
    query: question,
    repositories,
    vectorSearchConfig,
    embeddingConfig,
    aiConfig,
    language,
    excludePersonalNotes,
    signal,
  });

  if (signal.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const retrievedAt = new Date().toISOString();
  const evidences: ToolEvidence[] = candidates.map((candidate) => {
    const repo = candidate.repository;
    const hasSummary = Boolean(
      repo.ai_summary?.trim() || repo.description?.trim() || repo.custom_description?.trim(),
    );
    const isVector = candidate.source === 'existing-vector' || usedVectorSearch;
    const sourceLabel = isVector
      ? hasSummary
        ? 'vector-summary'
        : 'vector-metadata'
      : hasSummary
        ? 'local-summary'
        : 'local-metadata';
    return {
      id: createSecureId('evidence'),
      source: candidate.source,
      repoId: repo.id,
      repoFullName: repo.full_name,
      sourceLabel,
      url: repo.html_url,
      excerpt: candidate.excerpt,
      retrievedAt,
    };
  });

  onToolEvent?.({
    toolName: 'recall_starred_repositories',
    status: 'success',
    stage: 'retrieval',
    round: 1,
    paramSummary: question.slice(0, 80),
    detail: `${candidates.length} repositories (${usedVectorSearch ? 'vector' : 'local'})`,
    durationMs: Date.now() - startedAt,
    resultSize: candidates.length,
  });

  if (evidences.length > 0) {
    onEvidence?.(evidences);
  }

  // Exclude the just-appended user message from history so it is not duplicated in the prompt
  const priorHistory = messages.slice(0, -1);
  const { system, user } = buildGlobalChatPrompt({
    question,
    candidates,
    history: priorHistory,
    language,
    excludePersonalNotes,
  });

  const aiService = new AIService(aiConfig, language);
  let accumulated = '';
  let llmCalls = 0;
  let firstTokenMs: number | undefined;

  const runNonStreaming = async () => {
    llmCalls += 1;
    const full = await aiService.generateChatText({
      system,
      user,
      temperature: 0.2,
      maxTokens: 3200,
      signal,
    });
    accumulated = full;
    onAnswerChunk?.(normalizeGlobalCitations(accumulated, candidates));
  };

  if (streaming) {
    try {
      llmCalls += 1;
      accumulated = await aiService.generateChatTextStream({
        system,
        user,
        temperature: 0.2,
        maxTokens: 3200,
        signal,
        onChunk: (delta) => {
          if (signal.aborted) return;
          if (firstTokenMs === undefined && delta) {
            firstTokenMs = Math.max(0, Date.now() - startedAt);
          }
          accumulated += delta;
          onAnswerChunk?.(normalizeGlobalCitations(accumulated, candidates));
        },
      });
    } catch (streamError) {
      if (streamError instanceof AIStreamUnsupportedError) {
        await runNonStreaming();
      } else {
        throw streamError;
      }
    }
  } else {
    await runNonStreaming();
  }

  if (signal.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const totalMs = Math.max(0, Date.now() - startedAt);
  const metrics: RepositoryChatTurnMetrics = {
    llmCalls,
    toolCalls: 1,
    rounds: 1,
    ...(firstTokenMs !== undefined ? { ttftMs: firstTokenMs } : {}),
    totalMs,
    fastPath: false,
    endReason: 'global_recall_complete',
  };
  onToolEvent?.({
    toolName: 'turn_metrics',
    status: 'success',
    stage: 'answer',
    round: 1,
    paramSummary: `${candidates.length} repositories (${usedVectorSearch ? 'vector' : 'local'})`,
    detail: JSON.stringify(metrics),
    durationMs: totalMs,
    resultSize: candidates.length,
  });

  const content = normalizeGlobalCitations(accumulated.trim(), candidates);
  return { content, evidences };
}
