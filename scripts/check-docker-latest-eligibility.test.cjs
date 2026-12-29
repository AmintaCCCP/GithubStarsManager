'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');

const {
  extractPushPathsFromWorkflow,
  loadWorkflowPushPaths,
  matchesPathFilters,
  checkDockerLatestEligibility,
  formatEligibilityMessage,
  main,
} = require('./check-docker-latest-eligibility.cjs');

const ROOT = path.resolve(__dirname, '..');
const BACKEND_WORKFLOW = path.join(ROOT, '.github/workflows/docker-publish.yml');
const FRONTEND_WORKFLOW = path.join(ROOT, '.github/workflows/docker-publish-frontend.yml');
const FULLSTACK_WORKFLOW = path.join(ROOT, '.github/workflows/docker-publish-fullstack.yml');

const CANDIDATE_SHA = '1111111111111111111111111111111111111111';
const MAIN_HEAD_SHA = '2222222222222222222222222222222222222222';
const REPO = 'AmintaCCCP/GithubStarsManager';

/** Create a mock fetch implementation backed by a URL-to-response map. */
function createMockFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init });
    for (const [pattern, payload] of routes) {
      const matched = typeof pattern === 'string' ? url === pattern : pattern.test(url);
      if (matched) {
        if (typeof payload === 'function') {
          return payload(url, init);
        }
        return {
          ok: true,
          status: 200,
          json: async () => payload,
        };
      }
    }
    return {
      ok: false,
      status: 404,
      json: async () => ({ message: 'Not Found' }),
    };
  };
  return { fetchImpl, calls };
}

test('extractPushPathsFromWorkflow parses all three real Docker publish workflows', () => {
  const backendPaths = loadWorkflowPushPaths(BACKEND_WORKFLOW);
  assert.ok(backendPaths.includes('server/**'));
  assert.ok(backendPaths.includes('.github/workflows/docker-publish.yml'));

  const frontendPaths = loadWorkflowPushPaths(FRONTEND_WORKFLOW);
  assert.ok(frontendPaths.includes('Dockerfile'));
  assert.ok(frontendPaths.includes('src/**'));
  assert.ok(frontendPaths.includes('.github/workflows/docker-publish-frontend.yml'));

  const fullstackPaths = loadWorkflowPushPaths(FULLSTACK_WORKFLOW);
  assert.ok(fullstackPaths.includes('Dockerfile.fullstack'));
  assert.ok(fullstackPaths.includes('server/**'));
  assert.ok(fullstackPaths.includes('src/**'));
  assert.ok(fullstackPaths.includes('.github/workflows/docker-publish-fullstack.yml'));
});

test('extractPushPathsFromWorkflow supports quotes, comments, and inline flow sequences', () => {
  const blockYaml = `
name: Example
on:
  push:
    branches: [main]
    paths:
      # comment line
      - 'server/**' # trailing comment
      - "docs/v?.md"
      - '!server/README.md'
      - Dockerfile
  pull_request:
    paths:
      - 'other/**'
`;
  assert.deepEqual(extractPushPathsFromWorkflow(blockYaml), [
    'server/**',
    'docs/v?.md',
    '!server/README.md',
    'Dockerfile',
  ]);

  const flowYaml = `
on:
  push:
    paths: ['src/**', "!src/ignored.ts", Dockerfile]
`;
  assert.deepEqual(extractPushPathsFromWorkflow(flowYaml), [
    'src/**',
    '!src/ignored.ts',
    'Dockerfile',
  ]);

  assert.throws(() => extractPushPathsFromWorkflow('on:\n  push:\n    branches: [main]\n'));
});

