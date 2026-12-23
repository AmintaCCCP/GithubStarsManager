import React, { useEffect, useState } from 'react';
import { Clock, KeyRound, TriangleAlert, X } from 'lucide-react';
import { useT } from '../i18n/useT';
import { githubStatusStore, useGitHubStatus } from '../hooks/githubStatusStore';
import { navigateToSettingsTab } from '../utils/settingsNavigation';
import { Button } from './ui/button';

function formatCountdown(remainingSeconds: number): string {
  const clamped = Math.max(0, Math.floor(remainingSeconds));
  const minutes = Math.floor(clamped / 60);
  const seconds = clamped % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export const GitHubStatusBanner: React.FC = () => {
  const t = useT('common');
  const { rateLimitWait, tokenExpired } = useGitHubStatus();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!rateLimitWait) return;
    setNow(Date.now());
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [rateLimitWait]);

  if (!rateLimitWait && !tokenExpired) {
    return null;
  }

  const remainingSeconds = rateLimitWait
    ? Math.max(0, Math.ceil((rateLimitWait.resetAt - now) / 1000))
    : 0;
  const countdown = formatCountdown(remainingSeconds);
  const sourceLabel = rateLimitWait
    ? t(`githubStatus.source-${rateLimitWait.source}`)
    : '';

  return (
    <>
      {rateLimitWait && (
        <div
          className="border-b border-subtle bg-warning-tint px-4 py-2 text-label text-foreground"
          role="status"
          aria-live="polite"
          data-testid="github-rate-limit-banner"
        >
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
            <span className="flex min-w-0 items-center gap-2">
              <Clock className="size-4 shrink-0 text-warning" aria-hidden="true" />
              <span className="truncate">
                {t('githubStatus.rate-limit-waiting', {
                  source: sourceLabel,
                  remaining: rateLimitWait.remaining,
                  countdown,
                })}
              </span>
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => githubStatusStore.cancelRateLimitWait()}
              className="shrink-0 gap-1.5"
            >
              <X className="size-3.5" aria-hidden="true" />
              {t('githubStatus.cancel-sync')}
            </Button>
          </div>
        </div>
      )}

      {tokenExpired && (
        <div
          className="border-b border-subtle bg-warning-tint px-4 py-2 text-label text-foreground"
          role="alert"
          data-testid="github-token-expired-banner"
        >
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
            <span className="flex min-w-0 items-center gap-2">
              <TriangleAlert className="size-4 shrink-0 text-warning" aria-hidden="true" />
              <span className="truncate">
                {t('githubStatus.token-expired-banner')}
              </span>
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => navigateToSettingsTab('general')}
              className="shrink-0 gap-1.5"
            >
              <KeyRound className="size-3.5" aria-hidden="true" />
              {t('githubStatus.update-token')}
            </Button>
          </div>
        </div>
      )}
    </>
  );
};
