import { config } from '../config.js';
import { getDb } from '../db/connection.js';
import { upsertReleases } from '../db/releaseUpsert.js';
import { decrypt, encrypt } from './crypto.js';
import { logger } from './logger.js';
import { proxyRequest, validateUrl } from './proxyService.js';

export interface ServerQuietHoursConfig {
  enabled: boolean;
  start: string;
  end: string;
  webhookPolicy: 'skip' | 'digest_after';
}

export interface ServerWebhookChannel {
  id: string;
  name: string;
  enabled: boolean;
  template: 'generic' | 'bark' | 'ntfy' | 'telegram' | 'wecom' | 'dingtalk';
  url: string;
  method?: 'POST' | 'PUT';
  headers?: Record<string, string>;
  bodyTemplate?: string;
  token?: string;
  chatId?: string;
}

export interface ServerRepoReleaseRule {
  prerelease_mode: 'inherit' | 'include' | 'exclude';
  version_include_regex: string;
  version_exclude_regex: string;
}

export interface ServerRepoMonitorHealth {
  monitor_status: 'ok' | 'no_releases' | 'error';
  last_etag?: string;
  last_checked_at?: string;
  last_error_message?: string;
}

export interface ServerPeriodicDigestConfig {
  enabled: boolean;
  cadence: 'daily' | 'weekly';
  time: string;
  weekday: number;
  includeUnreadOnly: boolean;
  deliverToWebhooks: boolean;
  deliverDesktopNotification: boolean;
  lastGeneratedAt?: string;
}

export interface ServerReleaseMonitorConfig {
  enabled: boolean;
  intervalMinutes: number;
  includePreRelease: boolean;
  aggregateSummary: boolean;
  quietHours: ServerQuietHoursConfig;
  periodicDigest?: ServerPeriodicDigestConfig;
  webhooks: ServerWebhookChannel[];
  repos: Array<{ id: number; full_name: string }>;
  repoRules: Record<string, ServerRepoReleaseRule>;
  githubToken?: string;
}

export interface ServerReleasePayload {
  repo: string;
  tag: string;
  name: string;
  url: string;
  published_at: string;
  summary: string;
}

const CONFIG_SETTING_KEY = 'release_monitor_config';
const HEALTH_SETTING_KEY = 'release_monitor_health';
const WEBHOOK_TIMEOUT_MS = 15_000;
const WEBHOOK_MAX_RESPONSE_BYTES = 64 * 1024;
const GITHUB_POLL_TIMEOUT_MS = 15_000;
const MAX_VERSION_REGEX_LENGTH = 200;
const MIN_INTERVAL_MINUTES = 15;
const MAX_INTERVAL_MINUTES = 1440;
const MASKED_SECRET = '***';
const REPO_SEGMENT_PATTERN = /^[A-Za-z0-9._-]+$/;
const FORBIDDEN_WEBHOOK_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'proxy-authorization',
]);
const SENSITIVE_HEADER_NAMES = new Set([
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'api-key',
  'cookie',
  'x-auth-token',
]);

// Structural check for nested quantifiers and quantified alternations that can cause catastrophic backtracking.
function hasReDoSRisk(pattern: string): boolean {
  const stack: Array<{ hasQuantifier: boolean; hasAlternation: boolean }> = [
    { hasQuantifier: false, hasAlternation: false },
  ];
  let inCharClass = false;
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (inCharClass) {
      if (ch === ']') inCharClass = false;
      continue;
    }
    if (ch === '[') {
      inCharClass = true;
      continue;
    }
    if (ch === '(') {
      stack.push({ hasQuantifier: false, hasAlternation: false });
      continue;
    }
    if (ch === '|') {
      stack[stack.length - 1].hasAlternation = true;
      continue;
    }
    if (ch === ')') {
      if (stack.length > 1) {
        const closed = stack.pop()!;
        let isQuantified = false;
        let isUnboundedOrRepeated = false;
        const next = pattern[i + 1];
        if (next === '+' || next === '*') {
          isQuantified = true;
          isUnboundedOrRepeated = true;
        } else if (next === '{') {
          const m = /^\{\d+,(\d*)\}/.exec(pattern.slice(i + 1));
          if (m) {
            isQuantified = true;
            isUnboundedOrRepeated = m[1] === '' || Number(m[1]) > 1;
          }
        } else if (next === '?') {
          isQuantified = true;
        }
        if (isUnboundedOrRepeated && (closed.hasQuantifier || closed.hasAlternation)) {
          return true;
        }
        if (isQuantified || closed.hasQuantifier) {
          stack[stack.length - 1].hasQuantifier = true;
        }
      }
      continue;
    }
    if (ch === '+' || ch === '*') {
      stack[stack.length - 1].hasQuantifier = true;
      continue;
    }
    if (ch === '{') {
      const m = /^\{\d+,(\d*)\}/.exec(pattern.slice(i));
      if (m) {
        if (m[1] === '' || Number(m[1]) > 1) {
          stack[stack.length - 1].hasQuantifier = true;
        }
        i += m[0].length - 1;
      }
    }
  }
  return false;
}

export class InvalidRuleRegexError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidRuleRegexError';
  }
}

