/**
 * Lightweight local MCP HTTP server for Electron (read-only tools over JSON-RPC).
 * Implements a practical subset of Streamable HTTP / JSON responses for local agents.
 * Does not depend on @modelcontextprotocol/sdk so the desktop shell stays lean.
 */
const http = require('node:http');
const crypto = require('node:crypto');
const { version: MCP_SERVER_VERSION } = require('../package.json');
const {
  MAX_RELEASES_PER_REPO_EVIDENCE,
  buildBatchLookupResult,
  buildRepoEvidence,
  buildRepositoryEmbeddingText,
  buildStats,
  filterVectorCandidates,
  formatLatestCachedRelease,
  hasActiveVectorFilters,
  projectRepo,
  searchRepositories,
} = require('./mcpDiscovery');

const {
  maskSecret,
  redactInline: baseRedactInline,
  redactUrl,
  sanitizeError,
} = require('./redact');

const MCP_SENSITIVE_KEY_RE =
  /(?:^|[_-])(?:api[_-]?key|password|passwd|pwd|secret|token|authorization|credentials|cookie)(?:$|[_-])|(?:ApiKey|Password|Passwd|Secret|Token|Authorization|Credentials|Cookie)$/i;
const MCP_INLINE_KEY_VALUE_RE =
  /(?<![A-Za-z0-9])(password|passwd|pwd|secret|token|api[_-]?key)(\s*[:=]\s*)\S+/gi;
const AWS_ACCESS_KEY_RE = /\b(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Z])/g;
const GOOGLE_API_KEY_RE = /\bAIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])/g;

