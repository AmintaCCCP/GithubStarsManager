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
  isMacAppRunning,
  listAllBackups,
  listBackups,
  parseXmlPlistFields,
  probeLocalTargetVersion,
  readMacOsAppInfo,
  rollbackLastUpdate,
  runPostDownloadHook,
  sanitizeRepoDirName,
  scanInstalledApps,
} = require('./localAppUpdater');

function writeMacAppBundle(appPath, fields = {}) {
  const contentsDir = path.join(appPath, 'Contents');
  fs.mkdirSync(contentsDir, { recursive: true });
  const bundleId = fields.bundleId ?? 'com.example.demo';
  const version = fields.version ?? '1.0.0';
  const executable = fields.executable ?? 'Demo';
  const displayName = fields.displayName ?? 'Demo';
  fs.writeFileSync(
    path.join(contentsDir, 'Info.plist'),
    `<plist><dict>
  <key>CFBundleIdentifier</key><string>${bundleId}</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleDisplayName</key><string>${displayName}</string>
  <key>CFBundleExecutable</key><string>${executable}</string>
</dict></plist>`,
    'utf8',
  );
}

function createMacExecMock({
  extractedBundle = { bundleId: 'com.example.demo' },
  running = false,
} = {}) {
  const calls = [];
  const execFn = async (command, args, options = {}) => {
    calls.push({ command, args, options });
    if (command === 'ditto') {
      const extractedApp = path.join(args[2], 'Demo.app');
      if (extractedBundle === null) fs.mkdirSync(extractedApp, { recursive: true });
      else if (extractedBundle) writeMacAppBundle(extractedApp, extractedBundle);
      return { stdout: '', stderr: '' };
    }
    if (command === 'codesign') {
      if (args[0] === '--verify') return { stdout: '', stderr: '' };
      return { stdout: '', stderr: 'TeamIdentifier=TEAM123456\n' };
    }
    if (command === 'pgrep') {
      if (running) return { stdout: '123\n', stderr: '' };
      const err = new Error('no process');
      err.code = 1;
      throw err;
    }
    if (command === 'osascript') return { stdout: '', stderr: '' };
    return { stdout: '', stderr: '' };
  };
  return { execFn, calls };
}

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

