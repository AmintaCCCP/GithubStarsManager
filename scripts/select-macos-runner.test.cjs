'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const {
  DEFAULT_MACOS_POOLS,
  normalizePoolLabel,
  resolvePoolForJob,
  rankMacosPools,
  selectMacosRunners,
} = require('./select-macos-runner.cjs');

const SCRIPT = path.join(__dirname, 'select-macos-runner.cjs');
const NOW = Date.parse('2026-12-22T12:00:00Z');
const MIN = 60 * 1000;

function iso(offsetMs) {
  return new Date(NOW + offsetMs).toISOString();
}

test('normalizePoolLabel normalizes all 5 default pools, aliases, and whitespace/casing', () => {
  assert.deepEqual(DEFAULT_MACOS_POOLS, [
    'macos-15',
    'macos-15-intel',
    'macos-26',
    'macos-26-intel',
    'xcode-27',
  ]);
  assert.equal(normalizePoolLabel('macos-15'), 'macos-15');
  assert.equal(normalizePoolLabel('macos-15-intel'), 'macos-15-intel');
  assert.equal(normalizePoolLabel('macos-26'), 'macos-26');
  assert.equal(normalizePoolLabel('macos-26-intel'), 'macos-26-intel');
  assert.equal(normalizePoolLabel('xcode-27'), 'xcode-27');
  assert.equal(normalizePoolLabel('  MACOS-26-INTEL  '), 'macos-26-intel');
  assert.equal(normalizePoolLabel('  Xcode-27 '), 'xcode-27');
  assert.equal(normalizePoolLabel('macos-latest'), 'macos-26');
  assert.equal(normalizePoolLabel('ubuntu-24.04'), null);
  assert.equal(normalizePoolLabel(''), null);
  assert.equal(normalizePoolLabel(null), null);
});

test('resolvePoolForJob maps labels, macos-latest alias, and job name fallback', () => {
  assert.equal(resolvePoolForJob({ labels: ['macos-15'] }), 'macos-15');
  assert.equal(resolvePoolForJob({ labels: ['macos-15-intel'] }), 'macos-15-intel');
  assert.equal(resolvePoolForJob({ labels: ['macos-26-intel'] }), 'macos-26-intel');
  assert.equal(resolvePoolForJob({ labels: ['xcode-27'] }), 'xcode-27');
  assert.equal(resolvePoolForJob({ labels: ['macos-latest'] }), 'macos-26');
  assert.equal(resolvePoolForJob({ labels: [], name: 'build (macos-latest)' }), 'macos-26');
  assert.equal(
    resolvePoolForJob({ labels: [], name: 'Build macOS (macos-15-intel)' }),
    'macos-15-intel',
  );
  assert.equal(
    resolvePoolForJob({ labels: [], name: 'Build macOS (macos-26-intel)' }),
    'macos-26-intel',
  );
  assert.equal(resolvePoolForJob({ labels: [], name: 'Build macOS (xcode-27)' }), 'xcode-27');
  assert.equal(
    resolvePoolForJob({ labels: [], name: 'Build macOS fallback (xcode-27)' }),
    'xcode-27',
  );
  assert.equal(
    resolvePoolForJob({ labels: [], name: 'Build macOS fallback (macos-26-intel)' }),
    'macos-26-intel',
  );
  assert.equal(resolvePoolForJob({ labels: ['ubuntu-24.04'] }), null);
  assert.equal(resolvePoolForJob({ labels: ['windows-latest'] }), null);
});

test('rankMacosPools returns default priority order when no jobs exist', () => {
  const ranked = rankMacosPools([], { nowMs: NOW });
  assert.deepEqual(
    ranked.map((r) => r.pool),
    [...DEFAULT_MACOS_POOLS],
  );
  assert.equal(ranked[0].score, 0);
});

