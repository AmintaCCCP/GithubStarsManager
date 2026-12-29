import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useT } from '../../../i18n/useT';
import { getOutputLanguageDirective, resolvePromptTemplateLang } from '../../../i18n/aiLanguage';
import { formatDate } from '../../../i18n/format';
import type { Repository } from '../../../types';
import { useAppStore } from '../../../store/useAppStore';
import { useDialog } from '../../../hooks/useDialog';
import { AIService, AIStreamUnsupportedError, isAbortError } from '../../../services/aiService';
import { getExcludePersonalNotesFromRemoteAI } from '../../../services/aiPrivacySettings';
import { safeWriteText } from '../../../utils/clipboardUtils';
import { useUserFacingError } from '../../../utils/userFacingError';
import { logger } from '../../../services/logger';
import {
  buildCompareMarkdownReport,
  buildComparePromptContext,
  buildRepositoryCompareColumns,
  filterValidCompareHistoryTurns,
  type CompareChatTurn,
  type CompareChatTurnKind,
  type CompareHealthFactTags,
  type RepositoryCompareColumn,
} from '../application/repositoryCompare';

export interface UseRepositoryCompareResult {
  columns: RepositoryCompareColumn[];
  turns: CompareChatTurn[];
  streamingText: string;
  isGenerating: boolean;
  error: string | null;
  hasAIConfig: boolean;
  generateSummary: () => Promise<void>;
  askFollowUp: (question: string) => Promise<void>;
  stopGeneration: () => void;
  retryTurn: (turnId: string) => Promise<void>;
  restoreFailedTurn: (turnId: string) => string | null;
  resetConversation: () => void;
  copyMarkdownReport: () => Promise<boolean>;
  formatHealthFacts: (facts: CompareHealthFactTags) => string;
}

