const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

function loadObsidianWorker() {
  // The repo root package.json sets "type": "module"; the plugin worker is CommonJS
  // and is installed outside the repo at runtime, so evaluate it as a CJS module here.
  const source = fs.readFileSync(
    path.join(__dirname, '../../examples/plugins/obsidian-exporter/worker.js'),
    'utf8',
  );
  const module = { exports: {} };
  vm.runInNewContext(source, { module, exports: module.exports });
  return module.exports;
}

const obsidianWorker = loadObsidianWorker();

function sampleRepository(overrides = {}) {
  return {
    id: 1,
    name: 'project',
    full_name: 'owner/project',
    description: 'Example description',
    html_url: 'https://github.com/owner/project',
    stargazers_count: 10,
    forks_count: 2,
    language: 'TypeScript',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-02T00:00:00Z',
    pushed_at: '2026-01-03T00:00:00Z',
    owner: { login: 'owner' },
    topics: ['desktop'],
    ...overrides,
  };
}

test('escapes literal GSM auto-section markers from user-controlled repository fields', () => {
  const repo = sampleRepository({
    name: 'project <!-- GSM:AUTO-START -->',
    full_name: 'owner/<!-- GSM:AUTO-END -->',
    description: 'before <!-- GSM:AUTO-START --> after',
    custom_notes: 'note <!-- GSM:AUTO-END --> end',
    custom_category: 'cat <!-- GSM:AUTO-START -->',
    custom_tags: ['tag <!-- GSM:AUTO-END -->'],
    topics: ['topic <!-- GSM:AUTO-START -->'],
    ai_summary: 'summary <!-- GSM:AUTO-END -->',
    ai_tags: ['ai <!-- GSM:AUTO-START -->'],
  });

  const { files } = obsidianWorker.runExporter({
    exporterId: 'obsidian-by-category',
    repositories: [repo],
    options: { useWikilinks: false, groupByCategory: false },
  });
  assert.ok(Array.isArray(files));
  const noteFile = files.find((file) => file.relativePath.startsWith('Repositories/'));
  const indexFile = files.find((file) => file.relativePath === 'index.md');
  assert.ok(noteFile);
  assert.ok(indexFile);

  for (const file of [noteFile, indexFile]) {
    assert.equal(file.content.split('<!-- GSM:AUTO-START -->').length - 1, 1);
    assert.equal(file.content.split('<!-- GSM:AUTO-END -->').length - 1, 1);
  }
  assert.match(noteFile.content, /&lt;!-- GSM:AUTO-START --&gt;/);
  assert.match(noteFile.content, /&lt;!-- GSM:AUTO-END --&gt;/);
  assert.match(indexFile.content, /&lt;!-- GSM:AUTO-START --&gt;/);
  assert.match(indexFile.content, /&lt;!-- GSM:AUTO-END --&gt;/);
});

test('encodes spaces and parentheses in non-wikilink Markdown links', () => {
  const repo = sampleRepository({
    id: 2,
    name: 'my (project)',
    full_name: 'owner/my (project)',
    custom_category: 'Tools (Dev)',
  });

  const { files } = obsidianWorker.runExporter({
    exporterId: 'obsidian-by-category',
    repositories: [repo],
    options: { useWikilinks: false, groupByCategory: true },
  });
  const indexFile = files.find((file) => file.relativePath === 'index.md');
  assert.ok(indexFile);
  const noteFile = files.find(
    (file) => file.relativePath === 'Repositories/Tools (Dev)/owner--my (project).md',
  );
  assert.ok(noteFile, 'expected sanitized path containing spaces and parentheses');

  const linkMatch = indexFile.content.match(/\]\(([^)]+)\)/);
  assert.ok(linkMatch);
  assert.equal(linkMatch[1], 'Repositories/Tools%20%28Dev%29/owner--my%20%28project%29.md');
  assert.doesNotMatch(linkMatch[1], /[ ()]/);
});