test('rankMacosPools penalizes macos-26 via macos-latest capacity cancellation', () => {
  const jobs = [
    {
      labels: ['macos-latest'],
      status: 'completed',
      conclusion: 'cancelled',
      created_at: iso(-35 * MIN),
      started_at: iso(-10 * MIN),
      completed_at: iso(-10 * MIN),
      steps: [],
    },
  ];
  const ranked = rankMacosPools(jobs, { nowMs: NOW });
  assert.deepEqual(
    ranked.map((r) => r.pool),
    ['macos-15', 'macos-15-intel', 'macos-26-intel', 'xcode-27', 'macos-26'],
  );
  assert.ok(ranked[4].score < 0, 'macos-26 should be penalized');
});

test('rankMacosPools routes to macos-26-intel and xcode-27 when earlier pools are queued or cancelled', () => {
  const jobs = [
    {
      labels: ['macos-15'],
      status: 'queued',
      conclusion: null,
      created_at: iso(-10 * MIN),
      started_at: null,
      completed_at: null,
      steps: [],
    },
    {
      labels: ['macos-15-intel'],
      status: 'completed',
      conclusion: 'cancelled',
      created_at: iso(-25 * MIN),
      started_at: iso(-5 * MIN),
      completed_at: iso(-5 * MIN),
      steps: [],
    },
    {
      labels: ['macos-26'],
      status: 'queued',
      conclusion: null,
      created_at: iso(-6 * MIN),
      started_at: null,
      completed_at: null,
      steps: [],
    },
  ];
  const ranked = rankMacosPools(jobs, { nowMs: NOW });
  assert.equal(ranked[0].pool, 'macos-26-intel');
  assert.equal(ranked[1].pool, 'xcode-27');
  assert.equal(ranked[0].score, 0);
  assert.equal(ranked[1].score, 0);
  assert.ok(ranked[2].score < 0);
});

test('rankMacosPools promotes xcode-27 to primary when all GA pools are degraded', () => {
  const jobs = ['macos-15', 'macos-15-intel', 'macos-26', 'macos-26-intel'].map((label) => ({
    labels: [label],
    status: 'completed',
    conclusion: 'cancelled',
    created_at: iso(-30 * MIN),
    started_at: iso(-5 * MIN),
    completed_at: iso(-5 * MIN),
    steps: [],
  }));
  const ranked = rankMacosPools(jobs, { nowMs: NOW });
  assert.equal(ranked[0].pool, 'xcode-27');
  assert.equal(ranked[0].score, 0);
  assert.ok(ranked[1].score < 0);
});

test('rankMacosPools rewards recent fast healthy success on xcode-27 or macos-26-intel', () => {
  const jobs = [
    {
      labels: [],
      name: 'Build macOS (xcode-27)',
      status: 'completed',
      conclusion: 'success',
      created_at: iso(-15 * MIN),
      started_at: iso(-14 * MIN),
      completed_at: iso(-10 * MIN),
      steps: [{ name: 'Build', conclusion: 'success' }],
    },
  ];
  const ranked = rankMacosPools(jobs, { nowMs: NOW });
  assert.equal(ranked[0].pool, 'xcode-27');
  assert.ok(ranked[0].score > 0);
  assert.equal(ranked[1].pool, 'macos-15');
});

test('rankMacosPools routes around actively queued and recently cancelled primary pool', () => {
  const jobs = [
    {
      labels: ['macos-15'],
      status: 'queued',
      conclusion: null,
      created_at: iso(-8 * MIN),
      started_at: null,
      completed_at: null,
      steps: [],
    },
    {
      labels: ['macos-26'],
      status: 'completed',
      conclusion: 'cancelled',
      created_at: iso(-30 * MIN),
      started_at: iso(-5 * MIN),
      completed_at: iso(-5 * MIN),
      steps: [],
    },
  ];
  const ranked = rankMacosPools(jobs, { nowMs: NOW });
  assert.equal(ranked[0].pool, 'macos-15-intel');
  assert.equal(ranked[1].pool, 'macos-26-intel');
  assert.equal(ranked[2].pool, 'xcode-27');
  const macos15 = ranked.find((r) => r.pool === 'macos-15');
  const macos26 = ranked.find((r) => r.pool === 'macos-26');
  assert.ok(ranked[0].score > macos15.score);
  assert.ok(ranked[0].score > macos26.score);
});

