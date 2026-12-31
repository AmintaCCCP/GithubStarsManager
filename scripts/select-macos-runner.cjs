#!/usr/bin/env node
/**
 * Dynamically rank and select GitHub-hosted macOS runner pools for desktop
 * builds based on recent workflow telemetry.
 *
 * When a macOS runner pool (e.g. `macos-26` / `macos-latest` arm64) suffers
 * capacity constraints, jobs can sit queued for 15-30 minutes before GitHub's
 * orchestrator cancels them. This script inspects recent `build-desktop.yml`
 * workflow runs via the GitHub REST API (requiring only `actions: read`) and
 * picks a healthy `primary` pool plus a distinct `fallback` pool.
 *
 * Zero external dependencies so it can run inside the lightweight `scope` job
 * before `npm ci`. Any API failure, rate limit, or timeout degrades safely to
 * the default priority order.
 */
'use strict';

const fs = require('node:fs');

// Free standard GitHub-hosted macOS pools in default priority order.
// Prioritizes high-availability Intel (x64) GA pools first to avoid arm64
// queueing cancellations (electron-builder cross-packages both x64 and arm64
// DMGs on any macOS runner), followed by arm64 GA pools and `xcode-27` last.
const DEFAULT_MACOS_POOLS = Object.freeze([
  'macos-15-intel',
  'macos-26-intel',
  'macos-15',
  'macos-26',
  'xcode-27',
]);

// Explicit architecture mapping for standard GitHub-hosted macOS runner pools.
// Custom pools infer `x64` when ending with `-intel` and `arm64` otherwise.
const POOL_ARCHITECTURES = Object.freeze({
  'macos-15': 'arm64',
  'macos-15-intel': 'x64',
  'macos-26': 'arm64',
  'macos-26-intel': 'x64',
  'xcode-27': 'arm64',
});

// Explicit stability tiers for standard GitHub-hosted macOS runner pools:
//   Tier 1: Intel (x64) GA pools (`macos-15-intel`, `macos-26-intel`)
//   Tier 2: arm64 GA pools (`macos-15`, `macos-26`)
//   Tier 3: Preview pools (`xcode-27`)
const POOL_TIERS = Object.freeze({
  'macos-15-intel': 1,
  'macos-26-intel': 1,
  'macos-15': 2,
  'macos-26': 2,
  'xcode-27': 3,
});

// Baseline score offset per stability tier. Combined with MAX_SUCCESS_BONUS
// (15), a lower tier's successBonus can never overtake a healthy higher tier.
// Ranking also keeps a healthy higher-tier pool ahead of lower tiers even when
// archCongestionPenalty softens its score, while capacity cancellations (60)
// or active queueing (40-80) across all pools in a higher tier still trigger
// automatic downgrade to the next tier.
const TIER_BASE_PENALTIES = Object.freeze({
  1: 0,
  2: 20,
  3: 40,
});

// `macos-latest` currently targets `macos-26` (arm64). Aliasing ensures recent
// `macos-latest` capacity cancellations immediately penalize `macos-26`.
const LABEL_ALIASES = Object.freeze({
  'macos-latest': 'macos-26',
});

const DEFAULT_WORKFLOW_FILE = 'build-desktop.yml';
const DEFAULT_LOOKBACK_MS = 24 * 60 * 60 * 1000; // 24 hours
const DEFAULT_MAX_RUNS = 20;
const DEFAULT_REQUEST_TIMEOUT_MS = 5000;
const JOB_FETCH_CONCURRENCY = 5;

const CAPACITY_WAIT_THRESHOLD_MS = 3 * 60 * 1000; // 3 minutes
const HIGH_QUEUE_LATENCY_SEC = 360; // 6 minutes (ignore routine 3-5 min waits)
const MAX_SUCCESS_BONUS = 15;
const MAX_LATENCY_PENALTY = 15;
const ARCH_CONGESTION_FACTOR = 0.25;
const MAX_ARCH_CONGESTION_PENALTY = 25;

