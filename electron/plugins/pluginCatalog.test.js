const assert = require('node:assert/strict');
const test = require('node:test');

const { createPluginCatalog } = require('./pluginCatalog');

function repository() {
  return {
    id: 1,
    name: 'project',
    full_name: 'owner/project',
    description: 'Desktop manager',
    html_url: 'https://github.com/owner/project',
    stargazers_count: 4,
    forks_count: 1,
    language: 'TypeScript',
    created_at: '2026-01-01',
    updated_at: '2026-01-02',
    pushed_at: '2026-01-03',
    owner: { login: 'owner', avatar_url: 'private' },
    topics: ['electron'],
  };
}

function release() {
  return {
    id: 2,
    tag_name: 'v1.0.0',
    name: 'One',
    body: 'Notes',
    published_at: '2026-01-04',
    html_url: 'https://github.com/owner/project/releases/tag/v1.0.0',
    repository: { id: 1, full_name: 'owner/project', name: 'project' },
    assets: [
      {
        id: 3,
        name: 'project-x64.exe',
        size: 100,
        download_count: 5,
        browser_download_url:
          'https://github.com/owner/project/releases/download/v1.0.0/project-x64.exe',
        content_type: 'application/octet-stream',
        created_at: '2026-01-04',
        updated_at: '2026-01-04',
      },
    ],
  };
}

test('stores trusted download URLs but returns only sanitized GitHub data', () => {
  const catalog = createPluginCatalog();
  assert.deepEqual(catalog.update({ repositories: [repository()], releases: [release()] }), {
    repositories: 1,
    releases: 1,
  });
  assert.equal(catalog.searchRepositories('electron')[0].full_name, 'owner/project');
  assert.equal('avatar_url' in catalog.getRepository(1).owner, false);
  assert.equal('browser_download_url' in catalog.getRelease(2).assets[0], false);
  assert.equal(
    catalog.getDownloadAsset(2, 3).asset.browser_download_url.includes('/project-x64.exe'),
    true,
  );
});

test('rejects non-GitHub and non-HTTPS asset URLs', () => {
  const catalog = createPluginCatalog();
  const input = release();
  input.assets[0].browser_download_url = 'https://evil.example/file.exe';
  assert.throws(() => catalog.update({ repositories: [], releases: [input] }), {
    code: 'PLUGIN_SNAPSHOT_INVALID',
  });
});

test('snapshot truncates releases with more than 500 assets instead of rejecting', () => {
  const catalog = createPluginCatalog();
  const oversized = release();
  oversized.assets = Array.from({ length: 600 }, (_, index) => ({
    id: 10 + index,
    name: `asset-${index}.zip`,
    size: 1,
    download_count: 0,
    browser_download_url: `https://github.com/owner/project/releases/download/v1.0.0/asset-${index}.zip`,
    content_type: 'application/octet-stream',
    created_at: '2026-01-04',
    updated_at: '2026-01-04',
  }));

  assert.deepEqual(catalog.update({ repositories: [repository()], releases: [oversized] }), {
    repositories: 1,
    releases: 1,
  });
  assert.equal(catalog.getRelease(2).assets.length, 500);
  assert.equal(catalog.getRelease(2).assets[0].name, 'asset-0.zip');
  assert.equal(
    catalog.getDownloadAsset(2, 10).asset.browser_download_url.includes('asset-0.zip'),
    true,
  );
});

test('direct plugin release submissions keep the strict 500-asset limit', () => {
  const catalog = createPluginCatalog();
  const oversized = release();
  oversized.assets = Array.from({ length: 501 }, (_, index) => ({
    id: 10 + index,
    name: `asset-${index}.zip`,
    size: 1,
    download_count: 0,
    browser_download_url: `https://github.com/owner/project/releases/download/v1.0.0/asset-${index}.zip`,
    content_type: 'application/octet-stream',
    created_at: '2026-01-04',
    updated_at: '2026-01-04',
  }));

  assert.throws(() => catalog.upsert(repository(), oversized));
});

test('does not partially update a repository when release validation fails', () => {
  const catalog = createPluginCatalog();
  const invalidRelease = release();
  invalidRelease.assets[0].browser_download_url = 'https://evil.example/file.exe';

  assert.throws(() => catalog.upsert(repository(), invalidRelease), {
    code: 'PLUGIN_SNAPSHOT_INVALID',
  });
  assert.equal(catalog.getRepository(1), null);
  assert.equal(catalog.getRelease(2), null);
});

