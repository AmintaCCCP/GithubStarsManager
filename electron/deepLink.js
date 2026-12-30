'use strict';

const path = require('node:path');

const DEEP_LINK_SCHEME = 'github-stars-manager';
const MAX_ADD_REPO_PARAM_LENGTH = 2048;
const MAX_BATCH_STAR_CONTENT_LENGTH = 10 * 1024 * 1024;
const MAX_SNIPPET_CONTENT_LENGTH = 1024 * 1024;
const MAX_SNIPPET_TITLE_LENGTH = 512;
const MAX_SNIPPET_FILENAME_LENGTH = 255;
// Percent-encoding UTF-8 CJK text can expand each character up to 9 ASCII chars.
const MAX_RAW_URL_LENGTH = MAX_BATCH_STAR_CONTENT_LENGTH * 9 + 4096;

const ADD_REPO_ACTIONS = new Set(['add-repo', 'add', 'add-repository', 'repo', 'star']);

const BATCH_STAR_ACTIONS = new Set([
  'batch-star',
  'import-text',
  'import-article',
  'article',
  'batch',
  'import',
]);

const SAVE_SNIPPET_ACTIONS = new Set(['save-snippet', 'snippet', 'gist', 'save-gist']);
const WATCH_RELEASE_ACTIONS = new Set(['watch-release', 'release', 'subscribe-release']);
const OPEN_REPO_ACTIONS = new Set(['open-repo', 'open', 'view-repo']);

const ACCEPTED_ACTIONS = new Set([
  ...ADD_REPO_ACTIONS,
  ...BATCH_STAR_ACTIONS,
  ...SAVE_SNIPPET_ACTIONS,
  ...WATCH_RELEASE_ACTIONS,
  ...OPEN_REPO_ACTIONS,
]);

const REPO_PARAM_KEYS = ['repo', 'url', 'repository'];
const CONTENT_PARAM_KEYS = ['content', 'text', 'body', 'markdown', 'article'];
const SNIPPET_CONTENT_PARAM_KEYS = ['content', 'code', 'text', 'body'];
const SNIPPET_GIST_URL_PARAM_KEYS = ['url', 'gist', 'gistUrl'];
const SNIPPET_TITLE_PARAM_KEYS = ['title', 'description', 'name'];
const SNIPPET_FILENAME_PARAM_KEYS = ['filename', 'file'];
const SNIPPET_PUBLIC_PARAM_KEYS = ['public', 'isPublic'];
const STAR_PARAM_KEYS = ['star', 'starred', 'addStar', 'autoStar'];

const STAR_TRUE_VALUES = new Set(['true', '1', 'yes', 'y', 'on']);
const STAR_FALSE_VALUES = new Set(['false', '0', 'no', 'n', 'off']);
const PLAIN_ENCODINGS = new Set([
  '',
  'plain',
  'text',
  'txt',
  'utf8',
  'utf-8',
  'markdown',
  'md',
  'html',
  'raw',
  'url',
  'uri',
  'urlencode',
  'urlencoded',
  'percent',
]);

const RESERVED_GITHUB_ROOTS = new Set([
  'about',
  'account',
  'apps',
  'blog',
  'business',
  'careers',
  'codespaces',
  'collections',
  'contact',
  'customer-stories',
  'dashboard',
  'developer',
  'donate',
  'education',
  'enterprise',
  'events',
  'explore',
  'features',
  'home',
  'issues',
  'join',
  'login',
  'logout',
  'marketplace',
  'mobile',
  'new',
  'notifications',
  'organizations',
  'orgs',
  'pages',
  'partners',
  'pricing',
  'projects',
  'pulls',
  'readme',
  'search',
  'security',
  'settings',
  'site',
  'sponsors',
  'stars',
  'topics',
  'trending',
  'users',
  'wiki',
  'sitemap',
]);

