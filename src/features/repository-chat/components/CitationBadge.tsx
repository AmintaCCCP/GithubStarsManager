import { useT, type TranslateFn } from '../../../i18n/useT';
import type { AppLanguage } from '../../../i18n/languages';
import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, FolderGit2 } from 'lucide-react';
import {
  highlightCode,
  highlightCodeSync,
  isSupportedHighlightLanguage,
  normalizeHighlightLanguage,
} from '../../../lib/highlightCore';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '../../../components/ui/hover-card';
import type { ToolEvidence } from '../../../types/repositoryChat';
import {
  citationAnchorUrl,
  citationExcerptPreview,
  isCrossRepoEvidence,
} from '../utils/citationUtils';

export interface CitationTarget {
  evidence: ToolEvidence;
  path: string;
  lineStart: number;
  lineEnd: number;
  isRepoCitation?: boolean;
}

interface CitationBadgeProps {
  target: CitationTarget;
  language: AppLanguage;
  index: number;
}

const EXTENSION_LANGUAGE_MAP: Record<string, string> = {
  sh: 'bash',
  zsh: 'bash',
  bash: 'bash',
  yml: 'yaml',
  py: 'python',
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  tsx: 'typescript',
  rb: 'ruby',
  cs: 'csharp',
  kt: 'kotlin',
  rs: 'rust',
  md: 'markdown',
  mdx: 'markdown',
  go: 'go',
  java: 'java',
  php: 'php',
  swift: 'swift',
  dockerfile: 'dockerfile',
};

/** 用证据文件扩展名挑高亮语言（比 highlightAuto 对文档片段更稳）。 */
const languageFromPath = (path: string): string => {
  const fileName = path.split('/').pop() ?? '';
  if (fileName.toLowerCase() === 'dockerfile') return 'dockerfile';
  const extension = fileName.includes('.') ? fileName.split('.').pop()!.toLowerCase() : '';
  const mapped = EXTENSION_LANGUAGE_MAP[extension] ?? extension;
  const canonical = normalizeHighlightLanguage(mapped);
  return isSupportedHighlightLanguage(canonical) ? canonical : '';
};

const resolveCrossRepoSourceLabel = (evidence: ToolEvidence, t: TranslateFn): string => {
  const raw = evidence.sourceLabel?.trim();
  switch (raw) {
    case 'vector-summary':
      return t('citationBadge.source-vector-summary');
    case 'vector-metadata':
    case 'Vector + Metadata':
      return t('citationBadge.source-vector-metadata');
    case 'local-summary':
      return t('citationBadge.source-local-summary');
    case 'local-metadata':
    case 'Metadata':
      return t('citationBadge.source-local-metadata');
    default:
      if (raw && raw.toLowerCase() !== 'readme.md') {
        return raw;
      }
      return evidence.source === 'existing-vector'
        ? t('citationBadge.source-vector-metadata')
        : t('citationBadge.source-local-metadata');
  }
};

/**
 * 回答中 file:line 引用的 Badge：悬停浮出原文切片（带语法高亮），点击跳转到
 * 固定 SHA 的 GitHub blob 对应行。非模态 HoverCard，不触发滚动锁。
 */
