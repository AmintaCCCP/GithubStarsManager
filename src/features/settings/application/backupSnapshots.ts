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
  const isoSeconds = date.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/:/g, '-');
  return `${BACKUP_FILE_PREFIX}${isoSeconds}.json`;
}

export function isBackupFilename(filename: string): boolean {
  const lower = filename.toLowerCase();
  return lower.startsWith(BACKUP_FILE_PREFIX) && lower.endsWith('.json');
}

function parseIsoFilenameTimestamp(filename: string): number | null {
  const match = ISO_TIMESTAMP_FILENAME_RE.exec(filename);
  if (!match) return null;
  const [, datePart, hours, minutes, seconds, millis] = match;
  const iso = `${datePart}T${hours}:${minutes}:${seconds}${millis ? `.${millis}` : ''}Z`;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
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
    check.getUTCFullYear() !== year
    || check.getUTCMonth() !== month - 1
    || check.getUTCDate() !== day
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

/**
 * Filters WebDAV file entries to backup snapshots and sorts them newest first.
 */
export function buildBackupSnapshots(entries: readonly BackupFileEntryInput[]): BackupSnapshot[] {
  return entries
    .filter((entry) => isBackupFilename(entry.filename))
    .map(toBackupSnapshot)
    .sort((a, b) => {
      if (a.timestampMs !== null && b.timestampMs !== null && a.timestampMs !== b.timestampMs) {
        return b.timestampMs - a.timestampMs;
      }
      if (a.timestampMs !== null && b.timestampMs === null) return -1;
      if (a.timestampMs === null && b.timestampMs !== null) return 1;
      return b.filename.localeCompare(a.filename);
    });
}
