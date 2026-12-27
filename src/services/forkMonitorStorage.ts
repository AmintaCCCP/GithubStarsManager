import type {
  ForkMonitorConfig,
  ForkMonitorIntervalMinutes,
  ForkMonitorQuietHours,
  ForkMonitorStorageSnapshot,
  ForkMonitorSummary,
} from '../types';

const STORAGE_PREFIX = 'gsm:fork-monitor:v1:';
const VALID_INTERVALS: readonly ForkMonitorIntervalMinutes[] = [30, 60, 180, 360];
const TIME_HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export const DEFAULT_FORK_MONITOR_CONFIG: ForkMonitorConfig = {
  enabled: false,
  intervalMinutes: 60,
  desktopNotificationEnabled: true,
  aggregateSummary: true,
  quietHours: {
    enabled: false,
    start: '23:00',
    end: '08:00',
  },
};

const normalizeAccountScope = (accountKey: string | null | undefined): string => {
  const trimmed = typeof accountKey === 'string' ? accountKey.trim().toLowerCase() : '';
  return trimmed || 'default';
};

const getStorageKey = (accountKey: string | null | undefined): string =>
  `${STORAGE_PREFIX}${normalizeAccountScope(accountKey)}`;

const createEmptySnapshot = (): ForkMonitorStorageSnapshot => ({
  config: {
    ...DEFAULT_FORK_MONITOR_CONFIG,
    quietHours: { ...DEFAULT_FORK_MONITOR_CONFIG.quietHours },
  },
  lastSummary: null,
});

const sanitizeTime = (value: unknown, fallback: string): string => {
  if (typeof value === 'string' && TIME_HHMM_RE.test(value.trim())) {
    return value.trim();
  }
  return fallback;
};

export const sanitizeForkMonitorConfig = (raw: unknown): ForkMonitorConfig => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return createEmptySnapshot().config;
  }
  const obj = raw as Record<string, unknown>;
  const intervalRaw = typeof obj.intervalMinutes === 'number' ? obj.intervalMinutes : 60;
  const intervalMinutes: ForkMonitorIntervalMinutes = VALID_INTERVALS.includes(
    intervalRaw as ForkMonitorIntervalMinutes,
  )
    ? (intervalRaw as ForkMonitorIntervalMinutes)
    : 60;
  const quietRaw =
    obj.quietHours && typeof obj.quietHours === 'object' && !Array.isArray(obj.quietHours)
      ? (obj.quietHours as Record<string, unknown>)
      : {};

  return {
    enabled: Boolean(obj.enabled),
    intervalMinutes,
    desktopNotificationEnabled:
      typeof obj.desktopNotificationEnabled === 'boolean' ? obj.desktopNotificationEnabled : true,
    aggregateSummary: typeof obj.aggregateSummary === 'boolean' ? obj.aggregateSummary : true,
    quietHours: {
      enabled: Boolean(quietRaw.enabled),
      start: sanitizeTime(quietRaw.start, '23:00'),
      end: sanitizeTime(quietRaw.end, '08:00'),
    },
  };
};

const sanitizeSummary = (raw: unknown): ForkMonitorSummary | null => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const checkedAt =
    typeof obj.checkedAt === 'string' &&
    obj.checkedAt.trim() &&
    !Number.isNaN(Date.parse(obj.checkedAt))
      ? obj.checkedAt
      : '';
  if (!checkedAt) return null;
  const toCount = (v: unknown) =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
  const newlyDetectedRepos = Array.isArray(obj.newlyDetectedRepos)
    ? obj.newlyDetectedRepos
        .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
        .slice(0, 50)
    : [];
  return {
    checkedAt,
    checkedCount: toCount(obj.checkedCount),
    behindCount: toCount(obj.behindCount),
    divergedCount: toCount(obj.divergedCount),
    failedCount: toCount(obj.failedCount),
    newlyDetectedRepos,
    ...(obj.rateLimited ? { rateLimited: true } : {}),
    ...(typeof obj.error === 'string' && obj.error.trim() ? { error: obj.error.trim() } : {}),
  };
};

export const loadForkMonitorSnapshot = (
  accountKey: string | null | undefined,
): ForkMonitorStorageSnapshot => {
  try {
    if (typeof localStorage === 'undefined') return createEmptySnapshot();
    const raw = localStorage.getItem(getStorageKey(accountKey));
    if (!raw) return createEmptySnapshot();
    const parsed = JSON.parse(raw) as Partial<ForkMonitorStorageSnapshot>;
    return {
      config: sanitizeForkMonitorConfig(parsed.config),
      lastSummary: sanitizeSummary(parsed.lastSummary),
    };
  } catch {
    return createEmptySnapshot();
  }
};

export const saveForkMonitorSnapshot = (
  accountKey: string | null | undefined,
  snapshot: ForkMonitorStorageSnapshot,
): void => {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(getStorageKey(accountKey), JSON.stringify(snapshot));
  } catch {
    // Ignore storage quota errors in restricted environments
  }
};

export const saveForkMonitorConfig = (
  accountKey: string | null | undefined,
  config: ForkMonitorConfig,
): ForkMonitorStorageSnapshot => {
  const current = loadForkMonitorSnapshot(accountKey);
  const next: ForkMonitorStorageSnapshot = {
    ...current,
    config: sanitizeForkMonitorConfig(config),
  };
  saveForkMonitorSnapshot(accountKey, next);
  return next;
};

export const saveForkMonitorSummary = (
  accountKey: string | null | undefined,
  summary: ForkMonitorSummary | null,
): ForkMonitorStorageSnapshot => {
  const current = loadForkMonitorSnapshot(accountKey);
  const next: ForkMonitorStorageSnapshot = {
    ...current,
    lastSummary: sanitizeSummary(summary),
  };
  saveForkMonitorSnapshot(accountKey, next);
  return next;
};

const parseMinutesOfDay = (hhmm: string): number | null => {
  const match = TIME_HHMM_RE.exec(hhmm.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
};

/**
 * Checks whether `now` falls inside the configured quiet hours window.
 * Supports overnight spans such as 23:00 -> 08:00.
 */
export const isWithinQuietHours = (
  quietHours: ForkMonitorQuietHours,
  now: Date = new Date(),
): boolean => {
  if (!quietHours.enabled) return false;
  const start = parseMinutesOfDay(quietHours.start);
  const end = parseMinutesOfDay(quietHours.end);
  if (start === null || end === null || start === end) return false;
  const current = now.getHours() * 60 + now.getMinutes();
  if (start < end) {
    return current >= start && current < end;
  }
  return current >= start || current < end;
};
