const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8').replace(/\r\n/g, '\n');
}

const TOP_LEVEL_ENV_WORKFLOWS = [
  '.github/workflows/ci.yml',
  '.github/workflows/ui-preview-build.yml',
  '.github/workflows/ui-preview.yml',
];

test('Linux CI and UI preview workflows declare ONNXRUNTIME_NODE_INSTALL=skip in top-level env', () => {
  for (const relPath of TOP_LEVEL_ENV_WORKFLOWS) {
    const content = readRepoFile(relPath);
    const topEnvMatch = content.match(/^env:\n([\s\S]*?)^jobs:/m);
    assert.ok(topEnvMatch, `${relPath} must define a top-level env block before jobs`);

    assert.match(
      topEnvMatch[1],
      /^ {2}ELECTRON_SKIP_BINARY_DOWNLOAD:\s*['"]?1['"]?\s*$/m,
      `${relPath} top-level env must keep ELECTRON_SKIP_BINARY_DOWNLOAD: '1'`,
    );
    assert.match(
      topEnvMatch[1],
      /^ {2}ONNXRUNTIME_NODE_INSTALL:\s*['"]?skip['"]?\s*$/m,
      `${relPath} top-level env must declare ONNXRUNTIME_NODE_INSTALL: 'skip'`,
    );
  }
});

test('build-desktop.yml web job declares ONNXRUNTIME_NODE_INSTALL=skip alongside ELECTRON_SKIP_BINARY_DOWNLOAD=1', () => {
  const content = readRepoFile('.github/workflows/build-desktop.yml');
  const webJobMatch = content.match(/^ {2}web:\n([\s\S]*?)^ {2}build:/m);
  assert.ok(webJobMatch, '.github/workflows/build-desktop.yml must define a web job before build');

  const webEnvMatch = webJobMatch[1].match(/^ {4}env:\n([\s\S]*?)^ {4}steps:/m);
  assert.ok(webEnvMatch, 'build-desktop.yml web job must define an env block before steps');

  assert.match(
    webEnvMatch[1],
    /^ {6}ELECTRON_SKIP_BINARY_DOWNLOAD:\s*['"]?1['"]?\s*$/m,
    "build-desktop.yml web job env must keep ELECTRON_SKIP_BINARY_DOWNLOAD: '1'",
  );
  assert.match(
    webEnvMatch[1],
    /^ {6}ONNXRUNTIME_NODE_INSTALL:\s*['"]?skip['"]?\s*$/m,
    "build-desktop.yml web job env must declare ONNXRUNTIME_NODE_INSTALL: 'skip'",
  );
});

test('build-desktop-app composite action skips ONNX CUDA download during Install dependencies', () => {
  const content = readRepoFile('.github/actions/build-desktop-app/action.yml');
  const installStepMatch = content.match(
    /^ {4}- name: Install dependencies\n([\s\S]*?)^ {4}- name:/m,
  );
  assert.ok(
    installStepMatch,
    '.github/actions/build-desktop-app/action.yml must define an Install dependencies step',
  );

  assert.match(
    installStepMatch[1],
    /^ {6}env:\n(?: {8}#.*\n)* {8}ONNXRUNTIME_NODE_INSTALL:\s*['"]?skip['"]?\s*$/m,
    "build-desktop-app Install dependencies step must declare ONNXRUNTIME_NODE_INSTALL: 'skip' in env",
  );
  assert.match(
    installStepMatch[1],
    /^ {6}run:\s*npm ci --no-audit --no-fund\s*$/m,
    'build-desktop-app Install dependencies step must run npm ci --no-audit --no-fund',
  );
});

test('frontend Dockerfiles declare ONNXRUNTIME_NODE_INSTALL=skip before npm ci', () => {
  const targets = [
    { relPath: 'Dockerfile', stagePattern: /^FROM .* AS build\n([\s\S]*?)^FROM /m },
    {
      relPath: 'Dockerfile.fullstack',
      stagePattern: /^FROM .* AS frontend-build\n([\s\S]*?)^FROM /m,
    },
  ];

  for (const { relPath, stagePattern } of targets) {
    const content = readRepoFile(relPath);
    const stageMatch = content.match(stagePattern);
    assert.ok(stageMatch, `${relPath} must contain a frontend build stage`);

    const stage = stageMatch[1];
    const envIndex = stage.indexOf('ONNXRUNTIME_NODE_INSTALL=skip');
    const npmCiIndex = stage.search(/^RUN\s+--mount=type=cache,target=\/root\/\.npm\s+npm\s+ci\b/m);
    assert.ok(
      envIndex !== -1,
      `${relPath} frontend build stage must declare ONNXRUNTIME_NODE_INSTALL=skip`,
    );
    assert.ok(npmCiIndex !== -1, `${relPath} frontend build stage must run npm ci`);
    assert.ok(
      envIndex < npmCiIndex,
      `${relPath} must declare ONNXRUNTIME_NODE_INSTALL=skip before RUN npm ci`,
    );
  }
});