function redactInline(text) {
  const parts = String(text ?? '').split(/((?:https?|socks[45]?h?):\/\/[^\s"'<>]+)/gi);
  return parts
    .map((part, index) => {
      if (index % 2 === 1) return redactUrl(part);
      return baseRedactInline(part)
        .replace(MCP_INLINE_KEY_VALUE_RE, (_match, key, separator) => `${key}${separator}***`)
        .replace(AWS_ACCESS_KEY_RE, (match) => maskSecret(match))
        .replace(GOOGLE_API_KEY_RE, (match) => maskSecret(match));
    })
    .join('');
}

function redactMcpPayload(input, seen = new Set()) {
  if (input === null || input === undefined) return input;
  if (typeof input === 'string') return redactInline(input);
  if (typeof input !== 'object') return input;
  if (seen.has(input)) return '[Circular]';
  seen.add(input);
  if (Array.isArray(input)) {
    const arr = input.map((v) => redactMcpPayload(v, seen));
    seen.delete(input);
    return arr;
  }
  const out = {};
  for (const [key, value] of Object.entries(input)) {
    if (MCP_SENSITIVE_KEY_RE.test(key)) {
      out[key] = typeof value === 'string' ? maskSecret(value) : '****';
    } else {
      out[key] = redactMcpPayload(value, seen);
    }
  }
  seen.delete(input);
  return out;
}
const MCP_BATCH_LIMIT = 50;
const VECTOR_CANDIDATE_LIMIT = 50;
const MAX_RELEASE_BODY_LENGTH = 8000;
const MAX_SNIPPET_CODE_LENGTH = 16000;
const MAX_CURATION_HISTORY = 50;
const DEFAULT_APPROVAL_TIMEOUT_MS = 60_000;

const DEFAULT_MCP_TOOL_DOMAINS = Object.freeze({
  repos: true,
  releases: true,
  snippets: true,
  localWorkspace: true,
  curationWrite: false,
});

const DEFAULT_MCP_WRITE_POLICY = 'disabled';

const TOOL_DOMAIN_MAP = Object.freeze({
  gsm_search_repos: 'repos',
  gsm_get_repo: 'repos',
  gsm_get_repos: 'repos',
  gsm_get_repo_evidence: 'repos',
  gsm_list_categories: 'repos',
  gsm_list_repos_by_category: 'repos',
  gsm_stats: 'repos',
  gsm_find_similar_repos: 'repos',
  gsm_vector_search: 'repos',
  gsm_list_releases: 'releases',
  gsm_get_release_notes: 'releases',
  gsm_search_snippets: 'snippets',
  gsm_get_snippet: 'snippets',
  gsm_list_local_workspaces: 'localWorkspace',
  gsm_get_local_workspace: 'localWorkspace',
  gsm_update_repo_curation: 'curationWrite',
  gsm_save_local_snippet: 'curationWrite',
});

function normalizeMcpDomains(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  return {
    repos: typeof input.repos === 'boolean' ? input.repos : DEFAULT_MCP_TOOL_DOMAINS.repos,
    releases:
      typeof input.releases === 'boolean' ? input.releases : DEFAULT_MCP_TOOL_DOMAINS.releases,
    snippets:
      typeof input.snippets === 'boolean' ? input.snippets : DEFAULT_MCP_TOOL_DOMAINS.snippets,
    localWorkspace:
      typeof input.localWorkspace === 'boolean'
        ? input.localWorkspace
        : DEFAULT_MCP_TOOL_DOMAINS.localWorkspace,
    curationWrite:
      typeof input.curationWrite === 'boolean'
        ? input.curationWrite
        : DEFAULT_MCP_TOOL_DOMAINS.curationWrite,
  };
}

function normalizeMcpWritePolicy(raw) {
  if (raw === 'disabled' || raw === 'confirm' || raw === 'safe_auto') {
    return raw;
  }
  return DEFAULT_MCP_WRITE_POLICY;
}

function projectRepoWithCuration(repo, summaryMaxLength, repoOverrides) {
  const override = repoOverrides?.get(String(repo.id));
  const merged = override ? { ...repo, ...override } : repo;
  const projected = projectRepo(merged, summaryMaxLength);
  return {
    ...projected,
    custom_notes: merged.custom_notes || null,
    custom_alias: merged.custom_alias || null,
    adoption_status: merged.adoption_status || null,
    last_edited: merged.last_edited || null,
  };
}

function clampPagination(limitRaw, offsetRaw, defaultLimit = 20, maxLimit = 100) {
  const limit = Math.min(maxLimit, Math.max(1, Number(limitRaw) || defaultLimit));
  const offset = Math.max(0, Number(offsetRaw) || 0);
  return { limit, offset };
}

function truncateText(text, maxLength) {
  const str = typeof text === 'string' ? text : '';
  if (str.length <= maxLength) return str;
  return `${str.slice(0, maxLength)}…`;
}

function extractSnippetFiles(rawFiles) {
  if (Array.isArray(rawFiles)) {
    return rawFiles
      .filter((file) => file && typeof file === 'object')
      .map((file) => ({
        filename: String(file.filename || ''),
        language: typeof file.language === 'string' && file.language ? file.language : null,
        size:
          typeof file.size === 'number'
            ? file.size
            : typeof file.content === 'string'
              ? Buffer.byteLength(file.content, 'utf8')
              : 0,
        content: typeof file.content === 'string' ? file.content : '',
      }));
  }
  if (rawFiles && typeof rawFiles === 'object') {
    return Object.entries(rawFiles)
      .filter(([, file]) => file && typeof file === 'object')
      .map(([name, file]) => ({
        filename: String(file.filename || name || ''),
        language: typeof file.language === 'string' && file.language ? file.language : null,
        size:
          typeof file.size === 'number'
            ? file.size
            : typeof file.content === 'string'
              ? Buffer.byteLength(file.content, 'utf8')
              : 0,
        content: typeof file.content === 'string' ? file.content : '',
      }));
  }
  return [];
}

function normalizeLocalSnippetRecord(snippet) {
  const id = String(snippet.id);
  const files = extractSnippetFiles(snippet.files);
  const firstFile = files[0] || {};
  const combinedCode =
    typeof snippet.content === 'string'
      ? snippet.content
      : typeof snippet.code === 'string'
        ? snippet.code
        : files
            .map((file) => file.content)
            .filter(Boolean)
            .join('\n\n');
  const filename = snippet.filename || firstFile.filename || '';
  const title = snippet.title || filename || snippet.description || id;
  const language = snippet.language || firstFile.language || '';
  const normalizedFiles =
    files.length > 0
      ? files.slice(0, 10).map((file) => ({
          filename: file.filename,
          language: file.language,
          size: file.size,
        }))
      : filename || title
        ? [
            {
              filename: filename || title,
              language: language || null,
              size: Buffer.byteLength(combinedCode, 'utf8'),
            },
          ]
        : [];
  return {
    id,
    source: 'local',
    title,
    description: snippet.description || '',
    language,
    tags: Array.isArray(snippet.tags) ? snippet.tags : [],
    code: combinedCode,
    updated_at: snippet.updatedAt || snippet.updated_at || null,
    created_at: snippet.createdAt || snippet.created_at || null,
    html_url: snippet.html_url || null,
    files: normalizedFiles,
  };
}

function collectUnifiedSnippets(snapshot, savedSnippetsMap) {
  const items = [];
  const seenIds = new Set();

  if (savedSnippetsMap && savedSnippetsMap.size > 0) {
    for (const snippet of savedSnippetsMap.values()) {
      if (!snippet || !snippet.id) continue;
      const id = String(snippet.id);
      seenIds.add(id);
      items.push(normalizeLocalSnippetRecord(snippet));
    }
  }

  const localSnippets = Array.isArray(snapshot?.localSnippets) ? snapshot.localSnippets : [];
  for (const snippet of localSnippets) {
    if (!snippet || !snippet.id) continue;
    const id = String(snippet.id);
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    items.push(normalizeLocalSnippetRecord(snippet));
  }

  const gists = Array.isArray(snapshot?.gists) ? snapshot.gists : [];
  for (const gist of gists) {
    if (!gist || !gist.id) continue;
    const id = String(gist.id);
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    const files = extractSnippetFiles(gist.files);
    const firstFile = files[0] || {};
    const combinedCode = files
      .map((f) => f.content)
      .filter(Boolean)
      .join('\n\n');
    items.push({
      id,
      source: 'gist',
      title: gist.description || firstFile.filename || id,
      description: gist.description || '',
      language: firstFile.language || '',
      tags: [],
      code: combinedCode,
      updated_at: gist.updated_at || null,
      created_at: gist.created_at || null,
      html_url: gist.html_url || null,
      files: files.slice(0, 10).map((f) => ({
        filename: f.filename,
        language: f.language,
        size: f.size,
      })),
    });
  }

  return items;
}

async function resolveLocalWorkspaces(state, snapshot) {
  if (Array.isArray(state?.localWorkspaces)) {
    return state.localWorkspaces;
  }
  if (typeof state?.scanLocalWorkspaces === 'function') {
    const scanned = await state.scanLocalWorkspaces();
    return Array.isArray(scanned) ? scanned : [];
  }
  const roots = Array.isArray(state?.localWorkspaceRoots)
    ? state.localWorkspaceRoots
    : Array.isArray(snapshot?.localWorkspaceRoots)
      ? snapshot.localWorkspaceRoots
      : [];
  if (roots.length === 0) return [];
  try {
    const { scanWorkspaceDirectories } = require('./plugins/localWorkspacePlugin');
    const result = await scanWorkspaceDirectories(roots);
    return Array.isArray(result?.repos) ? result.repos : [];
  } catch {
    return [];
  }
}

/** @type {WeakMap<object, { byId: Map<string, object>, byLowerFullName: Map<string, object>, getReleasesByRepoId: () => Map<number, { validReleases: Array<object>, latestRelease: object | null }> }>} */
const snapshotIndexCache = new WeakMap();

function buildReleasesIndex(releases) {
  /** @type {Map<number, { validDecorated: Array<{ release: object, timestamp: number, id: number }>, best: object | null, bestDate: number, bestId: number }>} */
  const buckets = new Map();
  if (Array.isArray(releases)) {
    for (const release of releases) {
      const repoId = Number(release?.repository?.id ?? release?.repo_id);
      if (!Number.isFinite(repoId)) continue;
      let bucket = buckets.get(repoId);
      if (!bucket) {
        bucket = {
          validDecorated: [],
          best: null,
          bestDate: Number.NEGATIVE_INFINITY,
          bestId: Number.NEGATIVE_INFINITY,
        };
        buckets.set(repoId, bucket);
      }

      const parsed = release.published_at
        ? Date.parse(release.published_at)
        : Number.NEGATIVE_INFINITY;
      const hasValidTimestamp = Number.isFinite(parsed);
      const candidateDate = hasValidTimestamp ? parsed : Number.NEGATIVE_INFINITY;
      const candidateId = Number(release.id || 0);

      if (
        bucket.best === null ||
        candidateDate > bucket.bestDate ||
        (candidateDate === bucket.bestDate && candidateId > bucket.bestId)
      ) {
        bucket.best = release;
        bucket.bestDate = candidateDate;
        bucket.bestId = candidateId;
      }

      if (hasValidTimestamp) {
        bucket.validDecorated.push({ release, timestamp: parsed, id: candidateId });
      }
    }
  }

  /** @type {Map<number, { validReleases: Array<object>, latestRelease: object | null }>} */
  const releasesByRepoId = new Map();
  for (const [repoId, bucket] of buckets) {
    bucket.validDecorated.sort(
      (left, right) => right.timestamp - left.timestamp || right.id - left.id,
    );
    const validReleases = bucket.validDecorated
      .slice(0, MAX_RELEASES_PER_REPO_EVIDENCE)
      .map((item) => item.release);
    releasesByRepoId.set(repoId, {
      validReleases,
      latestRelease: formatLatestCachedRelease(bucket.best),
    });
  }
  return releasesByRepoId;
}

function getSnapshotIndex(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') {
    const emptyReleases = new Map();
    return {
      byId: new Map(),
      byLowerFullName: new Map(),
      getReleasesByRepoId: () => emptyReleases,
    };
  }

  const cached = snapshotIndexCache.get(snapshot);
  if (cached) return cached;

  const repos = Array.isArray(snapshot.repositories) ? snapshot.repositories : [];
  const byId = new Map();
  const byLowerFullName = new Map();
  for (const repo of repos) {
    if (!repo) continue;
    const idKey = String(repo.id);
    if (!byId.has(idKey)) byId.set(idKey, repo);
    if (repo.full_name) {
      const lowerFullName = String(repo.full_name).toLowerCase();
      if (!byLowerFullName.has(lowerFullName)) byLowerFullName.set(lowerFullName, repo);
    }
  }

  let releasesByRepoId = null;
  const index = {
    byId,
    byLowerFullName,
    getReleasesByRepoId() {
      if (releasesByRepoId === null) {
        releasesByRepoId = buildReleasesIndex(snapshot.releases);
      }
      return releasesByRepoId;
    },
  };
  snapshotIndexCache.set(snapshot, index);
  return index;
}

function redactSecretSnippet(text, secret, maxLength) {
  if (!text) return '';
  let cleaned = String(text).slice(0, Math.max(maxLength * 4, 1024));
  if (secret && secret.length >= 4) {
    cleaned = cleaned.split(secret).join('***');
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) {
      cleaned = cleaned.split(encoded).join('***');
    }
  }
  return cleaned.slice(0, maxLength);
}

function getVectorAvailability(snapshot) {
  const vs = snapshot?.vectorSearchConfig;
  if (!vs || !vs.enabled) {
    return { available: false, reason: 'vector_search_disabled' };
  }
  const workerUrl = String(vs.workerUrl || '').trim();
  if (!workerUrl) {
    return { available: false, reason: 'worker_url_missing' };
  }
  const emb = vs.embedding;
  if (!emb || !emb.model) {
    return { available: false, reason: 'embedding_config_missing' };
  }
  const apiType = emb.apiType || 'openai';
  if (apiType !== 'ollama' && !emb.apiKey) {
    return { available: false, reason: 'embedding_api_key_missing' };
  }
  return {
    available: true,
    reason: null,
    embeddingModel: emb.model,
    workerUrl,
  };
}

function getMcpToolAvailability(vectorAvailable, options = {}) {
  const domains = normalizeMcpDomains(options.domains);
  const writePolicy = normalizeMcpWritePolicy(options.writePolicy);
  const enabledDomains = Object.entries(domains)
    .filter(([domain, enabled]) => {
      if (!enabled) return false;
      if (domain === 'curationWrite' && writePolicy === 'disabled') return false;
      return true;
    })
    .map(([domain]) => domain);
  return {
    availableTools: getMcpToolDefinitions(vectorAvailable, { domains, writePolicy }).map(
      (tool) => tool.name,
    ),
    conditionalTools: ['gsm_find_similar_repos', 'gsm_vector_search'],
    enabledDomains,
    unavailableDomains: [],
  };
}

const FETCH_TIMEOUT_MS = 15_000;

async function fetchWithTimeout(url, init, timeoutMs = FETCH_TIMEOUT_MS) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = init?.signal ? AbortSignal.any([init.signal, timeoutSignal]) : timeoutSignal;
  return await fetch(url, { ...init, signal });
}

/**
 * Build embedding request URL/body to match app EmbeddingClient
 * (src/services/vectorSearchService.ts). Critical: siliconflow/openai use
 * `${baseUrl}/v1/embeddings` where baseUrl is typically host WITHOUT trailing /v1
 * (e.g. https://api.siliconflow.cn → .../v1/embeddings).
 */