test('rankMacosPools ignores mid-build PR concurrency cancellations with completed steps', () => {
  const jobs = [
    {
      labels: ['macos-15'],
      status: 'completed',
      conclusion: 'cancelled',
      created_at: iso(-10 * MIN),
      started_at: iso(-9 * MIN),
      completed_at: iso(-5 * MIN),
      steps: [
        { name: 'Checkout code', conclusion: 'success' },
        { name: 'Build Electron app', conclusion: 'cancelled' },
      ],
    },
  ];
  const ranked = rankMacosPools(jobs, { nowMs: NOW });
  assert.equal(ranked[0].pool, 'macos-15');
  assert.equal(ranked[0].score, 0);
  assert.equal(ranked[0].metrics.capacityFailureCount, 0);
});

test('rankMacosPools penalizes high queue latency even when job eventually succeeds', () => {
  const jobs = [
    {
      labels: ['macos-15'],
      status: 'completed',
      conclusion: 'success',
      created_at: iso(-20 * MIN),
      started_at: iso(-10 * MIN), // 10 min queue wait
      completed_at: iso(-7 * MIN),
      steps: [{ name: 'Build', conclusion: 'success' }],
    },
    {
      labels: ['macos-15-intel'],
      status: 'completed',
      conclusion: 'success',
      created_at: iso(-20 * MIN),
      started_at: iso(-19 * MIN), // 1 min queue wait
      completed_at: iso(-15 * MIN),
      steps: [{ name: 'Build', conclusion: 'success' }],
    },
  ];
  const ranked = rankMacosPools(jobs, { nowMs: NOW });
  assert.equal(ranked[0].pool, 'macos-15-intel');
  assert.ok(ranked[0].score > ranked[1].score);
});

test('rankMacosPools halves historical capacity penalty after a newer healthy success', () => {
  const olderCancel = {
    labels: ['macos-15'],
    status: 'completed',
    conclusion: 'cancelled',
    created_at: iso(-120 * MIN),
    started_at: iso(-95 * MIN),
    completed_at: iso(-95 * MIN),
    steps: [],
  };
  const newerSuccess = {
    labels: ['macos-15'],
    status: 'completed',
    conclusion: 'success',
    created_at: iso(-15 * MIN),
    started_at: iso(-14 * MIN),
    completed_at: iso(-11 * MIN),
    steps: [{ name: 'Build', conclusion: 'success' }],
  };

  const withoutRecovery = rankMacosPools([olderCancel], { nowMs: NOW }).find(
    (r) => r.pool === 'macos-15',
  );
  const withRecovery = rankMacosPools([olderCancel, newerSuccess], { nowMs: NOW }).find(
    (r) => r.pool === 'macos-15',
  );

  assert.ok(
    withRecovery.metrics.capacityPenalty < withoutRecovery.metrics.capacityPenalty,
    'capacity penalty should be reduced after a newer healthy success',
  );
  assert.ok(withRecovery.score > withoutRecovery.score);
});

test('selectMacosRunners degrades safely when API returns 403 rate limit or fails', async () => {
  const warnings = [];
  const selection = await selectMacosRunners({
    repo: 'AmintaCCCP/GithubStarsManager',
    token: 'test-token',
    currentRunId: '999',
    nowMs: NOW,
    fetchImpl: async () => ({ ok: false, status: 403, statusText: 'Forbidden' }),
    logger: { warn: (msg) => warnings.push(msg) },
  });

  assert.equal(selection.primary, 'macos-15');
  assert.equal(selection.fallback, 'macos-15-intel');
  assert.equal(selection.degraded, true);
  assert.equal(warnings.length, 1);
});