test('measures the size budget against the retained snapshot, not the raw payload', () => {
  const catalog = createPluginCatalog();
  const noisy = repository();
  // Local-only metadata the Host never stores (AI summaries, custom overrides, …)
  // must not count against the documented 64 MiB snapshot budget, otherwise the
  // renderer logs 'Plugin data snapshot exceeds the size limit' on every change.
  noisy.ai_summary = 'x'.repeat(65 * 1024 * 1024);

  assert.deepEqual(catalog.update({ repositories: [noisy], releases: [release()] }), {
    repositories: 1,
    releases: 1,
  });
  assert.equal(catalog.getRepository(1).full_name, 'owner/project');
  assert.equal('ai_summary' in catalog.getRepository(1), false);
});

test('rejects a retained snapshot that exceeds the size budget', () => {
  const catalog = createPluginCatalog();
  // `body` is retained (capped at 256 KiB per release), so plenty of releases
  // still overflow the budget once sanitized.
  const releases = Array.from({ length: 300 }, (_, index) => ({
    ...release(),
    id: 1000 + index,
    body: 'x'.repeat(300 * 1024),
  }));

  assert.throws(() => catalog.update({ repositories: [], releases }), {
    code: 'PLUGIN_SNAPSHOT_INVALID',
    message: 'Plugin data snapshot exceeds the size limit',
  });
});

test('counts each release ID once in the size budget', () => {
  const catalog = createPluginCatalog();
  // Only the last record per ID is retained, so 300 copies of one release —
  // each just under the 256 KiB body cap — stay far below the 64 MiB budget.
  // Measuring every incoming record instead reports ~75 MiB and rejects a
  // snapshot the Host keeps as a single release.
  const duplicates = Array.from({ length: 300 }, () => ({
    ...release(),
    body: 'x'.repeat(300 * 1024),
  }));

  assert.deepEqual(catalog.update({ repositories: [], releases: duplicates }), {
    repositories: 0,
    releases: 1,
  });
  assert.equal(catalog.getRelease(2).body.length, 256 * 1024);
});

test('counts retained browser_download_url assets against the size budget', () => {
  const catalog = createPluginCatalog();
  // `browser_download_url` lives in the retained `assets`, not in the
  // sanitized `public` record, so an oversized URL has to hit the budget.
  const oversized = release();
  oversized.assets[0].browser_download_url = `https://github.com/owner/project/releases/download/v1.0.0/${'a'.repeat(65 * 1024 * 1024)}`;

  assert.throws(() => catalog.update({ repositories: [], releases: [oversized] }), {
    code: 'PLUGIN_SNAPSHOT_INVALID',
    message: 'Plugin data snapshot exceeds the size limit',
  });
});

test('reconstructs download asset metadata without exposing browser_download_url on public releases', () => {
  const catalog = createPluginCatalog();
  const multiAsset = release();
  multiAsset.assets = Array.from({ length: 100 }, (_, index) => ({
    id: 100 + index,
    name: `bundle-${index}.tar.gz`,
    size: 512 + index,
    download_count: index,
    browser_download_url: `https://github.com/owner/project/releases/download/v1.0.0/bundle-${index}.tar.gz`,
    content_type: 'application/gzip',
    created_at: '2026-01-04',
    updated_at: '2026-01-04',
  }));

  assert.deepEqual(catalog.update({ repositories: [repository()], releases: [multiAsset] }), {
    repositories: 1,
    releases: 1,
  });
  const publicRelease = catalog.getRelease(2);
  assert.equal(publicRelease.assets.length, 100);
  assert.equal('browser_download_url' in publicRelease.assets[73], false);

  const download = catalog.getDownloadAsset(2, 173);
  assert.equal(download.release.id, 2);
  assert.equal(download.asset.id, 173);
  assert.equal(download.asset.name, 'bundle-73.tar.gz');
  assert.equal(
    download.asset.browser_download_url,
    'https://github.com/owner/project/releases/download/v1.0.0/bundle-73.tar.gz',
  );
  // Reconstructing the download asset must not mutate the public release asset.
  assert.equal('browser_download_url' in catalog.getRelease(2).assets[73], false);
  assert.equal(catalog.getDownloadAsset(2, 999999), null);
});