test('readMacOsAppInfo verifies the code signature before reading TeamIdentifier', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-codesign-'));
  try {
    const appPath = path.join(tmpDir, 'Demo.app');
    writeMacAppBundle(appPath);
    const calls = [];
    const execFn = async (command, args, options) => {
      calls.push({ command, args, options });
      if (args[0] === '--verify') return { stdout: '', stderr: '' };
      return { stdout: '', stderr: 'TeamIdentifier=TEAMABC123\n' };
    };

    const info = await readMacOsAppInfo(appPath, {
      platform: 'darwin',
      execFileAsync: execFn,
    });
    assert.equal(info.team_id, 'TEAMABC123');
    assert.equal(calls.length, 2);
    assert.equal(calls[0].command, 'codesign');
    assert.deepEqual(calls[0].args, ['--verify', '--deep', '--strict', appPath]);
    assert.equal(calls[0].options.timeout, 8000);
    assert.deepEqual(calls[1].args, ['-dv', '--verbose=2', appPath]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('readMacOsAppInfo leaves TeamIdentifier empty when codesign verification fails', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-codesign-fail-'));
  try {
    const appPath = path.join(tmpDir, 'Demo.app');
    writeMacAppBundle(appPath);
    const calls = [];
    const execFn = async (command, args) => {
      calls.push({ command, args });
      if (args[0] === '--verify') throw new Error('invalid signature');
      return { stdout: '', stderr: 'TeamIdentifier=TEAMABC123\n' };
    };

    const info = await readMacOsAppInfo(appPath, {
      platform: 'darwin',
      execFileAsync: execFn,
    });
    assert.equal(info.team_id, undefined);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].args, ['--verify', '--deep', '--strict', appPath]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('isMacAppRunning escapes regex paths and falls back to CFBundleExecutable', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-pgrep-'));
  try {
    const appPath = path.join(tmpDir, 'Foo (Beta) [x].app');
    writeMacAppBundle(appPath, { executable: 'Foo (Beta)' });
    const calls = [];
    const execFn = async (command, args) => {
      calls.push({ command, args });
      if (args[0] === '-f') return { stdout: '', stderr: '' };
      return { stdout: '123\n', stderr: '' };
    };

    const running = await isMacAppRunning(appPath, execFn);
    assert.equal(running, true);
    const escapedAppPath = appPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    assert.deepEqual(calls[0].args, ['-f', `${escapedAppPath}/Contents/MacOS/`]);
    assert.deepEqual(calls[1].args, ['-x', 'Foo \\(Beta\\)']);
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

test('applyDownloadedUpdate rejects a macOS app bundle without Info.plist', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-invalid-app-'));
  try {
    const targetApp = path.join(tmpDir, 'Demo.app');
    writeMacAppBundle(targetApp);
    const assetPath = path.join(tmpDir, 'Demo.zip');
    fs.writeFileSync(assetPath, 'zip', 'utf8');
    const { execFn } = createMacExecMock({ extractedBundle: null });
    const res = await applyDownloadedUpdate({
      task: {
        repoFullName: 'owner/demo',
        tagName: 'v2.0.0',
        finalPath: assetPath,
        checksumStatus: 'verified',
      },
      rule: {
        local_target: {
          type: 'macos_app',
          install_path: targetApp,
          bundle_id: 'com.example.demo',
          team_id: 'TEAM123456',
        },
      },
      backupRoot: path.join(tmpDir, 'backups'),
      execFn,
      platform: 'darwin',
    });
    assert.equal(res.ok, false);
    assert.equal(res.errorCode, 'INVALID_APP');
    assert.ok(fs.existsSync(path.join(targetApp, 'Contents', 'Info.plist')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('applyDownloadedUpdate rejects a macOS app with a missing Bundle ID', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-missing-bundle-id-'));
  try {
    const targetApp = path.join(tmpDir, 'Demo.app');
    writeMacAppBundle(targetApp, { bundleId: 'com.example.demo' });
    const assetPath = path.join(tmpDir, 'Demo.zip');
    fs.writeFileSync(assetPath, 'zip', 'utf8');
    const { execFn } = createMacExecMock({
      extractedBundle: { bundleId: '' },
    });
    const res = await applyDownloadedUpdate({
      task: {
        repoFullName: 'owner/demo',
        tagName: 'v2.0.0',
        finalPath: assetPath,
        checksumStatus: 'verified',
      },
      rule: {
        local_target: {
          type: 'macos_app',
          install_path: targetApp,
          bundle_id: 'com.example.demo',
          team_id: 'TEAM123456',
        },
      },
      backupRoot: path.join(tmpDir, 'backups'),
      execFn,
      platform: 'darwin',
    });
    assert.equal(res.ok, false);
    assert.equal(res.errorCode, 'BUNDLE_ID_MISMATCH');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('applyDownloadedUpdate aborts with APP_RUNNING when the target is still running after the graceful quit attempt', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-quit-args-'));
  try {
    const targetApp = path.join(tmpDir, 'Demo.app');
    const assetPath = path.join(tmpDir, 'Demo.zip');
    fs.writeFileSync(assetPath, 'zip', 'utf8');
    const { execFn, calls } = createMacExecMock({ running: true });
    const res = await applyDownloadedUpdate({
      task: {
        repoFullName: 'owner/demo',
        tagName: 'v2.0.0',
        finalPath: assetPath,
        checksumStatus: 'verified',
      },
      rule: {
        local_target: {
          type: 'macos_app',
          install_path: targetApp,
          bundle_id: 'com.example.demo',
          team_id: 'TEAM123456',
        },
      },
      backupRoot: path.join(tmpDir, 'backups'),
      quitRunningApp: true,
      quitPollIntervalMs: 1,
      quitPollTimeoutMs: 20,
      execFn,
      platform: 'darwin',
    });
    assert.equal(res.ok, false);
    assert.equal(res.errorCode, 'APP_RUNNING');
    assert.equal(res.appRunning, true);
    assert.equal(fs.existsSync(targetApp), false);
    // The quit request addressed the exact install path — never the bundle id
    // or display name from the rule.
    const quitCalls = calls.filter((call) => call.command === 'osascript');
    assert.equal(quitCalls.length, 1);
    assert.equal(quitCalls[0].args.at(-1), path.resolve(targetApp));
    assert.equal(quitCalls[0].args.join(' ').includes('com.example.demo'), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('applyDownloadedUpdate polls until quit timeout and never removes a running app', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-quit-poll-'));
  try {
    const targetApp = path.join(tmpDir, 'Demo.app');
    writeMacAppBundle(targetApp);
    const markerPath = path.join(targetApp, 'marker');
    fs.writeFileSync(markerPath, 'old', 'utf8');
    const assetPath = path.join(tmpDir, 'Demo.zip');
    fs.writeFileSync(assetPath, 'zip', 'utf8');
    const { execFn, calls } = createMacExecMock({ running: true });
    const res = await applyDownloadedUpdate({
      task: {
        repoFullName: 'owner/demo',
        tagName: 'v2.0.0',
        finalPath: assetPath,
        checksumStatus: 'verified',
      },
      rule: {
        local_target: {
          type: 'macos_app',
          install_path: targetApp,
          bundle_id: 'com.example.demo',
          team_id: 'TEAM123456',
        },
      },
      backupRoot: path.join(tmpDir, 'backups'),
      quitRunningApp: true,
      quitPollIntervalMs: 1,
      quitPollTimeoutMs: 10,
      execFn,
      platform: 'darwin',
    });
    assert.equal(res.ok, false);
    assert.equal(res.errorCode, 'APP_RUNNING');
    assert.equal(res.appRunning, true);
    assert.equal(fs.readFileSync(markerPath, 'utf8'), 'old');
    assert.equal(calls.filter((call) => call.command === 'osascript').length, 1);
    assert.ok(calls.filter((call) => call.command === 'pgrep').length >= 2);
    assert.equal(fs.existsSync(path.join(tmpDir, 'backups')), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('rollbackLastUpdate refuses to overwrite a running macOS app', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-rollback-running-'));
  try {
    const repoFullName = 'owner/demo';
    const targetApp = path.join(tmpDir, 'Demo.app');
    writeMacAppBundle(targetApp);
    const markerPath = path.join(targetApp, 'marker');
    fs.writeFileSync(markerPath, 'new', 'utf8');

    const backupRoot = path.join(tmpDir, 'backups');
    const snapshotDir = path.join(backupRoot, sanitizeRepoDirName(repoFullName), 'snap-1');
    const payloadPath = path.join(snapshotDir, 'Demo.app');
    fs.mkdirSync(payloadPath, { recursive: true });
    fs.writeFileSync(path.join(payloadPath, 'marker'), 'old', 'utf8');
    fs.writeFileSync(
      path.join(snapshotDir, 'backup-meta.json'),
      JSON.stringify({
        repoFullName,
        targetPath: targetApp,
        payloadPath,
        previousVersion: '1.0.0',
        createdAt: '2026-01-01T00:00:00.000Z',
      }),
      'utf8',
    );

    const res = await rollbackLastUpdate({
      backupRoot,
      repoFullName,
      backupId: 'snap-1',
      platform: 'darwin',
      execFn: async () => ({ stdout: '123\n', stderr: '' }),
    });
    assert.equal(res.ok, false);
    assert.equal(res.errorCode, 'APP_RUNNING');
    assert.equal(res.appRunning, true);
    assert.equal(fs.readFileSync(markerPath, 'utf8'), 'new');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('backup directory names include a repo hash and backups are scoped to the requested repo', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-backup-scope-'));
  try {
    assert.notEqual(sanitizeRepoDirName('owner/repo'), sanitizeRepoDirName('owner_repo'));
    assert.notEqual(sanitizeRepoDirName('owner/repo'), sanitizeRepoDirName('owner-repo'));

    const backupRoot = path.join(tmpDir, 'backups');
    const repoA = 'owner/repo';
    const repoB = 'owner_repo';
    for (const [repo, content] of [
      [repoA, 'A'],
      [repoB, 'B'],
    ]) {
      const snapshotDir = path.join(backupRoot, sanitizeRepoDirName(repo), 'snap');
      fs.mkdirSync(snapshotDir, { recursive: true });
      fs.writeFileSync(
        path.join(snapshotDir, 'backup-meta.json'),
        JSON.stringify({
          repoFullName: repo,
          targetPath: path.join(tmpDir, `${content}.txt`),
          payloadPath: path.join(snapshotDir, `${content}.txt`),
          createdAt: '2026-01-01T00:00:00.000Z',
        }),
        'utf8',
      );
    }

    const backupsA = await listBackups({ backupRoot, repoFullName: repoA });
    const backupsB = await listBackups({ backupRoot, repoFullName: repoB });
    assert.equal(backupsA.length, 1);
    assert.equal(backupsA[0].repoFullName, repoA);
    assert.equal(backupsB.length, 1);
    assert.equal(backupsB[0].repoFullName, repoB);

    const mismatchedSnapshot = path.join(backupRoot, sanitizeRepoDirName(repoA), 'wrong-repo');
    fs.mkdirSync(mismatchedSnapshot, { recursive: true });
    fs.writeFileSync(
      path.join(mismatchedSnapshot, 'backup-meta.json'),
      JSON.stringify({
        repoFullName: repoB,
        targetPath: path.join(tmpDir, 'x.txt'),
        payloadPath: path.join(mismatchedSnapshot, 'x.txt'),
        createdAt: '2026-01-02T00:00:00.000Z',
      }),
      'utf8',
    );
    const filtered = await listBackups({ backupRoot, repoFullName: repoA });
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].repoFullName, repoA);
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

test('buildMacQuitAppArgs targets the exact bundle path via argv and never resolves an app by name or bundle id', () => {
  const hostilePath = '/Applications/Evil" & do shell script "id" & "\\ Demo.app';
  const args = buildMacQuitAppArgs(hostilePath);

  // JXA invocation; the script is a constant and the path is the sole argv item.
  assert.equal(args[0], '-l');
  assert.equal(args[1], 'JavaScript');
  assert.equal(args[2], '-e');
  assert.equal(args[4], '--');
  assert.equal(args.length, 6);
  assert.equal(args[5], path.resolve(hostilePath));

  const script = args[3];
  // The untrusted path is never interpolated into the script text.
  assert.equal(script.includes(hostilePath), false);
  assert.equal(script.includes('do shell script'), false);
  // No LaunchServices name / bundle-id lookups, and nothing can be launched:
  // only an already-running application whose bundle URL equals the path is asked to quit.
  assert.equal(script.includes('tell application'), false);
  assert.equal(script.includes('bundle_id'), false);
  assert.equal(script.includes('display_name'), false);
  assert.equal(script.includes('bundleIdentifier'), false);
  assert.match(script, /runningApplications/);
  assert.match(script, /bundleUrl\.path\) === target/);
  assert.match(script, /app\.terminate;/);
  assert.doesNotMatch(script, /forceTerminate|kill|SIGKILL|pkill|killall/);

  assert.equal(buildMacQuitAppArgs(null), null);
  assert.equal(buildMacQuitAppArgs(undefined), null);
  assert.equal(buildMacQuitAppArgs(''), null);
  assert.equal(buildMacQuitAppArgs('   '), null);
  assert.equal(buildMacQuitAppArgs({ display_name: 'Demo' }), null);
});

test('listAllBackups aggregates backups across repositories sorted newest-first', async () => {
  const backupRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-list-all-backups-'));
  try {
    const repoADir = path.join(backupRoot, sanitizeRepoDirName('Owner/Alpha'));
    const repoBDir = path.join(backupRoot, sanitizeRepoDirName('Owner/Beta'));
    fs.mkdirSync(path.join(repoADir, 'a-old'), { recursive: true });
    fs.mkdirSync(path.join(repoADir, 'a-new'), { recursive: true });
    fs.mkdirSync(path.join(repoBDir, 'b-1'), { recursive: true });
    fs.mkdirSync(path.join(repoBDir, 'corrupt'), { recursive: true });

    fs.writeFileSync(
      path.join(repoADir, 'a-old', 'backup-meta.json'),
      JSON.stringify({
        id: 'a-old',
        repoFullName: 'Owner/Alpha',
        previousVersion: '1.0.0',
        targetPath: '/Applications/Alpha.app',
        payloadPath: path.join(repoADir, 'a-old', 'Alpha.app'),
        createdAt: '2026-06-01T10:00:00.000Z',
      }),
    );
    fs.writeFileSync(
      path.join(repoADir, 'a-new', 'backup-meta.json'),
      JSON.stringify({
        id: 'a-new',
        repoFullName: 'Owner/Alpha',
        previousVersion: '1.1.0',
        targetPath: '/Applications/Alpha.app',
        payloadPath: path.join(repoADir, 'a-new', 'Alpha.app'),
        createdAt: '2026-06-02T10:00:00.000Z',
      }),
    );
    fs.writeFileSync(
      path.join(repoBDir, 'b-1', 'backup-meta.json'),
      JSON.stringify({
        id: 'b-1',
        repoFullName: 'Owner/Beta',
        previousVersion: '2.0.0',
        targetPath: '/Applications/Beta.app',
        payloadPath: path.join(repoBDir, 'b-1', 'Beta.app'),
        createdAt: '2026-06-03T10:00:00.000Z',
      }),
    );
    // Corrupt JSON should be safely skipped
    fs.writeFileSync(path.join(repoBDir, 'corrupt', 'backup-meta.json'), '{not-json');

    const grouped = await listAllBackups({ backupRoot });
    assert.deepEqual(Object.keys(grouped).sort(), ['owner/alpha', 'owner/beta']);
    assert.deepEqual(
      grouped['owner/alpha'].map((b) => b.id),
      ['a-new', 'a-old'],
    );
    assert.deepEqual(
      grouped['owner/beta'].map((b) => b.id),
      ['b-1'],
    );
  } finally {
    fs.rmSync(backupRoot, { recursive: true, force: true });
  }
});

test('applyDownloadedUpdate omits installedVersion for installer_launched and returns file_opened for unbound files', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-apply-modes-'));
  try {
    const pkgPath = path.join(tmpDir, 'Demo-2.0.pkg');
    const zipPath = path.join(tmpDir, 'Demo-2.0-source.tar.gz');
    const targetApp = path.join(tmpDir, 'Demo.app');
    writeMacAppBundle(targetApp, { version: '1.0.0' });
    fs.writeFileSync(pkgPath, 'pkg-data');
    fs.writeFileSync(zipPath, 'tar-data');

    const openedPaths = [];
    const openPathFn = async (p) => {
      openedPaths.push(p);
      return '';
    };

    // Even when a macOS app target is bound, an installer package is handed to
    // the system installer and must never replace the bundle in-place.
    const installerRes = await applyDownloadedUpdate({
      task: {
        repoFullName: 'owner/demo',
        tagName: 'v2.0.0',
        finalPath: pkgPath,
        fileName: 'Demo-2.0.pkg',
        checksumStatus: 'verified',
      },
      rule: {
        local_target: {
          type: 'macos_app',
          install_path: targetApp,
          bundle_id: 'com.example.demo',
        },
      },
      backupRoot: path.join(tmpDir, 'backups'),
      openPathFn,
      execFn: createMacExecMock().execFn,
      platform: 'darwin',
    });
    assert.equal(installerRes.ok, true);
    assert.equal(installerRes.mode, 'installer_launched');
    assert.equal('installedVersion' in installerRes, false);
    assert.equal(
      (await readMacOsAppInfo(targetApp, { platform: 'darwin', skipCodesign: true })).version,
      '1.0.0',
    );

    const fileRes = await applyDownloadedUpdate({
      task: {
        repoFullName: 'owner/demo',
        tagName: 'v2.0.0',
        finalPath: zipPath,
        fileName: 'Demo-2.0-source.tar.gz',
        checksumStatus: 'verified',
      },
      rule: {
        local_target: {
          type: 'macos_app',
          install_path: targetApp,
          bundle_id: 'com.example.demo',
        },
      },
      backupRoot: path.join(tmpDir, 'backups'),
      openPathFn,
      execFn: createMacExecMock().execFn,
      platform: 'darwin',
    });
    assert.equal(fileRes.ok, true);
    assert.equal(fileRes.mode, 'file_opened');
    assert.equal('installedVersion' in fileRes, false);
    assert.equal(
      (await readMacOsAppInfo(targetApp, { platform: 'darwin', skipCodesign: true })).version,
      '1.0.0',
    );
    assert.deepEqual(openedPaths, [pkgPath, zipPath]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('applyDownloadedUpdate never copies an archive or installer over an executable target', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-exec-guard-'));
  try {
    const targetPath = path.join(tmpDir, 'tool');
    fs.writeFileSync(targetPath, 'v1-binary');
    const openedPaths = [];
    const openPathFn = async (p) => {
      openedPaths.push(p);
      return '';
    };
    const rule = { local_target: { type: 'executable', install_path: targetPath } };

    for (const name of [
      'tool-2.0.zip',
      'tool-2.0.pkg',
      'tool-2.0.tar.gz',
      'tool-2.0.msi',
      'checksums.txt',
      'tool-2.0.sha256',
    ]) {
      const assetPath = path.join(tmpDir, name);
      fs.writeFileSync(assetPath, `payload-${name}`);
      const res = await applyDownloadedUpdate({
        task: {
          repoFullName: 'owner/tool',
          tagName: 'v2.0.0',
          finalPath: assetPath,
          checksumStatus: 'verified',
        },
        rule,
        backupRoot: path.join(tmpDir, 'backups'),
        openPathFn,
      });
      assert.equal(res.ok, true, name);
      assert.equal(res.mode, 'file_opened', name);
      assert.equal('installedVersion' in res, false, name);
      assert.equal(fs.readFileSync(targetPath, 'utf8'), 'v1-binary', name);
    }
    assert.equal(openedPaths.length, 6);

    // A Windows portable .exe is still replaced in place.
    const exePath = path.join(tmpDir, 'tool-2.0.exe');
    fs.writeFileSync(exePath, 'v2-binary');
    const exeRes = await applyDownloadedUpdate({
      task: {
        repoFullName: 'owner/tool',
        tagName: 'v2.0.0',
        finalPath: exePath,
        checksumStatus: 'verified',
      },
      rule,
      backupRoot: path.join(tmpDir, 'backups'),
      openPathFn,
    });
    assert.equal(exeRes.ok, true);
    assert.equal(exeRes.mode, 'portable_replaced');
    assert.equal(exeRes.installedVersion, 'v2.0.0');
    assert.equal(fs.readFileSync(targetPath, 'utf8'), 'v2-binary');
    assert.equal(openedPaths.length, 6);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('applyDownloadedUpdate quits the exact running app on consent and then replaces it', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-apply-quit-ok-'));
  try {
    const targetApp = path.join(tmpDir, 'Demo.app');
    writeMacAppBundle(targetApp, { version: '1.0.0' });
    const assetPath = path.join(tmpDir, 'Demo.zip');
    fs.writeFileSync(assetPath, 'zip', 'utf8');
    let running = true;
    const calls = [];
    const execFn = async (command, args) => {
      calls.push({ command, args });
      if (command === 'ditto') {
        writeMacAppBundle(path.join(args[2], 'Demo.app'), {
          bundleId: 'com.example.demo',
          version: '2.0.0',
        });
        return { stdout: '', stderr: '' };
      }
      if (command === 'codesign') {
        if (args[0] === '--verify') return { stdout: '', stderr: '' };
        return { stdout: '', stderr: 'TeamIdentifier=TEAM123456\n' };
      }
      if (command === 'pgrep') {
        if (running) return { stdout: '12345\n', stderr: '' };
        throw Object.assign(new Error('not found'), { code: 1 });
      }
      if (command === 'osascript') {
        running = false;
        return { stdout: '1', stderr: '' };
      }
      return { stdout: '', stderr: '' };
    };
    const backupRoot = path.join(tmpDir, 'backups');
    const res = await applyDownloadedUpdate({
      task: {
        repoFullName: 'owner/demo',
        tagName: 'v2.0.0',
        finalPath: assetPath,
        checksumStatus: 'verified',
      },
      rule: {
        local_target: {
          type: 'macos_app',
          install_path: targetApp,
          bundle_id: 'com.example.demo',
          team_id: 'TEAM123456',
        },
      },
      backupRoot,
      quitRunningApp: true,
      quitPollIntervalMs: 1,
      quitPollTimeoutMs: 100,
      execFn,
      platform: 'darwin',
    });
    assert.equal(res.ok, true);
    assert.equal(res.mode, 'macos_app_replaced');
    assert.equal(res.installedVersion, '2.0.0');
    const quitCalls = calls.filter((call) => call.command === 'osascript');
    assert.equal(quitCalls.length, 1);
    assert.equal(quitCalls[0].args.at(-1), path.resolve(targetApp));
    assert.equal(
      calls.some((call) => /^(kill|pkill|killall)$/i.test(call.command)),
      false,
    );
    assert.equal(
      (await readMacOsAppInfo(targetApp, { platform: 'darwin', skipCodesign: true })).version,
      '2.0.0',
    );
    const backups = await listBackups({ backupRoot, repoFullName: 'owner/demo' });
    assert.equal(backups.length, 1);
    assert.equal(backups[0].previousVersion, '1.0.0');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('applyDownloadedUpdate re-runs integrity checks before quitting the running app on a quitRunningApp retry', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-apply-quit-integrity-'));
  try {
    const targetApp = path.join(tmpDir, 'Demo.app');
    writeMacAppBundle(targetApp, { version: '1.0.0' });
    const assetPath = path.join(tmpDir, 'Demo.zip');
    fs.writeFileSync(assetPath, 'zip', 'utf8');
    const rule = {
      local_target: {
        type: 'macos_app',
        install_path: targetApp,
        bundle_id: 'com.example.demo',
        team_id: 'TEAM123456',
      },
    };

    // Checksum mismatch: the guard must run before the quit step.
    const checksumMock = createMacExecMock({ running: true });
    const checksumRes = await applyDownloadedUpdate({
      task: {
        repoFullName: 'owner/demo',
        tagName: 'v2.0.0',
        finalPath: assetPath,
        checksumStatus: 'mismatch',
      },
      rule,
      backupRoot: path.join(tmpDir, 'backups'),
      quitRunningApp: true,
      execFn: checksumMock.execFn,
      platform: 'darwin',
    });
    assert.equal(checksumRes.ok, false);
    assert.equal(checksumRes.errorCode, 'CHECKSUM_MISMATCH');
    assert.equal(checksumMock.calls.filter((call) => call.command === 'osascript').length, 0);

    // Bundle ID mismatch: validation happens before any quit request.
    const bundleMock = createMacExecMock({
      running: true,
      extractedBundle: { bundleId: 'com.example.other' },
    });
    const bundleRes = await applyDownloadedUpdate({
      task: {
        repoFullName: 'owner/demo',
        tagName: 'v2.0.0',
        finalPath: assetPath,
        checksumStatus: 'verified',
      },
      rule,
      backupRoot: path.join(tmpDir, 'backups'),
      quitRunningApp: true,
      execFn: bundleMock.execFn,
      platform: 'darwin',
    });
    assert.equal(bundleRes.ok, false);
    assert.equal(bundleRes.errorCode, 'BUNDLE_ID_MISMATCH');
    assert.equal(bundleMock.calls.filter((call) => call.command === 'osascript').length, 0);
    assert.equal(
      (await readMacOsAppInfo(targetApp, { platform: 'darwin', skipCodesign: true })).version,
      '1.0.0',
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('rollbackLastUpdate restores the current app when the final swap rename fails', async () => {
  const { tmpDir, repoFullName, appPath, backupRoot } = createRollbackFixture('gsm-rollback-fail-');
  const realRename = fs.promises.rename;
  try {
    fs.promises.rename = async (src, dest) => {
      if (String(src).includes('.gsm-rollback-') && !String(src).includes('-previous-')) {
        throw new Error('simulated swap failure');
      }
      return realRename.call(fs.promises, src, dest);
    };
    const res = await rollbackLastUpdate({
      repoFullName,
      backupRoot,
      platform: 'darwin',
    });
    assert.equal(res.ok, false);
    assert.equal(res.errorCode, 'ROLLBACK_FAILED');
    const info = await readMacOsAppInfo(appPath, { platform: 'darwin', skipCodesign: true });
    assert.equal(info.version, '2.0.0');
    assert.equal(
      fs.readdirSync(tmpDir).some((name) => name.includes('.gsm-rollback-')),
      false,
    );
  } finally {
    fs.promises.rename = realRename;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('rollbackLastUpdate supports quitRunningApp on macOS when target app is running', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-rollback-quit-'));
  const backupRoot = path.join(tmpDir, 'backups');
  const appPath = path.join(tmpDir, 'Demo.app');
  const repoDir = path.join(backupRoot, sanitizeRepoDirName('owner/demo'));
  const backupEntryDir = path.join(repoDir, 'bk-1');
  const backupAppPath = path.join(backupEntryDir, 'Demo.app');
  try {
    writeMacAppBundle(appPath, { version: '2.0.0', bundleId: 'com.example.demo' });
    writeMacAppBundle(backupAppPath, { version: '1.0.0', bundleId: 'com.example.demo' });
    fs.writeFileSync(
      path.join(backupEntryDir, 'backup-meta.json'),
      JSON.stringify({
        id: 'bk-1',
        repoFullName: 'owner/demo',
        type: 'macos_app',
        targetPath: appPath,
        payloadPath: backupAppPath,
        previousVersion: '1.0.0',
        replacedByVersion: '2.0.0',
        createdAt: '2026-06-05T10:00:00.000Z',
      }),
    );

    let running = true;
    let quitCalled = false;
    const quitCalls = [];
    const execFn = async (cmd, args) => {
      if (cmd === 'pgrep') {
        if (running) {
          return { stdout: '12345\n', stderr: '' };
        }
        throw Object.assign(new Error('not found'), { code: 1 });
      }
      if (cmd === 'osascript') {
        quitCalled = true;
        quitCalls.push(args);
        running = false;
        return { stdout: '', stderr: '' };
      }
      return { stdout: '', stderr: '' };
    };

    // Without quitRunningApp -> returns APP_RUNNING
    const blocked = await rollbackLastUpdate({
      repoFullName: 'owner/demo',
      backupRoot,
      platform: 'darwin',
      execFn,
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.errorCode, 'APP_RUNNING');
    assert.equal(blocked.appRunning, true);
    assert.equal(quitCalled, false);

    // With quitRunningApp -> gracefully quits and restores 1.0.0
    const restored = await rollbackLastUpdate({
      repoFullName: 'owner/demo',
      backupRoot,
      platform: 'darwin',
      quitRunningApp: true,
      quitPollIntervalMs: 5,
      quitPollTimeoutMs: 200,
      execFn,
    });
    assert.equal(restored.ok, true);
    assert.equal(quitCalled, true);
    assert.equal(restored.restoredVersion, '1.0.0');
    // Exactly one quit request, addressed to the recorded target path only.
    assert.equal(quitCalls.length, 1);
    assert.equal(quitCalls[0].at(-1), path.resolve(appPath));
    assert.equal(quitCalls[0].join(' ').includes('com.example.demo'), false);
    const info = await readMacOsAppInfo(appPath, { platform: 'darwin', skipCodesign: true });
    assert.equal(info.version, '1.0.0');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

function createRollbackFixture(prefix) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const repoFullName = 'owner/demo';
  const appPath = path.join(tmpDir, 'Demo.app');
  const backupRoot = path.join(tmpDir, 'backups');
  const backupEntryDir = path.join(backupRoot, sanitizeRepoDirName(repoFullName), 'bk-1');
  const backupAppPath = path.join(backupEntryDir, 'Demo.app');
  writeMacAppBundle(appPath, { version: '2.0.0' });
  writeMacAppBundle(backupAppPath, { version: '1.0.0' });
  fs.writeFileSync(
    path.join(backupEntryDir, 'backup-meta.json'),
    JSON.stringify({
      id: 'bk-1',
      repoFullName,
      type: 'macos_app',
      targetPath: appPath,
      payloadPath: backupAppPath,
      previousVersion: '1.0.0',
      createdAt: '2026-06-05T10:00:00.000Z',
    }),
  );
  return { tmpDir, repoFullName, appPath, backupRoot, backupAppPath, backupEntryDir };
}

test('rollbackLastUpdate aborts without touching the target when the app is still running after the graceful quit wait', async () => {
  const { tmpDir, repoFullName, appPath, backupRoot } = createRollbackFixture(
    'gsm-rollback-still-running-',
  );
  try {
    let running = true;
    const calls = [];
    const execFn = async (command, args) => {
      calls.push({ command, args });
      if (command === 'pgrep') {
        if (running) return { stdout: '4242\n', stderr: '' };
        throw Object.assign(new Error('no process'), { code: 1 });
      }
      // The quit request is accepted but the app ignores it (e.g. a save dialog).
      return { stdout: '0', stderr: '' };
    };
    const startedAt = Date.now();
    const res = await rollbackLastUpdate({
      repoFullName,
      backupRoot,
      platform: 'darwin',
      quitRunningApp: true,
      quitPollIntervalMs: 2,
      quitPollTimeoutMs: 30,
      execFn,
    });
    assert.equal(res.ok, false);
    assert.equal(res.errorCode, 'APP_RUNNING');
    assert.equal(res.appRunning, true);
    assert.match(res.error, /did not quit/);
    // Bounded wait, graceful only: exactly one quit request and no force-kill.
    assert.equal(calls.filter((call) => call.command === 'osascript').length, 1);
    assert.equal(
      calls.some((call) => /^(kill|pkill|killall)$/i.test(call.command)),
      false,
    );
    assert.ok(Date.now() - startedAt < 5000);
    // The installed app was left exactly as it was.
    const info = await readMacOsAppInfo(appPath, { platform: 'darwin', skipCodesign: true });
    assert.equal(info.version, '2.0.0');
    assert.equal(
      fs.readdirSync(tmpDir).some((name) => name.includes('.gsm-rollback-')),
      false,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('rollbackLastUpdate reports BACKUP_MISSING before asking a running app to quit', async () => {
  const { tmpDir, repoFullName, appPath, backupRoot, backupAppPath } = createRollbackFixture(
    'gsm-rollback-missing-payload-',
  );
  try {
    fs.rmSync(backupAppPath, { recursive: true, force: true });
    const calls = [];
    const execFn = async (command) => {
      calls.push(command);
      if (command === 'pgrep') return { stdout: '4242\n', stderr: '' };
      return { stdout: '', stderr: '' };
    };
    const res = await rollbackLastUpdate({
      repoFullName,
      backupRoot,
      platform: 'darwin',
      quitRunningApp: true,
      quitPollIntervalMs: 1,
      quitPollTimeoutMs: 20,
      execFn,
    });
    assert.equal(res.ok, false);
    assert.equal(res.errorCode, 'BACKUP_MISSING');
    assert.equal(res.appRunning, undefined);
    assert.equal(calls.includes('osascript'), false);
    const info = await readMacOsAppInfo(appPath, { platform: 'darwin', skipCodesign: true });
    assert.equal(info.version, '2.0.0');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('rollbackLastUpdate never inspects or quits processes on non-darwin platforms', async () => {
  const { tmpDir, repoFullName, appPath, backupRoot } =
    createRollbackFixture('gsm-rollback-platform-');
  try {
    const calls = [];
    const execFn = async (command) => {
      calls.push(command);
      return { stdout: '4242\n', stderr: '' };
    };
    const res = await rollbackLastUpdate({
      repoFullName,
      backupRoot,
      platform: 'linux',
      quitRunningApp: true,
      execFn,
    });
    assert.equal(res.ok, true);
    assert.equal(res.restoredVersion, '1.0.0');
    assert.deepEqual(calls, []);
    const info = await readMacOsAppInfo(appPath, { platform: 'linux', skipCodesign: true });
    assert.equal(info.version, '1.0.0');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('overlapping apply / rollback for the same repository are rejected with OPERATION_IN_PROGRESS and the guard is released', async () => {
  const { tmpDir, repoFullName, appPath, backupRoot } =
    createRollbackFixture('gsm-rollback-inflight-');
  try {
    let running = true;
    const execFn = async (command) => {
      if (command === 'pgrep') {
        if (running) return { stdout: '4242\n', stderr: '' };
        throw Object.assign(new Error('no process'), { code: 1 });
      }
      return { stdout: '', stderr: '' };
    };
    // First request stays in flight inside its bounded quit wait.
    const first = rollbackLastUpdate({
      repoFullName,
      backupRoot,
      platform: 'darwin',
      quitRunningApp: true,
      quitPollIntervalMs: 5,
      quitPollTimeoutMs: 150,
      execFn,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    const secondRollback = await rollbackLastUpdate({
      repoFullName,
      backupRoot,
      platform: 'darwin',
      execFn,
    });
    assert.equal(secondRollback.ok, false);
    assert.equal(secondRollback.errorCode, 'OPERATION_IN_PROGRESS');

    const overlappingApply = await applyDownloadedUpdate({
      task: {
        repoFullName,
        tagName: 'v3.0.0',
        finalPath: path.join(tmpDir, 'Demo.zip'),
        checksumStatus: 'verified',
      },
      rule: {
        local_target: { type: 'macos_app', install_path: appPath },
      },
      backupRoot,
      platform: 'darwin',
      execFn,
    });
    assert.equal(overlappingApply.ok, false);
    assert.equal(overlappingApply.errorCode, 'OPERATION_IN_PROGRESS');

    // A different repository is independent.
    const otherRepo = await rollbackLastUpdate({
      repoFullName: 'owner/other',
      backupRoot,
      platform: 'darwin',
      execFn,
    });
    assert.equal(otherRepo.errorCode, 'NO_BACKUP_FOUND');

    const firstRes = await first;
    assert.equal(firstRes.ok, false);
    assert.equal(firstRes.errorCode, 'APP_RUNNING');

    // Guard released: a subsequent request is evaluated normally again.
    const afterRes = await rollbackLastUpdate({
      repoFullName,
      backupRoot,
      platform: 'darwin',
      quitRunningApp: true,
      quitPollIntervalMs: 1,
      quitPollTimeoutMs: 10,
      execFn,
    });
    assert.equal(afterRes.errorCode, 'APP_RUNNING');
    // Unrelated repositories never take the lock (no repoFullName → no guard).
    const unbound = await applyDownloadedUpdate({
      task: { finalPath: path.join(tmpDir, 'missing.zip') },
      platform: 'darwin',
      execFn,
    });
    assert.equal(unbound.errorCode, 'FILE_NOT_FOUND');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('listAllBackups skips metadata keyed by built-in property names without breaking other repositories', async () => {
  const backupRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-list-all-backups-proto-'));
  try {
    const goodDir = path.join(backupRoot, sanitizeRepoDirName('Owner/Good'));
    fs.mkdirSync(path.join(goodDir, 'g-1'), { recursive: true });
    fs.writeFileSync(
      path.join(goodDir, 'g-1', 'backup-meta.json'),
      JSON.stringify({
        repoFullName: 'Owner/Good',
        targetPath: '/Applications/Good.app',
        payloadPath: path.join(goodDir, 'g-1', 'Good.app'),
        previousVersion: '1.0.0',
        createdAt: '2026-06-01T10:00:00.000Z',
      }),
    );
    for (const hostile of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      const dir = path.join(backupRoot, sanitizeRepoDirName(hostile));
      fs.mkdirSync(path.join(dir, 'x'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'x', 'backup-meta.json'),
        JSON.stringify({ repoFullName: hostile, previousVersion: '0.0.1' }),
      );
    }
    const grouped = await listAllBackups({ backupRoot });
    assert.deepEqual(Object.keys(grouped), ['owner/good']);
    assert.equal(Object.getPrototypeOf(grouped), null);
    assert.equal(grouped['owner/good'][0].previousVersion, '1.0.0');
  } finally {
    fs.rmSync(backupRoot, { recursive: true, force: true });
  }
});

test('extractVersionFromOutput accepts uppercase V prefix and 8-digit CalVer dates', () => {
  assert.equal(extractVersionFromOutput('DemoCLI V2.3.4'), '2.3.4');
  assert.equal(extractVersionFromOutput('wezterm 20240203'), '20240203');
  assert.equal(
    extractVersionFromOutput('wezterm 20240203-110809-5046fc22'),
    '20240203-110809-5046fc22',
  );
});

test('scanInstalledApps deduplicates Windows registry entries by display name keeping the highest non-prerelease version', async () => {
  const execMock = async (_cmd, args) => {
    const rootKey = args[1];
    if (rootKey.startsWith('HKLM\\SOFTWARE\\Microsoft')) {
      return {
        stdout: [
          'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{OLD-GUID}',
          '    DisplayName    REG_SZ    WezTerm',
          '    DisplayVersion    REG_SZ    1.0.0',
          '    InstallLocation    REG_SZ    C:\\Program Files\\WezTerm',
          '',
          'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{BETA-GUID}',
          '    DisplayName    REG_SZ    DemoApp',
          '    DisplayVersion    REG_SZ    2.1.0-beta.1',
          '    InstallLocation    REG_SZ    C:\\Program Files\\DemoApp',
          '',
        ].join('\r\n'),
        stderr: '',
      };
    }
    if (rootKey.startsWith('HKCU\\SOFTWARE\\Microsoft')) {
      return {
        stdout: [
          'HKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{NEW-GUID}',
          '    DisplayName    REG_SZ    WezTerm',
          '    DisplayVersion    REG_SZ    2.1.0',
          '    InstallLocation    REG_SZ    C:\\Users\\dev\\AppData\\Local\\Programs\\WezTerm',
          '',
          'HKEY_CURRENT_USER\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{STABLE-GUID}',
          '    DisplayName    REG_SZ    DemoApp',
          '    DisplayVersion    REG_SZ    2.1.0',
          '    InstallLocation    REG_SZ    C:\\Users\\dev\\AppData\\Local\\Programs\\DemoApp',
          '',
        ].join('\r\n'),
        stderr: '',
      };
    }
    return { stdout: '', stderr: '' };
  };

  const apps = await scanInstalledApps({ platform: 'win32', execFileAsync: execMock });
  assert.equal(apps.length, 2);
  const demo = apps.find((a) => a.display_name === 'DemoApp');
  assert.equal(demo.version, '2.1.0');
  assert.match(demo.registry_key, /\{STABLE-GUID\}/);

  const wez = apps.find((a) => a.display_name === 'WezTerm');
  assert.equal(wez.version, '2.1.0');
  assert.match(wez.registry_key, /\{NEW-GUID\}/);
});

test('applyDownloadedUpdate blocks macOS .app downgrade without touching target or creating backup', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-downgrade-mac-'));
  try {
    const appPath = path.join(tmpDir, 'Demo.app');
    const backupRoot = path.join(tmpDir, 'backups');
    const zipPath = path.join(tmpDir, 'Demo-v0.172.0.zip');
    writeMacAppBundle(appPath, { bundleId: 'com.example.demo', version: '0.174.0-pre' });
    fs.writeFileSync(zipPath, 'fake-zip');

    const { execFn, calls } = createMacExecMock({
      extractedBundle: { bundleId: 'com.example.demo', version: '0.172.0' },
      running: true,
    });

    const res = await applyDownloadedUpdate({
      task: {
        repoFullName: 'zed-industries/zed',
        tagName: 'v0.172.0',
        finalPath: zipPath,
        checksumStatus: 'verified',
      },
      rule: {
        installed_version: 'v0.174.0-pre',
        local_target: {
          type: 'macos_app',
          bundle_id: 'com.example.demo',
          install_path: appPath,
        },
      },
      backupRoot,
      quitRunningApp: true,
      platform: 'darwin',
      execFn,
    });

    assert.equal(res.ok, false);
    assert.equal(res.errorCode, 'DOWNGRADE_BLOCKED');
    assert.equal(res.installedVersion, '0.174.0-pre');
    assert.equal(res.targetVersion, '0.172.0');
    // Must not quit running app or touch installed app or create backup
    assert.equal(
      calls.some((c) => c.command === 'osascript'),
      false,
    );
    assert.equal(fs.existsSync(backupRoot), false);
    const plist = fs.readFileSync(path.join(appPath, 'Contents', 'Info.plist'), 'utf8');
    assert.match(plist, /0\.174\.0-pre/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('applyDownloadedUpdate blocks portable executable downgrade without touching binary or creating backup', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-downgrade-bin-'));
  try {
    const installedBin = path.join(tmpDir, 'demo-cli');
    const downloadedBin = path.join(tmpDir, 'demo-cli-v1.0.0');
    const backupRoot = path.join(tmpDir, 'backups');
    fs.writeFileSync(installedBin, 'binary-v2.0.0');
    fs.writeFileSync(downloadedBin, 'binary-v1.0.0');

    const res = await applyDownloadedUpdate({
      task: {
        repoFullName: 'owner/demo-cli',
        tagName: 'v1.0.0',
        finalPath: downloadedBin,
        checksumStatus: 'verified',
      },
      rule: {
        installed_version: 'v2.0.0',
        local_target: {
          type: 'executable',
          install_path: installedBin,
        },
      },
      backupRoot,
      platform: 'linux',
    });

    assert.equal(res.ok, false);
    assert.equal(res.errorCode, 'DOWNGRADE_BLOCKED');
    assert.equal(res.installedVersion, 'v2.0.0');
    assert.equal(res.targetVersion, 'v1.0.0');
    assert.equal(fs.readFileSync(installedBin, 'utf8'), 'binary-v2.0.0');
    assert.equal(fs.existsSync(backupRoot), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
