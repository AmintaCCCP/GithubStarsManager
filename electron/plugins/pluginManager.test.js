const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { createPluginManager } = require('./pluginManager');

function createWorkspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugins-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function writePlugin(root, directoryName, manifest, files = {}) {
  const directory = path.join(root, directoryName);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifest));
  for (const [relativePath, content] of Object.entries(files)) {
    const target = path.join(directory, relativePath);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  return directory;
}

function validManifest(id, overrides = {}) {
  return {
    manifestVersion: 1,
    id,
    name: id,
    version: '1.0.0',
    apiVersion: '1',
    main: 'worker.js',
    permissions: [],
    contributes: {},
    ...overrides,
  };
}

test('scans valid first-level plugin directories without exposing absolute paths', (t) => {
  const root = createWorkspace(t);
  writePlugin(root, 'markdown', validManifest('com.example.markdown'), {
    'worker.js': 'module.exports = {};',
  });

  const result = createPluginManager({ pluginsRoot: root }).scan();

  assert.deepEqual(result.invalidPlugins, []);
  assert.equal(result.plugins.length, 1);
  assert.deepEqual(result.plugins[0], {
    directoryName: 'markdown',
    manifest: validManifest('com.example.markdown'),
  });
  assert.equal(JSON.stringify(result).includes(root), false);
});

test('reports damaged plugins without preventing valid plugins from loading', (t) => {
  const root = createWorkspace(t);
  writePlugin(root, 'valid', validManifest('com.example.valid'), { 'worker.js': '' });
  const damaged = path.join(root, 'damaged');
  fs.mkdirSync(damaged);
  fs.writeFileSync(path.join(damaged, 'manifest.json'), '{broken');
  fs.mkdirSync(path.join(root, 'missing-manifest'));

  const result = createPluginManager({ pluginsRoot: root }).scan();

  assert.deepEqual(
    result.plugins.map((plugin) => plugin.manifest.id),
    ['com.example.valid'],
  );
  assert.deepEqual(
    result.invalidPlugins.map((plugin) => [plugin.directoryName, plugin.code]),
    [
      ['damaged', 'MANIFEST_JSON_INVALID'],
      ['missing-manifest', 'MANIFEST_NOT_FOUND'],
    ],
  );
});

test('rejects duplicate plugin ids deterministically', (t) => {
  const root = createWorkspace(t);
  writePlugin(root, 'alpha', validManifest('com.example.duplicate'), { 'worker.js': '' });
  writePlugin(root, 'beta', validManifest('com.example.duplicate'), { 'worker.js': '' });

  const result = createPluginManager({ pluginsRoot: root }).scan();

  assert.deepEqual(
    result.plugins.map((plugin) => plugin.directoryName),
    ['alpha'],
  );
  assert.deepEqual(result.invalidPlugins, [
    {
      directoryName: 'beta',
      code: 'PLUGIN_ID_DUPLICATE',
      message: "Plugin id 'com.example.duplicate' is already provided by 'alpha'",
    },
  ]);
});

test('rejects escaping, missing, and directory entry paths', (t) => {
  const root = createWorkspace(t);
  fs.writeFileSync(path.join(root, 'outside.js'), '');
  writePlugin(root, 'escape', validManifest('com.example.escape', { main: '../outside.js' }));
  writePlugin(root, 'missing', validManifest('com.example.missing'));
  writePlugin(root, 'directory', validManifest('com.example.directory', { main: 'runtime' }), {
    'runtime/.keep': '',
  });

  const result = createPluginManager({ pluginsRoot: root }).scan();

  assert.deepEqual(
    result.invalidPlugins.map((plugin) => [plugin.directoryName, plugin.code]),
    [
      ['directory', 'PLUGIN_ENTRY_NOT_FILE'],
      ['escape', 'PLUGIN_ENTRY_OUTSIDE_DIRECTORY'],
      ['missing', 'PLUGIN_ENTRY_NOT_FOUND'],
    ],
  );
});

test('scanning reads metadata but never executes plugin code', (t) => {
  const root = createWorkspace(t);
  const marker = path.join(root, 'executed.txt');
  writePlugin(root, 'side-effect', validManifest('com.example.side-effect'), {
    'worker.js': `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed');`,
  });

  const result = createPluginManager({ pluginsRoot: root }).scan();

  assert.equal(result.plugins.length, 1);
  assert.equal(fs.existsSync(marker), false);
});

test('reuses cached discovery for lookups and scan explicitly refreshes it', async (t) => {
  const root = createWorkspace(t);
  writePlugin(
    root,
    'page',
    validManifest('com.example.cached', {
      main: undefined,
      contributes: { pages: [{ id: 'dashboard', title: 'Dashboard', entry: 'index.html' }] },
    }),
    { 'index.html': '<!doctype html>' },
  );
  const manager = createPluginManager({ pluginsRoot: root });
  const originalRead = fs.readFileSync;
  let manifestReads = 0;
  fs.readFileSync = function (...args) {
    if (String(args[0]).endsWith('manifest.json')) manifestReads += 1;
    return originalRead.apply(this, args);
  };
  t.after(() => {
    fs.readFileSync = originalRead;
  });

  manager.scan();
  await manager.getPage('com.example.cached', 'dashboard');
  await manager.getPage('com.example.cached', 'dashboard');
  assert.equal(manifestReads, 1);
  manager.scan();
  assert.equal(manifestReads, 2);
});

test('rejects page entry paths that escape or do not exist', (t) => {
  const root = createWorkspace(t);
  const pageManifest = validManifest('com.example.page', {
    main: undefined,
    contributes: {
      pages: [{ id: 'dashboard', title: 'Dashboard', entry: '../outside.html' }],
    },
  });
  delete pageManifest.main;
  writePlugin(root, 'page', pageManifest);

  const result = createPluginManager({ pluginsRoot: root }).scan();
  assert.equal(result.invalidPlugins[0].code, 'PLUGIN_ENTRY_OUTSIDE_DIRECTORY');
});

