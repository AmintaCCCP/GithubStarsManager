const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { createPluginManager } = require('./pluginManager');

function repository() {
  return {
    id: 1,
    name: 'project',
    full_name: 'owner/project',
    description: 'Example repository',
    html_url: 'https://github.com/owner/project',
    stargazers_count: 42,
    forks_count: 3,
    language: 'TypeScript',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-02T00:00:00Z',
    pushed_at: '2026-01-03T00:00:00Z',
    owner: { login: 'owner', avatar_url: 'https://example.com/avatar.png' },
    topics: ['desktop'],
  };
}

test('runs the full trusted-local V1 lifecycle with the example plugin', async (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-e2e-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const manager = createPluginManager({
    pluginsRoot: path.join(workspace, 'plugins'),
    statePath: path.join(workspace, 'plugins-state.json'),
    dataRoot: path.join(workspace, 'plugin-data'),
    logsRoot: path.join(workspace, 'plugin-logs'),
    runtimeTimeoutMs: 2000,
  });
  const source = path.resolve(__dirname, '../../examples/plugins/markdown-exporter');
  const pluginId = 'com.githubstarsmanager.markdown-exporter';
  const permissions = ['repositories:read', 'storage', 'clipboard:write'];

  assert.deepEqual(await manager.installFromDirectory(source), { success: true, pluginId });
  assert.deepEqual(await manager.enable(pluginId, permissions), { success: true });

  const action = await manager.runAction({
    pluginId,
    actionId: 'copy-repository',
    repositories: [repository()],
  });
  assert.equal(action.success, true);
  assert.match(
    action.result.content,
    /\[owner\/project\]\(https:\/\/github\.com\/owner\/project\)/,
  );

  const processor = await manager.runProcessor({
    pluginId,
    processorId: 'activity-summary',
    repositories: [repository()],
  });
  assert.deepEqual(processor, {
    success: true,
    result: {
      repositories: [{ id: 1, summary: 'owner/project: 42 stars', tags: ['has-push-history'] }],
    },
  });

  const exporter = await manager.runExporter({
    pluginId,
    exporterId: 'markdown',
    repositories: [repository()],
  });
  assert.equal(exporter.success, true);
  assert.equal(exporter.result.fileName, 'github-stars.md');
  assert.equal(exporter.result.mimeType, 'text/markdown');

  assert.deepEqual(await manager.disable(pluginId), { success: true });
  assert.equal((await manager.list()).plugins[0].status, 'disabled');
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(workspace, 'plugin-data', `${pluginId}.json`), 'utf8'))
      .activations,
    1,
  );
  assert.match(
    fs.readFileSync(path.join(workspace, 'plugin-logs', `${pluginId}.log`), 'utf8'),
    /Markdown exporter deactivated/,
  );
});

test('runs the V1.1 Smart Release Recommendation example without exposing download URLs', async (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-release-e2e-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const manager = createPluginManager({
    pluginsRoot: path.join(workspace, 'plugins'),
    statePath: path.join(workspace, 'plugins-state.json'),
    runtimeTimeoutMs: 2000,
  });
  const source = path.resolve(__dirname, '../../examples/plugins/smart-release-recommender');
  const pluginId = 'com.githubstarsmanager.smart-release-recommender';
  assert.deepEqual(await manager.installFromDirectory(source), { success: true, pluginId });
  assert.deepEqual(await manager.enable(pluginId, ['releases:read', 'downloads:create']), {
    success: true,
  });
  const names = {
    win32: `project-${process.arch}-setup.exe`,
    darwin: `project-${process.arch}.dmg`,
    linux: `project-${process.arch}.AppImage`,
  };
  const selectedName = names[process.platform] || `project-${process.arch}-installer`;
  const release = {
    id: 20,
    tag_name: 'v2',
    name: 'Two',
    body: 'Notes',
    published_at: '2026-02-01',
    html_url: 'https://github.com/owner/project/releases/tag/v2',
    repository: { id: 1, full_name: 'owner/project', name: 'project' },
    assets: [
      {
        id: 21,
        name: selectedName,
        size: 100,
        download_count: 1,
        browser_download_url: `https://github.com/owner/project/releases/download/v2/${selectedName}`,
        content_type: 'application/octet-stream',
        created_at: '2026-02-01',
        updated_at: '2026-02-01',
      },
      {
        id: 22,
        name: 'source-code.zip',
        size: 50,
        download_count: 1,
        browser_download_url:
          'https://github.com/owner/project/releases/download/v2/source-code.zip',
        content_type: 'application/zip',
        created_at: '2026-02-01',
        updated_at: '2026-02-01',
      },
    ],
  };
  const operation = await manager.runReleaseProcessor({
    pluginId,
    processorId: 'recommend-platform-asset',
    release,
  });
  assert.equal(operation.success, true);
  assert.equal(operation.result.recommendedAssetId, 21);
  assert.equal((await manager.getDownloadAsset(pluginId, 20, 21)).success, true);
  const incompatibleNames = {
    win32: `project-${process.arch}.AppImage`,
    darwin: `project-${process.arch}.AppImage`,
    linux: `project-${process.arch}.dmg`,
  };
  const incompatibleName = incompatibleNames[process.platform] || 'project-x64.AppImage';
  const incompatibleRelease = {
    ...release,
    id: 23,
    assets: [
      {
        ...release.assets[0],
        id: 24,
        name: incompatibleName,
        browser_download_url: `https://github.com/owner/project/releases/download/v2/${incompatibleName}`,
      },
    ],
  };
  const incompatible = await manager.runReleaseProcessor({
    pluginId,
    processorId: 'recommend-platform-asset',
    release: incompatibleRelease,
  });
  assert.equal(incompatible.success, false);
  assert.equal(incompatible.error.code, 'NO_COMPATIBLE_RELEASE_ASSET');
  await manager.shutdown();
});