test('selectMacosRunners fetches runs, skips currentRunId, and picks best primary + fallback', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes('/actions/workflows/')) {
      return {
        ok: true,
        json: async () => ({
          workflow_runs: [
            { id: 1000, created_at: iso(-1 * MIN) }, // current run -> skipped
            { id: 999, created_at: iso(-20 * MIN) },
          ],
        }),
      };
    }
    if (url.includes('/actions/runs/999/jobs')) {
      return {
        ok: true,
        json: async () => ({
          jobs: [
            {
              labels: ['macos-15'],
              status: 'completed',
              conclusion: 'cancelled',
              created_at: iso(-20 * MIN),
              started_at: iso(-5 * MIN),
              completed_at: iso(-5 * MIN),
              steps: [],
            },
            {
              labels: ['macos-26'],
              status: 'completed',
              conclusion: 'success',
              created_at: iso(-20 * MIN),
              started_at: iso(-19 * MIN),
              completed_at: iso(-16 * MIN),
              steps: [{ name: 'Build', conclusion: 'success' }],
            },
          ],
        }),
      };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const selection = await selectMacosRunners({
    repo: 'AmintaCCCP/GithubStarsManager',
    token: 'test-token',
    currentRunId: '1000',
    nowMs: NOW,
    fetchImpl,
  });

  assert.equal(calls.length, 2, 'should only fetch runs list and non-current run jobs');
  assert.equal(selection.primary, 'macos-26');
  assert.equal(selection.fallback, 'macos-15-intel');
  assert.equal(selection.degraded, false);
});

test('selectMacosRunners selects macos-26-intel primary and xcode-27 fallback when other pools fail', async () => {
  const fetchImpl = async (url) => {
    if (url.includes('/actions/workflows/')) {
      return {
        ok: true,
        json: async () => ({
          workflow_runs: [{ id: 888, created_at: iso(-15 * MIN) }],
        }),
      };
    }
    if (url.includes('/actions/runs/888/jobs')) {
      return {
        ok: true,
        json: async () => ({
          jobs: [
            {
              labels: ['macos-15'],
              status: 'queued',
              conclusion: null,
              created_at: iso(-12 * MIN),
              started_at: null,
              completed_at: null,
              steps: [],
            },
            {
              labels: ['macos-15-intel'],
              status: 'completed',
              conclusion: 'cancelled',
              created_at: iso(-20 * MIN),
              started_at: iso(-5 * MIN),
              completed_at: iso(-5 * MIN),
              steps: [],
            },
            {
              labels: ['macos-latest'],
              status: 'completed',
              conclusion: 'cancelled',
              created_at: iso(-20 * MIN),
              started_at: iso(-4 * MIN),
              completed_at: iso(-4 * MIN),
              steps: [],
            },
          ],
        }),
      };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const selection = await selectMacosRunners({
    repo: 'AmintaCCCP/GithubStarsManager',
    token: 'test-token',
    currentRunId: '889',
    nowMs: NOW,
    fetchImpl,
  });

  assert.equal(selection.primary, 'macos-26-intel');
  assert.equal(selection.fallback, 'xcode-27');
  assert.equal(selection.degraded, false);
});

test('CLI writes primary, fallback, and ranked outputs when token is absent', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'macos-selector-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const outputFile = path.join(tmpDir, 'github-output.txt');
  fs.writeFileSync(outputFile, '');

  const env = { ...process.env, GITHUB_OUTPUT: outputFile };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  delete env.GITHUB_REPOSITORY;

  const result = spawnSync(process.execPath, [SCRIPT], {
    encoding: 'utf8',
    env,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);

  const output = fs.readFileSync(outputFile, 'utf8');
  assert.match(output, /^primary=macos-15$/m);
  assert.match(output, /^fallback=macos-15-intel$/m);
  assert.match(
    output,
    /^ranked=\["macos-15","macos-15-intel","macos-26","macos-26-intel","xcode-27"\]$/m,
  );
});