export const DEFAULT_SERVER_MONITOR_CONFIG: ServerReleaseMonitorConfig = {
  enabled: false,
  intervalMinutes: 30,
  includePreRelease: true,
  aggregateSummary: true,
  quietHours: {
    enabled: false,
    start: '23:00',
    end: '08:00',
    webhookPolicy: 'skip',
  },
  webhooks: [],
  repos: [],
  repoRules: {},
};

const DEFAULT_SERVER_PERIODIC_DIGEST_CONFIG: ServerPeriodicDigestConfig = {
  enabled: false,
  cadence: 'daily',
  time: '09:00',
  weekday: 1,
  includeUnreadOnly: false,
  deliverToWebhooks: true,
  deliverDesktopNotification: true,
};

const SERVER_CVE_RE = /\bCVE-\d{4}-\d{4,}\b/gi;
const SERVER_GHSA_RE = /\bGHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}\b/gi;
const SERVER_SECURITY_RE =
  /(?:(?<![a-z-])security\s+(?:fix|patch|advisory|vulnerability)(?![a-z])|(?<![a-z-])security\s*:|(?:^|\n)#{1,6}\s+security(?:\s|$)|安全修复|漏洞修复)/i;
const SERVER_BREAKING_RE =
  /(?:(?<![a-z-])breaking\s+changes?(?![a-z])|(?<![a-z-])BREAKING[\s_-]*CHANGE\b|破坏性变更|不兼容变更)/i;

function stripFencedCodeBlocks(body: string): string {
  const lines = body.split(/\r?\n/);
  const out: string[] = [];
  let fence: { char: string; length: number } | null = null;
  for (const line of lines) {
    const trimmed = line.trim();
    const match = trimmed.match(/^(`{3,}|~{3,})(.*)$/);
    if (match) {
      const token = match[1];
      const trailing = match[2];
      if (!fence) {
        fence = { char: token[0], length: token.length };
      } else if (
        token[0] === fence.char &&
        token.length >= fence.length &&
        trailing.trim() === ''
      ) {
        fence = null;
      }
      continue;
    }
    if (!fence) out.push(line);
  }
  return out.join('\n');
}

function includesDigestSignals(combined: string, signal: 'security' | 'breaking'): boolean {
  if (signal === 'security') {
    return (
      SERVER_CVE_RE.test(combined) ||
      SERVER_GHSA_RE.test(combined) ||
      SERVER_SECURITY_RE.test(combined)
    );
  }
  return SERVER_BREAKING_RE.test(combined);
}

export function buildServerPeriodicDigestPayload(
  releases: Array<Record<string, unknown>>,
  cadence: 'daily' | 'weekly',
  nowIso: string = new Date().toISOString(),
): ServerReleasePayload {
  const securityLines: string[] = [];
  const breakingLines: string[] = [];
  const generalLines: string[] = [];
  const repoSet = new Set<string>();

  for (const item of releases) {
    const repoObj = item.repository as { full_name?: string } | undefined;
    const repoName = String(repoObj?.full_name || item.repo_full_name || 'unknown/repo');
    const tag = String(item.tag_name || '');
    const cleanedBody = stripFencedCodeBlocks(String(item.body || ''));
    const title = String(item.name || '');
    const combined = `${title}\n${cleanedBody}`;
    repoSet.add(repoName.toLowerCase());

    const cves = Array.from(
      new Set((combined.match(SERVER_CVE_RE) ?? []).map((id) => id.toUpperCase())),
    );
    const ghsas = Array.from(
      new Set(
        (combined.match(SERVER_GHSA_RE) ?? []).map((id) => `GHSA-${id.slice(5).toLowerCase()}`),
      ),
    );
    const ids = [...cves, ...ghsas];
    const hasSecurity = ids.length > 0 || includesDigestSignals(combined, 'security');
    const hasBreaking = includesDigestSignals(combined, 'breaking');

    if (hasSecurity) {
      const idText = ids.length > 0 ? ` (${ids.slice(0, 3).join(', ')})` : '';
      securityLines.push(`- ${repoName} ${tag}${idText}`);
    }
    if (hasBreaking) {
      breakingLines.push(`- ${repoName} ${tag}`);
    }
    if (!hasSecurity && !hasBreaking) {
      generalLines.push(`- ${repoName} ${tag}`);
    }
  }

  const cadenceLabel = cadence === 'weekly' ? 'Weekly' : 'Daily';
  const sections: string[] = [
    `${releases.length} releases · ${repoSet.size} repos | Security fixes: ${securityLines.length} | Breaking changes: ${breakingLines.length}`,
  ];
  if (securityLines.length > 0) {
    sections.push(`## Security Fixes\n${securityLines.slice(0, 10).join('\n')}`);
  }
  if (breakingLines.length > 0) {
    sections.push(`## Breaking Changes\n${breakingLines.slice(0, 10).join('\n')}`);
  }
  if (generalLines.length > 0) {
    const extra = generalLines.length > 10 ? `\n... +${generalLines.length - 10}` : '';
    sections.push(`## General Updates\n${generalLines.slice(0, 10).join('\n')}${extra}`);
  }

  return {
    repo: `Release Digest (${cadenceLabel})`,
    tag: `${releases.length} releases`,
    name: `${cadenceLabel} Release Digest (${securityLines.length} security, ${breakingLines.length} breaking)`,
    url: String(releases[0]?.html_url || 'https://github.com'),
    published_at: nowIso,
    summary: sections.join('\n\n'),
  };
}

export function buildServerAggregateSummaryPayload(
  releases: Array<Record<string, unknown>>,
  nowIso: string = new Date().toISOString(),
): ServerReleasePayload {
  const first = releases[0];
  const firstRepo = (first?.repository as { full_name?: string } | undefined)?.full_name;
  const lines = releases
    .slice(0, 10)
    .map((item) => {
      const repoObj = item.repository as { full_name?: string } | undefined;
      const repoName = String(repoObj?.full_name || item.repo_full_name || 'unknown/repo');
      return `- ${repoName} ${String(item.tag_name || '')}`;
    })
    .join('\n');
  const extra = releases.length > 10 ? `\n... +${releases.length - 10}` : '';
  return {
    repo: `${String(firstRepo || first?.repo_full_name || 'unknown/repo')} (+${releases.length - 1})`,
    tag: `${releases.length} releases`,
    name: `${releases.length} new GitHub releases`,
    url: String(first?.html_url || 'https://github.com'),
    published_at: String(first?.published_at || nowIso),
    summary: `${lines}${extra}`,
  };
}

function isServerPeriodicDigestDue(
  digest: ServerPeriodicDigestConfig | undefined,
  now: Date = new Date(),
): boolean {
  if (!digest?.enabled || !digest.deliverToWebhooks) return false;
  const match = /^(\d{1,2}):(\d{2})$/.exec((digest.time || '').trim());
  if (!match) return false;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return false;
  if (digest.cadence === 'weekly' && now.getDay() !== digest.weekday) return false;
  if (now.getHours() * 60 + now.getMinutes() < hours * 60 + minutes) return false;
  if (!digest.lastGeneratedAt) return true;
  const lastMs = Date.parse(digest.lastGeneratedAt);
  if (Number.isNaN(lastMs)) return true;
  const slotStart = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    hours,
    minutes,
    0,
    0,
  );
  return lastMs < slotStart.getTime();
}

export function isValidRepoSegment(segment: string): boolean {
  if (!segment || segment === '.' || segment === '..') return false;
  return REPO_SEGMENT_PATTERN.test(segment);
}

export function isSafeVersionRegex(pattern: string): boolean {
  const trimmed = pattern.trim();
  if (!trimmed) return true;
  if (trimmed.length > MAX_VERSION_REGEX_LENGTH) return false;
  if (hasReDoSRisk(trimmed)) return false;
  try {
    new RegExp(trimmed);
    return true;
  } catch {
    return false;
  }
}

export class WebhookUrlBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WebhookUrlBlockedError';
  }
}

