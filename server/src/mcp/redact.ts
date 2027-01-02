/**
 * MCP payload & inline text redaction for the self-hosted backend.
 * Mirrors electron/mcpLocalServer.js redaction rules so desktop and backend
 * MCP modes enforce identical privacy guarantees when redactSensitive is enabled.
 */
import { maskEmail, maskSecret, redactUrl } from '../services/logSanitizer.js';

const MCP_SENSITIVE_KEY_RE =
  /(?:^|[_-])(?:api[_-]?key|password|passwd|pwd|secret|token|authorization|credentials|cookie)(?:$|[_-])|(?:ApiKey|Password|Passwd|Secret|Token|Authorization|Credentials|Cookie)$/i;

const MCP_INLINE_KEY_VALUE_RE =
  /(?<![A-Za-z0-9])(password|passwd|pwd|secret|token|api[_-]?key)(\s*[:=]\s*)\S+/gi;
const AWS_ACCESS_KEY_RE = /\b(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Z])/g;
const GOOGLE_API_KEY_RE = /\bAIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])/g;
const GITHUB_TOKEN_INLINE_RE = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g;
const GSM_MCP_TOKEN_INLINE_RE = /\bgsm_mcp_[A-Za-z0-9_-]{12,}\b/g;
const OPENAI_STYLE_KEY_INLINE_RE = /\bsk-[A-Za-z0-9_-]{16,}\b/g;
const BEARER_INLINE_RE = /\b(Bearer\s+)([A-Za-z0-9._~+/=-]{8,})/gi;
const BASIC_INLINE_RE = /\b(Basic\s+)([A-Za-z0-9+/=]{8,})/gi;
const EMAIL_INLINE_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

export function redactMcpInline(text: string): string {
  const parts = String(text ?? '').split(/((?:https?|socks[45]?h?):\/\/[^\s"'<>]+)/gi);
  return parts
    .map((part, index) => {
      if (index % 2 === 1) return redactUrl(part);
      return part
        .replace(GITHUB_TOKEN_INLINE_RE, (match) => maskSecret(match))
        .replace(GSM_MCP_TOKEN_INLINE_RE, (match) => maskSecret(match))
        .replace(OPENAI_STYLE_KEY_INLINE_RE, (match) => maskSecret(match))
        .replace(
          BEARER_INLINE_RE,
          (_match, prefix: string, token: string) => `${prefix}${maskSecret(token)}`,
        )
        .replace(BASIC_INLINE_RE, (_match, prefix: string) => `${prefix}***`)
        .replace(
          MCP_INLINE_KEY_VALUE_RE,
          (_match, key: string, separator: string) => `${key}${separator}***`,
        )
        .replace(AWS_ACCESS_KEY_RE, (match) => maskSecret(match))
        .replace(GOOGLE_API_KEY_RE, (match) => maskSecret(match))
        .replace(EMAIL_INLINE_RE, (match) => maskEmail(match));
    })
    .join('');
}

export function redactMcpPayload(input: unknown, seen: Set<object> = new Set()): unknown {
  if (input === null || input === undefined) return input;
  if (typeof input === 'string') return redactMcpInline(input);
  if (typeof input !== 'object') return input;
  if (seen.has(input)) return '[Circular]';
  seen.add(input);
  if (Array.isArray(input)) {
    const arr = input.map((item) => redactMcpPayload(item, seen));
    seen.delete(input);
    return arr;
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (MCP_SENSITIVE_KEY_RE.test(key)) {
      out[key] = typeof value === 'string' ? maskSecret(value) : '****';
    } else {
      out[key] = redactMcpPayload(value, seen);
    }
  }
  seen.delete(input);
  return out;
}
