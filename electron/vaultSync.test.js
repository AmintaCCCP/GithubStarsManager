const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  AUTO_START_MARKER,
  AUTO_END_MARKER,
  mergeAutoBlock,
  checkDirectory,
  syncVault,
} = require('./vaultSync');

test('mergeAutoBlock preserves manual user notes outside GSM markers', () => {
  const existing = [
    '# Custom Header Note',
    '',
    AUTO_START_MARKER,
    'Old auto content',
    AUTO_END_MARKER,
    '',
    '## My Personal Takeaways',
    '- Important benchmark notes',
  ].join('\n');

  const incoming = [
    '---',
    'stars: 42',
    '---',
    '',
    AUTO_START_MARKER,
    'Fresh auto content v2',
    AUTO_END_MARKER,
  ].join('\n');

  const merged = mergeAutoBlock(existing, incoming);
  assert.ok(merged.includes('# Custom Header Note'));
  assert.ok(merged.includes('Fresh auto content v2'));
  assert.ok(!merged.includes('Old auto content'));
  assert.ok(merged.includes('## My Personal Takeaways'));
  assert.ok(merged.includes('- Important benchmark notes'));
});

test('syncVault writes incrementally, skips unchanged files, supports dryRun, and blocks path traversal', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-vault-test-'));
  try {
    const check = checkDirectory(tempDir);
    assert.equal(check.ok, true);
    assert.equal(check.path, path.resolve(tempDir));

    const blocked = syncVault({
      targetDir: tempDir,
      files: [{ relativePath: '../escape.md', content: 'should be blocked' }],
    });
    assert.equal(blocked.success, false);
    assert.equal(fs.existsSync(path.join(tempDir, '..', 'escape.md')), false);

    const files = [
      {
        relativePath: 'index.md',
        content: `${AUTO_START_MARKER}\n# Index\n${AUTO_END_MARKER}\n`,
      },
      {
        relativePath: 'Repositories/Tools/owner--repo.md',
        content: `${AUTO_START_MARKER}\n# owner/repo\n${AUTO_END_MARKER}\n`,
      },
    ];

    // Dry run should report counts without writing files
    const preview = syncVault({ targetDir: tempDir, files, dryRun: true });
    assert.equal(preview.success, true);
    assert.equal(preview.summary.added, 2);
    assert.equal(preview.summary.dryRun, true);
    assert.equal(fs.existsSync(path.join(tempDir, 'index.md')), false);

    // Real sync writes safe files
    const firstSync = syncVault({ targetDir: tempDir, files });
    assert.equal(firstSync.success, true);
    assert.equal(firstSync.summary.added, 2);
    assert.equal(firstSync.summary.updated, 0);
    assert.equal(fs.existsSync(path.join(tempDir, 'Repositories/Tools/owner--repo.md')), true);

    // Second identical sync skips unchanged files
    const secondSync = syncVault({ targetDir: tempDir, files });
    assert.equal(secondSync.success, true);
    assert.equal(secondSync.summary.added, 0);
    assert.equal(secondSync.summary.updated, 0);
    assert.equal(secondSync.summary.skipped, 2);

    // Manual note appended by user is preserved on update
    const repoPath = path.join(tempDir, 'Repositories/Tools/owner--repo.md');
    fs.appendFileSync(repoPath, '\n## User Section\nKeep me!\n', 'utf8');

    const thirdSync = syncVault({
      targetDir: tempDir,
      files: [
        {
          relativePath: 'Repositories/Tools/owner--repo.md',
          content: `${AUTO_START_MARKER}\n# owner/repo updated\n${AUTO_END_MARKER}\n`,
        },
      ],
      preserveManualNotes: true,
    });
    assert.equal(thirdSync.success, true);
    assert.equal(thirdSync.summary.updated, 1);
    const updatedContent = fs.readFileSync(repoPath, 'utf8');
    assert.ok(updatedContent.includes('# owner/repo updated'));
    assert.ok(updatedContent.includes('## User Section'));
    assert.ok(updatedContent.includes('Keep me!'));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
