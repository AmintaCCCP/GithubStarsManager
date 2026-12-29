'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const {
  LOCAL_WORKSPACE_PLUGIN_ID,
  parseGitRemoteFullName,
  parseGitConfigOrigin,
  parseGitHeadBranch,
  scanWorkspaceDirectories,
  detectAvailableTools,
  createLocalWorkspacePlugin,
} = require('./localWorkspacePlugin');

test('parseGitRemoteFullName handles HTTPS, SSH, and self-hosted Git URLs', () => {
  assert.equal(parseGitRemoteFullName('https://github.com/Owner/Repo.git'), 'owner/repo');
  assert.equal(parseGitRemoteFullName('https://github.com/Owner/Repo/'), 'owner/repo');
  assert.equal(parseGitRemoteFullName('git@github.com:Owner/Repo.git'), 'owner/repo');
  assert.equal(parseGitRemoteFullName('ssh://git@git.corp.local/team/my-tool.git'), 'team/my-tool');
  assert.equal(parseGitRemoteFullName('not-a-url'), null);
});

test('parseGitConfigOrigin extracts remote origin URL', () => {
  const sample = `
[core]
  repositoryformatversion = 0
[remote "upstream"]
  url = https://github.com/other/repo.git
[remote "origin"]
  url = git@github.com:AmintaCCCP/GithubStarsManager.git
  fetch = +refs/heads/*:refs/remotes/origin/*
`;
  assert.equal(parseGitConfigOrigin(sample), 'git@github.com:AmintaCCCP/GithubStarsManager.git');
  assert.equal(parseGitConfigOrigin('[core]\n  bare = false\n'), null);
});

test('parseGitHeadBranch parses branch refs and detached HEAD SHAs', () => {
  assert.equal(parseGitHeadBranch('ref: refs/heads/main\n'), 'main');
  assert.equal(parseGitHeadBranch('ref: refs/heads/feat/batch-6\n'), 'feat/batch-6');
  assert.equal(parseGitHeadBranch('0123456789abcdef0123456789abcdef01234567\n'), '0123456');
  assert.equal(parseGitHeadBranch(''), 'HEAD');
});

