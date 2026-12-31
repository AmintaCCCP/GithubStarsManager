const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { writeExporterBundleToDirectory } = require('./exporterBundleWriter');

async function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-exporter-bundle-'));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('writes nested multi-file Vault structure safely into target directory', async () => {
  await withTempDir(async (targetDir) => {
    const result = await writeExporterBundleToDirectory({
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

test('rejects path traversal and absolute paths without writing any files', async () => {
  await withTempDir(async (targetDir) => {
    await assert.rejects(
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

    await assert.rejects(
      () =>
        writeExporterBundleToDirectory({
          targetDir,
          files: [{ relativePath: '/etc/passwd', content: 'evil' }],
        }),
      { code: 'PLUGIN_RESULT_INVALID' },
    );
  });
});

test('rejects symlink escape targets inside Vault directory without writing outside', async () => {
  await withTempDir(async (baseDir) => {
    const vaultDir = path.join(baseDir, 'vault');
    const outsideDir = path.join(baseDir, 'outside');
    fs.mkdirSync(vaultDir);
    fs.mkdirSync(outsideDir);
    fs.symlinkSync(outsideDir, path.join(vaultDir, 'linked'));

    await assert.rejects(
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

test('rejects missing/non-directory targetDir and empty or duplicate bundles', async () => {
  await withTempDir(async (baseDir) => {
    const filePath = path.join(baseDir, 'not-a-dir.txt');
    fs.writeFileSync(filePath, 'hello', 'utf8');

    await assert.rejects(
      () =>
        writeExporterBundleToDirectory({
          targetDir: filePath,
          files: [{ relativePath: 'a.md', content: 'x' }],
        }),
      { code: 'PLUGIN_EXPORT_INVALID_DIR' },
    );

    await assert.rejects(
      () =>
        writeExporterBundleToDirectory({
          targetDir: baseDir,
          files: [],
        }),
      { code: 'PLUGIN_EXPORT_BUNDLE_EMPTY' },
    );

    await assert.rejects(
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

test('blocks overwriting unmanaged files and leaves no partial output', async () => {
  await withTempDir(async (targetDir) => {
    fs.writeFileSync(path.join(targetDir, 'notes.md'), 'my personal notes', 'utf8');

    await assert.rejects(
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

test('allowUnmanagedOverwrite permits only the unmanaged-content check to be bypassed', async () => {
  await withTempDir(async (targetDir) => {
    fs.writeFileSync(path.join(targetDir, 'notes.md'), 'my personal notes', 'utf8');

    await writeExporterBundleToDirectory({
      targetDir,
      files: [{ relativePath: 'notes.md', content: 'generated' }],
      allowUnmanagedOverwrite: true,
    });
    assert.equal(fs.readFileSync(path.join(targetDir, 'notes.md'), 'utf8'), 'generated');
  });
});

test('allowUnmanagedOverwrite still rejects symlinked parent directories and final symlinks', async () => {
  await withTempDir(async (baseDir) => {
    const vaultDir = path.join(baseDir, 'vault');
    const outsideDir = path.join(baseDir, 'outside');
    const outsideFile = path.join(baseDir, 'outside.md');
    fs.mkdirSync(vaultDir);
    fs.mkdirSync(outsideDir);
    fs.symlinkSync(outsideDir, path.join(vaultDir, 'linked'));
    fs.writeFileSync(outsideFile, 'outside', 'utf8');
    fs.symlinkSync(outsideFile, path.join(vaultDir, 'linked.md'));

    await assert.rejects(
      () =>
        writeExporterBundleToDirectory({
          targetDir: vaultDir,
          files: [{ relativePath: 'linked/pwn.md', content: 'escaped' }],
          allowUnmanagedOverwrite: true,
        }),
      { code: 'PLUGIN_EXPORT_UNSAFE_PATH' },
    );
    assert.equal(fs.existsSync(path.join(outsideDir, 'pwn.md')), false);

    await assert.rejects(
      () =>
        writeExporterBundleToDirectory({
          targetDir: vaultDir,
          files: [{ relativePath: 'linked.md', content: 'escaped' }],
          allowUnmanagedOverwrite: true,
        }),
      { code: 'PLUGIN_EXPORT_UNSAFE_PATH' },
    );
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'outside');
  });
});

test('preserves manual notes after GSM:AUTO-END when overwriting managed files', async () => {
  await withTempDir(async (targetDir) => {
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
    await writeExporterBundleToDirectory({
      targetDir,
      files: [{ relativePath: 'index.md', content: next }],
    });

    const written = fs.readFileSync(path.join(targetDir, 'index.md'), 'utf8');
    assert.match(written, /# New/);
    assert.doesNotMatch(written, /# Old/);
    assert.match(written, /## My Manual Notes\nkeep me/);
  });
});

test('accepts gsm_managed frontmatter without auto markers as managed', async () => {
  await withTempDir(async (targetDir) => {
    fs.writeFileSync(
      path.join(targetDir, 'managed.md'),
      '---\ngsm_managed: true\n---\nold body\n',
      'utf8',
    );

    await writeExporterBundleToDirectory({
      targetDir,
      files: [{ relativePath: 'managed.md', content: '---\ngsm_managed: true\n---\nnew body\n' }],
    });

    assert.equal(
      fs.readFileSync(path.join(targetDir, 'managed.md'), 'utf8'),
      '---\ngsm_managed: true\n---\nnew body\n',
    );
  });
});

test('keeps the original managed file and removes temp files when atomic rename fails', async () => {
  await withTempDir(async (targetDir) => {
    const original = '---\ngsm_managed: true\n---\nold\n';
    fs.writeFileSync(path.join(targetDir, 'index.md'), original, 'utf8');
    const failingFs = {
      promises: {
        ...fs.promises,
        rename: async () => {
          throw new Error('simulated rename failure');
        },
      },
    };

    await assert.rejects(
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

test('rejects final symlink targets and file/directory conflicts', async () => {
  await withTempDir(async (baseDir) => {
    const vaultDir = path.join(baseDir, 'vault');
    const outsideFile = path.join(baseDir, 'outside.md');
    fs.mkdirSync(vaultDir);
    fs.writeFileSync(outsideFile, 'outside', 'utf8');
    fs.symlinkSync(outsideFile, path.join(vaultDir, 'linked.md'));

    await assert.rejects(
      () =>
        writeExporterBundleToDirectory({
          targetDir: vaultDir,
          files: [{ relativePath: 'linked.md', content: 'overwrite attempt' }],
        }),
      { code: 'PLUGIN_EXPORT_UNSAFE_PATH' },
    );
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'outside');

    await assert.rejects(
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

test('writes hundreds of files in shared directories concurrently without EEXIST races or blocking timers', async () => {
  await withTempDir(async (targetDir) => {
    const files = Array.from({ length: 400 }, (_, index) => ({
      relativePath: `repos/group-${index % 4}/repo-${index}.md`,
      content: `---\ngsm_managed: true\n---\n# Repo ${index}\n`,
    }));

    let timerTicks = 0;
    const interval = setInterval(() => {
      timerTicks += 1;
    }, 1);

    let mkdirCount = 0;
    const countingFs = {
      promises: {
        ...fs.promises,
        mkdir: async (...args) => {
          mkdirCount += 1;
          return fs.promises.mkdir(...args);
        },
      },
    };

    try {
      const result = await writeExporterBundleToDirectory({
        targetDir,
        files,
        fsModule: countingFs,
        concurrency: 16,
      });
      assert.equal(result.fileCount, 400);
      assert.ok(result.totalBytes > 0);
      // 1 for 'repos' + 4 for 'group-0..3' = 5 deduplicated mkdir calls instead of 400+
      assert.equal(mkdirCount, 5);
      assert.ok(timerTicks > 0, 'event loop timer should tick during async export');
    } finally {
      clearInterval(interval);
    }
  });
});
