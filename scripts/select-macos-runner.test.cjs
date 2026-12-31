'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { describe, test } = require('node:test');

const {
  DEFAULT_MACOS_POOLS,
  DEFAULT_LOOKBACK_MS,
  DEFAULT_MAX_RUNS,
  POOL_ARCHITECTURES,
  POOL_TIERS,
  TIER_BASE_PENALTIES,
  getPoolArchitecture,
  getPoolTier,
  normalizePoolLabel,
  resolvePoolForJob,
  hasCompletedStep,
  isRunnerDisconnectFailure,
  rankMacosPools,
  fetchRecentMacosJobs,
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
    'macos-15-intel',
    'macos-26-intel',
    'macos-15',
    'macos-26',
    'xcode-27',
  ]);
  assert.equal(DEFAULT_LOOKBACK_MS, 24 * 60 * 60 * 1000);
  assert.equal(DEFAULT_MAX_RUNS, 20);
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

test('rankMacosPools penalizes macos-26 via macos-latest capacity cancellation and softens sibling arm64 pools', () => {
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
    ['macos-15-intel', 'macos-26-intel', 'macos-15', 'xcode-27', 'macos-26'],
  );
  assert.equal(ranked[0].score, 0);
  assert.equal(ranked[1].score, 0);
  assert.ok(ranked[2].metrics.archCongestionPenalty > 0, 'arm64 sibling should get soft penalty');
  assert.ok(ranked[4].score < ranked[2].score, 'macos-26 should be penalized more than siblings');
});

test('rankMacosPools routes to xcode-27 and macos-26-intel when earlier pools are queued or cancelled', () => {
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
  const xcode27 = ranked.find((r) => r.pool === 'xcode-27');
  assert.ok(ranked[0].metrics.archCongestionPenalty > 0, 'x64 sibling should receive soft penalty');
  assert.equal(
    xcode27.metrics.archCongestionPenalty,
    25,
    'arm64 sibling should receive bounded arch congestion penalty from queued arm64 pools',
  );
  assert.ok(ranked[0].score > xcode27.score);
  assert.ok(ranked[ranked.length - 1].score < xcode27.score);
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
  assert.ok(ranked[0].metrics.archCongestionPenalty > 0);
  assert.ok(ranked[0].score > ranked[1].score);
});

test('rankMacosPools keeps Intel GA primary when macos-15-intel waits 5m and xcode-27 succeeds in 13s', () => {
  // Reproduces runs 52709605014 (macos-15-intel 5m06s queue + success) and
  // 52710243337 (xcode-27 13s queue + success).
  const jobs = [
    {
      labels: ['macos-15-intel'],
      status: 'completed',
      conclusion: 'success',
      created_at: iso(-40 * MIN),
      started_at: iso(-40 * MIN + 306 * 1000), // 5m06s queue wait
      completed_at: iso(-25 * MIN),
      steps: [{ name: 'Build', conclusion: 'success' }],
    },
    {
      labels: [],
      name: 'Build macOS (xcode-27)',
      status: 'completed',
      conclusion: 'success',
      created_at: iso(-15 * MIN),
      started_at: iso(-15 * MIN + 13 * 1000), // 13s queue wait
      completed_at: iso(-10 * MIN),
      steps: [{ name: 'Build', conclusion: 'success' }],
    },
  ];
  const ranked = rankMacosPools(jobs, { nowMs: NOW });
  const xcode27 = ranked.find((r) => r.pool === 'xcode-27');
  assert.ok(
    ranked[0].pool === 'macos-15-intel' || ranked[0].pool === 'macos-26-intel',
    `expected Intel GA primary, got ${ranked[0].pool}`,
  );
  assert.equal(ranked[0].tier, 1);
  assert.ok(xcode27.metrics.successBonus > 0, 'xcode-27 still records bounded successBonus');
  assert.ok(
    ranked[0].score > xcode27.score,
    'lower-tier successBonus must not overtake healthy Intel GA pool',
  );
});

test('rankMacosPools keeps healthy Intel GA sibling above Tier 2 after sibling capacity cancellation', () => {
  const jobs = [
    {
      labels: ['macos-15-intel'],
      status: 'completed',
      conclusion: 'cancelled',
      created_at: iso(-30 * MIN),
      started_at: null,
      completed_at: iso(-5 * MIN),
      steps: [],
    },
    {
      labels: ['macos-15'],
      status: 'completed',
      conclusion: 'success',
      created_at: iso(-25 * MIN),
      started_at: iso(-25 * MIN + 10 * 1000),
      completed_at: iso(-24 * MIN),
      steps: [{ name: 'Build', conclusion: 'success' }],
    },
  ];

  const ranked = rankMacosPools(jobs, { nowMs: NOW });
  assert.equal(ranked[0].pool, 'macos-26-intel');
  assert.equal(ranked[0].tier, 1);
  assert.ok(
    ranked[0].metrics.archCongestionPenalty > 0,
    'healthy sibling still records the soft arch congestion penalty',
  );
});

