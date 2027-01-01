#!/usr/bin/env node
/**
 * Balanced Vitest shard runner (zero external dependencies).
 *
 * Discovers Vitest test files matching `vitest.config.ts` (`src/**\/*.test.{ts,tsx}`
 * and `tests/**\/*.test.{ts,tsx}`), estimates per-file weight (prioritizing heavy
 * React/jsdom component tests under `src/components/` plus file byte size), and
 * assigns files to shards using deterministic Longest Processing Time (LPT)
 * greedy scheduling.
 *
 * Usage:
 *   node scripts/run-vitest-shard.cjs <shard>/<total> [extra vitest args...]
 *   node scripts/run-vitest-shard.cjs --dry-run <shard>/<total>
 */
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');
const VITEST_INCLUDE_PATTERNS = ['src/**/*.test.{ts,tsx}', 'tests/**/*.test.{ts,tsx}'];
const DISCOVERY_ROOTS = ['src', 'tests'];
const TEST_FILE_PATTERN = /\.test\.tsx?$/;

const COMPONENT_TEST_PREFIX = 'src/components/';
const FEATURE_COMPONENT_TEST_PATTERN = /^src\/features\/[^/]+\/components\//;

function toPosixPath(filePath) {
  return filePath.split(path.sep).join('/');
}

/**
 * Mirror Vitest's CLI file filter semantics: every positional argument passed to
 * `vitest run` is a case-insensitive substring match against the test file path
 * (see `filterTestFiles` in vitest). `src/a.test.ts` therefore also selects
 * `src/a.test.tsx`, which would make that file run in two different shards.
 * @param {string} testFile POSIX relative path of a discovered test file
 * @param {string} filter POSIX relative path used as a CLI filter
 * @returns {boolean}
 */
function matchesVitestFilter(testFile, filter) {
  return testFile.toLowerCase().includes(filter.toLowerCase());
}

/**
 * Compute the set of test files Vitest would actually execute for the given
 * CLI filters, using the same substring semantics Vitest applies.
 * @param {string[]} filters Planned shard files (relative POSIX paths)
 * @param {string[]} allFiles All discovered test files (relative POSIX paths)
 * @returns {string[]} Sorted relative POSIX paths Vitest will run
 */
function resolveVitestFilterMatches(filters, allFiles) {
  const loweredFilters = filters.map((filter) => filter.toLowerCase());
  return allFiles
    .filter((file) => {
      const loweredFile = file.toLowerCase();
      return loweredFilters.some((filter) => loweredFile.includes(filter));
    })
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Parse a `<shard>/<total>` specification (e.g. `1/5`).
 * @param {string} raw
 * @returns {{ index: number, total: number }}
 */
function parseShardArg(raw) {
  if (typeof raw !== 'string') {
    throw new Error(
      `Invalid shard specification "${String(raw)}". Expected "<index>/<total>", e.g. "1/5".`,
    );
  }
  const match = raw.trim().match(/^(\d+)\/(\d+)$/);
  if (!match) {
    throw new Error(
      `Invalid shard specification "${raw}". Expected "<index>/<total>", e.g. "1/5".`,
    );
  }
  const index = Number(match[1]);
  const total = Number(match[2]);
  if (
    !Number.isInteger(index) ||
    !Number.isInteger(total) ||
    total < 1 ||
    index < 1 ||
    index > total
  ) {
    throw new Error(
      `Invalid shard range "${raw}". Shard index must be between 1 and total (${total}).`,
    );
  }
  return { index, total };
}

/**
 * Recursively discover all Vitest test files under `src/` and `tests/`.
 * Returns sorted POSIX relative paths.
 * @param {string} [rootDir]
 * @returns {string[]}
 */
function discoverTestFiles(rootDir = ROOT_DIR) {
  const results = [];

  function walk(absDir) {
    if (!fs.existsSync(absDir)) return;
    const entries = fs.readdirSync(absDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const absPath = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        walk(absPath);
      } else if (entry.isFile() && TEST_FILE_PATTERN.test(entry.name)) {
        results.push(toPosixPath(path.relative(rootDir, absPath)));
      }
    }
  }

  for (const relRoot of DISCOVERY_ROOTS) {
    walk(path.join(rootDir, relRoot));
  }

  results.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return results;
}

