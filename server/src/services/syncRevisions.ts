import type Database from 'better-sqlite3';
import type { Request, Response } from 'express';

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
  const rows = db
    .prepare('SELECT slice, revision FROM sync_revisions')
    .all() as Array<{ slice: string; revision: number }>;

  for (const row of rows) {
    if (row.slice in revisions && typeof row.revision === 'number') {
      revisions[row.slice as SyncSlice] = row.revision;
    }
  }
  return revisions;
}

export function getSliceRevision(db: Database.Database, slice: SyncSlice): number | null {
  try {
    const row = db
      .prepare('SELECT revision FROM sync_revisions WHERE slice = ?')
      .get(slice) as { revision?: unknown } | undefined;
    if (row && typeof row.revision === 'number') {
      return row.revision;
    }
    return null;
  } catch {
    return null;
  }
}

export function buildRevisionsEtag(revisions: SyncRevisions): string {
  const vector = SYNC_SLICES.map((slice) => revisions[slice]).join('-');
  return `W/"revisions:${vector}"`;
}

export function buildSliceEtag(slice: SyncSlice, revision: number, variant?: string): string {
  return variant ? `W/"${slice}:${revision}:${variant}"` : `W/"${slice}:${revision}"`;
}

function normalizeEtagForWeakComparison(tag: string): string {
  return tag.trim().replace(/^W\//, '');
}

export function matchesIfNoneMatch(ifNoneMatchHeader: string | string[] | undefined, etag: string): boolean {
  if (!ifNoneMatchHeader) return false;
  const raw = Array.isArray(ifNoneMatchHeader) ? ifNoneMatchHeader.join(',') : ifNoneMatchHeader;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed === '*') return true;

  const target = normalizeEtagForWeakComparison(etag);
  return trimmed
    .split(',')
    .some((candidate) => normalizeEtagForWeakComparison(candidate) === target);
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
  res.setHeader('ETag', etag);
  res.setHeader('Cache-Control', 'no-cache');

  if (matchesIfNoneMatch(req.headers['if-none-match'], etag)) {
    res.status(304).end();
    return true;
  }
  return false;
}
