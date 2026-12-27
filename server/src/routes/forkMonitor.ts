import { Router } from 'express';
import {
  forkMonitorScheduler,
  loadServerForkMonitorConfig,
  redactServerForkMonitorConfig,
  saveServerForkMonitorConfig,
  type ServerForkMonitorConfig,
} from '../services/forkMonitorScheduler.js';

const router: Router = Router();

router.get('/api/fork-monitor/config', (_req, res) => {
  try {
    res.json(redactServerForkMonitorConfig(loadServerForkMonitorConfig()));
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to load fork monitor config',
      code: 'LOAD_FORK_MONITOR_CONFIG_FAILED',
    });
  }
});

router.put('/api/fork-monitor/config', (req, res) => {
  try {
    const body = req.body as Partial<ServerForkMonitorConfig>;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Invalid request body', code: 'INVALID_BODY' });
      return;
    }
    if (body.forks !== undefined && !Array.isArray(body.forks)) {
      res.status(400).json({ error: 'forks must be an array', code: 'INVALID_FORKS' });
      return;
    }
    const saved = saveServerForkMonitorConfig(body);
    forkMonitorScheduler.restart();
    res.json(redactServerForkMonitorConfig(saved));
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to save fork monitor config',
      code: 'SAVE_FORK_MONITOR_CONFIG_FAILED',
    });
  }
});

router.get('/api/fork-monitor/status', (_req, res) => {
  try {
    res.json(forkMonitorScheduler.getStatus());
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to load fork monitor status',
      code: 'LOAD_FORK_MONITOR_STATUS_FAILED',
    });
  }
});

router.post('/api/fork-monitor/run-now', async (_req, res) => {
  try {
    const summary = await forkMonitorScheduler.runOnce();
    res.json({ ok: true, ...summary });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Fork monitor run failed',
      code: 'FORK_MONITOR_RUN_FAILED',
    });
  }
});

export default router;
