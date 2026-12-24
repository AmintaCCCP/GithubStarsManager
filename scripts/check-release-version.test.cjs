const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const { checkReleaseVersion } = require('./check-release-version.cjs');

const SCRIPT = path.join(__dirname, 'check-release-version.cjs');

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

function createFixture(version = '0.9.4') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-release-version-'));
  writeJson(path.join(root, 'package.json'), {
    name: 'github-stars-manager',
    version,
  });
  writeJson(path.join(root, 'package-lock.json'), {
    name: 'github-stars-manager',
    version,
    lockfileVersion: 3,
    packages: {
      '': { name: 'github-stars-manager', version },
    },
  });
  writeJson(path.join(root, 'server', 'package.json'), {
    name: 'github-stars-manager-server',
    version,
  });
  writeJson(path.join(root, 'server', 'package-lock.json'), {
    name: 'github-stars-manager-server',
    version,
    lockfileVersion: 3,
    packages: {
      '': { name: 'github-stars-manager-server', version },
    },
  });
  return root;
}

function withFixture(version, callback) {
  const root = createFixture(version);
  return Promise.resolve()
    .then(() => callback(root))
    .finally(() => fs.rmSync(root, { recursive: true, force: true }));
}

function runScript(args) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

test('passes when release tag matches all four manifests and lockfiles', () =>
  withFixture('0.9.4', (root) => {
    const cli = runScript(['v0.9.4', '--root', root]);
    assert.equal(cli.code, 0, cli.stderr);
    assert.match(cli.stdout, /v0\.9\.4/);

    const helper = checkReleaseVersion('v0.9.4', { root });
    assert.equal(helper.ok, true);
    assert.equal(helper.exitCode, 0);
    assert.deepEqual(helper.mismatches, []);
    assert.deepEqual(helper.errors, []);
  }));

test('fails with exit 2 when release tag is missing or invalid', () =>
  withFixture('0.9.4', (root) => {
    const missing = runScript(['--root', root]);
    assert.equal(missing.code, 2);
    assert.match(missing.stderr, /Usage:/);

    for (const badTag of ['0.9.4', 'v', 'v ', '']) {
      const cli = runScript([badTag, '--root', root]);
      assert.equal(cli.code, 2, `tag=${JSON.stringify(badTag)}`);
      assert.match(cli.stderr, /Usage:|Invalid release tag/);
    }
  }));

test('fails with exit 1 on root package.json or server/package.json mismatch', () =>
  withFixture('0.9.4', (root) => {
    writeJson(path.join(root, 'server', 'package.json'), {
      name: 'github-stars-manager-server',
      version: '0.9.3',
    });

    const serverDrift = runScript(['--root', root, 'v0.9.4']);
    assert.equal(serverDrift.code, 1);
    assert.match(
      serverDrift.stderr,
      /server\/package\.json: field "version" is "0\.9\.3", expected "0\.9\.4"/,
    );

    writeJson(path.join(root, 'package.json'), {
      name: 'github-stars-manager',
      version: '0.9.2',
    });

    const bothDrift = runScript(['v0.9.4', '--root', root]);
    assert.equal(bothDrift.code, 1);
    assert.match(
      bothDrift.stderr,
      /package\.json: field "version" is "0\.9\.2", expected "0\.9\.4"/,
    );
    assert.match(
      bothDrift.stderr,
      /server\/package\.json: field "version" is "0\.9\.3", expected "0\.9\.4"/,
    );
  }));

test('fails with exit 1 on package-lock.json and server/package-lock.json drift', () =>
  withFixture('0.9.4', (root) => {
    writeJson(path.join(root, 'package-lock.json'), {
      name: 'github-stars-manager',
      version: '0.9.3',
      lockfileVersion: 3,
      packages: {
        '': { name: 'github-stars-manager', version: '0.9.4' },
      },
    });
    writeJson(path.join(root, 'server', 'package-lock.json'), {
      name: 'github-stars-manager-server',
      version: '0.9.4',
      lockfileVersion: 3,
      packages: {
        '': { name: 'github-stars-manager-server', version: '0.9.1' },
      },
    });

    const result = runScript(['v0.9.4', '--root', root]);
    assert.equal(result.code, 1);
    assert.match(
      result.stderr,
      /package-lock\.json: field "version" is "0\.9\.3", expected "0\.9\.4"/,
    );
    assert.match(
      result.stderr,
      /server\/package-lock\.json: field packages\[""\]\.version is "0\.9\.1", expected "0\.9\.4"/,
    );
  }));

test('fails with exit 1 when lockfile packages or root package entry is missing', () =>
  withFixture('0.9.4', (root) => {
    writeJson(path.join(root, 'package-lock.json'), {
      name: 'github-stars-manager',
      version: '0.9.4',
      lockfileVersion: 3,
    });
    writeJson(path.join(root, 'server', 'package-lock.json'), {
      name: 'github-stars-manager-server',
      version: '0.9.4',
      lockfileVersion: 3,
      packages: {},
    });

    const result = runScript(['v0.9.4', '--root', root]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /package-lock\.json: missing "packages" object/);
    assert.match(result.stderr, /server\/package-lock\.json: missing packages\[""\] entry/);
  }));

test('fails with exit 2 when a required manifest or lockfile is missing', () =>
  withFixture('0.9.4', (root) => {
    fs.rmSync(path.join(root, 'server', 'package-lock.json'));
    const result = runScript(['v0.9.4', '--root', root]);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /server\/package-lock\.json: unable to read file/);
  }));