test('installs and serves the V1.2 page-only example without starting a Worker', async (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-page-e2e-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const manager = createPluginManager({
    pluginsRoot: path.join(workspace, 'plugins'),
    statePath: path.join(workspace, 'plugins-state.json'),
  });
  const source = path.resolve(__dirname, '../../examples/plugins/repo-insights');
  const pluginId = 'com.githubstarsmanager.repo-insights';
  assert.deepEqual(await manager.installFromDirectory(source), { success: true, pluginId });
  assert.deepEqual(
    await manager.enable(pluginId, [
      'repositories:read',
      'network:api.github.com',
      'storage',
      'ai:invoke',
    ]),
    { success: true },
  );
  const page = await manager.getPage(pluginId, 'insights');
  assert.equal(page.success, true);
  assert.match((await manager.readPageResource(page.url)).body.toString(), /Repository Insights/);
  assert.match(
    (await manager.readPageResource(page.url.replace('index.html', 'index.js'))).body.toString(),
    /repositories\.search/,
  );
  await manager.disable(pluginId);
  assert.equal(await manager.readPageResource(page.url), null);
});

test('installs the V1.4 modal-action example and serves its opensPage without a Worker', async (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-plugin-modal-e2e-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const calls = [];
  const manager = createPluginManager({
    pluginsRoot: path.join(workspace, 'plugins'),
    statePath: path.join(workspace, 'plugins-state.json'),
    hostOperations: {
      clipboardWrite: (args) => {
        calls.push(['write', args]);
        return null;
      },
      clipboardWriteImage: () => null,
      saveFile: async (args) => ({ fileName: args.fileName }),
    },
  });
  const source = path.resolve(__dirname, '../../examples/plugins/repo-info-card');
  const pluginId = 'com.githubstarsmanager.repo-info-card';
  assert.deepEqual(await manager.installFromDirectory(source), { success: true, pluginId });
  assert.deepEqual(
    await manager.enable(pluginId, [
      'repositories:read',
      'ai:invoke',
      'clipboard:write',
      'downloads:create',
    ]),
    { success: true },
  );
  // opensPage 动作不启动 Worker，宿主通过 getPage 弹出页面。
  const page = await manager.getPage(pluginId, 'info-card');
  assert.equal(page.success, true);
  assert.match((await manager.readPageResource(page.url)).body.toString(), /Repository Info Card/);
  assert.match(
    (await manager.readPageResource(page.url.replace('index.html', 'index.js'))).body.toString(),
    /ai\.generate/,
  );

  // 页面 Bridge 新增的输出方法按权限放行并解码载荷。
  const saved = await manager.requestPageCapability({
    pluginId,
    pageId: 'info-card',
    method: 'downloads.saveFile',
    args: {
      fileName: 'project-info-card-1x1.png',
      dataBase64: Buffer.from('png').toString('base64'),
    },
  });
  assert.deepEqual(saved, { success: true, value: { fileName: 'project-info-card-1x1.png' } });
  const copied = await manager.requestPageCapability({
    pluginId,
    pageId: 'info-card',
    method: 'clipboard.write',
    args: { text: '<!doctype html>' },
  });
  assert.deepEqual(copied, { success: true, value: null });
  assert.deepEqual(calls, [['write', { text: '<!doctype html>' }]]);
  await manager.disable(pluginId);
});