const GITHUB_OWNER_RE = /^(?=.{1,39}$)[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/;
const GITHUB_REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
const GIST_ID_RE = /^[A-Fa-f0-9]{8,64}$/;
const DOTS_ONLY_RE = /^\.+$/;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const BASE64URL_RE = /^[A-Za-z0-9_-]+={0,2}$/;

function fail(errorCode) {
  return { ok: false, errorCode };
}

function normalizeAction(url) {
  const hostSegment = (url.hostname || '').trim().toLowerCase();
  if (hostSegment) return hostSegment;
  const pathSegments = (url.pathname || '')
    .split('/')
    .map((segment) => segment.trim())
    .filter(Boolean);
  return (pathSegments[0] || '').toLowerCase();
}

function parseRepoValue(rawValue) {
  const trimmed = rawValue.trim();
  if (!trimmed) return null;

  let owner;
  let repoSegment;

  const hasScheme = /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(trimmed);
  const isSchemelessGithub = /^(?:www\.)?github\.com(?:\/|$)/i.test(trimmed);

  if (hasScheme || isSchemelessGithub) {
    let parsed;
    try {
      parsed = new URL(hasScheme ? trimmed : `https://${trimmed}`);
    } catch {
      return null;
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (host !== 'github.com' && host !== 'www.github.com') {
      return null;
    }
    if (parsed.port !== '' || parsed.username !== '' || parsed.password !== '') {
      return null;
    }

    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length < 2) {
      return null;
    }
    owner = segments[0];
    repoSegment = segments[1];
  } else {
    if (trimmed.startsWith('/') || /[?#\\\s]/.test(trimmed)) {
      return null;
    }
    const segments = trimmed.replace(/\/+$/, '').split('/');
    if (segments.length !== 2) {
      return null;
    }
    owner = segments[0];
    repoSegment = segments[1];
  }

  const cleanRepo = repoSegment.endsWith('.git') ? repoSegment.slice(0, -4) : repoSegment;

  if (!GITHUB_OWNER_RE.test(owner)) {
    return null;
  }
  if (RESERVED_GITHUB_ROOTS.has(owner.toLowerCase())) {
    return null;
  }
  if (!GITHUB_REPO_RE.test(cleanRepo) || DOTS_ONLY_RE.test(cleanRepo)) {
    return null;
  }

  return {
    repositoryFullName: `${owner}/${cleanRepo}`,
    repoUrl: `https://github.com/${owner}/${cleanRepo}`,
  };
}

function parseGistUrlValue(rawValue) {
  if (typeof rawValue !== 'string') return null;
  const trimmed = rawValue.trim();
  if (!trimmed || trimmed.length > MAX_ADD_REPO_PARAM_LENGTH || /\s/.test(trimmed)) {
    return null;
  }

  const hasScheme = /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(trimmed);
  const isSchemelessGist = /^gist\.github\.com(?:\/|$)/i.test(trimmed);
  if (!hasScheme && !isSchemelessGist) {
    return null;
  }

  let parsed;
  try {
    parsed = new URL(hasScheme ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  if (parsed.hostname.toLowerCase() !== 'gist.github.com') {
    return null;
  }
  if (parsed.port !== '' || parsed.username !== '' || parsed.password !== '') {
    return null;
  }

  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length === 0) {
    return null;
  }

  let owner = null;
  let gistId;
  if (segments.length === 1) {
    if (!GIST_ID_RE.test(segments[0])) return null;
    gistId = segments[0];
  } else {
    if (GITHUB_OWNER_RE.test(segments[0]) && GIST_ID_RE.test(segments[1])) {
      owner = segments[0];
      gistId = segments[1];
    } else if (GIST_ID_RE.test(segments[0])) {
      gistId = segments[0];
    } else {
      return null;
    }
  }

  const gistUrl = owner
    ? `https://gist.github.com/${owner}/${gistId}`
    : `https://gist.github.com/${gistId}`;

  return {
    owner,
    gistId,
    gistUrl,
  };
}

/**
 * Detects a single GitHub repository or Gist URL from clipboard text.
 * Only accepts explicit GitHub / Gist URLs (never bare `owner/repo` strings)
 * so ordinary file paths copied by developers never trigger false positives.
 */
function detectClipboardLink(rawText) {
  if (typeof rawText !== 'string') return null;
  const trimmed = rawText.trim();
  if (!trimmed || trimmed.length > MAX_ADD_REPO_PARAM_LENGTH || /\s/.test(trimmed)) {
    return null;
  }

  const gist = parseGistUrlValue(trimmed);
  if (gist) {
    return {
      kind: 'gist',
      gistId: gist.gistId,
      gistUrl: gist.gistUrl,
      normalizedUrl: gist.gistUrl.toLowerCase(),
      displayLabel: gist.owner ? `${gist.owner}/${gist.gistId}` : gist.gistId,
    };
  }

  const hasScheme = /^[a-zA-Z][a-zA-Z\d+.-]*:/.test(trimmed);
  const isSchemelessGithub = /^(?:www\.)?github\.com(?:\/|$)/i.test(trimmed);
  if (!hasScheme && !isSchemelessGithub) {
    return null;
  }

  const repo = parseRepoValue(trimmed);
  if (!repo) return null;

  let isReleaseUrl;
  try {
    const parsed = new URL(hasScheme ? trimmed : `https://${trimmed}`);
    const segments = parsed.pathname.split('/').filter(Boolean);
    isReleaseUrl = segments.length >= 3 && segments[2].toLowerCase() === 'releases';
  } catch {
    isReleaseUrl = false;
  }

  return {
    kind: 'repo',
    repositoryFullName: repo.repositoryFullName,
    repoUrl: repo.repoUrl,
    normalizedUrl: repo.repoUrl.toLowerCase(),
    displayLabel: repo.repositoryFullName,
    isReleaseUrl,
  };
}

function parseStarParam(searchParams) {
  let rawStar = null;
  for (const key of STAR_PARAM_KEYS) {
    if (searchParams.has(key)) {
      rawStar = searchParams.get(key);
      break;
    }
  }

  if (rawStar === null) {
    return { ok: true, star: false };
  }

  const normalized = rawStar.trim().toLowerCase();
  if (normalized === '' || STAR_FALSE_VALUES.has(normalized)) {
    return { ok: true, star: false };
  }
  if (STAR_TRUE_VALUES.has(normalized)) {
    return { ok: true, star: true };
  }
  return fail('invalid-star-param');
}

function decodeBase64Content(rawContent, isBase64Url) {
  const trimmed = rawContent.trim();
  if (!trimmed) {
    return fail('missing-content');
  }

  const pattern = isBase64Url ? BASE64URL_RE : BASE64_RE;
  if (!pattern.test(trimmed)) {
    return fail('invalid-content');
  }

  if (trimmed.length % 4 === 1) {
    return fail('invalid-content');
  }
  if (trimmed.includes('=') && trimmed.length % 4 !== 0) {
    return fail('invalid-content');
  }

  let normalized = isBase64Url ? trimmed.replace(/-/g, '+').replace(/_/g, '/') : trimmed;
  const remainder = normalized.length % 4;
  if (remainder !== 0) {
    normalized += '='.repeat(4 - remainder);
  }

  let decoded;
  try {
    decoded = Buffer.from(normalized, 'base64').toString('utf8');
  } catch {
    return fail('invalid-content');
  }

  return { ok: true, content: decoded };
}

/**
 * Reads the first non-whitespace query value for `keys` without turning
 * unescaped `+` into spaces (required so standard Base64 payloads with `+`
 * survive query parsing while `%20` still decodes as trimmable whitespace).
 */
function getRawQueryParamPreservingPlus(search, keys) {
  if (typeof search !== 'string' || search.length <= 1) {
    return { ok: true, value: null };
  }
  const keySet = new Set(keys);
  const byKey = new Map();
  const pairs = search.slice(1).split('&');
  for (const pair of pairs) {
    if (!pair) continue;
    const eqIndex = pair.indexOf('=');
    const rawKey = eqIndex >= 0 ? pair.slice(0, eqIndex) : pair;
    const rawVal = eqIndex >= 0 ? pair.slice(eqIndex + 1) : '';
    let decodedKey;
    try {
      decodedKey = decodeURIComponent(rawKey.replace(/\+/g, ' '));
    } catch {
      continue;
    }
    if (!keySet.has(decodedKey) || byKey.has(decodedKey)) {
      continue;
    }
    let decodedVal;
    try {
      decodedVal = decodeURIComponent(rawVal);
    } catch {
      byKey.set(decodedKey, { invalid: true });
      continue;
    }
    if (decodedVal.trim() !== '') {
      byKey.set(decodedKey, { value: decodedVal });
    }
  }
  for (const key of keys) {
    const entry = byKey.get(key);
    if (!entry) {
      continue;
    }
    if (entry.invalid) {
      return fail('invalid-content');
    }
    return { ok: true, value: entry.value };
  }
  return { ok: true, value: null };
}

function parseBatchStarUrl(url) {
  const encoding = (url.searchParams.get('encoding') || '').trim().toLowerCase();
  let content;

  if (encoding === 'base64' || encoding === 'base64url') {
    const rawResult = getRawQueryParamPreservingPlus(url.search, CONTENT_PARAM_KEYS);
    if (!rawResult.ok) {
      return rawResult;
    }
    if (rawResult.value === null) {
      return fail('missing-content');
    }
    const decoded = decodeBase64Content(rawResult.value, encoding === 'base64url');
    if (!decoded.ok) {
      return decoded;
    }
    content = decoded.content;
  } else if (PLAIN_ENCODINGS.has(encoding)) {
    let rawContent = null;
    for (const key of CONTENT_PARAM_KEYS) {
      const candidate = url.searchParams.get(key);
      if (typeof candidate === 'string' && candidate.trim() !== '') {
        rawContent = candidate;
        break;
      }
    }
    if (rawContent === null) {
      return fail('missing-content');
    }
    content = rawContent;
  } else {
    return fail('invalid-content');
  }

  if (content.length > MAX_BATCH_STAR_CONTENT_LENGTH) {
    return fail('content-too-large');
  }
  if (!content.trim()) {
    return fail('missing-content');
  }

  return {
    ok: true,
    action: 'batch-star',
    content,
  };
}

function parseRepoTarget(url) {
  let rawRepo = '';
  for (const key of REPO_PARAM_KEYS) {
    const candidate = url.searchParams.get(key);
    if (typeof candidate === 'string' && candidate.trim() !== '') {
      if (candidate.length > MAX_ADD_REPO_PARAM_LENGTH) {
        return fail('invalid-repo');
      }
      rawRepo = candidate.trim();
      break;
    }
  }
  if (!rawRepo) {
    return fail('missing-repo');
  }

  const repoInfo = parseRepoValue(rawRepo);
  if (!repoInfo) {
    return fail('invalid-repo');
  }

  return { ok: true, ...repoInfo };
}

function parseAddRepoUrl(url) {
  const repoResult = parseRepoTarget(url);
  if (!repoResult.ok) {
    return repoResult;
  }

  const starResult = parseStarParam(url.searchParams);
  if (!starResult.ok) {
    return starResult;
  }

  return {
    ok: true,
    action: 'add-repo',
    repositoryFullName: repoResult.repositoryFullName,
    repoUrl: repoResult.repoUrl,
    star: starResult.star,
  };
}

function parseWatchReleaseUrl(url) {
  const repoResult = parseRepoTarget(url);
  if (!repoResult.ok) {
    return repoResult;
  }
  return {
    ok: true,
    action: 'watch-release',
    repositoryFullName: repoResult.repositoryFullName,
    repoUrl: repoResult.repoUrl,
  };
}

function parseOpenRepoUrl(url) {
  const repoResult = parseRepoTarget(url);
  if (!repoResult.ok) {
    return repoResult;
  }
  return {
    ok: true,
    action: 'open-repo',
    repositoryFullName: repoResult.repositoryFullName,
    repoUrl: repoResult.repoUrl,
  };
}

function readFirstParam(searchParams, keys) {
  for (const key of keys) {
    const candidate = searchParams.get(key);
    if (typeof candidate === 'string' && candidate.trim() !== '') {
      return candidate;
    }
  }
  return null;
}

function parseSaveSnippetUrl(url) {
  const rawGistUrl = readFirstParam(url.searchParams, SNIPPET_GIST_URL_PARAM_KEYS);
  let gistInfo = null;
  if (rawGistUrl !== null) {
    if (rawGistUrl.length > MAX_ADD_REPO_PARAM_LENGTH) {
      return fail('invalid-content');
    }
    gistInfo = parseGistUrlValue(rawGistUrl);
    if (!gistInfo) {
      return fail('invalid-content');
    }
  }

  const encoding = (url.searchParams.get('encoding') || '').trim().toLowerCase();
  let content = '';
  if (encoding === 'base64' || encoding === 'base64url') {
    const rawResult = getRawQueryParamPreservingPlus(url.search, SNIPPET_CONTENT_PARAM_KEYS);
    if (!rawResult.ok) {
      return rawResult;
    }
    if (rawResult.value !== null) {
      const decoded = decodeBase64Content(rawResult.value, encoding === 'base64url');
      if (!decoded.ok) {
        return decoded;
      }
      content = decoded.content;
    }
  } else if (PLAIN_ENCODINGS.has(encoding)) {
    const rawContent = readFirstParam(url.searchParams, SNIPPET_CONTENT_PARAM_KEYS);
    if (rawContent !== null) {
      content = rawContent;
    }
  } else {
    return fail('invalid-content');
  }

  if (content.length > MAX_SNIPPET_CONTENT_LENGTH) {
    return fail('content-too-large');
  }

  const rawTitle = readFirstParam(url.searchParams, SNIPPET_TITLE_PARAM_KEYS);
  if (rawTitle !== null && rawTitle.length > MAX_SNIPPET_TITLE_LENGTH) {
    return fail('content-too-large');
  }
  const title = rawTitle ? rawTitle.trim() : '';

  const rawFilename = readFirstParam(url.searchParams, SNIPPET_FILENAME_PARAM_KEYS);
  if (rawFilename !== null && rawFilename.length > MAX_SNIPPET_FILENAME_LENGTH) {
    return fail('content-too-large');
  }
  const filename = rawFilename ? rawFilename.trim().replace(/[\\/]/g, '_') : '';

  let isPublic = false;
  for (const key of SNIPPET_PUBLIC_PARAM_KEYS) {
    if (url.searchParams.has(key)) {
      const normalized = (url.searchParams.get(key) || '').trim().toLowerCase();
      if (STAR_TRUE_VALUES.has(normalized)) {
        isPublic = true;
      } else if (normalized !== '' && !STAR_FALSE_VALUES.has(normalized)) {
        return fail('invalid-content');
      }
      break;
    }
  }

  if (!gistInfo && !content.trim()) {
    return fail('missing-content');
  }

  return {
    ok: true,
    action: 'save-snippet',
    gistUrl: gistInfo ? gistInfo.gistUrl : null,
    gistId: gistInfo ? gistInfo.gistId : null,
    title,
    filename,
    content,
    isPublic,
  };
}

function parseDeepLinkUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    return fail('invalid-url');
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return fail('invalid-url');
  }
  if (rawUrl.length > MAX_RAW_URL_LENGTH) {
    if (trimmed.toLowerCase().startsWith(`${DEEP_LINK_SCHEME}:`)) {
      return fail('content-too-large');
    }
    return fail('invalid-url');
  }

  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return fail('invalid-url');
  }

  if (url.protocol !== `${DEEP_LINK_SCHEME}:`) {
    return fail('invalid-url');
  }

  const action = normalizeAction(url);
  if (!action || !ACCEPTED_ACTIONS.has(action)) {
    return fail('unsupported-action');
  }

  if (BATCH_STAR_ACTIONS.has(action)) {
    return parseBatchStarUrl(url);
  }
  if (SAVE_SNIPPET_ACTIONS.has(action)) {
    return parseSaveSnippetUrl(url);
  }
  if (WATCH_RELEASE_ACTIONS.has(action)) {
    return parseWatchReleaseUrl(url);
  }
  if (OPEN_REPO_ACTIONS.has(action)) {
    return parseOpenRepoUrl(url);
  }
  return parseAddRepoUrl(url);
}

