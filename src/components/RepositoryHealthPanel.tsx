import React, { useMemo, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import {
  TriangleAlert,
  Archive,
  Ban,
  CircleAlert,
  PackageOpen,
  RefreshCw,
  Settings,
  ShieldAlert,
  ShieldCheck,
  ExternalLink,
  ChevronDown,
  ChevronUp,
  Scale,
  GitBranch,
} from 'lucide-react';
import type { AdoptionStatus, Release, Repository } from '../types';
import type {
  LicenseComplianceCategory,
  RepositoryHealthEnrichment,
  RepositoryHealthFact,
  RepositoryHealthFactId,
  RepositoryHealthGroup,
  RepositoryHealthSignalId,
  RepositoryLicenseChange,
  SecurityAdvisorySeverity,
  VersionEvolutionSinceStar,
} from '../types/health';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { LiveStatusRegion } from './ui/live-status-region';
import { formatNumber, getDateFnsLocale } from '../i18n/format';
import { useT, type TranslateFn } from '../i18n/useT';
import type { AppLanguage } from '../i18n/languages';
import type { UserFacingErrorDetail } from '../utils/userFacingError';
import {
  deriveRepositoryHealthSnapshot,
  groupRepositoryHealthFacts,
  NO_RECENT_ACTIVITY_DAYS,
} from '../utils/repositoryHealth';
import { AdoptionStatusPill } from './AdoptionStatusPill';
import { RepositoryCommitSparkline } from './RepositoryCommitSparkline';

/**
 * Repository Health 事实面板。
 *
 * 只展示客观事实与保守观测，**不展示任何健康总分或「健康 / 不健康」结论**——
 * 主观评分属于插件（见 docs/plans/2026-09-17-product-roadmap.md §4.3）。
 * 因此这里刻意不做颜色化的「好 / 坏」判定，未知事实显示为「未知」而不是猜测。
 */
export interface RepositoryHealthPanelProps {
  repository: Repository;
  /** 该仓库的本地 Release；用于推导 Release 相关事实，缺失时对应事实为未知。 */
  releases?: Release[];
  /** 仅用于 date-fns 的本地化；界面文案一律走 i18n key。 */
  language: AppLanguage;
  /** 可选按需联网补全数据（缺失时保持离线纯函数行为，未补全事实显示为「未知」）。 */
  enrichment?: RepositoryHealthEnrichment;
  /** 补全请求加载状态。 */
  isEnrichmentLoading?: boolean;
  /** 补全请求结构化错误详情（断网/鉴权失败/限流等）。 */
  enrichmentError?: UserFacingErrorDetail | null;
  /** 手动刷新补全回调。 */
  onRefreshEnrichment?: () => void;
  /** 跳转设置页（如令牌失效时）回调。 */
  onOpenSettings?: () => void;
  /** 跨同步检测到的本地许可证变更记录。 */
  licenseChange?: RepositoryLicenseChange | null;
  /** 星标后的版本演进摘要（纯函数离线推导）。 */
  versionEvolution?: VersionEvolutionSinceStar | null;
  /** 采用状态快捷切换回调（提供时可交互切换，否则以只读胶囊展示当前状态）。 */
  onAdoptionStatusChange?: (status: AdoptionStatus) => void;
}

/** 分组标题的 i18n key。 */
const GROUP_KEYS: Record<RepositoryHealthGroup, string> = {
  activity: 'repositoryHealthPanel.activity',
  maintenance: 'repositoryHealthPanel.maintenance',
  community: 'repositoryHealthPanel.community',
  maturity: 'repositoryHealthPanel.maturity',
};

/** 事实标签的 i18n key。 */
const FACT_KEYS: Record<RepositoryHealthFactId, string> = {
  pushedAt: 'repositoryHealthPanel.last-push',
  latestCommitAt: 'repositoryHealthPanel.latest-commit',
  recentCommitCount: 'repositoryHealthPanel.recent-commits',
  hasReleases: 'repositoryHealthPanel.has-releases',
  latestReleaseAt: 'repositoryHealthPanel.latest-release',
  archived: 'repositoryHealthPanel.archived',
  disabled: 'repositoryHealthPanel.disabled',
  fork: 'repositoryHealthPanel.fork',
  template: 'repositoryHealthPanel.template',
  license: 'repositoryHealthPanel.license',
  hasSecurityPolicy: 'repositoryHealthPanel.security-policy',
  hasCI: 'repositoryHealthPanel.ci-github-actions',
  hasReadme: 'repositoryHealthPanel.readme',
  hasDocs: 'repositoryHealthPanel.docs',
  stars: 'repositoryHealthPanel.stars',
  forks: 'repositoryHealthPanel.forks',
  openIssues: 'repositoryHealthPanel.open-issues',
  closedIssues: 'repositoryHealthPanel.closed-issues',
  contributors: 'repositoryHealthPanel.contributors',
  createdAt: 'repositoryHealthPanel.created',
  ageDays: 'repositoryHealthPanel.repository-age',
  releaseCount: 'repositoryHealthPanel.releases',
  releasesPerYear: 'repositoryHealthPanel.release-frequency',
  latestStableVersion: 'repositoryHealthPanel.latest-stable-version',
};

const SIGNAL_KEYS: Record<RepositoryHealthSignalId, string> = {
  archived: 'repositoryHealthPanel.archived',
  disabled: 'repositoryHealthPanel.disabled',
  'no-releases': 'repositoryHealthPanel.no-releases',
  'no-recent-activity': 'repositoryHealthPanel.no-pushes-in-12-months',
};

const SIGNAL_ICONS: Record<
  RepositoryHealthSignalId,
  React.ComponentType<{ className?: string }>
> = {
  archived: Archive,
  disabled: Ban,
  'no-releases': PackageOpen,
  'no-recent-activity': TriangleAlert,
};

const LICENSE_CATEGORY_KEYS: Record<LicenseComplianceCategory, string> = {
  permissive: 'repositoryHealthPanel.license-category-permissive',
  'weak-copyleft': 'repositoryHealthPanel.license-category-weak-copyleft',
  'strong-copyleft': 'repositoryHealthPanel.license-category-strong-copyleft',
  'unknown-or-custom': 'repositoryHealthPanel.license-category-unknown-or-custom',
};

const SEVERITY_KEYS: Record<SecurityAdvisorySeverity, string> = {
  critical: 'repositoryHealthPanel.severity-critical',
  high: 'repositoryHealthPanel.severity-high',
  medium: 'repositoryHealthPanel.severity-medium',
  low: 'repositoryHealthPanel.severity-low',
  unknown: 'repositoryHealthPanel.severity-unknown',
};

const SEVERITY_BADGE_CLASSES: Record<SecurityAdvisorySeverity, string> = {
  critical: 'bg-destructive-tint text-destructive border-destructive/40',
  high: 'bg-amber-50 text-amber-800 border-amber-300/70 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-500/40',
  medium:
    'bg-sky-50 text-sky-800 border-sky-300/70 dark:bg-sky-950/50 dark:text-sky-300 dark:border-sky-500/40',
  low: 'bg-sunken text-secondary border-subtle',
  unknown: 'bg-sunken text-tertiary border-subtle',
};

const SEVERITY_ORDER: readonly SecurityAdvisorySeverity[] = ['critical', 'high', 'medium', 'low'];

function formatCount(value: number, language: AppLanguage): string {
  return Number.isFinite(value) ? formatNumber(value, language) : '—';
}

function formatAbsoluteDate(value: string): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return value;
  return new Date(timestamp).toISOString().slice(0, 10);
}

