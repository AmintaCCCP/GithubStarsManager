import { resolvePromptTemplateLang } from '../../i18n/aiLanguage';
import type { AppLanguage } from '../../i18n/languages';
import type { ToolEvidence } from '../../types/repositoryChat';
import type { AIService } from '../aiService';
import type { GitHubApiService, RepositoryTreeRead } from '../githubApi';
import { detectMetaIntent, metaTargetForKind } from '../repositoryChatMetaSources';
import { readRepositoryTreeWithCache } from './cache';
import { detectResearchFocus, type CachedDocument } from './retrieval';
import type {
  EvidenceCoverageResult,
  EvidenceToolbox,
  RepositoryChatTurnInput,
  RepositoryChatTurnResult,
} from './turnLifecycle';

export interface PreflightAndTreeOptions {
  input: RepositoryChatTurnInput;
  ai: AIService;
  ctx: EvidenceToolbox;
  github: GitHubApiService;
  owner: string;
  repo: string;
  answerMaxTokens: number;
  priorEvidences: ToolEvidence[];
  evidences: ToolEvidence[];
  documents: Map<string, CachedDocument>;
  metaSet: Set<string>;
  metaFetched: Set<string>;
  preflightQuestion?: string;
  resolvePreflightQuestion?: () => Promise<string>;
  coverageInput?: RepositoryChatTurnInput;
  focus?: string;
  metaTargets?: string[];
  evaluateCoverage: (
    input: RepositoryChatTurnInput,
    question: string,
    evidences: ToolEvidence[],
    documents: Map<string, CachedDocument>,
    documentationCandidates: string[],
    codeCandidates: string[],
    allowedDocumentation: Set<string>,
    allowedCode: Set<string>,
    allowedMeta: Set<string>,
    callModelWithRetry: EvidenceToolbox['callModelWithRetry'],
    round: number,
    intent: string,
  ) => Promise<EvidenceCoverageResult | null>;
  isCoverageApproved: (coverage: EvidenceCoverageResult) => boolean;
  synthesizeAnswer: (
    ai: AIService,
    input: RepositoryChatTurnInput,
    evidences: ToolEvidence[],
    round: number,
    answerMaxTokens: number,
    callModelWithRetry: EvidenceToolbox['callModelWithRetry'],
    extraUserNote: string,
    hooks: { recordLlmCall?: () => void; recordFirstToken?: () => void },
    intent: string,
  ) => Promise<string>;
  insufficientResponse: (language: AppLanguage, reason: string, hadToolError?: boolean) => string;
  onCoverage?: (coverage: EvidenceCoverageResult) => void;
  formatCoverageEvent: (coverage: EvidenceCoverageResult) => {
    paramSummary: string;
    detail: string;
  };
  warnOnTreeTruncated?: boolean;
}

export type PreflightAndTreeResult =
  | { kind: 'early_return'; result: RepositoryChatTurnResult }
  | { kind: 'tree_loaded'; tree: RepositoryTreeRead };

export const runPreflightAndLoadTree = async (
  opts: PreflightAndTreeOptions,
): Promise<PreflightAndTreeResult> => {
  const {
    input,
    ai,
    ctx,
    github,
    owner,
    repo,
    answerMaxTokens,
    priorEvidences,
    evidences,
    documents,
    metaSet,
    metaFetched,
  } = opts;
  const zh = resolvePromptTemplateLang(input.language) === 'zh';

  if (priorEvidences.length > 0) {
    const preflightQuestion =
      opts.preflightQuestion ??
      (opts.resolvePreflightQuestion ? await opts.resolvePreflightQuestion() : input.question);
    const preflightFocus = opts.focus ?? detectResearchFocus(preflightQuestion);
    const preflightMetaTargets =
      opts.metaTargets ??
      Array.from(
        new Set([...detectMetaIntent(input.question), ...detectMetaIntent(preflightQuestion)]),
      ).map(metaTargetForKind);
    const coverage = await opts.evaluateCoverage(
      opts.coverageInput ?? input,
      preflightQuestion,
      evidences,
      documents,
      [],
      [],
      new Set(),
      new Set(),
      metaSet,
      ctx.callModelWithRetry,
      0,
      preflightFocus,
    );
    if (coverage) {
      opts.onCoverage?.(coverage);
      const coverageEvent = opts.formatCoverageEvent(coverage);
      ctx.emit({
        toolName: 'evidence_gate',
        status: 'success',
        paramSummary: coverageEvent.paramSummary,
        stage: 'verification',
        round: 0,
        detail: coverageEvent.detail,
      });
      if (
        opts.isCoverageApproved(coverage) &&
        preflightMetaTargets.every((path) => metaFetched.has(path))
      ) {
        const content = await opts.synthesizeAnswer(
          ai,
          input,
          evidences,
          0,
          answerMaxTokens,
          ctx.callModelWithRetry,
          '',
          { recordLlmCall: ctx.recordLlmCall, recordFirstToken: ctx.recordFirstToken },
          preflightFocus,
        );
        ctx.emitTurnMetrics({ fastPath: false, endReason: 'prior_evidence', rounds: 0 });
        return { kind: 'early_return', result: { content, evidences } };
      }
    }
  }

  const treeResult = await ctx.invokeTool(
    'read_repo_tree',
    { ref: input.session.sourceRefSha },
    zh ? '读取固定 SHA 文件树' : 'Read pinned-SHA file tree',
    'context',
    undefined,
    zh
      ? `所有读取固定在 ref=${input.session.sourceRefSha.slice(0, 7)}。`
      : `All reads are pinned to ref=${input.session.sourceRefSha.slice(0, 7)}.`,
    async (signal) =>
      await readRepositoryTreeWithCache(
        github,
        input.repository.full_name,
        owner,
        repo,
        input.session.sourceRefSha,
        signal,
      ),
  );
  if (!treeResult.ok) {
    ctx.emitTurnMetrics({ fastPath: false, endReason: 'tree_read_failed', rounds: 0 });
    return {
      kind: 'early_return',
      result: {
        content: opts.insufficientResponse(input.language, treeResult.message, true),
        evidences,
      },
    };
  }
  if (opts.warnOnTreeTruncated && treeResult.value.truncated) {
    ctx.emit({
      toolName: 'read_repo_tree',
      status: 'success',
      paramSummary: zh
        ? '读取固定 SHA 文件树（被 GitHub 截断）'
        : 'Read pinned-SHA file tree (truncated by GitHub)',
      stage: 'context',
      detail: zh
        ? '文件清单超过 GitHub 限制被截断，未列出的文件无法读取。'
        : 'The file listing exceeded GitHub limits and was truncated; unlisted files cannot be read.',
    });
  }
  return { kind: 'tree_loaded', tree: treeResult.value };
};
