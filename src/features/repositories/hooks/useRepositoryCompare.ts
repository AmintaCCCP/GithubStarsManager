import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useT } from '../../../i18n/useT';
import { getOutputLanguageDirective } from '../../../i18n/aiLanguage';
import { formatDate } from '../../../i18n/format';
import type { Repository } from '../../../types';
import { useAppStore } from '../../../store/useAppStore';
import { useDialog } from '../../../hooks/useDialog';
import { AIService, AIStreamUnsupportedError, isAbortError } from '../../../services/aiService';
import { safeWriteText } from '../../../utils/clipboardUtils';
import {
  buildCompareMarkdownReport,
  buildComparePromptContext,
  buildRepositoryCompareColumns,
  type CompareChatTurn,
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

  const [turns, setTurns] = useState<CompareChatTurn[]>([]);
  const [streamingText, setStreamingText] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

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
    if (!isOpen) {
      abortRef.current?.abort();
      abortRef.current = null;
      setIsGenerating(false);
      setStreamingText('');
      return;
    }
    abortRef.current?.abort();
    abortRef.current = null;
    setTurns([]);
    setStreamingText('');
    setError(null);
    setIsGenerating(false);
  }, [isOpen, repoSignature, userId]);

  useEffect(() => {
    return () => {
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

  const runPrompt = useCallback(
    async (userQuestion: string | null) => {
      if (!activeConfig) {
        toast(t('compareSheet.no-ai-config'), 'warning');
        return;
      }
      if (columns.length < 2) return;

      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      const historySnapshot = userQuestion
        ? [
            ...turns,
            {
              id: `user-${Date.now()}`,
              role: 'user' as const,
              content: userQuestion.trim(),
              createdAt: new Date().toISOString(),
            },
          ]
        : turns;

      if (userQuestion) {
        setTurns(historySnapshot);
      }

      setIsGenerating(true);
      setError(null);
      setStreamingText('');

      const langDirective = getOutputLanguageDirective(language);
      const repoContext = buildComparePromptContext(columns);
      const system = [
        'You are a technical advisor helping a developer compare starred GitHub repositories side by side.',
        langDirective,
        'Base your comparison strictly on the provided objective metrics, health facts, AI summaries, and the user personal notes.',
        'Do not invent subjective 0-100 scores. Structure your answer concisely with clear bullet points and trade-offs.',
      ].join(' ');

      const conversationHistory =
        historySnapshot.length > 0
          ? `\n\nPrevious conversation:\n${historySnapshot
              .map((item) => `${item.role === 'user' ? 'User' : 'Assistant'}: ${item.content}`)
              .join('\n\n')}`
          : '';

      const userPrompt = userQuestion
        ? `Repositories under comparison:\n\n${repoContext}${conversationHistory}\n\nFollow-up question: ${userQuestion.trim()}`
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
              if (controller.signal.aborted) return;
              accumulated += delta;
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
            if (controller.signal.aborted) return;
            setStreamingText(accumulated);
          } else {
            throw streamError;
          }
        }

        if (controller.signal.aborted) return;

        const finalText = accumulated.trim();
        if (finalText) {
          setTurns((prev) => [
            ...prev,
            {
              id: `assistant-${Date.now()}`,
              role: 'assistant',
              content: finalText,
              createdAt: new Date().toISOString(),
            },
          ]);
        }
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) return;
        const message = err instanceof Error ? err.message : t('compareSheet.ai-failed');
        setError(message);
        toast(t('compareSheet.ai-failed'), 'error');
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setIsGenerating(false);
          setStreamingText('');
        }
      }
    },
    [activeConfig, columns, language, t, toast, turns],
  );

  const generateSummary = useCallback(() => runPrompt(null), [runPrompt]);

  const askFollowUp = useCallback(
    async (question: string) => {
      if (!question.trim()) return;
      await runPrompt(question);
    },
    [runPrompt],
  );

  const stopGeneration = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsGenerating(false);
    setStreamingText('');
  }, []);

  const resetConversation = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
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
    resetConversation,
    copyMarkdownReport,
    formatHealthFacts,
  };
}