/**
 * Estimate execution weight for a test file based on path category and byte size.
 * Heavy React/jsdom component tests receive higher base weight and size multiplier
 * so LPT scheduling spreads them evenly across all shards.
 * @param {string} relPath POSIX relative path
 * @param {number} sizeBytes
 * @returns {number}
 */
function estimateTestWeight(relPath, sizeBytes) {
  const safeSize = Number.isFinite(sizeBytes) && sizeBytes > 0 ? sizeBytes : 0;
  if (relPath.startsWith(COMPONENT_TEST_PREFIX)) {
    return 40000 + safeSize * 3;
  }
  if (FEATURE_COMPONENT_TEST_PATTERN.test(relPath)) {
    return 30000 + Math.round(safeSize * 2.5);
  }
  if (relPath.endsWith('.test.tsx')) {
    return 15000 + safeSize * 2;
  }
  return 2000 + safeSize;
}

/**
 * Deterministically assign weighted test entries across `totalShards` buckets
 * using Longest Processing Time (LPT) greedy scheduling, then co-locate files
 * whose paths contain another planned file so Vitest's substring-based CLI
 * filters cannot select a file from more than one shard.
 * @param {Array<{ file: string, weight: number, sizeBytes?: number }>} entries
 * @param {number} totalShards
 * @returns {Array<{ shard: number, totalWeight: number, files: string[] }>}
 */
function assignShards(entries, totalShards) {
  if (!Number.isInteger(totalShards) || totalShards < 1) {
    throw new Error(`totalShards must be a positive integer, got ${totalShards}`);
  }

  const sorted = [...entries].sort((a, b) => {
    if (b.weight !== a.weight) return b.weight - a.weight;
    return a.file < b.file ? -1 : a.file > b.file ? 1 : 0;
  });

  const buckets = Array.from({ length: totalShards }, (_, i) => ({
    shard: i + 1,
    totalWeight: 0,
    files: [],
  }));
  const bucketByFile = new Map();

  for (const entry of sorted) {
    let target = buckets[0];
    for (let i = 1; i < buckets.length; i += 1) {
      if (buckets[i].totalWeight < target.totalWeight) {
        target = buckets[i];
      }
    }
    target.files.push(entry.file);
    target.totalWeight += entry.weight;
    bucketByFile.set(entry.file, target);
  }

  // Vitest applies CLI file arguments as case-insensitive substring filters, so
  // a planned file whose path contains another planned file (e.g.
  // `a.test.ts` inside `a.test.tsx`) would also be selected by that other
  // file's shard and run twice. Keep such pairs in the same shard so the
  // runtime partition equals the plan and every file runs exactly once.
  const loweredByFile = new Map(sorted.map((entry) => [entry.file, entry.file.toLowerCase()]));
  for (const filter of sorted) {
    const filterLower = loweredByFile.get(filter.file);
    const target = bucketByFile.get(filter.file);
    for (const entry of sorted) {
      if (entry.file === filter.file || !loweredByFile.get(entry.file).includes(filterLower)) {
        continue;
      }
      const current = bucketByFile.get(entry.file);
      if (current === target) continue;
      current.files.splice(current.files.indexOf(entry.file), 1);
      current.totalWeight -= entry.weight;
      target.files.push(entry.file);
      target.totalWeight += entry.weight;
      bucketByFile.set(entry.file, target);
    }
  }

  for (const bucket of buckets) {
    bucket.files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }

  return buckets;
}

/**
 * Compute all shard plans for a repository root.
 * @param {number} totalShards
 * @param {string} [rootDir]
 */
