import React, { useEffect, useId, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  GitCommitHorizontal,
  LoaderCircle,
  RotateCcw,
  TriangleAlert,
} from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import type { ForkSyncDiffPreview, ForkSyncFilePreview } from '../../../types';
import type { AppLanguage } from '../../../i18n/languages';
import { getDateFnsLocale, parseValidDate } from '../../../i18n/format';
import { useT } from '../../../i18n/useT';
import { Button } from '../../../components/ui/button';
import { Badge } from '../../../components/ui/badge';

export interface ForkDiffPreviewPanelProps {
  diffPreview?: ForkSyncDiffPreview;
  language: AppLanguage;
  onRetryCheck?: () => void;
  isRetryingCheck?: boolean;
  defaultExpanded?: boolean;
}

type DiffPreviewTab = 'files' | 'commits';

export const ForkDiffPreviewPanel: React.FC<ForkDiffPreviewPanelProps> = ({
  diffPreview,
  language,
  onRetryCheck,
  isRetryingCheck = false,
  defaultExpanded = true,
}) => {
  const t = useT('services');
  const [isExpanded, setIsExpanded] = useState(defaultExpanded);
  const [activeTab, setActiveTab] = useState<DiffPreviewTab>(() =>
    diffPreview && diffPreview.files.length === 0 && diffPreview.commits.length > 0
      ? 'commits'
      : 'files',
  );
  const panelId = useId();
  const filesTabId = `${panelId}-files-tab`;
  const commitsTabId = `${panelId}-commits-tab`;
  const tabRefs = useRef<Record<DiffPreviewTab, HTMLButtonElement | null>>({
    files: null,
    commits: null,
  });

  // The panel is mounted across different sync targets in the same modal; reset
  // tab/expansion whenever the preview payload changes so state from a previous
  // fork does not leak into the next one.
  useEffect(() => {
    setIsExpanded(defaultExpanded);
    setActiveTab(
      diffPreview && diffPreview.files.length === 0 && diffPreview.commits.length > 0
        ? 'commits'
        : 'files',
    );
  }, [diffPreview, defaultExpanded]);

  const selectTab = (tab: DiffPreviewTab) => {
    setActiveTab(tab);
    if (!isExpanded) setIsExpanded(true);
  };

  const handleTabKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    current: DiffPreviewTab,
  ) => {
    const order: DiffPreviewTab[] = ['files', 'commits'];
    const currentIndex = order.indexOf(current);
    let next: DiffPreviewTab | null = null;
    if (event.key === 'ArrowRight') {
      next = order[(currentIndex + 1) % order.length];
    } else if (event.key === 'ArrowLeft') {
      next = order[(currentIndex - 1 + order.length) % order.length];
    } else if (event.key === 'Home') {
      next = order[0];
    } else if (event.key === 'End') {
      next = order[order.length - 1];
    }
    if (!next) return;
    event.preventDefault();
    selectTab(next);
    tabRefs.current[next]?.focus();
  };

  if (!diffPreview) {
    return (
      <div className="rounded-xl border border-subtle bg-sunken px-3.5 py-2.5 text-label-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-secondary">{t('forkDiffPreview.legacy-snapshot-hint')}</span>
          {onRetryCheck && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isRetryingCheck}
              onClick={onRetryCheck}
              className="shrink-0 gap-1.5"
            >
              {isRetryingCheck ? (
                <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RotateCcw className="size-3.5" aria-hidden="true" />
              )}
              <span>{t('forkDiffPreview.recheck-action')}</span>
            </Button>
          )}
        </div>
      </div>
    );
  }

  const renderFileStatusBadge = (file: ForkSyncFilePreview) => {
    if (file.isWorkflow) {
      return (
        <Badge
          variant="outline"
          className="shrink-0 border-warning/40 bg-warning-tint text-warning gap-1"
        >
          <TriangleAlert className="size-3" aria-hidden="true" />
          <span>{t('forkDiffPreview.badge-workflow')}</span>
        </Badge>
      );
    }
    switch (file.status) {
      case 'added':
        return (
          <Badge variant="success" className="shrink-0">
            {t('forkDiffPreview.status-added')}
          </Badge>
        );
      case 'removed':
        return (
          <Badge variant="destructive" className="shrink-0">
            {t('forkDiffPreview.status-removed')}
          </Badge>
        );
      case 'renamed':
        return (
          <Badge variant="secondary" className="shrink-0">
            {t('forkDiffPreview.status-renamed')}
          </Badge>
        );
      default:
        return (
          <Badge variant="outline" className="shrink-0">
            {t('forkDiffPreview.status-modified')}
          </Badge>
        );
    }
  };

  return (
    <div className="rounded-xl border border-subtle bg-raised overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-sunken px-3 py-2 border-b border-subtle">
        <button
          type="button"
          onClick={() => setIsExpanded((prev) => !prev)}
          aria-expanded={isExpanded}
          className="inline-flex items-center gap-1.5 rounded-sm text-label font-medium text-foreground hover:text-accent-text transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {isExpanded ? (
            <ChevronDown className="size-4 text-tertiary" aria-hidden="true" />
          ) : (
            <ChevronRight className="size-4 text-tertiary" aria-hidden="true" />
          )}
          <span>{t('forkDiffPreview.title')}</span>
        </button>

        <div
          role="tablist"
          aria-label={t('forkDiffPreview.title')}
          className="inline-flex items-center rounded-lg border border-subtle bg-fill-subtle p-0.5"
        >
          <button
            ref={(el) => {
              tabRefs.current.files = el;
            }}
            type="button"
            role="tab"
            id={filesTabId}
            aria-selected={activeTab === 'files'}
            aria-controls={panelId}
            tabIndex={activeTab === 'files' ? 0 : -1}
            onClick={() => selectTab('files')}
            onKeyDown={(event) => handleTabKeyDown(event, 'files')}
            className={`px-2.5 py-1 rounded-md text-label-sm font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              activeTab === 'files'
                ? 'bg-raised text-foreground shadow-xs'
                : 'text-secondary hover:text-foreground'
            }`}
          >
            {t('forkDiffPreview.tab-files', { count: diffPreview.totalFiles })}
          </button>
          <button
            ref={(el) => {
              tabRefs.current.commits = el;
            }}
            type="button"
            role="tab"
            id={commitsTabId}
            aria-selected={activeTab === 'commits'}
            aria-controls={panelId}
            tabIndex={activeTab === 'commits' ? 0 : -1}
            onClick={() => selectTab('commits')}
            onKeyDown={(event) => handleTabKeyDown(event, 'commits')}
            className={`px-2.5 py-1 rounded-md text-label-sm font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              activeTab === 'commits'
                ? 'bg-raised text-foreground shadow-xs'
                : 'text-secondary hover:text-foreground'
            }`}
          >
            {t('forkDiffPreview.tab-commits', { count: diffPreview.totalCommits })}
          </button>
        </div>
      </div>

      {isExpanded && (
        <div
          id={panelId}
          role="tabpanel"
          aria-labelledby={activeTab === 'files' ? filesTabId : commitsTabId}
        >
          {activeTab === 'files' ? (
            diffPreview.files.length === 0 ? (
              <div className="px-3.5 py-4 text-center text-label-sm text-tertiary">
                {t('forkDiffPreview.empty-files')}
              </div>
            ) : (
              <>
                <div className="max-h-52 overflow-y-auto divide-y divide-subtle">
                  {diffPreview.files.map((file) => {
                    const lastSlashIndex = file.filename.lastIndexOf('/');
                    const dirPrefix =
                      lastSlashIndex >= 0 ? file.filename.slice(0, lastSlashIndex + 1) : '';
                    const basename =
                      lastSlashIndex >= 0 ? file.filename.slice(lastSlashIndex + 1) : file.filename;
                    return (
                      <div
                        key={file.filename}
                        className={`flex items-center justify-between gap-3 px-3 py-2 text-label-sm hover:bg-fill-hover transition-colors ${
                          file.isWorkflow ? 'bg-warning-tint/40' : ''
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          <span
                            className="flex min-w-0 items-baseline font-mono text-caption text-foreground"
                            title={file.filename}
                          >
                            {dirPrefix && (
                              <span className="truncate text-tertiary" data-testid="diff-file-dir">
                                {dirPrefix}
                              </span>
                            )}
                            <span className="shrink-0" data-testid="diff-file-basename">
                              {basename}
                            </span>
                          </span>
                          {renderFileStatusBadge(file)}
                        </div>
                        <span className="font-mono text-caption tabular-nums text-tertiary shrink-0">
                          <span className="text-status-green">+{file.additions}</span>
                          {' / '}
                          <span className="text-destructive">-{file.deletions}</span>
                        </span>
                      </div>
                    );
                  })}
                </div>
                {diffPreview.filesTruncated && (
                  <div className="border-t border-subtle bg-sunken px-3 py-1.5 text-caption text-tertiary tabular-nums">
                    {t('forkDiffPreview.files-truncated', {
                      shown: diffPreview.files.length,
                      total: diffPreview.totalFiles,
                    })}
                  </div>
                )}
              </>
            )
          ) : diffPreview.commits.length === 0 ? (
            <div className="px-3.5 py-4 text-center text-label-sm text-tertiary">
              {t('forkDiffPreview.empty-commits')}
            </div>
          ) : (
            <>
              <div className="max-h-52 overflow-y-auto divide-y divide-subtle">
                {diffPreview.commits.map((commit) => {
                  const parsedDate = parseValidDate(commit.date);
                  const relativeDate = parsedDate
                    ? formatDistanceToNow(parsedDate, {
                        addSuffix: true,
                        locale: getDateFnsLocale(language),
                      })
                    : null;
                  return (
                    <div
                      key={commit.sha}
                      className="flex items-start justify-between gap-3 px-3 py-2 text-label-sm hover:bg-fill-hover transition-colors"
                    >
                      <div className="flex items-start gap-2 min-w-0 flex-1">
                        <GitCommitHorizontal
                          className="size-3.5 mt-0.5 shrink-0 text-tertiary"
                          aria-hidden="true"
                        />
                        <div className="min-w-0 flex-1">
                          <p
                            className="text-label-sm text-foreground truncate"
                            title={commit.message}
                          >
                            {commit.message || commit.shortSha}
                          </p>
                          <div className="flex flex-wrap items-center gap-2 text-caption text-tertiary mt-0.5">
                            {commit.author && <span>{commit.author}</span>}
                            {relativeDate && <span>{relativeDate}</span>}
                          </div>
                        </div>
                      </div>
                      {commit.htmlUrl ? (
                        <a
                          href={commit.htmlUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-mono text-caption text-accent-text hover:underline shrink-0 tabular-nums"
                        >
                          <span>{commit.shortSha}</span>
                          <ExternalLink className="size-3" aria-hidden="true" />
                        </a>
                      ) : (
                        <span className="font-mono text-caption text-tertiary shrink-0 tabular-nums">
                          {commit.shortSha}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
              {diffPreview.commitsTruncated && (
                <div className="border-t border-subtle bg-sunken px-3 py-1.5 text-caption text-tertiary tabular-nums">
                  {t('forkDiffPreview.commits-truncated', {
                    shown: diffPreview.commits.length,
                    total: diffPreview.totalCommits,
                  })}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};