export function useRepositoryCompare(
  repositories: Repository[],
  isOpen: boolean,
): UseRepositoryCompareResult {
  const { aiConfigs, activeAIConfig, language, releases, userId } = useAppStore(
    useShallow((state) => ({
      aiConfigs: state.aiConfigs,
      activeAIConfig: state.activeAIConfig,
      language: state.language,
      releases: state.releases,
      userId: state.user?.id ?? null,
    })),
  );
  const t = useT('repositories');
  const { toast } = useDialog();
  const formatUserFacingError = useUserFacingError();

  const [turns, setTurns] = useState<CompareChatTurn[]>([]);
  const [streamingText, setStreamingText] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const requestIdRef = useRef(0);
  const streamingTextRef = useRef('');
  const activeRunRef = useRef<{ kind: CompareChatTurnKind; userTurnId?: string } | null>(null);
  const turnsRef = useRef<CompareChatTurn[]>(turns);
  turnsRef.current = turns;

  const activeConfig = useMemo(
    () => aiConfigs.find((config) => config.id === activeAIConfig) ?? null,
    [aiConfigs, activeAIConfig],
  );

  const columns = useMemo(
    () => buildRepositoryCompareColumns(repositories, releases),
    [repositories, releases],
  );

  const repoSignature = useMemo(
    () => repositories.map((repo) => repo.id).join(','),
    [repositories],
  );

  // Reset in-memory conversation when the compared repository set changes or drawer closes
  useEffect(() => {
    requestIdRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    activeRunRef.current = null;
    streamingTextRef.current = '';
    if (!isOpen) {
      setIsGenerating(false);
      setStreamingText('');
      return;
    }
    setTurns([]);
    setStreamingText('');
    setError(null);
    setIsGenerating(false);
  }, [isOpen, repoSignature, userId]);

  useEffect(() => {
    return () => {
      requestIdRef.current += 1;
      abortRef.current?.abort();
    };
  }, []);

  const formatHealthFacts = useCallback(
    (facts: CompareHealthFactTags): string => {
      const activityLabel =
        facts.activity === 'active'
          ? t('compareSheet.health-active')
          : facts.activity === 'inactive'
            ? t('compareSheet.health-inactive')
            : t('compareSheet.health-unknown');
      const licenseLabel =
        facts.license === 'declared'
          ? t('compareSheet.health-has-license')
          : t('compareSheet.health-no-license');
      const archiveLabel =
        facts.archive === 'archived'
          ? t('compareSheet.health-archived')
          : facts.archive === 'active'
            ? t('compareSheet.health-not-archived')
            : null;
      return [activityLabel, licenseLabel, archiveLabel].filter(Boolean).join(' · ');
    },
    [t],
  );

  const executeRun = useCallback(
    async ({
      kind,
      userQuestion,
      baseTurns,
      existingUserTurnId,
    }: {
      kind: CompareChatTurnKind;
      userQuestion: string | null;
      baseTurns: CompareChatTurn[];
      existingUserTurnId?: string;
    }) => {
      if (!activeConfig) {
        toast(t('compareSheet.no-ai-config'), 'warning');
        return;
      }
      if (columns.length < 2) return;

      requestIdRef.current += 1;
      const requestId = requestIdRef.current;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      const trimmedQuestion = userQuestion?.trim() ?? null;
      let nextTurns: CompareChatTurn[];
      let activeUserTurnId = existingUserTurnId;

      if (kind === 'summary') {
        nextTurns = [];
        activeUserTurnId = undefined;
      } else if (existingUserTurnId) {
        nextTurns = baseTurns;
      } else if (trimmedQuestion) {
        const userTurn: CompareChatTurn = {
          id: `user-${Date.now()}-${requestId}`,
          role: 'user',
          content: trimmedQuestion,
          createdAt: new Date().toISOString(),
          kind: 'followup',
          status: 'completed',
        };
        activeUserTurnId = userTurn.id;
        nextTurns = [...baseTurns, userTurn];
      } else {
        nextTurns = baseTurns;
      }

      activeRunRef.current = { kind, userTurnId: activeUserTurnId };
      streamingTextRef.current = '';
      turnsRef.current = nextTurns;
      setTurns(nextTurns);
      setIsGenerating(true);
      setError(null);
      setStreamingText('');

      const excludePersonalNotes = getExcludePersonalNotesFromRemoteAI();
      const templateLang = resolvePromptTemplateLang(language);
      const langDirective = getOutputLanguageDirective(language);
      const repoContext = buildComparePromptContext(columns, { excludePersonalNotes });
      const system =
        templateLang === 'zh'
          ? [
              '你是一位资深技术选型顾问，正在帮助开发者并排对比多个星标 GitHub 仓库。',
              '请全程使用简体中文回答（代码、仓库名、标识符和专有技术术语可保留原文）。',
              excludePersonalNotes
                ? '请严格基于所提供的客观指标、健康状态事实和 AI 总结进行对比分析。'
                : '请严格基于所提供的客观指标、健康状态事实、AI 总结以及用户的个人笔记进行对比分析。',
              '不要虚构 0-100 的主观打分。请使用简洁清晰的分点结构列出核心差异、权衡取舍与适用场景。',
            ].join(' ')
          : [
              'You are a technical advisor helping a developer compare starred GitHub repositories side by side.',
              langDirective ||
                'IMPORTANT: Write ALL user-facing output in English. Keep code, identifiers, and technical terms in their original form.',
              excludePersonalNotes
                ? 'Base your comparison strictly on the provided objective metrics, health facts, and AI summaries.'
                : 'Base your comparison strictly on the provided objective metrics, health facts, AI summaries, and the user personal notes.',
              'Do not invent subjective 0-100 scores. Structure your answer concisely with clear bullet points and trade-offs.',
            ]
              .filter(Boolean)
              .join(' ');

      const priorTurnsForPrompt = filterValidCompareHistoryTurns(
        activeUserTurnId ? nextTurns.filter((turn) => turn.id !== activeUserTurnId) : nextTurns,
      );
      const conversationHistory =
        priorTurnsForPrompt.length > 0
          ? templateLang === 'zh'
            ? `\n\n历史对话：\n${priorTurnsForPrompt
                .map((item) => `${item.role === 'user' ? '用户' : '助手'}：${item.content}`)
                .join('\n\n')}`
            : `\n\nPrevious conversation:\n${priorTurnsForPrompt
                .map((item) => `${item.role === 'user' ? 'User' : 'Assistant'}: ${item.content}`)
                .join('\n\n')}`
          : '';

      const userPrompt =
        templateLang === 'zh'
          ? kind === 'followup' && trimmedQuestion
            ? `参与对比的仓库信息：\n\n${repoContext}${conversationHistory}\n\n追问问题：${trimmedQuestion}`
            : excludePersonalNotes
              ? `参与对比的仓库信息：\n\n${repoContext}\n\n请基于以上信息生成一份清晰的选型对比总结，对比这 ${columns.length} 个仓库的核心差异、优缺点权衡与最适用场景。`
              : `参与对比的仓库信息：\n\n${repoContext}\n\n请基于以上信息生成一份清晰的选型对比总结，对比这 ${columns.length} 个仓库的核心差异、优缺点权衡与最适用场景，并结合用户的个人笔记给出建议。`
          : kind === 'followup' && trimmedQuestion
            ? `Repositories under comparison:\n\n${repoContext}${conversationHistory}\n\nFollow-up question: ${trimmedQuestion}`
            : excludePersonalNotes
              ? `Repositories under comparison:\n\n${repoContext}\n\nPlease synthesize a clear selection summary comparing these ${columns.length} repositories, highlighting key differences and best-fit scenarios.`
              : `Repositories under comparison:\n\n${repoContext}\n\nPlease synthesize a clear selection summary comparing these ${columns.length} repositories, highlighting key differences, best-fit scenarios, and incorporating any user personal notes.`;

      try {
        const aiService = new AIService(activeConfig, language);
        let accumulated = '';

        try {
          accumulated = await aiService.generateChatTextStream({
            system,
            user: userPrompt,
            temperature: 0.2,
            maxTokens: 2400,
            signal: controller.signal,
            onChunk: (delta) => {
              if (controller.signal.aborted || requestIdRef.current !== requestId) return;
              accumulated += delta;
              streamingTextRef.current = accumulated;
              setStreamingText(accumulated);
            },
          });
        } catch (streamError) {
          if (streamError instanceof AIStreamUnsupportedError) {
            accumulated = await aiService.generateChatText({
              system,
              user: userPrompt,
              temperature: 0.2,
              maxTokens: 2400,
              signal: controller.signal,
            });
            if (controller.signal.aborted || requestIdRef.current !== requestId) return;
            streamingTextRef.current = accumulated;
            setStreamingText(accumulated);
          } else {
            throw streamError;
          }
        }

        if (controller.signal.aborted || requestIdRef.current !== requestId) return;

        const finalText = accumulated.trim();
        if (finalText) {
          setTurns((prev) => [
            ...prev,
            {
              id: `assistant-${Date.now()}-${requestId}`,
              role: 'assistant',
              content: finalText,
              createdAt: new Date().toISOString(),
              kind,
              status: 'completed',
            },
          ]);
        }
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted || requestIdRef.current !== requestId) {
          return;
        }
        logger.error('ai', 'Repository compare generation failed', err);
        const message = formatUserFacingError(err, { fallback: t('compareSheet.ai-failed') });
        setTurns((prev) => [
          ...prev,
          {
            id: `assistant-error-${Date.now()}-${requestId}`,
            role: 'assistant',
            content: '',
            createdAt: new Date().toISOString(),
            kind,
            status: 'error',
            errorMessage: message,
          },
        ]);
        toast(t('compareSheet.ai-failed'), 'error');
      } finally {
        if (requestIdRef.current === requestId) {
          abortRef.current = null;
          activeRunRef.current = null;
          streamingTextRef.current = '';
          setIsGenerating(false);
          setStreamingText('');
        }
      }
    },
    [activeConfig, columns, formatUserFacingError, language, t, toast],
  );

  const generateSummary = useCallback(
    () => executeRun({ kind: 'summary', userQuestion: null, baseTurns: [] }),
    [executeRun],
  );

  const askFollowUp = useCallback(
    async (question: string) => {
      if (!question.trim()) return;
      await executeRun({ kind: 'followup', userQuestion: question, baseTurns: turnsRef.current });
    },
    [executeRun],
  );

  const stopGeneration = useCallback(() => {
    const activeRun = activeRunRef.current;
    const partialText = streamingTextRef.current.trim();
    requestIdRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    activeRunRef.current = null;
    streamingTextRef.current = '';
    setIsGenerating(false);
    setStreamingText('');

    if (activeRun && (partialText.length > 0 || activeRun.kind === 'followup')) {
      setTurns((prev) => [
        ...prev,
        {
          id: `assistant-stopped-${Date.now()}`,
          role: 'assistant',
          content: partialText,
          createdAt: new Date().toISOString(),
          kind: activeRun.kind,
          status: 'stopped',
        },
      ]);
    }
  }, []);

  const retryTurn = useCallback(
    async (turnId: string) => {
      const currentTurns = turnsRef.current;
      const index = currentTurns.findIndex((item) => item.id === turnId);
      if (index < 0) return;
      const target = currentTurns[index];
      if (!target || target.role !== 'assistant') return;

      const prevTurn = index > 0 ? currentTurns[index - 1] : undefined;
      if (target.kind === 'summary' || !prevTurn || prevTurn.role !== 'user') {
        await executeRun({ kind: 'summary', userQuestion: null, baseTurns: [] });
        return;
      }

      const baseTurns = currentTurns.slice(0, index);
      await executeRun({
        kind: 'followup',
        userQuestion: prevTurn.content,
        baseTurns,
        existingUserTurnId: prevTurn.id,
      });
    },
    [executeRun],
  );

  const restoreFailedTurn = useCallback((turnId: string): string | null => {
    const currentTurns = turnsRef.current;
    const index = currentTurns.findIndex((item) => item.id === turnId);
    if (index < 0) return null;
    const target = currentTurns[index];
    if (!target || target.role !== 'assistant') return null;

    const prevTurn = index > 0 ? currentTurns[index - 1] : undefined;
    if (prevTurn && prevTurn.role === 'user') {
      const nextTurns = currentTurns.filter((_, idx) => idx !== index && idx !== index - 1);
      turnsRef.current = nextTurns;
      setTurns(nextTurns);
      return prevTurn.content;
    }

    const nextTurns = currentTurns.filter((_, idx) => idx !== index);
    turnsRef.current = nextTurns;
    setTurns(nextTurns);
    return null;
  }, []);

  const resetConversation = useCallback(() => {
    requestIdRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    activeRunRef.current = null;
    streamingTextRef.current = '';
    setTurns([]);
    setStreamingText('');
    setError(null);
    setIsGenerating(false);
  }, []);

  const copyMarkdownReport = useCallback(async () => {
    const markdown = buildCompareMarkdownReport(columns, turns, {
      title: t('compareSheet.title'),
      dimension: t('compareSheet.dimension'),
      alias: t('compareSheet.row-alias'),
      language: t('compareSheet.row-language'),
      starsForks: t('compareSheet.row-stars-forks'),
      lastPushed: t('compareSheet.row-last-pushed'),
      license: t('compareSheet.row-license'),
      healthFacts: t('compareSheet.row-health-facts'),
      aiSummary: t('compareSheet.row-ai-summary'),
      notes: t('compareSheet.row-notes'),
      aiConclusion: t('compareSheet.ai-section-title'),
      none: t('compareSheet.empty-value'),
      formatHealthFacts,
      formatDate: (iso) =>
        iso ? formatDate(new Date(iso), language) : t('compareSheet.empty-value'),
    });

    const result = await safeWriteText(markdown);
    if (result.success) {
      toast(t('compareSheet.report-copied'), 'success');
    } else {
      toast(t('compareSheet.report-copy-failed'), 'error');
    }
    return result.success;
  }, [columns, formatHealthFacts, language, t, toast, turns]);

  return {
    columns,
    turns,
    streamingText,
    isGenerating,
    error,
    hasAIConfig: Boolean(activeConfig),
    generateSummary,
    askFollowUp,
    stopGeneration,
    retryTurn,
    restoreFailedTurn,
    resetConversation,
    copyMarkdownReport,
    formatHealthFacts,
  };
}
