import { Router, type Request } from 'express';
import {
  SUPPORTED_BACKEND_MCP_WRITE_POLICIES,
  ensureMcpToken,
  getMcpDomains,
  getMcpTokenPlain,
  getMcpWritePolicy,
  isBackendSupportedMcpWritePolicy,
  isMcpEnabled,
  isMcpRedactSensitive,
  resetMcpToken,
  setMcpDomains,
  setMcpEnabled,
  setMcpRedactSensitive,
  setMcpWritePolicy,
  type McpToolDomainConfig,
} from '../mcp/settings.js';
import { isValidProfileId } from '../db/connection.js';
import { getVectorAvailability } from '../mcp/provider.js';
import { logger } from '../services/logger.js';

const router = Router();

function buildMcpEndpoints(req: Request): {
  streamableHttp: string;
  sse: string;
  messages: string;
} {
  const profileHeader = req.header('X-GSM-Profile')?.trim();
  const query =
    profileHeader && profileHeader !== 'default' && isValidProfileId(profileHeader)
      ? `?profile=${encodeURIComponent(profileHeader)}`
      : '';
  return {
    streamableHttp: `/mcp${query}`,
    sse: `/mcp/sse${query}`,
    messages: `/mcp/sse/messages${query}`,
  };
}

/**
 * GET /api/mcp/status
 * Protected by existing API_SECRET auth (via /api middleware).
 * Token is returned in full for owner UI (viewable anytime) when present.
 * Mint only when enabled and missing — never rotates an existing token.
 */
router.get('/api/mcp/status', (req, res) => {
  try {
    const enabled = isMcpEnabled();
    // Only mint when already enabled and no token exists yet (first enable path)
    let token = getMcpTokenPlain() || '';
    if (enabled && !token) {
      token = ensureMcpToken();
    }
    const vector = getVectorAvailability();
    res.json({
      enabled,
      token,
      redactSensitive: isMcpRedactSensitive(),
      domains: getMcpDomains(),
      writePolicy: getMcpWritePolicy(),
      supportedWritePolicies: [...SUPPORTED_BACKEND_MCP_WRITE_POLICIES],
      endpoints: buildMcpEndpoints(req),
      vectorAvailable: vector.available,
      vectorReason: vector.reason ?? null,
    });
  } catch (err) {
    logger.errorFromError('mcp.status', 'GET /api/mcp/status failed', err);
    res.status(500).json({ error: 'Failed to get MCP status', code: 'MCP_STATUS_FAILED' });
  }
});

/**
 * PUT /api/mcp/config
 * body: { enabled?: boolean, resetToken?: boolean, redactSensitive?: boolean, domains?: Partial<McpToolDomainConfig>, writePolicy?: 'disabled' | 'safe_auto' }
 */
router.put('/api/mcp/config', (req, res) => {
  try {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      enabled?: boolean;
      resetToken?: boolean;
      redactSensitive?: boolean;
      domains?: Partial<McpToolDomainConfig>;
      writePolicy?: unknown;
    };

    if (body.writePolicy !== undefined) {
      if (body.writePolicy === 'confirm') {
        res.status(400).json({
          error:
            'writePolicy "confirm" requires the Electron desktop interactive approval queue and is not supported in backend mode. Use "disabled" or "safe_auto".',
          code: 'MCP_WRITE_POLICY_UNSUPPORTED',
          supportedWritePolicies: [...SUPPORTED_BACKEND_MCP_WRITE_POLICIES],
        });
        return;
      }
      if (!isBackendSupportedMcpWritePolicy(body.writePolicy)) {
        res.status(400).json({
          error:
            'Invalid writePolicy. Supported values in backend mode are "disabled" and "safe_auto".',
          code: 'MCP_WRITE_POLICY_INVALID',
          supportedWritePolicies: [...SUPPORTED_BACKEND_MCP_WRITE_POLICIES],
        });
        return;
      }
    }

    if (typeof body.enabled === 'boolean') {
      setMcpEnabled(body.enabled);
      if (body.enabled) {
        ensureMcpToken();
      }
    }

    if (typeof body.redactSensitive === 'boolean') {
      setMcpRedactSensitive(body.redactSensitive);
    }

    if (body.domains && typeof body.domains === 'object' && !Array.isArray(body.domains)) {
      setMcpDomains(body.domains);
    }

    if (isBackendSupportedMcpWritePolicy(body.writePolicy)) {
      setMcpWritePolicy(body.writePolicy);
    }

    let token = getMcpTokenPlain();
    // Only mint/reset when MCP is (or remains) enabled — never create tokens while disabled
    if (body.resetToken) {
      if (!isMcpEnabled()) {
        res.status(400).json({
          error: 'Cannot reset token while MCP is disabled',
          code: 'MCP_DISABLED',
        });
        return;
      }
      token = resetMcpToken();
    } else if (isMcpEnabled() && !token) {
      token = ensureMcpToken();
    }

    res.json({
      enabled: isMcpEnabled(),
      token: token || '',
      redactSensitive: isMcpRedactSensitive(),
      domains: getMcpDomains(),
      writePolicy: getMcpWritePolicy(),
      supportedWritePolicies: [...SUPPORTED_BACKEND_MCP_WRITE_POLICIES],
      endpoints: buildMcpEndpoints(req),
    });
  } catch (err) {
    logger.errorFromError('mcp.config', 'PUT /api/mcp/config failed', err);
    res.status(500).json({ error: 'Failed to update MCP config', code: 'MCP_CONFIG_FAILED' });
  }
});

export default router;
