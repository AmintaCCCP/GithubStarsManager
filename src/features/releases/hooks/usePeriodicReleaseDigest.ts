import { useCallback, useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useT } from '../../../i18n/useT';
import { useDialog } from '../../../hooks/useDialog';
import { useAppStore } from '../../../store/useAppStore';
import { accountIdKey } from '../../../store/helpers/accountWorkspace';
import { AIService } from '../../../services/aiService';
import {
  buildPeriodicDigestPayload,
  isInQuietHours,
  sendWebhookPayload,
} from '../../../services/releaseWebhookService';
import { logger } from '../../../services/logger';
import type { Release } from '../../../types';
import {
  DEFAULT_PERIODIC_DIGEST_CONFIG,
  type PeriodicDigestConfig,
  type ReleaseMonitorConfig,
} from '../../../types/releaseMonitor';
import {
  buildLocalPeriodicDigestMarkdown,
  buildPeriodicDigestEntries,
  isPeriodicDigestDue,
  sanitizePeriodicDigestConfig,
  type PeriodicReleaseDigest,
} from '../application/periodicReleaseDigest';

const DIGEST_CONFIG_STORAGE_PREFIX = 'gsm:release-periodic-digest-config:v1:';
const DIGEST_LATEST_STORAGE_PREFIX = 'gsm:release-periodic-digest-latest:v1:';

function normalizeScope(accountKey: string | null | undefined): string {
  const trimmed = typeof accountKey === 'string' ? accountKey.trim() : '';
  return trimmed || 'default';
}

export function loadPeriodicDigestConfig(
  accountKey: string | null | undefined,
): PeriodicDigestConfig {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_PERIODIC_DIGEST_CONFIG };
    const raw = localStorage.getItem(
      `${DIGEST_CONFIG_STORAGE_PREFIX}${normalizeScope(accountKey)}`,
    );
    if (!raw) return { ...DEFAULT_PERIODIC_DIGEST_CONFIG };
    return sanitizePeriodicDigestConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_PERIODIC_DIGEST_CONFIG };
  }
}

export function savePeriodicDigestConfig(
  accountKey: string | null | undefined,
  config: PeriodicDigestConfig,
): PeriodicDigestConfig {
  const sanitized = sanitizePeriodicDigestConfig(config);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(
        `${DIGEST_CONFIG_STORAGE_PREFIX}${normalizeScope(accountKey)}`,
        JSON.stringify(sanitized),
      );
    }
  } catch {
    // Ignore storage quota errors
  }
  return sanitized;
}

function loadLatestPeriodicDigest(
  accountKey: string | null | undefined,
): PeriodicReleaseDigest | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(
      `${DIGEST_LATEST_STORAGE_PREFIX}${normalizeScope(accountKey)}`,
    );
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PeriodicReleaseDigest>;
    if (!parsed || typeof parsed.markdown !== 'string' || !parsed.stats) return null;
    return parsed as PeriodicReleaseDigest;
  } catch {
    return null;
  }
}

function saveLatestPeriodicDigest(
  accountKey: string | null | undefined,
  digest: PeriodicReleaseDigest,
): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(
        `${DIGEST_LATEST_STORAGE_PREFIX}${normalizeScope(accountKey)}`,
        JSON.stringify(digest),
      );
    }
  } catch {
    // Ignore storage quota errors
  }
}

interface UsePeriodicReleaseDigestParams {
  releases: Release[];
  readReleases: Set<number>;
  monitorConfig: ReleaseMonitorConfig;
  onSaveMonitorConfig: (nextConfig: ReleaseMonitorConfig) => void;
  toast?: (message: string, type?: 'success' | 'error' | 'warning' | 'info') => void;
}