test('rejects URLs with credentials, dot-segments, or non-github hosts even with fast-path validation', () => {
  const catalog = createPluginCatalog();
  for (const badUrl of [
    'http://github.com/owner/project/releases/download/v1.0.0/a.zip',
    'https://user:pass@github.com/owner/project/releases/download/v1.0.0/a.zip',
    'https://github.com.evil.example/owner/project/releases/download/v1.0.0/a.zip',
    'not-a-url',
  ]) {
    const input = release();
    input.assets[0].browser_download_url = badUrl;
    assert.throws(() => catalog.update({ repositories: [], releases: [input] }), {
      code: 'PLUGIN_SNAPSHOT_INVALID',
    });
  }
});

test('patch requests full sync before initial update and applies O(k) incremental mutations afterward', () => {
  const catalog = createPluginCatalog();
  assert.deepEqual(catalog.patch({ upsertRepositories: [repository()] }), {
    ok: false,
    needsFullSync: true,
  });

  catalog.update({ repositories: [repository()], releases: [release()] });

  const repo2 = { ...repository(), id: 2, name: 'second', full_name: 'owner/second' };
  const patchRes = catalog.patch({
    upsertRepositories: [repo2],
  });
  assert.deepEqual(patchRes, {
    ok: true,
    counts: { repositories: 2, releases: 1 },
  });
  assert.equal(catalog.getRepository(2).full_name, 'owner/second');
  assert.equal(catalog.getRelease(2).tag_name, 'v1.0.0');

  const removeRes = catalog.patch({
    removeRepositoryIds: [1],
    clearReleases: true,
  });
  assert.deepEqual(removeRes, {
    ok: true,
    counts: { repositories: 1, releases: 0 },
  });
  assert.equal(catalog.getRepository(1), null);
  assert.equal(catalog.getRepository(2).full_name, 'owner/second');
  assert.equal(catalog.getRelease(2), null);
});

test('patch atomically rolls back on invalid asset URL or 64 MiB size overflow', () => {
  const catalog = createPluginCatalog();
  catalog.update({ repositories: [repository()], releases: [release()] });

  const badRelease = release();
  badRelease.id = 99;
  badRelease.assets[0].browser_download_url = 'https://evil.example/malware.exe';

  assert.throws(
    () =>
      catalog.patch({
        upsertRepositories: [{ ...repository(), id: 5, full_name: 'owner/new' }],
        removeRepositoryIds: [1],
        upsertReleases: [badRelease],
      }),
    { code: 'PLUGIN_SNAPSHOT_INVALID' },
  );
  // Original catalog state must remain completely untouched.
  assert.equal(catalog.getRepository(1).full_name, 'owner/project');
  assert.equal(catalog.getRepository(5), null);
  assert.equal(catalog.getRelease(2).tag_name, 'v1.0.0');
  assert.equal(catalog.getRelease(99), null);

  const hugeReleases = Array.from({ length: 300 }, (_, index) => ({
    ...release(),
    id: 5000 + index,
    body: 'x'.repeat(300 * 1024),
  }));
  assert.throws(() => catalog.patch({ upsertReleases: hugeReleases }), {
    code: 'PLUGIN_SNAPSHOT_INVALID',
    message: 'Plugin data snapshot exceeds the size limit',
  });
  assert.equal(catalog.getRepository(1).full_name, 'owner/project');
  assert.equal(catalog.getRelease(5000), null);
});

test('upsert keeps byte budget consistent for subsequent patches', () => {
  const catalog = createPluginCatalog();
  catalog.update({ repositories: [repository()], releases: [] });

  const bigRelease = { ...release(), id: 42, body: 'b'.repeat(256 * 1024) };
  catalog.upsert(repository(), bigRelease);
  assert.equal(catalog.getRelease(42).body.length, 256 * 1024);

  // Removing the upserted release should reclaim its bytes cleanly.
  const removed = catalog.patch({ removeReleaseIds: [42] });
  assert.deepEqual(removed, { ok: true, counts: { repositories: 1, releases: 0 } });
  assert.equal(catalog.getRelease(42), null);
});
