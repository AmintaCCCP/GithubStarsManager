const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');

const EXPECTED_COVERED_FILES = [
  'electron/mcpStdioBridge.cjs',
  'examples/plugins/markdown-exporter/worker.js',
  'examples/plugins/obsidian-exporter/worker.js',
  'examples/plugins/smart-release-recommender/worker.js',
  'examples/plugins/repo-custom-fields/ui/index.js',
  'examples/plugins/repo-custom-fields/ui/model.js',
  'examples/plugins/repo-info-card/ui/index.js',
  'examples/plugins/repo-insights/ui/index.js',
];

const EXPECTED_IGNORED_FILES = ['examples/plugins/repo-insights/ui/chart.umd.js'];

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

test('all tracked JS/TS/CJS/MJS files are matched by eslint.config.js or explicitly listed in globalIgnores', async () => {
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
    if (!computed || !computed.rules || Object.keys(computed.rules).length === 0) {
      unlintedFiles.push(relPath);
    }
  }

  assert.deepEqual(
    unlintedFiles,
    [],
    `The following tracked JS/TS files are neither linted by eslint.config.js nor explicitly listed in globalIgnores:\n${unlintedFiles.join('\n')}`,
  );
});

test('electron/mcpStdioBridge.cjs and all 7 built-in plugin scripts are actively linted, while chart.umd.js is ignored', async () => {
  const { ESLint } = await import('eslint');
  const eslint = new ESLint({ cwd: ROOT });

  for (const relPath of EXPECTED_COVERED_FILES) {
    const ignored = await eslint.isPathIgnored(relPath);
    assert.equal(ignored, false, `${relPath} must not be ignored by ESLint`);

    const computed = await eslint.calculateConfigForFile(relPath);
    assert.ok(
      computed && computed.rules && Object.keys(computed.rules).length > 0,
      `${relPath} must resolve an active ESLint configuration with rules`,
    );
  }

  for (const relPath of EXPECTED_IGNORED_FILES) {
    const ignored = await eslint.isPathIgnored(relPath);
    assert.equal(ignored, true, `${relPath} must be explicitly ignored by ESLint`);
  }
});
