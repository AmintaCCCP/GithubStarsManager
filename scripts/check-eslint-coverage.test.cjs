const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');

const EXPECTED_COVERED_FILES = [
  'electron/mcpStdioBridge.cjs',
  'electron/onnxWorker.mjs',
  'examples/plugins/markdown-exporter/worker.js',
  'examples/plugins/obsidian-exporter/worker.js',
  'examples/plugins/smart-release-recommender/worker.js',
  'examples/plugins/repo-custom-fields/ui/index.js',
  'examples/plugins/repo-custom-fields/ui/model.js',
  'examples/plugins/repo-info-card/ui/index.js',
  'examples/plugins/repo-insights/ui/index.js',
];

const EXPECTED_IGNORED_FILES = ['examples/plugins/repo-insights/ui/chart.umd.js'];

function normalizeRuleSeverity(ruleEntry) {
  const raw = Array.isArray(ruleEntry) ? ruleEntry[0] : ruleEntry;
  if (raw === 1 || raw === 'warn') return 1;
  if (raw === 2 || raw === 'error') return 2;
  return 0;
}

function countActiveRules(computed) {
  if (!computed || !computed.rules || typeof computed.rules !== 'object') {
    return 0;
  }
  let count = 0;
  for (const ruleEntry of Object.values(computed.rules)) {
    if (normalizeRuleSeverity(ruleEntry) > 0) {
      count += 1;
    }
  }
  return count;
}

function listTrackedJsTsFiles() {
  const output = execFileSync(
    'git',
    ['ls-files', '-z', '--', '*.ts', '*.tsx', '*.js', '*.jsx', '*.mjs', '*.cjs'],
    { cwd: ROOT, encoding: 'utf8' },
  );
  return output.split('\0').filter(Boolean).sort();
}

function collectGlobalIgnores(flatConfig) {
  const ignores = [];
  for (const entry of flatConfig) {
    if (!entry || typeof entry !== 'object') continue;
    if (Array.isArray(entry.ignores) && !entry.files) {
      ignores.push(...entry.ignores);
    }
  }
  return ignores;
}

function matchesGlobalIgnore(filePath, globalIgnorePatterns) {
  return globalIgnorePatterns.some((pattern) => {
    const normalized = pattern.replace(/\/+$/, '');
    if (filePath === normalized) return true;
    if (filePath.startsWith(`${normalized}/`)) return true;
    return false;
  });
}

test('countActiveRules ignores off/0 rules (such as prettier-only configs) and counts active warn/error rules', () => {
  assert.equal(countActiveRules(null), 0);
  assert.equal(countActiveRules(undefined), 0);
  assert.equal(countActiveRules({}), 0);
  assert.equal(
    countActiveRules({
      rules: {
        curly: [0],
        semi: 'off',
        'arrow-body-style': 0,
        'no-tabs': ['off', { allowIndentationTabs: true }],
      },
    }),
    0,
    'Config with only off/0 rules must report 0 active rules',
  );
  assert.equal(
    countActiveRules({
      rules: {
        curly: [0],
        'no-unused-vars': [2, { argsIgnorePattern: '^_' }],
        'no-console': 'warn',
        eqeqeq: 1,
        'no-undef': 'error',
        semi: 'off',
      },
    }),
    4,
    'Config with warn/error rules (scalar or array) must count only active rules',
  );
});

test('all tracked JS/TS/CJS/MJS files have active rules in eslint.config.js or are explicitly listed in globalIgnores', async () => {
  const { ESLint } = await import('eslint');
  const configMod = await import(pathToFileURL(path.join(ROOT, 'eslint.config.js')).href);
  const flatConfig = configMod.default;
  const globalIgnorePatterns = collectGlobalIgnores(flatConfig);

  assert.ok(
    globalIgnorePatterns.includes('examples/plugins/repo-insights/ui/chart.umd.js'),
    'eslint.config.js globalIgnores must explicitly ignore examples/plugins/repo-insights/ui/chart.umd.js',
  );

  const eslint = new ESLint({ cwd: ROOT });
  const trackedFiles = listTrackedJsTsFiles();
  assert.ok(trackedFiles.length > 0, 'Expected tracked JS/TS files in repository');

  const unlintedFiles = [];
  for (const relPath of trackedFiles) {
    const ignored = await eslint.isPathIgnored(relPath);
    if (ignored) {
      if (!matchesGlobalIgnore(relPath, globalIgnorePatterns)) {
        unlintedFiles.push(relPath);
      }
      continue;
    }

    const computed = await eslint.calculateConfigForFile(relPath);
    if (countActiveRules(computed) === 0) {
      unlintedFiles.push(relPath);
    }
  }

  assert.deepEqual(
    unlintedFiles,
    [],
    `The following tracked JS/TS files have no active ESLint rules (severity > 0) and are not explicitly listed in globalIgnores:\n${unlintedFiles.join('\n')}`,
  );
});

test('electron/mcpStdioBridge.cjs, electron/onnxWorker.mjs, and all 7 built-in plugin scripts are actively linted, while chart.umd.js is ignored', async () => {
  const { ESLint } = await import('eslint');
  const eslint = new ESLint({ cwd: ROOT });

  for (const relPath of EXPECTED_COVERED_FILES) {
    const ignored = await eslint.isPathIgnored(relPath);
    assert.equal(ignored, false, `${relPath} must not be ignored by ESLint`);

    const computed = await eslint.calculateConfigForFile(relPath);
    assert.ok(
      countActiveRules(computed) > 0,
      `${relPath} must resolve at least one active ESLint rule (severity > 0)`,
    );
  }

  for (const relPath of EXPECTED_IGNORED_FILES) {
    const ignored = await eslint.isPathIgnored(relPath);
    assert.equal(ignored, true, `${relPath} must be explicitly ignored by ESLint`);
  }
});
