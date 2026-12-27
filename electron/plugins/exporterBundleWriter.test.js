const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { writeExporterBundleToDirectory } = require('./exporterBundleWriter');

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-exporter-bundle-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('writes nested multi-file Vault structure safely into target directory', () => {
  withTempDir((targetDir) => {
    const result = writeExporterBundleToDirectory({
      targetDir,
      files: [
        { relativePath: 'index.md', content: '# My Stars\n' },
        { relativePath: 'repos/owner-project.md', content: '---\ntitle: project\n---\n' },
        { relativePath: 'categories/dev-tools/summary.md', content: '## Dev Tools\n' },
      ],
    });

    assert.equal(result.fileCount, 3);
    assert.equal(result.targetDir, fs.realpathSync(targetDir));
    assert.ok(result.totalBytes > 0);
    assert.equal(fs.readFileSync(path.join(targetDir, 'index.md'), 'utf8'), '# My Stars\n');
    assert.equal(
      fs.readFileSync(path.join(targetDir, 'repos', 'owner-project.md'), 'utf8'),
      '---\ntitle: project\n---\n',
    );
    assert.equal(
      fs.readFileSync(path.join(targetDir, 'categories', 'dev-tools', 'summary.md'), 'utf8'),
      '## Dev Tools\n',
    );
  });
});

test('rejects path traversal and absolute paths without writing any files', () => {
  withTempDir((targetDir) => {
    assert.throws(
      () =>
        writeExporterBundleToDirectory({
          targetDir,
          files: [
            { relativePath: 'safe.md', content: 'ok' },
            { relativePath: '../escape.md', content: 'evil' },
          ],
        }),
      { code: 'PLUGIN_RESULT_INVALID' },
    );
    assert.equal(fs.existsSync(path.join(targetDir, 'safe.md')), false);

    assert.throws(
      () =>
        writeExporterBundleToDirectory({
          targetDir,
          files: [{ relativePath: '/etc/passwd', content: 'evil' }],
        }),
      { code: 'PLUGIN_RESULT_INVALID' },
    );
  });
});

test('rejects symlink escape targets inside Vault directory without writing outside', () => {
  withTempDir((baseDir) => {
    const vaultDir = path.join(baseDir, 'vault');
    const outsideDir = path.join(baseDir, 'outside');
    fs.mkdirSync(vaultDir);
    fs.mkdirSync(outsideDir);
    fs.symlinkSync(outsideDir, path.join(vaultDir, 'linked'));

    assert.throws(
      () =>
        writeExporterBundleToDirectory({
          targetDir: vaultDir,
          files: [{ relativePath: 'linked/pwn.md', content: 'escaped' }],
        }),
      { code: 'PLUGIN_EXPORT_UNSAFE_PATH' },
    );
    assert.equal(fs.existsSync(path.join(outsideDir, 'pwn.md')), false);
  });
});

test('rejects missing/non-directory targetDir and empty or duplicate bundles', () => {
  withTempDir((baseDir) => {
    const filePath = path.join(baseDir, 'not-a-dir.txt');
    fs.writeFileSync(filePath, 'hello', 'utf8');

    assert.throws(
      () =>
        writeExporterBundleToDirectory({
          targetDir: filePath,
          files: [{ relativePath: 'a.md', content: 'x' }],
        }),
      { code: 'PLUGIN_EXPORT_INVALID_DIR' },
    );

    assert.throws(
      () =>
        writeExporterBundleToDirectory({
          targetDir: baseDir,
          files: [],
        }),
      { code: 'PLUGIN_EXPORT_BUNDLE_EMPTY' },
    );

    assert.throws(
      () =>
        writeExporterBundleToDirectory({
          targetDir: baseDir,
          files: [
            { relativePath: 'dup.md', content: '1' },
            { relativePath: 'dup.md', content: '2' },
          ],
        }),
      { code: 'PLUGIN_RESULT_INVALID' },
    );
  });
});
