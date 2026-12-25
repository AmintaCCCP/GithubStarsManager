import { useT } from '../i18n/useT';
import { languageDefinition } from '../i18n/languages';
import type { AppLanguage } from '../i18n/languages';
import { Button } from './ui/button';
import { InlineErrorState } from './ui/inline-error-state';
import { isAbortError, toUserFacingError } from '../utils/userFacingError';
import { mapPool } from '../utils/concurrencyPool';
import {
  memo,
  useState,
  useRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  type Ref,
} from 'react';
import MarkdownRenderer from './MarkdownRenderer';
import {
  scanDomForTranslation,
  ATTR_ORIGINAL,
  ATTR_TRANSLATION,
  DomBlockSegment,
  wrapTextNodesWithAttr,
  unwrapSpans,
} from '../utils/domTextScanner';
import {
  useTranslationActions,
  type TranslateResult,
} from '../features/settings/hooks/useTranslationActions';
import {
  detectLanguage,
  getTranslateDirection,
  cleanTranslatedText,
} from '../utils/markdownSplitter';
import { FileText, Languages, Eye, LoaderCircle } from 'lucide-react';

export type DisplayMode = 'original' | 'translated' | 'bilingual';
export type TranslationStatus = 'idle' | 'scanning' | 'translating' | 'translated' | 'error';

export interface BilingualMarkdownRendererHandle {
  translate: () => Promise<void>;
  revert: () => void;
  getStatus: () => TranslationStatus;
}

interface BilingualMarkdownRendererProps {
  markdown: string;
  baseUrl?: string;
  headingIds?: Map<string, string>;
  fontSize?: 'small' | 'medium' | 'large';
  language?: AppLanguage;
  defaultDisplayMode?: DisplayMode;
  displayMode?: DisplayMode;
  onDisplayModeChange?: (mode: DisplayMode) => void;
  onStatusChange?: (status: TranslationStatus) => void;
  onProgress?: (current: number, total: number) => void;
  onHeadingsTranslated?: (headings: { id: string; text: string }[]) => void;
  autoTranslate?: boolean;
  ref?: Ref<BilingualMarkdownRendererHandle>;
}

const SLICE_CONCURRENCY = 2;

const BILINGUAL_MODE_CSS = `
.bimd-mode-translated [${ATTR_ORIGINAL}] { display: none !important; }
.bimd-mode-original [${ATTR_TRANSLATION}] { display: none !important; }
[${ATTR_TRANSLATION}] code {
  background: hsl(var(--muted));
  padding: 1px 4px;
  border-radius: 3px;
  font-size: 0.92em;
  font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
}
.dark [${ATTR_TRANSLATION}] code {
  background: hsl(var(--foreground) / 0.1);
}
`;

function decodeHtmlEntities(text: string): string {
  const textarea = document.createElement('textarea');
  textarea.innerHTML = text;
  return textarea.value;
}

