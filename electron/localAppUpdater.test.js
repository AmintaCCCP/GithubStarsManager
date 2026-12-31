'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  applyDownloadedUpdate,
  buildMacQuitAppArgs,
  extractVersionFromOutput,
  listBackups,
  parseXmlPlistFields,
  probeLocalTargetVersion,
  rollbackLastUpdate,
  runPostDownloadHook,
  scanInstalledApps,
} = require('./localAppUpdater');

test('parseXmlPlistFields extracts macOS Info.plist fields', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>com.example.demo</string>
  <key>CFBundleShortVersionString</key><string>2.4.1</string>
  <key>CFBundleDisplayName</key><string>DemoApp</string>
</dict></plist>`;
  const parsed = parseXmlPlistFields(xml);
  assert.equal(parsed.bundleId, 'com.example.demo');
  assert.equal(parsed.shortVersion, '2.4.1');
  assert.equal(parsed.displayName, 'DemoApp');
});

test('extractVersionFromOutput parses CLI --version output', () => {
  assert.equal(extractVersionFromOutput('ripgrep 14.1.1 (rev abc123)'), '14.1.1');
  assert.equal(extractVersionFromOutput('v0.44.1-beta.2'), '0.44.1-beta.2');
  assert.equal(extractVersionFromOutput('no version here'), null);
});

test('scanInstalledApps scans macOS .app bundles in provided directories', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-apps-scan-'));
  try {
    const appDir = path.join(tmpDir, 'DemoTool.app', 'Contents');
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(
      path.join(appDir, 'Info.plist'),
      `<plist><dict><key>CFBundleIdentifier</key><string>dev.demo.tool</string><key>CFBundleShortVersionString</key><string>1.2.3</string></dict></plist>`,
      'utf8',
    );
    const apps = await scanInstalledApps({ platform: 'darwin', appDirs: [tmpDir] });
    assert.equal(apps.length, 1);
    assert.equal(apps[0].bundle_id, 'dev.demo.tool');
    assert.equal(apps[0].version, '1.2.3');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('probeLocalTargetVersion probes executable with --version', async () => {
  const res = await probeLocalTargetVersion(
    { type: 'executable', install_path: process.execPath, version_args: ['--version'] },
    {},
  );
  assert.equal(res.ok, true);
  assert.ok(res.version && /^\d+\.\d+/.test(res.version));
});

test('applyDownloadedUpdate and runPostDownloadHook strictly block SHA-256 mismatch', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-mismatch-'));
  try {
    const assetPath = path.join(tmpDir, 'tool.bin');
    fs.writeFileSync(assetPath, 'binary', 'utf8');

    const applyRes = await applyDownloadedUpdate({
      task: {
        repoFullName: 'owner/tool',
        tagName: 'v2.0.0',
        finalPath: assetPath,
        checksumStatus: 'mismatch',
      },
      rule: { local_target: { type: 'executable', install_path: path.join(tmpDir, 'installed') } },
      backupRoot: path.join(tmpDir, 'backups'),
    });
    assert.equal(applyRes.ok, false);
    assert.equal(applyRes.errorCode, 'CHECKSUM_MISMATCH');

    const hookRes = await runPostDownloadHook({
      task: {
        repoFullName: 'owner/tool',
        tagName: 'v2.0.0',
        finalPath: assetPath,
        checksumStatus: 'mismatch',
      },
      hook: { enabled: true, type: 'custom', command: 'echo should-not-run' },
    });
    assert.equal(hookRes.ok, false);
    assert.equal(hookRes.errorCode, 'CHECKSUM_MISMATCH');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('applyDownloadedUpdate backs up portable executable, replaces it, and supports rollback', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-portable-'));
  try {
    const targetPath = path.join(tmpDir, 'my-cli');
    const downloadedPath = path.join(tmpDir, 'my-cli-v2');
    const backupRoot = path.join(tmpDir, 'backups');
    fs.writeFileSync(targetPath, 'version-1', 'utf8');
    fs.writeFileSync(downloadedPath, 'version-2', 'utf8');

    const updateRes = await applyDownloadedUpdate({
      task: {
        repoFullName: 'BurntSushi/ripgrep',
        tagName: 'v14.1.1',
        finalPath: downloadedPath,
        checksumStatus: 'verified',
      },
      rule: {
        installed_version: 'v14.0.3',
        local_target: { type: 'executable', install_path: targetPath },
      },
      backupRoot,
    });
    assert.equal(updateRes.ok, true);
    assert.equal(updateRes.mode, 'portable_replaced');
    assert.equal(fs.readFileSync(targetPath, 'utf8'), 'version-2');

    const backups = await listBackups({ backupRoot, repoFullName: 'BurntSushi/ripgrep' });
    assert.equal(backups.length, 1);
    assert.equal(backups[0].previousVersion, 'v14.0.3');

    const rollbackRes = await rollbackLastUpdate({
      backupRoot,
      repoFullName: 'BurntSushi/ripgrep',
    });
    assert.equal(rollbackRes.ok, true);
    assert.equal(rollbackRes.restoredVersion, 'v14.0.3');
    assert.equal(fs.readFileSync(targetPath, 'utf8'), 'version-1');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('runPostDownloadHook executes command with env vars and captures stdout', async () => {
  const res = await runPostDownloadHook({
    task: {
      repoFullName: 'BurntSushi/ripgrep',
      tagName: 'v14.1.1',
      assetName: 'rg.tar.gz',
      finalPath: '/tmp/rg.tar.gz',
      checksumStatus: 'verified',
    },
    hook: {
      enabled: true,
      type: 'custom',
      command: `"${process.execPath}" -e "console.log('upgraded:' + process.env.GSM_RELEASE_TAG)"`,
    },
  });
  assert.equal(res.ok, true);
  assert.equal(res.exitCode, 0);
  assert.match(res.stdout, /upgraded:v14\.1\.1/);
});

test('buildMacQuitAppArgs uses argv with bundle_id or display_name without AppleScript string interpolation', () => {
  const byBundleId = buildMacQuitAppArgs({
    bundle_id: 'com.example.demo',
    display_name: 'Demo" & do shell script "whoami',
  });
  assert.deepEqual(byBundleId, [
    '-e',
    'on run argv',
    '-e',
    'tell application id (item 1 of argv) to quit',
    '-e',
    'end run',
    '--',
    'com.example.demo',
  ]);

  const maliciousName = 'Evil" & do shell script "id" & "';
  const byDisplayName = buildMacQuitAppArgs({
    display_name: maliciousName,
  });
  assert.deepEqual(byDisplayName, [
    '-e',
    'on run argv',
    '-e',
    'tell application (item 1 of argv) to quit',
    '-e',
    'end run',
    '--',
    maliciousName,
  ]);
  // Verify none of the -e script lines interpolate the untrusted display_name
  const scriptSegments = byDisplayName.slice(0, byDisplayName.indexOf('--'));
  for (const segment of scriptSegments) {
    assert.equal(segment.includes(maliciousName), false);
    assert.equal(segment.includes('do shell script'), false);
  }

  assert.equal(buildMacQuitAppArgs(null), null);
  assert.equal(buildMacQuitAppArgs({}), null);
});
