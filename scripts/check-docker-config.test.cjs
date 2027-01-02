const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

const DOCKERFILES = ['Dockerfile', 'Dockerfile.fullstack', 'server/Dockerfile'];

test('all Dockerfiles declare syntax=docker/dockerfile:1, use pinned Node 26 multi-arch digests, and mount BuildKit npm caches', () => {
  for (const relPath of DOCKERFILES) {
    const content = readRepoFile(relPath);
    const lines = content.split(/\r?\n/);

    assert.equal(
      lines[0],
      '# syntax=docker/dockerfile:1',
      `${relPath} must start with # syntax=docker/dockerfile:1`,
    );

    assert.doesNotMatch(content, /node:22/, `${relPath} must not reference legacy node:22 images`);

    assert.doesNotMatch(content, /node:24/, `${relPath} must not reference legacy node:24 images`);

    const fromLines = lines.filter((line) => /^FROM\s+/i.test(line));
    assert.ok(fromLines.length > 0, `${relPath} must contain FROM stages`);

    for (const line of fromLines) {
      if (/\bnode:/.test(line)) {
        assert.match(
          line,
          /\bnode:26\.\d+\.\d+-alpine@sha256:[a-f0-9]{64}\b/,
          `${relPath} Node stage must pin an explicit Node 26 alpine version and sha256 digest: ${line}`,
        );
      } else if (/\bnginx:/.test(line)) {
        assert.match(
          line,
          /\bnginx:\d+\.\d+\.\d+-alpine@sha256:[a-f0-9]{64}\b/,
          `${relPath} nginx stage must pin an explicit version and sha256 digest: ${line}`,
        );
      }
    }

    const npmCiLines = lines.filter((line) => /^RUN\s+.*\bnpm\s+ci\b/.test(line));
    assert.ok(npmCiLines.length > 0, `${relPath} must contain at least one RUN npm ci step`);
    for (const line of npmCiLines) {
      assert.match(
        line,
        /^RUN\s+--mount=type=cache,target=\/root\/\.npm\s+npm\s+ci\b/,
        `${relPath} npm ci step must use BuildKit npm cache mount: ${line}`,
      );
    }
  }
});

test('frontend build stages preserve --platform=$BUILDPLATFORM and skip Electron and ONNX CUDA downloads', () => {
  const frontendDockerfile = readRepoFile('Dockerfile');
  assert.match(
    frontendDockerfile,
    /^FROM --platform=\$BUILDPLATFORM node:26\.\d+\.\d+-alpine@sha256:[a-f0-9]{64} AS build$/m,
  );
  assert.match(
    frontendDockerfile,
    /\bELECTRON_SKIP_BINARY_DOWNLOAD=1\b/,
    'Dockerfile frontend build stage must set ELECTRON_SKIP_BINARY_DOWNLOAD=1',
  );
  assert.match(
    frontendDockerfile,
    /\bONNXRUNTIME_NODE_INSTALL=skip\b/,
    'Dockerfile frontend build stage must set ONNXRUNTIME_NODE_INSTALL=skip',
  );

  const fullstackDockerfile = readRepoFile('Dockerfile.fullstack');
  assert.match(
    fullstackDockerfile,
    /^FROM --platform=\$BUILDPLATFORM node:26\.\d+\.\d+-alpine@sha256:[a-f0-9]{64} AS frontend-build$/m,
  );
  const fullstackFrontendStage = fullstackDockerfile.match(
    /^FROM .* AS frontend-build\r?\n([\s\S]*?)^FROM /m,
  );
  assert.ok(fullstackFrontendStage, 'Dockerfile.fullstack must have a frontend-build stage');
  assert.match(
    fullstackFrontendStage[1],
    /\bELECTRON_SKIP_BINARY_DOWNLOAD=1\b/,
    'Dockerfile.fullstack frontend-build stage must set ELECTRON_SKIP_BINARY_DOWNLOAD=1',
  );
  assert.match(
    fullstackFrontendStage[1],
    /\bONNXRUNTIME_NODE_INSTALL=skip\b/,
    'Dockerfile.fullstack frontend-build stage must set ONNXRUNTIME_NODE_INSTALL=skip',
  );
});

