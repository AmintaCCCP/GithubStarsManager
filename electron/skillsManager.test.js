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
    const targetDir = path.join(tmpDir, 'skills');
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
    const rolledBack = await rollbackSkill({ snapshotId: installed.snapshotId, backupRoot });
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
