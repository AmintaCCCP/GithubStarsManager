const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  VITEST_INCLUDE_PATTERNS,
  assignShards,
  discoverTestFiles,
  estimateTestWeight,
  parseCliArgs,
  parseShardArg,
  planShards,
} = require('./run-vitest-shard.cjs');

const ROOT = path.resolve(__dirname, '..');

test('parseShardArg validates <shard>/<total> inputs', () => {
  assert.deepEqual(parseShardArg('1/5'), { index: 1, total: 5 });
  assert.deepEqual(parseShardArg('5/5'), { index: 5, total: 5 });
  assert.deepEqual(parseShardArg(' 2/3 '), { index: 2, total: 3 });

  for (const invalid of ['', '0/5', '6/5', '1/0', 'abc', '1', '1/5/2', '-1/5']) {
    assert.throws(() => parseShardArg(invalid), /Invalid shard/);
  }
});

test('parseCliArgs supports positional shard, --shard=, --dry-run, and passthrough args', () => {
  assert.deepEqual(parseCliArgs(['2/5']), {
    dryRun: false,
    index: 2,
    total: 5,
    extraArgs: [],
  });
  assert.deepEqual(parseCliArgs(['--dry-run', '--shard=3/5', '--maxWorkers=2']), {
    dryRun: true,
    index: 3,
    total: 5,
    extraArgs: ['--maxWorkers=2'],
  });
  assert.throws(() => parseCliArgs(['--dry-run']), /Missing shard argument/);
});

test('VITEST_INCLUDE_PATTERNS stays in sync with vitest.config.ts include configuration', () => {
  const vitestConfig = fs.readFileSync(path.join(ROOT, 'vitest.config.ts'), 'utf8');
  const includeMatch = vitestConfig.match(/include:\s*\[([^\]]+)\]/);
  assert.ok(includeMatch, 'vitest.config.ts must define test.include');

  const configPatterns = [...includeMatch[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
  assert.deepEqual(
    configPatterns,
    VITEST_INCLUDE_PATTERNS,
    'scripts/run-vitest-shard.cjs discovery patterns must match vitest.config.ts test.include',
  );
});

test('5-shard plan is complete, mutually exclusive, deterministic, balanced, and within CLI arg length limits', () => {
  const allFiles = discoverTestFiles(ROOT);
  assert.ok(allFiles.length > 0, 'Expected discovered Vitest test files');

  const planA = planShards(5, ROOT);
  const planB = planShards(5, ROOT);
  assert.deepEqual(planA, planB, 'Shard assignment must be deterministic');
  assert.equal(planA.length, 5);

  const seen = new Set();
  for (const bucket of planA) {
    assert.ok(bucket.files.length > 0, `Shard ${bucket.shard}/5 must not be empty`);

    // Ensure CLI argument length stays well under Windows 32 KB CreateProcess limit
    const joinedLength = bucket.files.reduce((sum, f) => sum + f.length + 1, 0);
    assert.ok(
      joinedLength < 20000,
      `Shard ${bucket.shard}/5 CLI arg length (${joinedLength} chars) must stay well below 32 KB`,
    );

    for (const file of bucket.files) {
      assert.equal(seen.has(file), false, `Duplicate test file across shards: ${file}`);
      seen.add(file);
    }
  }

  assert.deepEqual(
    [...seen].sort(),
    allFiles,
    'Union of all 5 shards must exactly equal all discovered Vitest test files',
  );

  // Verify heavy src/components/ tests are evenly distributed across all 5 shards (within ±2 of mean)
  const totalComponentTests = allFiles.filter((f) => f.startsWith('src/components/')).length;
  const expectedPerShard = totalComponentTests / 5;
  for (const bucket of planA) {
    const count = bucket.files.filter((f) => f.startsWith('src/components/')).length;
    assert.ok(
      Math.abs(count - expectedPerShard) <= 2,
      `Shard ${bucket.shard}/5 has ${count} src/components/ tests; expected ${expectedPerShard.toFixed(1)} ± 2`,
    );
  }
});

test('assignShards uses LPT greedy scheduling with deterministic tie-breaking', () => {
  const entries = [
    { file: 'src/a.test.ts', weight: 10 },
    { file: 'src/b.test.ts', weight: 50 },
    { file: 'src/c.test.ts', weight: 40 },
    { file: 'src/d.test.ts', weight: 30 },
    { file: 'src/e.test.ts', weight: 20 },
  ];
  const buckets = assignShards(entries, 2);
  assert.deepEqual(
    buckets.map((b) => ({ shard: b.shard, totalWeight: b.totalWeight, files: b.files })),
    [
      { shard: 1, totalWeight: 80, files: ['src/a.test.ts', 'src/b.test.ts', 'src/e.test.ts'] },
      { shard: 2, totalWeight: 70, files: ['src/c.test.ts', 'src/d.test.ts'] },
    ],
  );
});

test('estimateTestWeight prioritizes src/components/ tests over plain unit tests', () => {
  const componentWeight = estimateTestWeight('src/components/Button.test.tsx', 2000);
  const unitWeight = estimateTestWeight('src/utils/format.test.ts', 2000);
  assert.ok(
    componentWeight > unitWeight * 5,
    'src/components/ tests must have significantly higher weight than plain unit tests',
  );
});
