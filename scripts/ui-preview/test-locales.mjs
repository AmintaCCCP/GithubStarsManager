/* Unit tests for the zero-dependency locale resolver in locales.mjs.
 * Uses a local node:http server so no external dependencies (or Playwright)
 * are required. Run: node test-locales.mjs */
import http from 'node:http';
import assert from 'node:assert/strict';
import { createLocaleResolver, collectLocaleNamespaces } from './locales.mjs';

let failures = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Start a disposable HTTP server returning JSON payloads for mapped paths
 * and HTTP 404 for everything else, recording every requested pathname.
 * @param {Record<string, unknown>} routes - Map of pathname -> JSON value.
 */
async function withServer(routes, fn) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const pathname = (req.url ?? '').split('?')[0];
    requests.push(pathname);
    if (Object.hasOwn(routes, pathname)) {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(routes[pathname]));
      return;
    }
    res.statusCode = 404;
    res.end('Not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await fn({ baseUrl, requests });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

await test('collectLocaleNamespaces extracts unique sorted namespaces', () => {
  assert.deepEqual(
    collectLocaleNamespaces([
      'repositories:repositoryCard.edit-repository-info',
      'app:searchBar.chat-history',
      'repositories:batchStar.title',
      'releases:repositoryReleaseSheet.notes',
      'invalid-no-colon',
      ':missing-namespace',
    ]),
    ['app', 'releases', 'repositories'],
  );
});

await test('resolves keys across core.json and deferred.json with caching', async () => {
  await withServer(
    {
      '/locales/zh/core.json': {
        app: {
          generalPanel: { 'token-permission-guide': '令牌权限指南' },
          searchBar: { 'chat-history': '对话历史' },
        },
        repositories: {
          repositoryCard: { 'edit-repository-info': '编辑仓库信息' },
        },
      },
      '/locales/zh/deferred.json': {
        gists: {
          gistView: { new: '新建 Gist' },
        },
        releases: {
          repositoryReleaseSheet: { notes: '发布说明' },
        },
        discovery: {
          externalFeeds: { manage: '管理外部源' },
        },
      },
    },
    async ({ baseUrl, requests }) => {
      const resolver = createLocaleResolver(baseUrl);
      assert.equal(
        await resolver.resolveLocaleText('app:generalPanel.token-permission-guide'),
        '令牌权限指南',
      );
      assert.equal(
        await resolver.resolveLocaleText('repositories:repositoryCard.edit-repository-info'),
        '编辑仓库信息',
      );
      assert.equal(await resolver.resolveLocaleText('gists:gistView.new'), '新建 Gist');
      assert.equal(
        await resolver.resolveLocaleText('releases:repositoryReleaseSheet.notes'),
        '发布说明',
      );
      assert.equal(
        await resolver.resolveLocaleText('discovery:externalFeeds.manage'),
        '管理外部源',
      );
      assert.equal(await resolver.resolveLocaleText('app:searchBar.chat-history'), '对话历史');

      // Tiered bundles are fetched once each; no per-namespace fallback requests.
      assert.deepEqual([...requests].sort(), [
        '/locales/zh/core.json',
        '/locales/zh/deferred.json',
      ]);

      const preflight = await resolver.assertLocaleBundlesReachable([
        'app',
        'repositories',
        'gists',
        'releases',
        'discovery',
      ]);
      assert.deepEqual(preflight.loadedTiers, ['core', 'deferred']);
      assert.deepEqual(preflight.namespaces, [
        'app',
        'repositories',
        'gists',
        'releases',
        'discovery',
      ]);
    },
  );
});

await test('falls back to /locales/zh/<ns>.json when tiered bundles return 404', async () => {
  await withServer(
    {
      '/locales/zh/app.json': {
        pluginSettingsPanel: { 'browse-plugins': '浏览插件' },
      },
      '/locales/zh/repositories.json': {
        repositoryCard: { 'ask-this-repository': '向此仓库提问' },
      },
    },
    async ({ baseUrl, requests }) => {
      const resolver = createLocaleResolver(baseUrl);
      assert.equal(
        await resolver.resolveLocaleText('app:pluginSettingsPanel.browse-plugins'),
        '浏览插件',
      );
      assert.equal(
        await resolver.resolveLocaleText('repositories:repositoryCard.ask-this-repository'),
        '向此仓库提问',
      );
      // Repeated lookup should use the per-namespace fallback cache.
      assert.equal(
        await resolver.resolveLocaleText('app:pluginSettingsPanel.browse-plugins'),
        '浏览插件',
      );

      assert.equal(requests.filter((p) => p === '/locales/zh/core.json').length, 1);
      assert.equal(requests.filter((p) => p === '/locales/zh/deferred.json').length, 1);
      assert.equal(requests.filter((p) => p === '/locales/zh/app.json').length, 1);
      assert.equal(requests.filter((p) => p === '/locales/zh/repositories.json').length, 1);

      const preflight = await resolver.assertLocaleBundlesReachable(['app', 'repositories']);
      assert.deepEqual(preflight.loadedTiers, []);
      assert.deepEqual(preflight.namespaces, ['app', 'repositories']);
    },
  );
});

await test('returns null for missing keys, empty values, non-string nodes, and malformed keys', async () => {
  await withServer(
    {
      '/locales/zh/core.json': {
        app: {
          nested: { empty: '   ', label: '确定' },
        },
      },
      '/locales/zh/deferred.json': {},
    },
    async ({ baseUrl }) => {
      const resolver = createLocaleResolver(baseUrl);
      assert.equal(await resolver.resolveLocaleText('app:nested.label'), '确定');
      assert.equal(await resolver.resolveLocaleText('app:nested.missing'), null);
      assert.equal(await resolver.resolveLocaleText('app:nested.empty'), null);
      assert.equal(await resolver.resolveLocaleText('app:nested'), null);
      assert.equal(await resolver.resolveLocaleText('app:nested.toString'), null);
      assert.equal(await resolver.resolveLocaleText('missingNs:some.key'), null);
      assert.equal(await resolver.resolveLocaleText('malformed-key'), null);
      assert.equal(await resolver.resolveLocaleText(':no-namespace'), null);
    },
  );
});

await test('preflight fails with a clear error when all locale endpoints return HTTP 404', async () => {
  await withServer({}, async ({ baseUrl }) => {
    const resolver = createLocaleResolver(baseUrl);
    await assert.rejects(
      () => resolver.assertLocaleBundlesReachable(['app', 'repositories']),
      /Locale preflight failed: missing zh locale namespace\(s\) \[app, repositories\]/,
    );

    const resolverNoNs = createLocaleResolver(baseUrl);
    await assert.rejects(
      () => resolverNoNs.assertLocaleBundlesReachable(),
      /Locale preflight failed: no zh locale bundles are reachable/,
    );
  });
});

await test('preflight fails when a required namespace is missing from tiered bundles and fallback', async () => {
  await withServer(
    {
      '/locales/zh/core.json': {
        app: { title: '应用' },
      },
      '/locales/zh/deferred.json': {
        releases: { title: '发布' },
      },
    },
    async ({ baseUrl }) => {
      const resolver = createLocaleResolver(baseUrl);
      await assert.rejects(
        () => resolver.assertLocaleBundlesReachable(['app', 'releases', 'futureTierNs']),
        /Locale preflight failed: missing zh locale namespace\(s\) \[futureTierNs\]/,
      );
    },
  );
});

process.exit(failures ? 1 : 0);
