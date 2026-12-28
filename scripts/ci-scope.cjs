#!/usr/bin/env node
/**
 * Decide whether heavy code-validation jobs need to run for this event.
 *
 * Pull requests containing only Markdown or docs/ changes skip the expensive
 * jobs. Main pushes and tags always run because every release commit must be
 * fully verified. The workflow keeps a lightweight gate job so required checks
 * are still reported instead of remaining pending forever.
 */
'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');

const DEFAULT_ROOT = path.resolve(__dirname, '..');

const FULL_SCOPE = Object.freeze({
  run: true,
  format: true,
  server: true,
  worker: true,
  desktop: true,
});

const DESKTOP_PREFIXES = [
  'src/',
  'public/',
  'electron/',
  'assets/',
  'scripts/mac/',
  '.github/actions/build-desktop-app/',
];

const DESKTOP_EXACT_PATHS = new Set([
  'index.html',
  'vite.config.ts',
  'postcss.config.js',
  'tsconfig.json',
  'tsconfig.app.json',
  'tsconfig.node.json',
  'package.json',
  'package-lock.json',
  'electron-builder.yml',
  'scripts/update-version.cjs',
  'scripts/check-bundle-size.cjs',
  'scripts/check-release-version.cjs',
  'scripts/select-macos-runner.cjs',
  'scripts/ci-scope.cjs',
  '.github/workflows/build-desktop.yml',
]);

/** Return true when a repository-relative path is documentation. */
function isDocsPath(filePath) {
  return (
    filePath === 'README.md' ||
    filePath === 'README_zh.md' ||
    filePath.endsWith('.md') ||
    filePath.startsWith('docs/')
  );
}

/** Return true only for a non-empty changeset containing documentation. */
function docsOnly(files) {
  return files.length > 0 && files.every(isDocsPath);
}

/** Return true when a path affects backend server CI checks. */
function isServerPath(filePath) {
  return (
    filePath.startsWith('server/') ||
    filePath.startsWith('electron/') ||
    filePath.startsWith('tests/fixtures/') ||
    filePath === 'package.json' ||
    filePath === '.github/workflows/ci.yml' ||
    filePath === 'scripts/ci-scope.cjs'
  );
}

/** Return true when a path affects Cloudflare Worker CI checks. */
function isWorkerPath(filePath) {
  return (
    filePath.startsWith('cloudflare-worker/') ||
    filePath === '.github/workflows/ci.yml' ||
    filePath === 'scripts/ci-scope.cjs'
  );
}

/** Return true when a path affects desktop build inputs. */
function isDesktopPath(filePath) {
  return (
    DESKTOP_EXACT_PATHS.has(filePath) ||
    DESKTOP_PREFIXES.some((prefix) => filePath.startsWith(prefix))
  );
}

/** Classify changed files into CI scope booleans. */
function classifyScope(files) {
  if (files.length === 0) return { ...FULL_SCOPE };
  return {
    run: !docsOnly(files),
    format: true,
    server: files.some(isServerPath),
    worker: files.some(isWorkerPath),
    desktop: files.some(isDesktopPath),
  };
}

/** List every path changed between two commits, including rename endpoints. */
function changedFiles(root, base, head) {
  const result = spawnSync(
    'git',
    // Disable rename detection so moving code into docs still reports the
    // deleted code path and cannot be misclassified as docs-only.
    ['-C', root, 'diff', '--no-renames', '--name-only', '-z', `${base}...${head}`],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error((result.stderr || result.stdout || 'git diff failed').trim());
  }
  return result.stdout.split('\0').filter(Boolean);
}

/** Publish the decisions as GitHub Actions step outputs. */
function writeOutput(scope) {
  const entries = [
    ['run', scope.run ? 'true' : 'false'],
    ['format', scope.format ? 'true' : 'false'],
    ['server', scope.server ? 'true' : 'false'],
    ['worker', scope.worker ? 'true' : 'false'],
    ['desktop', scope.desktop ? 'true' : 'false'],
  ];
  if (process.env.GITHUB_OUTPUT) {
    const body = entries.map(([key, value]) => `${key}=${value}`).join('\n') + '\n';
    require('node:fs').appendFileSync(process.env.GITHUB_OUTPUT, body);
  }
  console.log(`ci-scope: ${entries.map(([key, value]) => `${key}=${value}`).join(' ')}`);
}

/** Classify the current event and decide which CI scopes are required. */
function run(env = process.env) {
  if (env.GITHUB_EVENT_NAME !== 'pull_request') {
    writeOutput(FULL_SCOPE);
    return;
  }

  const base = env.PR_BASE_SHA;
  const head = env.PR_HEAD_SHA || 'HEAD';
  if (!base) {
    console.warn('ci-scope: pull request base SHA missing; running full CI');
    writeOutput(FULL_SCOPE);
    return;
  }

  try {
    const files = changedFiles(env.CI_SCOPE_ROOT || DEFAULT_ROOT, base, head);
    console.log(`ci-scope: ${files.length} changed file(s)`);
    writeOutput(classifyScope(files));
  } catch (err) {
    console.warn(`ci-scope: ${err.message}; running full CI`);
    writeOutput(FULL_SCOPE);
  }
}

if (require.main === module) run();

module.exports = {
  classifyScope,
  docsOnly,
  isDesktopPath,
  isDocsPath,
  isServerPath,
  isWorkerPath,
};
