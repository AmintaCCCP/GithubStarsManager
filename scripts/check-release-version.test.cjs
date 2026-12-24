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
