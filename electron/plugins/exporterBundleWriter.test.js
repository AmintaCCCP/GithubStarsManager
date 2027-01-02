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

test('skips unchanged files via SHA-256 hash without touching disk or mtime, while preserving manual notes', async () => {
  await withTempDir(async (targetDir) => {
    const baseNote = [
      '---',
      'gsm_managed: true',
      'status: starred',
      '---',
      '<!-- GSM:AUTO-START -->',
      '# owner/repo',
      '<!-- GSM:AUTO-END -->',
      '',
    ].join('\n');

    const first = await writeExporterBundleToDirectory({
      targetDir,
      files: [{ relativePath: 'repos/owner-repo.md', content: baseNote }],
    });
    assert.equal(first.createdCount, 1);
    assert.equal(first.updatedCount, 0);
    assert.equal(first.skippedCount, 0);

    const notePath = path.join(targetDir, 'repos', 'owner-repo.md');
    // Append user manual notes after GSM:AUTO-END and pin an older mtime
    const withManualNotes = `${baseNote}\n## My Notes\nImportant personal context\n`;
    fs.writeFileSync(notePath, withManualNotes, 'utf8');
    const pinnedTime = new Date('2025-01-01T00:00:00.000Z');
    fs.utimesSync(notePath, pinnedTime, pinnedTime);
    const statBefore = fs.statSync(notePath);

    let writeFileCalls = 0;
    const trackingFs = {
      promises: {
        ...fs.promises,
        writeFile: async (...args) => {
          writeFileCalls += 1;
          return fs.promises.writeFile(...args);
        },
      },
    };

    const second = await writeExporterBundleToDirectory({
      targetDir,
      files: [{ relativePath: 'repos/owner-repo.md', content: baseNote }],
      fsModule: trackingFs,
    });
    assert.equal(second.createdCount, 0);
    assert.equal(second.updatedCount, 0);
    assert.equal(second.skippedCount, 1);
    assert.equal(writeFileCalls, 0);
    const statAfter = fs.statSync(notePath);
    assert.equal(statAfter.mtimeMs, statBefore.mtimeMs);
    assert.match(fs.readFileSync(notePath, 'utf8'), /Important personal context/);
  });
});

