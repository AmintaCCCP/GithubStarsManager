const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const {
  classifyScope,
  docsOnly,
  isDesktopPath,
  isDocsPath,
  isServerPath,
  isWorkerPath,
} = require('./ci-scope.cjs');

const SCRIPT = path.join(__dirname, 'ci-scope.cjs');

/** Run a git command in a fixture and fail with useful diagnostics. */
function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout.trim();
}

/** Create a temporary repository with a local commit identity. */
function createRepo(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-scope-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  git(root, ['init', '-q', '-b', 'main']);
  git(root, ['config', 'user.email', 'ci-scope@example.com']);
  git(root, ['config', 'user.name', 'CI Scope Test']);
  return root;
}

/** Commit all fixture changes and return the commit SHA. */
function commit(root, message) {
  git(root, ['add', '-A']);
  git(root, ['commit', '-qm', message]);
  return git(root, ['rev-parse', 'HEAD']);
}

/** Invoke the scope script and return its GITHUB_OUTPUT content. */
function runScope(base, head, root, extraEnv = {}) {
  const output = path.join(root, 'github-output.txt');
  fs.writeFileSync(output, '');
  const env = {
    ...process.env,
    GITHUB_EVENT_NAME: 'pull_request',
    PR_BASE_SHA: base,
    PR_HEAD_SHA: head,
    CI_SCOPE_ROOT: root,
    GITHUB_OUTPUT: output,
    ...extraEnv,
  };
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete env[k];
  }
  const result = spawnSync(process.execPath, [SCRIPT], {
    cwd: path.dirname(SCRIPT),
    encoding: 'utf8',
    env,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return fs.readFileSync(output, 'utf8');
}

/** Parse key=value lines from GITHUB_OUTPUT into an object. */
function parseOutputs(text) {
  const parsed = {};
  for (const line of text.trim().split(/\r?\n/)) {
    if (!line) continue;
    const eq = line.indexOf('=');
    parsed[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return parsed;
}

test('docs-only classification covers Markdown and docs tree', () => {
  assert.equal(isDocsPath('README.md'), true);
  assert.equal(isDocsPath('README_zh.md'), true);
  assert.equal(isDocsPath('docs/adr/0001.md'), true);
  assert.equal(isDocsPath('docs/diagram.png'), true);
  assert.equal(isDocsPath('src/App.tsx'), false);
});

test('docs-only requires at least one file and no code paths', () => {
  assert.equal(docsOnly([]), false);
  assert.equal(docsOnly(['README.md', 'docs/changes.txt']), true);
  assert.equal(docsOnly(['README.md', 'src/App.tsx']), false);
});

test('server, worker, and desktop path matchers classify subprojects accurately', () => {
  assert.equal(isServerPath('server/src/index.ts'), true);
  assert.equal(isServerPath('.github/workflows/ci.yml'), true);
  assert.equal(isServerPath('scripts/ci-scope.cjs'), true);
  assert.equal(isServerPath('src/App.tsx'), false);

  assert.equal(isWorkerPath('cloudflare-worker/src/index.ts'), true);
  assert.equal(isWorkerPath('.github/workflows/ci.yml'), true);
  assert.equal(isWorkerPath('scripts/ci-scope.cjs'), true);
  assert.equal(isWorkerPath('server/src/index.ts'), false);

  assert.equal(isDesktopPath('src/App.tsx'), true);
  assert.equal(isDesktopPath('public/icon.svg'), true);
  assert.equal(isDesktopPath('electron/main.js'), true);
  assert.equal(isDesktopPath('electron-builder.yml'), true);
  assert.equal(isDesktopPath('assets/icon.icns'), true);
  assert.equal(isDesktopPath('scripts/mac/notarize.cjs'), true);
  assert.equal(isDesktopPath('scripts/select-macos-runner.cjs'), true);
  assert.equal(isDesktopPath('.github/workflows/build-desktop.yml'), true);
  assert.equal(isDesktopPath('.github/actions/build-desktop-app/action.yml'), true);
  assert.equal(isDesktopPath('server/src/index.ts'), false);
  assert.equal(isDesktopPath('cloudflare-worker/src/index.ts'), false);
  assert.equal(isDesktopPath('Dockerfile'), false);
  assert.equal(isDesktopPath('scripts/ui-preview/publish.mjs'), false);
});

test('server scope includes shared Electron modules, fixtures, and root package.json', () => {
  for (const filePath of [
    'electron/mcpLocalServer.js',
    'electron/mcpDiscovery.js',
    'electron/repoHealth.js',
    'tests/fixtures/sanitization-vectors.json',
    'package.json',
  ]) {
    assert.equal(isServerPath(filePath), true, filePath);
  }
  assert.equal(isServerPath('src/App.tsx'), false);
  assert.equal(isServerPath('cloudflare-worker/src/index.ts'), false);
  assert.equal(isServerPath('tests/services/logSanitizer.test.ts'), false);
  assert.equal(isServerPath('scripts/ui-preview/publish.mjs'), false);
  assert.equal(isServerPath('package-lock.json'), false);

  assert.deepEqual(classifyScope(['electron/mcpDiscovery.js']), {
    run: true,
    format: true,
    server: true,
    worker: false,
    desktop: true,
  });
  assert.deepEqual(classifyScope(['tests/fixtures/sanitization-vectors.json']), {
    run: true,
    format: true,
    server: true,
    worker: false,
    desktop: false,
  });
  assert.deepEqual(classifyScope(['package.json']), {
    run: true,
    format: true,
    server: true,
    worker: false,
    desktop: true,
  });
});

test('classifyScope handles empty, docs-only, frontend, subproject, docker, and mixed changes', () => {
  assert.deepEqual(classifyScope([]), {
    run: true,
    format: true,
    server: true,
    worker: true,
    desktop: true,
  });
  assert.deepEqual(classifyScope(['README.md', 'docs/ci-and-testing.md']), {
    run: false,
    format: true,
    server: false,
    worker: false,
    desktop: false,
  });
  assert.deepEqual(classifyScope(['src/App.tsx']), {
    run: true,
    format: true,
    server: false,
    worker: false,
    desktop: true,
  });
  assert.deepEqual(classifyScope(['server/src/index.ts']), {
    run: true,
    format: true,
    server: true,
    worker: false,
    desktop: false,
  });
  assert.deepEqual(classifyScope(['cloudflare-worker/src/index.ts']), {
    run: true,
    format: true,
    server: false,
    worker: true,
    desktop: false,
  });
  assert.deepEqual(classifyScope(['Dockerfile', 'scripts/ui-preview/publish.mjs']), {
    run: true,
    format: true,
    server: false,
    worker: false,
    desktop: false,
  });
  assert.deepEqual(classifyScope(['.github/workflows/ci.yml']), {
    run: true,
    format: true,
    server: true,
    worker: true,
    desktop: false,
  });
  assert.deepEqual(classifyScope(['scripts/ci-scope.cjs']), {
    run: true,
    format: true,
    server: true,
    worker: true,
    desktop: true,
  });
  assert.deepEqual(
    classifyScope(['server/src/index.ts', 'cloudflare-worker/src/index.ts', 'src/App.tsx']),
    {
      run: true,
      format: true,
      server: true,
      worker: true,
      desktop: true,
    },
  );
});

test('writes format=true and all other outputs false for a docs-only pull request', (t) => {
  const root = createRepo(t);
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src/App.tsx'), 'export const value = 1;\n');
  const base = commit(root, 'base');
  fs.writeFileSync(path.join(root, 'README.md'), '# Updated docs\n');
  const head = commit(root, 'docs');

  assert.deepEqual(parseOutputs(runScope(base, head, root)), {
    run: 'false',
    format: 'true',
    server: 'false',
    worker: 'false',
    desktop: 'false',
  });
});

test('ignores code added to the base branch after a docs-only PR diverges', (t) => {
  const root = createRepo(t);
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src/App.tsx'), 'export const value = 1;\n');
  commit(root, 'base');

  git(root, ['checkout', '-qb', 'feature']);
  fs.writeFileSync(path.join(root, 'README.md'), '# Updated docs\n');
  const docsHead = commit(root, 'docs');

  git(root, ['checkout', '-q', 'main']);
  fs.writeFileSync(path.join(root, 'src/main-only.ts'), 'export const mainOnly = true;\n');
  const mainHead = commit(root, 'main moves on');

  assert.deepEqual(parseOutputs(runScope(mainHead, docsHead, root)), {
    run: 'false',
    format: 'true',
    server: 'false',
    worker: 'false',
    desktop: 'false',
  });
});

test('writes scoped outputs for frontend, server, worker, and rename-out-of-subproject changes', (t) => {
  const root = createRepo(t);
  fs.mkdirSync(path.join(root, 'src'));
  fs.mkdirSync(path.join(root, 'server'));
  fs.mkdirSync(path.join(root, 'cloudflare-worker'));
  fs.writeFileSync(path.join(root, 'src/App.tsx'), 'export const value = 1;\n');
  fs.writeFileSync(path.join(root, 'server/index.ts'), 'export const server = 1;\n');
  fs.writeFileSync(path.join(root, 'cloudflare-worker/index.ts'), 'export const worker = 1;\n');
  const base = commit(root, 'base');

  fs.writeFileSync(path.join(root, 'src/changed.ts'), 'export const changed = true;\n');
  const frontendHead = commit(root, 'frontend');
  assert.deepEqual(parseOutputs(runScope(base, frontendHead, root)), {
    run: 'true',
    format: 'true',
    server: 'false',
    worker: 'false',
    desktop: 'true',
  });

  fs.mkdirSync(path.join(root, 'docs'));
  git(root, ['mv', 'src/App.tsx', 'docs/App.md']);
  const renameFrontendHead = commit(root, 'rename frontend to docs');
  assert.deepEqual(parseOutputs(runScope(frontendHead, renameFrontendHead, root)), {
    run: 'true',
    format: 'true',
    server: 'false',
    worker: 'false',
    desktop: 'true',
  });

  git(root, ['mv', 'server/index.ts', 'docs/server-index.md']);
  const renameServerHead = commit(root, 'rename server to docs');
  assert.deepEqual(parseOutputs(runScope(renameFrontendHead, renameServerHead, root)), {
    run: 'true',
    format: 'true',
    server: 'true',
    worker: 'false',
    desktop: 'false',
  });

  git(root, ['mv', 'cloudflare-worker/index.ts', 'docs/worker-index.md']);
  const renameWorkerHead = commit(root, 'rename worker to docs');
  assert.deepEqual(parseOutputs(runScope(renameServerHead, renameWorkerHead, root)), {
    run: 'true',
    format: 'true',
    server: 'false',
    worker: 'true',
    desktop: 'false',
  });
});

test('defaults all outputs to true on non-PR, missing base SHA, or git diff errors', (t) => {
  const root = createRepo(t);
  fs.writeFileSync(path.join(root, 'README.md'), '# Base\n');
  const base = commit(root, 'base');

  const expectedAllTrue = {
    run: 'true',
    format: 'true',
    server: 'true',
    worker: 'true',
    desktop: 'true',
  };

  assert.deepEqual(
    parseOutputs(runScope(base, base, root, { GITHUB_EVENT_NAME: 'push' })),
    expectedAllTrue,
  );
  assert.deepEqual(
    parseOutputs(runScope(undefined, base, root, { PR_BASE_SHA: undefined })),
    expectedAllTrue,
  );
  assert.deepEqual(
    parseOutputs(runScope('0000000000000000000000000000000000000000', base, root)),
    expectedAllTrue,
  );
});

test('ci.yml wires format gate, safe fetch-depth, 5-shard Vitest, and standalone node_tests', () => {
  const ciWorkflowPath = path.join(__dirname, '..', '.github', 'workflows', 'ci.yml');
  const ciYml = fs.readFileSync(ciWorkflowPath, 'utf8');

  // Guard against GitHub Actions falsy-0 expression bug (`&& 0 || 1` always evaluates to 1).
  assert.doesNotMatch(ciYml, /fetch-depth:\s*\$\{\{[^}]*&&\s*0\s*\|\|\s*1/);
  assert.match(
    ciYml,
    /fetch-depth:\s*\$\{\{\s*(?:github\.event_name != 'pull_request' && 1 \|\| 0|github\.event_name == 'pull_request' && '0' \|\| '1')\s*\}\}/,
  );

  // CI scope exposes format with fallback, skips checkout on non-PR events, and uses blobless sparse checkout.
  assert.match(ciYml, /format:\s*\$\{\{\s*steps\.scope\.outputs\.format \|\| 'true'\s*\}\}/);
  assert.match(ciYml, /if:\s*github\.event_name == 'pull_request'/);
  assert.match(
    ciYml,
    /changes:[\s\S]*?persist-credentials:\s*false[\s\S]*?fetch-depth:\s*0[\s\S]*?filter:\s*'blob:none'[\s\S]*?sparse-checkout:\s*scripts\/ci-scope\.cjs[\s\S]*?sparse-checkout-cone-mode:\s*false/,
  );

  // Quality gates runs on either full run or docs-only format check.
  assert.match(
    ciYml,
    /quality:\s*\n\s*name:\s*Quality gates\s*\n\s*needs:\s*changes\s*\n\s*if:\s*needs\.changes\.outputs\.run == 'true' \|\| needs\.changes\.outputs\.format == 'true'/,
  );

  // Prettier and ESLint use explicit cache locations, and ESLint uses content-based cache strategy with an isolated key prefix.
  assert.match(ciYml, /prettier --check --cache --cache-location node_modules\/\.cache\/prettier/);
  assert.match(
    ciYml,
    /name:\s*Cache ESLint[\s\S]*?key:\s*eslint-content-\$\{\{ runner\.os \}\}-\$\{\{ hashFiles\('eslint\.config\.\*', 'package-lock\.json'\) \}\}-\$\{\{ github\.sha \}\}[\s\S]*?restore-keys:\s*\|\r?\n\s+eslint-content-\$\{\{ runner\.os \}\}-\$\{\{ hashFiles\('eslint\.config\.\*', 'package-lock\.json'\) \}\}-/,
  );
  assert.match(
    ciYml,
    /eslint --max-warnings=0 --cache --cache-strategy content --cache-location node_modules\/\.cache\/eslint\/\.eslintcache/,
  );

  // Vitest runs across 5 balanced shards and node_tests is a dedicated parallel job.
  assert.match(ciYml, /name:\s*Tests \(\$\{\{ matrix\.shard \}\}\/5\)/);
  assert.match(ciYml, /shard:\s*\[1,\s*2,\s*3,\s*4,\s*5\]/);
  assert.match(ciYml, /node scripts\/run-vitest-shard\.cjs \$\{\{ matrix\.shard \}\}\/5/);
  assert.match(
    ciYml,
    /node_tests:\s*\n\s*name:\s*Node tests\s*\n\s*needs:\s*changes\s*\n\s*if:\s*needs\.changes\.outputs\.run == 'true'/,
  );
});
