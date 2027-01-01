const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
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

  // Verify LPT scheduling balances totalWeight across all 5 shards (within ±15% of mean)
  const totalWeight = planA.reduce((sum, bucket) => sum + bucket.totalWeight, 0);
  const avgWeight = totalWeight / planA.length;
  assert.ok(avgWeight > 0, 'Expected positive average shard weight');
  for (const bucket of planA) {
    const weightDeviation = Math.abs(bucket.totalWeight - avgWeight) / avgWeight;
    assert.ok(
      weightDeviation <= 0.15,
      `Shard ${bucket.shard}/5 weight ${bucket.totalWeight} deviates ${(weightDeviation * 100).toFixed(1)}% from mean ${avgWeight.toFixed(1)} (expected <= 15%)`,
    );
  }

  // Verify heavy src/components/ tests are spread across all 5 shards rather than concentrated in one
  const totalComponentTests = allFiles.filter((f) => f.startsWith('src/components/')).length;
  assert.ok(totalComponentTests > 0, 'Expected discovered src/components/ test files');
  const expectedPerShard = totalComponentTests / planA.length;
  const minComponentsPerShard = Math.floor(expectedPerShard * 0.5);
  const maxComponentsPerShard = Math.ceil(expectedPerShard * 1.5);
  for (const bucket of planA) {
    const count = bucket.files.filter((f) => f.startsWith('src/components/')).length;
    assert.ok(
      count >= minComponentsPerShard && count <= maxComponentsPerShard,
      `Shard ${bucket.shard}/5 has ${count} src/components/ tests; expected between ${minComponentsPerShard} and ${maxComponentsPerShard} (mean ${expectedPerShard.toFixed(1)})`,
    );
  }

  // Vitest applies the CLI file arguments as substring filters, so the files it
  // would actually run for each shard must equal that shard's plan. Otherwise a
  // file could run in two shards (wasted CI) or the plan would misreport coverage.
  const runtimeOwners = new Map();
  for (const bucket of planA) {
    const runtimeFiles = resolveVitestFilterMatches(bucket.files, allFiles);
    assert.deepEqual(
      runtimeFiles,
      bucket.files,
      `Shard ${bucket.shard}/5: files Vitest would run must exactly match the planned shard`,
    );
    for (const file of runtimeFiles) {
      assert.equal(
        runtimeOwners.has(file),
        false,
        `${file} would be selected by shards ${runtimeOwners.get(file)} and ${bucket.shard}/5`,
      );
      runtimeOwners.set(file, bucket.shard);
    }
  }
  assert.equal(runtimeOwners.size, allFiles.length, 'Every test file must run exactly once');
});

test('assignShards co-locates files whose paths contain another planned file (vitest substring filters)', () => {
  assert.equal(matchesVitestFilter('src/a.test.tsx', 'src/a.test.ts'), true, 'substring match');
  assert.equal(matchesVitestFilter('src/A.Test.TS', 'src/a.test.ts'), true, 'case-insensitive');
  assert.equal(matchesVitestFilter('src/b.test.ts', 'src/a.test.ts'), false, 'no substring');
  assert.deepEqual(
    resolveVitestFilterMatches(['src/a.test.ts'], ['src/a.test.ts', 'src/a.test.tsx']),
    ['src/a.test.ts', 'src/a.test.tsx'],
  );

  // LPT: a.test.ts -> shard 1, a.test.tsx -> shard 2, b.test.ts -> shard 1, c.test.ts -> shard 2.
  // Without co-location the `src/a.test.ts` filter would also select the longer
  // file from shard 2, so it must be moved into shard 1 (with its weight).
  const entries = [
    { file: 'src/a.test.ts', weight: 10 },
    { file: 'src/a.test.tsx', weight: 10 },
    { file: 'src/b.test.ts', weight: 9 },
    { file: 'src/c.test.ts', weight: 1 },
  ];
  const buckets = assignShards(entries, 2);
  assert.deepEqual(
    buckets.map((b) => b.files),
    [['src/a.test.ts', 'src/a.test.tsx', 'src/b.test.ts'], ['src/c.test.ts']],
  );
  assert.deepEqual(
    buckets.map((b) => b.totalWeight),
    [29, 1],
    'weights move with the relocated file',
  );
  for (const bucket of buckets) {
    assert.deepEqual(
      resolveVitestFilterMatches(
        bucket.files,
        entries.map((e) => e.file),
      ),
      bucket.files,
    );
  }
});

