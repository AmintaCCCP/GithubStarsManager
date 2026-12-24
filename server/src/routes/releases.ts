import { Router } from 'express';
import { getDb } from '../db/connection.js';
import { parseJsonColumn } from '../db/jsonColumn.js';
import { upsertReleases } from '../db/releaseUpsert.js';
import { checkSliceNotModified } from '../services/syncRevisions.js';

const router = Router();

function transformRelease(row: Record<string, unknown>) {
  return {
    id: row.id,
    tag_name: row.tag_name,
    name: row.name,
    body: row.body,
    html_url: row.html_url,
    published_at: row.published_at,
    prerelease: !!row.prerelease,
    draft: !!row.draft,
    is_read: !!row.is_read,
    assets: parseJsonColumn(row.assets),
    zipball_url: row.zipball_url ?? undefined,
    tarball_url: row.tarball_url ?? undefined,
    repository: {
      id: row.repo_id,
      full_name: row.repo_full_name,
      name: row.repo_name,
    },
  };
}

// GET /api/releases
router.get('/api/releases', (req, res) => {
  try {
    const db = getDb();
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.min(10000, Math.max(1, parseInt(req.query.limit as string) || 50));
    const repoId = req.query.repo_id as string | undefined;
    const unread = req.query.unread as string | undefined;
    const variant = `p=${page}:l=${limit}:r=${repoId ?? ''}:u=${unread ?? ''}`;
    if (checkSliceNotModified(req, res, db, 'releases', variant)) {
      return;
    }
    const offset = (page - 1) * limit;

    let sql = 'SELECT * FROM releases';
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (repoId) {
      conditions.push('repo_id = ?');
      params.push(parseInt(repoId));
    }
    if (unread === 'true') {
      conditions.push('is_read = 0');
    }

    if (conditions.length > 0) {
      sql += ' WHERE ' + conditions.join(' AND ');
    }

    sql += ' ORDER BY published_at DESC LIMIT ? OFFSET ?';
    params.push(limit, offset);

    const rows = db.prepare(sql).all(...params) as Record<string, unknown>[];
    const releases = rows.map(transformRelease);

    let countSql = 'SELECT COUNT(*) as total FROM releases';
    const countParams: unknown[] = [];
    if (conditions.length > 0) {
      countSql += ' WHERE ' + conditions.join(' AND ');
      if (repoId) countParams.push(parseInt(repoId));
    }
    const countRow = db.prepare(countSql).get(...countParams) as { total: number };

    res.json({ releases, total: countRow.total, page, limit });
  } catch (err) {
    console.error('GET /api/releases error:', err);
    res.status(500).json({ error: 'Failed to fetch releases', code: 'FETCH_RELEASES_FAILED' });
  }
});

// PUT /api/releases (bulk upsert)
router.put('/api/releases', (req, res) => {
  try {
    const db = getDb();
    const { releases } = req.body as { releases: Record<string, unknown>[] };
    if (!Array.isArray(releases)) {
      res.status(400).json({ error: 'releases array required', code: 'RELEASES_ARRAY_REQUIRED' });
      return;
    }

    for (const release of releases) {
      if (!release.id || typeof release.id !== 'number' || release.id <= 0) {
        res.status(400).json({
          error: 'Each release must have a valid positive integer id',
          code: 'RELEASE_ID_REQUIRED',
        });
        return;
      }
    }

    const upsert = db.transaction(() =>
      upsertReleases(db, releases, {
        allowStringifiedAssets: false,
        repoFieldPrecedence: 'nestedFirst',
      }),
    );

    const count = upsert();
    res.json({ upserted: count });
  } catch (err) {
    console.error('PUT /api/releases error:', err);
    res.status(500).json({ error: 'Failed to upsert releases', code: 'UPSERT_RELEASES_FAILED' });
  }
});

// PATCH /api/releases/:id
router.patch('/api/releases/:id', (req, res) => {
  try {
    const db = getDb();
    const id = parseInt(req.params.id);
    const { is_read } = req.body as { is_read?: boolean };

    if (is_read === undefined) {
      res.status(400).json({ error: 'is_read field required', code: 'IS_READ_REQUIRED' });
      return;
    }

    const nextIsRead = is_read ? 1 : 0;
    db.prepare('UPDATE releases SET is_read = ? WHERE id = ? AND is_read IS NOT ?').run(
      nextIsRead,
      id,
      nextIsRead,
    );

    const row = db.prepare('SELECT * FROM releases WHERE id = ?').get(id) as
      Record<string, unknown> | undefined;
    if (!row) {
      res.status(404).json({ error: 'Release not found', code: 'RELEASE_NOT_FOUND' });
      return;
    }
    res.json(transformRelease(row));
  } catch (err) {
    console.error('PATCH /api/releases error:', err);
    res.status(500).json({ error: 'Failed to update release', code: 'UPDATE_RELEASE_FAILED' });
  }
});

