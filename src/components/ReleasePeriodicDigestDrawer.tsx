import React from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  RefreshCw,
  Send,
  Settings,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import { useT } from '../i18n/useT';
import { formatDate } from '../i18n/format';
import { useAppStore } from '../store/useAppStore';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from './ui/sheet';
import MarkdownRenderer from './MarkdownRenderer';
import { navigateToSettingsTab } from '../utils/settingsNavigation';
import type { PeriodicReleaseDigest } from '../features/releases/application/periodicReleaseDigest';

export interface ReleasePeriodicDigestDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  digest: PeriodicReleaseDigest | null;
  isGenerating: boolean;
  isSendingWebhook: boolean;
  hasEnabledWebhooks: boolean;
  onRegenerate: () => Promise<void>;
  onSendWebhook: (digest: PeriodicReleaseDigest) => Promise<void>;
  onJumpToRelease: (releaseId: number) => void;
}

export const ReleasePeriodicDigestDrawer: React.FC<ReleasePeriodicDigestDrawerProps> = ({
  isOpen,
  onClose,
  digest,
  isGenerating,
  isSendingWebhook,
  hasEnabledWebhooks,
  onRegenerate,
  onSendWebhook,
  onJumpToRelease,
}) => {
  const t = useT('releases');
  const language = useAppStore((state) => state.language);

  const riskEntries = digest
    ? digest.entries.filter((entry) => entry.hasSecurityFix || entry.hasBreakingChange)
    : [];

  return (
    <Sheet open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        closeLabel={t('releaseMonitor.close')}
        aria-describedby={undefined}
        className="flex w-[480px] max-w-[92vw] flex-col gap-0 border-l border-subtle bg-paper p-0"
      >
        <SheetHeader className="border-b border-subtle px-5 py-4 pr-12">
          <div className="flex items-start justify-between gap-2">
            <div>
              <SheetTitle className="flex items-center gap-2 text-base font-semibold text-foreground">
                <Sparkles className="size-4 text-accent-text" aria-hidden="true" />
                <span>{t('periodicDigest.drawer-title')}</span>
                {digest && (
                  <Badge variant="outline" className="text-caption">
                    {digest.cadence === 'weekly'
                      ? t('periodicDigest.cadence-weekly')
                      : t('periodicDigest.cadence-daily')}
                  </Badge>
                )}
              </SheetTitle>
              <p className="mt-0.5 text-label-sm text-secondary">
                {digest
                  ? t('periodicDigest.generated-at', {
                      time: formatDate(new Date(digest.generatedAt), language, {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      }),
                    })
                  : t('periodicDigest.drawer-subtitle')}
              </p>
            </div>
          </div>
        </SheetHeader>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {!digest ? (
            <div className="rounded-lg border border-dashed border-subtle bg-sunken px-4 py-8 text-center space-y-3">
              <Sparkles className="mx-auto size-7 text-accent-text" aria-hidden="true" />
              <div className="space-y-1">
                <p className="text-label font-medium text-foreground">
                  {t('periodicDigest.empty-title')}
                </p>
                <p className="text-label-sm text-secondary">
                  {t('periodicDigest.empty-description')}
                </p>
              </div>
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={isGenerating}
                onClick={() => void onRegenerate()}
                className="gap-1.5"
              >
                <RefreshCw className={`size-3.5 ${isGenerating ? 'animate-spin' : ''}`} />
                {isGenerating ? t('periodicDigest.generating') : t('periodicDigest.generate-now')}
              </Button>
            </div>
          ) : (
            <>
              {/* Stats Overview */}
              <div className="grid grid-cols-3 gap-2.5">
                <div className="rounded-lg border border-subtle bg-raised px-3 py-2.5">
                  <div className="text-caption text-tertiary">{t('periodicDigest.stat-repos')}</div>
                  <div className="mt-0.5 text-title-sm font-semibold text-foreground tabular-nums">
                    {digest.stats.repoCount}
                  </div>
                </div>
                <div className="rounded-lg border border-destructive/30 bg-destructive-tint/25 px-3 py-2.5">
                  <div className="text-caption text-destructive">
                    {t('periodicDigest.stat-security')}
                  </div>
                  <div className="mt-0.5 text-title-sm font-semibold text-destructive tabular-nums">
                    {digest.stats.securityFixCount}
                  </div>
                </div>
                <div className="rounded-lg border border-warning/35 bg-warning-tint/25 px-3 py-2.5">
                  <div className="text-caption text-warning-text">
                    {t('periodicDigest.stat-breaking')}
                  </div>
                  <div className="mt-0.5 text-title-sm font-semibold text-warning-text tabular-nums">
                    {digest.stats.breakingChangeCount}
                  </div>
                </div>
              </div>

              {/* Local Fallback Notice */}
              {digest.source === 'local_fallback' && digest.fallbackReason && (
                <div className="flex items-start justify-between gap-3 rounded-lg border border-warning/35 bg-warning-tint/30 px-3 py-2.5 text-caption">
                  <div className="space-y-0.5 text-foreground">
                    <div className="font-medium">
                      {digest.fallbackReason === 'ai_unconfigured'
                        ? t('periodicDigest.fallback-unconfigured-title')
                        : t('periodicDigest.fallback-error-title')}
                    </div>
                    <p className="text-secondary">{t('periodicDigest.fallback-description')}</p>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      onClose();
                      navigateToSettingsTab('ai');
                    }}
                    className="h-7 shrink-0 gap-1 px-2 text-caption"
                  >
                    <Settings className="size-3" aria-hidden="true" />
                    <span>{t('periodicDigest.open-ai-settings')}</span>
                  </Button>
                </div>
              )}

              {/* Quick-jump Risk Entries */}
              {riskEntries.length > 0 && (
                <section className="space-y-2 rounded-lg border border-subtle bg-raised p-3">
                  <h3 className="text-label-sm font-semibold text-foreground">
                    {t('periodicDigest.quick-jump-title')}
                  </h3>
                  <div className="space-y-1.5">
                    {riskEntries.slice(0, 8).map((entry) => (
                      <div
                        key={entry.releaseId}
                        className="flex items-center justify-between gap-2 rounded-md border border-subtle bg-paper px-2.5 py-1.5"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="truncate font-mono text-caption font-medium text-foreground">
                              {entry.repoFullName}
                            </span>
                            <span className="rounded-xs bg-fill-hover px-1.5 py-0.5 font-mono text-caption text-secondary">
                              {entry.tagName}
                            </span>
                            {entry.hasSecurityFix && (
                              <span className="inline-flex items-center gap-0.5 rounded-xs bg-destructive-tint px-1.5 py-0.5 text-caption font-medium text-destructive">
                                <ShieldAlert className="size-3" aria-hidden="true" />
                                {entry.securityIdentifiers[0] || t('releaseRisk.security-fix')}
                              </span>
                            )}
                            {entry.hasBreakingChange && (
                              <span className="inline-flex items-center gap-0.5 rounded-xs bg-warning-tint px-1.5 py-0.5 text-caption font-medium text-warning-text">
                                <AlertTriangle className="size-3" aria-hidden="true" />
                                {t('releaseRisk.breaking-change')}
                              </span>
                            )}
                          </div>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => onJumpToRelease(entry.releaseId)}
                          className="h-6 shrink-0 gap-1 px-2 text-caption"
                        >
                          <span>{t('periodicDigest.locate-card')}</span>
                          <ArrowUpRight className="size-3" aria-hidden="true" />
                        </Button>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* Digest Markdown Body */}
              <section className="rounded-lg border border-subtle bg-raised p-4">
                <div className="prose prose-sm max-w-none dark:prose-invert">
                  <MarkdownRenderer content={digest.markdown} />
                </div>
              </section>
            </>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-subtle bg-raised px-5 py-3">
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isGenerating}
              onClick={() => void onRegenerate()}
              className="gap-1.5"
            >
              <RefreshCw className={`size-3.5 ${isGenerating ? 'animate-spin' : ''}`} />
              {isGenerating ? t('periodicDigest.generating') : t('periodicDigest.regenerate')}
            </Button>
            {digest && hasEnabledWebhooks && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isSendingWebhook || digest.entries.length === 0}
                onClick={() => void onSendWebhook(digest)}
                className="gap-1.5"
              >
                <Send className="size-3.5" aria-hidden="true" />
                {t('periodicDigest.push-webhook')}
              </Button>
            )}
          </div>
          <Button type="button" variant="primary" size="sm" onClick={onClose}>
            {t('releaseMonitor.close')}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
};