test('installs obsidian-exporter plugin from examples/plugins, runs action and multi-file exporters, and uninstalls cleanly', async (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-obsidian-plugin-e2e-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const sampleRepo = {
    id: 42,
    full_name: 'facebook/react',
    name: 'react',
    owner: { login: 'facebook', avatar_url: 'https://example.com/avatar.png' },
    description: 'The library for web and native user interfaces.',
    html_url: 'https://github.com/facebook/react',
    language: 'JavaScript',
    stargazers_count: 230000,
    forks_count: 47000,
    topics: ['react', 'ui'],
    ai_summary: 'Component-based UI library.',
    ai_tags: ['frontend', 'declarative'],
    custom_description: 'My personal React note.',
    custom_category: 'Frontend',
    created_at: '2025-01-01T00:00:00Z',
    updated_at: '2026-02-01T00:00:00Z',
    pushed_at: '2026-02-01T00:00:00Z',
  };

  const manager = createPluginManager({
    pluginsRoot: path.join(workspace, 'plugins'),
    statePath: path.join(workspace, 'plugins-state.json'),
    dataRoot: path.join(workspace, 'plugin-data'),
    logsRoot: path.join(workspace, 'plugin-logs'),
    runtimeTimeoutMs: 2000,
  });

  const source = path.resolve(__dirname, '../../examples/plugins/obsidian-exporter');
  const pluginId = 'com.githubstarsmanager.obsidian-exporter';
  t.after(async () => {
    await manager.disable(pluginId).catch(() => {});
  });

  assert.deepEqual(await manager.installFromDirectory(source), { success: true, pluginId });
  assert.deepEqual(
    await manager.enable(pluginId, [
      'repositories:read',
      'repositories:personal-read',
      'clipboard:write',
    ]),
    { success: true },
  );

  // 1. Repository action: copy-obsidian-note
  const actionResult = await manager.runAction({
    pluginId,
    actionId: 'copy-obsidian-note',
    repositories: [sampleRepo],
  });
  assert.equal(actionResult.success, true);
  assert.equal(actionResult.result.type, 'text');
  assert.equal(actionResult.result.suggestedAction, 'copy');
  assert.match(actionResult.result.content, /^---\n/);
  assert.match(actionResult.result.content, /full_name: facebook\/react/);
  assert.match(actionResult.result.content, /<!-- GSM:AUTO-START -->/);
  assert.match(actionResult.result.content, /<!-- GSM:AUTO-END -->/);

  // 2. Single/flat exporter: obsidian-markdown
  const singleExport = await manager.runExporter({
    pluginId,
    exporterId: 'obsidian-markdown',
    repositories: [sampleRepo],
  });
  assert.equal(singleExport.success, true);
  assert.equal(singleExport.result.fileName, 'obsidian-stars.md');
  assert.equal(singleExport.result.mimeType, 'text/markdown');
  assert.match(singleExport.result.content, /facebook\/react/);
  assert.ok(Array.isArray(singleExport.result.files));

  // 3. Multi-file exporter: obsidian-by-category (including reserved/control/wikilink chars)
  const edgeRepo = {
    ...sampleRepo,
    id: 43,
    full_name: 'org/bad\x00#name^[v1]',
    name: 'bad\x00#name^[v1]',
    custom_category: 'CON',
  };
  const multiExport = await manager.runExporter({
    pluginId,
    exporterId: 'obsidian-by-category',
    repositories: [sampleRepo, edgeRepo],
  });
  assert.equal(multiExport.success, true);
  assert.equal(multiExport.result.fileName, 'obsidian-stars-by-category.md');
  assert.ok(Array.isArray(multiExport.result.files));
  const indexFile = multiExport.result.files.find((f) => f.relativePath === 'index.md');
  assert.ok(indexFile, 'expected index.md in multi-file export');
  assert.match(indexFile.content, /\[\[.*facebook--react\|facebook\/react\]\]/);
  const noteFile = multiExport.result.files.find((f) =>
    f.relativePath.endsWith('facebook--react.md'),
  );
  assert.ok(noteFile, 'expected facebook--react.md in multi-file export');
  assert.match(noteFile.content, /<!-- GSM:AUTO-END -->/);
  const edgeNote = multiExport.result.files.find((f) => f.relativePath.includes('CON_'));
  assert.ok(edgeNote, 'expected Windows reserved category name to be sanitized');
  assert.ok(!/[#^[\]]/.test(edgeNote.relativePath));
  assert.ok(Array.from(edgeNote.relativePath).every((ch) => ch.charCodeAt(0) > 0x1f));

  // 4. Disable & uninstall
  assert.deepEqual(await manager.disable(pluginId), { success: true });
  const uninstallResult = await manager.uninstall(pluginId);
  assert.equal(uninstallResult.success, true);
});
