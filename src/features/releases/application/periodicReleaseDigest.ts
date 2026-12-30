import type { Release } from '../../../types';
import {
  DEFAULT_PERIODIC_DIGEST_CONFIG,
  type PeriodicDigestCadence,
  type PeriodicDigestConfig,
} from '../../../types/releaseMonitor';
import { extractReleaseRiskSignals, type ReleaseRiskSignals } from './releaseRangeAggregator';

export interface PeriodicDigestEntry {
  releaseId: number;
  repoFullName: string;
  tagName: string;
  releaseName: string;
  publishedAt: string;
  htmlUrl: string;
  hasSecurityFix: boolean;
  hasBreakingChange: boolean;
  cveIds: string[];
  ghsaIds: string[];
  securityIdentifiers: string[];
  securityHighlights: string[];
  breakingHighlights: string[];
  bodyExcerpt: string;
}

export interface PeriodicDigestStats {
  totalReleases: number;
  repoCount: number;
  securityFixCount: number;
  breakingChangeCount: number;
}

export interface PeriodicReleaseDigest {
  id: string;
  cadence: PeriodicDigestCadence;
  generatedAt: string;
  periodStart: string;
  periodEnd: string;
  source: 'ai' | 'local_fallback';
  fallbackReason?: 'ai_unconfigured' | 'ai_error';
  markdown: string;
  stats: PeriodicDigestStats;
  entries: PeriodicDigestEntry[];
  webhookDeliveredAt?: string;
}

export interface LocalDigestLabels {
  securityHeading: string;
  breakingHeading: string;
  generalHeading: string;
  emptyBody: string;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const DIGEST_CONFIG_STORAGE_PREFIX = 'gsm:release-periodic-digest-config:v1:';
const DIGEST_LATEST_STORAGE_PREFIX = 'gsm:release-periodic-digest-latest:v1:';

function normalizeDigestScope(accountKey: string | null | undefined): string {
  const trimmed = typeof accountKey === 'string' ? accountKey.trim() : '';
  return trimmed || 'default';
}

export function loadPeriodicDigestConfig(
  accountKey: string | null | undefined,
): PeriodicDigestConfig {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_PERIODIC_DIGEST_CONFIG };
    const raw = localStorage.getItem(
      `${DIGEST_CONFIG_STORAGE_PREFIX}${normalizeDigestScope(accountKey)}`,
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
        `${DIGEST_CONFIG_STORAGE_PREFIX}${normalizeDigestScope(accountKey)}`,
        JSON.stringify(sanitized),
      );
    }
  } catch {
    // Ignore storage quota errors
  }
  return sanitized;
}

export function loadLatestPeriodicDigest(
  accountKey: string | null | undefined,
): PeriodicReleaseDigest | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(
      `${DIGEST_LATEST_STORAGE_PREFIX}${normalizeDigestScope(accountKey)}`,
    );
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PeriodicReleaseDigest>;
    if (
      !parsed ||
      typeof parsed.id !== 'string' ||
      (parsed.cadence !== 'daily' && parsed.cadence !== 'weekly') ||
      typeof parsed.generatedAt !== 'string' ||
      typeof parsed.markdown !== 'string' ||
      !Array.isArray(parsed.entries) ||
      !parsed.stats ||
      typeof parsed.stats !== 'object' ||
      typeof parsed.stats.totalReleases !== 'number' ||
      typeof parsed.stats.repoCount !== 'number' ||
      typeof parsed.stats.securityFixCount !== 'number' ||
      typeof parsed.stats.breakingChangeCount !== 'number'
    ) {
      return null;
    }
    return parsed as PeriodicReleaseDigest;
  } catch {
    return null;
  }
}

export function saveLatestPeriodicDigest(
  accountKey: string | null | undefined,
  digest: PeriodicReleaseDigest,
): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(
        `${DIGEST_LATEST_STORAGE_PREFIX}${normalizeDigestScope(accountKey)}`,
        JSON.stringify(digest),
      );
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function sanitizePeriodicDigestConfig(raw: unknown): PeriodicDigestConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_PERIODIC_DIGEST_CONFIG };
  }
  const obj = raw as Record<string, unknown>;
  const cadence: PeriodicDigestCadence = obj.cadence === 'weekly' ? 'weekly' : 'daily';
  const timeRaw =
    typeof obj.time === 'string' && /^\d{2}:\d{2}$/.test(obj.time) ? obj.time : '09:00';
  const weekdayRaw =
    typeof obj.weekday === 'number' && Number.isInteger(obj.weekday) ? obj.weekday : 1;
  const weekday = weekdayRaw >= 0 && weekdayRaw <= 6 ? weekdayRaw : 1;
  return {
    enabled: Boolean(obj.enabled),
    cadence,
    time: timeRaw,
    weekday,
    includeUnreadOnly: Boolean(obj.includeUnreadOnly),
    deliverToWebhooks: typeof obj.deliverToWebhooks === 'boolean' ? obj.deliverToWebhooks : true,
    deliverDesktopNotification:
      typeof obj.deliverDesktopNotification === 'boolean' ? obj.deliverDesktopNotification : true,
    ...(typeof obj.lastGeneratedAt === 'string' && obj.lastGeneratedAt
      ? { lastGeneratedAt: obj.lastGeneratedAt }
      : {}),
  };
}

