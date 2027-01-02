import crypto from 'node:crypto';
import { getDb } from '../db/connection.js';
import { encrypt, decrypt } from '../services/crypto.js';
import { config } from '../config.js';
import { logger } from '../services/logger.js';
import { bumpSyncRevisions, runInTransaction } from '../services/syncRevisions.js';

export const MCP_SETTING_ENABLED = 'mcp_enabled';
export const MCP_SETTING_TOKEN = 'mcp_token';
export const MCP_SETTING_REDACT_SENSITIVE = 'mcp_redact_sensitive';
export const MCP_SETTING_DOMAINS = 'mcp_domains';
export const MCP_SETTING_WRITE_POLICY = 'mcp_write_policy';

export type McpToolDomain = 'repos' | 'releases' | 'snippets' | 'localWorkspace' | 'curationWrite';

export type McpWriteApprovalPolicy = 'disabled' | 'confirm' | 'safe_auto';

export type BackendMcpWriteApprovalPolicy = 'disabled' | 'safe_auto';

export const SUPPORTED_BACKEND_MCP_WRITE_POLICIES: readonly BackendMcpWriteApprovalPolicy[] = [
  'disabled',
  'safe_auto',
] as const;

export function isBackendSupportedMcpWritePolicy(
  policy: unknown,
): policy is BackendMcpWriteApprovalPolicy {
  return policy === 'disabled' || policy === 'safe_auto';
}

export interface McpToolDomainConfig {
  repos: boolean;
  releases: boolean;
  snippets: boolean;
  localWorkspace: boolean;
  curationWrite: boolean;
}

export const DEFAULT_BACKEND_MCP_DOMAINS: McpToolDomainConfig = {
  repos: true,
  releases: true,
  snippets: true,
  localWorkspace: false,
  curationWrite: false,
};

export const DEFAULT_MCP_WRITE_POLICY: McpWriteApprovalPolicy = 'disabled';

function getSettingRawSafe(key: string): string | null {
  try {
    return getSettingRaw(key);
  } catch {
    return null;
  }
}

/** AES-GCM ciphertext format used by services/crypto: iv:ciphertext:tag */
function looksEncrypted(value: string): boolean {
  const parts = value.split(':');
  return parts.length === 3 && parts.every((p) => p.length > 0);
}

export function generateMcpToken(): string {
  return `gsm_mcp_${crypto.randomBytes(24).toString('base64url')}`;
}

export function getSettingRaw(key: string): string | null {
  const db = getDb();
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
    { value: string | null } | undefined;
  return row?.value ?? null;
}

export function setSettingRaw(key: string, value: string | null): void {
  const db = getDb();
  runInTransaction(db, () => {
    const result = db
      .prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
      .run(key, value);
    if (result && result.changes > 0) {
      bumpSyncRevisions(db, 'settings');
    }
  });
}

export function isMcpEnabled(): boolean {
  const raw = getSettingRaw(MCP_SETTING_ENABLED);
  return raw === '1' || raw === 'true';
}

export function setMcpEnabled(enabled: boolean): void {
  setSettingRaw(MCP_SETTING_ENABLED, enabled ? '1' : '0');
}

export function isMcpRedactSensitive(): boolean {
  const raw = getSettingRawSafe(MCP_SETTING_REDACT_SENSITIVE);
  if (raw === null) return true;
  return raw !== '0' && raw !== 'false';
}

export function setMcpRedactSensitive(enabled: boolean): void {
  setSettingRaw(MCP_SETTING_REDACT_SENSITIVE, enabled ? '1' : '0');
}

export function getMcpDomains(): McpToolDomainConfig {
  const raw = getSettingRawSafe(MCP_SETTING_DOMAINS);
  if (!raw) return { ...DEFAULT_BACKEND_MCP_DOMAINS };
  try {
    const parsed = JSON.parse(raw) as Partial<McpToolDomainConfig>;
    return {
      repos: typeof parsed.repos === 'boolean' ? parsed.repos : DEFAULT_BACKEND_MCP_DOMAINS.repos,
      releases:
        typeof parsed.releases === 'boolean'
          ? parsed.releases
          : DEFAULT_BACKEND_MCP_DOMAINS.releases,
      snippets:
        typeof parsed.snippets === 'boolean'
          ? parsed.snippets
          : DEFAULT_BACKEND_MCP_DOMAINS.snippets,
      // Local filesystem workspaces are desktop Electron-only; always disabled on self-hosted backend.
      localWorkspace: false,
      curationWrite:
        typeof parsed.curationWrite === 'boolean'
          ? parsed.curationWrite
          : DEFAULT_BACKEND_MCP_DOMAINS.curationWrite,
    };
  } catch {
    return { ...DEFAULT_BACKEND_MCP_DOMAINS };
  }
}