export function assertSafeWebhookUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new WebhookUrlBlockedError('Webhook URL is empty');
  }
  try {
    validateUrl(trimmed, { allowPrivate: false });
  } catch (err) {
    throw new WebhookUrlBlockedError(
      err instanceof Error ? err.message : 'Invalid or blocked webhook URL',
    );
  }
  return new URL(trimmed).toString();
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function sanitizeWebhookHeaders(
  headers: Record<string, string> | undefined,
  payload: ServerReleasePayload,
): Record<string, string> {
  const result: Record<string, string> = {};
  if (!headers || typeof headers !== 'object') return result;
  for (const [rawKey, rawValue] of Object.entries(headers)) {
    const key = rawKey.replace(/[\r\n]+/g, '').trim();
    if (!key) continue;
    if (FORBIDDEN_WEBHOOK_HEADERS.has(key.toLowerCase())) continue;
    if (typeof rawValue !== 'string') continue;
    result[key] = sanitizeHeaderValue(renderServerPlaceholders(rawValue, payload));
  }
  return result;
}

function clampIntervalMinutes(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return DEFAULT_SERVER_MONITOR_CONFIG.intervalMinutes;
  return Math.min(MAX_INTERVAL_MINUTES, Math.max(MIN_INTERVAL_MINUTES, Math.round(num)));
}

function redactUrlForResponse(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    for (const key of ['token', 'key', 'access_token', 'secret', 'password', 'api_key']) {
      if (parsed.searchParams.has(key)) {
        parsed.searchParams.set(key, MASKED_SECRET);
      }
    }
    parsed.pathname = parsed.pathname.replace(/\/bot[^/]+/gi, `/bot${MASKED_SECRET}`);
    return parsed.toString();
  } catch {
    return rawUrl.replace(/(token|key|secret|password)=([^&\s]+)/gi, `$1=${MASKED_SECRET}`);
  }
}

export function redactServerMonitorConfig(
  cfg: ServerReleaseMonitorConfig,
): ServerReleaseMonitorConfig {
  return {
    ...cfg,
    githubToken: cfg.githubToken ? MASKED_SECRET : undefined,
    webhooks: cfg.webhooks.map((ch) => ({
      ...ch,
      url: redactUrlForResponse(ch.url),
      token: ch.token ? MASKED_SECRET : undefined,
      headers: ch.headers
        ? Object.fromEntries(
            Object.entries(ch.headers).map(([key, value]) => [
              key,
              SENSITIVE_HEADER_NAMES.has(key.toLowerCase()) ? MASKED_SECRET : value,
            ]),
          )
        : undefined,
    })),
  };
}