const BilingualMarkdownRenderer = ({
  markdown,
  baseUrl,
  headingIds,
  fontSize = 'medium',
  language = 'zh',
  defaultDisplayMode = 'bilingual',
  displayMode: controlledDisplayMode,
  onDisplayModeChange,
  onStatusChange,
  onProgress,
  onHeadingsTranslated,
  autoTranslate = false,
  ref,
}: BilingualMarkdownRendererProps) => {
  const t = useT('app');
  const containerRef = useRef<HTMLDivElement>(null);
  const segmentsRef = useRef<DomBlockSegment[]>([]);
  const translationElementsRef = useRef<Map<number, HTMLElement>>(new Map());
  const originalSpansRef = useRef<HTMLElement[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const statusRef = useRef<TranslationStatus>('idle');
  const onHeadingsTranslatedRef = useRef(onHeadingsTranslated);
  const onProgressRef = useRef(onProgress);
  onHeadingsTranslatedRef.current = onHeadingsTranslated;
  onProgressRef.current = onProgress;

  const [internalDisplayMode, setInternalDisplayMode] = useState<DisplayMode>(defaultDisplayMode);
  const { translateBatch } = useTranslationActions();
  const [status, setStatus] = useState<TranslationStatus>('idle');
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  const [error, setError] = useState<string | null>(null);

  const isControlled = controlledDisplayMode !== undefined;
  const displayMode = isControlled ? controlledDisplayMode : internalDisplayMode;
  const modeClass = `bimd-mode-${displayMode}`;

  const updateStatus = useCallback(
    (newStatus: TranslationStatus) => {
      statusRef.current = newStatus;
      setStatus(newStatus);
      onStatusChange?.(newStatus);
    },
    [onStatusChange],
  );

  const removeTranslations = useCallback(() => {
    translationElementsRef.current.forEach((el) => {
      if (el.parentNode) el.parentNode.removeChild(el);
    });
    translationElementsRef.current.clear();

    unwrapSpans(originalSpansRef.current);
    originalSpansRef.current = [];

    segmentsRef.current.forEach((seg) => {
      if (!seg.hasVisualContent) {
        seg.element.removeAttribute(ATTR_ORIGINAL);
      }
    });
    segmentsRef.current = [];
  }, []);

  const scan = useCallback((): DomBlockSegment[] => {
    const container = containerRef.current;
    if (!container) return [];
    const segments = scanDomForTranslation(container);
    segmentsRef.current = segments;
    return segments;
  }, []);

  const translate = useCallback(async () => {
    const container = containerRef.current;
    if (!container || statusRef.current === 'translating') return;

    removeTranslations();

    const segments = scan();
    if (segments.length === 0) {
      updateStatus('translated');
      return;
    }

    const segmentTexts = segments.map((s) => s.text).filter(Boolean);
    const sampleText = segmentTexts.slice(0, 20).join(' ');
    const detected = detectLanguage(sampleText);
    const targetLang = language;

    if (detected === targetLang) {
      setError(
        t('bilingualMarkdownRenderer.content-already-in-language', {
          language: languageDefinition(targetLang).nativeName,
        }),
      );
      updateStatus('error');
      return;
    }

    const direction = getTranslateDirection(detected, targetLang);

    for (const segment of segments) {
      if (segment.hasVisualContent) {
        const spans = wrapTextNodesWithAttr(segment.element, ATTR_ORIGINAL, 'true');
        originalSpansRef.current.push(...spans);
      } else {
        segment.element.setAttribute(ATTR_ORIGINAL, 'true');
      }
    }

    updateStatus('translating');
    setProgress({ current: 0, total: segments.length });
    setError(null);

    abortRef.current = new AbortController();
    const signal = abortRef.current.signal;

    try {
      const batchSize = 10;
      let completedCount = 0;
      const translatedTexts: string[] = new Array(segments.length).fill('');

      interface TranslationSlice {
        htmlIndices: number[];
        htmlTexts: string[];
        plainIndices: number[];
        plainTexts: string[];
      }

      const slices: TranslationSlice[] = [];
      for (let i = 0; i < segments.length; i += batchSize) {
        const htmlIndices: number[] = [];
        const htmlTexts: string[] = [];
        const plainIndices: number[] = [];
        const plainTexts: string[] = [];

        for (let j = i; j < Math.min(i + batchSize, segments.length); j++) {
          if (!segments[j].text.trim()) continue;
          if (segments[j].hasInlineCode) {
            htmlIndices.push(j);
            htmlTexts.push(segments[j].text);
          } else {
            plainIndices.push(j);
            plainTexts.push(segments[j].text);
          }
        }

        if (htmlTexts.length > 0 || plainTexts.length > 0) {
          slices.push({ htmlIndices, htmlTexts, plainIndices, plainTexts });
        }
      }

      const processResults = (indices: number[], results: TranslateResult[]) => {
        indices.forEach((segIndex, resultIndex) => {
          translatedTexts[segIndex] = cleanTranslatedText(
            results[resultIndex]?.translatedText || '',
          );
        });
      };

      await mapPool(
        slices,
        async (slice, _sliceIndex, poolSignal) => {
          const reportCompleted = (delta: number) => {
            if (poolSignal.aborted) return;
            completedCount += delta;
            setProgress({ current: completedCount, total: segments.length });
            onProgressRef.current?.(completedCount, segments.length);
          };

          const subTasks: Promise<void>[] = [];
          if (slice.htmlTexts.length > 0) {
            subTasks.push(
              translateBatch(
                slice.htmlTexts,
                direction.to,
                direction.from,
                poolSignal,
                'html',
              ).then((htmlResults) => {
                processResults(slice.htmlIndices, htmlResults);
                reportCompleted(slice.htmlIndices.length);
              }),
            );
          }
          if (slice.plainTexts.length > 0) {
            subTasks.push(
              translateBatch(
                slice.plainTexts,
                direction.to,
                direction.from,
                poolSignal,
                'plain',
              ).then((plainResults) => {
                processResults(slice.plainIndices, plainResults);
                reportCompleted(slice.plainIndices.length);
              }),
            );
          }
          await Promise.all(subTasks);
        },
        SLICE_CONCURRENCY,
        signal,
      );

      const inlineContainerTags = new Set(['LI', 'TD', 'TH', 'DT', 'DD']);

      for (let i = 0; i < segments.length; i++) {
        if (!translatedTexts[i]) continue;

        const wrapper = document.createElement('div');
        wrapper.setAttribute(ATTR_TRANSLATION, 'true');
        wrapper.className =
          'mt-1 pl-3 border-l-2 border-ring/70 dark:border-ring/80 text-muted-foreground dark:text-muted-foreground text-sm leading-relaxed';

        if (segments[i].hasInlineCode) {
          // 修改正则以支持带属性的 code 标签（如 <code class="...">）
          const codeRegex = /<code(?:\s+[^>]*)?>([\s\S]*?)<\/code>/g;
          let lastIndex = 0;
          let match: RegExpExecArray | null;
          while ((match = codeRegex.exec(translatedTexts[i])) !== null) {
            if (match.index > lastIndex) {
              wrapper.appendChild(
                document.createTextNode(translatedTexts[i].slice(lastIndex, match.index)),
              );
            }
            const codeEl = document.createElement('code');
            codeEl.textContent = decodeHtmlEntities(match[1]);
            wrapper.appendChild(codeEl);
            lastIndex = codeRegex.lastIndex;
          }
          if (lastIndex < translatedTexts[i].length) {
            wrapper.appendChild(document.createTextNode(translatedTexts[i].slice(lastIndex)));
          }
        } else {
          wrapper.textContent = translatedTexts[i];
        }

        if (segments[i].blockType === 'heading' && segments[i].element.id) {
          wrapper.setAttribute('data-bi-heading-id', segments[i].element.id);
        }

        if (inlineContainerTags.has(segments[i].element.tagName)) {
          segments[i].element.appendChild(wrapper);
        } else {
          segments[i].element.after(wrapper);
        }
        translationElementsRef.current.set(segments[i].id, wrapper);
      }

      if (onHeadingsTranslatedRef.current) {
        const headingTranslations: { id: string; text: string }[] = [];
        for (let i = 0; i < segments.length; i++) {
          if (segments[i].blockType === 'heading' && segments[i].element.id && translatedTexts[i]) {
            headingTranslations.push({ id: segments[i].element.id, text: translatedTexts[i] });
          }
        }
        if (headingTranslations.length > 0) {
          onHeadingsTranslatedRef.current(headingTranslations);
        }
      }

      updateStatus('translated');
      setProgress({ current: segments.length, total: segments.length });
      onProgressRef.current?.(segments.length, segments.length);
    } catch (err) {
      if (isAbortError(err)) {
        updateStatus('idle');
        return;
      }
      console.error('Failed to translate markdown:', err);
      setError(
        toUserFacingError(err, language, {
          fallback: t('bilingualMarkdownRenderer.translation-failed'),
        }),
      );
      updateStatus('error');
    }
  }, [language, scan, updateStatus, removeTranslations, translateBatch, t]);

  const revert = useCallback(() => {
    if (abortRef.current) {
      abortRef.current.abort();
    }
    removeTranslations();
    updateStatus('idle');
    setError(null);
    setProgress({ current: 0, total: 0 });
  }, [removeTranslations, updateStatus]);

  useImperativeHandle(
    ref,
    () => ({
      translate,
      revert,
      getStatus: () => statusRef.current,
    }),
    [translate, revert],
  );

  useEffect(() => {
    revert();
    const timer = setTimeout(() => {
      if (containerRef.current) {
        scan();
        if (autoTranslate) {
          translate();
        }
      }
    }, 150);
    return () => clearTimeout(timer);
  }, [markdown, autoTranslate, revert, scan, translate]);

  useEffect(() => {
    return () => {
      if (abortRef.current) {
        abortRef.current.abort();
      }
    };
  }, []);

  const handleModeChange = (newMode: DisplayMode) => {
    if (!isControlled) {
      setInternalDisplayMode(newMode);
    }
    onDisplayModeChange?.(newMode);
  };

  const isTranslated = status === 'translated';

  return (
    <div className={`bilingual-markdown ${modeClass}`}>
      <style>{BILINGUAL_MODE_CSS}</style>

      {!isControlled && (
        <div className="flex items-center justify-end gap-1 mb-3 pb-2 border-b border-border dark:border-border">
          {[
            {
              mode: 'original' as DisplayMode,
              icon: FileText,
              label: t('bilingualMarkdownRenderer.original'),
            },
            {
              mode: 'translated' as DisplayMode,
              icon: Languages,
              label: t('bilingualMarkdownRenderer.translated'),
            },
            {
              mode: 'bilingual' as DisplayMode,
              icon: Eye,
              label: t('bilingualMarkdownRenderer.bilingual'),
            },
          ].map(({ mode, icon: Icon, label }) => {
            const active = displayMode === mode;
            const disabled = mode !== 'original' && !isTranslated;
            return (
              <Button
                key={mode}
                variant="ghost"
                size="sm"
                onClick={() => handleModeChange(mode)}
                disabled={disabled}
                aria-pressed={active}
                className={`flex h-7 items-center gap-1 px-2 py-1 text-xs rounded-md transition-colors ${
                  active
                    ? 'bg-primary/20 text-primary dark:bg-primary/10'
                    : disabled
                      ? 'text-muted-foreground dark:text-muted-foreground/70 cursor-not-allowed'
                      : 'text-muted-foreground hover:text-muted-foreground dark:hover:text-muted-foreground hover:bg-muted dark:hover:bg-card'
                }`}
                title={label}
              >
                <Icon className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{label}</span>
              </Button>
            );
          })}
        </div>
      )}

      <div ref={containerRef}>
        <MarkdownRenderer
          content={markdown}
          baseUrl={baseUrl}
          headingIds={headingIds}
          fontSize={fontSize}
          enableHtml={true}
        />
      </div>

      {status === 'translating' && (
        <div className="flex items-center justify-center py-4 gap-2 text-sm text-muted-foreground dark:text-muted-foreground">
          <LoaderCircle className="w-4 h-4 animate-spin" />
          <span>
            {t('bilingualMarkdownRenderer.translating')}
            {progress.total > 0 && ` ${progress.current}/${progress.total}`}
          </span>
        </div>
      )}

      {error && (
        <InlineErrorState
          variant="compact"
          message={error}
          onRetry={() => void translate()}
          retrying={status === 'translating'}
          className="mt-3"
        />
      )}
    </div>
  );
};

BilingualMarkdownRenderer.displayName = 'BilingualMarkdownRenderer';

export default memo(BilingualMarkdownRenderer);
