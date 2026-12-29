#!/usr/bin/env node
/**
 * Path-aware `:latest` promotion eligibility check for Docker publish workflows.
 *
 * Zero external dependencies: uses only Node.js built-ins and global `fetch` so
 * it can run directly on GitHub-hosted runners inside Docker publish jobs
 * without `npm ci`.
 *
 * Parses the caller workflow's own `on.push.paths` as the single source of
 * truth and inspects `CANDIDATE_SHA...heads/main` via the GitHub REST API:
 * - Promotes when `CANDIDATE_SHA === heads/main`.
 * - Promotes when `CANDIDATE_SHA` is an ancestor of `heads/main` (`ahead`),
 *   within GitHub Compare API truncation limits (`ahead_by <= 250` and
 *   `files.length < 300`), and none of the changed files (`filename` or
 *   `previous_filename`) match `on.push.paths`.
 * - Fails closed (skips `:latest`) on matching path changes, non-ancestor
 *   compare status (`behind`, `diverged`, etc.), or Compare API truncation.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_BRANCH = 'main';
const DEFAULT_API_BASE_URL = 'https://api.github.com';
const DEFAULT_TIMEOUT_MS = 15000;
const MAX_COMPARE_COMMITS = 250;
const COMPARE_FILES_TRUNCATION_LIMIT = 300;
const MAX_MATCHED_SAMPLES = 5;

const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHA_PATTERN = /^[0-9a-fA-F]{7,64}$/;

const USAGE =
  'Usage: node scripts/check-docker-latest-eligibility.cjs --workflow <workflow-file> [--branch <branch>]';

/** Strip inline YAML comments outside single or double quotes. */
function stripInlineComment(value) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch === "'" && !inDouble) {
      if (inSingle && value[i + 1] === "'") {
        i += 1;
        continue;
      }
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle) {
      if (inDouble && value[i - 1] === '\\') {
        continue;
      }
      inDouble = !inDouble;
    } else if (ch === '#' && !inSingle && !inDouble) {
      if (i === 0 || /\s/.test(value[i - 1])) {
        return value.slice(0, i).trim();
      }
    }
  }
  return value.trim();
}

/** Unquote a YAML scalar string (single-quoted, double-quoted, or plain). */
function unquoteYamlScalar(raw) {
  const cleaned = stripInlineComment(raw);
  if (cleaned.length >= 2 && cleaned.startsWith("'") && cleaned.endsWith("'")) {
    return cleaned.slice(1, -1).replace(/''/g, "'");
  }
  if (cleaned.length >= 2 && cleaned.startsWith('"') && cleaned.endsWith('"')) {
    return cleaned.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  return cleaned;
}

/** Parse a YAML inline flow sequence like `['a', "b", c]`. */
function parseFlowSequence(raw) {
  const inner = raw.slice(1, -1).trim();
  if (!inner) return [];

  const items = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === "'" && !inDouble) {
      if (inSingle && inner[i + 1] === "'") {
        current += "''";
        i += 1;
        continue;
      }
      inSingle = !inSingle;
      current += ch;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      current += ch;
    } else if (ch === ',' && !inSingle && !inDouble) {
      const parsed = unquoteYamlScalar(current);
      if (parsed) items.push(parsed);
      current = '';
    } else {
      current += ch;
    }
  }

  const tail = unquoteYamlScalar(current);
  if (tail) items.push(tail);
  return items;
}

/** Count leading spaces on a line. */
function getIndent(line) {
  let count = 0;
  while (count < line.length && line[count] === ' ') {
    count += 1;
  }
  return count;
}

/**
 * Extract `on.push.paths` from a GitHub Actions workflow YAML string.
 * Throws if `on.push.paths` cannot be found or is empty.
 */