test('rejects symlinked plugin directories and entry files that escape the plugin root', (t) => {
  const root = createWorkspace(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-outside-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.writeFileSync(path.join(outside, 'worker.js'), '');
  fs.writeFileSync(
    path.join(outside, 'manifest.json'),
    JSON.stringify(validManifest('com.example.linked-directory')),
  );

  const directoryLink = path.join(root, 'linked-directory');
  const entryDirectory = writePlugin(
    root,
    'linked-entry',
    validManifest('com.example.linked-entry'),
  );
  try {
    fs.symlinkSync(outside, directoryLink, 'junction');
    fs.symlinkSync(path.join(outside, 'worker.js'), path.join(entryDirectory, 'worker.js'), 'file');
  } catch (error) {
    t.skip(`Symlink creation is unavailable: ${error.message}`);
    return;
  }

  const result = createPluginManager({ pluginsRoot: root }).scan();
  assert.deepEqual(
    result.invalidPlugins.map((plugin) => [plugin.directoryName, plugin.code]),
    [
      ['linked-directory', 'PLUGIN_DIRECTORY_OUTSIDE_ROOT'],
      ['linked-entry', 'PLUGIN_ENTRY_OUTSIDE_DIRECTORY'],
    ],
  );
});

function createFakeRuntime(events, actionResult = { type: 'text', content: 'ok' }) {
  return {
    async activate() {
      events.push('activate');
    },
    async deactivate() {
      events.push('deactivate');
    },
    async runAction(input) {
      events.push(['runAction', input]);
      return actionResult;
    },
    async runProcessor(input) {
      events.push(['runProcessor', input]);
      return { repositories: [] };
    },
    async runReleaseProcessor(input) {
      events.push(['runReleaseProcessor', input]);
      return { recommendedAssetId: 3, confidence: 0.9, reason: 'Windows x64' };
    },
    async runExporter(input) {
      events.push(['runExporter', input]);
      return { content: '# Export' };
    },
    terminate() {
      events.push('terminate');
    },
  };
}

test('requires exact permission confirmation before enabling and persists lifecycle state', async (t) => {
  const root = createWorkspace(t);
  const statePath = path.join(root, '..', `${path.basename(root)}-state.json`);
  t.after(() => fs.rmSync(statePath, { force: true }));
  writePlugin(
    root,
    'exporter',
    validManifest('com.example.exporter', {
      permissions: ['repositories:read'],
      contributes: {
        repositoryActions: [{ id: 'export', title: 'Export', placement: 'bulk-toolbar' }],
      },
    }),
    { 'worker.js': '' },
  );
  const events = [];
  const manager = createPluginManager({
    pluginsRoot: root,
    statePath,
    runtimeFactory: () => createFakeRuntime(events),
  });

  assert.equal((await manager.list()).plugins[0].status, 'disabled');
  assert.equal(
    (await manager.enable('com.example.exporter', [])).error.code,
    'PLUGIN_PERMISSION_CONFIRMATION_REQUIRED',
  );
  assert.deepEqual(await manager.enable('com.example.exporter', ['repositories:read']), {
    success: true,
  });
  assert.equal((await manager.list()).plugins[0].status, 'active');
  assert.deepEqual(events, ['activate']);

  assert.deepEqual(await manager.disable('com.example.exporter'), { success: true });
  assert.equal((await manager.list()).plugins[0].status, 'disabled');
  assert.deepEqual(events, ['activate', 'deactivate']);
  assert.equal(
    JSON.parse(fs.readFileSync(statePath, 'utf8')).plugins['com.example.exporter'].enabled,
    false,
  );
});

test('rejects duplicated or unknown granted permissions instead of enabling', async (t) => {
  const root = createWorkspace(t);
  const statePath = path.join(root, '..', `${path.basename(root)}-state.json`);
  t.after(() => fs.rmSync(statePath, { force: true }));
  writePlugin(
    root,
    'duplicates',
    validManifest('com.example.duplicates', {
      permissions: ['repositories:read', 'ai:invoke'],
    }),
    { 'worker.js': '' },
  );
  const events = [];
  const manager = createPluginManager({
    pluginsRoot: root,
    statePath,
    runtimeFactory: () => createFakeRuntime(events),
  });

  const duplicated = await manager.enable('com.example.duplicates', [
    'repositories:read',
    'repositories:read',
  ]);
  assert.equal(duplicated.error.code, 'PLUGIN_PERMISSION_CONFIRMATION_REQUIRED');
  const unknown = await manager.enable('com.example.duplicates', ['repositories:read', 'made:up']);
  assert.equal(unknown.error.code, 'PLUGIN_PERMISSION_CONFIRMATION_REQUIRED');
  assert.deepEqual(events, []);

  assert.deepEqual(
    await manager.enable('com.example.duplicates', ['repositories:read', 'ai:invoke']),
    { success: true },
  );
  assert.deepEqual(events, ['activate']);
});

test('coalesces concurrent activation requests for the same plugin', async (t) => {
  const root = createWorkspace(t);
  const statePath = path.join(root, '..', `${path.basename(root)}-state.json`);
  t.after(() => fs.rmSync(statePath, { force: true }));
  writePlugin(root, 'shared', validManifest('com.example.shared'), { 'worker.js': '' });
  const events = [];
  let runtimeCount = 0;
  const manager = createPluginManager({
    pluginsRoot: root,
    statePath,
    runtimeFactory: () => {
      runtimeCount += 1;
      return createFakeRuntime(events);
    },
  });

  const [first, second] = await Promise.all([
    manager.enable('com.example.shared', []),
    manager.enable('com.example.shared', []),
  ]);

  assert.deepEqual(first, { success: true });
  assert.deepEqual(second, { success: true });
  assert.equal(runtimeCount, 1);
  assert.deepEqual(events, ['activate']);
});

test('concurrent enable waits for a failing in-flight activation instead of reporting success', async (t) => {
  const root = createWorkspace(t);
  const statePath = path.join(root, '..', `${path.basename(root)}-state.json`);
  t.after(() => fs.rmSync(statePath, { force: true }));
  writePlugin(root, 'failing', validManifest('com.example.failing'), { 'worker.js': '' });
  let releaseActivation;
  const gate = new Promise((resolve) => {
    releaseActivation = resolve;
  });
  const manager = createPluginManager({
    pluginsRoot: root,
    statePath,
    runtimeFactory: () => ({
      async activate() {
        await gate;
        throw Object.assign(new Error('startup failed'), { code: 'PLUGIN_RUNTIME_ERROR' });
      },
      terminate() {},
    }),
  });

  const first = manager.enable('com.example.failing', []);
  const second = manager.enable('com.example.failing', []);
  releaseActivation();
  const [left, right] = await Promise.all([first, second]);
  assert.equal(left.success, false);
  assert.equal(right.success, false);
  assert.equal(left.error.code, 'PLUGIN_RUNTIME_ERROR');
  assert.equal(right.error.code, 'PLUGIN_RUNTIME_ERROR');
  assert.equal((await manager.list()).plugins[0].status, 'error');
});

test('never leaves an active Worker when a plugin is disabled during activation', async (t) => {
  const root = createWorkspace(t);
  const statePath = path.join(root, '..', `${path.basename(root)}-state.json`);
  t.after(() => fs.rmSync(statePath, { force: true }));
  writePlugin(root, 'slow', validManifest('com.example.slow'), { 'worker.js': '' });
  const events = [];
  let releaseActivation;
  const gate = new Promise((resolve) => {
    releaseActivation = resolve;
  });
  const manager = createPluginManager({
    pluginsRoot: root,
    statePath,
    runtimeFactory: () => ({
      async activate() {
        events.push('activate');
        await gate;
        events.push('activated');
      },
      async deactivate() {
        events.push('deactivate');
      },
      async runAction() {
        return { type: 'text', content: 'ok' };
      },
      terminate() {
        events.push('terminate');
      },
    }),
  });

  const enabling = manager.enable('com.example.slow', []);
  releaseActivation();
  const disabled = await manager.disable('com.example.slow');

  assert.deepEqual(await enabling, { success: true });
  assert.deepEqual(disabled, { success: true });
  assert.deepEqual(events, ['activate', 'activated', 'deactivate']);
  assert.equal((await manager.list()).plugins[0].status, 'disabled');
});

test('serializes overlapping enable and disable so a later disable wins', async (t) => {
  const root = createWorkspace(t);
  const statePath = path.join(root, '..', `${path.basename(root)}-state.json`);
  t.after(() => fs.rmSync(statePath, { force: true }));
  writePlugin(root, 'overlap', validManifest('com.example.overlap'), { 'worker.js': '' });
  const events = [];
  let releaseDisable;
  const gate = new Promise((resolve) => {
    releaseDisable = resolve;
  });
  const manager = createPluginManager({
    pluginsRoot: root,
    statePath,
    runtimeFactory: () => ({
      async activate() {
        events.push('activate');
      },
      async deactivate() {
        events.push('deactivate-start');
        await gate;
        events.push('deactivate-end');
      },
      terminate() {
        events.push('terminate');
      },
    }),
  });

  assert.deepEqual(await manager.enable('com.example.overlap', []), { success: true });
  const disabling = manager.disable('com.example.overlap');
  const reenabled = manager.enable('com.example.overlap', []);
  releaseDisable();
  assert.deepEqual(await disabling, { success: true });
  assert.deepEqual(await reenabled, { success: true });
  assert.deepEqual(events, ['activate', 'deactivate-start', 'deactivate-end', 'activate']);
  assert.equal((await manager.list()).plugins[0].status, 'active');
});

test('restores enabled plugins and disables them when permissions change', async (t) => {
  const root = createWorkspace(t);
  const statePath = path.join(root, '..', `${path.basename(root)}-state.json`);
  t.after(() => fs.rmSync(statePath, { force: true }));
  writePlugin(root, 'plugin', validManifest('com.example.restore'), { 'worker.js': '' });
  fs.writeFileSync(
    statePath,
    JSON.stringify({
      version: 1,
      plugins: {
        'com.example.restore': { enabled: true, grantedPermissions: [] },
      },
    }),
  );
  const restoredEvents = [];
  const restored = createPluginManager({
    pluginsRoot: root,
    statePath,
    runtimeFactory: () => createFakeRuntime(restoredEvents),
  });
  await restored.initialize();
  assert.deepEqual(restoredEvents, ['activate']);

  const manifestPath = path.join(root, 'plugin', 'manifest.json');
  const changed = validManifest('com.example.restore', { permissions: ['storage'] });
  fs.writeFileSync(manifestPath, JSON.stringify(changed));
  const changedManager = createPluginManager({
    pluginsRoot: root,
    statePath,
    runtimeFactory: () => createFakeRuntime([]),
  });
  const listed = await changedManager.list();
  assert.equal(listed.plugins[0].enabled, false);
  assert.equal(listed.plugins[0].lastError.code, 'PLUGIN_PERMISSIONS_CHANGED');
});

test('runs only declared actions for active plugins with sanitized repository data', async (t) => {
  const root = createWorkspace(t);
  const statePath = path.join(root, '..', `${path.basename(root)}-state.json`);
  t.after(() => fs.rmSync(statePath, { force: true }));
  writePlugin(
    root,
    'actions',
    validManifest('com.example.actions', {
      permissions: ['repositories:read'],
      contributes: {
        repositoryActions: [{ id: 'export', title: 'Export', placement: 'bulk-toolbar' }],
      },
    }),
    { 'worker.js': '' },
  );
  const events = [];
  const manager = createPluginManager({
    pluginsRoot: root,
    statePath,
    runtimeFactory: () => createFakeRuntime(events),
  });
  await manager.enable('com.example.actions', ['repositories:read']);

  const missing = await manager.runAction({
    pluginId: 'com.example.actions',
    actionId: 'missing',
    repositories: [],
  });
  assert.equal(missing.error.code, 'PLUGIN_ACTION_NOT_FOUND');

  const result = await manager.runAction({
    pluginId: 'com.example.actions',
    actionId: 'export',
    repositories: [
      {
        id: 1,
        name: 'project',
        full_name: 'owner/project',
        description: null,
        html_url: 'https://github.com/owner/project',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        pushed_at: '2026-01-01T00:00:00Z',
        owner: { login: 'owner', avatar_url: 'private' },
        topics: [],
        token: 'must not cross',
      },
    ],
  });
  assert.deepEqual(result, { success: true, result: { type: 'text', content: 'ok' } });
  const actionInput = events.find((event) => Array.isArray(event))[1];
  assert.equal('token' in actionInput.repositories[0], false);
  assert.equal('avatar_url' in actionInput.repositories[0].owner, false);
});

test('disables a plugin before uninstalling only its validated directory', async (t) => {
  const root = createWorkspace(t);
  const statePath = path.join(root, '..', `${path.basename(root)}-state.json`);
  t.after(() => fs.rmSync(statePath, { force: true }));
  const pluginDirectory = writePlugin(root, 'remove-me', validManifest('com.example.remove'), {
    'worker.js': '',
  });
  const sibling = path.join(root, 'keep.txt');
  fs.writeFileSync(sibling, 'keep');
  const events = [];
  const manager = createPluginManager({
    pluginsRoot: root,
    statePath,
    runtimeFactory: () => createFakeRuntime(events),
  });
  await manager.enable('com.example.remove', []);

  assert.deepEqual(await manager.uninstall('com.example.remove'), {
    success: true,
    dataRemoved: false,
  });
  assert.deepEqual(events, ['activate', 'deactivate']);
  assert.equal(fs.existsSync(pluginDirectory), false);
  assert.equal(fs.readFileSync(sibling, 'utf8'), 'keep');
  assert.equal((await manager.list()).plugins.length, 0);
});

test('keeps or deletes isolated plugin storage and logs according to uninstall choice', async (t) => {
  const workspace = createWorkspace(t);
  const pluginsRoot = path.join(workspace, 'plugins');
  const dataRoot = path.join(workspace, 'plugin-data');
  const logsRoot = path.join(workspace, 'plugin-logs');
  const statePath = path.join(workspace, 'plugins-state.json');
  writePlugin(
    pluginsRoot,
    'keep-data',
    validManifest('com.example.keep-data', { permissions: ['storage'] }),
    {
      'worker.js': '',
    },
  );
  writePlugin(
    pluginsRoot,
    'wipe-data',
    validManifest('com.example.wipe-data', { permissions: ['storage'] }),
    {
      'worker.js': '',
    },
  );
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.mkdirSync(logsRoot, { recursive: true });
  fs.writeFileSync(path.join(dataRoot, 'com.example.keep-data.json'), '{"settings":true}\n');
  fs.writeFileSync(path.join(logsRoot, 'com.example.keep-data.log'), 'keep\n');
  fs.writeFileSync(path.join(dataRoot, 'com.example.wipe-data.json'), '{"settings":true}\n');
  fs.writeFileSync(path.join(logsRoot, 'com.example.wipe-data.log'), 'wipe\n');
  fs.writeFileSync(path.join(logsRoot, 'com.example.wipe-data.log.1'), 'rotated\n');
  const manager = createPluginManager({
    pluginsRoot,
    statePath,
    dataRoot,
    logsRoot,
    runtimeFactory: () => createFakeRuntime([]),
  });
  await manager.enable('com.example.keep-data', ['storage']);
  await manager.enable('com.example.wipe-data', ['storage']);

  assert.deepEqual(await manager.uninstall('com.example.keep-data', false), {
    success: true,
    dataRemoved: false,
  });
  assert.equal(fs.existsSync(path.join(dataRoot, 'com.example.keep-data.json')), true);
  assert.equal(fs.existsSync(path.join(logsRoot, 'com.example.keep-data.log')), true);

  assert.deepEqual(await manager.uninstall('com.example.wipe-data', true), {
    success: true,
    dataRemoved: true,
  });
  assert.equal(fs.existsSync(path.join(dataRoot, 'com.example.wipe-data.json')), false);
  assert.equal(fs.existsSync(path.join(logsRoot, 'com.example.wipe-data.log')), false);
  assert.equal(fs.existsSync(path.join(logsRoot, 'com.example.wipe-data.log.1')), false);
  assert.equal(
    (await manager.uninstall('com.example.wipe-data', 'yes')).error.code,
    'PLUGIN_UNINSTALL_OPTIONS_INVALID',
  );
});

test('does not disable a plugin when a release snapshot is invalid', async (t) => {
  const root = createWorkspace(t);
  const statePath = path.join(root, '..', `${path.basename(root)}-state.json`);
  t.after(() => fs.rmSync(statePath, { force: true }));
  writePlugin(
    root,
    'release',
    validManifest('com.example.release', {
      permissions: ['releases:read'],
      contributes: { releaseProcessors: [{ id: 'recommend', title: 'Recommend' }] },
    }),
    { 'worker.js': '' },
  );
  const events = [];
  const manager = createPluginManager({
    pluginsRoot: root,
    statePath,
    runtimeFactory: () => createFakeRuntime(events),
  });
  await manager.enable('com.example.release', ['releases:read']);
  const result = await manager.runReleaseProcessor({
    pluginId: 'com.example.release',
    processorId: 'recommend',
    release: {
      id: 20,
      tag_name: 'v1',
      published_at: '2026-01-01',
      html_url: 'https://github.com/owner/project/releases/tag/v1',
      repository: { id: 1, full_name: 'owner/project', name: 'project' },
      assets: [
        {
          id: 21,
          name: 'app.zip',
          size: 1,
          download_count: 0,
          browser_download_url: 'https://evil.example/app.zip',
          content_type: 'application/zip',
          created_at: '2026-01-01',
          updated_at: '2026-01-01',
        },
      ],
    },
  });
  assert.equal(result.success, false);
  assert.equal(result.error.code, 'PLUGIN_SNAPSHOT_INVALID');
  assert.equal((await manager.list()).plugins[0].status, 'active');
  assert.deepEqual(events, ['activate']);
});

test('runs declared processors and exporters for active plugins', async (t) => {
  const root = createWorkspace(t);
  const statePath = path.join(root, '..', `${path.basename(root)}-state.json`);
  t.after(() => fs.rmSync(statePath, { force: true }));
  writePlugin(
    root,
    'tools',
    validManifest('com.example.tools', {
      permissions: ['repositories:read'],
      contributes: {
        repositoryProcessors: [{ id: 'health', title: 'Health' }],
        exporters: [
          { id: 'markdown', title: 'Markdown', fileExtension: '.md', mimeType: 'text/markdown' },
        ],
      },
    }),
    { 'worker.js': '' },
  );
  const events = [];
  const manager = createPluginManager({
    pluginsRoot: root,
    statePath,
    runtimeFactory: () => createFakeRuntime(events),
  });
  await manager.enable('com.example.tools', ['repositories:read']);
  const repositories = [
    {
      id: 1,
      name: 'p',
      full_name: 'o/p',
      html_url: 'https://github.com/o/p',
      created_at: '2026-01-01',
      updated_at: '2026-01-01',
      pushed_at: '2026-01-01',
      owner: { login: 'o' },
      topics: [],
    },
  ];

  assert.deepEqual(
    await manager.runProcessor({
      pluginId: 'com.example.tools',
      processorId: 'health',
      repositories,
    }),
    { success: true, result: { repositories: [] } },
  );
  assert.deepEqual(
    await manager.runExporter({
      pluginId: 'com.example.tools',
      exporterId: 'markdown',
      repositories,
    }),
    {
      success: true,
      result: {
        content: '# Export',
        fileName: 'com.example.tools-markdown.md',
        mimeType: 'text/markdown',
      },
    },
  );
});

test('runs declared release processors and authorizes only Host-known asset downloads', async (t) => {
  const root = createWorkspace(t);
  const statePath = path.join(root, '..', `${path.basename(root)}-state.json`);
  t.after(() => fs.rmSync(statePath, { force: true }));
  writePlugin(
    root,
    'release',
    validManifest('com.example.release', {
      permissions: ['releases:read', 'downloads:create'],
      contributes: { releaseProcessors: [{ id: 'recommend', title: 'Recommend' }] },
    }),
    { 'worker.js': '' },
  );
  const events = [];
  const manager = createPluginManager({
    pluginsRoot: root,
    statePath,
    runtimeFactory: () => createFakeRuntime(events),
  });
  await manager.enable('com.example.release', ['releases:read', 'downloads:create']);
  const release = {
    id: 2,
    tag_name: 'v1',
    name: null,
    body: null,
    published_at: '2026-01-01',
    html_url: 'https://github.com/o/p/releases/tag/v1',
    repository: { id: 1, full_name: 'o/p', name: 'p' },
    assets: [
      {
        id: 3,
        name: 'p-x64.exe',
        size: 10,
        download_count: 0,
        browser_download_url: 'https://github.com/o/p/releases/download/v1/p-x64.exe',
        content_type: 'application/octet-stream',
        created_at: '2026-01-01',
        updated_at: '2026-01-01',
      },
    ],
  };
  assert.equal(
    (
      await manager.runReleaseProcessor({
        pluginId: 'com.example.release',
        processorId: 'recommend',
        release,
      })
    ).success,
    true,
  );
  assert.equal((await manager.getDownloadAsset('com.example.release', 2, 3)).success, true);
  assert.equal(
    (await manager.getDownloadAsset('com.example.release', 2, 4)).error.code,
    'PLUGIN_ASSET_NOT_FOUND',
  );
  const payload = events.find(
    (event) => Array.isArray(event) && event[0] === 'runReleaseProcessor',
  )[1];
  assert.equal('browser_download_url' in payload.release.assets[0], false);
  assert.equal(typeof payload.hostEnvironment.os, 'string');
});

test('installs a validated local directory as disabled without copying symlinks', async (t) => {
  const root = createWorkspace(t);
  const sourceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-source-'));
  t.after(() => fs.rmSync(sourceRoot, { recursive: true, force: true }));
  const source = writePlugin(sourceRoot, 'source', validManifest('com.example.install'), {
    'worker.js': 'module.exports = {};',
  });
  const manager = createPluginManager({ pluginsRoot: root });

  assert.deepEqual(await manager.installFromDirectory(source), {
    success: true,
    pluginId: 'com.example.install',
  });
  const listed = await manager.list();
  assert.equal(listed.plugins[0].manifest.id, 'com.example.install');
  assert.equal(listed.plugins[0].enabled, false);
  assert.equal(fs.existsSync(path.join(root, 'com.example.install', 'worker.js')), true);

  const linked = writePlugin(sourceRoot, 'linked', validManifest('com.example.linked-install'), {
    'worker.js': 'module.exports = {};',
  });
  try {
    fs.symlinkSync(path.join(source, 'worker.js'), path.join(linked, 'extra-link.js'), 'file');
  } catch (error) {
    t.skip(`Symlink creation unavailable: ${error.message}`);
    // node:test 的 t.skip 只标记跳过、不会终止回调，必须显式 return
    return;
  }
  assert.equal((await manager.installFromDirectory(linked)).error.code, 'PLUGIN_PACKAGE_SYMLINK');
  assert.equal(fs.existsSync(path.join(root, 'com.example.linked-install')), false);
});

test('rejects oversized manifests and activates page-only plugins without a Worker', async (t) => {
  const root = createWorkspace(t);
  const oversized = path.join(root, 'oversized');
  fs.mkdirSync(oversized);
  fs.writeFileSync(path.join(oversized, 'manifest.json'), ' '.repeat(256 * 1024 + 1));

  const pageManifest = validManifest('com.example.page-only', {
    contributes: { pages: [{ id: 'dashboard', title: 'Dashboard', entry: 'index.html' }] },
  });
  delete pageManifest.main;
  writePlugin(root, 'page-only', pageManifest, { 'index.html': '<!doctype html>' });
  const statePath = path.join(root, '..', `${path.basename(root)}-state.json`);
  t.after(() => fs.rmSync(statePath, { force: true }));
  const manager = createPluginManager({ pluginsRoot: root, statePath });

  const listed = await manager.list();
  assert.equal(listed.invalidPlugins[0].code, 'MANIFEST_TOO_LARGE');
  const enabled = await manager.enable('com.example.page-only', []);
  assert.deepEqual(enabled, { success: true });
  assert.equal(
    (await manager.getPage('com.example.page-only', 'dashboard')).url,
    'plugin-page://com.example.page-only/dashboard/index.html',
  );
  assert.equal((await manager.list()).plugins[0].status, 'active');
  assert.deepEqual(await manager.disable('com.example.page-only'), { success: true });
  assert.equal(
    (await manager.getPage('com.example.page-only', 'dashboard')).error.code,
    'PLUGIN_NOT_ACTIVE',
  );
});

test('page requests use the declared Host capability and stop after disable', async (t) => {
  const root = createWorkspace(t);
  const statePath = path.join(root, '..', `${path.basename(root)}-state.json`);
  t.after(() => fs.rmSync(statePath, { force: true }));
  const manifest = validManifest('com.example.health-page', {
    permissions: ['repositories:read'],
    contributes: { pages: [{ id: 'dashboard', title: 'Dashboard', entry: 'ui/index.html' }] },
  });
  delete manifest.main;
  writePlugin(root, 'health-page', manifest, { 'ui/index.html': '<!doctype html>' });
  const manager = createPluginManager({ pluginsRoot: root, statePath });
  manager.updateSnapshot({
    repositories: [
      {
        id: 1,
        name: 'repo',
        full_name: 'owner/repo',
        html_url: 'https://github.com/owner/repo',
        description: 'Example',
        stargazers_count: 5,
        created_at: '2026-01-01',
        updated_at: '2026-01-01',
        pushed_at: '2026-01-01',
        owner: { login: 'owner' },
        topics: [],
      },
    ],
    releases: [],
  });
  assert.deepEqual(await manager.enable(manifest.id, manifest.permissions), { success: true });
  const result = await manager.requestPageCapability({
    pluginId: manifest.id,
    pageId: 'dashboard',
    method: 'repositories.search',
    args: { query: 'owner', limit: 5 },
  });
  assert.equal(result.success, true);
  assert.equal(result.value[0].full_name, 'owner/repo');
  assert.equal(
    (
      await manager.requestPageCapability({
        pluginId: manifest.id,
        pageId: 'dashboard',
        method: 'releases.get',
        args: { releaseId: 1 },
      })
    ).error.code,
    'PLUGIN_PERMISSION_DENIED',
  );
  await manager.disable(manifest.id);
  assert.equal(
    (
      await manager.requestPageCapability({
        pluginId: manifest.id,
        pageId: 'dashboard',
        method: 'repositories.search',
        args: { query: 'owner' },
      })
    ).error.code,
    'PLUGIN_NOT_ACTIVE',
  );
});

test('AI page requests only authorize a declared and enabled permission', async (t) => {
  const root = createWorkspace(t);
  const statePath = path.join(root, '..', `${path.basename(root)}-state.json`);
  t.after(() => fs.rmSync(statePath, { force: true }));
  const manifest = validManifest('com.example.ai-page', {
    permissions: ['ai:invoke'],
    contributes: { pages: [{ id: 'dashboard', title: 'AI', entry: 'ui/index.html' }] },
  });
  delete manifest.main;
  writePlugin(root, 'ai-page', manifest, { 'ui/index.html': '<!doctype html>' });
  const manager = createPluginManager({ pluginsRoot: root, statePath });
  const request = {
    pluginId: manifest.id,
    pageId: 'dashboard',
    method: 'ai.generate',
    args: { system: '', user: 'Example' },
  };
  assert.equal((await manager.requestPageCapability(request)).error.code, 'PLUGIN_NOT_ACTIVE');
  assert.deepEqual(await manager.enable(manifest.id, manifest.permissions), { success: true });
  assert.deepEqual(await manager.requestPageCapability(request), { success: true, value: null });
  await manager.disable(manifest.id);
  assert.equal((await manager.requestPageCapability(request)).error.code, 'PLUGIN_NOT_ACTIVE');
});

test('web search uses only the user-configured endpoint after page authorization', async (t) => {
  const root = createWorkspace(t);
  const statePath = path.join(root, '..', `${path.basename(root)}-state.json`);
  t.after(() => fs.rmSync(statePath, { force: true }));
  const manifest = validManifest('com.example.search-page', {
    permissions: ['web:search'],
    contributes: { pages: [{ id: 'dashboard', title: 'Search', entry: 'ui/index.html' }] },
  });
  delete manifest.main;
  writePlugin(root, 'search-page', manifest, { 'ui/index.html': '<!doctype html>' });
  const calls = [];
  const manager = createPluginManager({
    pluginsRoot: root,
    statePath,
    webSearch: async (endpoint, args) => {
      calls.push([endpoint, args]);
      return [{ title: 'Example' }];
    },
  });
  const request = {
    pluginId: manifest.id,
    pageId: 'dashboard',
    args: { query: 'Example', limit: 2 },
  };
  assert.equal((await manager.searchWeb(request)).error.code, 'PLUGIN_NOT_ACTIVE');
  assert.deepEqual(await manager.enable(manifest.id, manifest.permissions), { success: true });
  assert.equal((await manager.searchWeb(request)).error.code, 'PLUGIN_SEARCH_NOT_CONFIGURED');
  assert.equal(
    manager.configureWebSearch('http://localhost:8888').error.code,
    'PLUGIN_SEARCH_ENDPOINT_INVALID',
  );
  assert.deepEqual(manager.configureWebSearch('https://search.example.com'), { success: true });
  assert.deepEqual(await manager.searchWeb(request), {
    success: true,
    value: [{ title: 'Example' }],
  });
  assert.deepEqual(calls, [['https://search.example.com', { query: 'Example', limit: 2 }]]);
  assert.deepEqual(manager.getSearchEndpoint(), { endpoint: 'https://search.example.com' });
  await manager.disable(manifest.id);
  assert.equal((await manager.searchWeb(request)).error.code, 'PLUGIN_NOT_ACTIVE');
  assert.equal(calls.length, 1);
});

test('shares one storage instance between worker and page and flushes/evicts on disable, uninstall, and shutdown', async (t) => {
  const workspace = createWorkspace(t);
  const pluginsRoot = path.join(workspace, 'plugins');
  const dataRoot = path.join(workspace, 'plugin-data');
  const statePath = path.join(workspace, 'plugins-state.json');
  const pluginId = 'com.example.shared-storage';
  const manifest = validManifest(pluginId, {
    permissions: ['storage'],
    contributes: { pages: [{ id: 'dashboard', title: 'Dashboard', entry: 'ui/index.html' }] },
  });
  writePlugin(pluginsRoot, 'shared-storage', manifest, {
    'worker.js': '',
    'ui/index.html': '<!doctype html>',
  });

  const { createPluginStorage } = require('./pluginStorage');
  const created = [];
  const flushCalls = [];
  let workerCapabilityHandler = null;

  const manager = createPluginManager({
    pluginsRoot,
    dataRoot,
    statePath,
    storageFactory: (options) => {
      const inner = createPluginStorage(options);
      const wrapped = {
        get: (key) => inner.get(key),
        set: (key, value) => inner.set(key, value),
        delete: (key) => inner.delete(key),
        flush: async () => {
          flushCalls.push(options.pluginId);
          return inner.flush();
        },
      };
      created.push(wrapped);
      return wrapped;
    },
    runtimeFactory: ({ capabilityHandler }) => {
      workerCapabilityHandler = capabilityHandler;
      return createFakeRuntime([]);
    },
  });

  assert.deepEqual(await manager.enable(pluginId, ['storage']), { success: true });
  assert.equal(created.length, 1);

  // Worker writes through capabilityHandler; page reads from the exact same cached storage instance.
  await workerCapabilityHandler({
    capability: 'storage',
    operation: 'set',
    args: { key: 'fromWorker', value: { ok: true } },
  });
  const pageRead = await manager.requestPageCapability({
    pluginId,
    pageId: 'dashboard',
    method: 'storage.get',
    args: { key: 'fromWorker' },
  });
  assert.deepEqual(pageRead, { success: true, value: { ok: true } });
  assert.equal(created.length, 1);

  // Page writes; worker reads from the same instance without instantiating a new storage.
  assert.deepEqual(
    await manager.requestPageCapability({
      pluginId,
      pageId: 'dashboard',
      method: 'storage.set',
      args: { key: 'fromPage', value: 42 },
    }),
    { success: true, value: null },
  );
  assert.equal(
    await workerCapabilityHandler({
      capability: 'storage',
      operation: 'get',
      args: { key: 'fromPage' },
    }),
    42,
  );
  assert.equal(created.length, 1);

  // Disable flushes and evicts the cached storage entry.
  assert.deepEqual(await manager.disable(pluginId), { success: true });
  assert.deepEqual(flushCalls, [pluginId]);

  // Re-enabling creates a fresh storage instance that loads persisted data from disk.
  assert.deepEqual(await manager.enable(pluginId, ['storage']), { success: true });
  assert.equal(created.length, 2);
  assert.deepEqual(
    await manager.requestPageCapability({
      pluginId,
      pageId: 'dashboard',
      method: 'storage.get',
      args: { key: 'fromPage' },
    }),
    { success: true, value: 42 },
  );

  // Shutdown flushes and evicts all active storage instances.
  await manager.shutdown();
  assert.deepEqual(flushCalls, [pluginId, pluginId]);

  // Re-enabling after shutdown and uninstalling with data removal flushes and deletes the file.
  await manager.disable(pluginId);
  assert.deepEqual(await manager.enable(pluginId, ['storage']), { success: true });
  assert.equal(created.length, 3);
  assert.deepEqual(await manager.uninstall(pluginId, true), { success: true, dataRemoved: true });
  assert.equal(flushCalls.length, 3);
  assert.equal(fs.existsSync(path.join(dataRoot, `${pluginId}.json`)), false);
});

test('a runtime failure waits for the storage flush before reporting the failure', async (t) => {
  const workspace = createWorkspace(t);
  const pluginsRoot = path.join(workspace, 'plugins');
  const pluginId = 'com.example.fail-flush';
  writePlugin(
    pluginsRoot,
    'fail-flush',
    validManifest(pluginId, {
      permissions: ['repositories:read', 'storage'],
      contributes: {
        repositoryActions: [{ id: 'boom', title: 'Boom', placement: 'bulk-toolbar' }],
      },
    }),
    { 'worker.js': '' },
  );

  let releaseFlush;
  let flushStarted = false;
  const manager = createPluginManager({
    pluginsRoot,
    statePath: path.join(workspace, 'plugins-state.json'),
    storageFactory: () => ({
      async get() {
        return null;
      },
      async set() {},
      async delete() {
        return false;
      },
      flush() {
        flushStarted = true;
        return new Promise((resolve) => {
          releaseFlush = resolve;
        });
      },
    }),
    runtimeFactory: () => ({
      async activate() {},
      async deactivate() {},
      async runAction() {
        throw Object.assign(new Error('action failed'), { code: 'PLUGIN_ACTION_FAILED' });
      },
      async runProcessor() {
        throw new Error('unused');
      },
      async runReleaseProcessor() {
        throw new Error('unused');
      },
      async runExporter() {
        throw new Error('unused');
      },
      terminate() {},
    }),
  });

  assert.deepEqual(await manager.enable(pluginId, ['repositories:read', 'storage']), {
    success: true,
  });
  let settled = false;
  const pending = manager
    .runAction({ pluginId, actionId: 'boom', repositories: [] })
    .then((result) => {
      settled = true;
      return result;
    });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(flushStarted, true);
  assert.equal(settled, false);

  releaseFlush();
  const result = await pending;
  assert.equal(result.success, false);
  assert.equal(result.error.code, 'PLUGIN_ACTION_FAILED');
});

test('readPageResource caches page roots across concurrent reads with zero sync fs calls and invalidates on scan, upgrade, and reinstall', async (t) => {
  const workspace = createWorkspace(t);
  const pluginsRoot = path.join(workspace, 'plugins');
  const sourceV1 = path.join(workspace, 'source-v1');
  const sourceV2 = path.join(workspace, 'source-v2');
  const pluginId = 'com.example.cached-page';

  const makeManifest = (version, entry) => {
    const manifest = validManifest(pluginId, {
      version,
      permissions: [],
      contributes: { pages: [{ id: 'dashboard', title: 'Dashboard', entry }] },
    });
    delete manifest.main;
    return manifest;
  };

  fs.mkdirSync(path.join(sourceV1, 'ui-v1'), { recursive: true });
  fs.writeFileSync(
    path.join(sourceV1, 'manifest.json'),
    JSON.stringify(makeManifest('1.0.0', 'ui-v1/index.html')),
  );
  fs.writeFileSync(path.join(sourceV1, 'ui-v1', 'index.html'), '<!doctype html><p>v1</p>');
  fs.writeFileSync(path.join(sourceV1, 'ui-v1', 'app.js'), 'window.version = 1;');

  fs.mkdirSync(path.join(sourceV2, 'ui-v2'), { recursive: true });
  fs.writeFileSync(
    path.join(sourceV2, 'manifest.json'),
    JSON.stringify(makeManifest('2.0.0', 'ui-v2/index.html')),
  );
  fs.writeFileSync(path.join(sourceV2, 'ui-v2', 'index.html'), '<!doctype html><p>v2</p>');
  fs.writeFileSync(path.join(sourceV2, 'ui-v2', 'app.js'), 'window.version = 2;');

  const manager = createPluginManager({
    pluginsRoot,
    statePath: path.join(workspace, 'plugins-state.json'),
  });
  assert.deepEqual(await manager.installFromDirectory(sourceV1), { success: true, pluginId });
  assert.deepEqual(await manager.enable(pluginId, []), { success: true });
  const page = await manager.getPage(pluginId, 'dashboard');
  assert.equal(page.success, true);

  const uiV1Root = path.resolve(pluginsRoot, pluginId, 'ui-v1');
  let v1RootRealpathCalls = 0;
  const originalAsyncRealpath = fs.promises.realpath;
  fs.promises.realpath = async function (target, ...rest) {
    if (path.resolve(String(target)) === uiV1Root) v1RootRealpathCalls += 1;
    return originalAsyncRealpath.call(this, target, ...rest);
  };
  const syncCalls = [];
  const syncOriginals = {
    realpathSync: fs.realpathSync,
    statSync: fs.statSync,
    readFileSync: fs.readFileSync,
  };
  for (const name of Object.keys(syncOriginals)) {
    fs[name] = function (...args) {
      syncCalls.push(name);
      return syncOriginals[name].apply(this, args);
    };
  }
  t.after(() => {
    fs.promises.realpath = originalAsyncRealpath;
    for (const [name, fn] of Object.entries(syncOriginals)) {
      fs[name] = fn;
    }
  });

  // Concurrent reads share a single realpath(pageRoot) resolution and execute zero sync fs calls.
  const [html1, js1, html2] = await Promise.all([
    manager.readPageResource(page.url),
    manager.readPageResource(page.url.replace('index.html', 'app.js')),
    manager.readPageResource(page.url),
  ]);
  assert.match(html1.body.toString(), /v1/);
  assert.match(js1.body.toString(), /version = 1/);
  assert.match(html2.body.toString(), /v1/);
  assert.equal(v1RootRealpathCalls, 1);
  assert.deepEqual(syncCalls, []);

  // Restore sync fs before lifecycle operations (which intentionally use sync fs).
  for (const [name, fn] of Object.entries(syncOriginals)) {
    fs[name] = fn;
  }

  // Explicit scan clears cached page roots so the next read re-resolves pageRoot.
  manager.scan();
  assert.match((await manager.readPageResource(page.url)).body.toString(), /v1/);
  assert.equal(v1RootRealpathCalls, 2);

  // Upgrading via replaceFromDirectory clears the cache and serves the new page root.
  const replaced = await manager.replaceFromDirectory(sourceV2);
  assert.equal(replaced.success, true);
  assert.equal(replaced.keptEnabled, true);
  assert.match((await manager.readPageResource(page.url)).body.toString(), /v2/);
  assert.match(
    (await manager.readPageResource(page.url.replace('index.html', 'app.js'))).body.toString(),
    /version = 2/,
  );

  // Uninstalling immediately returns 404 (null) and reinstalling serves the newly installed files.
  assert.deepEqual(await manager.uninstall(pluginId, false), { success: true, dataRemoved: false });
  assert.equal(await manager.readPageResource(page.url), null);
  assert.deepEqual(await manager.installFromDirectory(sourceV1), { success: true, pluginId });
  assert.deepEqual(await manager.enable(pluginId, []), { success: true });
  assert.match((await manager.readPageResource(page.url)).body.toString(), /v1/);
});

test('shares one cached logger between worker and page and flushes/evicts on disable, upgrade, uninstall, and shutdown', async (t) => {
  const workspace = createWorkspace(t);
  const pluginsRoot = path.join(workspace, 'plugins');
  const logsRoot = path.join(workspace, 'plugin-logs');
  const statePath = path.join(workspace, 'plugins-state.json');
  const pluginId = 'com.example.shared-logger';
  const manifest = validManifest(pluginId, {
    permissions: ['storage'],
    contributes: { pages: [{ id: 'dashboard', title: 'Dashboard', entry: 'ui/index.html' }] },
  });
  writePlugin(pluginsRoot, 'shared-logger', manifest, {
    'worker.js': '',
    'ui/index.html': '<!doctype html>',
  });

  const { createPluginLogger } = require('./pluginLogger');
  const created = [];
  const flushCalls = [];
  const mirrored = [];
  let workerCapabilityHandler = null;

  const manager = createPluginManager({
    pluginsRoot,
    logsRoot,
    statePath,
    logMirror: (entry) => mirrored.push(entry),
    loggerFactory: (options) => {
      const inner = createPluginLogger(options);
      const wrapped = {
        log: (level, message, metadata) => inner.log(level, message, metadata),
        flush: async () => {
          flushCalls.push(options.pluginId);
          return inner.flush();
        },
        flushSync: () => inner.flushSync(),
      };
      created.push(wrapped);
      return wrapped;
    },
    runtimeFactory: ({ capabilityHandler }) => {
      workerCapabilityHandler = capabilityHandler;
      return createFakeRuntime([]);
    },
  });

  assert.deepEqual(await manager.enable(pluginId, ['storage']), { success: true });
  assert.equal(created.length, 1);

  // Worker logs and repeated page requests reuse the exact same cached mirrored logger instance.
  await workerCapabilityHandler({
    capability: 'log',
    operation: 'info',
    args: { message: 'from-worker' },
  });
  await workerCapabilityHandler({
    capability: 'log',
    operation: 'warning',
    args: { message: 'worker-warn', metadata: { seq: 1 } },
  });
  await workerCapabilityHandler({
    capability: 'log',
    operation: 'error',
    args: { message: 'worker-err' },
  });
  assert.deepEqual(
    await manager.requestPageCapability({
      pluginId,
      pageId: 'dashboard',
      method: 'storage.get',
      args: { key: 'k1' },
    }),
    { success: true, value: null },
  );
  assert.deepEqual(
    await manager.requestPageCapability({
      pluginId,
      pageId: 'dashboard',
      method: 'storage.get',
      args: { key: 'k2' },
    }),
    { success: true, value: null },
  );
  assert.equal(created.length, 1);
  assert.deepEqual(
    mirrored.map((entry) => [entry.level, entry.module, entry.message]),
    [
      ['info', `plugins.${pluginId}`, 'from-worker'],
      ['warn', `plugins.${pluginId}`, 'worker-warn'],
      ['error', `plugins.${pluginId}`, 'worker-err'],
    ],
  );

  // Disable flushes and evicts the cached logger so all tail logs are on disk.
  assert.deepEqual(await manager.disable(pluginId), { success: true });
  assert.deepEqual(flushCalls, [pluginId]);
  const logFile = path.join(logsRoot, `${pluginId}.log`);
  const written = fs.readFileSync(logFile, 'utf8');
  assert.equal(written.includes('from-worker'), true);
  assert.equal(written.includes('worker-warn'), true);
  assert.equal(written.includes('worker-err'), true);

  // Re-enabling creates a new logger; upgrading via replaceFromDirectory flushes & evicts before replacing.
  assert.deepEqual(await manager.enable(pluginId, ['storage']), { success: true });
  assert.equal(created.length, 2);
  const upgradeSource = path.join(workspace, 'upgrade-source');
  writePlugin(
    upgradeSource,
    'v2',
    { ...manifest, version: '2.0.0' },
    {
      'worker.js': '',
      'ui/index.html': '<!doctype html>',
    },
  );
  const replaced = await manager.replaceFromDirectory(path.join(upgradeSource, 'v2'));
  assert.equal(replaced.success, true);
  assert.equal(flushCalls.length, 2);
  assert.equal(created.length, 3);

  // Shutdown flushes and evicts all active loggers.
  await manager.shutdown();
  assert.equal(flushCalls.length, 3);

  // Re-enable, log, and uninstall with data removal: logger must flush before removePluginLogs
  // so no in-flight async write recreates the deleted log file.
  await manager.disable(pluginId);
  assert.deepEqual(await manager.enable(pluginId, ['storage']), { success: true });
  assert.equal(created.length, 4);
  await workerCapabilityHandler({
    capability: 'log',
    operation: 'info',
    args: { message: 'before-uninstall' },
  });
  assert.deepEqual(await manager.uninstall(pluginId, true), { success: true, dataRemoved: true });
  assert.equal(flushCalls.length, 4);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(fs.existsSync(logFile), false);
});

test('a runtime failure flushes and evicts the cached logger before reporting the failure', async (t) => {
  const workspace = createWorkspace(t);
  const pluginsRoot = path.join(workspace, 'plugins');
  const pluginId = 'com.example.fail-logger-flush';
  writePlugin(
    pluginsRoot,
    'fail-logger-flush',
    validManifest(pluginId, {
      permissions: ['repositories:read'],
      contributes: {
        repositoryActions: [{ id: 'boom', title: 'Boom', placement: 'bulk-toolbar' }],
      },
    }),
    { 'worker.js': '' },
  );

  let releaseFlush;
  let flushStarted = false;
  const manager = createPluginManager({
    pluginsRoot,
    statePath: path.join(workspace, 'plugins-state.json'),
    loggerFactory: () => ({
      log() {},
      flush() {
        flushStarted = true;
        return new Promise((resolve) => {
          releaseFlush = resolve;
        });
      },
      flushSync() {},
    }),
    runtimeFactory: () => ({
      async activate() {},
      async deactivate() {},
      async runAction() {
        throw Object.assign(new Error('action failed'), { code: 'PLUGIN_ACTION_FAILED' });
      },
      async runProcessor() {
        throw new Error('unused');
      },
      async runReleaseProcessor() {
        throw new Error('unused');
      },
      async runExporter() {
        throw new Error('unused');
      },
      terminate() {},
    }),
  });

  assert.deepEqual(await manager.enable(pluginId, ['repositories:read']), { success: true });
  let settled = false;
  const pending = manager
    .runAction({ pluginId, actionId: 'boom', repositories: [] })
    .then((result) => {
      settled = true;
      return result;
    });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(flushStarted, true);
  assert.equal(settled, false);

  releaseFlush();
  const result = await pending;
  assert.equal(result.success, false);
  assert.equal(result.error.code, 'PLUGIN_ACTION_FAILED');
});

test('keeps the event loop responsive during multi-file async installFromDirectory and uninstall', async (t) => {
  const root = createWorkspace(t);
  const sourceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-async-io-'));
  t.after(() => fs.rmSync(sourceRoot, { recursive: true, force: true }));

  const pluginId = 'com.example.async-io';
  const files = { 'worker.js': 'module.exports = {};' };
  for (let i = 0; i < 120; i += 1) {
    files[`assets/group-${i % 6}/file-${i}.txt`] = `payload-${i}-`.repeat(64);
  }
  const source = writePlugin(sourceRoot, 'async-io', validManifest(pluginId), files);
  const manager = createPluginManager({
    pluginsRoot: root,
    statePath: path.join(root, '..', `${path.basename(root)}-async-state.json`),
  });
  t.after(() =>
    fs.rmSync(path.join(root, '..', `${path.basename(root)}-async-state.json`), { force: true }),
  );

  const blockingCalls = [];
  const originals = {
    copyFileSync: fs.copyFileSync,
    rmSync: fs.rmSync,
    renameSync: fs.renameSync,
  };
  for (const name of Object.keys(originals)) {
    fs[name] = function (...args) {
      blockingCalls.push(name);
      return originals[name].apply(this, args);
    };
  }
  t.after(() => {
    for (const [name, fn] of Object.entries(originals)) {
      fs[name] = fn;
    }
  });

  async function measureTicksWhile(promise) {
    let ticks = 0;
    let done = false;
    const pump = () => {
      if (done) return;
      ticks += 1;
      setImmediate(pump);
    };
    setImmediate(pump);
    const value = await promise;
    done = true;
    return { value, ticks };
  }

  const installed = await measureTicksWhile(manager.installFromDirectory(source));
  assert.deepEqual(installed.value, { success: true, pluginId });
  assert.ok(
    installed.ticks >= 1,
    `expected event-loop ticks during async install, got ${installed.ticks}`,
  );
  assert.deepEqual(blockingCalls, []);
  assert.equal(fs.existsSync(path.join(root, pluginId, 'assets', 'group-0', 'file-0.txt')), true);

  // Populate scan cache so uninstall exercises only the async removal path.
  await manager.list();
  blockingCalls.length = 0;
  const uninstalled = await measureTicksWhile(manager.uninstall(pluginId, false));
  assert.deepEqual(uninstalled.value, { success: true, dataRemoved: false });
  assert.ok(
    uninstalled.ticks >= 1,
    `expected event-loop ticks during async uninstall, got ${uninstalled.ticks}`,
  );
  assert.deepEqual(
    blockingCalls.filter((name) => name !== 'renameSync'),
    [],
  );
  assert.equal(fs.existsSync(path.join(root, pluginId)), false);
});

test('serializes concurrent installFromDirectory calls for the same pluginId without corrupting staging', async (t) => {
  const root = createWorkspace(t);
  const sourceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-concurrent-install-'));
  t.after(() => fs.rmSync(sourceRoot, { recursive: true, force: true }));

  const pluginId = 'com.example.concurrent-install';
  const files = { 'worker.js': 'module.exports = {};' };
  for (let i = 0; i < 40; i += 1) {
    files[`assets/file-${i}.txt`] = `payload-${i}-`.repeat(32);
  }
  const source = writePlugin(sourceRoot, 'concurrent-install', validManifest(pluginId), files);
  const statePath = path.join(root, '..', `${path.basename(root)}-concurrent-state.json`);
  const manager = createPluginManager({ pluginsRoot: root, statePath });
  t.after(() => fs.rmSync(statePath, { force: true }));

  const [first, second] = await Promise.all([
    manager.installFromDirectory(source),
    manager.installFromDirectory(source),
  ]);
  const results = [first, second];
  const successes = results.filter((result) => result.success);
  const failures = results.filter((result) => !result.success);

  assert.equal(successes.length, 1);
  assert.deepEqual(successes[0], { success: true, pluginId });
  assert.equal(failures.length, 1);
  assert.equal(failures[0].error.code, 'PLUGIN_ALREADY_INSTALLED');
  assert.equal(fs.existsSync(path.join(root, pluginId, 'worker.js')), true);
  assert.equal(fs.existsSync(path.join(root, pluginId, 'assets', 'file-39.txt')), true);
  const entries = fs.readdirSync(root);
  assert.deepEqual(entries, [pluginId]);
});

test('scanAsync matches sync scan parity and error codes without sync fs calls', async (t) => {
  const root = createWorkspace(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-async-outside-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.writeFileSync(path.join(outside, 'worker.js'), '');
  fs.writeFileSync(
    path.join(outside, 'manifest.json'),
    JSON.stringify(validManifest('com.example.outside')),
  );

  writePlugin(root, 'a-valid', validManifest('com.example.valid'), { 'worker.js': '' });
  writePlugin(root, 'b-dup', validManifest('com.example.valid'), { 'worker.js': '' });
  fs.mkdirSync(path.join(root, 'c-missing-manifest'));
  const tooLargeDir = path.join(root, 'd-too-large');
  fs.mkdirSync(tooLargeDir);
  const { MAX_MANIFEST_BYTES } = require('./manifestSchema');
  fs.writeFileSync(path.join(tooLargeDir, 'manifest.json'), 'x'.repeat(MAX_MANIFEST_BYTES + 1));
  writePlugin(root, 'e-escape', validManifest('com.example.escape', { main: '../outside.js' }));

  let hasSymlinks = false;
  try {
    fs.symlinkSync(outside, path.join(root, 'f-outside-link'), 'junction');
    hasSymlinks = true;
  } catch {
    // Symlinks may be unavailable on some platforms
  }

  const manager = createPluginManager({ pluginsRoot: root });
  const syncResult = manager.scan();

  const syncCalls = [];
  const originals = {
    existsSync: fs.existsSync,
    readdirSync: fs.readdirSync,
    statSync: fs.statSync,
    realpathSync: fs.realpathSync,
    readFileSync: fs.readFileSync,
  };
  for (const name of Object.keys(originals)) {
    fs[name] = function (...args) {
      syncCalls.push(name);
      return originals[name].apply(this, args);
    };
  }
  t.after(() => {
    for (const [name, fn] of Object.entries(originals)) {
      fs[name] = fn;
    }
  });

  const asyncResult = await manager.scanAsync();
  assert.deepEqual(syncCalls, []);
  assert.deepEqual(asyncResult, syncResult);
  const errorMap = new Map(
    asyncResult.invalidPlugins.map((item) => [item.directoryName, item.code]),
  );
  assert.equal(errorMap.get('b-dup'), 'PLUGIN_ID_DUPLICATE');
  assert.equal(errorMap.get('c-missing-manifest'), 'MANIFEST_NOT_FOUND');
  assert.equal(errorMap.get('d-too-large'), 'MANIFEST_TOO_LARGE');
  assert.equal(errorMap.get('e-escape'), 'PLUGIN_ENTRY_OUTSIDE_DIRECTORY');
  if (hasSymlinks) {
    assert.equal(errorMap.get('f-outside-link'), 'PLUGIN_DIRECTORY_OUTSIDE_ROOT');
  }
});

test('deduplicates concurrent initialize() and list({ refresh: false }) into a single async scan', async (t) => {
  const root = createWorkspace(t);
  const statePath = path.join(root, '..', `${path.basename(root)}-dedup-state.json`);
  t.after(() => fs.rmSync(statePath, { force: true }));
  writePlugin(root, 'alpha', validManifest('com.example.alpha'), { 'worker.js': '' });
  fs.writeFileSync(
    statePath,
    JSON.stringify({
      version: 1,
      plugins: { 'com.example.alpha': { enabled: true, grantedPermissions: [] } },
    }),
  );

  let readdirCalls = 0;
  const originalReaddir = fs.promises.readdir;
  fs.promises.readdir = async function (...args) {
    if (String(args[0]) === root) readdirCalls += 1;
    return originalReaddir.apply(this, args);
  };
  t.after(() => {
    fs.promises.readdir = originalReaddir;
  });

  let runtimeCreations = 0;
  let releaseActivate;
  const gate = new Promise((resolve) => {
    releaseActivate = resolve;
  });
  const manager = createPluginManager({
    pluginsRoot: root,
    statePath,
    runtimeFactory: () => {
      runtimeCreations += 1;
      return {
        async activate() {
          await gate;
        },
        async deactivate() {},
        terminate() {},
      };
    },
  });

  const initA = manager.initialize();
  const initB = manager.initialize();
  const snapshotList = manager.list({ refresh: false });
  releaseActivate();
  const [, , listed] = await Promise.all([initA, initB, snapshotList]);

  assert.equal(readdirCalls, 1);
  assert.equal(runtimeCreations, 1);
  assert.equal(listed.plugins.length, 1);
  assert.equal(listed.plugins[0].status, 'active');
});

test('generation guard prevents stale in-flight scanAsync from overwriting scanCache after invalidation', async (t) => {
  const root = createWorkspace(t);
  const statePath = path.join(root, '..', `${path.basename(root)}-gen-state.json`);
  t.after(() => fs.rmSync(statePath, { force: true }));
  writePlugin(root, 'first', validManifest('com.example.first'), { 'worker.js': '' });

  let holdFirstReaddir = true;
  let releaseFirstReaddir;
  const firstGate = new Promise((resolve) => {
    releaseFirstReaddir = resolve;
  });
  let firstReaddirEntered;
  const enteredPromise = new Promise((resolve) => {
    firstReaddirEntered = resolve;
  });

  const originalReaddir = fs.promises.readdir;
  fs.promises.readdir = async function (...args) {
    if (holdFirstReaddir && String(args[0]) === root) {
      holdFirstReaddir = false;
      const entries = await originalReaddir.apply(this, args);
      firstReaddirEntered();
      await firstGate;
      return entries;
    }
    return originalReaddir.apply(this, args);
  };
  t.after(() => {
    fs.promises.readdir = originalReaddir;
  });

  const manager = createPluginManager({ pluginsRoot: root, statePath });
  const staleScan = manager.scanAsync();
  await enteredPromise;

  // Add a second plugin and force cache invalidation via sync scan() while staleScan is in flight
  writePlugin(root, 'second', validManifest('com.example.second'), { 'worker.js': '' });
  const freshSync = manager.scan();
  assert.equal(freshSync.plugins.length, 2);

  releaseFirstReaddir();
  const staleResult = await staleScan;
  assert.equal(staleResult.plugins.length, 1);

  // Cache must still hold the newer 2-plugin scan, not the stale 1-plugin result
  const listed = await manager.list({ refresh: false });
  assert.deepEqual(
    listed.plugins.map((plugin) => plugin.manifest.id),
    ['com.example.first', 'com.example.second'],
  );
});

test('initialize() activates enabled plugins with bounded concurrency and isolates single-plugin failure', async (t) => {
  const root = createWorkspace(t);
  const statePath = path.join(root, '..', `${path.basename(root)}-conc-state.json`);
  t.after(() => fs.rmSync(statePath, { force: true }));

  const pluginIds = Array.from({ length: 6 }, (_, i) => `com.example.p${i + 1}`);
  const statePlugins = {};
  for (const id of pluginIds) {
    writePlugin(root, id, validManifest(id), { 'worker.js': '' });
    statePlugins[id] = { enabled: true, grantedPermissions: [] };
  }
  fs.writeFileSync(statePath, JSON.stringify({ version: 1, plugins: statePlugins }));

  let inFlight = 0;
  let maxInFlight = 0;
  const activated = [];
  const manager = createPluginManager({
    pluginsRoot: root,
    statePath,
    runtimeFactory: ({ pluginId }) => ({
      async activate() {
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise((resolve) => setTimeout(resolve, 25));
        inFlight -= 1;
        if (pluginId === 'com.example.p3') {
          throw Object.assign(new Error('boom'), { code: 'PLUGIN_RUNTIME_ERROR' });
        }
        activated.push(pluginId);
      },
      async deactivate() {},
      terminate() {},
    }),
  });

  await manager.initialize();

  assert.ok(
    maxInFlight >= 2,
    `expected concurrent activation (>=2), got maxInFlight=${maxInFlight}`,
  );
  assert.ok(maxInFlight <= 4, `expected bounded concurrency (<=4), got maxInFlight=${maxInFlight}`);
  assert.equal(activated.length, 5);
  assert.equal(activated.includes('com.example.p3'), false);

  const listed = await manager.list({ refresh: false });
  const statusById = new Map(listed.plugins.map((plugin) => [plugin.manifest.id, plugin.status]));
  assert.equal(statusById.get('com.example.p3'), 'error');
  for (const id of pluginIds) {
    if (id !== 'com.example.p3') assert.equal(statusById.get(id), 'active');
  }
});

test('getPage and getDownloadAsset use async scan with zero sync fs calls on cold cache and share scanInFlight', async (t) => {
  const root = createWorkspace(t);
  const statePath = path.join(root, '..', `${path.basename(root)}-cold-cache-state.json`);
  t.after(() => fs.rmSync(statePath, { force: true }));

  const pageManifest = validManifest('com.example.cold-page', {
    permissions: ['downloads:create'],
    contributes: {
      pages: [{ id: 'dashboard', title: 'Dashboard', entry: 'index.html' }],
    },
  });
  delete pageManifest.main;
  writePlugin(root, 'cold-page', pageManifest, { 'index.html': '<!doctype html>' });

  const manager = createPluginManager({ pluginsRoot: root, statePath });
  assert.deepEqual(await manager.enable('com.example.cold-page', ['downloads:create']), {
    success: true,
  });

  // Install a fresh plugin to invalidate scanCache (simulating post-install cold cache).
  const sourceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-cold-src-'));
  t.after(() => fs.rmSync(sourceRoot, { recursive: true, force: true }));
  const source = writePlugin(sourceRoot, 'extra', validManifest('com.example.extra'), {
    'worker.js': 'module.exports = {};',
  });
  assert.equal((await manager.installFromDirectory(source)).success, true);

  const syncCalls = [];
  const syncMethods = ['existsSync', 'realpathSync', 'readdirSync', 'statSync', 'readFileSync'];
  const originals = {};
  for (const name of syncMethods) {
    originals[name] = fs[name];
    fs[name] = function (...args) {
      syncCalls.push(name);
      return originals[name].apply(this, args);
    };
  }
  let asyncReaddirCount = 0;
  const origReaddir = fs.promises.readdir;
  fs.promises.readdir = async function (...args) {
    if (String(args[0]) === path.resolve(root)) asyncReaddirCount += 1;
    return origReaddir.apply(this, args);
  };
  t.after(() => {
    for (const name of syncMethods) fs[name] = originals[name];
    fs.promises.readdir = origReaddir;
  });

  // Fire concurrent cold-cache getPage + getDownloadAsset calls.
  const [pageResult, assetResult] = await Promise.all([
    manager.getPage('com.example.cold-page', 'dashboard'),
    manager.getDownloadAsset('com.example.cold-page', 1, 2),
  ]);

  assert.equal(pageResult.success, true);
  assert.equal(assetResult.success, false);
  assert.equal(assetResult.error.code, 'PLUGIN_NOT_ACTIVE');
  assert.deepEqual(syncCalls, []);
  assert.equal(asyncReaddirCount, 1);
});

test('scan and scanAsync produce identical results for symlink entry escape and outside-directory paths', async (t) => {
  const root = createWorkspace(t);
  const outsideFile = path.join(root, '..', `outside-entry-${Date.now()}.js`);
  fs.writeFileSync(outsideFile, 'module.exports = {};');
  t.after(() => fs.rmSync(outsideFile, { force: true }));

  const escapeDir = writePlugin(
    root,
    '01-escape',
    validManifest('com.example.escape', { main: '../escape.js' }),
  );
  assert.ok(escapeDir);

  const symlinkDir = writePlugin(root, '02-symlink', validManifest('com.example.symlink'));
  let symlinkCreated = false;
  try {
    fs.symlinkSync(outsideFile, path.join(symlinkDir, 'worker.js'), 'file');
    symlinkCreated = true;
  } catch {
    // Symlink unavailable on this platform — outside-directory test still runs.
  }

  const manager = createPluginManager({ pluginsRoot: root });
  const syncResult = manager.scan();
  const asyncResult = await manager.scanAsync();

  assert.deepEqual(asyncResult, syncResult);
  const escapeInvalid = syncResult.invalidPlugins.find((p) => p.directoryName === '01-escape');
  assert.equal(escapeInvalid.code, 'PLUGIN_ENTRY_OUTSIDE_DIRECTORY');
  if (symlinkCreated) {
    const symlinkInvalid = syncResult.invalidPlugins.find((p) => p.directoryName === '02-symlink');
    assert.equal(symlinkInvalid.code, 'PLUGIN_ENTRY_OUTSIDE_DIRECTORY');
  }
});