export function setMcpDomains(partial: Partial<McpToolDomainConfig>): McpToolDomainConfig {
  const current = getMcpDomains();
  const next: McpToolDomainConfig = {
    repos: typeof partial.repos === 'boolean' ? partial.repos : current.repos,
    releases: typeof partial.releases === 'boolean' ? partial.releases : current.releases,
    snippets: typeof partial.snippets === 'boolean' ? partial.snippets : current.snippets,
    localWorkspace: false,
    curationWrite:
      typeof partial.curationWrite === 'boolean' ? partial.curationWrite : current.curationWrite,
  };
  setSettingRaw(MCP_SETTING_DOMAINS, JSON.stringify(next));
  return next;
}

export function getMcpWritePolicy(): McpWriteApprovalPolicy {
  const raw = getSettingRawSafe(MCP_SETTING_WRITE_POLICY);
  // Preserve legacy persisted 'confirm' so status UI can warn and runtime tools still refuse writes safely.
  if (raw === 'disabled' || raw === 'confirm' || raw === 'safe_auto') {
    return raw;
  }
  return DEFAULT_MCP_WRITE_POLICY;
}

export function setMcpWritePolicy(policy: BackendMcpWriteApprovalPolicy): void {
  if (!isBackendSupportedMcpWritePolicy(policy)) {
    throw new Error(
      `Unsupported backend MCP writePolicy "${String(policy)}". Supported values are "disabled" and "safe_auto".`,
    );
  }
  setSettingRaw(MCP_SETTING_WRITE_POLICY, policy);
}

/** Returns plaintext MCP token, or null if unset / undecryptable. */
export function getMcpTokenPlain(): string | null {
  const stored = getSettingRaw(MCP_SETTING_TOKEN);
  if (!stored) return null;
  try {
    if (looksEncrypted(stored)) {
      return decrypt(stored, config.encryptionKey);
    }
    // Legacy / resilience: accept plaintext only if it looks like our token prefix
    if (stored.startsWith('gsm_mcp_')) {
      return stored;
    }
    logger.warn('mcp.token', 'Ignoring mcp_token with unexpected format');
    return null;
  } catch (err) {
    logger.warn('mcp.token', 'Failed to decrypt mcp_token', {
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

export function setMcpTokenPlain(token: string): void {
  if (!token || typeof token !== 'string') {
    throw new Error('MCP token must be a non-empty string');
  }
  const encrypted = encrypt(token, config.encryptionKey);
  setSettingRaw(MCP_SETTING_TOKEN, encrypted);
}

/**
 * Create token only if missing. Does not enable MCP.
 * Token is durable in SQLite (encrypted); never rotated here — only resetMcpToken() does.
 */
export function ensureMcpToken(): string {
  const existing = getMcpTokenPlain();
  if (existing) return existing;
  const token = generateMcpToken();
  setMcpTokenPlain(token);
  return token;
}

/** Explicit user-initiated rotation only. */
export function resetMcpToken(): string {
  const token = generateMcpToken();
  setMcpTokenPlain(token);
  return token;
}

/**
 * Constant-time string compare. Different lengths always return false without
 * short-circuiting the comparison on shared prefix length of the shorter buffer.
 */
export function timingSafeEqualString(a: string, b: string): boolean {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  if (aBuf.length !== bBuf.length) {
    // Compare against self-sized zero buffer to keep roughly constant work for wrong length
    const dummy = Buffer.alloc(aBuf.length);
    crypto.timingSafeEqual(aBuf, dummy);
    return false;
  }
  return crypto.timingSafeEqual(aBuf, bBuf);
}