async function embedQuery(text, emb) {
  const apiType = emb.apiType || 'openai';
  const model = emb.model || '';
  const apiKey = emb.apiKey || '';
  const baseUrl = String(emb.baseUrl || '').replace(/\/+$/, '');
  let url;
  const headers = { 'Content-Type': 'application/json' };
  let body;

  if (apiType === 'ollama') {
    // App: POST /api/embed with { model, input }
    url = `${baseUrl || 'http://127.0.0.1:11434'}/api/embed`;
    body = { model, input: [text] };
  } else if (apiType === 'gemini') {
    // App: batchEmbedContents for query purpose
    const root = baseUrl || 'https://generativelanguage.googleapis.com';
    url = `${root}/v1beta/models/${model}:batchEmbedContents`;
    if (apiKey) headers['x-goog-api-key'] = apiKey;
    body = {
      requests: [
        {
          model: `models/${model}`,
          content: { parts: [{ text }] },
          taskType: 'RETRIEVAL_QUERY',
        },
      ],
    };
  } else if (apiType === 'cohere') {
    // App: POST ${baseUrl}/v1/embed
    url = `${baseUrl || 'https://api.cohere.com'}/v1/embed`;
    headers.Authorization = `Bearer ${apiKey}`;
    body = { model, texts: [text], input_type: 'search_query' };
  } else if (apiType === 'openai-compatible') {
    // App: use baseUrl as full embeddings endpoint URL
    if (!baseUrl)
      throw new Error('openai-compatible baseUrl is required (full embeddings endpoint)');
    url = baseUrl;
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    body = { model, input: [text] };
  } else {
    // openai / siliconflow — App appends /v1/embeddings to host baseUrl
    const root =
      baseUrl ||
      (apiType === 'siliconflow' ? 'https://api.siliconflow.cn' : 'https://api.openai.com');
    // Avoid double /v1 if user already stored .../v1
    url = /\/v1$/i.test(root) ? `${root}/embeddings` : `${root}/v1/embeddings`;
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    body = { model, input: [text] };
  }

  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const snippet = redactSecretSnippet(errText, apiKey, 200);
    throw new Error(`Embedding API error ${res.status} (${apiType} ${redactUrl(url)}): ${snippet}`);
  }
  const data = await res.json();

  if (apiType === 'ollama') {
    // App: { embeddings: [[...]] }
    if (Array.isArray(data.embeddings?.[0])) return data.embeddings[0];
    if (Array.isArray(data.embedding)) return data.embedding;
    throw new Error('Ollama embedding missing');
  }
  if (apiType === 'gemini') {
    // batchEmbedContents: { embeddings: [{ values: [...] }] }
    if (Array.isArray(data.embeddings?.[0]?.values)) return data.embeddings[0].values;
    if (Array.isArray(data.embedding?.values)) return data.embedding.values;
    throw new Error('Gemini embedding missing');
  }
  if (apiType === 'cohere') {
    if (!data.embeddings?.[0]) throw new Error('Cohere embedding missing');
    return data.embeddings[0];
  }
  if (!data.data?.[0]?.embedding) throw new Error('OpenAI-compatible embedding missing');
  return data.data[0].embedding;
}

async function runVectorSearch(query, args, snapshot) {
  const availability = getVectorAvailability(snapshot);
  if (!availability.available) {
    return { available: false, reason: availability.reason || 'unavailable' };
  }

  const vs = snapshot.vectorSearchConfig;
  const emb = vs.embedding;
  const topK = Math.min(50, Math.max(1, Number(args?.topK) || vs.searchTopK || 20));
  const threshold =
    typeof args?.threshold === 'number'
      ? args.threshold
      : typeof vs.searchThreshold === 'number'
        ? vs.searchThreshold
        : 0.35;
  const filtersActive = hasActiveVectorFilters(args || {});
  const workerTopK = filtersActive ? VECTOR_CANDIDATE_LIMIT : topK;

  let vector;
  try {
    vector = await embedQuery(String(query || ''), emb);
  } catch (err) {
    const sanitized = sanitizeError(err);
    return {
      available: false,
      reason: `embedding_failed: ${sanitized.message}`,
    };
  }

  const workerUrl = String(vs.workerUrl).replace(/\/$/, '');
  const workerToken = vs.authToken || '';
  let res;
  try {
    res = await fetchWithTimeout(`${workerUrl}/query`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(workerToken ? { Authorization: `Bearer ${workerToken}` } : {}),
      },
      body: JSON.stringify({ vector, topK: workerTopK, threshold }),
    });
  } catch {
    return {
      available: false,
      reason: 'worker_query_failed',
    };
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const sanitized = sanitizeError(redactSecretSnippet(errText, workerToken, 120));
    return {
      available: false,
      reason: `worker_query_failed: ${res.status} ${sanitized.message}`,
    };
  }

  let data;
  try {
    data = await res.json();
  } catch {
    // 200 但响应体不是合法 JSON（如网关错误页）；findSimilarRepositories 依赖
    // runVectorSearch 永不 throw，异常必须折叠进声明的 { available: false } 结果
    return {
      available: false,
      reason: 'worker_query_failed',
    };
  }
  // 与 server/src/mcp/provider.ts 相同的结构校验：JSON null / matches 非数组
  // 不静默转空结果，统一返回声明的 unavailable 结果
  if (!data || !Array.isArray(data.matches)) {
    return {
      available: false,
      reason: 'worker_query_failed',
    };
  }
  const matches = data.matches;
  const { byId } = getSnapshotIndex(snapshot);

  const candidates = matches
    .map((m) => {
      const repo = byId.get(String(m.id));
      if (!repo) return null;
      return { id: String(m.id), score: Number(m.score), repository: repo };
    })
    .filter(Boolean);

  if (!filtersActive) {
    const enriched = candidates.map((candidate) => ({
      score: candidate.score,
      ...projectRepo(candidate.repository),
    }));
    return { available: true, total: enriched.length, matches: enriched };
  }

  // This is local filtering over the retrieved candidate set, not an exact
  // filtered topK over the complete Vectorize corpus. The Worker returns at
  // most VECTOR_CANDIDATE_LIMIT candidates and is intentionally unchanged.
  const filtered = filterVectorCandidates(candidates, args || {}, topK);
  const enriched = filtered.matches.map((candidate) => ({
    score: candidate.score,
    ...projectRepo(candidate.repository),
  }));

  return {
    available: true,
    total: enriched.length,
    matches: enriched,
    filtering: {
      mode: 'local_candidate_set',
      candidateLimit: VECTOR_CANDIDATE_LIMIT,
      exactCorpusFilteredTopK: false,
      candidateCount: filtered.candidateCount,
      filteredCount: filtered.filteredCount,
    },
  };
}

