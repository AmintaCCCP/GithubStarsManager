import type { AppLanguage } from '../../i18n/languages';
import { resolvePromptTemplateLang } from '../../i18n/aiLanguage';
import type { AIConfig, Repository } from '../../types';
import type {
  RepositoryChatAgentBudget,
  RepositoryChatExecutionStage,
  RepositoryChatMessage,
  RepositoryChatSession,
  RepositoryChatTaskDepth,
  RepositoryChatToolEvent,
  ToolEvidence,
} from '../../types/repositoryChat';
import { AIService, type AIChatTextPurpose } from '../aiService';
import type { EvidenceGate, RequirementAssessment } from './retrieval';

export type ChatToolName =
  | 'read_repo_tree'
  | 'read_repo_file'
  | 'read_releases'
  | 'search_issues'
  | 'plan_research'
  | 'understand_query'
  | 'evidence_gate'
  | 'replan_research'
  | 'escalate_to_code'
  | 'escalate_to_meta'
  | 'synthesize_answer'
  | 'turn_metrics';

export interface ChatToolEventInput {
  toolName: ChatToolName;
  status: RepositoryChatToolEvent['status'];
  paramSummary: string;
  stage?: RepositoryChatExecutionStage;
  round?: number;
  detail?: string;
  durationMs?: number;
  resultSize?: number;
  evidenceId?: string;
}

export interface RepositoryChatTurnInput {
  repository: Repository;
  session: RepositoryChatSession;
  messages: RepositoryChatMessage[];
  question: string;
  githubToken: string;
  aiConfig: AIConfig;
  language: AppLanguage;
  maxToolsPerTurn: number;
  agentBudget?: Partial<RepositoryChatAgentBudget>;
  taskDepth?: RepositoryChatTaskDepth;
  fastPath?: boolean;
  streaming?: boolean;
  enableAgentToolLoop?: boolean;
  onAnswerChunk?: (fullText: string) => void;
  onEvidence?: (evidences: ToolEvidence[]) => void;
  priorEvidence?: ToolEvidence[];
  signal?: AbortSignal;
  onToolEvent?: (event: ChatToolEventInput) => void;
}

export interface RepositoryChatTurnResult {
  content: string;
  evidences: ToolEvidence[];
}

export type AgentToolResult<T> =
  | { ok: true; value: T }
  | {
      ok: false;
      errorCode: 'budget_exhausted' | 'duplicate_action' | 'tool_error';
      message: string;
    };

export type ResolvedTurnLimits = { budget: RepositoryChatAgentBudget; answerMaxTokens: number };

export interface EvidenceToolbox {
  readonly budget: RepositoryChatAgentBudget;
  readonly toolErrors: string[];
  emit: (event: ChatToolEventInput) => void;
  hasTime: () => boolean;
  remainingMs: () => number;
  failBudget: (
    summary: string,
    stage: RepositoryChatExecutionStage,
    round?: number,
  ) => AgentToolResult<never>;
  invokeTool: <T>(
    toolName: ChatToolName,
    params: unknown,
    paramSummary: string,
    stage: RepositoryChatExecutionStage,
    round: number | undefined,
    detail: string,
    action: (signal: AbortSignal) => Promise<T>,
  ) => Promise<AgentToolResult<T>>;
  callModelWithRetry: (
    toolName: ChatToolName,
    paramSummary: string,
    stage: RepositoryChatExecutionStage,
    round: number | undefined,
    detail: string,
    system: string,
    user: string,
    maxTokens: number,
    retryLimit: number,
    timeoutMs?: number,
    ignoreBudget?: boolean,
    deadlineAt?: number,
    purpose?: AIChatTextPurpose,
  ) => Promise<string | null>;
  recordLlmCall: () => void;
  recordFirstToken: () => void;
  emitTurnMetrics: (metrics: { fastPath: boolean; endReason: string; rounds: number }) => void;
}

export type EvidenceCoverageResult = {
  gate: EvidenceGate;
  requirements: RequirementAssessment[];
  missing: string[];
};

export interface TurnLifecycleContext {
  ai: AIService;
  ctx: EvidenceToolbox;
  budget: RepositoryChatAgentBudget;
  answerMaxTokens: number;
  state: { rounds: number };
}

export interface TurnLifecycleFactories {
  resolveTurnLimits: (input: RepositoryChatTurnInput) => ResolvedTurnLimits;
  createEvidenceToolbox: (
    input: RepositoryChatTurnInput,
    budget: RepositoryChatAgentBudget,
    ai: AIService,
  ) => EvidenceToolbox;
  createAIService?: (aiConfig: AIConfig, language: AppLanguage) => AIService;
}

export const runRepositoryChatTurnLifecycle = async (
  input: RepositoryChatTurnInput,
  factories: TurnLifecycleFactories,
  runLoop: (
    input: RepositoryChatTurnInput,
    deps: TurnLifecycleContext,
  ) => Promise<RepositoryChatTurnResult>,
): Promise<RepositoryChatTurnResult> => {
  const zh = resolvePromptTemplateLang(input.language) === 'zh';
  if (!input.session.sourceRefSha)
    throw new Error('A pinned source SHA is required before asking this repository');
  if (!input.githubToken)
    throw new Error(
      zh ? '请先配置 GitHub token。' : 'Configure a GitHub token before asking this repository.',
    );
  if (!input.question.trim()) throw new Error(zh ? '请输入问题。' : 'Enter a question.');

  const { budget, answerMaxTokens } = factories.resolveTurnLimits(input);
  const ai = factories.createAIService
    ? factories.createAIService(input.aiConfig, input.language)
    : new AIService(input.aiConfig, input.language);
  const ctx = factories.createEvidenceToolbox(input, budget, ai);
  const state = { rounds: 0 };
  try {
    return await runLoop(input, { ai, ctx, budget, answerMaxTokens, state });
  } finally {
    ctx.emitTurnMetrics({
      fastPath: false,
      endReason: input.signal?.aborted ? 'aborted' : 'error',
      rounds: state.rounds,
    });
  }
};

export const formatUnmetRequirementsNote = (
  unmetRequirements: readonly string[],
  language: AppLanguage,
): string => {
  if (unmetRequirements.length === 0) return '';
  return resolvePromptTemplateLang(language) === 'zh'
    ? `\n\n未满足的回答要求（不得当作事实）：${unmetRequirements.join('；')}。请明确标注仍未证实的内容。`
    : `\n\nUnmet answer requirements (do not present as facts): ${unmetRequirements.join('; ')}. Explicitly mark what remains unverified.`;
};