test('server/package.json declares Node 26 engines constraint', () => {
  const pkg = JSON.parse(readRepoFile('server/package.json'));
  assert.deepEqual(pkg.engines, { node: '>=26 <27' });
});

test('.github/dependabot.yml includes weekly docker rules for / and /server with node major-version ignore', () => {
  const dependabot = readRepoFile('.github/dependabot.yml').replace(/\r\n/g, '\n');
  for (const dir of ['/', '/server']) {
    const expectedBlock = [
      '- package-ecosystem: "docker"',
      `    directory: "${dir}"`,
      '    schedule:',
      '      interval: "weekly"',
      '    open-pull-requests-limit: 3',
      '    groups:',
      '      minor-and-patch:',
      '        update-types:',
      '          - "minor"',
      '          - "patch"',
      '    ignore:',
      '      - dependency-name: "node"',
      '        update-types:',
      '          - "version-update:semver-major"',
    ].join('\n');
    assert.ok(
      dependabot.includes(expectedBlock),
      `.github/dependabot.yml must configure weekly docker updates with minor-and-patch grouping and node semver-major ignore for ${dir}`,
    );
  }
});

test('docker-publish-fullstack.yml includes all required frontend config paths and omits obsolete tailwind.config.js', () => {
  const workflow = readRepoFile('.github/workflows/docker-publish-fullstack.yml');
  const requiredPaths = [
    'index.html',
    'tsconfig.json',
    'tsconfig.app.json',
    'tsconfig.node.json',
    'postcss.config.js',
    'scripts/check-bundle-size.cjs',
  ];

  const pushMatch = workflow.match(/^ {2}push:\r?\n([\s\S]*?)^ {2}pull_request:/m);
  const prMatch = workflow.match(/^ {2}pull_request:\r?\n([\s\S]*?)^ {2}workflow_dispatch:/m);
  assert.ok(pushMatch, 'docker-publish-fullstack.yml must define on.push');
  assert.ok(prMatch, 'docker-publish-fullstack.yml must define on.pull_request');

  for (const p of requiredPaths) {
    assert.ok(
      pushMatch[1].includes(`- '${p}'`),
      `docker-publish-fullstack.yml on.push.paths must include ${p}`,
    );
    assert.ok(
      prMatch[1].includes(`- '${p}'`),
      `docker-publish-fullstack.yml on.pull_request.paths must include ${p}`,
    );
  }

  assert.doesNotMatch(
    pushMatch[1],
    /tailwind\.config\.js/,
    'docker-publish-fullstack.yml on.push.paths must not include obsolete tailwind.config.js',
  );
  assert.doesNotMatch(
    prMatch[1],
    /tailwind\.config\.js/,
    'docker-publish-fullstack.yml on.pull_request.paths must not include obsolete tailwind.config.js',
  );
});

