import { isSafeSingleSegmentFilename } from '../../../utils/safeFilename';

export interface BackupFileEntryInput {
  filename: string;
  lastModified?: string | null;
  size?: number | null;
}

export interface BackupSnapshot {
  filename: string;
  /** Resolved epoch milliseconds used for sorting and localized formatting, or null if unavailable. */
  timestampMs: number | null;
  /** True when only a calendar date (legacy YYYY-MM-DD filename) is available without time-of-day. */
  isDateOnly: boolean;
  /** File size in bytes, or null when missing or unparseable. */
  size: number | null;
}

const BACKUP_FILE_PREFIX = 'github-stars-backup-';
const ISO_TIMESTAMP_FILENAME_RE =
  /^github-stars-backup-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})(?:\.(\d{1,3}))?Z\.json$/i;
const LEGACY_DATE_FILENAME_RE = /^github-stars-backup-(\d{4})-(\d{2})-(\d{2})\.json$/i;

/**
 * Formats an ASCII-safe UTC ISO timestamped filename for WebDAV backup uploads.
 * Example: `github-stars-backup-2026-12-20T01-30-00Z.json`
 */
export function formatBackupFilename(date: Date = new Date()): string {
  const isoSeconds = date
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z')
    .replace(/:/g, '-');
  return `${BACKUP_FILE_PREFIX}${isoSeconds}.json`;
}

export function isBackupFilename(filename: string): boolean {
  if (!isSafeSingleSegmentFilename(filename)) return false;
  const lower = filename.toLowerCase();
  return lower.startsWith(BACKUP_FILE_PREFIX) && lower.endsWith('.json');
}

function parseIsoFilenameTimestamp(filename: string): number | null {
  const match = ISO_TIMESTAMP_FILENAME_RE.exec(filename);
  if (!match) return null;
  const [, datePart, hoursStr, minutesStr, secondsStr, millisStr] = match;
  const [yearStr, monthStr, dayStr] = datePart.split('-');
  const year = Number.parseInt(yearStr, 10);
  const month = Number.parseInt(monthStr, 10);
  const day = Number.parseInt(dayStr, 10);
  const hours = Number.parseInt(hoursStr, 10);
  const minutes = Number.parseInt(minutesStr, 10);
  const seconds = Number.parseInt(secondsStr, 10);
  const millis = millisStr ? Number.parseInt(millisStr.padEnd(3, '0'), 10) : 0;

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hours > 23 ||
    minutes > 59 ||
    seconds > 59
  ) {
    return null;
  }

  const ms = Date.UTC(year, month - 1, day, hours, minutes, seconds, millis);
  if (Number.isNaN(ms)) return null;
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hours ||
    check.getUTCMinutes() !== minutes ||
    check.getUTCSeconds() !== seconds ||
    check.getUTCMilliseconds() !== millis
  ) {
    return null;
  }
  return ms;
}

function parseLegacyDateFilenameTimestamp(filename: string): number | null {
  const match = LEGACY_DATE_FILENAME_RE.exec(filename);
  if (!match) return null;
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  const ms = Date.UTC(year, month - 1, day);
  if (Number.isNaN(ms)) return null;
  const check = new Date(ms);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return ms;
}

function parseLastModifiedMs(lastModified: string | null | undefined): number | null {
  if (!lastModified) return null;
  const ms = Date.parse(lastModified);
  return Number.isNaN(ms) ? null : ms;
}

function normalizeSize(size: number | null | undefined): number | null {
  if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return null;
  return size;
}

export function toBackupSnapshot(entry: BackupFileEntryInput): BackupSnapshot {
  const isoTimestampMs = parseIsoFilenameTimestamp(entry.filename);
  const lastModifiedMs = parseLastModifiedMs(entry.lastModified);
  const legacyDateMs = parseLegacyDateFilenameTimestamp(entry.filename);

  let timestampMs: number | null = null;
  let isDateOnly = false;

  if (isoTimestampMs !== null) {
    timestampMs = isoTimestampMs;
  } else if (lastModifiedMs !== null) {
    timestampMs = lastModifiedMs;
  } else if (legacyDateMs !== null) {
    timestampMs = legacyDateMs;
    isDateOnly = true;
  }

  return {
    filename: entry.filename,
    timestampMs,
    isDateOnly,
    size: normalizeSize(entry.size),
  };
}

function mergeDuplicateSnapshot(
  existing: BackupSnapshot,
  candidate: BackupSnapshot,
): BackupSnapshot {
  const timestampMs =
    existing.timestampMs !== null && candidate.timestampMs !== null
      ? existing.isDateOnly && !candidate.isDateOnly
        ? candidate.timestampMs
        : existing.timestampMs
      : (existing.timestampMs ?? candidate.timestampMs);
  const isDateOnly =
    timestampMs === null
      ? false
      : existing.timestampMs !== null && !existing.isDateOnly
        ? false
        : candidate.timestampMs !== null && !candidate.isDateOnly
          ? false
          : existing.isDateOnly || candidate.isDateOnly;
  return {
    filename: existing.filename,
    timestampMs,
    isDateOnly,
    size: existing.size ?? candidate.size,
  };
}

/**
 * Filters WebDAV file entries to backup snapshots, deduplicates by filename
 * (preferring non-null timestampMs/size), and sorts them newest first.
 */
export function buildBackupSnapshots(entries: readonly BackupFileEntryInput[]): BackupSnapshot[] {
  const byFilename = new Map<string, BackupSnapshot>();
  for (const entry of entries) {
    if (!isBackupFilename(entry.filename)) continue;
    const snapshot = toBackupSnapshot(entry);
    const existing = byFilename.get(snapshot.filename);
    if (!existing) {
      byFilename.set(snapshot.filename, snapshot);
    } else {
      byFilename.set(snapshot.filename, mergeDuplicateSnapshot(existing, snapshot));
    }
  }

  return Array.from(byFilename.values()).sort((a, b) => {
    if (a.timestampMs !== null && b.timestampMs !== null && a.timestampMs !== b.timestampMs) {
      return b.timestampMs - a.timestampMs;
    }
    if (a.timestampMs !== null && b.timestampMs === null) return -1;
    if (a.timestampMs === null && b.timestampMs !== null) return 1;
    return b.filename.localeCompare(a.filename);
  });
}