test('rankMacosPools downgrades to healthy arm64 GA pool when all Intel GA pools suffer zero-step capacity cancellations', () => {
  assert.deepEqual(POOL_TIERS, {
    'macos-15-intel': 1,
    'macos-26-intel': 1,
    'macos-15': 2,
    'macos-26': 2,
    'xcode-27': 3,
  });
  assert.equal(getPoolTier('macos-15-intel'), 1);
  assert.equal(getPoolTier('macos-15'), 2);
  assert.equal(getPoolTier('xcode-27'), 3);
  assert.ok(TIER_BASE_PENALTIES[1] < TIER_BASE_PENALTIES[2]);
  assert.ok(TIER_BASE_PENALTIES[2] < TIER_BASE_PENALTIES[3]);

  const jobs = ['macos-15-intel', 'macos-26-intel'].map((label) => ({
    labels: [label],
    status: 'completed',
    conclusion: 'cancelled',
    created_at: iso(-25 * MIN),
    started_at: iso(-5 * MIN),
    completed_at: iso(-5 * MIN),
    steps: [],
  }));
  const ranked = rankMacosPools(jobs, { nowMs: NOW });
  assert.equal(ranked[0].pool, 'macos-15');
  assert.equal(ranked[0].tier, 2);
  assert.equal(ranked[1].pool, 'macos-26');
  assert.equal(ranked[2].pool, 'xcode-27');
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
  const macos15 = ranked.find((r) => r.pool === 'macos-15');
  assert.equal(ranked[0].pool, 'macos-15-intel');
  assert.equal(macos15.metrics.capacityPenalty, 0);
  assert.equal(macos15.metrics.capacityFailureCount, 0);
  assert.equal(macos15.score, -TIER_BASE_PENALTIES[2]);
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

  assert.equal(selection.primary, 'macos-15-intel');
  assert.equal(selection.fallback, 'macos-15');
  assert.equal(selection.degraded, true);
  assert.equal(warnings.length, 1);
});