function extractPushPathsFromWorkflow(yamlContent) {
  if (typeof yamlContent !== 'string' || !yamlContent.trim()) {
    throw new Error('Workflow YAML content is empty.');
  }

  const lines = yamlContent.split(/\r?\n/);

  let onIndent = -1;
  let pushIndent = -1;
  let pathsIndent = -1;
  const paths = [];

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    const indent = getIndent(rawLine);

    if (onIndent === -1) {
      if (/^(?:on|'on'|"on")\s*:/.test(trimmed) && indent === 0) {
        onIndent = indent;
      }
      continue;
    }

    if (indent <= onIndent) {
      break;
    }

    if (pushIndent === -1) {
      if (/^push\s*:/.test(trimmed)) {
        pushIndent = indent;
      }
      continue;
    }

    if (indent <= pushIndent) {
      break;
    }

    if (pathsIndent === -1) {
      const pathsMatch = trimmed.match(/^paths\s*:\s*(.*)$/);
      if (pathsMatch) {
        const inlineValue = stripInlineComment(pathsMatch[1]);
        if (inlineValue.startsWith('[') && inlineValue.endsWith(']')) {
          paths.push(...parseFlowSequence(inlineValue));
          break;
        }
        pathsIndent = indent;
      }
      continue;
    }

    if (indent < pathsIndent || (indent === pathsIndent && !trimmed.startsWith('-'))) {
      break;
    }

    const itemMatch = trimmed.match(/^-\s+(.*)$/);
    if (itemMatch) {
      const parsed = unquoteYamlScalar(itemMatch[1]);
      if (parsed) {
        paths.push(parsed);
      }
    }
  }

  if (paths.length === 0) {
    throw new Error('Could not find non-empty on.push.paths in workflow file.');
  }

  return paths;
}

/** Read a workflow YAML file and return its `on.push.paths` array. */
function loadWorkflowPushPaths(workflowPath) {
  const resolvedPath = path.resolve(workflowPath);
  const content = fs.readFileSync(resolvedPath, 'utf8');
  return extractPushPathsFromWorkflow(content);
}