const ENCRYPTED_VALUE_PATTERN = /^[A-Za-z0-9+/=]{16}:[A-Za-z0-9+/=]*:[A-Za-z0-9+/=]{24}$/;

function tryDecryptSecret(stored: string): string {
  if (!stored) return '';
  if (!ENCRYPTED_VALUE_PATTERN.test(stored)) {
    // Legacy plaintext row written before encryption at rest was introduced
    return stored;
  }
  try {
    return decrypt(stored, config.encryptionKey);
  } catch {
    logger.warn('releaseMonitor', 'Failed to decrypt stored secret; failing closed');
    return '';
  }
}

export function isServerInQuietHours(
  quietHours: ServerQuietHoursConfig,
  now: Date = new Date(),
): boolean {
  if (!quietHours.enabled) return false;
  const parse = (hhmm: string): number | null => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h < 0 || h > 23 || min < 0 || min > 59) return null;
    return h * 60 + min;
  };
  const start = parse(quietHours.start);
  const end = parse(quietHours.end);
  if (start === null || end === null || start === end) return false;
  const cur = now.getHours() * 60 + now.getMinutes();
  return start < end ? cur >= start && cur < end : cur >= start || cur < end;
}

export interface CompiledServerRepoRule {
  allowPre: boolean;
  includeRegex: RegExp | null;
  excludeRegex: RegExp | null;
}

export function compileServerRepoRule(
  globalIncludePreRelease: boolean,
  rule?: ServerRepoReleaseRule,
): CompiledServerRepoRule {
  const mode = rule?.prerelease_mode ?? 'inherit';
  const allowPre = mode === 'include' ? true : mode === 'exclude' ? false : globalIncludePreRelease;

  let includeRegex: RegExp | null = null;
  if (rule?.version_include_regex?.trim()) {
    const pattern = rule.version_include_regex.trim();
    if (isSafeVersionRegex(pattern)) {
      try {
        includeRegex = new RegExp(pattern);
      } catch {
        /* ignore invalid regex */
      }
    }
  }

  let excludeRegex: RegExp | null = null;
  if (rule?.version_exclude_regex?.trim()) {
    const pattern = rule.version_exclude_regex.trim();
    if (isSafeVersionRegex(pattern)) {
      try {
        excludeRegex = new RegExp(pattern);
      } catch {
        /* ignore invalid regex */
      }
    }
  }

  return { allowPre, includeRegex, excludeRegex };
}

export function matchesCompiledServerRepoRule(
  release: { tag_name: string; name?: string; prerelease?: boolean },
  compiled: CompiledServerRepoRule,
): boolean {
  if (release.prerelease && !compiled.allowPre) return false;
  const target = release.tag_name || release.name || '';
  if (compiled.includeRegex && !compiled.includeRegex.test(target)) return false;
  if (compiled.excludeRegex && compiled.excludeRegex.test(target)) return false;
  return true;
}

export function matchesServerRepoRule(
  release: { tag_name: string; name?: string; prerelease?: boolean },
  globalIncludePreRelease: boolean,
  rule?: ServerRepoReleaseRule,
): boolean {
  return matchesCompiledServerRepoRule(
    release,
    compileServerRepoRule(globalIncludePreRelease, rule),
  );
}

export function renderServerPlaceholders(template: string, payload: ServerReleasePayload): string {
  return template.replace(
    /\{\{\s*(repo|tag|name|url|published_at|summary)\s*\}\}/g,
    (_match, key: keyof ServerReleasePayload) => payload[key] ?? '',
  );
}

/**
 * SSRF-hardened server webhook delivery.
 * Enforces http/https scheme, blocks embedded credentials, private/loopback/link-local/metadata IPs,
 * DNS rebinding (via proxyService createSafeLookup(false)), unsafe redirects, and request timeouts.
 */