function getMcpToolDefinitions(vectorAvailable, options = {}) {
  const domains = normalizeMcpDomains(options.domains);
  const writePolicy = normalizeMcpWritePolicy(options.writePolicy);
  const curationWriteActive = Boolean(domains.curationWrite && writePolicy !== 'disabled');

  const tools = [
    {
      name: 'gsm_status',
      description: 'Get GithubStarsManager MCP status.',
      inputSchema: { type: 'object', properties: {} },
    },
  ];

  if (domains.repos) {
    tools.push(
      {
        name: 'gsm_search_repos',
        description: 'Keyword search over starred repositories with AI fields.',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string' },
            languages: { type: 'array', items: { type: 'string' } },
            tags: { type: 'array', items: { type: 'string' } },
            platforms: { type: 'array', items: { type: 'string' } },
            licenses: {
              type: 'array',
              items: { type: 'string' },
              description:
                'SPDX id list (e.g. ["MIT","Apache-2.0"]); use "__NO_LICENSE__" for repos with no license',
            },
            category: { type: 'string' },
            minStars: { type: 'number' },
            maxStars: { type: 'number' },
            isAnalyzed: { type: 'boolean' },
            isSubscribed: { type: 'boolean' },
            healthArchived: {
              type: 'boolean',
              description:
                'Repository Health fact filter: true = only archived repositories, false = only non-archived',
            },
            healthRecentActivity: {
              type: 'boolean',
              description: 'Repository Health fact filter: true = pushed within the last 12 months',
            },
            healthHasLicense: {
              type: 'boolean',
              description:
                'Repository Health fact filter: true = has a declared SPDX license, false = no declared license',
            },
            sortBy: { type: 'string', enum: ['stars', 'updated', 'name', 'starred', 'created'] },
            sortOrder: { type: 'string', enum: ['asc', 'desc'] },
            limit: { type: 'number' },
            offset: { type: 'number' },
          },
        },
      },
      {
        name: 'gsm_get_repo',
        description: 'Get one repository by id or full_name.',
        inputSchema: {
          type: 'object',
          properties: { idOrFullName: { type: 'string' } },
          required: ['idOrFullName'],
        },
      },
      {
        name: 'gsm_get_repos',
        description:
          'Get multiple starred repositories by id or full_name. Preserves input order and reports partial not_found results.',
        inputSchema: {
          type: 'object',
          properties: {
            idsOrFullNames: {
              type: 'array',
              minItems: 1,
              maxItems: MCP_BATCH_LIMIT,
              items: { type: 'string', minLength: 1 },
            },
          },
          required: ['idsOrFullNames'],
        },
      },
      {
        name: 'gsm_get_repo_evidence',
        description:
          'Get deterministic local repository evidence and the latest cached release, without remote GitHub requests or inferred values.',
        inputSchema: {
          type: 'object',
          properties: { idOrFullName: { type: 'string', minLength: 1 } },
          required: ['idOrFullName'],
        },
      },
      {
        name: 'gsm_list_categories',
        description: 'List custom categories.',
        inputSchema: { type: 'object', properties: {} },
      },
      {
        name: 'gsm_list_repos_by_category',
        description: 'List repositories by custom_category.',
        inputSchema: {
          type: 'object',
          properties: {
            category: { type: 'string' },
            limit: { type: 'number' },
            offset: { type: 'number' },
            healthArchived: {
              type: 'boolean',
              description:
                'Repository Health fact filter: true = only archived repositories, false = only non-archived',
            },
            healthRecentActivity: {
              type: 'boolean',
              description: 'Repository Health fact filter: true = pushed within the last 12 months',
            },
            healthHasLicense: {
              type: 'boolean',
              description:
                'Repository Health fact filter: true = has a declared SPDX license, false = no declared license',
            },
            sortBy: { type: 'string', enum: ['stars', 'updated', 'name', 'starred', 'created'] },
            sortOrder: { type: 'string', enum: ['asc', 'desc'] },
          },
          required: ['category'],
        },
      },
      {
        name: 'gsm_stats',
        description: 'Aggregate stats over starred repositories.',
        inputSchema: { type: 'object', properties: {} },
      },
    );
    if (vectorAvailable) {
      tools.push({
        name: 'gsm_find_similar_repos',
        description:
          'Find semantically similar starred repositories using the existing vector index; the source repository is excluded.',
        inputSchema: {
          type: 'object',
          properties: {
            idOrFullName: { type: 'string', minLength: 1 },
            topK: { type: 'number', minimum: 1, maximum: 50 },
            threshold: { type: 'number', minimum: 0, maximum: 1 },
          },
          required: ['idOrFullName'],
        },
      });
      tools.push({
        name: 'gsm_vector_search',
        description:
          'Semantic vector search over starred repositories (uses the app embedding + Vectorize worker config).',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string' },
            topK: { type: 'number' },
            threshold: { type: 'number' },
            languages: { type: 'array', items: { type: 'string' } },
            tags: { type: 'array', items: { type: 'string' } },
            platforms: { type: 'array', items: { type: 'string' } },
            licenses: {
              type: 'array',
              items: { type: 'string' },
              description: 'SPDX id list; use "__NO_LICENSE__" for repos with no license',
            },
            category: { type: 'string' },
            minStars: { type: 'number' },
            maxStars: { type: 'number' },
            isAnalyzed: { type: 'boolean' },
            isSubscribed: { type: 'boolean' },
          },
          required: ['query'],
        },
      });
    }
  }

  if (domains.releases) {
    tools.push(
      {
        name: 'gsm_list_releases',
        description: 'List cached releases, optionally filtered by repository or prerelease flag.',
        inputSchema: {
          type: 'object',
          properties: {
            idOrFullName: { type: 'string' },
            prerelease: { type: 'boolean' },
            limit: { type: 'number' },
            offset: { type: 'number' },
          },
        },
      },
      {
        name: 'gsm_get_release_notes',
        description: 'Get release notes body and assets summary for a cached release.',
        inputSchema: {
          type: 'object',
          properties: {
            idOrFullName: { type: 'string' },
            tagName: { type: 'string' },
            releaseId: { type: 'number' },
          },
        },
      },
    );
  }

  if (domains.snippets) {
    tools.push(
      {
        name: 'gsm_search_snippets',
        description: 'Search across cached GitHub Gists and local code snippets.',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string' },
            scope: { type: 'string', enum: ['all', 'github', 'local'] },
            language: { type: 'string' },
            limit: { type: 'number' },
            offset: { type: 'number' },
          },
        },
      },
      {
        name: 'gsm_get_snippet',
        description: 'Get a single GitHub Gist or local code snippet by id.',
        inputSchema: {
          type: 'object',
          properties: {
            id: { type: 'string', minLength: 1 },
          },
          required: ['id'],
        },
      },
    );
  }

  if (domains.localWorkspace) {
    tools.push(
      {
        name: 'gsm_list_local_workspaces',
        description:
          'List locally scanned Git workspaces matched to repositories (Electron desktop only).',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string' },
            gitStatus: { type: 'string' },
            limit: { type: 'number' },
            offset: { type: 'number' },
          },
        },
      },
      {
        name: 'gsm_get_local_workspace',
        description:
          'Get local workspace details by repository id/full_name or localPath (Electron desktop only).',
        inputSchema: {
          type: 'object',
          properties: {
            idOrFullName: { type: 'string' },
            localPath: { type: 'string' },
          },
        },
      },
    );
  }

  if (curationWriteActive) {
    tools.push(
      {
        name: 'gsm_update_repo_curation',
        description:
          'Non-destructively update local curation fields (category, tags, notes, alias, adoption_status) on a starred repository.',
        inputSchema: {
          type: 'object',
          properties: {
            idOrFullName: { type: 'string', minLength: 1 },
            custom_category: { type: 'string' },
            custom_tags: { type: 'array', items: { type: 'string' } },
            custom_notes: { type: 'string' },
            custom_alias: { type: 'string' },
            adoption_status: {
              type: 'string',
              enum: ['inbox', 'evaluating', 'adopted', 'rejected'],
            },
            expectedUpdatedAt: { type: 'string' },
          },
          required: ['idOrFullName'],
        },
      },
      {
        name: 'gsm_save_local_snippet',
        description: 'Create or update a local code snippet (non-destructive, local only).',
        inputSchema: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            filename: { type: 'string', minLength: 1 },
            content: { type: 'string', minLength: 1 },
            language: { type: 'string' },
            description: { type: 'string' },
            expectedUpdatedAt: { type: 'string' },
          },
          required: ['filename', 'content'],
        },
      },
    );
  }

  return tools;
}

function findSnapshotRepository(snapshot, idOrFullName) {
  const key = String(idOrFullName || '');
  const index = getSnapshotIndex(snapshot);
  return index.byId.get(key) || index.byLowerFullName.get(key.toLowerCase());
}