/** Normalize a repository-relative path or glob pattern to POSIX separators. */
function normalizeRepoPath(input) {
  if (typeof input !== 'string') return '';
  return input.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

/**
 * Compile a single positive GitHub Actions `paths` glob pattern into a RegExp.
 * Supports literal paths, `*` (non-slash), `**` (recursive), and `?` (single non-slash).
 */
function globToRegExp(rawPattern) {
  const normalized = normalizeRepoPath(rawPattern).replace(/(?:\/\*\*){2,}/g, '/**');
  let regex = '^';

  for (let i = 0; i < normalized.length;) {
    if (normalized.startsWith('/**/', i)) {
      regex += '\\/(?:.*\\/)?';
      i += 4;
    } else if (i === 0 && normalized.startsWith('**/')) {
      regex += '(?:.*\\/)?';
      i += 3;
    } else if (normalized.startsWith('/**', i) && i + 3 === normalized.length) {
      regex += '\\/.*';
      i += 3;
    } else if (normalized.startsWith('**', i)) {
      regex += '.*';
      i += 2;
    } else if (normalized[i] === '*') {
      regex += '[^/]*';
      i += 1;
    } else if (normalized[i] === '?') {
      regex += '[^/]';
      i += 1;
    } else {
      regex += normalized[i].replace(/[.+^${}()|[\]\\]/g, '\\$&');
      i += 1;
    }
  }

  regex += '$';
  return new RegExp(regex);
}

/**
 * Evaluate whether `filePath` matches a list of GitHub Actions `paths` patterns
 * (supporting `!` negation patterns evaluated in order).
 */
function matchesPathFilters(filePath, patterns) {
  const normalizedPath = normalizeRepoPath(filePath);
  if (!normalizedPath || !Array.isArray(patterns) || patterns.length === 0) {
    return false;
  }

  let matched = false;
  for (const rawPattern of patterns) {
    if (typeof rawPattern !== 'string' || !rawPattern) continue;
    const negated = rawPattern.startsWith('!');
    const inner = negated ? rawPattern.slice(1) : rawPattern;
    if (!inner) continue;
    const re = globToRegExp(inner);
    if (re.test(normalizedPath)) {
      matched = !negated;
    }
  }

  return matched;
}

/** Perform an authenticated GitHub REST API GET request and return parsed JSON. */
async function githubApiGet(url, token, fetchImpl = fetch, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'GithubStarsManager-docker-latest-eligibility',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`GitHub API request failed with HTTP ${response.status} for ${url}`);
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Determine whether `candidateSha` is eligible to promote `:latest` for the
 * given workflow file.
 */
async function checkDockerLatestEligibility(options = {}) {
  const {
    workflowPath,
    candidateSha,
    repository,
    token,
    branch = DEFAULT_BRANCH,
    apiBaseUrl = DEFAULT_API_BASE_URL,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    fetchImpl = fetch,
  } = options;

  if (!workflowPath || typeof workflowPath !== 'string') {
    throw new Error('Missing required workflowPath.');
  }
  if (!candidateSha || typeof candidateSha !== 'string' || !SHA_PATTERN.test(candidateSha)) {
    throw new Error(`Invalid or missing candidateSha: ${JSON.stringify(candidateSha)}`);
  }
  if (!repository || typeof repository !== 'string' || !REPO_PATTERN.test(repository)) {
    throw new Error(`Invalid or missing repository: ${JSON.stringify(repository)}`);
  }

  const patterns = loadWorkflowPushPaths(workflowPath);
  const baseUrl = String(apiBaseUrl || DEFAULT_API_BASE_URL).replace(/\/+$/, '');

  const refUrl = `${baseUrl}/repos/${repository}/git/ref/heads/${encodeURIComponent(branch)}`;
  const refData = await githubApiGet(refUrl, token, fetchImpl, timeoutMs);
  const currentSha = refData?.object?.sha;
  if (typeof currentSha !== 'string' || !SHA_PATTERN.test(currentSha)) {
    throw new Error(`Unexpected git ref response: missing valid object.sha from ${refUrl}`);
  }

  if (currentSha === candidateSha) {
    return {
      eligible: true,
      reason: 'head-match',
      candidateSha,
      currentSha,
      matchedFiles: [],
      patterns,
    };
  }

  const compareUrl = `${baseUrl}/repos/${repository}/compare/${encodeURIComponent(candidateSha)}...${encodeURIComponent(currentSha)}`;
  const compareData = await githubApiGet(compareUrl, token, fetchImpl, timeoutMs);

  const status = compareData?.status;
  if (status !== 'ahead') {
    return {
      eligible: false,
      reason: 'non-ancestor',
      status: status || 'unknown',
      candidateSha,
      currentSha,
      matchedFiles: [],
      patterns,
    };
  }

  const aheadBy = compareData?.ahead_by;
  if (typeof aheadBy !== 'number' || aheadBy > MAX_COMPARE_COMMITS) {
    return {
      eligible: false,
      reason: 'compare-truncated-commits',
      aheadBy: typeof aheadBy === 'number' ? aheadBy : null,
      candidateSha,
      currentSha,
      matchedFiles: [],
      patterns,
    };
  }

  const files = compareData?.files;
  if (!Array.isArray(files) || files.length >= COMPARE_FILES_TRUNCATION_LIMIT) {
    return {
      eligible: false,
      reason: 'compare-truncated-files',
      aheadBy,
      fileCount: Array.isArray(files) ? files.length : null,
      candidateSha,
      currentSha,
      matchedFiles: [],
      patterns,
    };
  }

  const matchedSet = new Set();
  for (const file of files) {
    if (!file || typeof file !== 'object') continue;
    const candidates = [file.filename, file.previous_filename];
    for (const filePath of candidates) {
      if (typeof filePath === 'string' && filePath && matchesPathFilters(filePath, patterns)) {
        matchedSet.add(normalizeRepoPath(filePath));
      }
    }
  }

  const matchedFiles = [...matchedSet];
  if (matchedFiles.length > 0) {
    return {
      eligible: false,
      reason: 'matching-paths-changed',
      aheadBy,
      fileCount: files.length,
      candidateSha,
      currentSha,
      matchedFiles,
      patterns,
    };
  }

  return {
    eligible: true,
    reason: 'no-matching-paths-changed',
    aheadBy,
    fileCount: files.length,
    candidateSha,
    currentSha,
    matchedFiles: [],
    patterns,
  };
}

/** Format a human-readable log message for the eligibility result. */
function formatEligibilityMessage(result, workflowPath) {
  const shortCandidate = result.candidateSha.slice(0, 12);
  const shortCurrent = result.currentSha.slice(0, 12);

  switch (result.reason) {
    case 'head-match':
      return `Promoting latest: ${shortCandidate} matches current main head.`;
    case 'no-matching-paths-changed':
      return `Promoting latest: ${shortCandidate} is ${result.aheadBy} commit(s) behind main (${shortCurrent}), and none of the ${result.fileCount} changed file(s) match ${workflowPath} on.push.paths.`;
    case 'non-ancestor':
      return `Skipping latest: ${shortCandidate} is not an ancestor of main (${shortCurrent}, compare status=${result.status}).`;
    case 'compare-truncated-commits':
      return `::warning::Skipping latest: compare ${shortCandidate}...${shortCurrent} exceeded GitHub Compare API commit limit (ahead_by=${result.aheadBy} > ${MAX_COMPARE_COMMITS}); failing closed.`;
    case 'compare-truncated-files':
      return `::warning::Skipping latest: compare ${shortCandidate}...${shortCurrent} reached GitHub Compare API file limit (files=${result.fileCount} >= ${COMPARE_FILES_TRUNCATION_LIMIT}); failing closed.`;
    case 'matching-paths-changed': {
      const sample = result.matchedFiles.slice(0, MAX_MATCHED_SAMPLES).join(', ');
      const extra =
        result.matchedFiles.length > MAX_MATCHED_SAMPLES
          ? ` (+${result.matchedFiles.length - MAX_MATCHED_SAMPLES} more)`
          : '';
      return `Skipping latest: ${shortCandidate}...${shortCurrent} includes ${result.matchedFiles.length} path(s) matching ${workflowPath} on.push.paths: ${sample}${extra}.`;
    }
    default:
      return `Skipping latest: unknown reason (${result.reason}).`;
  }
}

/** Parse CLI arguments. */
function parseArgs(argv) {
  let workflowPath = null;
  let branch = DEFAULT_BRANCH;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--workflow') {
      const next = argv[i + 1];
      if (!next) {
        return { error: `Missing value for --workflow.\n${USAGE}` };
      }
      workflowPath = next;
      i += 1;
    } else if (arg.startsWith('--workflow=')) {
      workflowPath = arg.slice('--workflow='.length);
      if (!workflowPath) {
        return { error: `Missing value for --workflow.\n${USAGE}` };
      }
    } else if (arg === '--branch') {
      const next = argv[i + 1];
      if (!next) {
        return { error: `Missing value for --branch.\n${USAGE}` };
      }
      branch = next;
      i += 1;
    } else if (arg.startsWith('--branch=')) {
      branch = arg.slice('--branch='.length);
      if (!branch) {
        return { error: `Missing value for --branch.\n${USAGE}` };
      }
    } else {
      return { error: `Unknown argument: ${arg}\n${USAGE}` };
    }
  }

  if (!workflowPath) {
    return { error: `Missing required --workflow option.\n${USAGE}` };
  }

  return { workflowPath, branch };
}