function formatFactValue(
  fact: RepositoryHealthFact,
  t: TranslateFn,
  language: AppLanguage,
): { text: string; title?: string; muted: boolean } {
  const unknown = { text: t('repositoryHealthPanel.unknown'), muted: true };

  if (fact.value === undefined) return unknown;

  switch (fact.kind) {
    case 'boolean':
      if (fact.value === null) return { text: t('repositoryHealthPanel.none'), muted: true };
      return fact.value
        ? { text: t('repositoryHealthPanel.yes'), muted: false }
        : { text: t('repositoryHealthPanel.no'), muted: true };
    case 'count':
      if (fact.value === null) return { text: '—', muted: true };
      if (fact.id === 'releasesPerYear') {
        return {
          text: t('repositoryHealthPanel.v1-year', {
            v1: formatCount(fact.value as number, language),
          }),
          muted: false,
        };
      }
      return { text: formatCount(fact.value as number, language), muted: false };
    case 'duration': {
      if (fact.value === null) return { text: '—', muted: true };
      const days = fact.value as number;
      const years = Math.round((days / 365.25) * 10) / 10;
      return {
        text: t('repositoryHealthPanel.v1-days-years-years', {
          v1: formatCount(days, language),
          years: years,
        }),
        muted: false,
      };
    }
    case 'date': {
      if (fact.value === null) return { text: t('repositoryHealthPanel.none'), muted: true };
      const raw = String(fact.value);
      const timestamp = Date.parse(raw);
      if (!Number.isFinite(timestamp)) return { text: raw, muted: false };
      return {
        text: formatDistanceToNow(timestamp, {
          addSuffix: true,
          locale: getDateFnsLocale(language),
        }),
        title: formatAbsoluteDate(raw),
        muted: false,
      };
    }
    case 'text':
    default:
      if (fact.value === null) return { text: t('repositoryHealthPanel.none'), muted: true };
      return { text: String(fact.value), muted: false };
  }
}