test('matchesPathFilters handles literal paths, *, **, ?, and ordered ! negation rules', () => {
  // Literal paths
  assert.equal(matchesPathFilters('Dockerfile', ['Dockerfile']), true);
  assert.equal(matchesPathFilters('Dockerfile.fullstack', ['Dockerfile']), false);

  // Single-segment wildcard `*` does not cross `/`
  assert.equal(matchesPathFilters('src/index.ts', ['src/*.ts']), true);
  assert.equal(matchesPathFilters('src/nested/index.ts', ['src/*.ts']), false);

  // Recursive wildcard `**`
  assert.equal(matchesPathFilters('server/Dockerfile', ['server/**']), true);
  assert.equal(matchesPathFilters('server/src/routes/health.ts', ['server/**']), true);
  assert.equal(matchesPathFilters('server-extra/index.ts', ['server/**']), false);

  assert.equal(matchesPathFilters('index.ts', ['**/*.ts']), true);
  assert.equal(matchesPathFilters('a/b/c.ts', ['**/*.ts']), true);
  assert.equal(matchesPathFilters('a/b/c.js', ['**/*.ts']), false);

  assert.equal(matchesPathFilters('src/index.ts', ['src/**/*.ts']), true);
  assert.equal(matchesPathFilters('src/a/b/index.ts', ['src/**/*.ts']), true);
  assert.equal(matchesPathFilters('other/a/index.ts', ['src/**/*.ts']), false);

  // Single-character wildcard `?` does not cross `/`
  assert.equal(matchesPathFilters('docs/v1.md', ['docs/v?.md']), true);
  assert.equal(matchesPathFilters('docs/v10.md', ['docs/v?.md']), false);
  assert.equal(matchesPathFilters('docs/v/.md', ['docs/v?.md']), false);

  // Sequential `!` negation and re-inclusion
  const patterns = ['server/**', '!server/**/*.md', 'server/CRITICAL.md'];
  assert.equal(matchesPathFilters('server/src/index.ts', patterns), true);
  assert.equal(matchesPathFilters('server/README.md', patterns), false);
  assert.equal(matchesPathFilters('server/docs/guide.md', patterns), false);
  assert.equal(matchesPathFilters('server/CRITICAL.md', patterns), true);
});

test('promotes directly when CANDIDATE_SHA matches current heads/main without calling compare API', async () => {
  const { fetchImpl, calls } = createMockFetch([
    [`https://api.github.com/repos/${REPO}/git/ref/heads/main`, { object: { sha: CANDIDATE_SHA } }],
  ]);

  const result = await checkDockerLatestEligibility({
    workflowPath: BACKEND_WORKFLOW,
    candidateSha: CANDIDATE_SHA,
    repository: REPO,
    token: 'test-token',
    fetchImpl,
  });

  assert.equal(result.eligible, true);
  assert.equal(result.reason, 'head-match');
  assert.equal(calls.length, 1);
  assert.match(formatEligibilityMessage(result, BACKEND_WORKFLOW), /Promoting latest/);
});

test('promotes when main advanced only with non-matching paths', async () => {
  const { fetchImpl, calls } = createMockFetch([
    [`https://api.github.com/repos/${REPO}/git/ref/heads/main`, { object: { sha: MAIN_HEAD_SHA } }],
    [
      `https://api.github.com/repos/${REPO}/compare/${CANDIDATE_SHA}...${MAIN_HEAD_SHA}`,
      {
        status: 'ahead',
        ahead_by: 2,
        files: [
          { filename: 'docs/ci-and-testing.md', status: 'modified' },
          { filename: 'src/App.tsx', status: 'modified' },
        ],
      },
    ],
  ]);

  const result = await checkDockerLatestEligibility({
    workflowPath: BACKEND_WORKFLOW,
    candidateSha: CANDIDATE_SHA,
    repository: REPO,
    token: 'test-token',
    fetchImpl,
  });

  assert.equal(result.eligible, true);
  assert.equal(result.reason, 'no-matching-paths-changed');
  assert.deepEqual(result.matchedFiles, []);
  assert.equal(calls.length, 2);
});