/** Resolve the CPU architecture (`arm64` or `x64`) for a macOS runner pool. */
function getPoolArchitecture(pool) {
  if (typeof pool !== 'string') return 'arm64';
  const trimmed = pool.trim().toLowerCase();
  if (POOL_ARCHITECTURES[trimmed]) return POOL_ARCHITECTURES[trimmed];
  return trimmed.endsWith('-intel') ? 'x64' : 'arm64';
}

/** Resolve the stability tier (1 = Intel GA, 2 = arm64 GA, 3 = preview) for a pool. */
function getPoolTier(pool) {
  if (typeof pool !== 'string') return 2;
  const trimmed = pool.trim().toLowerCase();
  if (POOL_TIERS[trimmed]) return POOL_TIERS[trimmed];
  if (trimmed.startsWith('xcode-')) return 3;
  return getPoolArchitecture(trimmed) === 'x64' ? 1 : 2;
}

/** Normalize a GitHub Actions runner label into a canonical candidate pool. */
function normalizePoolLabel(label, pools = DEFAULT_MACOS_POOLS) {
  if (typeof label !== 'string') return null;
  const trimmed = label.trim().toLowerCase();
  if (!trimmed) return null;
  const mapped = LABEL_ALIASES[trimmed] || trimmed;
  return pools.includes(mapped) ? mapped : null;
}

/** Resolve which candidate macOS pool a workflow job targeted, if any. */
function resolvePoolForJob(job, pools = DEFAULT_MACOS_POOLS) {
  if (!job || typeof job !== 'object') return null;

  if (Array.isArray(job.labels)) {
    for (const label of job.labels) {
      const pool = normalizePoolLabel(label, pools);
      if (pool) return pool;
    }
  }

  // Fallback for jobs where labels are omitted: check parenthesized name suffix
  // such as `build (macos-latest)`, `Build macOS (macos-26-intel)`, or
  // `Build macOS (xcode-27)`.
  if (typeof job.name === 'string') {
    for (const match of job.name.matchAll(/\(([^)]+)\)/g)) {
      const pool = normalizePoolLabel(match[1], pools);
      if (pool) return pool;
    }
  }

  return null;
}