function findDeepLinkInArgv(argv) {
  if (!Array.isArray(argv)) return null;
  const prefix = `${DEEP_LINK_SCHEME}:`;
  for (const arg of argv) {
    if (typeof arg === 'string' && arg.toLowerCase().startsWith(prefix)) {
      return arg;
    }
  }
  return null;
}

function registerProtocolClient({ app, processObj = process, pathModule = path } = {}) {
  if (!app || typeof app.setAsDefaultProtocolClient !== 'function') {
    return false;
  }
  try {
    if (processObj?.defaultApp && Array.isArray(processObj.argv) && processObj.argv.length >= 2) {
      return Boolean(
        app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME, processObj.execPath, [
          pathModule.resolve(processObj.argv[1]),
        ]),
      );
    }
    return Boolean(app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME));
  } catch {
    return false;
  }
}

function sanitizeDeepLinkPreview(rawUrl) {
  if (typeof rawUrl !== 'string') {
    return `<${typeof rawUrl}>`;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return '<empty>';
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === `${DEEP_LINK_SCHEME}:`) {
      const action = normalizeAction(parsed);
      const safeAction = ACCEPTED_ACTIONS.has(action) ? action : '<unsupported-action>';
      const suffix = parsed.search ? '?<redacted>' : parsed.hash ? '#<redacted>' : '';
      return `${DEEP_LINK_SCHEME}://${safeAction}${suffix}`;
    }
    return `${parsed.protocol}//<redacted>`;
  } catch {
    return trimmed.toLowerCase().startsWith(`${DEEP_LINK_SCHEME}:`)
      ? `${DEEP_LINK_SCHEME}://<redacted>`
      : '<invalid-url>';
  }
}

