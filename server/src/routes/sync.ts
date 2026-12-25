import { Router } from 'express';
import { getDb } from '../db/connection.js';
import {
  buildRevisionsEtag,
  getSyncRevisions,
  matchesIfNoneMatch,
} from '../services/syncRevisions.js';

const router = Router();

// GET /api/sync/revisions
router.get('/api/sync/revisions', (req, res) => {
  try {
    const db = getDb();
    const revisions = getSyncRevisions(db);
    const etag = buildRevisionsEtag(revisions);
    // Profile DBs and auth contexts share this URL but not their revisions.
    res.vary('X-GSM-Profile');
    res.vary('Authorization');
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'no-cache');

    if (matchesIfNoneMatch(req.headers['if-none-match'], etag)) {
      res.status(304).end();
      return;
    }

    res.json(revisions);
  } catch (err) {
    console.error('GET /api/sync/revisions error:', err);
    res
      .status(500)
      .json({ error: 'Failed to fetch sync revisions', code: 'FETCH_SYNC_REVISIONS_FAILED' });
  }
});

export default router;