/** Parse an ISO timestamp string into epoch ms, or null if invalid. */
function parseTimestamp(value) {
  if (typeof value !== 'string' || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

const LIFECYCLE_STEP_PATTERN = /^(set up job|complete job)$/i;

/** Return true if a step is a GitHub Actions runner lifecycle step. */
function isLifecycleStep(step) {
  return Boolean(
    step && typeof step.name === 'string' && LIFECYCLE_STEP_PATTERN.test(step.name.trim()),
  );
}

/** Return true if at least one user step in the job actually executed and finished. */
function hasCompletedStep(job) {
  if (!Array.isArray(job.steps) || job.steps.length === 0) return false;
  return job.steps.some((step) => {
    if (!step || isLifecycleStep(step)) return false;
    if (typeof step.conclusion !== 'string') return false;
    if (step.conclusion === 'skipped' || step.conclusion === 'cancelled') return false;
    return true;
  });
}

/**
 * Return true if the job contains a user step abandoned mid-execution
 * (typical when a hosted runner loses communication with the server).
 */
function hasAbandonedStep(job) {
  if (!Array.isArray(job.steps) || job.steps.length === 0) return false;
  return job.steps.some((step) => {
    if (!step || isLifecycleStep(step)) return false;
    if (step.conclusion === 'skipped' || step.conclusion === 'cancelled') return false;
    return step.status === 'in_progress' || step.conclusion === null;
  });
}

/**
 * Return true if a completed failed job matches a hosted runner disconnect
 * signature: no step recorded `conclusion === 'failure'`, and either no user
 * step completed or a user step was abandoned mid-flight (`in_progress`/`null`).
 */
function isRunnerDisconnectFailure(job) {
  if (!job || job.status !== 'completed' || job.conclusion !== 'failure') return false;
  const steps = Array.isArray(job.steps) ? job.steps : [];
  const hasFailedStep = steps.some((step) => step && step.conclusion === 'failure');
  if (hasFailedStep) return false;
  return !hasCompletedStep(job) || hasAbandonedStep(job);
}

/** Compute recency weight in [0.25, 1.0] for an event timestamp. */
function recencyWeight(eventMs, nowMs, lookbackMs) {
  if (!Number.isFinite(eventMs) || lookbackMs <= 0) return 0.5;
  const ageMs = Math.max(0, nowMs - eventMs);
  return Math.max(0.25, 1 - ageMs / lookbackMs);
}

/**
 * Score and rank candidate macOS runner pools from observed job telemetry.
 *
 * Returns an array of `{ pool, score, metrics }` sorted best-first, breaking
 * ties by `pools` default priority order.
 */
function rankMacosPools(jobs, options = {}) {
  const pools =
    Array.isArray(options.pools) && options.pools.length > 0 ? options.pools : DEFAULT_MACOS_POOLS;
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const lookbackMs = Number.isFinite(options.lookbackMs) ? options.lookbackMs : DEFAULT_LOOKBACK_MS;

  const statsByPool = new Map();
  const archCapacityEvents = new Map();
  for (const pool of pools) {
    const arch = getPoolArchitecture(pool);
    const tier = getPoolTier(pool);
    const tierPenalty = TIER_BASE_PENALTIES[tier] ?? TIER_BASE_PENALTIES[2];
    if (!archCapacityEvents.has(arch)) {
      archCapacityEvents.set(arch, []);
    }
    statsByPool.set(pool, {
      pool,
      arch,
      tier,
      tierPenalty,
      queuedPenalty: 0,
      capacityPenalty: 0,
      archCongestionPenalty: 0,
      latencyPenalty: 0,
      successBonus: 0,
      queuedCount: 0,
      capacityFailureCount: 0,
      successCount: 0,
      latestHealthySuccessMs: -Infinity,
      capacityEvents: [],
    });
  }

  const cutoffMs = nowMs - lookbackMs;

  for (const job of Array.isArray(jobs) ? jobs : []) {
    const pool = resolvePoolForJob(job, pools);
    if (!pool) continue;

    const createdMs = parseTimestamp(job.created_at);
    const startedMs = parseTimestamp(job.started_at);
    const completedMs = parseTimestamp(job.completed_at);
    const eventMs = completedMs || startedMs || createdMs;

    if (eventMs !== null && eventMs < cutoffMs) continue;

    const stats = statsByPool.get(pool);

    if (job.status === 'queued') {
      stats.queuedCount += 1;
      const queuedForMs = createdMs !== null ? Math.max(0, nowMs - createdMs) : 0;
      const extraPenalty = Math.floor(queuedForMs / (2 * 60 * 1000)) * 10;
      const penalty = Math.min(80, 40 + extraPenalty);
      stats.queuedPenalty += penalty;
      // Propagate active queueing as a bounded same-architecture congestion
      // signal so concurrent PR bursts do not cascade into sibling pools of
      // the same congested architecture.
      archCapacityEvents.get(stats.arch).push({
        pool,
        eventMs: nowMs,
        penalty,
      });
      continue;
    }

    const weight = recencyWeight(eventMs, nowMs, lookbackMs);
    const queueWaitMs =
      createdMs !== null && startedMs !== null ? Math.max(0, startedMs - createdMs) : null;

    if (job.status === 'completed') {
      const noStepsRan = !hasCompletedStep(job);
      const isDisconnectFailure = isRunnerDisconnectFailure(job);

      if (
        job.conclusion === 'cancelled' ||
        isDisconnectFailure ||
        (job.conclusion === 'failure' && noStepsRan)
      ) {
        // A job cancelled mid-build after completing steps is almost always a
        // PR concurrency supersede, not a runner-acquisition failure.
        if (noStepsRan || isDisconnectFailure) {
          const endMs = completedMs || startedMs;
          const totalWaitMs =
            createdMs !== null && endMs !== null ? Math.max(0, endMs - createdMs) : null;
          const isCapacityCancel =
            job.conclusion === 'cancelled' &&
            (totalWaitMs === null ||
              totalWaitMs >= CAPACITY_WAIT_THRESHOLD_MS ||
              startedMs === null ||
              (completedMs !== null && startedMs === completedMs));
          const isZeroStepFailure = job.conclusion === 'failure' && !isDisconnectFailure;

          const basePenalty = isCapacityCancel
            ? 60
            : isDisconnectFailure
              ? 60
              : isZeroStepFailure
                ? 40
                : 10;
          const rawPenalty = basePenalty * weight;
          stats.capacityFailureCount += 1;
          stats.capacityEvents.push({ eventMs: eventMs || 0, penalty: rawPenalty });

          if (isCapacityCancel) {
            archCapacityEvents.get(stats.arch).push({
              pool,
              eventMs: eventMs || 0,
              penalty: rawPenalty,
            });
          }
        }
        continue;
      }

      if (job.conclusion === 'success') {
        stats.successCount += 1;
        const waitSec = queueWaitMs !== null ? queueWaitMs / 1000 : 0;
        if (waitSec < HIGH_QUEUE_LATENCY_SEC) {
          stats.successBonus = Math.min(MAX_SUCCESS_BONUS, stats.successBonus + 10 * weight);
          if (eventMs !== null && eventMs > stats.latestHealthySuccessMs) {
            stats.latestHealthySuccessMs = eventMs;
          }
        }
      }
    }

    if (queueWaitMs !== null) {
      const waitSec = queueWaitMs / 1000;
      if (waitSec >= HIGH_QUEUE_LATENCY_SEC) {
        const penalty =
          Math.min(MAX_LATENCY_PENALTY, Math.floor((waitSec - 300) / 60) * 5) * weight;
        stats.latencyPenalty = Math.min(MAX_LATENCY_PENALTY, stats.latencyPenalty + penalty);
      }
    }
  }

  const ranked = pools.map((pool, defaultIndex) => {
    const stats = statsByPool.get(pool);

    // If the pool has a more recent healthy success than an older capacity
    // cancellation, halve the older penalty so recovered pools return to service.
    let capacityPenalty = 0;
    for (const ev of stats.capacityEvents) {
      const recovered = stats.latestHealthySuccessMs > ev.eventMs;
      capacityPenalty += recovered ? ev.penalty * 0.5 : ev.penalty;
    }
    stats.capacityPenalty = capacityPenalty;

    // Apply a bounded architecture-level congestion soft penalty when sibling
    // pools of the same architecture are actively queued or experienced recent
    // capacity cancellations.
    let rawArchPenalty = 0;
    for (const ev of archCapacityEvents.get(stats.arch) || []) {
      if (ev.pool === pool) continue;
      const recovered = stats.latestHealthySuccessMs > ev.eventMs;
      const effectivePenalty = recovered ? ev.penalty * 0.5 : ev.penalty;
      rawArchPenalty += effectivePenalty * ARCH_CONGESTION_FACTOR;
    }
    stats.archCongestionPenalty = Math.min(MAX_ARCH_CONGESTION_PENALTY, rawArchPenalty);

    const scoreWithoutArchCongestion = Number(
      (
        stats.successBonus -
        stats.tierPenalty -
        stats.queuedPenalty -
        stats.capacityPenalty -
        stats.latencyPenalty
      ).toFixed(2),
    );
    const score = Number((scoreWithoutArchCongestion - stats.archCongestionPenalty).toFixed(2));

    // A pool is healthy for tier selection when its own score (excluding the
    // soft sibling arch-congestion penalty) is at least what the next tier can
    // achieve with a full success bonus. This keeps a lower tier from
    // overtaking a healthy higher tier via successBonus/archCongestionPenalty
    // while still allowing downgrade when every pool in the higher tier is
    // genuinely degraded.
    const nextTierPenalty = TIER_BASE_PENALTIES[stats.tier + 1];
    const isHealthy =
      nextTierPenalty === undefined ||
      scoreWithoutArchCongestion >= MAX_SUCCESS_BONUS - nextTierPenalty;

    return {
      pool,
      arch: stats.arch,
      tier: stats.tier,
      isHealthy,
      score,
      defaultIndex,
      metrics: {
        tierPenalty: stats.tierPenalty,
        queuedCount: stats.queuedCount,
        capacityFailureCount: stats.capacityFailureCount,
        successCount: stats.successCount,
        queuedPenalty: Number(stats.queuedPenalty.toFixed(2)),
        capacityPenalty: Number(stats.capacityPenalty.toFixed(2)),
        archCongestionPenalty: Number(stats.archCongestionPenalty.toFixed(2)),
        latencyPenalty: Number(stats.latencyPenalty.toFixed(2)),
        successBonus: Number(stats.successBonus.toFixed(2)),
      },
    };
  });

  ranked.sort((a, b) => {
    if (a.isHealthy !== b.isHealthy) return a.isHealthy ? -1 : 1;
    if (a.isHealthy && a.tier !== b.tier) return a.tier - b.tier;
    if (b.score !== a.score) return b.score - a.score;
    return a.defaultIndex - b.defaultIndex;
  });

  return ranked.map(({ pool, arch, tier, score, metrics }) => ({
    pool,
    arch,
    tier,
    score,
    metrics,
  }));
}

/** Perform a bounded-timeout GitHub REST API JSON request. */
async function githubApiGet(url, token, fetchImpl = fetch, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'github-stars-manager-ci-macos-selector',
      },
      signal: controller.signal,
    });
    if (!response.ok) {
      const err = new Error(`GitHub API ${response.status} ${response.statusText || ''}`.trim());
      err.status = response.status;
      throw err;
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

/** Collect recent jobs from `build-desktop.yml` runs within the lookback window. */
async function fetchRecentMacosJobs(options = {}) {
  const {
    repo,
    token,
    currentRunId,
    workflowFile = DEFAULT_WORKFLOW_FILE,
    apiBaseUrl = 'https://api.github.com',
    nowMs = Date.now(),
    lookbackMs = DEFAULT_LOOKBACK_MS,
    maxRuns = DEFAULT_MAX_RUNS,
    timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    fetchImpl = fetch,
    logger = console,
  } = options;

  if (!repo || !token) {
    return { jobs: [], degraded: true, reason: 'missing repository or token' };
  }

  const perPage = Math.min(100, Math.max(25, maxRuns + 5));
  const runsUrl = `${apiBaseUrl}/repos/${repo}/actions/workflows/${encodeURIComponent(workflowFile)}/runs?per_page=${perPage}`;
  let runsPayload;
  try {
    runsPayload = await githubApiGet(runsUrl, token, fetchImpl, timeoutMs);
  } catch (err) {
    logger.warn(
      `::warning::macOS runner selector could not fetch workflow runs (${err.message}); using default pool order`,
    );
    return { jobs: [], degraded: true, reason: err.message };
  }

  const cutoffMs = nowMs - lookbackMs;
  const candidateRuns = (Array.isArray(runsPayload?.workflow_runs) ? runsPayload.workflow_runs : [])
    .filter((run) => {
      if (!run || String(run.id) === String(currentRunId)) return false;
      const createdMs = parseTimestamp(run.created_at);
      return createdMs === null || createdMs >= cutoffMs;
    })
    .slice(0, maxRuns);

  if (candidateRuns.length === 0) {
    return { jobs: [], degraded: false, reason: 'no recent runs' };
  }

  const results = [];
  for (let index = 0; index < candidateRuns.length; index += JOB_FETCH_CONCURRENCY) {
    const batch = candidateRuns.slice(index, index + JOB_FETCH_CONCURRENCY);
    const batchResults = await Promise.allSettled(
      batch.map((run) =>
        githubApiGet(
          `${apiBaseUrl}/repos/${repo}/actions/runs/${run.id}/jobs?per_page=30`,
          token,
          fetchImpl,
          timeoutMs,
        ),
      ),
    );
    results.push(...batchResults);
  }

  const jobs = [];
  let failedFetches = 0;
  for (const res of results) {
    if (res.status === 'fulfilled' && Array.isArray(res.value?.jobs)) {
      jobs.push(...res.value.jobs);
    } else if (res.status === 'rejected') {
      failedFetches += 1;
    }
  }

  if (failedFetches > 0) {
    logger.warn(
      `::warning::macOS runner selector skipped ${failedFetches}/${candidateRuns.length} run job fetches due to API errors`,
    );
  }

  return {
    jobs,
    degraded: failedFetches === candidateRuns.length,
    reason: failedFetches > 0 ? `partial (${failedFetches} failed)` : 'ok',
  };
}

/** End-to-end selection returning `{ primary, fallback, ranked, degraded }`. */
async function selectMacosRunners(options = {}) {
  const pools =
    Array.isArray(options.pools) && options.pools.length >= 2 ? options.pools : DEFAULT_MACOS_POOLS;

  const telemetry = await fetchRecentMacosJobs(options);
  const ranked = rankMacosPools(telemetry.jobs, {
    pools,
    nowMs: options.nowMs,
    lookbackMs: options.lookbackMs,
  });

  const primary = ranked[0].pool;
  const primaryArch = getPoolArchitecture(primary);
  const crossArchFallback = ranked
    .slice(1)
    .find((entry) => getPoolArchitecture(entry.pool) !== primaryArch);
  const fallback = crossArchFallback ? crossArchFallback.pool : ranked[1].pool;

  return {
    primary,
    fallback,
    ranked,
    degraded: telemetry.degraded,
    observedJobs: telemetry.jobs.length,
  };
}

/** Write selection outputs to GITHUB_OUTPUT when running in GitHub Actions. */
function writeOutputs(selection, outputPath = process.env.GITHUB_OUTPUT) {
  const rankedPools = selection.ranked.map((entry) => entry.pool);
  if (outputPath) {
    const lines = [
      `primary=${selection.primary}`,
      `fallback=${selection.fallback}`,
      `ranked=${JSON.stringify(rankedPools)}`,
    ];
    fs.appendFileSync(outputPath, `${lines.join('\n')}\n`);
  }
}

/** CLI entry point. Always exits 0 with a valid selection (safe degradation). */
async function main(env = process.env) {
  const selection = await selectMacosRunners({
    repo: env.GITHUB_REPOSITORY,
    token: env.GH_TOKEN || env.GITHUB_TOKEN,
    currentRunId: env.GITHUB_RUN_ID,
    workflowFile: env.MACOS_SELECTOR_WORKFLOW || DEFAULT_WORKFLOW_FILE,
    apiBaseUrl: env.GITHUB_API_URL || 'https://api.github.com',
  });

  writeOutputs(selection, env.GITHUB_OUTPUT);

  console.log(
    `select-macos-runner: primary=${selection.primary} fallback=${selection.fallback} ` +
      `(observedJobs=${selection.observedJobs}, degraded=${selection.degraded})`,
  );
  for (const entry of selection.ranked) {
    const m = entry.metrics;
    console.log(
      `  - ${entry.pool}: score=${entry.score} ` +
        `(queued=${m.queuedCount}, capFail=${m.capacityFailureCount}, ok=${m.successCount})`,
    );
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.warn(
      `::warning::Unexpected macOS runner selector error (${err.message}); using default pools`,
    );
    writeOutputs({
      primary: DEFAULT_MACOS_POOLS[0],
      fallback: DEFAULT_MACOS_POOLS[1],
      ranked: DEFAULT_MACOS_POOLS.map((pool) => ({ pool })),
    });
  });
}

module.exports = {
  DEFAULT_MACOS_POOLS,
  DEFAULT_LOOKBACK_MS,
  DEFAULT_MAX_RUNS,
  POOL_ARCHITECTURES,
  POOL_TIERS,
  TIER_BASE_PENALTIES,
  LABEL_ALIASES,
  getPoolArchitecture,
  getPoolTier,
  normalizePoolLabel,
  resolvePoolForJob,
  hasCompletedStep,
  isRunnerDisconnectFailure,
  rankMacosPools,
  fetchRecentMacosJobs,
  selectMacosRunners,
  writeOutputs,
};