export function usePeriodicReleaseDigest({
  releases,
  readReleases,
  monitorConfig,
  onSaveMonitorConfig,
  toast: toastProp,
}: UsePeriodicReleaseDigestParams) {
  const t = useT('releases');
  const { toast: dialogToast } = useDialog();
  const toast = toastProp ?? dialogToast;
  const { user, language, aiConfigs, activeAIConfig } = useAppStore(
    useShallow((state) => ({
      user: state.user,
      language: state.language,
      aiConfigs: state.aiConfigs,
      activeAIConfig: state.activeAIConfig,
    })),
  );

  const currentAccountId = accountIdKey(user);
  const [latestDigest, setLatestDigest] = useState<PeriodicReleaseDigest | null>(() =>
    loadLatestPeriodicDigest(currentAccountId),
  );
  const [isGenerating, setIsGenerating] = useState(false);
  const [isSendingWebhook, setIsSendingWebhook] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const runningScheduleRef = useRef(false);

  useEffect(() => {
    setLatestDigest(loadLatestPeriodicDigest(currentAccountId));
  }, [currentAccountId]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const digestConfig = sanitizePeriodicDigestConfig(monitorConfig.periodicDigest);

  const dispatchDigestToWebhooks = useCallback(
    async (digest: PeriodicReleaseDigest, options?: { silent?: boolean }) => {
      const enabledChannels = monitorConfig.webhooks.filter((ch) => ch.enabled && ch.url.trim());
      if (enabledChannels.length === 0) {
        if (!options?.silent) {
          toast(t('periodicDigest.no-enabled-webhooks'), 'warning');
        }
        return false;
      }
      if (isInQuietHours(monitorConfig.quietHours)) {
        if (!options?.silent) {
          toast(t('periodicDigest.skipped-quiet-hours'), 'info');
        }
        return false;
      }

      setIsSendingWebhook(true);
      try {
        const payload = buildPeriodicDigestPayload(digest);
        const electronBridge = (
          window as unknown as {
            electronAPI?: {
              releaseMonitor?: {
                resendWebhook?: (
                  channel: ReleaseMonitorConfig['webhooks'][number],
                  p: typeof payload,
                ) => Promise<{ ok: boolean; message: string }>;
              };
            };
          }
        ).electronAPI?.releaseMonitor;

        let sentCount = 0;
        for (const channel of enabledChannels) {
          const result = electronBridge?.resendWebhook
            ? await electronBridge.resendWebhook(channel, payload)
            : await sendWebhookPayload(channel, payload);
          if (result.ok) {
            sentCount += 1;
          }
        }

        if (sentCount > 0) {
          const deliveredAt = new Date().toISOString();
          const updated: PeriodicReleaseDigest = {
            ...digest,
            webhookDeliveredAt: deliveredAt,
          };
          setLatestDigest(updated);
          saveLatestPeriodicDigest(currentAccountId, updated);
          if (!options?.silent) {
            toast(t('periodicDigest.webhook-sent', { count: sentCount }), 'success');
          }
          return true;
        }
        if (!options?.silent) {
          toast(t('periodicDigest.webhook-failed'), 'error');
        }
        return false;
      } finally {
        setIsSendingWebhook(false);
      }
    },
    [currentAccountId, monitorConfig.quietHours, monitorConfig.webhooks, t, toast],
  );

  const generateDigest = useCallback(
    async (options?: {
      configOverride?: PeriodicDigestConfig;
      deliverNotifications?: boolean;
      silent?: boolean;
    }): Promise<PeriodicReleaseDigest | null> => {
      const effectiveConfig = sanitizePeriodicDigestConfig(
        options?.configOverride ?? monitorConfig.periodicDigest,
      );
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setIsGenerating(true);

      try {
        const now = new Date();
        const { entries, stats, periodStart, periodEnd } = buildPeriodicDigestEntries(releases, {
          cadence: effectiveConfig.cadence,
          includeUnreadOnly: effectiveConfig.includeUnreadOnly,
          readReleaseIds: readReleases,
          now,
        });

        const localLabels = {
          securityHeading: t('periodicDigest.section-security'),
          breakingHeading: t('periodicDigest.section-breaking'),
          generalHeading: t('periodicDigest.section-general'),
          emptyBody: t('periodicDigest.empty-period'),
        };

        const activeAi = aiConfigs.find((cfg) => cfg.id === activeAIConfig) ?? aiConfigs[0] ?? null;
        const hasUsableAi = Boolean(
          activeAi && (activeAi.apiKey?.trim() || activeAi.baseUrl?.trim()),
        );

        let markdown = '';
        let source: 'ai' | 'local_fallback' = 'local_fallback';
        let fallbackReason: 'ai_unconfigured' | 'ai_error' | undefined;

        if (entries.length === 0) {
          markdown = localLabels.emptyBody;
          source = 'local_fallback';
        } else if (!hasUsableAi || !activeAi) {
          markdown = buildLocalPeriodicDigestMarkdown(entries, localLabels);
          source = 'local_fallback';
          fallbackReason = 'ai_unconfigured';
        } else {
          try {
            const aiService = new AIService(activeAi, language);
            markdown = await aiService.analyzePeriodicReleaseDigest(
              entries,
              {
                cadence: effectiveConfig.cadence,
                periodStart,
                periodEnd,
                ...stats,
              },
              controller.signal,
            );
            source = 'ai';
          } catch (err) {
            if (controller.signal.aborted) return null;
            logger.warn(
              'periodicDigest',
              'AI periodic digest failed, falling back to local summary',
              err,
            );
            markdown = buildLocalPeriodicDigestMarkdown(entries, localLabels);
            source = 'local_fallback';
            fallbackReason = 'ai_error';
          }
        }

        const generatedAt = now.toISOString();
        const digest: PeriodicReleaseDigest = {
          id: `digest_${now.getTime()}`,
          cadence: effectiveConfig.cadence,
          generatedAt,
          periodStart,
          periodEnd,
          source,
          fallbackReason,
          markdown,
          stats,
          entries,
        };

        setLatestDigest(digest);
        saveLatestPeriodicDigest(currentAccountId, digest);

        const nextDigestConfig: PeriodicDigestConfig = {
          ...effectiveConfig,
          lastGeneratedAt: generatedAt,
        };
        savePeriodicDigestConfig(currentAccountId, nextDigestConfig);
        if (options?.deliverNotifications) {
          onSaveMonitorConfig({
            ...monitorConfig,
            periodicDigest: nextDigestConfig,
          });
        }

        if (options?.deliverNotifications && entries.length > 0) {
          if (effectiveConfig.deliverToWebhooks) {
            await dispatchDigestToWebhooks(digest, { silent: true });
          }
          if (
            effectiveConfig.deliverDesktopNotification &&
            !isInQuietHours(monitorConfig.quietHours) &&
            typeof Notification !== 'undefined' &&
            Notification.permission === 'granted'
          ) {
            try {
              new Notification(t('periodicDigest.desktop-notification-title'), {
                body: t('periodicDigest.desktop-notification-body', {
                  total: stats.totalReleases,
                  security: stats.securityFixCount,
                  breaking: stats.breakingChangeCount,
                }),
              });
            } catch {
              // Ignore desktop notification errors in restricted environments
            }
          }
        }

        if (!options?.silent) {
          toast(
            source === 'ai'
              ? t('periodicDigest.generated-ai')
              : t('periodicDigest.generated-local'),
            'success',
          );
        }

        return digest;
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
        }
        setIsGenerating(false);
      }
    },
    [
      activeAIConfig,
      aiConfigs,
      currentAccountId,
      dispatchDigestToWebhooks,
      language,
      monitorConfig,
      onSaveMonitorConfig,
      readReleases,
      releases,
      t,
      toast,
    ],
  );

  // Periodic schedule check (every 60s)
  useEffect(() => {
    if (!digestConfig.enabled) return;
    const checkSchedule = () => {
      if (runningScheduleRef.current || isGenerating) return;
      if (!isPeriodicDigestDue(digestConfig, new Date())) return;
      runningScheduleRef.current = true;
      void generateDigest({ deliverNotifications: true, silent: true }).finally(() => {
        runningScheduleRef.current = false;
      });
    };
    checkSchedule();
    const timer = window.setInterval(checkSchedule, 60_000);
    return () => window.clearInterval(timer);
  }, [digestConfig, generateDigest, isGenerating]);

  return {
    latestDigest,
    isGenerating,
    isSendingWebhook,
    generateDigest,
    dispatchDigestToWebhooks,
  };
}