test('fails with exit 2 when a manifest or lockfile contains invalid JSON', () =>
  withFixture('0.9.4', (root) => {
    fs.writeFileSync(path.join(root, 'package-lock.json'), '{ invalid json');
    const result = runScript(['v0.9.4', '--root', root]);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /package-lock\.json: invalid JSON/);
  }));

const BUILD_DESKTOP_WORKFLOW = path.join(
  __dirname,
  '..',
  '.github',
  'workflows',
  'build-desktop.yml',
);
const DRAFT_RELEASE_JQ_FILTER = '[(add // [])[] | select(.tag_name == $tag)][0]';

function runDraftReleaseJq(pagesInput, tag) {
  const result = spawnSync('jq', ['-s', '--arg', 'tag', tag, DRAFT_RELEASE_JQ_FILTER], {
    input: pagesInput,
    encoding: 'utf8',
  });
  return result;
}

test('build-desktop.yml verifies paginated draft releases with jq -s --arg and no --paginate --jq', () => {
  const workflow = fs.readFileSync(BUILD_DESKTOP_WORKFLOW, 'utf8');
  assert.match(
    workflow,
    /gh api --paginate "repos\/\{owner\}\/\{repo\}\/releases\?per_page=100" \\\n\s*\| jq -s --arg tag "\$RELEASE_TAG" '\[\(add \/\/ \[\]\)\[\] \| select\(\.tag_name == \$tag\)\]\[0\]'/,
    'release job should pipe gh api --paginate into jq -s --arg tag "$RELEASE_TAG"',
  );
  assert.doesNotMatch(
    workflow,
    /gh api[^\n]*--paginate[\s\S]{0,160}--jq\b/,
    'build-desktop.yml must not combine gh api --paginate with per-page --jq',
  );
  assert.doesNotMatch(
    workflow,
    /\.tag_name\s*==\s*\\?"\$RELEASE_TAG\\?"/,
    'build-desktop.yml must not interpolate $RELEASE_TAG directly into a jq expression',
  );
});

test('desktop draft release jq -s --arg filter handles multi-page hits, misses, empty pages, non-draft, and empty body', (t) => {
  const probe = spawnSync('jq', ['--version'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) {
    t.skip('jq binary not available in test environment');
    return;
  }

  const page1 = JSON.stringify([
    { tag_name: 'v1.2.0', draft: true, body: 'Hand-authored release notes for v1.2.0' },
    { tag_name: 'v1.1.0', draft: false, body: 'Already published release' },
  ]);
  const page2 = JSON.stringify([
    { tag_name: 'v1.0.0', draft: true, body: 'Page 2 draft release notes' },
    { tag_name: 'v0.9.9', draft: true, body: '   \n\t  ' },
  ]);
  const multiPage = `${page1}\n${page2}\n`;

  // Hit on page 1 -> single JSON object, draft=true, non-empty body
  const hitPage1 = runDraftReleaseJq(multiPage, 'v1.2.0');
  assert.equal(hitPage1.status, 0, hitPage1.stderr);
  const parsedPage1 = JSON.parse(hitPage1.stdout);
  assert.equal(parsedPage1.tag_name, 'v1.2.0');
  assert.equal(parsedPage1.draft, true);
  assert.ok(parsedPage1.body.trim().length > 0);

  // Hit on page 2 (beyond 100 releases) -> single JSON object, draft=true, non-empty body
  const hitPage2 = runDraftReleaseJq(multiPage, 'v1.0.0');
  assert.equal(hitPage2.status, 0, hitPage2.stderr);
  const parsedPage2 = JSON.parse(hitPage2.stdout);
  assert.equal(parsedPage2.tag_name, 'v1.0.0');
  assert.equal(parsedPage2.draft, true);
  assert.ok(parsedPage2.body.trim().length > 0);

  // No match across multiple pages -> single "null" line (not multi-line null)
  const noMatch = runDraftReleaseJq(multiPage, 'v9.9.9');
  assert.equal(noMatch.status, 0, noMatch.stderr);
  assert.equal(noMatch.stdout.trim(), 'null');
  assert.equal(noMatch.stdout.trim().split('\n').length, 1);

  // Empty pages and empty input -> single "null" line
  const emptyPages = runDraftReleaseJq('[]\n[]\n', 'v1.0.0');
  assert.equal(emptyPages.status, 0, emptyPages.stderr);
  assert.equal(emptyPages.stdout.trim(), 'null');

  const emptyInput = runDraftReleaseJq('', 'v1.0.0');
  assert.equal(emptyInput.status, 0, emptyInput.stderr);
  assert.equal(emptyInput.stdout.trim(), 'null');

  // Non-draft release -> draft is false
  const nonDraft = runDraftReleaseJq(multiPage, 'v1.1.0');
  assert.equal(nonDraft.status, 0, nonDraft.stderr);
  assert.equal(JSON.parse(nonDraft.stdout).draft, false);

  // Draft release with whitespace-only body -> trimmed body is empty
  const emptyBody = runDraftReleaseJq(multiPage, 'v0.9.9');
  assert.equal(emptyBody.status, 0, emptyBody.stderr);
  const parsedEmptyBody = JSON.parse(emptyBody.stdout);
  assert.equal(parsedEmptyBody.draft, true);
  assert.equal(parsedEmptyBody.body.replace(/\s+/g, ''), '');
});