// POST /api/releases/batch-read
router.post('/api/releases/batch-read', (req, res) => {
  try {
    const updates = (req.body as { updates?: unknown } | undefined)?.updates;
    if (!Array.isArray(updates)) {
      res.status(400).json({ error: 'updates array required', code: 'UPDATES_ARRAY_REQUIRED' });
      return;
    }

    const normalizedUpdates = new Map<number, boolean>();
    for (const item of updates) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        res.status(400).json({
          error: 'Each update must be an object with id and is_read',
          code: 'INVALID_RELEASE_UPDATE',
        });
        return;
      }
      const { id, is_read } = item as { id?: unknown; is_read?: unknown };
      if (typeof id !== 'number' || !Number.isInteger(id) || !Number.isSafeInteger(id) || id <= 0) {
        res.status(400).json({
          error: 'Each update must have a valid positive integer id',
          code: 'INVALID_RELEASE_ID',
        });
        return;
      }
      if (typeof is_read !== 'boolean') {
        res.status(400).json({
          error: 'Each update must have a boolean is_read field',
          code: 'INVALID_IS_READ',
        });
        return;
      }
      normalizedUpdates.set(id, is_read);
    }

    if (normalizedUpdates.size === 0) {
      res.json({ updated: 0, missingIds: [] });
      return;
    }

    const db = getDb();
    const updateStmt = db.prepare(
      'UPDATE releases SET is_read = ? WHERE id = ? AND is_read IS NOT ?',
    );
    const existsStmt = db.prepare('SELECT 1 FROM releases WHERE id = ?');

    const applyBatch = db.transaction(() => {
      let updated = 0;
      const missingIds: number[] = [];
      for (const [id, isRead] of normalizedUpdates) {
        const nextIsRead = isRead ? 1 : 0;
        const result = updateStmt.run(nextIsRead, id, nextIsRead);
        if (result.changes > 0) {
          updated += result.changes;
        } else if (!existsStmt.get(id)) {
          missingIds.push(id);
        }
      }
      return { updated, missingIds };
    });

    const result = applyBatch();
    res.json(result);
  } catch (err) {
    console.error('POST /api/releases/batch-read error:', err);
    res
      .status(500)
      .json({ error: 'Failed to batch update releases', code: 'BATCH_UPDATE_RELEASES_FAILED' });
  }
});

// POST /api/releases/mark-all-read
router.post('/api/releases/mark-all-read', (_req, res) => {
  try {
    const db = getDb();
    const result = db
      .prepare('UPDATE releases SET is_read = 1 WHERE is_read = 0 OR is_read IS NULL')
      .run();
    res.json({ updated: result.changes });
  } catch (err) {
    console.error('POST /api/releases/mark-all-read error:', err);
    res.status(500).json({ error: 'Failed to mark all as read', code: 'MARK_ALL_READ_FAILED' });
  }
});

// DELETE /api/releases/:id
router.delete('/api/releases/:id', (req, res) => {
  try {
    const idStr = req.params.id;
    if (!/^\d+$/.test(idStr)) {
      res.status(400).json({ error: 'Valid release id required', code: 'INVALID_RELEASE_ID' });
      return;
    }
    const id = parseInt(idStr, 10);

    if (isNaN(id) || id <= 0) {
      res.status(400).json({ error: 'Valid release id required', code: 'INVALID_RELEASE_ID' });
      return;
    }

    const db = getDb();
    const result = db.prepare('DELETE FROM releases WHERE id = ?').run(id);

    if (result.changes === 0) {
      res.status(404).json({ error: 'Release not found', code: 'RELEASE_NOT_FOUND' });
      return;
    }

    res.json({ deleted: true, id });
  } catch (err) {
    console.error('DELETE /api/releases/:id error:', err);
    res.status(500).json({ error: 'Failed to delete release', code: 'DELETE_RELEASE_FAILED' });
  }
});

export default router;