export async function sendServerWebhook(
  channel: ServerWebhookChannel,
  payload: ServerReleasePayload,
): Promise<{ ok: boolean; statusCode?: number; message: string; blocked?: boolean }> {
  let safeUrl: string;
  try {
    safeUrl = assertSafeWebhookUrl(channel.url || '');
  } catch (err) {
    return {
      ok: false,
      blocked: true,
      message: err instanceof Error ? err.message : 'Invalid or blocked webhook URL',
    };
  }

  const headers = sanitizeWebhookHeaders(channel.headers, payload);
  const title = `${payload.repo} ${payload.tag}`;
  let method: 'POST' | 'PUT' = channel.method === 'PUT' ? 'PUT' : 'POST';
  let body: string;

  if (channel.bodyTemplate?.trim()) {
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    body = renderServerPlaceholders(channel.bodyTemplate, payload);
  } else {
    switch (channel.template) {
      case 'bark':
        headers['Content-Type'] = headers['Content-Type'] || 'application/json';
        body = JSON.stringify({
          title,
          body: payload.summary || payload.name,
          url: payload.url,
          group: 'GitHubStarsManager',
          ...(channel.token ? { device_key: channel.token } : {}),
        });
        break;
      case 'ntfy':
        headers.Title = headers.Title || sanitizeHeaderValue(title);
        headers.Click = headers.Click || sanitizeHeaderValue(payload.url);
        if (channel.token && !headers.Authorization) {
          headers.Authorization = `Bearer ${sanitizeHeaderValue(channel.token)}`;
        }
        body = payload.summary || payload.name;
        break;
      case 'telegram':
        method = 'POST';
        headers['Content-Type'] = headers['Content-Type'] || 'application/json';
        body = JSON.stringify({
          chat_id: channel.chatId || '',
          text: `${title}\n${payload.name}\n${payload.url}`,
        });
        break;
      case 'wecom':
        method = 'POST';
        headers['Content-Type'] = headers['Content-Type'] || 'application/json';
        body = JSON.stringify({
          msgtype: 'markdown',
          markdown: {
            content: `### [${title}](${payload.url})\n> ${payload.name}\n\n${payload.summary || ''}`,
          },
        });
        break;
      case 'dingtalk':
        method = 'POST';
        headers['Content-Type'] = headers['Content-Type'] || 'application/json';
        body = JSON.stringify({
          msgtype: 'markdown',
          markdown: {
            title,
            text: `### [${title}](${payload.url})\n\n${payload.name}\n\n${payload.summary || ''}`,
          },
        });
        break;
      default:
        headers['Content-Type'] = headers['Content-Type'] || 'application/json';
        body = JSON.stringify({
          event: 'release.published',
          ...payload,
        });
        break;
    }
  }

  try {
    const res = await proxyRequest({
      url: safeUrl,
      method,
      headers,
      body,
      timeout: WEBHOOK_TIMEOUT_MS,
      maxContentLength: WEBHOOK_MAX_RESPONSE_BYTES,
      preserveRawResponse: true,
      allowPrivate: false,
    });
    if (res.status >= 200 && res.status < 300) {
      return {
        ok: true,
        statusCode: res.status,
        message: `${res.status}`,
      };
    }
    const text =
      typeof res.data === 'string'
        ? res.data
        : res.data && typeof res.data === 'object'
          ? JSON.stringify(res.data)
          : '';
    return {
      ok: false,
      statusCode: res.status,
      message: text ? `HTTP ${res.status}: ${text.slice(0, 160)}` : `HTTP ${res.status}`,
    };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

export function loadServerMonitorConfig(): ServerReleaseMonitorConfig {
  try {
    const db = getDb();
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(CONFIG_SETTING_KEY) as
      { value?: string } | undefined;
    if (!row?.value) return { ...DEFAULT_SERVER_MONITOR_CONFIG };
    const parsed = JSON.parse(row.value) as Partial<ServerReleaseMonitorConfig> & {
      githubTokenEncrypted?: string;
    };
    const githubToken =
      typeof parsed.githubTokenEncrypted === 'string' && parsed.githubTokenEncrypted
        ? tryDecryptSecret(parsed.githubTokenEncrypted)
        : typeof parsed.githubToken === 'string' && parsed.githubToken
          ? parsed.githubToken
          : undefined;
    const webhooks = Array.isArray(parsed.webhooks)
      ? parsed.webhooks.map((ch) => ({
          ...ch,
          url: typeof ch.url === 'string' && ch.url ? tryDecryptSecret(ch.url) : ch.url,
          token: typeof ch.token === 'string' && ch.token ? tryDecryptSecret(ch.token) : ch.token,
          headers:
            ch.headers && typeof ch.headers === 'object'
              ? Object.fromEntries(
                  Object.entries(ch.headers).map(([key, value]) => [
                    key,
                    SENSITIVE_HEADER_NAMES.has(key.toLowerCase()) && typeof value === 'string'
                      ? tryDecryptSecret(value)
                      : value,
                  ]),
                )
              : ch.headers,
        }))
      : [];
    return {
      ...DEFAULT_SERVER_MONITOR_CONFIG,
      ...parsed,
      intervalMinutes: clampIntervalMinutes(parsed.intervalMinutes),
      quietHours: {
        ...DEFAULT_SERVER_MONITOR_CONFIG.quietHours,
        ...(parsed.quietHours || {}),
      },
      periodicDigest: {
        ...DEFAULT_SERVER_PERIODIC_DIGEST_CONFIG,
        ...(parsed.periodicDigest || {}),
      },
      webhooks,
      repos: Array.isArray(parsed.repos)
        ? parsed.repos.filter(
            (repo) =>
              repo &&
              typeof repo.id === 'number' &&
              Number.isFinite(repo.id) &&
              typeof repo.full_name === 'string',
          )
        : [],
      repoRules: parsed.repoRules && typeof parsed.repoRules === 'object' ? parsed.repoRules : {},
      githubToken,
    };
  } catch {
    return { ...DEFAULT_SERVER_MONITOR_CONFIG };
  }
}

export function saveServerMonitorConfig(
  nextConfig: Partial<ServerReleaseMonitorConfig>,
): ServerReleaseMonitorConfig {
  const current = loadServerMonitorConfig();
  const previousWebhooksById = new Map(current.webhooks.map((ch) => [ch.id, ch]));

  const nextWebhooks = Array.isArray(nextConfig.webhooks)
    ? nextConfig.webhooks.map((incoming) => {
        const prev = previousWebhooksById.get(incoming.id);
        const token = incoming.token === MASKED_SECRET ? prev?.token : incoming.token || undefined;
        const headers =
          incoming.headers && typeof incoming.headers === 'object'
            ? Object.fromEntries(
                Object.entries(incoming.headers).map(([key, value]) => {
                  if (
                    value === MASKED_SECRET &&
                    SENSITIVE_HEADER_NAMES.has(key.toLowerCase()) &&
                    prev?.headers?.[key]
                  ) {
                    return [key, prev.headers[key]];
                  }
                  return [key, value];
                }),
              )
            : incoming.headers;
        const url =
          incoming.url && prev?.url && incoming.url.trim() === redactUrlForResponse(prev.url)
            ? prev.url
            : incoming.url.trim();
        if (url) {
          assertSafeWebhookUrl(url);
        }
        return {
          ...incoming,
          url,
          token,
          headers,
        };
      })
    : current.webhooks;

  let nextGithubToken = current.githubToken;
  if ('githubToken' in nextConfig) {
    if (nextConfig.githubToken === MASKED_SECRET) {
      nextGithubToken = current.githubToken;
    } else if (typeof nextConfig.githubToken === 'string' && nextConfig.githubToken.trim()) {
      nextGithubToken = nextConfig.githubToken.trim();
    } else {
      nextGithubToken = undefined;
    }
  }

  const nextRepoRules =
    nextConfig.repoRules && typeof nextConfig.repoRules === 'object'
      ? nextConfig.repoRules
      : current.repoRules;
  for (const [repoKey, rule] of Object.entries(nextRepoRules)) {
    if (!rule || typeof rule !== 'object') continue;
    if (rule.version_include_regex && !isSafeVersionRegex(rule.version_include_regex)) {
      throw new InvalidRuleRegexError(`Unsafe or invalid include regex for ${repoKey}`);
    }
    if (rule.version_exclude_regex && !isSafeVersionRegex(rule.version_exclude_regex)) {
      throw new InvalidRuleRegexError(`Unsafe or invalid exclude regex for ${repoKey}`);
    }
  }

  const merged: ServerReleaseMonitorConfig = {
    ...current,
    ...nextConfig,
    intervalMinutes: clampIntervalMinutes(nextConfig.intervalMinutes ?? current.intervalMinutes),
    quietHours: {
      ...current.quietHours,
      ...(nextConfig.quietHours || {}),
    },
    periodicDigest: {
      ...DEFAULT_SERVER_PERIODIC_DIGEST_CONFIG,
      ...(current.periodicDigest || {}),
      ...(nextConfig.periodicDigest || {}),
    },
    webhooks: nextWebhooks,
    repos: Array.isArray(nextConfig.repos)
      ? nextConfig.repos.filter(
          (repo) =>
            repo &&
            typeof repo.id === 'number' &&
            Number.isFinite(repo.id) &&
            typeof repo.full_name === 'string',
        )
      : current.repos,
    repoRules: nextRepoRules,
    githubToken: nextGithubToken,
  };

  const toPersist: Record<string, unknown> = {
    ...merged,
    githubToken: undefined,
    githubTokenEncrypted: merged.githubToken
      ? encrypt(merged.githubToken, config.encryptionKey)
      : undefined,
    webhooks: merged.webhooks.map((ch) => ({
      ...ch,
      url: ch.url ? encrypt(ch.url, config.encryptionKey) : '',
      token: ch.token ? encrypt(ch.token, config.encryptionKey) : undefined,
      headers: ch.headers
        ? Object.fromEntries(
            Object.entries(ch.headers).map(([key, value]) => [
              key,
              SENSITIVE_HEADER_NAMES.has(key.toLowerCase()) && typeof value === 'string' && value
                ? encrypt(value, config.encryptionKey)
                : value,
            ]),
          )
        : undefined,
    })),
  };

  const db = getDb();
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(CONFIG_SETTING_KEY, JSON.stringify(toPersist));
  return merged;
}

export function loadServerMonitorHealth(): Record<string, ServerRepoMonitorHealth> {
  try {
    const db = getDb();
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(HEALTH_SETTING_KEY) as
      { value?: string } | undefined;
    if (!row?.value) return {};
    const parsed = JSON.parse(row.value);
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, ServerRepoMonitorHealth>)
      : {};
  } catch {
    return {};
  }
}

export function saveServerMonitorHealth(health: Record<string, ServerRepoMonitorHealth>): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(HEALTH_SETTING_KEY, JSON.stringify(health));
}