test('scanWorkspaceDirectories finds nested git repos and skips node_modules', async () => {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'gsm-local-ws-'));
  try {
    const repoA = path.join(tmpRoot, 'alpha');
    const repoB = path.join(tmpRoot, 'group', 'beta');
    const ignoredRepo = path.join(tmpRoot, 'node_modules', 'ignored');

    await fsp.mkdir(path.join(repoA, '.git'), { recursive: true });
    await fsp.writeFile(
      path.join(repoA, '.git', 'config'),
      '[remote "origin"]\n  url = https://github.com/Acme/Alpha.git\n',
    );
    await fsp.writeFile(path.join(repoA, '.git', 'HEAD'), 'ref: refs/heads/main\n');

    await fsp.mkdir(path.join(repoB, '.git'), { recursive: true });
    await fsp.writeFile(
      path.join(repoB, '.git', 'config'),
      '[remote "origin"]\n  url = git@github.com:Acme/Beta.git\n',
    );
    await fsp.writeFile(path.join(repoB, '.git', 'HEAD'), 'ref: refs/heads/dev\n');

    await fsp.mkdir(path.join(ignoredRepo, '.git'), { recursive: true });
    await fsp.writeFile(
      path.join(ignoredRepo, '.git', 'config'),
      '[remote "origin"]\n  url = https://github.com/Acme/Ignored.git\n',
    );

    const found = await scanWorkspaceDirectories([tmpRoot]);
    const byName = new Map(found.map((r) => [r.fullName, r]));

    assert.equal(found.length, 2);
    assert.equal(byName.get('acme/alpha')?.branch, 'main');
    assert.equal(byName.get('acme/beta')?.branch, 'dev');
    assert.equal(byName.has('acme/ignored'), false);
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('detectAvailableTools reports available editors and terminals via DI', async () => {
  const result = await detectAvailableTools({
    platform: 'linux',
    execFileAsync: async (_cmd, args) =>
      args[0] === 'code' || args[0] === 'kitty' ? '/usr/bin/tool' : null,
    existsSync: () => false,
  });

  const vscode = result.editors.find((e) => e.id === 'vscode');
  const cursor = result.editors.find((e) => e.id === 'cursor');
  const kitty = result.terminals.find((t) => t.id === 'kitty');

  assert.equal(vscode?.available, true);
  assert.equal(cursor?.available, false);
  assert.equal(kitty?.available, true);
});

test('createLocalWorkspacePlugin persists config, launches with shell:false, and guards cloneRepo', async () => {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'gsm-ws-plugin-'));
  const existingDir = path.join(tmpRoot, 'existing-repo');
  await fsp.mkdir(existingDir, { recursive: true });

  const store = new Map();
  const spawned = [];

  const plugin = createLocalWorkspacePlugin({
    storage: {
      get: async (key) => store.get(key) ?? null,
      set: async (key, val) => {
        store.set(key, val);
      },
    },
    deps: {
      platform: 'linux',
      existsSync: (p) => fs.existsSync(p),
      spawn: (cmd, args, opts) => {
        spawned.push({ cmd, args, opts });
        const child = new EventEmitter();
        child.unref = () => {};
        child.stderr = new EventEmitter();
        process.nextTick(() => child.emit('close', 0));
        return child;
      },
    },
  });

  try {
    assert.equal(LOCAL_WORKSPACE_PLUGIN_ID, 'builtin.local-workspace');

    const saveRes = await plugin.runAction({
      actionId: 'saveConfig',
      payload: {
        roots: [tmpRoot],
        preferredEditor: 'vscode',
        preferredTerminal: 'default',
        defaultCloneDir: tmpRoot,
      },
    });
    assert.equal(saveRes.success, true);
    assert.deepEqual(saveRes.result.data.roots, [path.resolve(tmpRoot)]);

    const openRes = await plugin.runAction({
      actionId: 'openInEditor',
      payload: { localPath: existingDir, editorId: 'vscode' },
    });
    assert.equal(openRes.success, true);
    assert.equal(spawned[0].cmd, 'code');
    assert.equal(spawned[0].opts.shell, false);

    // Rejects flag-injection clone URL
    const badUrlRes = await plugin.runAction({
      actionId: 'cloneRepo',
      payload: { cloneUrl: '--upload-pack=evil', repoName: 'demo' },
    });
    assert.equal(badUrlRes.success, false);

    // Refuses to overwrite existing directory
    const existsRes = await plugin.runAction({
      actionId: 'cloneRepo',
      payload: {
        cloneUrl: 'https://github.com/acme/existing-repo.git',
        repoName: 'existing-repo',
      },
    });
    assert.equal(existsRes.success, false);
    assert.match(existsRes.error.message, /already exists/i);

    // Clones safely with '--' separator and shell: false
    const cloneRes = await plugin.runAction({
      actionId: 'cloneRepo',
      payload: {
        cloneUrl: 'https://github.com/acme/fresh-repo.git',
        repoName: 'fresh-repo',
      },
    });
    assert.equal(cloneRes.success, true);
    const gitCall = spawned.find((c) => c.cmd === 'git');
    assert.ok(gitCall);
    assert.equal(gitCall.args[0], 'clone');
    assert.equal(gitCall.args[1], '--');
    assert.equal(gitCall.opts.shell, false);
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('scanWorkspaceDirectories detailed mode reports valid, missing, and non-directory roots and expands tilde paths', async () => {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'gsm-lws-detail-'));
  const filePath = path.join(tmpRoot, 'not-a-dir.txt');
  const missingPath = path.join(tmpRoot, 'does-not-exist');
  try {
    await fsp.writeFile(filePath, 'hello', 'utf8');
    const result = await scanWorkspaceDirectories([tmpRoot, filePath, missingPath], {
      detailed: true,
    });
    assert.ok(Array.isArray(result.repos));
    assert.equal(result.rootStatuses.length, 3);
    assert.equal(result.rootStatuses[0].valid, true);
    assert.equal(result.rootStatuses[1].valid, false);
    assert.equal(result.rootStatuses[1].reason, 'not_directory');
    assert.equal(result.rootStatuses[2].valid, false);
    assert.equal(result.rootStatuses[2].reason, 'not_found');
    assert.equal(result.invalidRoots.length, 2);
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('openInEditor returns failure when spawn emits ENOENT error', async () => {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'gsm-lws-enoent-'));
  const store = new Map();
  let spawnCalled = false;
  let spawnCmd = null;
  try {
    const plugin = createLocalWorkspacePlugin({
      storage: {
        get: async (key) => store.get(key) ?? null,
        set: async (key, val) => {
          store.set(key, val);
        },
      },
      deps: {
        platform: 'linux',
        existsSync: (p) => fs.existsSync(p),
        spawn: (cmd) => {
          spawnCalled = true;
          spawnCmd = cmd;
          const proc = new EventEmitter();
          proc.unref = () => {};
          process.nextTick(() => {
            const err = new Error('spawn code ENOENT');
            err.code = 'ENOENT';
            proc.emit('error', err);
          });
          return proc;
        },
      },
    });
    const res = await plugin.runAction({
      actionId: 'openInEditor',
      payload: { localPath: tmpRoot, editorId: 'vscode' },
    });
    assert.equal(spawnCalled, true);
    assert.equal(spawnCmd, 'code');
    assert.equal(res.success, false);
    assert.match(res.error.message, /ENOENT/i);
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  }
});
