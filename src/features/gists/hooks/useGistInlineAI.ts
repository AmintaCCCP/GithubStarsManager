import { useCallback, useEffect, useRef, useState } from 'react';
import { AIService, AIStreamUnsupportedError } from '../../../services/aiService';
import { useAppStore } from '../../../store/useAppStore';
import { getAIConfigStatus } from '../../../utils/configGuards';
import { isAbortError, useUserFacingError } from '../../../utils/userFacingError';
import { useT } from '../../../i18n/useT';
import { MAX_TEMPLATE_CONTENT_LENGTH } from '../application/gistTemplate';

export type GistInlineAIPreset = 'explain' | 'refactor' | 'convert' | 'examples';

export interface GistInlineAIMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  preset?: GistInlineAIPreset;
  isStreaming?: boolean;
  isStopped?: boolean;
}

export interface UseGistInlineAIOptions {
  fileKey: string | null;
  filename: string;
  language?: string | null;
  content: string;
  gistDescription?: string | null;
  /** When true, prompts ask for pure rewritten file code for direct diff/apply. */
  rewriteOnly?: boolean;
}

/**
 * Extracts the first fenced code block from an assistant Markdown response,
 * or falls back to the trimmed response when in rewrite-only mode.
 */
export function extractCodeBlockFromAIResponse(
  response: string,
  fallbackRaw = false,
): string | null {
  const trimmed = response.trim();
  if (!trimmed) return null;
  const fenceMatch = trimmed.match(/```[^\n]*\n([\s\S]*?)```/);
  if (fenceMatch && typeof fenceMatch[1] === 'string') {
    return fenceMatch[1].replace(/\n$/, '');
  }
  if (fallbackRaw) {
    // Strip an unclosed leading fence during streaming so diff preview stays clean
    const streamingFenceMatch = trimmed.match(/^```[^\n]*\n([\s\S]*)$/);
    if (streamingFenceMatch && typeof streamingFenceMatch[1] === 'string') {
      return streamingFenceMatch[1];
    }
    return trimmed;
  }
  return null;
}

const MAX_CONTEXT_HISTORY_TURNS = 6;

export function useGistInlineAI(options: UseGistInlineAIOptions) {
  const { fileKey, filename, language, content, gistDescription, rewriteOnly = false } = options;
  const t = useT('gists');
  const resolveError = useUserFacingError();
  const appLanguage = useAppStore((state) => state.language);

  const [messages, setMessages] = useState<GistInlineAIMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activePreset, setActivePreset] = useState<GistInlineAIPreset | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const messagesRef = useRef<GistInlineAIMessage[]>(messages);
  messagesRef.current = messages;
  const requestSeqRef = useRef(0);
  const messageIdCounterRef = useRef(0);

  const isTooLarge = content.length > MAX_TEMPLATE_CONTENT_LENGTH;

  const stop = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setIsStreaming(false);
    setMessages((prev) =>
      prev.map((msg) => (msg.isStreaming ? { ...msg, isStreaming: false, isStopped: true } : msg)),
    );
  }, []);

  const reset = useCallback(() => {
    requestSeqRef.current += 1;
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setMessages([]);
    setIsStreaming(false);
    setError(null);
    setActivePreset(null);
  }, []);

  // Switch context cleanly whenever the active file changes or unmounts
  useEffect(() => {
    reset();
    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
    };
  }, [fileKey, reset]);

  const buildSystemPrompt = useCallback(() => {
    const langInstruction = `Reply in the user's interface language (${appLanguage}) unless code identifiers require English.`;

    if (rewriteOnly) {
      return [
        'You are an expert software engineer helping refactor or transform a Gist code snippet.',
        'Return ONLY the complete updated file inside a single fenced code block (```language ... ```) with no extra prose before or after.',
        'Preserve existing template placeholders like {{var}} or {{var:default}} unless the user explicitly asks to change them.',
        langInstruction,
      ].join(' ');
    }

    return [
      'You are an expert software engineer acting as an inline AI assistant for a code snippet (Gist) viewer.',
      'Be concise, structured, and accurate. When proposing code changes or examples, wrap code in a fenced code block (```lang ... ```).',
      'Preserve template placeholders like {{var}} or {{var:default}} when explaining or refactoring.',
      langInstruction,
    ].join(' ');
  }, [appLanguage, rewriteOnly]);

  const buildPresetInstruction = useCallback(
    (preset: GistInlineAIPreset, targetLanguage?: string): { display: string; prompt: string } => {
      switch (preset) {
        case 'explain':
          return {
            display: t('gistInlineAI.preset-explain'),
            prompt:
              'Explain what this code snippet does, its key flow, edge cases, and any template variables or configuration parameters.',
          };
        case 'refactor':
          return {
            display: t('gistInlineAI.preset-refactor'),
            prompt: rewriteOnly
              ? 'Refactor and improve this code snippet with clearer structure, defensive error handling, and concise comments. Output the complete updated file.'
              : 'Suggest refactoring improvements for readability, safety, and error handling, and provide the improved code snippet.',
          };
        case 'convert': {
          const langLabel = targetLanguage?.trim() || 'TypeScript';
          return {
            display: `${t('gistInlineAI.preset-convert')} (${langLabel})`,
            prompt: rewriteOnly
              ? `Convert this code snippet to ${langLabel}, preserving behavior and template placeholders. Output only the complete converted file.`
              : `Convert this code snippet to ${langLabel}, preserving behavior and template placeholders, and briefly note any key differences.`,
          };
        }
        case 'examples':
          return {
            display: t('gistInlineAI.preset-examples'),
            prompt:
              'Generate practical usage examples for this code snippet, showing typical inputs/parameters and expected output.',
          };
      }
    },
    [rewriteOnly, t],
  );

  const sendPrompt = useCallback(
    async (
      displayLabel: string,
      instruction: string,
      preset?: GistInlineAIPreset,
    ): Promise<string | null> => {
      if (isTooLarge) {
        setError(t('gistInlineAI.file-too-large'));
        return null;
      }

      const storeState = useAppStore.getState();
      const activeConfig = getAIConfigStatus(
        storeState.aiConfigs,
        storeState.activeAIConfig,
      ).activeConfig;
      if (!activeConfig) {
        setError(t('gistInlineAI.ai-not-configured'));
        return null;
      }

      // Abort any previous in-flight request
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      const controller = new AbortController();
      abortControllerRef.current = controller;
      const currentSeq = ++requestSeqRef.current;

      setError(null);
      setIsStreaming(true);
      if (preset) {
        setActivePreset(preset);
      }

      const userMsgId = `u-${++messageIdCounterRef.current}`;
      const assistantMsgId = `a-${++messageIdCounterRef.current}`;

      const priorHistory = messagesRef.current
        .filter((m) => m.content.trim().length > 0)
        .slice(-MAX_CONTEXT_HISTORY_TURNS);

      const userMessage: GistInlineAIMessage = {
        id: userMsgId,
        role: 'user',
        content: displayLabel,
        preset,
      };
      const assistantPlaceholder: GistInlineAIMessage = {
        id: assistantMsgId,
        role: 'assistant',
        content: '',
        preset,
        isStreaming: true,
      };

      setMessages((prev) =>
        rewriteOnly
          ? [userMessage, assistantPlaceholder]
          : [...prev, userMessage, assistantPlaceholder],
      );

      const contextLines = [
        `Filename: ${filename || 'snippet.txt'}`,
        language ? `Language: ${language}` : null,
        gistDescription ? `Gist description: ${gistDescription}` : null,
        '',
        'Current file content:',
        '```',
        content,
        '```',
      ].filter((line): line is string => line !== null);

      if (!rewriteOnly && priorHistory.length > 0) {
        contextLines.push('', 'Previous conversation:');
        for (const turn of priorHistory) {
          contextLines.push(`${turn.role === 'user' ? 'User' : 'Assistant'}: ${turn.content}`);
        }
      }

      contextLines.push('', `Request: ${instruction}`);
      const userPrompt = contextLines.join('\n');
      const systemPrompt = buildSystemPrompt();

      const aiService = new AIService(activeConfig, storeState.language);
      let accumulated = '';

      const updateAssistantText = (nextText: string, streaming: boolean) => {
        if (requestSeqRef.current !== currentSeq) return;
        setMessages((prev) =>
          prev.map((msg) =>
            msg.id === assistantMsgId ? { ...msg, content: nextText, isStreaming: streaming } : msg,
          ),
        );
      };

      try {
        let finalText: string;
        try {
          finalText = await aiService.generateChatTextStream({
            system: systemPrompt,
            user: userPrompt,
            temperature: rewriteOnly ? 0.2 : 0.3,
            maxTokens: 4000,
            signal: controller.signal,
            onChunk: (delta) => {
              if (controller.signal.aborted || requestSeqRef.current !== currentSeq) return;
              accumulated += delta;
              updateAssistantText(accumulated, true);
            },
          });
        } catch (streamErr) {
          if (streamErr instanceof AIStreamUnsupportedError) {
            if (controller.signal.aborted || requestSeqRef.current !== currentSeq) return null;
            finalText = await aiService.generateChatText({
              system: systemPrompt,
              user: userPrompt,
              temperature: rewriteOnly ? 0.2 : 0.3,
              maxTokens: 4000,
              signal: controller.signal,
            });
          } else {
            throw streamErr;
          }
        }

        if (controller.signal.aborted || requestSeqRef.current !== currentSeq) {
          return accumulated || null;
        }

        const resolvedText = finalText || accumulated;
        updateAssistantText(resolvedText, false);
        return resolvedText;
      } catch (err) {
        if (
          controller.signal.aborted ||
          isAbortError(err) ||
          requestSeqRef.current !== currentSeq
        ) {
          // Preserve partial streamed output on user stop
          if (requestSeqRef.current === currentSeq) {
            setMessages((prev) =>
              prev.map((msg) =>
                msg.id === assistantMsgId ? { ...msg, isStreaming: false, isStopped: true } : msg,
              ),
            );
          }
          return accumulated || null;
        }
        const message = resolveError(err, { fallback: t('gistInlineAI.request-failed') });
        setError(message);
        setMessages((prev) =>
          prev
            .map((msg) => (msg.id === assistantMsgId ? { ...msg, isStreaming: false } : msg))
            .filter((msg) => !(msg.id === assistantMsgId && !msg.content.trim())),
        );
        return null;
      } finally {
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
        if (requestSeqRef.current === currentSeq) {
          setIsStreaming(false);
        }
      }
    },
    [
      buildSystemPrompt,
      content,
      filename,
      gistDescription,
      isTooLarge,
      language,
      resolveError,
      rewriteOnly,
      t,
    ],
  );

  const runPreset = useCallback(
    (preset: GistInlineAIPreset, targetLanguage?: string) => {
      const { display, prompt } = buildPresetInstruction(preset, targetLanguage);
      return sendPrompt(display, prompt, preset);
    },
    [buildPresetInstruction, sendPrompt],
  );

  const askCustom = useCallback(
    (prompt: string) => {
      const trimmed = prompt.trim();
      if (!trimmed) return Promise.resolve(null);
      return sendPrompt(trimmed, trimmed);
    },
    [sendPrompt],
  );

  const latestAssistantMessage = [...messages].reverse().find((msg) => msg.role === 'assistant');

  return {
    messages,
    latestAssistantMessage,
    isStreaming,
    error,
    activePreset,
    isTooLarge,
    runPreset,
    askCustom,
    stop,
    reset,
  };
}
