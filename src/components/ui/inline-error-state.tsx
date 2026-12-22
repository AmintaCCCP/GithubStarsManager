import React from 'react';
import { RefreshCw, TriangleAlert } from 'lucide-react';
import { useT } from '../../i18n/useT';
import { cn } from '../../lib/utils';
import { Alert, AlertDescription, AlertTitle } from './alert';
import { Button } from './button';

export interface InlineErrorStateProps {
  /**
   * `panel`: centered card suited for empty-page / modal-body failures (e.g. DiscoveryView, WeeklyIssueModal, PluginPageViewer).
   * `compact`: inline horizontal alert bar suited for embedded sections / load-more strips (e.g. BilingualMarkdownRenderer).
   */
  variant?: 'compact' | 'panel';
  title?: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
  retrying?: boolean;
  className?: string;
  'data-testid'?: string;
}

export const InlineErrorState: React.FC<InlineErrorStateProps> = ({
  variant = 'panel',
  title,
  message,
  onRetry,
  retryLabel,
  retrying = false,
  className,
  'data-testid': dataTestId,
}) => {
  const t = useT('errors');
  const resolvedRetryLabel = retryLabel ?? t('inlineError.retry');

  if (variant === 'compact') {
    return (
      <Alert
        variant="destructive"
        aria-live="polite"
        data-testid={dataTestId}
        className={cn(
          'flex items-center justify-between gap-3 py-2.5 [&>svg~*]:pl-0 [&>svg+div]:translate-y-0 [&>svg]:static',
          className,
        )}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <TriangleAlert className="size-4 shrink-0 text-destructive" aria-hidden="true" />
          <div className="min-w-0">
            {title && (
              <AlertTitle className="mb-0.5 text-label font-semibold text-foreground">
                {title}
              </AlertTitle>
            )}
            <AlertDescription className="text-label text-destructive">
              {message}
            </AlertDescription>
          </div>
        </div>
        {onRetry && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onRetry}
            disabled={retrying}
            className="shrink-0 gap-1.5 border-destructive/30 text-foreground hover:bg-destructive/10"
          >
            <RefreshCw className={cn('size-3.5', retrying && 'animate-spin')} aria-hidden="true" />
            <span>{resolvedRetryLabel}</span>
          </Button>
        )}
      </Alert>
    );
  }

  return (
    <div className={cn('flex w-full items-center justify-center px-4 py-12', className)}>
      <Alert
        variant="destructive"
        aria-live="polite"
        data-testid={dataTestId}
        className="flex w-full max-w-md flex-col items-center rounded-xl px-6 py-8 text-center [&>svg~*]:pl-0 [&>svg+div]:translate-y-0 [&>svg]:static"
      >
        <TriangleAlert className="mb-3.5 size-7 shrink-0 text-destructive" aria-hidden="true" />
        {title && (
          <AlertTitle className="mb-1.5 text-label-lg font-semibold text-foreground">
            {title}
          </AlertTitle>
        )}
        <AlertDescription
          className={cn(
            'max-w-xs text-label leading-relaxed',
            title ? 'text-secondary' : 'font-medium text-destructive',
          )}
        >
          {message}
        </AlertDescription>
        {onRetry && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onRetry}
            disabled={retrying}
            className="mt-5 gap-1.5"
          >
            <RefreshCw className={cn('size-3.5', retrying && 'animate-spin')} aria-hidden="true" />
            <span>{resolvedRetryLabel}</span>
          </Button>
        )}
      </Alert>
    </div>
  );
};