export function buildPeriodicDigestEntries(
  releases: readonly Release[],
  options: {
    cadence: PeriodicDigestCadence;
    includeUnreadOnly?: boolean;
    readReleaseIds?: ReadonlySet<number>;
    now?: Date;
  },
): {
  entries: PeriodicDigestEntry[];
  stats: PeriodicDigestStats;
  periodStart: string;
  periodEnd: string;
} {
  const now = options.now ?? new Date();
  const windowDays = options.cadence === 'weekly' ? 7 : 1;
  const cutoffMs = now.getTime() - windowDays * MS_PER_DAY;
  const periodStart = new Date(cutoffMs).toISOString();
  const periodEnd = now.toISOString();

  const candidates = releases.filter((release) => {
    const publishedMs = Date.parse(release.published_at);
    if (Number.isNaN(publishedMs) || publishedMs < cutoffMs) return false;
    if (options.includeUnreadOnly && options.readReleaseIds?.has(release.id)) return false;
    return true;
  });

  const sorted = [...candidates].sort(
    (a, b) => Date.parse(b.published_at) - Date.parse(a.published_at),
  );

  const repoSet = new Set<string>();
  let securityFixCount = 0;
  let breakingChangeCount = 0;

  const entries: PeriodicDigestEntry[] = sorted.map((release) => {
    const signals: ReleaseRiskSignals = extractReleaseRiskSignals(release);
    repoSet.add(release.repository.full_name.toLowerCase());
    if (signals.hasSecurityFix) securityFixCount += 1;
    if (signals.hasBreakingChange) breakingChangeCount += 1;

    const rawBody = (release.body ?? '').replace(/\r\n/g, '\n').trim();
    const bodyExcerpt = rawBody.length > 360 ? `${rawBody.slice(0, 357)}...` : rawBody;

    return {
      releaseId: release.id,
      repoFullName: release.repository.full_name,
      tagName: release.tag_name,
      releaseName: release.name || release.tag_name,
      publishedAt: release.published_at,
      htmlUrl: release.html_url,
      hasSecurityFix: signals.hasSecurityFix,
      hasBreakingChange: signals.hasBreakingChange,
      cveIds: signals.cveIds,
      ghsaIds: signals.ghsaIds,
      securityIdentifiers: signals.securityIdentifiers,
      securityHighlights: signals.securityItems.slice(0, 3).map((item) => item.text),
      breakingHighlights: signals.breakingChanges.slice(0, 3).map((item) => item.text),
      bodyExcerpt,
    };
  });

  return {
    entries,
    stats: {
      totalReleases: entries.length,
      repoCount: repoSet.size,
      securityFixCount,
      breakingChangeCount,
    },
    periodStart,
    periodEnd,
  };
}

export function buildLocalPeriodicDigestMarkdown(
  entries: readonly PeriodicDigestEntry[],
  labels: LocalDigestLabels,
): string {
  if (entries.length === 0) {
    return labels.emptyBody;
  }

  const securityEntries = entries.filter((entry) => entry.hasSecurityFix);
  const breakingEntries = entries.filter((entry) => entry.hasBreakingChange);
  const generalEntries = entries.filter(
    (entry) => !entry.hasSecurityFix && !entry.hasBreakingChange,
  );

  const sections: string[] = [];

  if (securityEntries.length > 0) {
    const lines = securityEntries.map((entry) => {
      const idSuffix =
        entry.securityIdentifiers.length > 0
          ? ` (${entry.securityIdentifiers.slice(0, 3).join(', ')})`
          : '';
      const highlight = entry.securityHighlights[0]
        ? ` — ${entry.securityHighlights[0].slice(0, 140)}`
        : '';
      return `- **${entry.repoFullName} ${entry.tagName}**${idSuffix}${highlight}`;
    });
    sections.push(`## ${labels.securityHeading}\n${lines.join('\n')}`);
  }

  if (breakingEntries.length > 0) {
    const lines = breakingEntries.map((entry) => {
      const highlight = entry.breakingHighlights[0]
        ? ` — ${entry.breakingHighlights[0].slice(0, 140)}`
        : '';
      return `- **${entry.repoFullName} ${entry.tagName}**${highlight}`;
    });
    sections.push(`## ${labels.breakingHeading}\n${lines.join('\n')}`);
  }

  if (generalEntries.length > 0) {
    const lines = generalEntries.slice(0, 15).map((entry) => {
      const titleSuffix =
        entry.releaseName && entry.releaseName !== entry.tagName ? ` — ${entry.releaseName}` : '';
      return `- **${entry.repoFullName} ${entry.tagName}**${titleSuffix}`;
    });
    if (generalEntries.length > 15) {
      lines.push(`- ... (+${generalEntries.length - 15})`);
    }
    sections.push(`## ${labels.generalHeading}\n${lines.join('\n')}`);
  }

  return sections.join('\n\n');
}

function parseTimeMinutes(hhmm: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

/**
 * Checks whether a periodic digest is due at `now` based on local calendar time
 * and `config.lastGeneratedAt`.
 */
export function isPeriodicDigestDue(config: PeriodicDigestConfig, now: Date = new Date()): boolean {
  if (!config.enabled) return false;
  const targetMinutes = parseTimeMinutes(config.time);
  if (targetMinutes === null) return false;

  const currentMinutes = now.getHours() * 60 + now.getMinutes();
  if (config.cadence === 'weekly' && now.getDay() !== config.weekday) {
    return false;
  }
  if (currentMinutes < targetMinutes) {
    return false;
  }

  if (!config.lastGeneratedAt) return true;
  const lastMs = Date.parse(config.lastGeneratedAt);
  if (Number.isNaN(lastMs)) return true;

  const slotStart = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    Math.floor(targetMinutes / 60),
    targetMinutes % 60,
    0,
    0,
  );
  return lastMs < slotStart.getTime();
}