export const CitationBadge = ({ target, index }: CitationBadgeProps) => {
  const t = useT('chat');
  const { evidence, path, lineStart, lineEnd, isRepoCitation } = target;
  const crossRepo = Boolean(isRepoCitation || isCrossRepoEvidence(evidence));
  const href = crossRepo ? evidence.url : citationAnchorUrl(evidence, lineStart, lineEnd);
  const previewText = useMemo(() => citationExcerptPreview(evidence.excerpt), [evidence.excerpt]);
  const languageId = useMemo(() => (crossRepo ? '' : languageFromPath(path)), [crossRepo, path]);
  const [highlightedHtml, setHighlightedHtml] = useState<string | null>(() =>
    crossRepo ? null : (highlightCodeSync(previewText, languageId)?.html ?? null),
  );

  useEffect(() => {
    if (crossRepo) {
      setHighlightedHtml(null);
      return;
    }
    const syncResult = highlightCodeSync(previewText, languageId);
    if (syncResult) {
      setHighlightedHtml(syncResult.html);
      return;
    }
    setHighlightedHtml(null);
    let cancelled = false;
    void highlightCode(previewText, languageId).then((result) => {
      if (!cancelled) {
        setHighlightedHtml(result.html);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [crossRepo, previewText, languageId]);

  if (crossRepo) {
    return (
      <HoverCard openDelay={150} closeDelay={120}>
        <HoverCardTrigger asChild>
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(event) => event.stopPropagation()}
            className="mx-0.5 inline-flex h-5 min-w-5 translate-y-[-1px] items-center justify-center rounded bg-accent-tint px-1.5 align-baseline font-mono text-[11px] font-medium leading-4 text-accent-text no-underline transition-colors hover:bg-accent-tint/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={t('citationBadge.open-repo-source', {
              repo: evidence.repoFullName,
            })}
          >
            [{index}]
          </a>
        </HoverCardTrigger>
        <HoverCardContent className="w-96 p-3.5">
          <div className="flex items-center justify-between gap-2 border-b border-subtle pb-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <FolderGit2 className="size-3.5 shrink-0 text-accent-text" aria-hidden="true" />
              <span
                className="min-w-0 truncate font-mono text-xs font-semibold text-foreground"
                title={evidence.repoFullName}
              >
                {evidence.repoFullName}
              </span>
            </div>
            <span className="shrink-0 rounded bg-sunken px-1.5 py-0.5 text-[11px] font-medium text-secondary">
              {resolveCrossRepoSourceLabel(evidence, t)}
            </span>
          </div>
          <p className="mt-2.5 max-h-40 overflow-auto whitespace-pre-wrap wrap-break-word rounded-md border border-subtle bg-sunken/70 p-2.5 text-xs leading-relaxed text-secondary">
            {previewText}
          </p>
          <div className="mt-2.5 flex justify-end">
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(event) => event.stopPropagation()}
              className="inline-flex items-center gap-1 rounded-xs text-xs font-medium text-accent-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span>{t('citationBadge.open-repository')}</span>
              <ArrowRight className="size-3.5" aria-hidden="true" />
            </a>
          </div>
        </HoverCardContent>
      </HoverCard>
    );
  }

  return (
    <HoverCard openDelay={150} closeDelay={120}>
      <HoverCardTrigger asChild>
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(event) => event.stopPropagation()}
          className="mx-0.5 inline-flex h-4 min-w-4 translate-y-[-1px] items-center justify-center rounded-full bg-muted px-1 align-baseline text-[10px] font-medium leading-4 text-muted-foreground no-underline transition-colors hover:bg-primary/15 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={t('citationBadge.open-source-path-linestart', {
            path: path,
            lineStart: lineStart,
          })}
        >
          [{index}]
        </a>
      </HoverCardTrigger>
      <HoverCardContent>
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="min-w-0 truncate font-mono text-foreground" title={`/${path}`}>
            [{index}] /{path}
          </span>
          <span className="shrink-0 text-muted-foreground">
            L{lineStart}
            {lineEnd > lineStart ? `-L${lineEnd}` : ''}
          </span>
        </div>
        {evidence.refSha && (
          <p className="mt-1 font-mono text-[0.7rem] text-muted-foreground">
            {evidence.refSha.slice(0, 12)}
          </p>
        )}
        <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap wrap-break-word rounded bg-muted/40 p-2 text-xs leading-5 text-foreground [&_.hljs]:bg-transparent [&_.hljs]:p-0">
          <code
            className="hljs"
            dangerouslySetInnerHTML={highlightedHtml ? { __html: highlightedHtml } : undefined}
          >
            {highlightedHtml ? undefined : previewText}
          </code>
        </pre>
        <p className="mt-2 text-[0.7rem] text-muted-foreground">
          {t('citationBadge.click-to-open-the-source-on-github')}
        </p>
      </HoverCardContent>
    </HoverCard>
  );
};

export default CitationBadge;