test('skips when compare includes added, modified, or renamed-out (previous_filename) matching paths', async () => {
  // Added / modified file inside server/**
  const modifiedMock = createMockFetch([
    [`https://api.github.com/repos/${REPO}/git/ref/heads/main`, { object: { sha: MAIN_HEAD_SHA } }],
    [
      `https://api.github.com/repos/${REPO}/compare/${CANDIDATE_SHA}...${MAIN_HEAD_SHA}`,
      {
        status: 'ahead',
        ahead_by: 1,
        files: [
          { filename: 'README.md', status: 'modified' },
          { filename: 'server/src/index.ts', status: 'modified' },
        ],
      },
    ],
  ]);

  const modifiedResult = await checkDockerLatestEligibility({
    workflowPath: BACKEND_WORKFLOW,
    candidateSha: CANDIDATE_SHA,
    repository: REPO,
    fetchImpl: modifiedMock.fetchImpl,
  });
  assert.equal(modifiedResult.eligible, false);
  assert.equal(modifiedResult.reason, 'matching-paths-changed');
  assert.deepEqual(modifiedResult.matchedFiles, ['server/src/index.ts']);
  assert.match(
    formatEligibilityMessage(modifiedResult, BACKEND_WORKFLOW),
    /Skipping latest.*server\/src\/index\.ts/,
  );

  // Renamed out of server/** into docs/ (only previous_filename matches)
  const renamedMock = createMockFetch([
    [`https://api.github.com/repos/${REPO}/git/ref/heads/main`, { object: { sha: MAIN_HEAD_SHA } }],
    [
      `https://api.github.com/repos/${REPO}/compare/${CANDIDATE_SHA}...${MAIN_HEAD_SHA}`,
      {
        status: 'ahead',
        ahead_by: 1,
        files: [
          {
            filename: 'docs/moved-from-server.md',
            previous_filename: 'server/notes.md',
            status: 'renamed',
          },
        ],
      },
    ],
  ]);

  const renamedResult = await checkDockerLatestEligibility({
    workflowPath: BACKEND_WORKFLOW,
    candidateSha: CANDIDATE_SHA,
    repository: REPO,
    fetchImpl: renamedMock.fetchImpl,
  });
  assert.equal(renamedResult.eligible, false);
  assert.equal(renamedResult.reason, 'matching-paths-changed');
  assert.deepEqual(renamedResult.matchedFiles, ['server/notes.md']);
});

test('fails closed when compare status is behind or diverged (non-ancestor)', async () => {
  for (const status of ['diverged', 'behind']) {
    const { fetchImpl } = createMockFetch([
      [
        `https://api.github.com/repos/${REPO}/git/ref/heads/main`,
        { object: { sha: MAIN_HEAD_SHA } },
      ],
      [
        `https://api.github.com/repos/${REPO}/compare/${CANDIDATE_SHA}...${MAIN_HEAD_SHA}`,
        {
          status,
          ahead_by: 0,
          behind_by: 3,
          files: [{ filename: 'README.md', status: 'modified' }],
        },
      ],
    ]);

    const result = await checkDockerLatestEligibility({
      workflowPath: BACKEND_WORKFLOW,
      candidateSha: CANDIDATE_SHA,
      repository: REPO,
      fetchImpl,
    });

    assert.equal(result.eligible, false);
    assert.equal(result.reason, 'non-ancestor');
    assert.equal(result.status, status);
    assert.match(formatEligibilityMessage(result, BACKEND_WORKFLOW), new RegExp(status));
  }
});

