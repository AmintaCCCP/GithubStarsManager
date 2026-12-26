export type ReleaseSummaryErrorKind =
  'auth' | 'rate_limit' | 'timeout' | 'network' | 'server' | 'config' | 'unknown';

interface AIRequestErrorLike {
  name: string;
  status: number;
  retryAfterMs?: number;
  isRateLimit?: boolean;
}

function isAIRequestErrorLike(error: unknown): error is Error & AIRequestErrorLike {
  if (!(error instanceof Error)) return false;
  const candidate = error as Partial<AIRequestErrorLike>;
  return candidate.name === 'AIRequestError' && typeof candidate.status === 'number';
}

export interface ReleaseSummaryErrorInfo {
  kind: ReleaseSummaryErrorKind;
  status?: number;
  retryAfterSeconds?: number;
  detail: string;
  canOpenAISettings: boolean;
}

const MAX_DETAIL_LENGTH = 800;

function sanitizeDetail(raw: string): string {
  const cleaned = raw
    // Redact Bearer / sk- / ghp_ tokens if echoed back by upstream gateways
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED]')
    .replace(/\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{10,})\b/g, '[REDACTED]')
    .trim();
  if (cleaned.length <= MAX_DETAIL_LENGTH) return cleaned;
  return `${cleaned.slice(0, MAX_DETAIL_LENGTH)}…`;
}

/**
 * 将 Release AI 摘要异常归类为结构化诊断信息，供 ReleaseCard 与 RepositoryReleaseSheet 统一展示。
 */
export function classifyReleaseSummaryError(error: unknown): ReleaseSummaryErrorInfo {
  const rawMessage = error instanceof Error ? error.message : String(error ?? '');
  const detail = sanitizeDetail(rawMessage);
  const lower = rawMessage.toLowerCase();

  if (isAIRequestErrorLike(error)) {
    const status = error.status;
    if (status === 401 || status === 403) {
      return {
        kind: 'auth',
        status,
        detail,
        canOpenAISettings: true,
      };
    }
    if (error.isRateLimit || status === 429) {
      const retryAfterSeconds =
        typeof error.retryAfterMs === 'number' && error.retryAfterMs > 0
          ? Math.ceil(error.retryAfterMs / 1000)
          : undefined;
      return {
        kind: 'rate_limit',
        status: 429,
        ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
        detail,
        canOpenAISettings: false,
      };
    }
    if (status >= 500 && status <= 599) {
      return {
        kind: 'server',
        status,
        detail,
        canOpenAISettings: false,
      };
    }
    if (status === 400 || status === 404) {
      return {
        kind: 'config',
        status,
        detail,
        canOpenAISettings: true,
      };
    }
  }

  if (
    lower.includes('401') ||
    lower.includes('403') ||
    lower.includes('unauthorized') ||
    lower.includes('invalid api key') ||
    lower.includes('incorrect api key') ||
    lower.includes('authentication')
  ) {
    return {
      kind: 'auth',
      detail,
      canOpenAISettings: true,
    };
  }

  if (
    lower.includes('429') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests') ||
    lower.includes('quota')
  ) {
    return {
      kind: 'rate_limit',
      detail,
      canOpenAISettings: false,
    };
  }

  if (lower.includes('timeout') || lower.includes('timed out') || lower.includes('etimedout')) {
    return {
      kind: 'timeout',
      detail,
      canOpenAISettings: false,
    };
  }

  if (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound') ||
    lower.includes('fetch failed') ||
    lower.includes('network')
  ) {
    return {
      kind: 'network',
      detail,
      canOpenAISettings: true,
    };
  }

  if (
    lower.includes('model not found') ||
    lower.includes('no active ai') ||
    lower.includes('api key') ||
    lower.includes('not configured')
  ) {
    return {
      kind: 'config',
      detail,
      canOpenAISettings: true,
    };
  }

  if (
    /\b50[0-4]\b/.test(lower) ||
    lower.includes('bad gateway') ||
    lower.includes('service unavailable')
  ) {
    return {
      kind: 'server',
      detail,
      canOpenAISettings: false,
    };
  }

  return {
    kind: 'unknown',
    detail,
    canOpenAISettings: false,
  };
}