function planShards(totalShards, rootDir = ROOT_DIR) {
  const files = discoverTestFiles(rootDir);
  const entries = files.map((file) => {
    const absPath = path.join(rootDir, file);
    const sizeBytes = fs.statSync(absPath).size;
    return {
      file,
      sizeBytes,
      weight: estimateTestWeight(file, sizeBytes),
    };
  });
  return assignShards(entries, totalShards);
}

/**
 * Get the file list for a specific 1-based shard.
 * @param {number} shardIndex
 * @param {number} totalShards
 * @param {string} [rootDir]
 */
function getShardFiles(shardIndex, totalShards, rootDir = ROOT_DIR) {
  const plan = planShards(totalShards, rootDir);
  const bucket = plan[shardIndex - 1];
  if (!bucket) {
    throw new Error(`Shard ${shardIndex}/${totalShards} out of range`);
  }
  return bucket;
}

function parseCliArgs(argv) {
  let dryRun = false;
  let shardSpec = null;
  const extraArgs = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg.startsWith('--shard=')) {
      shardSpec = arg.slice('--shard='.length);
    } else if (!shardSpec && !arg.startsWith('-')) {
      shardSpec = arg;
    } else {
      extraArgs.push(arg);
    }
  }

  if (!shardSpec) {
    throw new Error(
      'Missing shard argument. Usage: node scripts/run-vitest-shard.cjs <shard>/<total> [extra vitest args...]',
    );
  }

  return {
    dryRun,
    ...parseShardArg(shardSpec),
    extraArgs,
  };
}

function runCli(argv = process.argv.slice(2), rootDir = ROOT_DIR) {
  const { dryRun, index, total, extraArgs } = parseCliArgs(argv);
  const bucket = getShardFiles(index, total, rootDir);
  const componentCount = bucket.files.filter((f) => f.startsWith(COMPONENT_TEST_PREFIX)).length;

  console.log(
    `[vitest-shard] Shard ${index}/${total}: ${bucket.files.length} files (${componentCount} src/components/ tests, estimated weight ${bucket.totalWeight})`,
  );

  if (dryRun) {
    for (const file of bucket.files) {
      console.log(file);
    }
    return 0;
  }

  if (bucket.files.length === 0) {
    console.log(`[vitest-shard] No test files assigned to shard ${index}/${total}.`);
    return 0;
  }

  // Vitest treats CLI file arguments as case-insensitive substring filters, so
  // fail closed instead of silently running files planned for another shard.
  const runtimeFiles = resolveVitestFilterMatches(bucket.files, discoverTestFiles(rootDir));
  const unexpected = runtimeFiles.filter((file) => !bucket.files.includes(file));
  if (unexpected.length > 0 || runtimeFiles.length !== bucket.files.length) {
    throw new Error(
      `Shard ${index}/${total} filters would also select ${unexpected.join(', ')}; refusing to run overlapping shards.`,
    );
  }

  const vitestEntry = path.join(rootDir, 'node_modules', 'vitest', 'vitest.mjs');
  let result;
  if (fs.existsSync(vitestEntry)) {
    result = spawnSync(process.execPath, [vitestEntry, 'run', ...bucket.files, ...extraArgs], {
      cwd: rootDir,
      stdio: 'inherit',
    });
  } else {
    const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    result = spawnSync(npxCmd, ['vitest', 'run', ...bucket.files, ...extraArgs], {
      cwd: rootDir,
      stdio: 'inherit',
    });
  }

  if (result.error) {
    throw result.error;
  }
  return result.status ?? 1;
}

if (require.main === module) {
  try {
    const exitCode = runCli();
    process.exit(exitCode);
  } catch (error) {
    console.error(`[vitest-shard] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

module.exports = {
  VITEST_INCLUDE_PATTERNS,
  assignShards,
  discoverTestFiles,
  estimateTestWeight,
  getShardFiles,
  matchesVitestFilter,
  parseCliArgs,
  parseShardArg,
  planShards,
  resolveVitestFilterMatches,
  runCli,
};