test('all Docker publish workflows declare top-level permissions: {}, path filters, least-privilege jobs, and shared attest-and-promote action', () => {
  const workflows = [
    {
      file: '.github/workflows/docker-publish.yml',
      publishJob: 'build-and-push',
      hasLegacyAlias: true,
    },
    {
      file: '.github/workflows/docker-publish-frontend.yml',
      publishJob: 'build-and-push',
      hasLegacyAlias: false,
    },
    {
      file: '.github/workflows/docker-publish-fullstack.yml',
      publishJob: 'publish',
      hasLegacyAlias: false,
    },
  ];

  for (const { file, publishJob, hasLegacyAlias } of workflows) {
    const content = readRepoFile(file);

    // Top-level permissions must be explicitly locked down to {}
    assert.match(
      content,
      /^permissions:\s*\{\}\r?$/m,
      `${file} must declare top-level permissions: {}`,
    );

    // Push trigger has both tags: ['v*'] and paths filter, and both push & pull_request include eligibility script and composite action
    const pushBlock = content.match(/^ {2}push:\r?\n([\s\S]*?)^ {2}pull_request:/m);
    const prBlock = content.match(/^ {2}pull_request:\r?\n([\s\S]*?)^ {2}workflow_dispatch:/m);
    assert.ok(pushBlock, `${file} must have on.push block`);
    assert.ok(prBlock, `${file} must have on.pull_request block`);
    assert.match(pushBlock[1], /^\s+tags:\s*\['v\*'\]/m, `${file} on.push must keep v* tags`);
    assert.match(pushBlock[1], /^\s+paths:/m, `${file} on.push must include paths filter`);
    for (const requiredPath of [
      'scripts/check-docker-latest-eligibility.cjs',
      '.github/actions/docker-attest-and-promote/**',
    ]) {
      assert.ok(
        pushBlock[1].includes(`- '${requiredPath}'`),
        `${file} on.push.paths must include ${requiredPath}`,
      );
      assert.ok(
        prBlock[1].includes(`- '${requiredPath}'`),
        `${file} on.pull_request.paths must include ${requiredPath}`,
      );
    }

    // Validate job keeps permissions at contents: read only
    const validateBlock = content.match(
      new RegExp(`^  validate:\\r?\\n([\\s\\S]*?)^  ${publishJob}:`, 'm'),
    );
    assert.ok(validateBlock, `${file} must have validate job before ${publishJob}`);
    assert.match(
      validateBlock[1],
      /^ {4}permissions:\r?\n {6}contents: read\r?$/m,
      `${file} validate job must declare contents: read`,
    );
    assert.doesNotMatch(
      validateBlock[1],
      /id-token:|attestations:|packages:\s*write/,
      `${file} validate job must not elevate permissions`,
    );

    // Publish job grants id-token: write and attestations: write and delegates to shared composite action
    const publishBlock = content.slice(content.indexOf(`  ${publishJob}:`));
    assert.match(
      publishBlock,
      /^ {6}id-token: write$/m,
      `${file} ${publishJob} job must grant id-token: write`,
    );
    assert.match(
      publishBlock,
      /^ {6}attestations: write$/m,
      `${file} ${publishJob} job must grant attestations: write`,
    );
    assert.match(
      publishBlock,
      /uses:\s*\.\/\.github\/actions\/docker-attest-and-promote/,
      `${file} ${publishJob} job must call ./.github/actions/docker-attest-and-promote`,
    );
    assert.ok(
      publishBlock.includes(`workflow: ${file}`),
      `${file} ${publishJob} job must pass workflow: ${file} to docker-attest-and-promote`,
    );
    assert.match(
      publishBlock,
      /digest:\s*\$\{\{\s*steps\.build\.outputs\.digest\s*\}\}/,
      `${file} ${publishJob} job must pass steps.build.outputs.digest to docker-attest-and-promote`,
    );

    if (hasLegacyAlias) {
      assert.match(
        publishBlock,
        /legacy-image-name:\s*\$\{\{\s*env\.LEGACY_IMAGE_NAME\s*\}\}/,
        `${file} ${publishJob} job must pass legacy-image-name`,
      );
    }
  }
});

