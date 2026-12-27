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

test('blocks overwriting unmanaged files and leaves no partial output', () => {
  withTempDir((targetDir) => {
    fs.writeFileSync(path.join(targetDir, 'notes.md'), 'my personal notes', 'utf8');

    assert.throws(
      () =>
        writeExporterBundleToDirectory({
          targetDir,
          files: [
            { relativePath: 'safe.md', content: 'ok' },
            { relativePath: 'notes.md', content: 'generated' },
          ],
        }),
      { code: 'PLUGIN_EXPORT_OVERWRITE_BLOCKED' },
    );

    assert.equal(fs.readFileSync(path.join(targetDir, 'notes.md'), 'utf8'), 'my personal notes');
    assert.equal(fs.existsSync(path.join(targetDir, 'safe.md')), false);
  });
});

test('preserves manual notes after GSM:AUTO-END when overwriting managed files', () => {
  withTempDir((targetDir) => {
    const existing = [
      '---',
      'gsm_managed: true',
      '---',
      '<!-- GSM:AUTO-START -->',
      '# Old',
      '<!-- GSM:AUTO-END -->',
      '',
      '## My Manual Notes',
      'keep me',
      '',
    ].join('\n');
    fs.writeFileSync(path.join(targetDir, 'index.md'), existing, 'utf8');

    const next = [
      '---',
      'gsm_managed: true',
      '---',
      '<!-- GSM:AUTO-START -->',
      '# New',
      '<!-- GSM:AUTO-END -->',
      '',
    ].join('\n');
    writeExporterBundleToDirectory({
      targetDir,
      files: [{ relativePath: 'index.md', content: next }],
    });

    const written = fs.readFileSync(path.join(targetDir, 'index.md'), 'utf8');
    assert.match(written, /# New/);
    assert.doesNotMatch(written, /# Old/);
    assert.match(written, /## My Manual Notes\nkeep me/);
  });
});

test('accepts gsm_managed frontmatter without auto markers as managed', () => {
  withTempDir((targetDir) => {
    fs.writeFileSync(
      path.join(targetDir, 'managed.md'),
      '---\ngsm_managed: true\n---\nold body\n',
      'utf8',
    );

    writeExporterBundleToDirectory({
      targetDir,
      files: [{ relativePath: 'managed.md', content: '---\ngsm_managed: true\n---\nnew body\n' }],
    });

    assert.equal(
      fs.readFileSync(path.join(targetDir, 'managed.md'), 'utf8'),
      '---\ngsm_managed: true\n---\nnew body\n',
    );
  });
});

test('keeps the original managed file and removes temp files when atomic rename fails', () => {
  withTempDir((targetDir) => {
    const original = '---\ngsm_managed: true\n---\nold\n';
    fs.writeFileSync(path.join(targetDir, 'index.md'), original, 'utf8');
    const failingFs = Object.create(fs);
    failingFs.renameSync = () => {
      throw new Error('simulated rename failure');
    };

    assert.throws(
      () =>
        writeExporterBundleToDirectory({
          targetDir,
          files: [{ relativePath: 'index.md', content: '---\ngsm_managed: true\n---\nnew\n' }],
          fsModule: failingFs,
        }),
      /simulated rename failure/,
    );

    assert.equal(fs.readFileSync(path.join(targetDir, 'index.md'), 'utf8'), original);
    const leftoverTempFiles = fs
      .readdirSync(targetDir)
      .filter((name) => name.startsWith('.gsm-export-'));
    assert.deepEqual(leftoverTempFiles, []);
  });
});

test('rejects final symlink targets and file/directory conflicts', () => {
  withTempDir((baseDir) => {
    const vaultDir = path.join(baseDir, 'vault');
    const outsideFile = path.join(baseDir, 'outside.md');
    fs.mkdirSync(vaultDir);
    fs.writeFileSync(outsideFile, 'outside', 'utf8');
    fs.symlinkSync(outsideFile, path.join(vaultDir, 'linked.md'));

    assert.throws(
      () =>
        writeExporterBundleToDirectory({
          targetDir: vaultDir,
          files: [{ relativePath: 'linked.md', content: 'overwrite attempt' }],
        }),
      { code: 'PLUGIN_EXPORT_UNSAFE_PATH' },
    );
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'outside');

    assert.throws(
      () =>
        writeExporterBundleToDirectory({
          targetDir: vaultDir,
          files: [
            { relativePath: 'foo', content: 'file' },
            { relativePath: 'foo/bar.md', content: 'nested' },
          ],
        }),
      { code: 'PLUGIN_RESULT_INVALID' },
    );
    assert.equal(fs.existsSync(path.join(vaultDir, 'foo')), false);
  });
});
