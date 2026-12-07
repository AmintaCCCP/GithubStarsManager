import { Router } from 'express';
import {
  BatchAnalysisConflictError,
  BatchAnalysisValidationError,
  getCurrentBatchAnalysisJob,
  isBatchAnalysisShuttingDown,
  pauseBatchAnalysisJob,
  resumeBatchAnalysisJob,
  startBatchAnalysisJob,
  stopBatchAnalysisJob,
  type BatchAnalysisCategoryInput,
  type BatchAnalysisScope,
} from '../services/aiBatchAnalysisService.js';

const router = Router();
const VALID_SCOPES = new Set<BatchAnalysisScope>(['all', 'unanalyzed', 'failed', 'selected']);

function getProfileId(req: import('express').Request): string {
  const raw = req.header('X-GSM-Profile');
  if (!raw || raw === 'default') return 'default';
  return raw;
}

// GET /api/ai/batch-analysis/current
router.get('/api/ai/batch-analysis/current', (req, res) => {
  const job = getCurrentBatchAnalysisJob(getProfileId(req));
  res.json({ job });
});

// POST /api/ai/batch-analysis/start
router.post('/api/ai/batch-analysis/start', (req, res) => {
  try {
    if (isBatchAnalysisShuttingDown()) {
      res.status(503).json({
        error: 'Server is shutting down',
        code: 'SERVER_SHUTTING_DOWN',
      });
      return;
    }

    const body = req.body as {
      repositoryIds?: unknown;
      configId?: unknown;
      scope?: unknown;
      language?: unknown;
      concurrency?: unknown;
      requestsPerMinute?: unknown;
      categories?: unknown;
      clientRequestId?: unknown;
    };

    if (!Array.isArray(body?.repositoryIds) || body.repositoryIds.length === 0) {
      res.status(400).json({
        error: 'repositoryIds must be a non-empty array of positive integers',
        code: 'INVALID_REPOSITORY_IDS',
      });
      return;
    }

    const invalidId = body.repositoryIds.some(
      (id) => typeof id !== 'number' || !Number.isInteger(id) || id <= 0,
    );
    if (invalidId) {
      res.status(400).json({
        error: 'Each repositoryId must be a positive integer',
        code: 'INVALID_REPOSITORY_IDS',
      });
      return;
    }

    if (typeof body.configId !== 'string' || !body.configId.trim()) {
      res.status(400).json({
        error: 'configId is required',
        code: 'CONFIG_ID_REQUIRED',
      });
      return;
    }

    const scope: BatchAnalysisScope =
      typeof body.scope === 'string' && VALID_SCOPES.has(body.scope as BatchAnalysisScope)
        ? (body.scope as BatchAnalysisScope)
        : 'all';

    if (Array.isArray(body.categories)) {
      const hasInvalidKeywords = body.categories.some((c) => {
        if (!c || typeof c !== 'object') return false;
        const keywords = (c as { keywords?: unknown }).keywords;
        if (keywords === undefined) return false;
        return !Array.isArray(keywords) || keywords.some((k) => typeof k !== 'string');
      });
      if (hasInvalidKeywords) {
        res.status(400).json({
          error: 'Each category.keywords must be an array of strings when provided',
          code: 'INVALID_CATEGORY_KEYWORDS',
        });
        return;
      }
    }

    const categories: BatchAnalysisCategoryInput[] = Array.isArray(body.categories)
      ? body.categories.filter((c): c is BatchAnalysisCategoryInput => (
          Boolean(c && typeof c === 'object' && typeof (c as { name?: unknown }).name === 'string')
        ))
      : [];

    if (body.clientRequestId !== undefined && body.clientRequestId !== null) {
      if (typeof body.clientRequestId !== 'string' || body.clientRequestId.trim().length > 128) {
        res.status(400).json({
          error: 'clientRequestId must be a string of at most 128 characters',
          code: 'INVALID_CLIENT_REQUEST_ID',
        });
        return;
      }
    }

    const clientRequestId =
      typeof body.clientRequestId === 'string' && body.clientRequestId.trim()
        ? body.clientRequestId.trim()
        : undefined;

    const job = startBatchAnalysisJob(
      {
        repositoryIds: body.repositoryIds as number[],
        configId: body.configId.trim(),
        scope,
        language: typeof body.language === 'string' ? body.language : undefined,
        concurrency: typeof body.concurrency === 'number' ? body.concurrency : undefined,
        requestsPerMinute: typeof body.requestsPerMinute === 'number' ? body.requestsPerMinute : undefined,
        categories,
        clientRequestId,
      },
      getProfileId(req),
    );

    res.status(202).json({ job });
  } catch (err) {
    if (err instanceof BatchAnalysisConflictError) {
      res.status(409).json({
        error: err.message,
        code: err.code,
        job: err.job,
      });
      return;
    }
    if (err instanceof BatchAnalysisValidationError) {
      res.status(err.status).json({
        error: err.message,
        code: err.code,
      });
      return;
    }
    res.status(500).json({
      error: 'Failed to start batch AI analysis job',
      code: 'BATCH_ANALYSIS_START_FAILED',
    });
  }
});

// POST /api/ai/batch-analysis/:jobId/pause
router.post('/api/ai/batch-analysis/:jobId/pause', (req, res) => {
  const job = pauseBatchAnalysisJob(req.params.jobId, getProfileId(req));
  if (!job) {
    res.status(404).json({ error: 'Batch analysis job not found', code: 'BATCH_ANALYSIS_JOB_NOT_FOUND' });
    return;
  }
  res.json({ job });
});

// POST /api/ai/batch-analysis/:jobId/resume
router.post('/api/ai/batch-analysis/:jobId/resume', (req, res) => {
  const job = resumeBatchAnalysisJob(req.params.jobId, getProfileId(req));
  if (!job) {
    res.status(404).json({ error: 'Batch analysis job not found', code: 'BATCH_ANALYSIS_JOB_NOT_FOUND' });
    return;
  }
  res.json({ job });
});

// POST /api/ai/batch-analysis/:jobId/stop
router.post('/api/ai/batch-analysis/:jobId/stop', (req, res) => {
  const job = stopBatchAnalysisJob(req.params.jobId, getProfileId(req));
  if (!job) {
    res.status(404).json({ error: 'Batch analysis job not found', code: 'BATCH_ANALYSIS_JOB_NOT_FOUND' });
    return;
  }
  res.json({ job });
});

export default router;
