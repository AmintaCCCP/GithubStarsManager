'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  getDefaultSkillTargets,
  installOrUpdateSkill,
  listSkillBackups,
  rollbackSkill,
  scanStandardSkillDirectories,
  sha256Text,
} = require('./skillsManager');

test('getDefaultSkillTargets IDs match standard scan scopes', () => {
  const targets = getDefaultSkillTargets({ homedir: () => '/mock/home' });
  assert.deepEqual(
    targets.map((t) => t.id),
    ['claude', 'codex', 'cursor', 'agents'],
  );
  assert.equal(targets[0].dirPath, path.join('/mock/home', '.claude', 'skills'));
  assert.equal(targets[1].dirPath, path.join('/mock/home', '.codex', 'skills'));
  assert.equal(targets[2].dirPath, path.join('/mock/home', '.cursor', 'rules'));
  assert.equal(targets[3].dirPath, path.join('/mock/home', '.agents', 'skills'));
});

test('scanStandardSkillDirectories discovers standard Agent skills without workspace roots', async () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-skills-home-'));
  try {
    const claudeSkillDir = path.join(homeDir, '.claude', 'skills', 'code-review');
    const codexSkillDir = path.join(homeDir, '.codex', 'skills', 'refactor');
    fs.mkdirSync(claudeSkillDir, { recursive: true });
    fs.mkdirSync(codexSkillDir, { recursive: true });
    fs.writeFileSync(
      path.join(claudeSkillDir, 'SKILL.md'),
      '---\nname: Code Review\ndescription: Reviews PRs carefully\n---\n# Code Review\n',
      'utf8',
    );
    fs.writeFileSync(path.join(codexSkillDir, 'SKILL.md'), '# Refactor Helper\n', 'utf8');

    const discovered = await scanStandardSkillDirectories({ homedir: () => homeDir });
    assert.equal(discovered.length, 2);
    assert.ok(discovered.some((item) => item.scope === 'claude' && item.name === 'Code Review'));
    assert.ok(discovered.some((item) => item.scope === 'codex' && item.name === 'Refactor Helper'));
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test('installOrUpdateSkill blocks unmanaged file overwrite until confirmed, writes safely, and supports rollback', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-skills-install-'));
  try {
    const targetDir = path.join(tmpDir, '.claude', 'skills');
    const backupRoot = path.join(tmpDir, 'backups');
    fs.mkdirSync(path.join(targetDir, 'demo'), { recursive: true });
    const existingPath = path.join(targetDir, 'demo', 'SKILL.md');
    fs.writeFileSync(existingPath, '# My custom local skill\n', 'utf8');

    // Without forceOverwrite -> blocked
    const blocked = await installOrUpdateSkill({
      targetDir,
      relativePath: 'demo/SKILL.md',
      content: '# Remote skill v2\n',
      sourceRepo: 'owner/demo',
      forceOverwrite: false,
      backupRoot,
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.requiresConfirmation, true);
    assert.equal(blocked.errorCode, 'UNMANAGED_FILE_EXISTS');
    assert.equal(fs.readFileSync(existingPath, 'utf8'), '# My custom local skill\n');

    // With forceOverwrite -> writes managed content and saves snapshot
    const installed = await installOrUpdateSkill({
      targetDir,
      relativePath: 'demo/SKILL.md',
      content: '# Remote skill v2\n',
      sourceRepo: 'owner/demo',
      forceOverwrite: true,
      backupRoot,
    });
    assert.equal(installed.ok, true);
    assert.ok(installed.snapshotId);
    assert.match(fs.readFileSync(existingPath, 'utf8'), /GSM:AUTO-START/);

    const backups = await listSkillBackups({ backupRoot });
    assert.equal(backups.length, 1);

    // Rollback restores original user file
    const rolledBack = await rollbackSkill({
      snapshotId: installed.snapshotId,
      backupRoot,
      homedir: () => tmpDir,
    });
    assert.equal(rolledBack.ok, true);
    assert.equal(fs.readFileSync(existingPath, 'utf8'), '# My custom local skill\n');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('installOrUpdateSkill rejects path traversal', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-skills-sec-'));
  try {
    const res = await installOrUpdateSkill({
      targetDir: tmpDir,
      relativePath: '../escape.md',
      content: '# Escape',
    });
    assert.equal(res.ok, false);
    assert.equal(res.errorCode, 'UNSAFE_PATH');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('installOrUpdateSkill forceOverwrite still rejects parent symlink escapes', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-skills-symlink-'));
  try {
    const targetDir = path.join(tmpDir, 'skills');
    const outsideDir = path.join(tmpDir, 'outside');
    fs.mkdirSync(targetDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    const outsideFile = path.join(outsideDir, 'SKILL.md');
    fs.writeFileSync(outsideFile, '# Outside\n', 'utf8');
    fs.symlinkSync(outsideDir, path.join(targetDir, 'linked'), 'dir');

    const res = await installOrUpdateSkill({
      targetDir,
      relativePath: 'linked/SKILL.md',
      content: '# Remote\n',
      sourceRepo: 'owner/demo',
      forceOverwrite: true,
      backupRoot: path.join(tmpDir, 'backups'),
    });
    assert.equal(res.ok, false);
    assert.equal(res.errorCode, 'PLUGIN_EXPORT_UNSAFE_PATH');
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), '# Outside\n');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('rollbackSkill validates snapshot IDs and allowed skill target roots', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-skills-rollback-sec-'));
  try {
    const homeDir = path.join(tmpDir, 'home');
    const backupRoot = path.join(tmpDir, 'backups');
    const outsidePath = path.join(tmpDir, 'outside.md');
    fs.mkdirSync(homeDir, { recursive: true });
    fs.writeFileSync(outsidePath, 'keep', 'utf8');

    const outsideSnapshot = path.join(backupRoot, 'snap-outside');
    fs.mkdirSync(outsideSnapshot, { recursive: true });
    fs.writeFileSync(path.join(outsideSnapshot, 'content.bak'), 'overwrite', 'utf8');
    fs.writeFileSync(
      path.join(outsideSnapshot, 'snapshot.json'),
      JSON.stringify({ targetPath: outsidePath }),
      'utf8',
    );

    const outsideRes = await rollbackSkill({
      snapshotId: 'snap-outside',
      backupRoot,
      homedir: () => homeDir,
    });
    assert.equal(outsideRes.ok, false);
    assert.equal(outsideRes.errorCode, 'UNSAFE_PATH');
    assert.equal(fs.readFileSync(outsidePath, 'utf8'), 'keep');

    for (const snapshotId of ['../escape', 'a..b', '.hidden', 'a/b']) {
      const res = await rollbackSkill({ snapshotId, backupRoot, homedir: () => homeDir });
      assert.equal(res.ok, false);
      assert.equal(res.errorCode, 'INVALID_SNAPSHOT');
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('managed skill markers round-trip and contentHash ignores the GSM wrapper', async () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-skills-meta-'));
  try {
    const targetDir = path.join(homeDir, '.claude', 'skills');
    const content = '# Demo\n\nBody line\n\n';
    const installed = await installOrUpdateSkill({
      targetDir,
      relativePath: 'demo/SKILL.md',
      content,
      sourceRepo: 'owner/skills',
      sourcePath: 'skills/demo/SKILL.md',
      remoteSha: 'abc123',
      backupRoot: path.join(homeDir, 'backups'),
    });
    assert.equal(installed.ok, true);

    const filePath = path.join(targetDir, 'demo', 'SKILL.md');
    const written = fs.readFileSync(filePath, 'utf8');
    const baseHash = sha256Text(content.trimEnd());
    assert.match(written, /<!-- GSM:SOURCE-REPO owner\/skills -->/);
    assert.match(written, /<!-- GSM:SOURCE-PATH skills\/demo\/SKILL\.md -->/);
    assert.match(written, /<!-- GSM:REMOTE-SHA abc123 -->/);
    assert.match(written, new RegExp(`<!-- GSM:BASE-HASH ${baseHash} -->`));

    const scanned = await scanStandardSkillDirectories({ homedir: () => homeDir });
    const entry = scanned.find((item) => item.relativePath === 'demo/SKILL.md');
    assert.ok(entry);
    assert.equal(entry.sourceRepo, 'owner/skills');
    assert.equal(entry.sourcePath, 'skills/demo/SKILL.md');
    assert.equal(entry.remoteSha, 'abc123');
    assert.equal(entry.baseContentHash, baseHash);
    assert.equal(entry.contentHash, baseHash);

    fs.writeFileSync(filePath, written.replace('Body line', 'Changed line'), 'utf8');
    const modifiedScan = await scanStandardSkillDirectories({ homedir: () => homeDir });
    const modified = modifiedScan.find((item) => item.relativePath === 'demo/SKILL.md');
    assert.equal(modified.baseContentHash, baseHash);
    assert.notEqual(modified.contentHash, baseHash);
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test('legacy managed skills with only SOURCE-REPO remain readable without baseContentHash', async () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-skills-legacy-'));
  try {
    const skillDir = path.join(homeDir, '.codex', 'skills', 'legacy');
    fs.mkdirSync(skillDir, { recursive: true });
    const body = '# Legacy\n';
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      `<!-- GSM:AUTO-START -->\n<!-- GSM:SOURCE-REPO owner/legacy -->\n${body}<!-- GSM:AUTO-END -->\n`,
      'utf8',
    );

    const scanned = await scanStandardSkillDirectories({ homedir: () => homeDir });
    const entry = scanned.find((item) => item.relativePath === 'legacy/SKILL.md');
    assert.ok(entry);
    assert.equal(entry.sourceRepo, 'owner/legacy');
    assert.equal(entry.sourcePath, undefined);
    assert.equal(entry.remoteSha, undefined);
    assert.equal(entry.baseContentHash, undefined);
    assert.equal(entry.contentHash, sha256Text(body.trimEnd()));
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});
