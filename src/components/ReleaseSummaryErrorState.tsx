import React, { useState } from 'react';
import { ChevronDown, ChevronRight, RefreshCw, Settings, TriangleAlert } from 'lucide-react';
import { useT } from '../i18n/useT';
import {
  classifyReleaseSummaryError,
  type ReleaseSummaryErrorInfo,
} from '../utils/releaseSummaryError';
import { navigateToSettingsTab } from '../utils/settingsNavigation';
import { Button } from './ui/button';

interface ReleaseSummaryErrorStateProps {
  error?: string;
  errorInfo?: ReleaseSummaryErrorInfo;
  onRetry: () => void;
  isRetrying?: boolean;
  /** Stop click propagation when embedded inside an interactive ReleaseCard. */
  stopPropagation?: boolean;
}

const SHORT_DETAIL_LIMIT = 140;

export const ReleaseSummaryErrorState: React.FC<ReleaseSummaryErrorStateProps> = ({
  error,
  errorInfo,
  onRetry,
  isRetrying = false,
  stopPropagation = false,
}) => {
  const t = useT('releases');
  const [expanded, setExpanded] = useState(false);

  const info = errorInfo ?? classifyReleaseSummaryError(error ? new Error(error) : '');
  const detail = info.detail || error || '';
  const isLongDetail = detail.length > SHORT_DETAIL_LIMIT || detail.includes('\n');

  let title: string;
  let hint: string;
  switch (info.kind) {
    case 'auth':
      title = info.status
        ? t('releaseSummaryError.auth-title-status', { status: info.status })
        : t('releaseSummaryError.auth-title');
      hint = t('releaseSummaryError.auth-hint');
      break;
    case 'rate_limit':
      title = t('releaseSummaryError.rate-limit-title');
      hint = info.retryAfterSeconds
        ? t('releaseSummaryError.rate-limit-hint-seconds', { seconds: info.retryAfterSeconds })
        : t('releaseSummaryError.rate-limit-hint');
      break;
    case 'timeout':
      title = t('releaseSummaryError.timeout-title');
      hint = t('releaseSummaryError.timeout-hint');
      break;
    case 'network':
      title = t('releaseSummaryError.network-title');
      hint = t('releaseSummaryError.network-hint');
      break;
    case 'server':
      title = info.status
        ? t('releaseSummaryError.server-title-status', { status: info.status })
        : t('releaseSummaryError.server-title');
      hint = t('releaseSummaryError.server-hint');
      break;
    case 'config':
      title = t('releaseSummaryError.config-title');
      hint = t('releaseSummaryError.config-hint');
      break;
    default:
      title = t('releaseSummaryError.unknown-title');
      hint = t('releaseSummaryError.unknown-hint');
      break;
  }

  return (
    <div
      className="rounded-md border border-destructive/25 bg-destructive-tint/60 px-3.5 py-3 text-left"
      data-testid="release-summary-error-state"
      data-error-kind={info.kind}
      onClick={stopPropagation ? (e) => e.stopPropagation() : undefined}
    >
      <div className="flex items-start gap-2.5">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-label font-medium text-destructive">{title}</p>
            <div className="flex flex-wrap items-center gap-1.5">
              {info.canOpenAISettings && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={(e) => {
                    if (stopPropagation) e.stopPropagation();
                    navigateToSettingsTab('ai');
                  }}
                  className="h-7 gap-1 px-2 text-label-sm"
                  data-testid="release-summary-open-ai-settings"
                >
                  <Settings className="size-3.5" aria-hidden="true" />
                  <span>{t('releaseSummaryError.open-ai-settings')}</span>
                </Button>
              )}
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={isRetrying}
                onClick={(e) => {
                  if (stopPropagation) e.stopPropagation();
                  onRetry();
                }}
                className="h-7 gap-1 px-2.5 text-label-sm"
                data-testid="release-summary-retry"
              >
                <RefreshCw
                  className={`size-3.5 ${isRetrying ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>{t('releaseSummaryError.retry')}</span>
              </Button>
            </div>
          </div>

          <p className="text-label-sm text-secondary">{hint}</p>

          {detail && (
            <div className="pt-0.5">
              {isLongDetail ? (
                <>
                  <button
                    type="button"
                    onClick={(e) => {
                      if (stopPropagation) e.stopPropagation();
                      setExpanded((prev) => !prev);
                    }}
                    className="inline-flex items-center gap-1 text-caption font-medium text-tertiary hover:text-secondary"
                    aria-expanded={expanded}
                  >
                    {expanded ? (
                      <ChevronDown className="size-3" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="size-3" aria-hidden="true" />
                    )}
                    <span>
                      {expanded
                        ? t('releaseSummaryError.hide-details')
                        : t('releaseSummaryError.show-details')}
                    </span>
                  </button>
                  <pre className="mt-1 max-h-36 overflow-auto whitespace-pre-wrap break-all rounded-sm border border-subtle bg-paper/80 px-2.5 py-1.5 font-mono text-caption text-secondary">
                    {expanded ? detail : `${detail.slice(0, SHORT_DETAIL_LIMIT)}…`}
                  </pre>
                </>
              ) : (
                <p className="break-all rounded-sm border border-subtle bg-paper/80 px-2.5 py-1 font-mono text-caption text-secondary">
                  {detail}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default ReleaseSummaryErrorState;