test('fetchRecentMacosJobs bounds concurrent job-detail calls while covering 20 recent runs', async () => {
  const workflowRuns = [
    { id: 999, created_at: iso(-1 * MIN) },
    ...Array.from({ length: 24 }, (_, i) => ({
      id: 2000 + i,
      created_at: iso(-(i + 1) * MIN),
    })),
    { id: 1999, created_at: iso(-25 * 60 * MIN) },
  ];
  const jobUrls = [];
  let inFlight = 0;
  let maxInFlight = 0;

  const fetchImpl = async (url) => {
    if (url.includes('/actions/workflows/')) {
      return { ok: true, json: async () => ({ workflow_runs: workflowRuns }) };
    }
    if (url.includes('/actions/runs/')) {
      jobUrls.push(url);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
      return {
        ok: true,
        json: async () => ({
          jobs: [
            {
              labels: ['macos-15-intel'],
              status: 'completed',
              conclusion: 'success',
              created_at: iso(-2 * MIN),
              started_at: iso(-1 * MIN),
              completed_at: iso(0),
              steps: [{ name: 'Build', conclusion: 'success' }],
            },
          ],
        }),
      };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const result = await fetchRecentMacosJobs({
    repo: 'AmintaCCCP/GithubStarsManager',
    token: 'test-token',
    currentRunId: '999',
    nowMs: NOW,
    fetchImpl,
    logger: { warn: () => {} },
  });

  assert.equal(jobUrls.length, 20, 'should fetch jobs for at most 20 recent runs');
  assert.ok(maxInFlight <= 5, `expected at most 5 concurrent job fetches, got ${maxInFlight}`);
  assert.equal(result.jobs.length, 20);
  assert.equal(result.degraded, false);
  assert.ok(!jobUrls.some((url) => url.includes('/runs/999/jobs')));
  assert.ok(!jobUrls.some((url) => url.includes('/runs/1999/jobs')));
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
  assert.equal(selection.primary, 'macos-15-intel');
  assert.equal(selection.fallback, 'macos-26');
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
  assert.match(output, /^primary=macos-15-intel$/m);
  assert.match(output, /^fallback=macos-15$/m);
  assert.match(
    output,
    /^ranked=\["macos-15-intel","macos-26-intel","macos-15","macos-26","xcode-27"\]$/m,
  );
});

test('getPoolArchitecture maps default pools explicitly and infers custom pools by -intel suffix', () => {
  assert.deepEqual(POOL_ARCHITECTURES, {
    'macos-15': 'arm64',
    'macos-15-intel': 'x64',
    'macos-26': 'arm64',
    'macos-26-intel': 'x64',
    'xcode-27': 'arm64',
  });
  assert.equal(getPoolArchitecture('macos-15'), 'arm64');
  assert.equal(getPoolArchitecture('macos-26'), 'arm64');
  assert.equal(getPoolArchitecture('xcode-27'), 'arm64');
  assert.equal(getPoolArchitecture('macos-15-intel'), 'x64');
  assert.equal(getPoolArchitecture('macos-26-intel'), 'x64');
  assert.equal(getPoolArchitecture('macos-27-intel'), 'x64');
  assert.equal(getPoolArchitecture('  MACOS-CUSTOM-INTEL '), 'x64');
  assert.equal(getPoolArchitecture('macos-27-custom'), 'arm64');
  assert.equal(getPoolArchitecture(null), 'arm64');
});

test('selectMacosRunners deduplicates arm64 top-2 (macos-26 + macos-15) by picking x64 fallback when Intel pools are degraded', async () => {
  const fetchImpl = async (url) => {
    if (url.includes('/actions/workflows/')) {
      return {
        ok: true,
        json: async () => ({
          workflow_runs: [{ id: 51426556398, created_at: iso(-15 * MIN) }],
        }),
      };
    }
    if (url.includes('/actions/runs/51426556398/jobs')) {
      return {
        ok: true,
        json: async () => ({
          jobs: [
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
              labels: ['macos-26-intel'],
              status: 'completed',
              conclusion: 'cancelled',
              created_at: iso(-25 * MIN),
              started_at: iso(-5 * MIN),
              completed_at: iso(-5 * MIN),
              steps: [],
            },
            {
              labels: ['macos-26'],
              status: 'completed',
              conclusion: 'success',
              created_at: iso(-15 * MIN),
              started_at: iso(-14 * MIN),
              completed_at: iso(-10 * MIN),
              steps: [{ name: 'Build', conclusion: 'success' }],
            },
            {
              labels: ['macos-15'],
              status: 'completed',
              conclusion: 'success',
              created_at: iso(-20 * MIN),
              started_at: iso(-19 * MIN),
              completed_at: iso(-15 * MIN),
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
    currentRunId: '999',
    nowMs: NOW,
    fetchImpl,
  });

  assert.equal(selection.ranked[0].pool, 'macos-26');
  assert.equal(selection.ranked[1].pool, 'macos-15');
  assert.equal(selection.primary, 'macos-26');
  assert.equal(getPoolArchitecture(selection.primary), 'arm64');
  assert.equal(selection.fallback, 'macos-15-intel');
  assert.equal(getPoolArchitecture(selection.fallback), 'x64');
});

test('selectMacosRunners deduplicates x64 top-2 (macos-15-intel + macos-26-intel) by picking arm64 fallback', async () => {
  const fetchImpl = async (url) => {
    if (url.includes('/actions/workflows/')) {
      return {
        ok: true,
        json: async () => ({
          workflow_runs: [{ id: 700, created_at: iso(-15 * MIN) }],
        }),
      };
    }
    if (url.includes('/actions/runs/700/jobs')) {
      return {
        ok: true,
        json: async () => ({
          jobs: [
            {
              labels: ['macos-15-intel'],
              status: 'completed',
              conclusion: 'success',
              created_at: iso(-15 * MIN),
              started_at: iso(-14 * MIN),
              completed_at: iso(-10 * MIN),
              steps: [{ name: 'Build', conclusion: 'success' }],
            },
            {
              labels: ['macos-26-intel'],
              status: 'completed',
              conclusion: 'success',
              created_at: iso(-20 * MIN),
              started_at: iso(-19 * MIN),
              completed_at: iso(-15 * MIN),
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
    currentRunId: '999',
    nowMs: NOW,
    fetchImpl,
  });

  assert.equal(selection.ranked[0].pool, 'macos-15-intel');
  assert.equal(selection.ranked[1].pool, 'macos-26-intel');
  assert.equal(selection.primary, 'macos-15-intel');
  assert.equal(getPoolArchitecture(selection.primary), 'x64');
  assert.equal(selection.fallback, 'macos-15');
  assert.equal(getPoolArchitecture(selection.fallback), 'arm64');
});

test('rankMacosPools applies bounded architecture-level congestion soft penalty on capacity cancellations', () => {
  const jobs = [
    {
      labels: ['macos-15'],
      status: 'completed',
      conclusion: 'cancelled',
      created_at: iso(-30 * MIN),
      started_at: iso(-5 * MIN),
      completed_at: iso(-5 * MIN),
      steps: [],
    },
    {
      labels: ['macos-26'],
      status: 'completed',
      conclusion: 'cancelled',
      created_at: iso(-28 * MIN),
      started_at: iso(-4 * MIN),
      completed_at: iso(-4 * MIN),
      steps: [],
    },
  ];

  const ranked = rankMacosPools(jobs, { nowMs: NOW });
  const x64Primary = ranked[0];
  const xcode27 = ranked.find((r) => r.pool === 'xcode-27');
  const macos15 = ranked.find((r) => r.pool === 'macos-15');

  assert.equal(x64Primary.pool, 'macos-15-intel');
  assert.equal(x64Primary.metrics.archCongestionPenalty, 0);
  assert.equal(xcode27.metrics.archCongestionPenalty, 25, 'arch soft penalty should cap at 25');
  assert.ok(xcode27.score < x64Primary.score, 'congested arm64 sibling should rank below x64');
  assert.ok(
    xcode27.score > macos15.score,
    'sibling soft penalty should be smaller than direct cancel',
  );
});

test('rankMacosPools penalizes zero-step pull/disconnect failures without penalizing normal build failures', () => {
  const jobs = [
    {
      labels: ['macos-26-intel'],
      status: 'completed',
      conclusion: 'failure',
      created_at: iso(-12 * MIN),
      started_at: iso(-11 * MIN),
      completed_at: iso(-10 * MIN),
      steps: [],
    },
    {
      labels: ['macos-15'],
      status: 'completed',
      conclusion: 'failure',
      created_at: iso(-12 * MIN),
      started_at: iso(-11 * MIN),
      completed_at: iso(-10 * MIN),
      steps: [{ name: 'Set up job', conclusion: 'failure' }],
    },
    {
      labels: ['macos-15-intel'],
      status: 'completed',
      conclusion: 'failure',
      created_at: iso(-12 * MIN),
      started_at: iso(-11 * MIN),
      completed_at: iso(-6 * MIN),
      steps: [
        { name: 'Checkout code', conclusion: 'success' },
        { name: 'Build Electron app', conclusion: 'failure' },
      ],
    },
  ];

  const ranked = rankMacosPools(jobs, { nowMs: NOW });
  const macos26Intel = ranked.find((r) => r.pool === 'macos-26-intel');
  const macos15 = ranked.find((r) => r.pool === 'macos-15');
  const macos15Intel = ranked.find((r) => r.pool === 'macos-15-intel');

  assert.equal(macos26Intel.metrics.capacityFailureCount, 1);
  assert.ok(macos26Intel.score <= -35, 'zero-step disconnect failure should receive infra penalty');
  assert.equal(macos15.metrics.capacityFailureCount, 1);
  assert.ok(
    macos15.score <= -35,
    'Set up job failure with no user steps should receive infra penalty',
  );
  assert.equal(macos15Intel.metrics.capacityFailureCount, 0);
  assert.equal(
    macos15Intel.score,
    0,
    'normal build failure after checkout should not penalize pool',
  );
});

test('selectMacosRunners falls back to ranked[1] when all custom pools share one architecture', async () => {
  const selection = await selectMacosRunners({
    pools: ['macos-15', 'macos-26', 'xcode-27'],
    repo: 'AmintaCCCP/GithubStarsManager',
    token: 'test-token',
    currentRunId: '999',
    nowMs: NOW,
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ workflow_runs: [] }),
    }),
  });

  assert.equal(selection.primary, 'macos-15');
  assert.equal(selection.fallback, 'macos-26');
  assert.equal(getPoolArchitecture(selection.primary), 'arm64');
  assert.equal(getPoolArchitecture(selection.fallback), 'arm64');
});

test('hasCompletedStep ignores Set up job and Complete job regardless of conclusion', () => {
  assert.equal(
    hasCompletedStep({
      steps: [
        { name: 'Set up job', status: 'completed', conclusion: 'success' },
        { name: 'Checkout code', status: 'in_progress', conclusion: null },
      ],
    }),
    false,
  );
  assert.equal(
    hasCompletedStep({
      steps: [
        { name: 'Set up job', status: 'completed', conclusion: 'success' },
        { name: 'Complete job', status: 'completed', conclusion: 'success' },
      ],
    }),
    false,
  );
  assert.equal(
    hasCompletedStep({
      steps: [
        { name: 'Set up job', status: 'completed', conclusion: 'success' },
        { name: 'Checkout code', status: 'completed', conclusion: 'success' },
      ],
    }),
    true,
  );
});

test('rankMacosPools penalizes hosted runner disconnect after Set up job (Checkout code stuck in_progress/null)', () => {
  const disconnectJob = {
    labels: ['macos-26-intel'],
    status: 'completed',
    conclusion: 'failure',
    created_at: iso(-50 * MIN),
    started_at: iso(-49 * MIN),
    completed_at: iso(-4 * MIN),
    steps: [
      { name: 'Set up job', status: 'completed', conclusion: 'success' },
      { name: 'Checkout code', status: 'in_progress', conclusion: null },
    ],
  };

  assert.equal(hasCompletedStep(disconnectJob), false);
  assert.equal(isRunnerDisconnectFailure(disconnectJob), true);

  const ranked = rankMacosPools([disconnectJob], { nowMs: NOW });
  const macos26Intel = ranked.find((r) => r.pool === 'macos-26-intel');
  const healthyPool = ranked[0];

  assert.equal(macos26Intel.metrics.capacityFailureCount, 1);
  assert.ok(macos26Intel.score <= -50, 'runner disconnect should incur strong infra penalty');
  assert.notEqual(healthyPool.pool, 'macos-26-intel');
  assert.ok(
    healthyPool.score > macos26Intel.score,
    'healthy pools should rank ahead of disconnected pool',
  );
});

test('rankMacosPools penalizes hosted runner disconnect mid-build (Build step stuck in_progress/null)', () => {
  const disconnectJob = {
    labels: ['macos-26-intel'],
    status: 'completed',
    conclusion: 'failure',
    created_at: iso(-50 * MIN),
    started_at: iso(-49 * MIN),
    completed_at: iso(-4 * MIN),
    steps: [
      { name: 'Set up job', status: 'completed', conclusion: 'success' },
      { name: 'Checkout code', status: 'completed', conclusion: 'success' },
      { name: 'Build and package macOS app', status: 'in_progress', conclusion: null },
    ],
  };

  assert.equal(hasCompletedStep(disconnectJob), true);
  assert.equal(isRunnerDisconnectFailure(disconnectJob), true);

  const ranked = rankMacosPools([disconnectJob], { nowMs: NOW });
  const macos26Intel = ranked.find((r) => r.pool === 'macos-26-intel');

  assert.equal(macos26Intel.metrics.capacityFailureCount, 1);
  assert.ok(macos26Intel.score <= -50, 'mid-build runner disconnect should incur infra penalty');
  assert.equal(ranked[ranked.length - 1].pool, 'macos-26-intel');
});

test('rankMacosPools halves disconnect penalty after a newer healthy success', () => {
  const olderDisconnect = {
    labels: ['macos-26-intel'],
    status: 'completed',
    conclusion: 'failure',
    created_at: iso(-135 * MIN),
    started_at: iso(-134 * MIN),
    completed_at: iso(-89 * MIN),
    steps: [
      { name: 'Set up job', status: 'completed', conclusion: 'success' },
      { name: 'Checkout code', status: 'completed', conclusion: 'success' },
      { name: 'Build and package macOS app', status: 'in_progress', conclusion: null },
    ],
  };
  const newerSuccess = {
    labels: ['macos-26-intel'],
    status: 'completed',
    conclusion: 'success',
    created_at: iso(-20 * MIN),
    started_at: iso(-19 * MIN),
    completed_at: iso(-10 * MIN),
    steps: [
      { name: 'Set up job', status: 'completed', conclusion: 'success' },
      { name: 'Checkout code', status: 'completed', conclusion: 'success' },
      { name: 'Build and package macOS app', status: 'completed', conclusion: 'success' },
    ],
  };

  const withoutRecovery = rankMacosPools([olderDisconnect], { nowMs: NOW }).find(
    (r) => r.pool === 'macos-26-intel',
  );
  const withRecovery = rankMacosPools([olderDisconnect, newerSuccess], { nowMs: NOW }).find(
    (r) => r.pool === 'macos-26-intel',
  );

  assert.equal(withoutRecovery.metrics.capacityFailureCount, 1);
  assert.ok(
    withRecovery.metrics.capacityPenalty < withoutRecovery.metrics.capacityPenalty,
    'disconnect penalty should halve after a newer healthy success',
  );
  assert.ok(withRecovery.score > withoutRecovery.score);
});

test('rankMacosPools applies zero penalty to normal code build failures with failed user step', () => {
  const codeFailureJob = {
    labels: ['macos-26-intel'],
    status: 'completed',
    conclusion: 'failure',
    created_at: iso(-20 * MIN),
    started_at: iso(-19 * MIN),
    completed_at: iso(-10 * MIN),
    steps: [
      { name: 'Set up job', status: 'completed', conclusion: 'success' },
      { name: 'Checkout code', status: 'completed', conclusion: 'success' },
      { name: 'Build and package macOS app', status: 'completed', conclusion: 'failure' },
      { name: 'Mark macOS build succeeded', status: 'completed', conclusion: 'skipped' },
      { name: 'Complete job', status: 'completed', conclusion: 'success' },
    ],
  };

  assert.equal(isRunnerDisconnectFailure(codeFailureJob), false);

  const ranked = rankMacosPools([codeFailureJob], { nowMs: NOW });
  const macos26Intel = ranked.find((r) => r.pool === 'macos-26-intel');
  assert.equal(macos26Intel.metrics.capacityFailureCount, 0);
  assert.equal(macos26Intel.metrics.capacityPenalty, 0);
  assert.equal(macos26Intel.score, 0);
});

test('rankMacosPools propagates bounded archCongestionPenalty from queued arm64 job to sibling arm64 pools', () => {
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
  ];

  const ranked = rankMacosPools(jobs, { nowMs: NOW });
  const macos15Intel = ranked.find((r) => r.pool === 'macos-15-intel');
  const macos26Intel = ranked.find((r) => r.pool === 'macos-26-intel');
  const macos26 = ranked.find((r) => r.pool === 'macos-26');
  const xcode27 = ranked.find((r) => r.pool === 'xcode-27');
  const macos15 = ranked.find((r) => r.pool === 'macos-15');

  assert.equal(ranked[0].pool, 'macos-15-intel');
  assert.equal(ranked[1].pool, 'macos-26-intel');
  assert.equal(macos15Intel.metrics.archCongestionPenalty, 0);
  assert.equal(macos26Intel.metrics.archCongestionPenalty, 0);
  assert.ok(
    macos26.metrics.archCongestionPenalty > 0 && macos26.metrics.archCongestionPenalty <= 25,
    'arm64 sibling macos-26 should receive bounded archCongestionPenalty from queued macos-15',
  );
  assert.ok(
    xcode27.metrics.archCongestionPenalty > 0 && xcode27.metrics.archCongestionPenalty <= 25,
    'arm64 sibling xcode-27 should receive bounded archCongestionPenalty from queued macos-15',
  );
  assert.ok(
    macos26.score > macos15.score,
    'sibling soft penalty must be smaller than direct queue',
  );
});

test('rankMacosPools retains decayed capacity penalty for cancellations between 6h and 24h', () => {
  const HOUR = 60 * MIN;
  const jobs = [
    {
      labels: ['macos-15-intel'],
      status: 'completed',
      conclusion: 'cancelled',
      created_at: iso(-12 * HOUR - 15 * MIN),
      started_at: iso(-12 * HOUR),
      completed_at: iso(-12 * HOUR),
      steps: [],
    },
    {
      labels: ['macos-26'],
      status: 'completed',
      conclusion: 'cancelled',
      created_at: iso(-26 * HOUR - 15 * MIN),
      started_at: iso(-26 * HOUR),
      completed_at: iso(-26 * HOUR),
      steps: [],
    },
  ];

  const ranked = rankMacosPools(jobs, { nowMs: NOW });
  const macos15Intel = ranked.find((r) => r.pool === 'macos-15-intel');
  const macos26 = ranked.find((r) => r.pool === 'macos-26');

  assert.equal(macos15Intel.metrics.capacityFailureCount, 1);
  assert.ok(
    macos15Intel.metrics.capacityPenalty > 0 && macos15Intel.metrics.capacityPenalty < 60,
    'cancellation 12h ago should retain decayed penalty inside 24h lookback window',
  );
  assert.equal(
    ranked[0].pool,
    'macos-26-intel',
    'healthy Intel GA sibling should outrank degraded macos-15-intel and Tier 2 arm64 pools',
  );
  assert.equal(
    macos26.metrics.capacityFailureCount,
    0,
    'cancellation older than 24h should fall outside lookback window',
  );
});

describe('build-desktop.yml workflow static regression checks', () => {
  const WORKFLOW_PATH = path.resolve(__dirname, '..', '.github', 'workflows', 'build-desktop.yml');
  const workflowText = fs.readFileSync(WORKFLOW_PATH, 'utf8');

  function extractJobBlock(yaml, jobId) {
    const startPattern = new RegExp(`^  ${jobId}:\\s*$`, 'm');
    const startMatch = startPattern.exec(yaml);
    assert.ok(startMatch, `Expected job '${jobId}' in build-desktop.yml`);
    const rest = yaml.slice(startMatch.index + startMatch[0].length);
    const nextJobMatch = /^ {2}[a-zA-Z0-9_-]+:\s*$/m.exec(rest);
    return nextJobMatch ? rest.slice(0, nextJobMatch.index) : rest;
  }

  test('release job is strictly gated on desktop-status without always() bypass', () => {
    const releaseBlock = extractJobBlock(workflowText, 'release');

    const needsMatch = releaseBlock.match(/^\s{4}needs:\s*\[([^\]]+)\]/m);
    assert.ok(needsMatch, 'release job must declare needs');
    const needsList = needsMatch[1].split(',').map((s) => s.trim());
    assert.ok(
      needsList.includes('desktop-status'),
      'release job needs must include desktop-status',
    );

    const ifMatch = releaseBlock.match(/^\s{4}if:\s*(.+)$/m);
    assert.ok(ifMatch, 'release job must declare an if condition');
    const ifExpr = ifMatch[1].trim();
    assert.ok(
      ifExpr.includes("startsWith(github.ref, 'refs/tags/v')"),
      'release if condition must restrict to v* tags',
    );
    assert.ok(ifExpr.includes('!cancelled()'), 'release if condition must require !cancelled()');
    assert.ok(
      ifExpr.includes("needs.desktop-status.result == 'success'"),
      'release if condition must require needs.desktop-status.result == success',
    );
    assert.ok(
      !ifExpr.includes('always()'),
      'release if condition must not bypass gate with always()',
    );
  });

  test('release job enforces 5-installer completeness guard, strict copy, and safe filename gate before checksum and publish', () => {
    const releaseBlock = extractJobBlock(workflowText, 'release');

    const prepareIdx = releaseBlock.indexOf('name: Prepare release files');
    const verifyIdx = releaseBlock.indexOf('name: Verify all platform release artifacts exist');
    const checksumIdx = releaseBlock.indexOf('name: Generate SHA256SUMS.txt');
    const publishIdx = releaseBlock.indexOf('softprops/action-gh-release');

    assert.ok(prepareIdx !== -1, 'release job must include Prepare release files step');
    assert.ok(verifyIdx > prepareIdx, 'Prepare release files must run before completeness check');
    assert.ok(
      checksumIdx > verifyIdx,
      'artifact completeness check must run before SHA256SUMS.txt',
    );
    assert.ok(publishIdx > checksumIdx, 'SHA256SUMS.txt must run before publishing release');

    const prepareSection = releaseBlock.slice(prepareIdx, verifyIdx);
    assert.match(prepareSection, /set -euo pipefail/, 'Prepare release files must use strict mode');
    assert.doesNotMatch(
      prepareSection,
      /2>\/dev\/null\s*\|\|\s*true/,
      'Prepare release files must not mask copy errors with 2>/dev/null || true',
    );
    assert.match(
      prepareSection,
      /-path\s+\.\/release-files\s+-prune/,
      'Prepare release files must prune ./release-files to avoid self-copy',
    );

    const guardSection = releaseBlock.slice(verifyIdx, checksumIdx);
    assert.match(guardSection, /-name\s+'\*\.AppImage'/, 'must verify Linux .AppImage');
    assert.match(
      guardSection,
      /-name\s+'\*\.exe'\s+!\s+-name\s+'\*-\s*arm64\.exe'/,
      'must verify Windows x64 .exe excluding *-arm64.exe',
    );
    assert.match(guardSection, /-name\s+'\*-arm64\.exe'/, 'must verify Windows ARM64 *-arm64.exe');
    assert.match(
      guardSection,
      /-name\s+'\*\.dmg'\s+!\s+-name\s+'\*-arm64\.dmg'/,
      'must verify macOS x64 .dmg excluding *-arm64.dmg',
    );
    assert.match(guardSection, /-name\s+'\*-arm64\.dmg'/, 'must verify macOS ARM64 *-arm64.dmg');

    const checksumSection = releaseBlock.slice(checksumIdx, publishIdx);
    assert.match(
      checksumSection,
      /\[\[:space:\]\]/,
      'Generate SHA256SUMS.txt must reject filenames with whitespace',
    );
    assert.match(
      checksumSection,
      /\^\[A-Za-z0-9\._-\]\+\$/,
      'Generate SHA256SUMS.txt must enforce GitHub-safe filename regex ^[A-Za-z0-9._-]+$',
    );
    assert.match(releaseBlock, /actions\/attest-build-provenance/, 'must retain build provenance');
    assert.match(
      releaseBlock,
      /fail_on_unmatched_files:\s*true/,
      'must retain unmatched files guard',
    );
  });

  test('build-macos converges to a single job without continue-on-error: true or build-macos-fallback', () => {
    const scopeBlock = extractJobBlock(workflowText, 'scope');
    const macosBlock = extractJobBlock(workflowText, 'build-macos');
    const statusBlock = extractJobBlock(workflowText, 'desktop-status');
    const releaseBlock = extractJobBlock(workflowText, 'release');

    assert.doesNotMatch(
      workflowText,
      /^ {2}build-macos-fallback:\s*$/m,
      'build-desktop.yml must not define build-macos-fallback job',
    );
    assert.doesNotMatch(
      macosBlock,
      /^\s{4}continue-on-error:\s*true$/m,
      'build-macos must not use continue-on-error: true',
    );
    assert.match(
      scopeBlock,
      /echo "primary=macos-15-intel"/,
      'scope fallback default should prioritize Intel pool macos-15-intel',
    );
    assert.match(
      macosBlock,
      /^\s{4}continue-on-error:\s*false$/m,
      'build-macos must run with continue-on-error: false',
    );
    assert.match(macosBlock, /^\s{4}timeout-minutes:\s*60$/m, 'build-macos timeout should be 60m');
    assert.match(
      macosBlock,
      /- name: Checkout code\n\s+timeout-minutes:\s*10\n/,
      'build-macos Checkout code step should have 10m timeout',
    );
    assert.match(
      macosBlock,
      /- name: Build and package macOS app\n\s+timeout-minutes:\s*50\n/,
      'build-macos build step should have 50m timeout',
    );

    const statusNeedsMatch = statusBlock.match(/^\s{4}needs:\s*\[([^\]]+)\]/m);
    assert.ok(statusNeedsMatch, 'desktop-status must declare needs');
    const statusNeeds = statusNeedsMatch[1].split(',').map((s) => s.trim());
    assert.deepEqual(statusNeeds, ['scope', 'web', 'build', 'build-macos']);
    assert.match(
      statusBlock,
      /MACOS_RESULT:\s*\$\{\{\s*needs\.build-macos\.result\s*\}\}/,
      'desktop-status must read needs.build-macos.result',
    );
    assert.match(
      statusBlock,
      /\[ "\$MACOS_RESULT" = "success" \]/,
      'desktop-status must gate macOS directly on needs.build-macos.result == success',
    );

    const releaseNeedsMatch = releaseBlock.match(/^\s{4}needs:\s*\[([^\]]+)\]/m);
    assert.ok(releaseNeedsMatch, 'release must declare needs');
    const releaseNeeds = releaseNeedsMatch[1].split(',').map((s) => s.trim());
    assert.deepEqual(releaseNeeds, ['scope', 'web', 'build', 'build-macos', 'desktop-status']);
  });

  test('electron-builder.yml retains productName and defines space-free arch-qualified artifactName', () => {
    const builderPath = path.resolve(__dirname, '..', 'electron-builder.yml');
    const builderText = fs.readFileSync(builderPath, 'utf8');

    assert.match(
      builderText,
      /^productName:\s*GitHub Stars Manager$/m,
      'electron-builder.yml must preserve productName: GitHub Stars Manager',
    );

    const topArtifactMatch = builderText.match(
      /^artifactName:[ \t]*['"]?([^'"\r\n]+)['"]?[ \t]*$/m,
    );
    assert.ok(topArtifactMatch, 'electron-builder.yml must define top-level artifactName');
    assert.ok(
      topArtifactMatch[1].includes('${arch}'),
      'top-level artifactName must include ${arch}',
    );
    assert.doesNotMatch(topArtifactMatch[1], /\s/, 'top-level artifactName must not contain space');

    const lines = builderText.split(/\r?\n/);
    const nsisStart = lines.findIndex((line) => /^nsis:[ \t]*$/.test(line));
    assert.notEqual(nsisStart, -1, 'electron-builder.yml must define an nsis section');

    let nsisArtifactName = null;
    for (let i = nsisStart + 1; i < lines.length; i += 1) {
      const line = lines[i];
      if (line.trim() !== '' && !/^[ \t]/.test(line)) break;
      const match = line.match(/^[ \t]+artifactName:[ \t]*['"]?([^'"\r\n]+)['"]?[ \t]*$/);
      if (match) {
        nsisArtifactName = match[1];
        break;
      }
    }
    assert.ok(nsisArtifactName, 'electron-builder.yml must define nsis.artifactName');
    assert.ok(nsisArtifactName.includes('${arch}'), 'nsis.artifactName must include ${arch}');
    assert.doesNotMatch(nsisArtifactName, /\s/, 'nsis.artifactName must not contain space');
  });

  test('build-desktop-app action enforces macOS dual-arch DMG checks, Gatekeeper/codesign checks, and safe filename gate', () => {
    const actionPath = path.resolve(
      __dirname,
      '..',
      '.github',
      'actions',
      'build-desktop-app',
      'action.yml',
    );
    const actionText = fs.readFileSync(actionPath, 'utf8');

    const verifyIdx = actionText.indexOf('name: Verify packaged artifact');
    const testIdx = actionText.indexOf('name: Test Electron app (Linux only)');
    assert.ok(
      verifyIdx !== -1 && testIdx > verifyIdx,
      'action.yml must have Verify packaged artifact',
    );

    const verifySection = actionText.slice(verifyIdx, testIdx);
    assert.match(
      verifySection,
      /-name\s+'\*\.dmg'\s+!\s+-name\s+'\*-arm64\.dmg'/,
      'action.yml must verify macOS x64 DMG',
    );
    assert.match(
      verifySection,
      /-name\s+'\*-arm64\.dmg'/,
      'action.yml must verify macOS ARM64 DMG',
    );
    assert.match(
      verifySection,
      /Fix Damaged App\.command/,
      'action.yml must retain Fix Damaged App.command verification',
    );
    assert.match(
      verifySection,
      /codesign --verify --deep --strict/,
      'action.yml must retain strict codesign verification',
    );
    assert.match(
      verifySection,
      /\[\[:space:\]\]/,
      'action.yml must reject packaged filenames containing whitespace',
    );
    assert.match(
      verifySection,
      /\^\[A-Za-z0-9\._-\]\+\$/,
      'action.yml must enforce GitHub-safe filename regex ^[A-Za-z0-9._-]+$',
    );
  });
});