test('runCli propagates the vitest exit code (0, non-zero, signal) and passes exactly the shard files', (t) => {
  // Fake vitest entry: records its argv and exits with a caller-chosen status or kills itself.
  const fakeVitest = [
    "import fs from 'node:fs';",
    'fs.writeFileSync(process.env.FAKE_VITEST_ARGS_OUT, JSON.stringify(process.argv.slice(2)));',
    'if (process.env.FAKE_VITEST_SIGNAL) process.kill(process.pid, process.env.FAKE_VITEST_SIGNAL);',
    'process.exit(Number(process.env.FAKE_VITEST_EXIT || 0));',
    '',
  ].join('\n');

  function makeRoot() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vitest-shard-runcli-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.mkdirSync(path.join(root, 'node_modules', 'vitest'), { recursive: true });
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, 'node_modules', 'vitest', 'vitest.mjs'), fakeVitest);
    fs.writeFileSync(path.join(root, 'src', 'a.test.ts'), 'export {};');
    fs.writeFileSync(path.join(root, 'src', 'b.test.tsx'), 'export {};');
    return root;
  }

  function run(root, env) {
    const argsOut = path.join(root, 'args.json');
    const keys = ['FAKE_VITEST_ARGS_OUT', 'FAKE_VITEST_EXIT', 'FAKE_VITEST_SIGNAL'];
    const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    process.env.FAKE_VITEST_ARGS_OUT = argsOut;
    for (const key of ['FAKE_VITEST_EXIT', 'FAKE_VITEST_SIGNAL']) {
      if (env[key]) process.env[key] = env[key];
      else delete process.env[key];
    }
    try {
      return { code: runCli(['1/2'], root), args: JSON.parse(fs.readFileSync(argsOut, 'utf8')) };
    } finally {
      for (const key of keys) {
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
      }
    }
  }

  const passingRoot = makeRoot();
  const passing = run(passingRoot, {});
  assert.equal(passing.code, 0, 'vitest exit 0 must propagate as 0');
  assert.deepEqual(
    passing.args,
    ['run', ...getShardFiles(1, 2, passingRoot).files],
    'exactly the planned shard files are passed to vitest',
  );

  assert.equal(
    run(makeRoot(), { FAKE_VITEST_EXIT: '1' }).code,
    1,
    'failing test file must fail the shard',
  );
  assert.equal(
    run(makeRoot(), { FAKE_VITEST_EXIT: '7' }).code,
    7,
    'non-zero exit code is propagated verbatim',
  );
  assert.equal(
    run(makeRoot(), { FAKE_VITEST_SIGNAL: 'SIGTERM' }).code,
    1,
    'a vitest process killed by a signal (null status) must fail the shard',
  );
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

test('assignShards evens out src/components/ test counts when LPT drifts, keeping co-location groups and weight balance', () => {
  // One heavy feature test lands first; pure LPT then stacks the component tests
  // [1, 4] across the two shards (weights 151 vs 169) because it only sees weight.
  const entries = [
    { file: 'src/features/x/heavy.test.tsx', weight: 100 },
    { file: 'src/components/e.test.tsx', weight: 44 },
    { file: 'src/components/d.test.tsx', weight: 43 },
    { file: 'src/components/c.test.tsx', weight: 42 },
    { file: 'src/components/b.test.tsx', weight: 41 },
    { file: 'src/components/a.test.tsx', weight: 40 },
    // Substring pair that must keep moving as one unit.
    { file: 'src/store/selectors.test.ts', weight: 5 },
    { file: 'src/store/selectors.test.tsx', weight: 5 },
  ];
  const componentCount = (bucket) =>
    bucket.files.filter((file) => file.startsWith('src/components/')).length;

  const buckets = assignShards(entries, 2);
  const counts = buckets.map(componentCount);
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, `component counts ${counts}`);
  assert.deepEqual(
    buckets.flatMap((bucket) => bucket.files).sort(),
    entries.map((entry) => entry.file).sort(),
    'every file is still planned exactly once',
  );

  const shardByFile = new Map();
  for (const bucket of buckets)
    for (const file of bucket.files) shardByFile.set(file, bucket.shard);
  assert.equal(
    shardByFile.get('src/store/selectors.test.ts'),
    shardByFile.get('src/store/selectors.test.tsx'),
    'substring pair stays in one shard',
  );

  // Count-neutral repair then moves the pair out of the heavy shard: no shard may end
  // up heavier than an even split plus one component test.
  const totalWeight = entries.reduce((sum, entry) => sum + entry.weight, 0);
  for (const bucket of buckets) {
    assert.ok(
      bucket.totalWeight <= totalWeight / 2 + 44,
      `shard ${bucket.shard} weighs ${bucket.totalWeight} of ${totalWeight}`,
    );
  }
  assert.deepEqual(assignShards(entries, 2), buckets, 'balancing must be deterministic');
});

test('5-shard plan keeps src/components/ tests within one per shard without worsening weight balance', () => {
  const plan = planShards(5, ROOT);
  const counts = plan.map(
    (bucket) => bucket.files.filter((file) => file.startsWith('src/components/')).length,
  );
  assert.ok(
    Math.max(...counts) - Math.min(...counts) <= 1,
    `component counts [${counts}] must be within one of each other`,
  );

  // The heavy suite dominates wall-clock time, so the shard weights stay within a
  // single component test of each other.
  const heaviestComponentTest = Math.max(
    ...plan
      .flatMap((bucket) => bucket.files)
      .filter((file) => file.startsWith('src/components/'))
      .map((file) => estimateTestWeight(file, fs.statSync(path.join(ROOT, file)).size)),
  );
  const weights = plan.map((bucket) => bucket.totalWeight);
  assert.ok(
    Math.max(...weights) - Math.min(...weights) <= heaviestComponentTest,
    `shard weights [${weights}] must stay within one component test (${heaviestComponentTest})`,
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