test('.github/actions/docker-attest-and-promote/action.yml enforces SHA-pinned attestation retries, eligibility check, and imagetools retries', () => {
  const action = readRepoFile('.github/actions/docker-attest-and-promote/action.yml');

  assert.match(action, /^ {2}using:\s*composite$/m, 'action.yml must be a composite action');

  // Primary and legacy attestations each have 3 SHA-pinned attempts with push-to-registry: true
  const pinnedAttestMatches = [
    ...action.matchAll(
      /uses: actions\/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8 # v4\.2\.2\r?\n\s+with:\r?\n\s+subject-name: \$\{\{ steps\.subject\.outputs\.\w+ \}\}\r?\n\s+subject-digest: \$\{\{ inputs\.digest \}\}\r?\n\s+push-to-registry: true/g,
    ),
  ];
  assert.equal(
    pinnedAttestMatches.length,
    6,
    'action.yml must have 6 SHA-pinned attest-build-provenance steps (3 primary + 3 legacy attempts)',
  );

  // Attempts 1 and 2 ignore errors to trigger bounded retry; attempt 3 fails hard
  for (const prefix of ['attest-primary', 'attest-legacy']) {
    assert.match(
      action,
      new RegExp(
        `id:\\s*${prefix}-1\\r?\\n(?:\\s+if:[^\\n]+\\r?\\n)?\\s+continue-on-error:\\s*true`,
      ),
      `${prefix}-1 must set continue-on-error: true`,
    );
    assert.match(
      action,
      new RegExp(
        `id:\\s*${prefix}-2\\r?\\n\\s+if:[^\\n]*steps\\.${prefix}-1\\.outcome == 'failure'[^\\n]*\\r?\\n\\s+continue-on-error:\\s*true`,
      ),
      `${prefix}-2 must run on attempt 1 failure with continue-on-error: true`,
    );
    const attempt3Match = action.match(
      new RegExp(
        `id:\\s*${prefix}-3\\r?\\n([\\s\\S]*?)uses:\\s*actions\\/attest-build-provenance@`,
      ),
    );
    assert.ok(attempt3Match, `${prefix}-3 must exist`);
    assert.match(
      attempt3Match[1],
      new RegExp(
        `steps\\.${prefix}-1\\.outcome == 'failure' && steps\\.${prefix}-2\\.outcome == 'failure'`,
      ),
      `${prefix}-3 must run only after attempts 1 and 2 fail`,
    );
    assert.doesNotMatch(
      attempt3Match[1],
      /continue-on-error:\s*true/,
      `${prefix}-3 must NOT set continue-on-error: true so permanent failures abort promotion`,
    );
    // Inspect the whole step (not only the lines before `uses:`) so a
    // continue-on-error placed after the `with:` block is still rejected.
    const attempt3Id = action.indexOf(`id: ${prefix}-3`);
    const attempt3Start = action.lastIndexOf('\n    - name:', attempt3Id);
    const attempt3Next = action.indexOf('\n    - name:', attempt3Id);
    const attempt3Step = action.slice(
      attempt3Start,
      attempt3Next === -1 ? undefined : attempt3Next,
    );
    assert.doesNotMatch(
      attempt3Step,
      /continue-on-error/,
      `${prefix}-3 must not set continue-on-error anywhere in the step`,
    );
  }

  // Promotion delegates to check-docker-latest-eligibility.cjs and retries docker buildx imagetools create
  assert.match(
    action,
    /if:\s*inputs\.git-ref == 'refs\/heads\/main'/,
    'action.yml must restrict :latest promotion to refs/heads/main',
  );
  assert.match(
    action,
    /node scripts\/check-docker-latest-eligibility\.cjs --workflow "\$WORKFLOW_PATH"/,
    'action.yml must call scripts/check-docker-latest-eligibility.cjs with --workflow "$WORKFLOW_PATH"',
  );
  assert.match(
    action,
    /while \[ "\$attempt" -le "\$max_attempts" \]; do[\s\S]*?docker buildx imagetools create/,
    'action.yml must retry docker buildx imagetools create in a bounded loop',
  );
  assert.match(
    action,
    /^\s*max_attempts=3\r?$/m,
    'action.yml must bound docker buildx imagetools create to 3 attempts',
  );
  assert.match(
    action,
    /echo "::error::Failed to promote :latest after \$\{max_attempts\} attempts"\r?\n\s+exit 1/,
    'action.yml must fail the job after the final imagetools attempt instead of exiting 0 under set -e',
  );
});

test('docker-compose manifests omit deprecated top-level version and declare services', () => {
  for (const relPath of ['docker-compose.yml', 'docker-compose.fullstack.yml']) {
    const content = readRepoFile(relPath);
    assert.doesNotMatch(
      content,
      /^version\s*:/m,
      `${relPath} must not declare the deprecated top-level version attribute`,
    );
    assert.match(content, /^services\s*:/m, `${relPath} must declare a top-level services section`);
  }
});
