import React, { useId, useState } from 'react';
import { ChevronDown, ExternalLink } from 'lucide-react';
import { useT } from '../../../i18n/useT';
import { composeAccessibleName } from '../../../utils/accessibleName';
import type { CitationSource } from '../utils/citationUtils';
import { citationAnchorUrl } from '../utils/citationUtils';

const sourceLabel = (source: CitationSource): string =>
  `${source.path.split('/').pop() || source.path}:L${source.lineStart}${source.lineEnd > source.lineStart ? `-L${source.lineEnd}` : ''}`;

export const SourcesBar: React.FC<{ sources: CitationSource[] }> = ({ sources }) => {
  const t = useT('chat');
  const [expanded, setExpanded] = useState(false);
  const overflowPanelId = useId();
  if (sources.length === 0) return null;
  const hasCrossRepo = sources.some((source) => source.isRepoCitation);
  if (hasCrossRepo) {
    return (
      <div className="mt-3 flex flex-wrap items-center gap-1.5 pt-1 text-xs">
        <span className="text-[11px] font-medium text-muted-foreground">
          {t('repositoryChatSheet.cited-repositories')}
        </span>
        {sources.map((source) => (
          <a
            key={source.key}
            href={source.evidence.url}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(event) => event.stopPropagation()}
            className="inline-flex min-w-0 items-center gap-1 rounded-md border border-border/70 bg-muted/40 px-2 py-0.5 font-mono text-[11px] text-foreground no-underline transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            title={source.evidence.repoFullName}
          >
            <span className="text-muted-foreground">[{source.number}]</span>
            <span className="max-w-52 truncate">{source.evidence.repoFullName}</span>
          </a>
        ))}
      </div>
    );
  }
  const visible = sources.slice(0, 3);
  const overflowCount = sources.length - visible.length;
  return (
    <div className="mt-3 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        {visible.map((source) => (
          <a
            key={source.key}
            href={citationAnchorUrl(source.evidence, source.lineStart, source.lineEnd)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-w-0 items-center gap-1 rounded-full border border-border/70 bg-muted/40 px-2 py-1 text-muted-foreground no-underline transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            title={`/${source.path}:L${source.lineStart}-L${source.lineEnd}`}
            onClick={(event) => event.stopPropagation()}
          >
            <span className="font-medium text-foreground">{source.number}</span>
            <span className="max-w-36 truncate">{sourceLabel(source)}</span>
          </a>
        ))}
        {overflowCount > 0 ? (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={overflowPanelId}
            aria-label={composeAccessibleName(
              `+${overflowCount}`,
              t('repositoryChatSheet.sources'),
            )}
            onClick={() => setExpanded((prev) => !prev)}
            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-2 py-1 text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span>+{overflowCount}</span>
            <ChevronDown
              className={`h-3 w-3 transition-transform ${expanded ? 'rotate-180' : ''}`}
              aria-hidden="true"
            />
          </button>
        ) : null}
      </div>
      {overflowCount > 0 && expanded ? (
        <div
          id={overflowPanelId}
          className="mt-2 grid gap-1.5 rounded-xl border border-border/70 bg-muted/20 p-2"
        >
          <p className="px-1 text-[11px] font-medium text-muted-foreground">
            {t('repositoryChatSheet.sources')}
          </p>
          {sources.map((source) => (
            <a
              key={source.key}
              href={citationAnchorUrl(source.evidence, source.lineStart, source.lineEnd)}
              target="_blank"
              rel="noopener noreferrer"
              className="flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-muted-foreground transition-colors hover:bg-background/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="w-4 shrink-0 text-center font-medium text-foreground">
                {source.number}
              </span>
              <span className="min-w-0 flex-1 truncate">
                {source.path}:L{source.lineStart}-L{source.lineEnd}
              </span>
              {source.evidence.refSha ? (
                <code className="shrink-0 text-[10px]">{source.evidence.refSha.slice(0, 7)}</code>
              ) : null}
              <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            </a>
          ))}
        </div>
      ) : null}
    </div>
  );
};
