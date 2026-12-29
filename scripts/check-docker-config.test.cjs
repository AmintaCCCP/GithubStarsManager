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

test('frontend build stages preserve --platform=$BUILDPLATFORM', () => {
  const frontendDockerfile = readRepoFile('Dockerfile');
  assert.match(
    frontendDockerfile,
    /^FROM --platform=\$BUILDPLATFORM node:26\.\d+\.\d+-alpine@sha256:[a-f0-9]{64} AS build$/m,
  );

  const fullstackDockerfile = readRepoFile('Dockerfile.fullstack');
  assert.match(
    fullstackDockerfile,
    /^FROM --platform=\$BUILDPLATFORM node:26\.\d+\.\d+-alpine@sha256:[a-f0-9]{64} AS frontend-build$/m,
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

test('docker-publish-fullstack.yml includes all required frontend config paths on pull_request and push', () => {
  const workflow = readRepoFile('.github/workflows/docker-publish-fullstack.yml');
  const requiredPaths = [
    'index.html',
    'tsconfig.json',
    'tsconfig.app.json',
    'tsconfig.node.json',
    'postcss.config.js',
    'tailwind.config.js',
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
});

test('all Docker publish workflows have push path filters, least-privilege validate jobs, and SHA-pinned provenance attestations', () => {
  const workflows = [
    {
      file: '.github/workflows/docker-publish.yml',
      publishJob: 'build-and-push',
      expectedAttestations: 2,
    },
    {
      file: '.github/workflows/docker-publish-frontend.yml',
      publishJob: 'build-and-push',
      expectedAttestations: 1,
    },
    {
      file: '.github/workflows/docker-publish-fullstack.yml',
      publishJob: 'publish',
      expectedAttestations: 1,
    },
  ];

  for (const { file, publishJob, expectedAttestations } of workflows) {
    const content = readRepoFile(file);

    // Push trigger has both tags: ['v*'] and paths filter, and both push & pull_request include the latest eligibility script
    const pushBlock = content.match(/^ {2}push:\r?\n([\s\S]*?)^ {2}pull_request:/m);
    const prBlock = content.match(/^ {2}pull_request:\r?\n([\s\S]*?)^ {2}workflow_dispatch:/m);
    assert.ok(pushBlock, `${file} must have on.push block`);
    assert.ok(prBlock, `${file} must have on.pull_request block`);
    assert.match(pushBlock[1], /^\s+tags:\s*\['v\*'\]/m, `${file} on.push must keep v* tags`);
    assert.match(pushBlock[1], /^\s+paths:/m, `${file} on.push must include paths filter`);
    assert.ok(
      pushBlock[1].includes("- 'scripts/check-docker-latest-eligibility.cjs'"),
      `${file} on.push.paths must include scripts/check-docker-latest-eligibility.cjs`,
    );
    assert.ok(
      prBlock[1].includes("- 'scripts/check-docker-latest-eligibility.cjs'"),
      `${file} on.pull_request.paths must include scripts/check-docker-latest-eligibility.cjs`,
    );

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

    // Publish job grants id-token: write and attestations: write and runs SHA-pinned attest-build-provenance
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

    const attestSteps = [
      ...publishBlock.matchAll(
        /uses: actions\/attest-build-provenance@[a-f0-9]{40} # v\d+\.\d+\.\d+\r?\n\s+with:\r?\n\s+subject-name: \$\{\{ steps\.subject\.outputs\.\w+ \}\}\r?\n\s+subject-digest: \$\{\{ steps\.build\.outputs\.digest \}\}\r?\n\s+push-to-registry: true/g,
      ),
    ];
    assert.equal(
      attestSteps.length,
      expectedAttestations,
      `${file} must have ${expectedAttestations} SHA-pinned actions/attest-build-provenance step(s)`,
    );

    // Move latest step delegates path-aware eligibility to the shared script
    const moveLatestIndex = publishBlock.indexOf('- name: Move latest');
    assert.ok(moveLatestIndex !== -1, `${file} ${publishJob} job must have Move latest step`);
    const moveLatestBlock = publishBlock.slice(moveLatestIndex);
    assert.ok(
      moveLatestBlock.includes(
        `node scripts/check-docker-latest-eligibility.cjs --workflow ${file}`,
      ),
      `${file} Move latest step must call scripts/check-docker-latest-eligibility.cjs with --workflow ${file}`,
    );
  }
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