test('fails closed when compare hits ahead_by > 250 or files.length >= 300 truncation limits', async () => {
  // ahead_by = 251 (> 250)
  const commitsMock = createMockFetch([
    [`https://api.github.com/repos/${REPO}/git/ref/heads/main`, { object: { sha: MAIN_HEAD_SHA } }],
    [
      `https://api.github.com/repos/${REPO}/compare/${CANDIDATE_SHA}...${MAIN_HEAD_SHA}`,
      {
        status: 'ahead',
        ahead_by: 251,
        files: [{ filename: 'README.md', status: 'modified' }],
      },
    ],
  ]);

  const commitsResult = await checkDockerLatestEligibility({
    workflowPath: BACKEND_WORKFLOW,
    candidateSha: CANDIDATE_SHA,
    repository: REPO,
    fetchImpl: commitsMock.fetchImpl,
  });
  assert.equal(commitsResult.eligible, false);
  assert.equal(commitsResult.reason, 'compare-truncated-commits');
  assert.match(
    formatEligibilityMessage(commitsResult, BACKEND_WORKFLOW),
    /^::warning::Skipping latest/,
  );

  // files.length = 300 (>= 300)
  const filesMock = createMockFetch([
    [`https://api.github.com/repos/${REPO}/git/ref/heads/main`, { object: { sha: MAIN_HEAD_SHA } }],
    [
      `https://api.github.com/repos/${REPO}/compare/${CANDIDATE_SHA}...${MAIN_HEAD_SHA}`,
      {
        status: 'ahead',
        ahead_by: 5,
        files: Array.from({ length: 300 }, (_, idx) => ({
          filename: `docs/file-${idx}.md`,
          status: 'modified',
        })),
      },
    ],
  ]);

  const filesResult = await checkDockerLatestEligibility({
    workflowPath: BACKEND_WORKFLOW,
    candidateSha: CANDIDATE_SHA,
    repository: REPO,
    fetchImpl: filesMock.fetchImpl,
  });
  assert.equal(filesResult.eligible, false);
  assert.equal(filesResult.reason, 'compare-truncated-files');
  assert.match(
    formatEligibilityMessage(filesResult, BACKEND_WORKFLOW),
    /^::warning::Skipping latest/,
  );

  // Boundary check: ahead_by = 250 and files.length = 299 with non-matching files is allowed
  const boundaryMock = createMockFetch([
    [`https://api.github.com/repos/${REPO}/git/ref/heads/main`, { object: { sha: MAIN_HEAD_SHA } }],
    [
      `https://api.github.com/repos/${REPO}/compare/${CANDIDATE_SHA}...${MAIN_HEAD_SHA}`,
      {
        status: 'ahead',
        ahead_by: 250,
        files: Array.from({ length: 299 }, (_, idx) => ({
          filename: `docs/file-${idx}.md`,
          status: 'modified',
        })),
      },
    ],
  ]);

  const boundaryResult = await checkDockerLatestEligibility({
    workflowPath: BACKEND_WORKFLOW,
    candidateSha: CANDIDATE_SHA,
    repository: REPO,
    fetchImpl: boundaryMock.fetchImpl,
  });
  assert.equal(boundaryResult.eligible, true);
  assert.equal(boundaryResult.reason, 'no-matching-paths-changed');
});

test('CLI main outputs promote or skip to stdout and diagnostics to stderr', async () => {
  const { fetchImpl } = createMockFetch([
    [`https://api.github.com/repos/${REPO}/git/ref/heads/main`, { object: { sha: CANDIDATE_SHA } }],
  ]);

  let out = '';
  let err = '';
  const code = await main(
    ['--workflow', BACKEND_WORKFLOW],
    {
      GITHUB_REPOSITORY: REPO,
      CANDIDATE_SHA,
      GH_TOKEN: 'test-token',
    },
    {
      fetchImpl,
      stdout: { write: (chunk) => (out += chunk) },
      stderr: { write: (chunk) => (err += chunk) },
    },
  );

  assert.equal(code, 0);
  assert.equal(out.trim(), 'promote');
  assert.match(err, /Promoting latest/);
});

test('fails closed without printing promote when the API errors or compare files are missing', async () => {
  const env = { GITHUB_REPOSITORY: REPO, CANDIDATE_SHA, GH_TOKEN: 'test-token' };

  async function run(fetchImpl) {
    let out = '';
    let err = '';
    const code = await main(['--workflow', BACKEND_WORKFLOW], env, {
      fetchImpl,
      stdout: { write: (chunk) => (out += chunk) },
      stderr: { write: (chunk) => (err += chunk) },
    });
    return { code, out: out.trim(), err };
  }

  // HTTP failure must never emit promote (the workflow step aborts before imagetools).
  const httpError = await run(async () => ({
    ok: false,
    status: 500,
    json: async () => ({ message: 'Server Error' }),
  }));
  assert.equal(httpError.code, 1);
  assert.equal(httpError.out, '');
  assert.match(httpError.err, /HTTP 500/);

  // Network failure must never emit promote either.
  const networkError = await run(async () => {
    throw new Error('network down');
  });
  assert.equal(networkError.code, 1);
  assert.equal(networkError.out, '');
  assert.match(networkError.err, /network down/);

  // Missing `files` in the compare payload degrades to compare-truncated-files, not promote.
  const { fetchImpl: missingFiles } = createMockFetch([
    [`https://api.github.com/repos/${REPO}/git/ref/heads/main`, { object: { sha: MAIN_HEAD_SHA } }],
    [
      `https://api.github.com/repos/${REPO}/compare/${CANDIDATE_SHA}...${MAIN_HEAD_SHA}`,
      { status: 'ahead', ahead_by: 1 },
    ],
  ]);
  const missingFilesResult = await run(missingFiles);
  assert.equal(missingFilesResult.code, 0);
  assert.equal(missingFilesResult.out, 'skip');
});
