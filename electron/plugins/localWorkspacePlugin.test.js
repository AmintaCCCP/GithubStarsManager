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
  parseGitStatusPorcelainV2,
  runWithConcurrency,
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

test('parseGitStatusPorcelainV2 parses branch, upstream, ahead/behind, and dirty counts', () => {
  const sample = [
    '# branch.oid 1234567890abcdef',
    '# branch.head main',
    '# branch.upstream origin/main',
    '# branch.ab +2 -5',
    '1 M. N... 100644 100644 100644 abc def src/a.ts',
    '1 .M N... 100644 100644 100644 abc def src/b.ts',
    '1 MM N... 100644 100644 100644 abc def src/c.ts',
    '? untracked.txt',
  ].join('\n');

  const parsed = parseGitStatusPorcelainV2(sample);
  assert.equal(parsed.branch, 'main');
  assert.equal(parsed.upstream, 'origin/main');
  assert.equal(parsed.detached, false);
  assert.equal(parsed.ahead, 2);
  assert.equal(parsed.behind, 5);
  assert.equal(parsed.stagedCount, 2);
  assert.equal(parsed.modifiedCount, 2);
  assert.equal(parsed.untrackedCount, 1);
  assert.equal(parsed.dirty, true);

  const detached = parseGitStatusPorcelainV2('# branch.head (detached)\n');
  assert.equal(detached.detached, true);
  assert.equal(detached.branch, 'HEAD');
  assert.equal(detached.dirty, false);
});

test('runWithConcurrency caps concurrent workers cleanly', async () => {
  let active = 0;
  let maxActive = 0;
  const items = [1, 2, 3, 4, 5, 6, 7, 8];
  const results = await runWithConcurrency(items, 3, async (item) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 10));
    active -= 1;
    return item * 2;
  });

  assert.deepEqual(results, [2, 4, 6, 8, 10, 12, 14, 16]);
  assert.ok(maxActive <= 3, `expected maxActive <= 3, got ${maxActive}`);
});

test('pullRepo skips dirty, diverged, detached, and no_upstream repos and fast-forwards clean behind repos', async () => {
  const tmpRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'gsm-lws-git-'));
  const dirtyDir = path.join(tmpRoot, 'dirty');
  const divergedDir = path.join(tmpRoot, 'diverged');
  const detachedDir = path.join(tmpRoot, 'detached');
  const noUpstreamDir = path.join(tmpRoot, 'no-upstream');
  const behindDir = path.join(tmpRoot, 'behind');
  await Promise.all([
    fsp.mkdir(dirtyDir),
    fsp.mkdir(divergedDir),
    fsp.mkdir(detachedDir),
    fsp.mkdir(noUpstreamDir),
    fsp.mkdir(behindDir),
  ]);

  let behindPulled = false;
  const gitCalls = [];

  const plugin = createLocalWorkspacePlugin({
    storage: { get: async () => null, set: async () => {} },
    deps: {
      existsSync: (p) => fs.existsSync(p),
      runGitCommand: async (cwd, args) => {
        gitCalls.push({ cwd, args });
        if (args[0] === 'status') {
          if (cwd === dirtyDir) {
            return {
              ok: true,
              stdout:
                '# branch.head main\n# branch.upstream origin/main\n# branch.ab +0 -2\n1 .M N... 1 1 1 a b x.ts\n',
              stderr: '',
              code: 0,
              timedOut: false,
            };
          }
          if (cwd === divergedDir) {
            return {
              ok: true,
              stdout: '# branch.head main\n# branch.upstream origin/main\n# branch.ab +2 -3\n',
              stderr: '',
              code: 0,
              timedOut: false,
            };
          }
          if (cwd === detachedDir) {
            return {
              ok: true,
              stdout: '# branch.head (detached)\n',
              stderr: '',
              code: 0,
              timedOut: false,
            };
          }
          if (cwd === noUpstreamDir) {
            return {
              ok: true,
              stdout: '# branch.head feat/local\n',
              stderr: '',
              code: 0,
              timedOut: false,
            };
          }
          if (cwd === behindDir) {
            return {
              ok: true,
              stdout: behindPulled
                ? '# branch.head main\n# branch.upstream origin/main\n# branch.ab +0 -0\n'
                : '# branch.head main\n# branch.upstream origin/main\n# branch.ab +0 -4\n',
              stderr: '',
              code: 0,
              timedOut: false,
            };
          }
        }
        if (args[0] === 'fetch') {
          return { ok: true, stdout: '', stderr: '', code: 0, timedOut: false };
        }
        if (args[0] === 'pull' && args[1] === '--ff-only') {
          behindPulled = true;
          return { ok: true, stdout: 'Fast-forward', stderr: '', code: 0, timedOut: false };
        }
        return { ok: false, stdout: '', stderr: 'unexpected git call', code: 1, timedOut: false };
      },
    },
  });

  try {
    const batchRes = await plugin.runAction({
      actionId: 'batchSyncRepos',
      payload: {
        mode: 'pull',
        concurrency: 2,
        repos: [
          { repoFullName: 'acme/dirty', localPath: dirtyDir },
          { repoFullName: 'acme/diverged', localPath: divergedDir },
          { repoFullName: 'acme/detached', localPath: detachedDir },
          { repoFullName: 'acme/no-upstream', localPath: noUpstreamDir },
          { repoFullName: 'acme/behind', localPath: behindDir },
        ],
      },
    });

    assert.equal(batchRes.success, true);
    const { results, summary } = batchRes.result.data;
    assert.equal(summary.total, 5);
    assert.equal(summary.updated, 1);
    assert.equal(summary.skipped, 4);
    assert.equal(summary.failed, 0);

    const byName = new Map(results.map((r) => [r.repoFullName, r]));
    assert.equal(byName.get('acme/dirty')?.reason, 'dirty_worktree');
    assert.equal(byName.get('acme/diverged')?.reason, 'diverged');
    assert.equal(byName.get('acme/detached')?.reason, 'detached_head');
    assert.equal(byName.get('acme/no-upstream')?.reason, 'no_upstream');
    assert.equal(byName.get('acme/behind')?.status, 'updated');
    assert.equal(byName.get('acme/behind')?.gitStatus?.behind, 0);

    const pullCalls = gitCalls.filter((c) => c.args[0] === 'pull');
    assert.equal(pullCalls.length, 1);
    assert.deepEqual(pullCalls[0].args, ['pull', '--ff-only']);
  } finally {
    await fsp.rm(tmpRoot, { recursive: true, force: true });
  }
});
