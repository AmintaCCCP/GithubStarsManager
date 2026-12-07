export interface BuildAiTargetInput {
  apiType: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  reasoningEffort: string | null;
  requestBody: Record<string, unknown>;
}

export interface BuiltAiRequestTarget {
  targetUrl: string;
  headers: Record<string, string>;
  effectiveRequestBody: Record<string, unknown>;
  timeout: number;
}

export function normalizeReasoningEffort(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed === 'minimal' ? 'low' : trimmed;
}

export function buildApiUrl(baseUrl: string, pathWithVersion: string): string {
  const baseUrlWithSlash = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const versionPrefix = pathWithVersion.split('/')[0] || '';

  try {
    const base = new URL(baseUrlWithSlash);
    const basePath = base.pathname.replace(/\/$/, '');

    // 检测 baseUrl 是否已经以任何版本号结尾（v1, v2, v3, v1beta, v1alpha 等）
    const anyVersionPattern = /\/v\d+(?:beta|alpha)?$/;
    const hasVersionInBase = anyVersionPattern.test(basePath);

    if (hasVersionInBase) {
      const endpointPath = pathWithVersion.includes('/')
        ? pathWithVersion.split('/').slice(1).join('/')
        : pathWithVersion;
      return new URL(endpointPath, baseUrlWithSlash).toString();
    }

    if (versionPrefix) {
      if (basePath.endsWith(`/${versionPrefix}`) && pathWithVersion.startsWith(`${versionPrefix}/`)) {
        const rest = pathWithVersion.slice(versionPrefix.length + 1);
        return new URL(rest, baseUrlWithSlash).toString();
      }
    }

    return new URL(pathWithVersion, baseUrlWithSlash).toString();
  } catch {
    return `${baseUrlWithSlash}${pathWithVersion}`;
  }
}

export function completeOpenAiCompatibleUrl(baseUrl: string): string {
  let trimmed = baseUrl;
  while (trimmed.endsWith('/')) trimmed = trimmed.slice(0, -1);
  try {
    const url = new URL(trimmed);
    const pathname = url.pathname.replace(/\/$/, '');
    if (/^\/v\d+(?:beta|alpha)?$/i.test(pathname)) {
      url.pathname = `${pathname}/chat/completions`;
      return url.toString();
    }
  } catch {
    // 非 URL 形式保持原样，由请求阶段报错。
  }
  return trimmed;
}

export function isOpenAiStyleApiType(apiType: string): boolean {
  return (
    apiType === 'openai'
    || apiType === 'openai-responses'
    || apiType === 'openai-compatible'
    || apiType === 'deepseek'
    || apiType === 'mimo'
  );
}

/**
 * 统一构造服务端转发或后台分析任务所需的上游 AI URL、请求头与请求体。
 */
export function buildAiRequestTarget(input: BuildAiTargetInput): BuiltAiRequestTarget {
  const { apiType, baseUrl, apiKey, model, reasoningEffort, requestBody } = input;
  let targetUrl: string;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };

  if (isOpenAiStyleApiType(apiType)) {
    targetUrl = apiType === 'openai-compatible'
      ? completeOpenAiCompatibleUrl(baseUrl)
      : buildApiUrl(baseUrl, apiType === 'openai-responses' ? 'v1/responses' : 'v1/chat/completions');
    headers.Authorization = `Bearer ${apiKey}`;
  } else if (apiType === 'claude') {
    targetUrl = buildApiUrl(baseUrl, 'v1/messages');
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
  } else {
    const rawModel = model.trim();
    const modelName = rawModel.startsWith('models/') ? rawModel.slice('models/'.length) : rawModel;
    const path = `v1beta/models/${encodeURIComponent(modelName)}:generateContent`;
    targetUrl = buildApiUrl(baseUrl, path);
    const urlObj = new URL(targetUrl);
    urlObj.searchParams.set('key', apiKey);
    targetUrl = urlObj.toString();
  }

  const isDeepSeekReasoner = model.trim() === 'deepseek-reasoner';
  const trimmedEffort = typeof reasoningEffort === 'string' ? reasoningEffort.trim() : '';
  const effectiveRequestBody = (
    trimmedEffort
    && !isDeepSeekReasoner
    && typeof requestBody === 'object'
    && requestBody !== null
    && isOpenAiStyleApiType(apiType)
    && !('reasoning' in requestBody)
  )
    ? { ...requestBody, reasoning: { effort: trimmedEffort } }
    : requestBody;

  const timeout = apiType === 'openai-responses' || !!trimmedEffort ? 600000 : 60000;

  return { targetUrl, headers, effectiveRequestBody, timeout };
}