test('ignores cloud/OS placeholder files and safely archives unstarred managed notes without touching unmanaged files', async () => {
  await withTempDir(async (targetDir) => {
    const activeNote = [
      '---',
      'gsm_managed: true',
      'full_name: "owner/active"',
      'status: starred',
      '---',
      '<!-- GSM:AUTO-START -->',
      '# owner/active',
      '<!-- GSM:AUTO-END -->',
      '',
    ].join('\n');
    const oldNote = [
      '---',
      'gsm_managed: true',
      'full_name: "owner/removed"',
      'status: starred',
      '---',
      '<!-- GSM:AUTO-START -->',
      '# owner/removed',
      '<!-- GSM:AUTO-END -->',
      '',
      '## User note preserved',
      '',
    ].join('\n');

    await writeExporterBundleToDirectory({
      targetDir,
      files: [
        { relativePath: 'repos/owner-active.md', content: activeNote },
        { relativePath: 'repos/owner-removed.md', content: oldNote },
      ],
    });
    // Add OS/cloud placeholders and an unmanaged personal note
    fs.writeFileSync(path.join(targetDir, '.DS_Store'), 'junk', 'utf8');
    fs.writeFileSync(path.join(targetDir, 'repos', '.removed.md.icloud'), 'placeholder', 'utf8');
    fs.writeFileSync(path.join(targetDir, 'repos', 'personal.md'), '# My private note\n', 'utf8');

    // Policy 1: mark-unstarred
    const marked = await writeExporterBundleToDirectory({
      targetDir,
      files: [{ relativePath: 'repos/owner-active.md', content: activeNote }],
      unstarredPolicy: 'mark-unstarred',
    });
    assert.equal(marked.archivedCount, 1);
    assert.equal(marked.skippedCount, 1);
    const removedContent = fs.readFileSync(
      path.join(targetDir, 'repos', 'owner-removed.md'),
      'utf8',
    );
    assert.match(removedContent, /^status: unstarred$/m);
    assert.match(removedContent, /## User note preserved/);
    // Unmanaged note and placeholders untouched
    assert.equal(
      fs.readFileSync(path.join(targetDir, 'repos', 'personal.md'), 'utf8'),
      '# My private note\n',
    );
    assert.equal(fs.existsSync(path.join(targetDir, 'repos', '.removed.md.icloud')), true);

    // Policy 2: move-archived
    const moved = await writeExporterBundleToDirectory({
      targetDir,
      files: [{ relativePath: 'repos/owner-active.md', content: activeNote }],
      unstarredPolicy: 'move-archived',
    });
    assert.equal(moved.archivedCount, 1);
    assert.equal(fs.existsSync(path.join(targetDir, 'repos', 'owner-removed.md')), false);
    const archivedPath = path.join(targetDir, '_archived', 'repos', 'owner-removed.md');
    assert.equal(fs.existsSync(archivedPath), true);
    assert.match(fs.readFileSync(archivedPath, 'utf8'), /^status: unstarred$/m);
    // Unmanaged personal note still stays in place
    assert.equal(fs.existsSync(path.join(targetDir, 'repos', 'personal.md')), true);
  });
});

test('rejects case-folded and Unicode-normalized duplicate targets before writing', async () => {
  await withTempDir(async (targetDir) => {
    await assert.rejects(
      () =>
        writeExporterBundleToDirectory({
          targetDir,
          files: [
            { relativePath: 'Notes/Foo.md', content: '# A' },
            { relativePath: 'notes/foo.md', content: '# B' },
          ],
        }),
      { code: 'PLUGIN_RESULT_INVALID' },
    );
    await assert.rejects(
      () =>
        writeExporterBundleToDirectory({
          targetDir,
          files: [
            { relativePath: 'Café.md', content: '# A' },
            { relativePath: 'Cafe\u0301.md', content: '# B' },
          ],
        }),
      { code: 'PLUGIN_RESULT_INVALID' },
    );
    assert.deepEqual(fs.readdirSync(targetDir), []);
  });
});

test('migrates still-starred managed notes when regrouping or renaming changes paths', async () => {
  await withTempDir(async (targetDir) => {
    const note = (id, fullName, suffix = '') =>
      [
        '---',
        `id: ${id}`,
        `full_name: ${JSON.stringify(fullName)}`,
        'gsm_managed: true',
        'status: starred',
        '---',
        '<!-- GSM:AUTO-START -->',
        `# ${fullName}`,
        '<!-- GSM:AUTO-END -->',
        suffix,
      ].join('\n');

    await writeExporterBundleToDirectory({
      targetDir,
      files: [
        {
          relativePath: 'Repositories/OldCat/owner-repo.md',
          content: note(7, 'owner/repo', '\n## Personal Notes\nKeep my manual note!\n'),
        },
      ],
    });

    // Category regrouping migrates the managed note to the new path, preserves manual suffix, and cleans empty parent dir.
    const regrouped = await writeExporterBundleToDirectory({
      targetDir,
      files: [
        {
          relativePath: 'Repositories/Tools/owner-repo.md',
          content: note(7, 'owner/repo'),
        },
      ],
      unstarredPolicy: 'move-archived',
    });
    assert.equal(regrouped.archivedCount, 0);
    assert.equal(regrouped.movedCount, 1);
    assert.equal(
      fs.existsSync(path.join(targetDir, 'Repositories', 'OldCat', 'owner-repo.md')),
      false,
    );
    assert.equal(fs.existsSync(path.join(targetDir, 'Repositories', 'OldCat')), false);
    assert.equal(
      fs.existsSync(path.join(targetDir, 'Repositories', 'Tools', 'owner-repo.md')),
      true,
    );
    assert.equal(fs.existsSync(path.join(targetDir, '_archived')), false);
    const migratedContent = fs.readFileSync(
      path.join(targetDir, 'Repositories', 'Tools', 'owner-repo.md'),
      'utf8',
    );
    assert.match(migratedContent, /Keep my manual note!/);
    assert.doesNotMatch(migratedContent, /^status: unstarred$/m);

    // Repository rename keeps the same stable id and migrates cleanly without marking unstarred.
    const renamed = await writeExporterBundleToDirectory({
      targetDir,
      files: [
        {
          relativePath: 'Repositories/owner-renamed.md',
          content: note(7, 'owner/renamed'),
        },
      ],
      unstarredPolicy: 'mark-unstarred',
    });
    assert.equal(renamed.archivedCount, 0);
    assert.equal(renamed.movedCount, 1);
    assert.equal(
      fs.existsSync(path.join(targetDir, 'Repositories', 'Tools', 'owner-repo.md')),
      false,
    );
    assert.equal(fs.existsSync(path.join(targetDir, 'Repositories', 'owner-renamed.md')), true);
    const renamedContent = fs.readFileSync(
      path.join(targetDir, 'Repositories', 'owner-renamed.md'),
      'utf8',
    );
    assert.match(renamedContent, /Keep my manual note!/);
    assert.doesNotMatch(renamedContent, /^status: unstarred$/m);
  });

  // full_name is the fallback when the candidate note has no id.
  await withTempDir(async (targetDir) => {
    const legacyNote = [
      '---',
      'full_name: "owner/legacy"',
      'gsm_managed: true',
      'status: starred',
      '---',
      '<!-- GSM:AUTO-START -->',
      '# owner/legacy',
      '<!-- GSM:AUTO-END -->',
      '',
    ].join('\n');
    await writeExporterBundleToDirectory({
      targetDir,
      files: [{ relativePath: 'Repositories/owner-legacy.md', content: legacyNote }],
    });
    const movedLegacy = await writeExporterBundleToDirectory({
      targetDir,
      files: [{ relativePath: 'Repositories/Archive/owner-legacy.md', content: legacyNote }],
      unstarredPolicy: 'move-archived',
    });
    assert.equal(movedLegacy.archivedCount, 0);
    assert.equal(movedLegacy.movedCount, 1);
    assert.equal(fs.existsSync(path.join(targetDir, 'Repositories', 'owner-legacy.md')), false);
    assert.equal(
      fs.existsSync(path.join(targetDir, 'Repositories', 'Archive', 'owner-legacy.md')),
      true,
    );
  });
});

test('prefers longest non-empty manual suffix when multiple old copies exist for the same repo id', async () => {
  await withTempDir(async (targetDir) => {
    const makeNote = (suffix) =>
      [
        '---',
        'id: 42',
        'full_name: "acme/lib"',
        'gsm_managed: true',
        'status: starred',
        '---',
        '<!-- GSM:AUTO-START -->',
        '# acme/lib',
        '<!-- GSM:AUTO-END -->',
        suffix,
      ].join('\n');

    fs.mkdirSync(path.join(targetDir, 'Repositories', 'A'), { recursive: true });
    fs.mkdirSync(path.join(targetDir, 'Repositories', 'B'), { recursive: true });
    fs.writeFileSync(
      path.join(targetDir, 'Repositories', 'A', 'acme-lib.md'),
      makeNote('\nshort\n'),
      'utf8',
    );
    fs.writeFileSync(
      path.join(targetDir, 'Repositories', 'B', 'acme-lib.md'),
      makeNote('\n## Detailed personal notes\nThis suffix is much longer and should win.\n'),
      'utf8',
    );

    const res = await writeExporterBundleToDirectory({
      targetDir,
      files: [{ relativePath: 'Repositories/C/acme-lib.md', content: makeNote('') }],
    });

    assert.equal(res.movedCount, 1);
    assert.equal(fs.existsSync(path.join(targetDir, 'Repositories', 'A', 'acme-lib.md')), false);
    assert.equal(fs.existsSync(path.join(targetDir, 'Repositories', 'B', 'acme-lib.md')), false);
    const merged = fs.readFileSync(
      path.join(targetDir, 'Repositories', 'C', 'acme-lib.md'),
      'utf8',
    );
    assert.match(merged, /This suffix is much longer and should win/);
  });
});

test('blocks migration without deleting old managed note if destination contains an unmanaged file', async () => {
  await withTempDir(async (targetDir) => {
    const managedNote = [
      '---',
      'id: 99',
      'full_name: "acme/safe"',
      'gsm_managed: true',
      'status: starred',
      '---',
      '<!-- GSM:AUTO-START -->',
      '# acme/safe',
      '<!-- GSM:AUTO-END -->',
      '\nMy precious notes\n',
    ].join('\n');

    await writeExporterBundleToDirectory({
      targetDir,
      files: [{ relativePath: 'Repositories/Old/acme-safe.md', content: managedNote }],
    });

    // Place an unmanaged file at the new target path
    fs.mkdirSync(path.join(targetDir, 'Repositories', 'New'), { recursive: true });
    fs.writeFileSync(
      path.join(targetDir, 'Repositories', 'New', 'acme-safe.md'),
      '# User manual file without gsm_managed\n',
      'utf8',
    );

    await assert.rejects(
      () =>
        writeExporterBundleToDirectory({
          targetDir,
          files: [{ relativePath: 'Repositories/New/acme-safe.md', content: managedNote }],
        }),
      { code: 'PLUGIN_EXPORT_OVERWRITE_BLOCKED' },
    );

    // Old managed note must remain intact
    assert.equal(fs.existsSync(path.join(targetDir, 'Repositories', 'Old', 'acme-safe.md')), true);
  });
});

test('archives unstarred notes to collision-free filenames without overwriting existing archives', async () => {
  await withTempDir(async (targetDir) => {
    const note = (id, fullName) =>
      [
        '---',
        `id: ${id}`,
        `full_name: ${JSON.stringify(fullName)}`,
        'gsm_managed: true',
        'status: starred',
        '---',
        '<!-- GSM:AUTO-START -->',
        `# ${fullName}`,
        '<!-- GSM:AUTO-END -->',
        '',
      ].join('\n');

    const activeNote = note(1, 'owner/active');
    const oldNote = note(2, 'owner/old');
    await writeExporterBundleToDirectory({
      targetDir,
      files: [
        { relativePath: 'Repositories/owner-active.md', content: activeNote },
        { relativePath: 'Repositories/owner-old.md', content: oldNote },
      ],
    });

    fs.mkdirSync(path.join(targetDir, '_archived', 'Repositories'), { recursive: true });
    const existingUnmanagedArchive = path.join(
      targetDir,
      '_archived',
      'Repositories',
      'owner-old.md',
    );
    fs.writeFileSync(existingUnmanagedArchive, '# pre-existing personal archive\n', 'utf8');
    const existingManagedArchive = path.join(
      targetDir,
      '_archived',
      'Repositories',
      'owner-old (2).md',
    );
    const managedArchiveContent =
      '---\ngsm_managed: true\nfull_name: "owner/old-copy"\n---\nmanaged archive\n';
    fs.writeFileSync(existingManagedArchive, managedArchiveContent, 'utf8');

    const result = await writeExporterBundleToDirectory({
      targetDir,
      files: [{ relativePath: 'Repositories/owner-active.md', content: activeNote }],
      unstarredPolicy: 'move-archived',
    });

    assert.equal(result.archivedCount, 1);
    assert.equal(
      fs.readFileSync(existingUnmanagedArchive, 'utf8'),
      '# pre-existing personal archive\n',
    );
    assert.equal(fs.readFileSync(existingManagedArchive, 'utf8'), managedArchiveContent);
    const archivedThird = path.join(targetDir, '_archived', 'Repositories', 'owner-old (3).md');
    assert.equal(fs.existsSync(archivedThird), true);
    assert.match(fs.readFileSync(archivedThird, 'utf8'), /^status: unstarred$/m);
    assert.equal(fs.existsSync(path.join(targetDir, 'Repositories', 'owner-old.md')), false);
  });
});

test('preserves edits written just before the archive move and restores the source if rewriting fails', async () => {
  await withTempDir(async (targetDir) => {
    const realTargetDir = fs.realpathSync(targetDir);
    const activeNote = [
      '---',
      'id: 1',
      'full_name: "owner/active"',
      'gsm_managed: true',
      'status: starred',
      '---',
      '<!-- GSM:AUTO-START -->',
      '# owner/active',
      '<!-- GSM:AUTO-END -->',
      '',
    ].join('\n');
    const oldNote = [
      '---',
      'id: 2',
      'full_name: "owner/old"',
      'gsm_managed: true',
      'status: starred',
      '---',
      '<!-- GSM:AUTO-START -->',
      '# owner/old',
      '<!-- GSM:AUTO-END -->',
      '',
      '## Manual notes',
      'original manual note',
      '',
    ].join('\n');

    await writeExporterBundleToDirectory({
      targetDir,
      files: [
        { relativePath: 'Repositories/owner-active.md', content: activeNote },
        { relativePath: 'Repositories/owner-old.md', content: oldNote },
      ],
    });
    const sourcePath = path.join(realTargetDir, 'Repositories', 'owner-old.md');

    // Simulate Obsidian appending an edit right before the rename moves the file.
    const concurrentFs = {
      promises: {
        ...fs.promises,
        rename: async (from, to) => {
          if (from === sourcePath) {
            await fs.promises.appendFile(from, 'latest edit before move\n', 'utf8');
          }
          return fs.promises.rename(from, to);
        },
      },
    };
    const moved = await writeExporterBundleToDirectory({
      targetDir,
      files: [{ relativePath: 'Repositories/owner-active.md', content: activeNote }],
      fsModule: concurrentFs,
      unstarredPolicy: 'move-archived',
    });
    assert.equal(moved.archivedCount, 1);
    const archivedPath = path.join(targetDir, '_archived', 'Repositories', 'owner-old.md');
    const archivedContent = fs.readFileSync(archivedPath, 'utf8');
    assert.match(archivedContent, /^status: unstarred$/m);
    assert.match(archivedContent, /latest edit before move/);
    assert.match(archivedContent, /original manual note/);
    assert.equal(fs.existsSync(sourcePath), false);

    // Recreate the source note, then simulate the archived frontmatter rewrite failing.
    await writeExporterBundleToDirectory({
      targetDir,
      files: [{ relativePath: 'Repositories/owner-old.md', content: oldNote }],
    });
    const failingRewriteFs = {
      promises: {
        ...fs.promises,
        writeFile: async (filePath, ...rest) => {
          if (String(filePath).includes(`${path.sep}_archived${path.sep}`)) {
            throw new Error('simulated archived rewrite failure');
          }
          return fs.promises.writeFile(filePath, ...rest);
        },
      },
    };
    await assert.rejects(
      () =>
        writeExporterBundleToDirectory({
          targetDir,
          files: [{ relativePath: 'Repositories/owner-active.md', content: activeNote }],
          fsModule: failingRewriteFs,
          unstarredPolicy: 'move-archived',
        }),
      /simulated archived rewrite failure/,
    );
    assert.equal(fs.existsSync(sourcePath), true);
    const restoredContent = fs.readFileSync(sourcePath, 'utf8');
    assert.match(restoredContent, /original manual note/);
    assert.doesNotMatch(restoredContent, /^status: unstarred$/m);
    assert.equal(
      fs.existsSync(path.join(targetDir, '_archived', 'Repositories', 'owner-old (2).md')),
      false,
    );
    assert.equal(fs.existsSync(archivedPath), true);
  });
});

test('does not archive managed notes that carry no repository identity', async () => {
  await withTempDir(async (targetDir) => {
    const activeNote = [
      '---',
      'id: 1',
      'full_name: "owner/active"',
      'gsm_managed: true',
      'status: starred',
      '---',
      '<!-- GSM:AUTO-START -->',
      '# owner/active',
      '<!-- GSM:AUTO-END -->',
      '',
    ].join('\n');
    const identitylessNote = [
      '---',
      'gsm_managed: true',
      'status: starred',
      '---',
      '<!-- GSM:AUTO-START -->',
      '# no identity',
      '<!-- GSM:AUTO-END -->',
      '',
    ].join('\n');

    await writeExporterBundleToDirectory({
      targetDir,
      files: [
        { relativePath: 'Repositories/owner-active.md', content: activeNote },
        { relativePath: 'Repositories/no-identity.md', content: identitylessNote },
      ],
    });

    const result = await writeExporterBundleToDirectory({
      targetDir,
      files: [{ relativePath: 'Repositories/owner-active.md', content: activeNote }],
      unstarredPolicy: 'move-archived',
    });

    assert.equal(result.archivedCount, 0);
    assert.equal(
      fs.readFileSync(path.join(targetDir, 'Repositories', 'no-identity.md'), 'utf8'),
      identitylessNote,
    );
  });
});
