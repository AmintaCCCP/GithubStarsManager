import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { Request, Response } from 'express';
import { invalidateProxyConfigCache } from './proxyConfigCache.js';

export const SYNC_SLICES = [
  'repos',
  'releases',
  'ai',
  'webdav',
  'embedding',
  'vectorSearch',
  'settings',
] as const;

export type SyncSlice = (typeof SYNC_SLICES)[number];
export type SyncRevisions = Record<SyncSlice, number>;

export function getSyncRevisions(db: Database.Database): SyncRevisions {
  const revisions: SyncRevisions = {
    repos: 0,
    releases: 0,
    ai: 0,
    webdav: 0,
    embedding: 0,
    vectorSearch: 0,
    settings: 0,
  };
  const rows = db.prepare('SELECT slice, revision FROM sync_revisions').all() as Array<{
    slice: string;
    revision: number;
  }>;

  for (const row of rows) {
    if (row.slice in revisions && typeof row.revision === 'number') {
      revisions[row.slice as SyncSlice] = row.revision;
    }
  }
  return revisions;
}

export function getSliceRevision(db: Database.Database, slice: SyncSlice): number | null {
  try {
    const row = db.prepare('SELECT revision FROM sync_revisions WHERE slice = ?').get(slice) as
      { revision?: unknown } | undefined;
    if (row && typeof row.revision === 'number') {
      return row.revision;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Increments sync_revisions once per distinct slice inside the caller's active
 * SQLite transaction. Callers should only invoke this when at least one row
 * was actually written so no-op updates never invalidate client ETags.
 */
export function bumpSyncRevisions(
  db: Database.Database,
  slices: SyncSlice | ReadonlyArray<SyncSlice>,
): void {
  const uniqueSlices = Array.isArray(slices) ? Array.from(new Set(slices)) : [slices];
  if (uniqueSlices.length === 0) {
    return;
  }
  const stmt = db.prepare(
    `INSERT INTO sync_revisions (slice, revision) VALUES (?, 1)
     ON CONFLICT(slice) DO UPDATE SET revision = revision + 1`,
  );
  for (const slice of uniqueSlices) {
    stmt.run(slice);
  }
  invalidateProxyConfigCache(db, uniqueSlices);
}

/**
 * Runs a write + revision-bump callback inside a SQLite transaction when
 * supported by `db` (always true for better-sqlite3; falls back gracefully for
 * minimal unit-test stubs that only mock `prepare`).
 */
export function runInTransaction<T>(db: Database.Database, fn: () => T): T {
  if (typeof db.transaction === 'function') {
    return db.transaction(fn)();
  }
  return fn();
}

export function buildRevisionsEtag(revisions: SyncRevisions): string {
  const vector = SYNC_SLICES.map((slice) => revisions[slice]).join('-');
  return `W/"revisions:${vector}"`;
}

export function buildSliceEtag(slice: SyncSlice, revision: number, variant?: string): string {
  if (!variant) {
    return `W/"${slice}:${revision}"`;
  }
  // Query variants can contain arbitrary UTF-8 (e.g. Chinese search terms) or
  // quotes/commas that are illegal or ambiguous in an ETag header. Hash the
  // variant so the opaque tag stays ASCII-safe and comma-free.
  const variantHash = createHash('sha256').update(variant).digest('base64url').slice(0, 16);
  return `W/"${slice}:${revision}:${variantHash}"`;
}

function normalizeEtagForWeakComparison(tag: string): string {
  return tag.trim().replace(/^W\//, '');
}

function splitEtagList(header: string): string[] {
  const candidates: string[] = [];
  let current = '';
  let inQuotes = false;
  for (const ch of header) {
    if (ch === '"') {
      inQuotes = !inQuotes;
    }
    if (ch === ',' && !inQuotes) {
      candidates.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  candidates.push(current);
  return candidates.map((candidate) => candidate.trim()).filter(Boolean);
}

export function matchesIfNoneMatch(
  ifNoneMatchHeader: string | string[] | undefined,
  etag: string,
): boolean {
  if (!ifNoneMatchHeader) return false;
  const raw = Array.isArray(ifNoneMatchHeader) ? ifNoneMatchHeader.join(',') : ifNoneMatchHeader;
  if (!raw.trim()) return false;

  const target = normalizeEtagForWeakComparison(etag);
  return splitEtagList(raw).some(
    (candidate) => candidate === '*' || normalizeEtagForWeakComparison(candidate) === target,
  );
}

/**
 * Sets a weak ETag derived from the slice's persistent revision and returns true
 * (after sending 304 Not Modified) when the client's If-None-Match matches.
 *
 * Returns false if the slice needs to be queried and serialized, or if the
 * underlying DB stub does not expose sync_revisions (e.g. unit-test mocks).
 */
export function checkSliceNotModified(
  req: Request,
  res: Response,
  db: Database.Database,
  slice: SyncSlice,
  variant?: string,
): boolean {
  const revision = getSliceRevision(db, slice);
  if (revision === null) {
    return false;
  }

  const etag = buildSliceEtag(slice, revision, variant);
  // Cached responses differ by profile DB and auth context even at the same URL
  // and revision number, so browser caches must key on these request headers.
  res.vary('X-GSM-Profile');
  res.vary('Authorization');
  res.setHeader('ETag', etag);
  res.setHeader('Cache-Control', 'no-cache');

  if (matchesIfNoneMatch(req.headers['if-none-match'], etag)) {
    res.status(304).end();
    return true;
  }
  return false;
}