async function callTool(name, args, snapshot, runtimeCtx = {}) {
  const repos = Array.isArray(snapshot?.repositories) ? snapshot.repositories : [];
  const categories = Array.isArray(snapshot?.customCategories) ? snapshot.customCategories : [];
  const vectorInfo = getVectorAvailability(snapshot);
  const domains = normalizeMcpDomains(runtimeCtx.domains);
  const writePolicy = normalizeMcpWritePolicy(runtimeCtx.writePolicy);
  const redactSensitive = runtimeCtx.redactSensitive !== false;
  const repoOverrides = runtimeCtx.repoOverrides;
  const savedSnippets = runtimeCtx.savedSnippets;

  const text = (data) => ({
    content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
  });

  const requiredDomain = TOOL_DOMAIN_MAP[name];
  if (requiredDomain) {
    if (!domains[requiredDomain]) {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                error: 'domain_disabled',
                domain: requiredDomain,
                tool: name,
                message: `MCP tool domain "${requiredDomain}" is currently disabled.`,
              },
              null,
              2,
            ),
          },
        ],
        isError: true,
      };
    }
    if (requiredDomain === 'curationWrite' && writePolicy === 'disabled') {
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                error: 'domain_disabled',
                domain: 'curationWrite',
                tool: name,
                writePolicy,
                message: 'Controlled curation write mode is disabled by writePolicy ("disabled").',
              },
              null,
              2,
            ),
          },
        ],
        isError: true,
      };
    }
  }

  switch (name) {
    case 'gsm_status': {
      const toolAvailability = getMcpToolAvailability(vectorInfo.available, {
        domains,
        writePolicy,
      });
      return text({
        name: 'github-stars-manager',
        version: MCP_SERVER_VERSION,
        mode: 'electron-local',
        repositoryCount: repos.length,
        snapshotAt: snapshot?.snapshotAt || null,
        redactSensitive,
        domains,
        writePolicy,
        vector: {
          available: vectorInfo.available,
          reason: vectorInfo.reason,
          embeddingModel: vectorInfo.embeddingModel || null,
        },
        toolsNote: vectorInfo.available
          ? 'gsm_vector_search is available'
          : 'gsm_find_similar_repos and gsm_vector_search are not listed until vector search is configured and enabled',
        ...toolAvailability,
      });
    }
    case 'gsm_search_repos': {
      const result = searchRepositories(repos, args || {});
      return text({
        total: result.total,
        count: result.items.length,
        offset: result.offset,
        limit: result.limit,
        items: result.items.map((repo) => projectRepoWithCuration(repo, undefined, repoOverrides)),
      });
    }
    case 'gsm_get_repo': {
      const key = String(args?.idOrFullName || '');
      const repo = findSnapshotRepository(snapshot, key);
      if (!repo) return text({ error: 'not_found', idOrFullName: key });
      return text(projectRepoWithCuration(repo, 2000, repoOverrides));
    }
    case 'gsm_get_repos': {
      const inputs = args?.idsOrFullNames;
      if (
        !Array.isArray(inputs) ||
        inputs.length < 1 ||
        inputs.length > MCP_BATCH_LIMIT ||
        inputs.some((input) => typeof input !== 'string' || !input.trim())
      ) {
        return text({
          error: 'invalid_input',
          field: 'idsOrFullNames',
          message: `idsOrFullNames must contain between 1 and ${MCP_BATCH_LIMIT} non-empty strings`,
        });
      }
      const normalizedInputs = inputs.map((input) => input.trim());
      return text(
        buildBatchLookupResult(normalizedInputs, (input) => {
          const found = findSnapshotRepository(snapshot, input);
          if (!found) return null;
          const override = repoOverrides?.get(String(found.id));
          return override ? { ...found, ...override } : found;
        }),
      );
    }
    case 'gsm_get_repo_evidence': {
      const key = String(args?.idOrFullName || '').trim();
      const repo = findSnapshotRepository(snapshot, key);
      if (!repo) return text({ error: 'not_found', idOrFullName: key });
      const releaseEntry = getSnapshotIndex(snapshot).getReleasesByRepoId().get(Number(repo.id));
      return text(
        buildRepoEvidence(
          repo,
          releaseEntry?.latestRelease ?? null,
          releaseEntry?.validReleases ?? [],
          { prefilteredSorted: true },
        ),
      );
    }
    case 'gsm_list_categories':
      return text({ categories });
    case 'gsm_list_repos_by_category': {
      const result = searchRepositories(repos, {
        ...(args || {}),
        category: args?.category,
      });
      return text({
        total: result.total,
        count: result.items.length,
        offset: result.offset,
        limit: result.limit,
        items: result.items.map((repo) => projectRepoWithCuration(repo, undefined, repoOverrides)),
      });
    }
    case 'gsm_stats':
      return text(buildStats(repos));
    case 'gsm_find_similar_repos': {
      if (!vectorInfo.available) {
        return text({
          available: false,
          reason: vectorInfo.reason || 'vector_search_disabled',
          hint: 'Enable Vector Search in Settings and ensure embedding + worker are configured, then retry.',
        });
      }
      const key = String(args?.idOrFullName || '').trim();
      const source = findSnapshotRepository(snapshot, key);
      if (!source) return text({ error: 'not_found', idOrFullName: key });
      const requestedTopK = Math.min(50, Math.max(1, Number(args?.topK) || 10));
      const result = await runVectorSearch(
        buildRepositoryEmbeddingText(source),
        { topK: Math.min(50, requestedTopK + 8), threshold: args?.threshold },
        snapshot,
      );
      if (!result.available) return text(result);

      const bestById = new Map();
      for (const match of result.matches) {
        const matchId = String(match.id || '');
        if (!matchId || matchId === String(source.id)) continue;
        const score = Number.isFinite(Number(match.score))
          ? Number(match.score)
          : Number.NEGATIVE_INFINITY;
        const current = bestById.get(matchId);
        if (!current || score > current.score) bestById.set(matchId, { score, match });
      }
      const similarMatches = [...bestById.values()]
        .sort(
          (left, right) =>
            right.score - left.score ||
            String(left.match.full_name || '').localeCompare(String(right.match.full_name || '')),
        )
        .slice(0, requestedTopK)
        .map(({ match }) => match);
      return text({
        available: true,
        source: projectRepoWithCuration(source, 2000, repoOverrides),
        sourceExcluded: true,
        matches: similarMatches,
      });
    }
    case 'gsm_vector_search': {
      if (!vectorInfo.available) {
        return text({
          available: false,
          reason: vectorInfo.reason || 'vector_search_disabled',
          hint: 'Enable Vector Search in Settings and ensure embedding + worker are configured, then retry.',
        });
      }
      const result = await runVectorSearch(args?.query || '', args, snapshot);
      return text(result);
    }
    case 'gsm_list_releases': {
      const releases = Array.isArray(snapshot?.releases) ? snapshot.releases : [];
      const { limit, offset } = clampPagination(args?.limit, args?.offset, 20, 100);
      let targetRepoId = null;
      if (typeof args?.idOrFullName === 'string' && args.idOrFullName.trim()) {
        const matchedRepo = findSnapshotRepository(snapshot, args.idOrFullName.trim());
        if (matchedRepo) {
          targetRepoId = Number(matchedRepo.id);
        } else {
          const lower = args.idOrFullName.trim().toLowerCase();
          const filteredByName = releases.filter(
            (r) =>
              String(r?.repository?.id ?? r?.repo_id ?? '') === args.idOrFullName.trim() ||
              String(r?.repository?.full_name ?? r?.repo_full_name ?? '').toLowerCase() === lower,
          );
          const sorted = filteredByName
            .filter((r) =>
              typeof args?.prerelease === 'boolean'
                ? Boolean(r.prerelease) === args.prerelease
                : true,
            )
            .sort(
              (a, b) =>
                (Date.parse(b.published_at || '') || 0) - (Date.parse(a.published_at || '') || 0) ||
                Number(b.id || 0) - Number(a.id || 0),
            );
          const page = sorted.slice(offset, offset + limit).map((r) => ({
            id: r.id,
            repo_id: r?.repository?.id ?? r?.repo_id ?? null,
            repo_full_name: r?.repository?.full_name ?? r?.repo_full_name ?? null,
            tag_name: r.tag_name || '',
            name: r.name || '',
            published_at: r.published_at || null,
            html_url: r.html_url || null,
            is_read: Boolean(r.is_read),
            prerelease: Boolean(r.prerelease),
            draft: Boolean(r.draft),
            assets_count: Array.isArray(r.assets) ? r.assets.length : 0,
          }));
          return text({ total: sorted.length, count: page.length, offset, limit, items: page });
        }
      }
      const filtered = releases.filter((r) => {
        if (targetRepoId !== null && Number(r?.repository?.id ?? r?.repo_id) !== targetRepoId) {
          return false;
        }
        if (typeof args?.prerelease === 'boolean' && Boolean(r.prerelease) !== args.prerelease) {
          return false;
        }
        return true;
      });
      filtered.sort(
        (a, b) =>
          (Date.parse(b.published_at || '') || 0) - (Date.parse(a.published_at || '') || 0) ||
          Number(b.id || 0) - Number(a.id || 0),
      );
      const page = filtered.slice(offset, offset + limit).map((r) => ({
        id: r.id,
        repo_id: r?.repository?.id ?? r?.repo_id ?? null,
        repo_full_name: r?.repository?.full_name ?? r?.repo_full_name ?? null,
        tag_name: r.tag_name || '',
        name: r.name || '',
        published_at: r.published_at || null,
        html_url: r.html_url || null,
        is_read: Boolean(r.is_read),
        prerelease: Boolean(r.prerelease),
        draft: Boolean(r.draft),
        assets_count: Array.isArray(r.assets) ? r.assets.length : 0,
      }));
      return text({ total: filtered.length, count: page.length, offset, limit, items: page });
    }
    case 'gsm_get_release_notes': {
      const releases = Array.isArray(snapshot?.releases) ? snapshot.releases : [];
      let matched = null;
      if (args?.releaseId !== undefined && args?.releaseId !== null) {
        matched = releases.find((r) => Number(r.id) === Number(args.releaseId)) || null;
      } else if (typeof args?.idOrFullName === 'string' && args.idOrFullName.trim()) {
        const key = args.idOrFullName.trim();
        const repo = findSnapshotRepository(snapshot, key);
        const lower = key.toLowerCase();
        const repoReleases = releases
          .filter((r) => {
            if (repo) return Number(r?.repository?.id ?? r?.repo_id) === Number(repo.id);
            return (
              String(r?.repository?.id ?? r?.repo_id ?? '') === key ||
              String(r?.repository?.full_name ?? r?.repo_full_name ?? '').toLowerCase() === lower
            );
          })
          .sort(
            (a, b) =>
              (Date.parse(b.published_at || '') || 0) - (Date.parse(a.published_at || '') || 0) ||
              Number(b.id || 0) - Number(a.id || 0),
          );
        if (typeof args?.tagName === 'string' && args.tagName.trim()) {
          const wantedTag = args.tagName.trim().toLowerCase();
          matched =
            repoReleases.find((r) => String(r.tag_name || '').toLowerCase() === wantedTag) || null;
        } else {
          matched = repoReleases[0] || null;
        }
      }
      if (!matched) {
        return text({
          error: 'not_found',
          idOrFullName: args?.idOrFullName || null,
          tagName: args?.tagName || null,
          releaseId: args?.releaseId ?? null,
        });
      }
      const assets = Array.isArray(matched.assets)
        ? matched.assets.slice(0, 20).map((a) => ({
            id: a.id ?? null,
            name: a.name || '',
            size: Number(a.size) || 0,
            download_count: Number(a.download_count) || 0,
            browser_download_url: a.browser_download_url || null,
            content_type: a.content_type || null,
          }))
        : [];
      return text({
        id: matched.id,
        repo_id: matched?.repository?.id ?? matched?.repo_id ?? null,
        repo_full_name: matched?.repository?.full_name ?? matched?.repo_full_name ?? null,
        tag_name: matched.tag_name || '',
        name: matched.name || '',
        published_at: matched.published_at || null,
        html_url: matched.html_url || null,
        prerelease: Boolean(matched.prerelease),
        draft: Boolean(matched.draft),
        body: truncateText(matched.body || '', MAX_RELEASE_BODY_LENGTH),
        assets,
      });
    }
    case 'gsm_search_snippets': {
      const { limit, offset } = clampPagination(args?.limit, args?.offset, 20, 100);
      const rawScope = args?.scope;
      const scope =
        rawScope === 'github' || rawScope === 'gist'
          ? 'gist'
          : rawScope === 'local'
            ? 'local'
            : 'all';
      const query = typeof args?.query === 'string' ? args.query.trim().toLowerCase() : '';
      const language = typeof args?.language === 'string' ? args.language.trim().toLowerCase() : '';
      const all = collectUnifiedSnippets(snapshot, savedSnippets);
      const filtered = all.filter((item) => {
        if (scope !== 'all' && item.source !== scope) return false;
        if (language && String(item.language || '').toLowerCase() !== language) return false;
        if (query) {
          const hay = [
            item.title,
            item.description,
            item.language,
            ...(item.tags || []),
            ...(item.files || []).map((f) => f.filename),
            item.code,
          ]
            .join('\n')
            .toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      });
      filtered.sort(
        (a, b) => (Date.parse(b.updated_at || '') || 0) - (Date.parse(a.updated_at || '') || 0),
      );
      const page = filtered.slice(offset, offset + limit).map((item) => ({
        id: item.id,
        source: item.source,
        title: item.title,
        description: item.description,
        language: item.language,
        tags: item.tags,
        updated_at: item.updated_at,
        html_url: item.html_url,
        preview: truncateText(item.code, 400),
      }));
      return text({ total: filtered.length, count: page.length, offset, limit, items: page });
    }
    case 'gsm_get_snippet': {
      const id = String(args?.id || '').trim();
      if (!id) return text({ error: 'invalid_input', field: 'id' });
      const all = collectUnifiedSnippets(snapshot, savedSnippets);
      const found = all.find((item) => item.id === id);
      if (!found) return text({ error: 'not_found', id });
      return text({
        ...found,
        code: truncateText(found.code, MAX_SNIPPET_CODE_LENGTH),
      });
    }
    case 'gsm_list_local_workspaces': {
      const { limit, offset } = clampPagination(args?.limit, args?.offset, 20, 100);
      const query = typeof args?.query === 'string' ? args.query.trim().toLowerCase() : '';
      const gitStatusFilter =
        typeof args?.gitStatus === 'string' ? args.gitStatus.trim().toLowerCase() : '';
      const workspaces = await resolveLocalWorkspaces(runtimeCtx.state, snapshot);
      const filtered = workspaces.filter((ws) => {
        if (gitStatusFilter) {
          const status = String(ws.gitStatus?.state || ws.gitStatus || '').toLowerCase();
          if (status !== gitStatusFilter) return false;
        }
        if (query) {
          const hay = [ws.repoFullName, ws.full_name, ws.localPath, ws.branch]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      });
      const page = filtered.slice(offset, offset + limit);
      return text({ total: filtered.length, count: page.length, offset, limit, items: page });
    }
    case 'gsm_get_local_workspace': {
      const workspaces = await resolveLocalWorkspaces(runtimeCtx.state, snapshot);
      const idOrFullName =
        typeof args?.idOrFullName === 'string' ? args.idOrFullName.trim().toLowerCase() : '';
      const localPath = typeof args?.localPath === 'string' ? args.localPath.trim() : '';
      let matched = null;
      if (localPath) {
        matched = workspaces.find((ws) => ws.localPath === localPath) || null;
      } else if (idOrFullName) {
        const repo = findSnapshotRepository(snapshot, args.idOrFullName.trim());
        const targetFullName = repo ? String(repo.full_name || '').toLowerCase() : idOrFullName;
        matched =
          workspaces.find(
            (ws) => String(ws.repoFullName || ws.full_name || '').toLowerCase() === targetFullName,
          ) || null;
      }
      if (!matched) {
        return text({
          error: 'not_found',
          idOrFullName: args?.idOrFullName || null,
          localPath: args?.localPath || null,
        });
      }
      return text(matched);
    }
    case 'gsm_update_repo_curation': {
      const key = String(args?.idOrFullName || '').trim();
      if (!key) return text({ error: 'invalid_input', field: 'idOrFullName' });
      const baseRepo = findSnapshotRepository(snapshot, key);
      if (!baseRepo) return text({ error: 'not_found', idOrFullName: key });
      const existingOverride = repoOverrides?.get(String(baseRepo.id));
      const currentRepo = existingOverride ? { ...baseRepo, ...existingOverride } : baseRepo;
      const actualUpdatedAt = currentRepo.last_edited || currentRepo.updated_at || null;

      if (
        typeof args?.expectedUpdatedAt === 'string' &&
        args.expectedUpdatedAt.trim() &&
        actualUpdatedAt &&
        args.expectedUpdatedAt.trim() !== actualUpdatedAt
      ) {
        return text({
          error: 'conflict',
          idOrFullName: currentRepo.full_name,
          expectedUpdatedAt: args.expectedUpdatedAt.trim(),
          actualUpdatedAt,
        });
      }

      const patch = {};
      const diff = [];
      const fields = [
        'custom_category',
        'custom_tags',
        'custom_notes',
        'custom_alias',
        'adoption_status',
      ];
      for (const field of fields) {
        if (args[field] !== undefined) {
          const beforeVal = currentRepo[field] ?? null;
          const afterVal = args[field];
          if (JSON.stringify(beforeVal) !== JSON.stringify(afterVal)) {
            patch[field] = afterVal;
            diff.push({ field, before: beforeVal, after: afterVal });
          }
        }
      }

      if (diff.length === 0) {
        return text({
          status: 'no_change',
          repository: projectRepoWithCuration(currentRepo, 2000, repoOverrides),
          diff: [],
        });
      }

      const nowIso = new Date().toISOString();
      const beforeState = {
        id: currentRepo.id,
        full_name: currentRepo.full_name,
        custom_category: currentRepo.custom_category ?? null,
        custom_tags: Array.isArray(currentRepo.custom_tags) ? [...currentRepo.custom_tags] : [],
        custom_notes: currentRepo.custom_notes ?? null,
        custom_alias: currentRepo.custom_alias ?? null,
        adoption_status: currentRepo.adoption_status ?? null,
        last_edited: currentRepo.last_edited ?? null,
      };
      const afterState = { ...beforeState, ...patch, last_edited: nowIso };

      if (writePolicy === 'confirm') {
        if (typeof runtimeCtx.requestApproval !== 'function') {
          return text({
            status: 'rejected',
            reason: 'approval_channel_unavailable',
          });
        }
        const decision = await runtimeCtx.requestApproval({
          tool: 'gsm_update_repo_curation',
          targetId: String(currentRepo.id),
          targetLabel: currentRepo.full_name || String(currentRepo.id),
          summary: `Update curation for ${currentRepo.full_name}`,
          diff,
          beforeState,
          afterState,
        });
        if (!decision.approved) {
          return text({
            status: 'rejected',
            approvalId: decision.id,
            reason: decision.reason || 'user_rejected',
            diff,
          });
        }
        return text({
          status: 'applied',
          policy: writePolicy,
          approvalId: decision.id,
          historyId: decision.historyId,
          repository: projectRepoWithCuration(baseRepo, 2000, repoOverrides),
          diff,
        });
      }

      // safe_auto
      const historyRecord = runtimeCtx.applyCurationWrite?.({
        tool: 'gsm_update_repo_curation',
        targetId: String(currentRepo.id),
        targetLabel: currentRepo.full_name || String(currentRepo.id),
        summary: `Update curation for ${currentRepo.full_name}`,
        diff,
        beforeState,
        afterState,
      });
      return text({
        status: 'applied',
        policy: writePolicy,
        historyId: historyRecord?.id || null,
        repository: projectRepoWithCuration(baseRepo, 2000, repoOverrides),
        diff,
      });
    }
    case 'gsm_save_local_snippet': {
      const filename =
        typeof args?.filename === 'string' && args.filename.trim()
          ? args.filename.trim()
          : typeof args?.title === 'string'
            ? args.title.trim()
            : '';
      const code =
        typeof args?.content === 'string'
          ? args.content
          : typeof args?.code === 'string'
            ? args.code
            : '';
      if (!filename || !code.trim()) {
        return text({
          error: 'invalid_input',
          message: 'filename and non-empty content are required',
        });
      }
      const existingAll = collectUnifiedSnippets(snapshot, savedSnippets).filter(
        (s) => s.source === 'local',
      );
      const existing = args?.id ? existingAll.find((s) => s.id === String(args.id)) || null : null;
      if (
        existing &&
        typeof args?.expectedUpdatedAt === 'string' &&
        args.expectedUpdatedAt.trim() &&
        existing.updated_at &&
        args.expectedUpdatedAt.trim() !== existing.updated_at
      ) {
        return text({
          error: 'conflict',
          id: existing.id,
          expectedUpdatedAt: args.expectedUpdatedAt.trim(),
          actualUpdatedAt: existing.updated_at,
        });
      }

      const nowIso = new Date().toISOString();
      const snippetId =
        existing?.id || args?.id || `mcp-snippet-${crypto.randomUUID().slice(0, 8)}`;
      const language =
        typeof args?.language === 'string' ? args.language : existing?.language || 'text';
      const nextSnippet = {
        id: snippetId,
        filename,
        title: filename,
        content: code,
        code,
        language,
        description:
          typeof args?.description === 'string' ? args.description : existing?.description || '',
        tags: Array.isArray(args?.tags) ? args.tags.map(String) : existing?.tags || [],
        files: [
          {
            filename,
            language: language || null,
            size: Buffer.byteLength(code, 'utf8'),
            content: code,
          },
        ],
        createdAt: existing?.created_at || nowIso,
        updatedAt: nowIso,
      };
      const diff = [
        { field: 'filename', before: existing?.title ?? null, after: nextSnippet.filename },
        { field: 'language', before: existing?.language ?? null, after: nextSnippet.language },
        { field: 'tags', before: existing?.tags ?? null, after: nextSnippet.tags },
        {
          field: 'content',
          before: existing ? truncateText(existing.code, 160) : null,
          after: truncateText(nextSnippet.content, 160),
        },
      ].filter((entry) => JSON.stringify(entry.before) !== JSON.stringify(entry.after));

      const beforeState = existing
        ? {
            id: existing.id,
            filename: existing.title,
            title: existing.title,
            content: existing.code,
            code: existing.code,
            language: existing.language,
            description: existing.description,
            tags: existing.tags,
            createdAt: existing.created_at,
            updatedAt: existing.updated_at,
          }
        : null;

      if (writePolicy === 'confirm') {
        if (typeof runtimeCtx.requestApproval !== 'function') {
          return text({
            status: 'rejected',
            reason: 'approval_channel_unavailable',
          });
        }
        const decision = await runtimeCtx.requestApproval({
          tool: 'gsm_save_local_snippet',
          targetId: snippetId,
          targetLabel: filename,
          summary: existing
            ? `Update local snippet "${filename}"`
            : `Create local snippet "${filename}"`,
          diff,
          beforeState,
          afterState: nextSnippet,
        });
        if (!decision.approved) {
          return text({
            status: 'rejected',
            approvalId: decision.id,
            reason: decision.reason || 'user_rejected',
            diff,
          });
        }
        return text({
          status: 'applied',
          policy: writePolicy,
          approvalId: decision.id,
          historyId: decision.historyId,
          snippet: nextSnippet,
          diff,
        });
      }

      const historyRecord = runtimeCtx.applyCurationWrite?.({
        tool: 'gsm_save_local_snippet',
        targetId: snippetId,
        targetLabel: filename,
        summary: existing
          ? `Update local snippet "${filename}"`
          : `Create local snippet "${filename}"`,
        diff,
        beforeState,
        afterState: nextSnippet,
      });
      return text({
        status: 'applied',
        policy: writePolicy,
        historyId: historyRecord?.id || null,
        snippet: nextSnippet,
        diff,
      });
    }
    default:
      return { content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true };
  }
}

function timingSafeEqualString(a, b) {
  const aBuf = Buffer.from(String(a || ''));
  const bBuf = Buffer.from(String(b || ''));
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}

function createMcpLocalServer(getState) {
  /** @type {import('node:http').Server | null} */
  let server = null;
  let lastError = null;
  /** @type {Map<string, import('node:http').ServerResponse>} */
  const sseStreams = new Map();
  /** @type {{ domains: object | null, writePolicy: string | null }} */
  const runtimeConfigOverride = { domains: null, writePolicy: null };
  /** @type {Map<string, { item: object, resolve: Function, timer: NodeJS.Timeout }>} */
  const pendingApprovals = new Map();
  /** @type {Array<object>} */
  const curationHistory = [];
  /** @type {Map<string, object>} */
  const repoOverrides = new Map();
  /** @type {Map<string, object>} */
  const savedSnippets = new Map();

  function getEffectiveConfig(state) {
    const cfg = state?.config || {};
    const domains = normalizeMcpDomains(runtimeConfigOverride.domains ?? cfg.domains);
    const writePolicy = normalizeMcpWritePolicy(
      runtimeConfigOverride.writePolicy ?? cfg.writePolicy,
    );
    const redactSensitive = cfg.redactSensitive !== false;
    return { domains, writePolicy, redactSensitive };
  }

  function applyCurationWrite(entry) {
    const historyId = `hist-${crypto.randomUUID().slice(0, 8)}`;
    if (entry.tool === 'gsm_update_repo_curation' && entry.afterState) {
      repoOverrides.set(String(entry.targetId), { ...entry.afterState });
    } else if (entry.tool === 'gsm_save_local_snippet' && entry.afterState) {
      savedSnippets.set(String(entry.targetId), { ...entry.afterState });
    }
    const record = {
      id: historyId,
      tool: entry.tool,
      targetId: entry.targetId,
      targetLabel: entry.targetLabel,
      summary: entry.summary,
      diff: entry.diff,
      beforeState: entry.beforeState,
      afterState: entry.afterState,
      appliedAt: new Date().toISOString(),
      undone: false,
    };
    curationHistory.unshift(record);
    if (curationHistory.length > MAX_CURATION_HISTORY) {
      curationHistory.length = MAX_CURATION_HISTORY;
    }
    return record;
  }

  function requestApproval(entry) {
    const id = `appr-${crypto.randomUUID().slice(0, 8)}`;
    const now = Date.now();
    const timeoutMs = Number(getState()?.approvalTimeoutMs) || DEFAULT_APPROVAL_TIMEOUT_MS;
    const item = {
      id,
      tool: entry.tool,
      targetId: entry.targetId,
      targetLabel: entry.targetLabel,
      summary: entry.summary,
      diff: entry.diff,
      beforeState: entry.beforeState,
      afterState: entry.afterState,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + timeoutMs).toISOString(),
    };
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingApprovals.delete(id);
        resolve({ approved: false, id, reason: 'approval_timeout' });
      }, timeoutMs);
      pendingApprovals.set(id, { item, resolve, timer });
    });
  }

  function writeSse(res, event, data) {
    if (res.writableEnded) return;
    if (event) res.write(`event: ${event}\n`);
    res.write(`data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`);
  }

  async function handleJsonRpc(body, snapshot, state) {
    const method = body?.method;
    const isNotification =
      !body || typeof body !== 'object' || !Object.prototype.hasOwnProperty.call(body, 'id');
    const id = isNotification ? null : body.id;
    const respond = (payload) => (isNotification ? null : payload);
    const vectorInfo = getVectorAvailability(snapshot);
    const effective = getEffectiveConfig(state);

    if (method === 'initialize') {
      return respond({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: body?.params?.protocolVersion || '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'github-stars-manager', version: MCP_SERVER_VERSION },
        },
      });
    }
    if (method === 'notifications/initialized' || method === 'initialized') {
      return null; // notification
    }
    if (method === 'ping') {
      return respond({ jsonrpc: '2.0', id, result: {} });
    }
    if (method === 'tools/list') {
      return respond({
        jsonrpc: '2.0',
        id,
        result: {
          tools: getMcpToolDefinitions(vectorInfo.available, {
            domains: effective.domains,
            writePolicy: effective.writePolicy,
          }),
        },
      });
    }
    if (method === 'tools/call') {
      const name = body?.params?.name;
      const args = body?.params?.arguments || {};
      const result = await callTool(name, args, snapshot, {
        domains: effective.domains,
        writePolicy: effective.writePolicy,
        redactSensitive: effective.redactSensitive,
        state,
        repoOverrides,
        savedSnippets,
        requestApproval,
        applyCurationWrite,
      });
      if (effective.redactSensitive && result && Array.isArray(result.content)) {
        const redactedContent = result.content.map((item) => {
          if (!item || item.type !== 'text' || typeof item.text !== 'string') return item;
          try {
            const parsed = JSON.parse(item.text);
            return { ...item, text: JSON.stringify(redactMcpPayload(parsed)) };
          } catch {
            return { ...item, text: redactInline(item.text) };
          }
        });
        return respond({
          jsonrpc: '2.0',
          id,
          result: { ...result, content: redactedContent },
        });
      }
      return respond({ jsonrpc: '2.0', id, result });
    }
    return respond({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  }

  function authOk(req, token) {
    if (!token) return false;
    const header = req.headers.authorization || '';
    const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const alt = req.headers['x-mcp-token'];
    const provided = bearer || (typeof alt === 'string' ? alt.trim() : '');
    return provided && timingSafeEqualString(provided, token);
  }

  async function start() {
    const state = getState();
    if (!state.config?.enabled) {
      return { success: false, error: 'MCP disabled' };
    }
    const normalizeHost = (raw) => {
      const h = typeof raw === 'string' && raw.trim() ? raw.trim() : '127.0.0.1';
      if (
        h === '0.0.0.0' ||
        h === '::' ||
        h === '[::]' ||
        h === '::1' ||
        h === '[::1]' ||
        h === 'localhost'
      ) {
        return '127.0.0.1';
      }
      return h === '127.0.0.1' ? h : '127.0.0.1';
    };

    if (server) {
      const h = normalizeHost(state.config?.host);
      const p = state.config?.port || 3927;
      return { success: true, url: `http://${h}:${p}/mcp` };
    }

    // Hard-bind loopback only — never listen on 0.0.0.0 for local MCP token auth
    const host = normalizeHost(state.config?.host);
    const port = state.config?.port || 3927;

    server = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-MCP-Token, Mcp-Session-Id',
      );
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS, DELETE');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      const current = getState();
      if (!current.config?.enabled) {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'MCP disabled', code: 'MCP_DISABLED' }));
        return;
      }
      if (!authOk(req, current.config.token)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized', code: 'MCP_UNAUTHORIZED' }));
        return;
      }

      const url = new URL(req.url || '/', `http://${host}:${port}`);
      const pathname = url.pathname;

      // ── Authenticated Admin Control Plane (/mcp/admin/*) ──
      if (pathname === '/mcp/admin/config') {
        if (req.method === 'GET') {
          const effective = getEffectiveConfig(current);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              ...effective,
              pendingCount: pendingApprovals.size,
              historyCount: curationHistory.length,
            }),
          );
          return;
        }
        if (req.method === 'PUT' || req.method === 'POST') {
          const chunks = [];
          req.on('data', (c) => chunks.push(c));
          req.on('end', () => {
            try {
              const raw = Buffer.concat(chunks).toString('utf8');
              const body = raw ? JSON.parse(raw) : {};
              if (body.domains && typeof body.domains === 'object') {
                const prev = getEffectiveConfig(current).domains;
                runtimeConfigOverride.domains = normalizeMcpDomains({ ...prev, ...body.domains });
              }
              if (typeof body.writePolicy === 'string') {
                runtimeConfigOverride.writePolicy = normalizeMcpWritePolicy(body.writePolicy);
              }
              const effective = getEffectiveConfig(current);
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ok: true, ...effective }));
            } catch {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ error: 'Invalid JSON body' }));
            }
          });
          return;
        }
      }

      if (pathname === '/mcp/admin/approvals' && req.method === 'GET') {
        const effective = getEffectiveConfig(current);
        const pending = [...pendingApprovals.values()].map(({ item }) => ({
          id: item.id,
          tool: item.tool,
          targetId: item.targetId,
          targetLabel: item.targetLabel,
          summary: item.summary,
          diff: item.diff,
          createdAt: item.createdAt,
          expiresAt: item.expiresAt,
        }));
        const history = curationHistory.map((h) => ({
          id: h.id,
          tool: h.tool,
          targetId: h.targetId,
          targetLabel: h.targetLabel,
          summary: h.summary,
          diff: h.diff,
          appliedAt: h.appliedAt,
          undone: h.undone,
        }));
        const payload = { pending, history };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(effective.redactSensitive ? redactMcpPayload(payload) : payload));
        return;
      }

      const approvalActionMatch = pathname.match(
        /^\/mcp\/admin\/approvals\/([^/]+)\/(approve|reject)$/,
      );
      if (approvalActionMatch && req.method === 'POST') {
        const [, approvalId, action] = approvalActionMatch;
        const entry = pendingApprovals.get(approvalId);
        if (!entry) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'not_found', id: approvalId }));
          return;
        }
        clearTimeout(entry.timer);
        pendingApprovals.delete(approvalId);
        if (action === 'approve') {
          const appliedRecord = applyCurationWrite(entry.item);
          entry.resolve({ approved: true, id: approvalId, historyId: appliedRecord.id });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, id: approvalId, appliedRecord }));
        } else {
          entry.resolve({ approved: false, id: approvalId, reason: 'user_rejected' });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, id: approvalId }));
        }
        return;
      }

      const undoMatch = pathname.match(/^\/mcp\/admin\/history\/([^/]+)\/undo$/);
      if (undoMatch && req.method === 'POST') {
        const [, historyId] = undoMatch;
        const record = curationHistory.find((h) => h.id === historyId);
        if (!record) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'not_found', id: historyId }));
          return;
        }
        if (record.undone) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, id: historyId, alreadyUndone: true }));
          return;
        }
        if (record.tool === 'gsm_update_repo_curation' && record.beforeState) {
          repoOverrides.set(String(record.targetId), { ...record.beforeState });
        } else if (record.tool === 'gsm_save_local_snippet') {
          if (record.beforeState) {
            savedSnippets.set(String(record.targetId), { ...record.beforeState });
          } else {
            savedSnippets.delete(String(record.targetId));
          }
        }
        record.undone = true;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, id: historyId, revertedRecord: record }));
        return;
      }

      // ── Legacy SSE transport (MCP HTTP+SSE): GET open stream, POST messages ──
      // Paths aligned with backend: /sse + /messages (also /mcp/sse + /mcp/sse/messages)
      const isSseOpen =
        (req.method === 'GET' || req.method === 'HEAD') &&
        (pathname === '/sse' || pathname === '/mcp/sse');
      const isSseMessage =
        req.method === 'POST' && (pathname === '/messages' || pathname === '/mcp/sse/messages');

      if (isSseOpen) {
        const sessionId = crypto.randomUUID();
        const messagesPath = pathname === '/mcp/sse' ? '/mcp/sse/messages' : '/messages';
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        // MCP SSE handshake: first event points client to the POST endpoint
        writeSse(res, 'endpoint', `${messagesPath}?sessionId=${sessionId}`);
        sseStreams.set(sessionId, res);
        // Keepalive comments so proxies don't drop the stream
        const keepAlive = setInterval(() => {
          if (!res.writableEnded) res.write(': ping\n\n');
        }, 15000);
        const cleanup = () => {
          clearInterval(keepAlive);
          sseStreams.delete(sessionId);
        };
        res.on('close', cleanup);
        res.on('error', cleanup);
        req.on('close', cleanup);
        return;
      }

      if (isSseMessage) {
        const sessionId = url.searchParams.get('sessionId') || '';
        const stream = sseStreams.get(sessionId);
        if (!stream || stream.writableEnded) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'unknown session', code: 'MCP_UNKNOWN_SESSION' }));
          return;
        }
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', async () => {
          try {
            const raw = Buffer.concat(chunks).toString('utf8');
            const body = raw ? JSON.parse(raw) : {};
            const messages = Array.isArray(body) ? body : [body];
            for (const msg of messages) {
              const out = await handleJsonRpc(msg, current.snapshot, current);
              // notifications have no response
              if (out) writeSse(stream, 'message', out);
            }
            // MCP SSE: acknowledge POST with 202; actual result rides the SSE stream
            res.writeHead(202).end();
          } catch (err) {
            lastError = redactInline(sanitizeError(err).message);
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Invalid JSON-RPC' }));
          }
        });
        return;
      }

      // ── Streamable HTTP (primary): JSON-RPC over POST /mcp ──
      if (pathname !== '/mcp') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Not found' }));
        return;
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        // Health / capability probe (not SSE — use /sse for that)
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'ok',
            transport: 'json-rpc-http',
            path: '/mcp',
            sse: '/sse',
            mode: 'electron-local',
          }),
        );
        return;
      }

      if (req.method !== 'POST') {
        res.writeHead(405, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Method not allowed' }));
        return;
      }

      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', async () => {
        try {
          const raw = Buffer.concat(chunks).toString('utf8');
          const body = raw ? JSON.parse(raw) : {};
          const isBatch = Array.isArray(body);
          const messages = isBatch ? body : [body];
          const responses = [];
          for (const msg of messages) {
            const out = await handleJsonRpc(msg, current.snapshot, current);
            if (out) responses.push(out);
          }
          if (responses.length === 0) {
            res.writeHead(202).end();
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          if (isBatch) {
            res.end(JSON.stringify(responses));
          } else {
            res.end(JSON.stringify(responses[0]));
          }
        } catch (err) {
          lastError = redactInline(sanitizeError(err).message);
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Invalid JSON-RPC' }));
        }
      });
    });

    await new Promise((resolve, reject) => {
      server.once('error', (err) => {
        lastError = redactInline(sanitizeError(err).message);
        server = null;
        reject(err);
      });
      server.listen(port, host, () => resolve());
    });

    return { success: true, url: `http://${host}:${port}/mcp` };
  }

  async function stop() {
    for (const [, entry] of pendingApprovals) {
      clearTimeout(entry.timer);
      entry.resolve({ approved: false, id: entry.item.id, reason: 'server_stopped' });
    }
    pendingApprovals.clear();
    for (const [, stream] of sseStreams) {
      try {
        if (!stream.writableEnded) stream.end();
      } catch {
        /* ignore */
      }
    }
    sseStreams.clear();
    if (!server) return { success: true };
    await new Promise((resolve) => {
      server.close(() => resolve());
    });
    server = null;
    return { success: true };
  }

  function getStatus() {
    const state = getState();
    const cfg = state?.config || {};
    const host = !cfg.host || cfg.host === '0.0.0.0' || cfg.host === '::' ? '127.0.0.1' : cfg.host;
    return {
      running: !!server,
      url: server ? `http://${host}:${cfg.port || 3927}/mcp` : undefined,
      error: lastError || undefined,
    };
  }

  return { start, stop, getStatus };
}

module.exports = {
  DEFAULT_MCP_TOOL_DOMAINS,
  DEFAULT_MCP_WRITE_POLICY,
  normalizeMcpDomains,
  normalizeMcpWritePolicy,
  createMcpLocalServer,
  getMcpToolDefinitions,
  getMcpToolAvailability,
  redactInline,
  redactMcpPayload,
};