export const RepositoryHealthPanel: React.FC<RepositoryHealthPanelProps> = ({
  repository,
  releases,
  language,
  enrichment,
  isEnrichmentLoading = false,
  enrichmentError,
  onRefreshEnrichment,
  onOpenSettings,
  licenseChange,
  versionEvolution,
  onAdoptionStatusChange,
}) => {
  const t = useT('repositories');
  const [showAllAdvisories, setShowAllAdvisories] = useState(false);

  const groups = useMemo(() => {
    const snapshot = deriveRepositoryHealthSnapshot(repository, releases, enrichment);
    return { snapshot, views: groupRepositoryHealthFacts(snapshot) };
  }, [enrichment, releases, repository]);

  const { snapshot, views } = groups;
  const title = t('repositoryHealthPanel.repository-health-facts');

  const advisoryCounts = useMemo(() => {
    const list = snapshot.securityAdvisories;
    if (!Array.isArray(list)) return null;
    const counts: Record<SecurityAdvisorySeverity, number> = {
      critical: 0,
      high: 0,
      medium: 0,
      low: 0,
      unknown: 0,
    };
    for (const item of list) {
      counts[item.severity] = (counts[item.severity] ?? 0) + 1;
    }
    return counts;
  }, [snapshot.securityAdvisories]);

  const visibleAdvisories = useMemo(() => {
    if (!Array.isArray(snapshot.securityAdvisories)) return [];
    return showAllAdvisories
      ? snapshot.securityAdvisories
      : snapshot.securityAdvisories.slice(0, 3);
  }, [showAllAdvisories, snapshot.securityAdvisories]);

  const showInUseStaleNotice =
    repository.adoption_status === 'in_use' &&
    snapshot.daysSinceLastPush !== null &&
    snapshot.daysSinceLastPush >= NO_RECENT_ACTIVITY_DAYS;

  const enrichmentStatusText = isEnrichmentLoading
    ? t('repositoryHealthPanel.enrichment-loading')
    : enrichmentError
      ? enrichment?.fetchedAt
        ? t('repositoryHealthPanel.enrichment-refresh-failed-with-time', {
            time: formatAbsoluteDate(enrichment.fetchedAt),
          })
        : t('repositoryHealthPanel.enrichment-failed')
      : enrichment?.fetchedAt
        ? t('repositoryHealthPanel.enrichment-updated-at', {
            time: formatAbsoluteDate(enrichment.fetchedAt),
          })
        : t('repositoryHealthPanel.enrichment-offline-hint');

  return (
    <section
      className="space-y-3 rounded-lg border border-subtle bg-raised p-3 shadow-elev-0"
      aria-label={title}
      data-testid="repository-health-panel"
    >
      <LiveStatusRegion message={onRefreshEnrichment ? enrichmentStatusText : ''} silentOnMount />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          <span className="text-label-sm font-medium text-foreground">{title}</span>
          {snapshot.signals.map((signal) => {
            const Icon = SIGNAL_ICONS[signal.id];
            return (
              <Badge
                key={signal.id}
                variant="secondary"
                className="h-5 gap-1 rounded-xs bg-fill-hover px-1.5 text-caption font-normal text-secondary"
              >
                <Icon className="size-3 text-tertiary" aria-hidden="true" />
                {t(SIGNAL_KEYS[signal.id])}
              </Badge>
            );
          })}
        </div>
        {onRefreshEnrichment && (
          <div className="flex shrink-0 items-center gap-2">
            <span
              className={`text-caption ${enrichmentError && !isEnrichmentLoading ? 'text-destructive' : 'text-tertiary'}`}
              data-testid="health-panel-enrichment-status"
            >
              {enrichmentStatusText}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={isEnrichmentLoading}
              onClick={onRefreshEnrichment}
              data-testid="health-panel-refresh-enrichment"
              className="h-6 gap-1 px-2 text-caption text-secondary hover:text-foreground"
            >
              <RefreshCw
                className={`size-3 ${isEnrichmentLoading ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>{t('repositoryHealthPanel.refresh-enrichment')}</span>
            </Button>
          </div>
        )}
      </div>

      {!isEnrichmentLoading && enrichmentError && (
        <div
          role="alert"
          data-testid="health-panel-enrichment-error"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive-tint/60 px-2.5 py-2 text-caption text-destructive"
        >
          <div className="flex min-w-0 flex-1 items-start gap-1.5">
            <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span className="wrap-break-word">{enrichmentError.message}</span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {enrichmentError.recoveryAction === 'open-settings' && onOpenSettings && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onOpenSettings}
                data-testid="health-panel-open-settings"
                className="h-6 gap-1 border-destructive/30 bg-raised px-2 text-caption text-foreground hover:bg-fill-hover"
              >
                <Settings className="size-3" aria-hidden="true" />
                <span>{t('repositoryHealthPanel.open-settings')}</span>
              </Button>
            )}
            {onRefreshEnrichment && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onRefreshEnrichment}
                data-testid="health-panel-retry-enrichment"
                className="h-6 gap-1 border-destructive/30 bg-raised px-2 text-caption text-foreground hover:bg-fill-hover"
              >
                <RefreshCw className="size-3" aria-hidden="true" />
                <span>{t('repositoryHealthPanel.retry-enrichment')}</span>
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Adoption status quick switch */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-subtle bg-sunken/50 px-2.5 py-1.5 text-caption"
        data-testid="health-panel-adoption-status"
      >
        <span className="text-secondary">{t('adoption.filter-heading')}</span>
        <AdoptionStatusPill
          status={repository.adoption_status}
          onChange={onAdoptionStatusChange ?? (() => undefined)}
          disabled={!onAdoptionStatusChange}
          size="sm"
          align="end"
        />
      </div>

      {licenseChange && (
        <div
          className="flex items-start gap-2 rounded-md border border-amber-300/70 bg-amber-50/70 px-2.5 py-2 text-caption text-amber-900 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-200"
          data-testid="health-panel-license-change"
        >
          <Scale className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <span className="font-medium">
              {t('repositoryHealthPanel.license-change-notice', {
                previous: licenseChange.previousLicense,
                current: licenseChange.currentLicense,
                date: formatAbsoluteDate(licenseChange.detectedAt),
              })}
            </span>
          </div>
        </div>
      )}

      {versionEvolution && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-subtle bg-sunken/50 px-2.5 py-1.5 text-caption"
          data-testid="health-panel-version-evolution"
        >
          <span className="flex items-center gap-1.5 text-secondary">
            <GitBranch className="size-3.5 text-tertiary" aria-hidden="true" />
            <span>{t('repositoryHealthPanel.version-evolution-label')}</span>
          </span>
          <span className="font-mono text-foreground tabular-nums">
            {versionEvolution.baselineVersion && versionEvolution.latestVersion
              ? `${versionEvolution.baselineVersion} → ${versionEvolution.latestVersion}`
              : (versionEvolution.baselineVersion ?? versionEvolution.latestVersion ?? '—')}
            {versionEvolution.releasesSinceStarCount > 0
              ? ` · ${t('versionEvolution.plus-releases', {
                  count: versionEvolution.releasesSinceStarCount,
                })}`
              : ''}
          </span>
        </div>
      )}

      {showInUseStaleNotice && (
        <p
          className="rounded-md border border-subtle bg-sunken/50 px-2.5 py-1.5 text-caption text-secondary"
          data-testid="health-panel-in-use-stale-notice"
        >
          {t('repositoryHealthPanel.in-use-no-recent-push-notice')}
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        {views.map(({ group, facts }) => (
          <div key={group}>
            <p className="mb-1 text-label-sm font-medium text-tertiary">{t(GROUP_KEYS[group])}</p>
            <dl className="space-y-0.5">
              {facts.map((fact) => {
                const formatted = formatFactValue(fact, t, language);
                const showLicenseCategory =
                  fact.id === 'license' &&
                  snapshot.licenseCategory !== undefined &&
                  fact.value !== undefined;
                return (
                  <div
                    key={fact.id}
                    className="flex items-baseline justify-between gap-2 text-label-sm"
                  >
                    <dt className="truncate text-secondary">{t(FACT_KEYS[fact.id])}</dt>
                    <dd
                      className={`shrink-0 text-right tabular-nums ${formatted.muted ? 'text-tertiary' : 'text-foreground'}`}
                      title={formatted.title}
                    >
                      {showLicenseCategory && snapshot.licenseCategory ? (
                        <span className="inline-flex items-center gap-1.5">
                          <span className="rounded-xs border border-subtle bg-sunken px-1 py-0.2 text-[10px] font-normal text-secondary">
                            {t(LICENSE_CATEGORY_KEYS[snapshot.licenseCategory])}
                          </span>
                          <span>{formatted.text}</span>
                        </span>
                      ) : (
                        formatted.text
                      )}
                    </dd>
                  </div>
                );
              })}
            </dl>
          </div>
        ))}
      </div>

      {/* Security Advisories (GHSA / CVE) */}
      <div
        className="rounded-md border border-subtle bg-sunken/40 p-2.5"
        data-testid="health-panel-security-advisories"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-caption font-medium text-secondary">
            {Array.isArray(snapshot.securityAdvisories) &&
            snapshot.securityAdvisories.length > 0 ? (
              <ShieldAlert
                className="size-3.5 text-amber-600 dark:text-amber-400"
                aria-hidden="true"
              />
            ) : (
              <ShieldCheck className="size-3.5 text-tertiary" aria-hidden="true" />
            )}
            <span>{t('repositoryHealthPanel.security-advisories-title')}</span>
          </span>
          {Array.isArray(snapshot.securityAdvisories) && advisoryCounts ? (
            <div className="flex flex-wrap items-center gap-1 text-[11px] tabular-nums">
              <span className="text-tertiary">
                {t('repositoryHealthPanel.advisories-total', {
                  count: formatCount(snapshot.securityAdvisories.length, language),
                })}
              </span>
              {SEVERITY_ORDER.filter((sev) => advisoryCounts[sev] > 0).map((sev) => (
                <span
                  key={sev}
                  className={`rounded-xs border px-1.5 py-0.2 ${SEVERITY_BADGE_CLASSES[sev]}`}
                >
                  {t(SEVERITY_KEYS[sev])} {formatCount(advisoryCounts[sev], language)}
                </span>
              ))}
            </div>
          ) : (
            <span className="text-caption text-tertiary">{t('repositoryHealthPanel.unknown')}</span>
          )}
        </div>

        {Array.isArray(snapshot.securityAdvisories) && snapshot.securityAdvisories.length === 0 && (
          <p className="mt-1.5 text-caption text-tertiary">
            {t('repositoryHealthPanel.no-public-security-advisories')}
          </p>
        )}

        {visibleAdvisories.length > 0 && (
          <ul className="mt-2 space-y-1.5">
            {visibleAdvisories.map((advisory) => (
              <li
                key={advisory.ghsaId}
                className="flex items-start justify-between gap-2 rounded-sm border border-subtle bg-raised px-2 py-1.5 text-caption"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`rounded-xs border px-1 py-0.2 text-[10px] font-medium ${SEVERITY_BADGE_CLASSES[advisory.severity]}`}
                    >
                      {t(SEVERITY_KEYS[advisory.severity])}
                    </span>
                    <span className="font-mono text-[11px] text-foreground">
                      {advisory.cveId ?? advisory.ghsaId}
                    </span>
                    {advisory.publishedAt && (
                      <span className="text-[11px] text-tertiary tabular-nums">
                        {formatAbsoluteDate(advisory.publishedAt)}
                      </span>
                    )}
                  </div>
                  {advisory.summary && (
                    <p className="mt-0.5 line-clamp-1 text-secondary" title={advisory.summary}>
                      {advisory.summary}
                    </p>
                  )}
                </div>
                <a
                  href={advisory.htmlUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={t('repositoryHealthPanel.open-advisory-aria', {
                    id: advisory.ghsaId,
                  })}
                  className="mt-0.5 shrink-0 text-tertiary transition-colors hover:text-foreground"
                >
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                </a>
              </li>
            ))}
          </ul>
        )}

        {Array.isArray(snapshot.securityAdvisories) && snapshot.securityAdvisories.length > 3 && (
          <button
            type="button"
            onClick={() => setShowAllAdvisories((prev) => !prev)}
            className="mt-1.5 inline-flex items-center gap-1 text-caption text-accent-text hover:underline"
          >
            {showAllAdvisories ? (
              <>
                <ChevronUp className="size-3" aria-hidden="true" />
                <span>{t('repositoryHealthPanel.collapse-advisories')}</span>
              </>
            ) : (
              <>
                <ChevronDown className="size-3" aria-hidden="true" />
                <span>
                  {t('repositoryHealthPanel.show-all-advisories', {
                    count: snapshot.securityAdvisories.length,
                  })}
                </span>
              </>
            )}
          </button>
        )}
      </div>

      {/* 52-week Commit Activity Sparkline */}
      <RepositoryCommitSparkline
        weeks={snapshot.commitActivity52w}
        status={snapshot.commitActivityStatus}
        language={language}
        isLoading={isEnrichmentLoading}
      />

      <p className="text-caption text-tertiary">
        {t('repositoryHealthPanel.these-are-objective-facts-with-no-overall-score')}
      </p>
    </section>
  );
};

export default RepositoryHealthPanel;