/** CLI entry point: logs diagnostics to stderr and prints `promote` or `skip` to stdout. */
async function main(argv = process.argv.slice(2), env = process.env, io = {}) {
  const stdout = io.stdout || process.stdout;
  const stderr = io.stderr || process.stderr;

  const parsed = parseArgs(argv);
  if (parsed.error) {
    stderr.write(`${parsed.error}\n`);
    return 2;
  }

  try {
    const result = await checkDockerLatestEligibility({
      workflowPath: parsed.workflowPath,
      branch: parsed.branch,
      candidateSha: env.CANDIDATE_SHA || env.GITHUB_SHA,
      repository: env.GITHUB_REPOSITORY,
      token: env.GH_TOKEN || env.GITHUB_TOKEN,
      apiBaseUrl: env.GITHUB_API_URL || DEFAULT_API_BASE_URL,
      fetchImpl: io.fetchImpl || fetch,
    });

    stderr.write(`${formatEligibilityMessage(result, parsed.workflowPath)}\n`);
    stdout.write(`${result.eligible ? 'promote' : 'skip'}\n`);
    return 0;
  } catch (err) {
    stderr.write(`Error checking latest eligibility: ${err.message}\n`);
    return 1;
  }
}

if (require.main === module) {
  main().then((code) => {
    process.exit(code);
  });
}

module.exports = {
  MAX_COMPARE_COMMITS,
  COMPARE_FILES_TRUNCATION_LIMIT,
  extractPushPathsFromWorkflow,
  loadWorkflowPushPaths,
  normalizeRepoPath,
  globToRegExp,
  matchesPathFilters,
  checkDockerLatestEligibility,
  formatEligibilityMessage,
  parseArgs,
  main,
};