function createDeepLinkCoordinator({
  maxPending = 20,
  onDispatch,
  onWakeWindow,
  onEnsureWindow,
  onLog,
} = {}) {
  const queueLimit = Number.isFinite(maxPending) && maxPending >= 1 ? Math.trunc(maxPending) : 20;
  let seq = 0;
  let rendererReady = false;
  const pending = [];

  function logSafe(entry) {
    if (typeof onLog !== 'function') return;
    try {
      onLog(entry);
    } catch {
      // diagnostics must never break deep-link handling
    }
  }

  function handleRawUrl(rawUrl) {
    const parsed = parseDeepLinkUrl(rawUrl);
    const id = `dl-${++seq}-${Date.now()}`;
    const receivedAt = new Date().toISOString();
    let event;
    if (!parsed.ok) {
      event = {
        id,
        ok: false,
        errorCode: parsed.errorCode,
        receivedAt,
      };
    } else if (parsed.action === 'batch-star') {
      event = {
        id,
        ok: true,
        action: 'batch-star',
        content: parsed.content,
        receivedAt,
      };
    } else if (parsed.action === 'save-snippet') {
      event = {
        id,
        ok: true,
        action: 'save-snippet',
        gistUrl: parsed.gistUrl,
        gistId: parsed.gistId,
        title: parsed.title,
        filename: parsed.filename,
        content: parsed.content,
        isPublic: parsed.isPublic,
        receivedAt,
      };
    } else if (parsed.action === 'watch-release' || parsed.action === 'open-repo') {
      event = {
        id,
        ok: true,
        action: parsed.action,
        repositoryFullName: parsed.repositoryFullName,
        repoUrl: parsed.repoUrl,
        receivedAt,
      };
    } else {
      event = {
        id,
        ok: true,
        action: parsed.action,
        repositoryFullName: parsed.repositoryFullName,
        repoUrl: parsed.repoUrl,
        star: parsed.star,
        receivedAt,
      };
    }

    if (!parsed.ok) {
      logSafe({
        level: 'warn',
        module: 'electron.deepLink',
        message: `Rejected deep link (${parsed.errorCode})`,
        data: {
          id,
          errorCode: parsed.errorCode,
          length: typeof rawUrl === 'string' ? rawUrl.length : null,
          preview: sanitizeDeepLinkPreview(rawUrl),
        },
      });
    } else if (parsed.action === 'batch-star') {
      logSafe({
        level: 'info',
        module: 'electron.deepLink',
        message: 'Accepted deep link',
        data: {
          id,
          action: 'batch-star',
          contentLength: parsed.content.length,
        },
      });
    } else if (parsed.action === 'save-snippet') {
      logSafe({
        level: 'info',
        module: 'electron.deepLink',
        message: 'Accepted deep link',
        data: {
          id,
          action: 'save-snippet',
          hasGistUrl: Boolean(parsed.gistUrl),
          contentLength: parsed.content.length,
        },
      });
    } else if (parsed.action === 'watch-release' || parsed.action === 'open-repo') {
      logSafe({
        level: 'info',
        module: 'electron.deepLink',
        message: 'Accepted deep link',
        data: {
          id,
          action: parsed.action,
          repositoryFullName: parsed.repositoryFullName,
        },
      });
    } else {
      logSafe({
        level: 'info',
        module: 'electron.deepLink',
        message: 'Accepted deep link',
        data: {
          id,
          action: parsed.action,
          repositoryFullName: parsed.repositoryFullName,
          star: parsed.star,
        },
      });
    }

    const shouldWakeWindow =
      parsed.ok &&
      (parsed.action === 'batch-star' ||
        parsed.action === 'save-snippet' ||
        parsed.action === 'open-repo' ||
        (parsed.action === 'add-repo' && !parsed.star));
    if (shouldWakeWindow) {
      if (typeof onWakeWindow === 'function') onWakeWindow(event);
    } else if (typeof onEnsureWindow === 'function') {
      onEnsureWindow(event);
    }

    if (rendererReady) {
      if (typeof onDispatch === 'function') onDispatch(event);
    } else {
      pending.push(event);
      while (pending.length > queueLimit) {
        pending.shift();
      }
    }

    return event;
  }

  function consumePending() {
    rendererReady = true;
    return pending.splice(0, pending.length);
  }

  function markRendererReady() {
    return consumePending();
  }

  function markRendererNotReady() {
    rendererReady = false;
  }

  return {
    handleRawUrl,
    consumePending,
    markRendererReady,
    markRendererNotReady,
    isRendererReady: () => rendererReady,
    getPendingCount: () => pending.length,
  };
}

module.exports = {
  DEEP_LINK_SCHEME,
  MAX_ADD_REPO_PARAM_LENGTH,
  MAX_BATCH_STAR_CONTENT_LENGTH,
  MAX_SNIPPET_CONTENT_LENGTH,
  MAX_SNIPPET_TITLE_LENGTH,
  MAX_SNIPPET_FILENAME_LENGTH,
  MAX_RAW_URL_LENGTH,
  ADD_REPO_ACTIONS,
  BATCH_STAR_ACTIONS,
  SAVE_SNIPPET_ACTIONS,
  WATCH_RELEASE_ACTIONS,
  OPEN_REPO_ACTIONS,
  ACCEPTED_ACTIONS,
  RESERVED_GITHUB_ROOTS,
  parseGistUrlValue,
  detectClipboardLink,
  sanitizeDeepLinkPreview,
  parseDeepLinkUrl,
  findDeepLinkInArgv,
  registerProtocolClient,
  createDeepLinkCoordinator,
};
