import { Router } from 'express';
import {
  InvalidRuleRegexError,
  WebhookUrlBlockedError,
  loadServerMonitorConfig,
  redactServerMonitorConfig,
  releaseMonitorScheduler,
  saveServerMonitorConfig,
  sendServerWebhook,
  type ServerReleaseMonitorConfig,
  type ServerWebhookChannel,
} from '../services/releaseMonitorScheduler.js';

const router: Router = Router();

router.get('/api/release-monitor/config', (_req, res) => {
  try {
    const cfg = loadServerMonitorConfig();
    res.json(redactServerMonitorConfig(cfg));
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to load release monitor config',
      code: 'LOAD_RELEASE_MONITOR_CONFIG_FAILED',
    });
  }
});

router.put('/api/release-monitor/config', (req, res) => {
  try {
    const body = req.body as Partial<ServerReleaseMonitorConfig>;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      res.status(400).json({ error: 'Invalid request body', code: 'INVALID_BODY' });
      return;
    }
    if (Array.isArray(body.webhooks)) {
      for (const ch of body.webhooks) {
        if (!ch || typeof ch !== 'object' || typeof ch.url !== 'string') {
          res.status(400).json({ error: 'Invalid webhook channel entry', code: 'INVALID_CHANNEL' });
          return;
        }
      }
    }
    const saved = saveServerMonitorConfig(body);
    releaseMonitorScheduler.restart();
    res.json(redactServerMonitorConfig(saved));
  } catch (err) {
    if (err instanceof WebhookUrlBlockedError) {
      res.status(400).json({ error: err.message, code: 'WEBHOOK_URL_BLOCKED' });
      return;
    }
    if (err instanceof InvalidRuleRegexError) {
      res.status(400).json({ error: err.message, code: 'INVALID_RULE_REGEX' });
      return;
    }
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to save release monitor config',
      code: 'SAVE_RELEASE_MONITOR_CONFIG_FAILED',
    });
  }
});

router.get('/api/release-monitor/status', (_req, res) => {
  try {
    res.json(releaseMonitorScheduler.getStatus());
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Failed to load release monitor status',
      code: 'LOAD_RELEASE_MONITOR_STATUS_FAILED',
    });
  }
});

router.post('/api/release-monitor/run-now', async (_req, res) => {
  try {
    const summary = await releaseMonitorScheduler.runOnce();
    res.json({ ok: true, ...summary });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Release monitor run failed',
      code: 'RELEASE_MONITOR_RUN_FAILED',
    });
  }
});

router.post('/api/release-monitor/test-webhook', async (req, res) => {
  try {
    const channel = req.body as ServerWebhookChannel;
    if (!channel || typeof channel !== 'object' || typeof channel.url !== 'string') {
      res
        .status(400)
        .json({ error: 'Webhook channel with url is required', code: 'INVALID_CHANNEL' });
      return;
    }
    const result = await sendServerWebhook(channel, {
      repo: 'owner/example-repo',
      tag: 'v1.0.0-test',
      name: 'GitHub Stars Manager Webhook Test',
      url: 'https://github.com/owner/example-repo/releases/tag/v1.0.0-test',
      published_at: new Date().toISOString(),
      summary: 'This is a test notification from GitHub Stars Manager Server.',
    });
    if (result.blocked) {
      res.status(400).json({
        ok: false,
        message: result.message,
        code: 'WEBHOOK_URL_BLOCKED',
      });
      return;
    }
    res.json(result);
  } catch (err) {
    res.status(500).json({
      ok: false,
      message: err instanceof Error ? err.message : 'Webhook test failed',
    });
  }
});

export default router;