const RELEASE_POLL_CONCURRENCY = 5;
const WEBHOOK_CHANNEL_CONCURRENCY = 4;
const EXISTING_RELEASE_QUERY_CHUNK_SIZE = 500;

function isGitHubRateLimitResponse(res: Response): boolean {
  return (
    res.status === 429 ||
    (res.status === 403 &&
      (res.headers.get('x-ratelimit-remaining') === '0' || Boolean(res.headers.get('retry-after'))))
  );
}

function queryExistingReleaseIds(
  db: ReturnType<typeof getDb>,
  candidateIds: readonly number[],
): Set<number> {
  const existing = new Set<number>();
  if (candidateIds.length === 0) return existing;

  for (let i = 0; i < candidateIds.length; i += EXISTING_RELEASE_QUERY_CHUNK_SIZE) {
    const chunk = candidateIds.slice(i, i + EXISTING_RELEASE_QUERY_CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(', ');
    const rows = db
      .prepare(`SELECT id FROM releases WHERE id IN (${placeholders})`)
      .all(...chunk) as Array<{ id: number }>;
    for (const row of rows) {
      existing.add(row.id);
    }
  }
  return existing;
}

class ReleaseMonitorScheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private isRunning = false;
  private stopped = false;
  private lastRunAt: string | null = null;

  start(): void {
    this.stop();
    this.stopped = false;
    const cfg = loadServerMonitorConfig();
    if (!cfg.enabled) return;
    const intervalMinutes = clampIntervalMinutes(cfg.intervalMinutes);
    const intervalMs = intervalMinutes * 60 * 1000;
    this.timer = setInterval(() => {
      void this.runOnce();
    }, intervalMs);
    this.timer.unref?.();
    logger.info('releaseMonitor', `Scheduler started (interval: ${intervalMinutes}m)`);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  restart(): void {
    this.start();
  }

  getStatus() {
    const cfg = loadServerMonitorConfig();
    const health = loadServerMonitorHealth();
    return {
      enabled: cfg.enabled,
      intervalMinutes: cfg.intervalMinutes,
      isRunning: this.isRunning,
      lastRunAt: this.lastRunAt,
      repoCount: cfg.repos.length,
      health,
    };
  }

  async runOnce(): Promise<{
    checkedCount: number;
    notModifiedCount: number;
    newReleaseCount: number;
    errorCount: number;
  }> {
    if (this.isRunning) {
      return { checkedCount: 0, notModifiedCount: 0, newReleaseCount: 0, errorCount: 0 };
    }
    this.isRunning = true;
    this.stopped = false;
    this.lastRunAt = new Date().toISOString();
    let checkedCount = 0;
    let notModifiedCount = 0;
    let newReleaseCount = 0;
    let errorCount = 0;

    try {
      const cfg = loadServerMonitorConfig();
      const health = loadServerMonitorHealth();
      const db = getDb();
      const candidates: Array<{ id: number; record: Record<string, unknown> }> = [];
      const seenCandidateIds = new Set<number>();
      const nowIso = new Date().toISOString();
      let rateLimited = false;

      const checkOne = async (repo: ServerReleaseMonitorConfig['repos'][number]): Promise<void> => {
        if (this.stopped || rateLimited) return;
        const parts = repo.full_name.split('/');
        if (parts.length !== 2) return;
        const [owner, name] = parts;
        if (!isValidRepoSegment(owner) || !isValidRepoSegment(name)) return;
        checkedCount++;
        const repoKey = repo.full_name.toLowerCase();
        const prevEtag = health[repoKey]?.last_etag;
        const headers: Record<string, string> = {
          Accept: 'application/vnd.github.v3+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'GitHubStarsManager-Server',
        };
        if (cfg.githubToken) {
          headers.Authorization = `Bearer ${cfg.githubToken}`;
        }
        if (prevEtag) {
          headers['If-None-Match'] = prevEtag;
        }

        try {
          const res = await fetch(
            `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/releases?page=1&per_page=10`,
            { headers, signal: AbortSignal.timeout(GITHUB_POLL_TIMEOUT_MS) },
          );
          const nextEtag = res.headers.get('etag') || prevEtag;
          if (res.status === 304) {
            notModifiedCount++;
            health[repoKey] = {
              monitor_status: 'ok',
              last_etag: nextEtag,
              last_checked_at: nowIso,
            };
            return;
          }
          if (!res.ok) {
            if (isGitHubRateLimitResponse(res)) {
              rateLimited = true;
            }
            errorCount++;
            health[repoKey] = {
              monitor_status: 'error',
              last_etag: prevEtag,
              last_checked_at: nowIso,
              last_error_message: `HTTP ${res.status} ${res.statusText}`,
            };
            return;
          }
          const rawList = (await res.json()) as Array<{
            id: number;
            tag_name: string;
            name?: string;
            body?: string;
            html_url: string;
            published_at?: string | null;
            prerelease?: boolean;
            draft?: boolean;
            assets?: unknown[];
            zipball_url?: string;
            tarball_url?: string;
          }>;
          const valid = (Array.isArray(rawList) ? rawList : []).filter(
            (item) => item.draft !== true && typeof item.published_at === 'string',
          );
          const compiledRule = compileServerRepoRule(cfg.includePreRelease, cfg.repoRules[repoKey]);
          const matched = valid.filter((item) => matchesCompiledServerRepoRule(item, compiledRule));

          health[repoKey] = {
            monitor_status: valid.length > 0 ? 'ok' : 'no_releases',
            last_etag: nextEtag,
            last_checked_at: nowIso,
          };

          for (const rel of matched) {
            if (!seenCandidateIds.has(rel.id)) {
              seenCandidateIds.add(rel.id);
              candidates.push({
                id: rel.id,
                record: {
                  id: rel.id,
                  tag_name: rel.tag_name,
                  name: rel.name || rel.tag_name,
                  body: rel.body || '',
                  html_url: rel.html_url,
                  published_at: rel.published_at,
                  prerelease: Boolean(rel.prerelease),
                  draft: false,
                  is_read: false,
                  assets: rel.assets || [],
                  zipball_url: rel.zipball_url,
                  tarball_url: rel.tarball_url,
                  repository: {
                    id: repo.id,
                    full_name: repo.full_name,
                    name,
                  },
                },
              });
            }
          }
        } catch (err) {
          errorCount++;
          health[repoKey] = {
            monitor_status: 'error',
            last_etag: prevEtag,
            last_checked_at: nowIso,
            last_error_message: err instanceof Error ? err.message : String(err),
          };
        }
      };

      let repoCursor = 0;
      const pollWorkers = Array.from(
        { length: Math.min(RELEASE_POLL_CONCURRENCY, cfg.repos.length) },
        async () => {
          while (repoCursor < cfg.repos.length && !this.stopped && !rateLimited) {
            const repo = cfg.repos[repoCursor];
            repoCursor += 1;
            await checkOne(repo);
          }
        },
      );
      await Promise.all(pollWorkers);

      if (!this.stopped) {
        saveServerMonitorHealth(health);
      }

      if (candidates.length > 0 && !this.stopped) {
        const existingIds = queryExistingReleaseIds(
          db,
          candidates.map((item) => item.id),
        );
        const discovered = candidates
          .filter((item) => !existingIds.has(item.id))
          .map((item) => item.record);

        if (discovered.length > 0) {
          newReleaseCount = discovered.length;
          db.transaction(() =>
            upsertReleases(db, discovered, {
              allowStringifiedAssets: false,
              repoFieldPrecedence: 'nestedFirst',
            }),
          )();

          if (!isServerInQuietHours(cfg.quietHours)) {
            const enabledChannels = cfg.webhooks.filter((ch) => ch.enabled && ch.url.trim());
            const payloads: ServerReleasePayload[] =
              cfg.aggregateSummary && discovered.length > 1
                ? [buildServerAggregateSummaryPayload(discovered, nowIso)]
                : discovered.map((item) => ({
                    repo: (item.repository as { full_name: string }).full_name,
                    tag: String(item.tag_name || ''),
                    name: String(item.name || item.tag_name || ''),
                    url: String(item.html_url || ''),
                    published_at: String(item.published_at || nowIso),
                    summary: String(item.body || '').slice(0, 260),
                  }));

            let channelCursor = 0;
            const webhookWorkers = Array.from(
              { length: Math.min(WEBHOOK_CHANNEL_CONCURRENCY, enabledChannels.length) },
              async () => {
                while (channelCursor < enabledChannels.length && !this.stopped) {
                  const channel = enabledChannels[channelCursor];
                  channelCursor += 1;
                  for (const payload of payloads) {
                    if (this.stopped) break;
                    await sendServerWebhook(channel, payload);
                  }
                }
              },
            );
            await Promise.all(webhookWorkers);
          }
        }
      }

      // Scheduled periodic digest delivery
      if (
        !this.stopped &&
        cfg.periodicDigest &&
        isServerPeriodicDigestDue(cfg.periodicDigest) &&
        !isServerInQuietHours(cfg.quietHours)
      ) {
        const enabledChannels = cfg.webhooks.filter((ch) => ch.enabled && ch.url.trim());
        if (enabledChannels.length > 0) {
          const windowDays = cfg.periodicDigest.cadence === 'weekly' ? 7 : 1;
          const cutoffIso = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000).toISOString();
          const enabledRepoKeys = new Set(cfg.repos.map((repo) => repo.full_name.toLowerCase()));
          const placeholders = cfg.repos.map(() => '?').join(', ');
          const recentRows =
            cfg.repos.length > 0
              ? (db
                  .prepare(
                    `SELECT id, tag_name, name, body, published_at, html_url, repo_full_name, prerelease, draft, is_read
                     FROM releases
                     WHERE published_at >= ?
                       AND draft = 0
                       AND LOWER(repo_full_name) IN (${placeholders})
                       ${cfg.periodicDigest.includeUnreadOnly ? 'AND is_read = 0' : ''}
                     ORDER BY published_at DESC
                     LIMIT 60`,
                  )
                  .all(cutoffIso, ...cfg.repos.map((repo) => repo.full_name)) as Array<
                  Record<string, unknown>
                >)
              : [];

          const filteredRows = recentRows.filter((item) => {
            const repoName = String(item.repo_full_name || '').toLowerCase();
            if (!enabledRepoKeys.has(repoName)) return false;
            const rule = cfg.repoRules[repoName];
            return matchesServerRepoRule(
              {
                tag_name: String(item.tag_name || ''),
                name: String(item.name || ''),
                prerelease: item.prerelease === 1 || item.prerelease === true,
              },
              cfg.includePreRelease,
              rule,
            );
          });

          if (filteredRows.length > 0) {
            const digestPayload = buildServerPeriodicDigestPayload(
              filteredRows,
              cfg.periodicDigest.cadence,
              nowIso,
            );
            let delivered = false;
            for (const channel of enabledChannels) {
              if (this.stopped) break;
              const result = await sendServerWebhook(channel, digestPayload);
              delivered = delivered || result.ok;
            }
            if (delivered) {
              saveServerMonitorConfig({
                periodicDigest: {
                  ...cfg.periodicDigest,
                  lastGeneratedAt: nowIso,
                },
              });
            }
          }
        }
      }
    } catch (err) {
      logger.warn('releaseMonitor', 'Background poll run failed', err);
    } finally {
      this.isRunning = false;
    }

    return { checkedCount, notModifiedCount, newReleaseCount, errorCount };
  }
}

export const releaseMonitorScheduler = new ReleaseMonitorScheduler();
