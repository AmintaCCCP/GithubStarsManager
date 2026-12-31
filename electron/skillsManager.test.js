'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  deleteSkill,
  getDefaultSkillTargets,
  installOrUpdateSkill,
  listSkillBackups,
  readSkillFile,
  readSkillTree,
  rollbackSkill,
  scanStandardSkillDirectories,
  setAgentInjection,
  setSkillEnabled,
  sha256Text,
} = require('./skillsManager');

test('getDefaultSkillTargets IDs match standard scan scopes', () => {
  const targets = getDefaultSkillTargets({ homedir: () => '/mock/home' });
  assert.deepEqual(
    targets.map((t) => t.id),
    ['claude', 'codex', 'cursor', 'windsurf', 'agents'],
  );
  assert.equal(targets[0].dirPath, path.join('/mock/home', '.claude', 'skills'));
  assert.equal(targets[1].dirPath, path.join('/mock/home', '.codex', 'skills'));
  assert.equal(targets[2].dirPath, path.join('/mock/home', '.cursor', 'rules'));
  assert.equal(targets[3].dirPath, path.join('/mock/home', '.codeium', 'windsurf', 'skills'));
  assert.equal(targets[4].dirPath, path.join('/mock/home', '.agents', 'skills'));
});

test('scanStandardSkillDirectories discovers standard Agent skills without workspace roots', async () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-skills-home-'));
  try {
    const claudeSkillDir = path.join(homeDir, '.claude', 'skills', 'code-review');
    const codexSkillDir = path.join(homeDir, '.codex', 'skills', 'refactor');
    const lowercaseSkillDir = path.join(homeDir, '.agents', 'skills', 'lowercase');
    fs.mkdirSync(claudeSkillDir, { recursive: true });
    fs.mkdirSync(codexSkillDir, { recursive: true });
    fs.mkdirSync(lowercaseSkillDir, { recursive: true });
    fs.writeFileSync(
      path.join(claudeSkillDir, 'SKILL.md'),
      '---\nname: Code Review\ndescription: Reviews PRs carefully\n---\n# Code Review\n',
      'utf8',
    );
    fs.writeFileSync(path.join(codexSkillDir, 'SKILL.md'), '# Refactor Helper\n', 'utf8');
    fs.writeFileSync(path.join(claudeSkillDir, 'notes.md'), '# Supporting notes\n', 'utf8');
    fs.writeFileSync(path.join(lowercaseSkillDir, 'skill.md'), '# Lowercase Entry\n', 'utf8');

    const discovered = await scanStandardSkillDirectories({ homedir: () => homeDir });
    assert.equal(discovered.length, 3);
    assert.ok(discovered.some((item) => item.scope === 'claude' && item.name === 'Code Review'));
    assert.ok(discovered.some((item) => item.scope === 'codex' && item.name === 'Refactor Helper'));
    assert.ok(discovered.some((item) => item.relativePath === 'lowercase/skill.md'));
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

test('readSkillTree scans nested skill directories and skips ignored dirs, symlinks, and binaries', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-skills-tree-'));
  try {
    const skillDir = path.join(tmpDir, 'my-skill');
    fs.mkdirSync(path.join(skillDir, 'scripts'), { recursive: true });
    fs.mkdirSync(path.join(skillDir, 'references'), { recursive: true });
    fs.mkdirSync(path.join(skillDir, 'node_modules', 'pkg'), { recursive: true });
    fs.mkdirSync(path.join(skillDir, '.git'), { recursive: true });
    fs.mkdirSync(path.join(skillDir, 'dist'), { recursive: true });

    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '# My Skill\n', 'utf8');
    fs.writeFileSync(path.join(skillDir, 'scripts', 'run.sh'), '#!/bin/sh\necho hi\n', 'utf8');
    fs.writeFileSync(path.join(skillDir, 'references', 'guide.md'), '# Guide\n', 'utf8');
    fs.writeFileSync(path.join(skillDir, 'node_modules', 'pkg', 'index.js'), 'module.exports=1;');
    fs.writeFileSync(path.join(skillDir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    fs.writeFileSync(path.join(skillDir, 'dist', 'bundle.js'), 'console.log(1);');
    fs.writeFileSync(path.join(skillDir, 'icon.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00]));
    fs.writeFileSync(path.join(skillDir, 'big.txt'), 'a'.repeat(300 * 1024), 'utf8');

    const outside = path.join(tmpDir, 'secret.txt');
    fs.writeFileSync(outside, 'secret', 'utf8');
    fs.symlinkSync(outside, path.join(skillDir, 'linked.txt'));

    const tree = await readSkillTree(skillDir);
    assert.equal(tree.ok, true);
    const topNames = tree.nodes.map((n) => n.name);
    assert.ok(topNames.includes('SKILL.md'));
    assert.ok(topNames.includes('scripts'));
    assert.ok(topNames.includes('references'));
    assert.ok(!topNames.includes('node_modules'));
    assert.ok(!topNames.includes('.git'));
    assert.ok(!topNames.includes('dist'));
    assert.ok(!topNames.includes('icon.png'));
    assert.ok(!topNames.includes('linked.txt'));

    const bigNode = tree.nodes.find((n) => n.name === 'big.txt');
    assert.equal(bigNode?.tooLarge, true);

    // readSkillFile reads valid nested files and rejects escapes/symlinks/large files
    const scriptRes = await readSkillFile(skillDir, 'scripts/run.sh');
    assert.equal(scriptRes.ok, true);
    assert.match(scriptRes.content, /echo hi/);

    const escapeRes = await readSkillFile(skillDir, '../secret.txt');
    assert.equal(escapeRes.ok, false);
    assert.equal(escapeRes.errorCode, 'UNSAFE_PATH');

    const winEscapeRes = await readSkillFile(skillDir, '..\\secret.txt');
    assert.equal(winEscapeRes.ok, false);
    assert.equal(winEscapeRes.errorCode, 'UNSAFE_PATH');

    const symRes = await readSkillFile(skillDir, 'linked.txt');
    assert.equal(symRes.ok, false);
    assert.equal(symRes.errorCode, 'SYMLINK_REJECTED');

    const largeRes = await readSkillFile(skillDir, 'big.txt');
    assert.equal(largeRes.ok, false);
    assert.equal(largeRes.errorCode, 'FILE_TOO_LARGE');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('setSkillEnabled quarantines outside standardRoots and restores verbatim', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-skills-quarantine-'));
  try {
    const homeDir = path.join(tmpDir, 'home');
    const disabledRoot = path.join(tmpDir, 'userData', 'skills-disabled');
    const skillDir = path.join(homeDir, '.claude', 'skills', 'code-review');
    fs.mkdirSync(path.join(skillDir, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '# Code Review\n', 'utf8');
    fs.writeFileSync(path.join(skillDir, 'scripts', 'check.sh'), 'echo check\n', 'utf8');

    // Reject disabledRoot inside standardRoots
    const badRoot = await setSkillEnabled({
      targets: [{ dirPath: skillDir }],
      enabled: false,
      disabledRoot: path.join(homeDir, '.claude', 'skills', '.gsm-disabled'),
      homedir: () => homeDir,
    });
    assert.equal(badRoot.ok, false);
    assert.equal(badRoot.errorCode, 'UNSAFE_DISABLED_ROOT');

    // Disable skill -> moved out of ~/.claude/skills into external disabledRoot
    const disabledRes = await setSkillEnabled({
      targets: [{ dirPath: skillDir, scope: 'claude' }],
      enabled: false,
      disabledRoot,
      homedir: () => homeDir,
    });
    assert.equal(disabledRes.ok, true);
    assert.equal(disabledRes.succeeded, 1);
    assert.equal(fs.existsSync(skillDir), false);

    // Scanning without disabledRoot sees 0 active skills
    const activeOnly = await scanStandardSkillDirectories({ homedir: () => homeDir });
    assert.equal(activeOnly.length, 0);

    // Scanning with disabledRoot returns the skill with enabled: false
    const withDisabled = await scanStandardSkillDirectories({
      homedir: () => homeDir,
      disabledRoot,
    });
    assert.equal(withDisabled.length, 1);
    assert.equal(withDisabled[0].enabled, false);
    assert.ok(withDisabled[0].disabledId);
    assert.equal(withDisabled[0].originalDir, skillDir);

    // Re-enable restores original directory & nested files
    const enabledRes = await setSkillEnabled({
      targets: [{ disabledId: withDisabled[0].disabledId }],
      enabled: true,
      disabledRoot,
      homedir: () => homeDir,
    });
    assert.equal(enabledRes.ok, true);
    assert.equal(fs.existsSync(path.join(skillDir, 'SKILL.md')), true);
    assert.equal(fs.existsSync(path.join(skillDir, 'scripts', 'check.sh')), true);

    const afterRestore = await scanStandardSkillDirectories({
      homedir: () => homeDir,
      disabledRoot,
    });
    assert.equal(afterRestore.length, 1);
    assert.equal(afterRestore[0].enabled, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('deleteSkill creates directory backup snapshot and rollbackSkill restores full directory', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-skills-delete-'));
  try {
    const homeDir = path.join(tmpDir, 'home');
    const backupRoot = path.join(tmpDir, 'backups');
    const disabledRoot = path.join(tmpDir, 'skills-disabled');
    const skillDir = path.join(homeDir, '.claude', 'skills', 'deploy-helper');
    fs.mkdirSync(path.join(skillDir, 'examples'), { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '# Deploy Helper\n', 'utf8');
    fs.writeFileSync(path.join(skillDir, 'examples', 'demo.yaml'), 'env: prod\n', 'utf8');

    const delRes = await deleteSkill({
      targets: [{ dirPath: skillDir, relativePath: 'deploy-helper' }],
      backupRoot,
      disabledRoot,
      homedir: () => homeDir,
    });
    assert.equal(delRes.ok, true);
    assert.equal(delRes.snapshotIds.length, 1);
    assert.equal(fs.existsSync(skillDir), false);

    const backups = await listSkillBackups({ backupRoot });
    assert.equal(backups.length, 1);
    assert.equal(backups[0].type, 'directory');

    const restoreRes = await rollbackSkill({
      snapshotId: delRes.snapshotIds[0],
      backupRoot,
      homedir: () => homeDir,
    });
    assert.equal(restoreRes.ok, true);
    assert.equal(restoreRes.type, 'directory');
    assert.equal(fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8'), '# Deploy Helper\n');
    assert.equal(
      fs.readFileSync(path.join(skillDir, 'examples', 'demo.yaml'), 'utf8'),
      'env: prod\n',
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('disabled skills preserve exact enabled IDs and avoid single-file ID collisions', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-skills-id-consistency-'));
  try {
    const homeDir = path.join(tmpDir, 'home');
    const disabledRoot = path.join(tmpDir, 'userData', 'skills-disabled');
    const claudeDir = path.join(homeDir, '.claude', 'skills', 'code-review');
    const cursorRulesDir = path.join(homeDir, '.cursor', 'rules');
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.mkdirSync(cursorRulesDir, { recursive: true });

    const dirSkillFile = path.join(claudeDir, 'SKILL.md');
    const ruleA = path.join(cursorRulesDir, 'a.mdc');
    const ruleB = path.join(cursorRulesDir, 'b.mdc');
    fs.writeFileSync(dirSkillFile, '# Code Review\n', 'utf8');
    fs.writeFileSync(ruleA, '# Rule A\n', 'utf8');
    fs.writeFileSync(ruleB, '# Rule B\n', 'utf8');

    const before = await scanStandardSkillDirectories({ homedir: () => homeDir, disabledRoot });
    const idBeforeDir = before.find((s) => s.filePath === dirSkillFile)?.id;
    const idBeforeA = before.find((s) => s.filePath === ruleA)?.id;
    const idBeforeB = before.find((s) => s.filePath === ruleB)?.id;
    assert.ok(idBeforeDir && idBeforeA && idBeforeB);
    assert.notEqual(idBeforeA, idBeforeB);

    const disableRes = await setSkillEnabled({
      targets: [
        { dirPath: claudeDir, filePath: dirSkillFile, fileName: 'SKILL.md', scope: 'claude' },
        { dirPath: cursorRulesDir, filePath: ruleA, fileName: 'a.mdc', scope: 'cursor' },
        { dirPath: cursorRulesDir, filePath: ruleB, fileName: 'b.mdc', scope: 'cursor' },
      ],
      enabled: false,
      disabledRoot,
      homedir: () => homeDir,
    });
    assert.equal(disableRes.ok, true);
    assert.equal(disableRes.succeeded, 3);

    const after = await scanStandardSkillDirectories({ homedir: () => homeDir, disabledRoot });
    assert.equal(after.length, 3);
    assert.equal(after.find((s) => s.fileName === 'SKILL.md')?.id, idBeforeDir);
    assert.equal(after.find((s) => s.fileName === 'a.mdc')?.id, idBeforeA);
    assert.equal(after.find((s) => s.fileName === 'b.mdc')?.id, idBeforeB);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('parent directory symlink escapes are rejected in setSkillEnabled, deleteSkill, rollbackSkill, and readSkillTree/File', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-skills-parent-symlink-'));
  try {
    const homeDir = path.join(tmpDir, 'home');
    const claudeRoot = path.join(homeDir, '.claude', 'skills');
    const disabledRoot = path.join(tmpDir, 'userData', 'skills-disabled');
    const backupRoot = path.join(tmpDir, 'userData', 'skill-backups');
    const outsideDir = path.join(tmpDir, 'outside-secret');
    const outsideSub = path.join(outsideDir, 'victim');
    fs.mkdirSync(claudeRoot, { recursive: true });
    fs.mkdirSync(outsideSub, { recursive: true });
    fs.writeFileSync(path.join(outsideSub, 'SKILL.md'), '# Secret\n', 'utf8');

    // Symlink inside ~/.claude/skills pointing outside
    const symlinkParent = path.join(claudeRoot, 'escape-link');
    fs.symlinkSync(outsideDir, symlinkParent, 'dir');
    const escapedTarget = path.join(symlinkParent, 'victim');

    const disableRes = await setSkillEnabled({
      targets: [{ dirPath: escapedTarget }],
      enabled: false,
      disabledRoot,
      homedir: () => homeDir,
    });
    assert.equal(disableRes.ok, false);
    assert.equal(disableRes.results[0].errorCode, 'UNSAFE_PATH');
    assert.equal(fs.existsSync(outsideSub), true);

    const delRes = await deleteSkill({
      targets: [{ dirPath: escapedTarget }],
      backupRoot,
      disabledRoot,
      homedir: () => homeDir,
    });
    assert.equal(delRes.ok, false);
    assert.equal(delRes.results[0].errorCode, 'UNSAFE_PATH');
    assert.equal(fs.existsSync(outsideSub), true);

    const treeRes = await readSkillTree(escapedTarget, { allowedRoots: [claudeRoot] });
    assert.equal(treeRes.ok, false);
    assert.equal(treeRes.errorCode, 'UNSAFE_PATH');

    const fileRes = await readSkillFile(escapedTarget, 'SKILL.md', { allowedRoots: [claudeRoot] });
    assert.equal(fileRes.ok, false);
    assert.equal(fileRes.errorCode, 'UNSAFE_PATH');

    // Also reject paths outside allowedRoots (e.g. arbitrary directory in $HOME)
    const homeSecret = path.join(homeDir, '.ssh');
    fs.mkdirSync(homeSecret, { recursive: true });
    fs.writeFileSync(path.join(homeSecret, 'config'), 'Host *\n', 'utf8');
    const homeTreeRes = await readSkillTree(homeSecret, { allowedRoots: [claudeRoot] });
    assert.equal(homeTreeRes.ok, false);
    assert.equal(homeTreeRes.errorCode, 'UNSAFE_PATH');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('deleting a quarantined single-file skill creates a file snapshot and rollbackSkill restores a regular file', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-skills-quarantine-file-del-'));
  try {
    const homeDir = path.join(tmpDir, 'home');
    const disabledRoot = path.join(tmpDir, 'userData', 'skills-disabled');
    const backupRoot = path.join(tmpDir, 'userData', 'skill-backups');
    const cursorRulesDir = path.join(homeDir, '.cursor', 'rules');
    fs.mkdirSync(cursorRulesDir, { recursive: true });
    const ruleFile = path.join(cursorRulesDir, 'ts-strict.mdc');
    fs.writeFileSync(ruleFile, '# Strict TS Rule\n', 'utf8');

    const disabledRes = await setSkillEnabled({
      targets: [{ dirPath: cursorRulesDir, filePath: ruleFile, fileName: 'ts-strict.mdc' }],
      enabled: false,
      disabledRoot,
      homedir: () => homeDir,
    });
    assert.equal(disabledRes.ok, true);
    const disabledId = disabledRes.results[0].disabledId;
    assert.equal(fs.existsSync(ruleFile), false);

    const delRes = await deleteSkill({
      targets: [{ disabledId, dirPath: disabledRes.results[0].dirPath }],
      backupRoot,
      disabledRoot,
      homedir: () => homeDir,
    });
    assert.equal(delRes.ok, true);
    assert.equal(delRes.snapshotIds.length, 1);

    const backups = await listSkillBackups({ backupRoot });
    assert.equal(backups[0].type, 'file');

    const rollbackRes = await rollbackSkill({
      snapshotId: delRes.snapshotIds[0],
      backupRoot,
      homedir: () => homeDir,
    });
    assert.equal(rollbackRes.ok, true);
    const stat = fs.lstatSync(ruleFile);
    assert.equal(stat.isFile(), true);
    assert.equal(stat.isDirectory(), false);
    assert.equal(fs.readFileSync(ruleFile, 'utf8'), '# Strict TS Rule\n');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('top-level single-file skill in standard root can be disabled, re-enabled, and blocks dangling symlink conflict', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-skills-top-level-file-'));
  try {
    const homeDir = path.join(tmpDir, 'home');
    const disabledRoot = path.join(tmpDir, 'userData', 'skills-disabled');
    const claudeRoot = path.join(homeDir, '.claude', 'skills');
    fs.mkdirSync(claudeRoot, { recursive: true });
    const topFile = path.join(claudeRoot, 'SKILL.md');
    fs.writeFileSync(topFile, '# Top Level Skill\n', 'utf8');

    const disableRes = await setSkillEnabled({
      targets: [{ dirPath: claudeRoot, filePath: topFile, fileName: 'SKILL.md', scope: 'claude' }],
      enabled: false,
      disabledRoot,
      homedir: () => homeDir,
    });
    assert.equal(disableRes.ok, true);
    const disabledId = disableRes.results[0].disabledId;
    assert.equal(fs.existsSync(topFile), false);

    // Place a dangling symlink at destination -> re-enable must reject it
    fs.symlinkSync(path.join(tmpDir, 'nonexistent-target'), topFile);
    const symlinkConflictRes = await setSkillEnabled({
      targets: [{ disabledId }],
      enabled: true,
      disabledRoot,
      homedir: () => homeDir,
    });
    assert.equal(symlinkConflictRes.ok, false);
    assert.ok(
      symlinkConflictRes.results[0].errorCode === 'UNSAFE_PATH' ||
        symlinkConflictRes.results[0].errorCode === 'TARGET_EXISTS',
    );
    fs.unlinkSync(topFile);

    // Place a regular file at destination -> re-enable must fail with TARGET_EXISTS
    fs.writeFileSync(topFile, '# Existing\n', 'utf8');
    const fileConflictRes = await setSkillEnabled({
      targets: [{ disabledId }],
      enabled: true,
      disabledRoot,
      homedir: () => homeDir,
    });
    assert.equal(fileConflictRes.ok, false);
    assert.equal(fileConflictRes.results[0].errorCode, 'TARGET_EXISTS');
    fs.unlinkSync(topFile);

    // Remove conflict -> re-enable succeeds
    const enableRes = await setSkillEnabled({
      targets: [{ disabledId }],
      enabled: true,
      disabledRoot,
      homedir: () => homeDir,
    });
    assert.equal(enableRes.ok, true);
    assert.equal(fs.readFileSync(topFile, 'utf8'), '# Top Level Skill\n');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('quarantine scan and mutations reject symlink escapes, out-of-root manifests, and unsafe file names', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-skills-quarantine-hardening-'));
  try {
    const homeDir = path.join(tmpDir, 'home');
    const claudeRoot = path.join(homeDir, '.claude', 'skills');
    const disabledRoot = path.join(tmpDir, 'userData', 'skills-disabled');
    const backupRoot = path.join(tmpDir, 'userData', 'skill-backups');
    const outsideDir = path.join(tmpDir, 'outside');
    fs.mkdirSync(claudeRoot, { recursive: true });
    fs.mkdirSync(disabledRoot, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'SKILL.md'), '# Outside\n', 'utf8');

    const manifestFor = (overrides) =>
      JSON.stringify({
        id: 'ignored-id',
        entryKind: 'dir',
        originalDir: path.join(claudeRoot, 'safe-skill'),
        rootDir: claudeRoot,
        scope: 'claude',
        ...overrides,
      });

    // 1) Symlinked quarantine container pointing outside
    fs.symlinkSync(
      outsideDir,
      path.join(disabledRoot, '2026-01-01T00-00-00-000Z-badcontainer'),
      'dir',
    );

    // 2) Real container whose manifest restores outside allowed skill roots
    const outsideTargetContainer = path.join(
      disabledRoot,
      '2026-01-01T00-00-00-000Z-outside-target',
    );
    fs.mkdirSync(path.join(outsideTargetContainer, 'skill'), { recursive: true });
    fs.writeFileSync(
      path.join(outsideTargetContainer, 'manifest.json'),
      manifestFor({ originalDir: path.join(outsideDir, 'victim') }),
    );
    fs.writeFileSync(path.join(outsideTargetContainer, 'skill', 'SKILL.md'), '# Outside Target\n');

    // 3) Symlinked payload directory escaping its container
    const payloadLinkContainer = path.join(disabledRoot, '2026-01-01T00-00-00-000Z-payload-link');
    fs.mkdirSync(payloadLinkContainer, { recursive: true });
    fs.writeFileSync(
      path.join(payloadLinkContainer, 'manifest.json'),
      manifestFor({ originalDir: path.join(claudeRoot, 'payload-link-skill') }),
    );
    fs.symlinkSync(outsideDir, path.join(payloadLinkContainer, 'skill'), 'dir');

    // 4) Symlinked manifest.json
    const manifestLinkContainer = path.join(disabledRoot, '2026-01-01T00-00-00-000Z-manifest-link');
    fs.mkdirSync(path.join(manifestLinkContainer, 'skill'), { recursive: true });
    fs.symlinkSync(
      path.join(outsideTargetContainer, 'manifest.json'),
      path.join(manifestLinkContainer, 'manifest.json'),
    );

    // 5) Single-file entry with a traversal file name
    const traversalContainer = path.join(disabledRoot, '2026-01-01T00-00-00-000Z-file-traversal');
    fs.mkdirSync(path.join(traversalContainer, 'skill'), { recursive: true });
    fs.writeFileSync(
      path.join(traversalContainer, 'manifest.json'),
      manifestFor({
        entryKind: 'file',
        entryFileName: '../escape.mdc',
        originalDir: path.join(claudeRoot, 'file-skill'),
      }),
    );
    fs.writeFileSync(path.join(traversalContainer, 'skill', 'escape.mdc'), '# Escape\n');

    const scanned = await scanStandardSkillDirectories({
      homedir: () => homeDir,
      disabledRoot,
    });
    assert.equal(scanned.length, 0);

    const enableCases = [
      '2026-01-01T00-00-00-000Z-badcontainer',
      '2026-01-01T00-00-00-000Z-outside-target',
      '2026-01-01T00-00-00-000Z-file-traversal',
    ];
    for (const disabledId of enableCases) {
      const res = await setSkillEnabled({
        targets: [{ disabledId }],
        enabled: true,
        disabledRoot,
        homedir: () => homeDir,
      });
      assert.equal(res.ok, false, `enable should fail for ${disabledId}`);
      assert.equal(res.results[0].errorCode, 'UNSAFE_PATH');
    }

    const deleteCases = [
      '2026-01-01T00-00-00-000Z-payload-link',
      '2026-01-01T00-00-00-000Z-manifest-link',
      '2026-01-01T00-00-00-000Z-outside-target',
      '2026-01-01T00-00-00-000Z-file-traversal',
    ];
    for (const disabledId of deleteCases) {
      const res = await deleteSkill({
        targets: [{ disabledId }],
        backupRoot,
        disabledRoot,
        homedir: () => homeDir,
      });
      assert.equal(res.ok, false, `delete should fail for ${disabledId}`);
      assert.equal(res.results[0].errorCode, 'UNSAFE_PATH');
    }

    assert.equal(fs.readFileSync(path.join(outsideDir, 'SKILL.md'), 'utf8'), '# Outside\n');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('rollbackSkill refuses to overwrite an existing target when restoring a delete snapshot', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-skills-delete-rollback-conflict-'));
  try {
    const homeDir = path.join(tmpDir, 'home');
    const claudeRoot = path.join(homeDir, '.claude', 'skills');
    const backupRoot = path.join(tmpDir, 'userData', 'skill-backups');
    const demoDir = path.join(claudeRoot, 'demo');
    fs.mkdirSync(demoDir, { recursive: true });
    fs.writeFileSync(path.join(demoDir, 'SKILL.md'), '# Original\n', 'utf8');

    const delDir = await deleteSkill({
      targets: [{ dirPath: demoDir, relativePath: 'demo/SKILL.md' }],
      backupRoot,
      homedir: () => homeDir,
    });
    assert.equal(delDir.ok, true);

    // Recreate the skill directory before rollback
    fs.mkdirSync(demoDir, { recursive: true });
    fs.writeFileSync(path.join(demoDir, 'SKILL.md'), '# Recreated\n', 'utf8');

    const rollbackDir = await rollbackSkill({
      snapshotId: delDir.snapshotIds[0],
      backupRoot,
      homedir: () => homeDir,
    });
    assert.equal(rollbackDir.ok, false);
    assert.equal(rollbackDir.errorCode, 'TARGET_EXISTS');
    assert.equal(fs.readFileSync(path.join(demoDir, 'SKILL.md'), 'utf8'), '# Recreated\n');

    // Single-file skill in a standard root
    const ruleFile = path.join(claudeRoot, 'top-skill.md');
    fs.writeFileSync(ruleFile, '# Top Original\n', 'utf8');
    const delFile = await deleteSkill({
      targets: [{ dirPath: claudeRoot, filePath: ruleFile }],
      backupRoot,
      homedir: () => homeDir,
    });
    assert.equal(delFile.ok, true);

    fs.writeFileSync(ruleFile, '# Top Recreated\n', 'utf8');
    const rollbackFile = await rollbackSkill({
      snapshotId: delFile.snapshotIds[0],
      backupRoot,
      homedir: () => homeDir,
    });
    assert.equal(rollbackFile.ok, false);
    assert.equal(rollbackFile.errorCode, 'TARGET_EXISTS');
    assert.equal(fs.readFileSync(ruleFile, 'utf8'), '# Top Recreated\n');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('readSkillTree enforces depth/entry limits and skips internal symlinked directories', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-skills-tree-limits-'));
  try {
    const skillDir = path.join(tmpDir, 'skill');
    const outsideDir = path.join(tmpDir, 'outside');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'top secret', 'utf8');
    fs.symlinkSync(outsideDir, path.join(skillDir, 'linked-dir'), 'dir');

    // Depth 7 file must be truncated away
    const deepDir = path.join(skillDir, 'd1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7');
    fs.mkdirSync(deepDir, { recursive: true });
    fs.writeFileSync(path.join(deepDir, 'deep.md'), '# Deep\n', 'utf8');
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '# Root\n', 'utf8');

    const depthRes = await readSkillTree(skillDir);
    assert.equal(depthRes.ok, true);
    assert.equal(depthRes.truncated, true);
    const serialized = JSON.stringify(depthRes.nodes);
    assert.equal(serialized.includes('linked-dir'), false);
    assert.equal(serialized.includes('deep.md'), false);

    // Internal symlink read must be rejected
    const symlinkFileRes = await readSkillFile(skillDir, 'linked-dir/secret.txt');
    assert.equal(symlinkFileRes.ok, false);
    assert.equal(symlinkFileRes.errorCode, 'SYMLINK_REJECTED');

    // Entry cap: 260 files must truncate at 250 entries
    const manyDir = path.join(tmpDir, 'many');
    fs.mkdirSync(manyDir, { recursive: true });
    for (let i = 0; i < 260; i += 1) {
      fs.writeFileSync(path.join(manyDir, `f-${String(i).padStart(3, '0')}.md`), `# ${i}\n`);
    }
    const manyRes = await readSkillTree(manyDir);
    assert.equal(manyRes.ok, true);
    assert.equal(manyRes.truncated, true);
    assert.ok(manyRes.fileCount <= 250);

    // maxBytes option enforced before reading
    const largeFile = path.join(skillDir, 'large.md');
    fs.writeFileSync(largeFile, 'a'.repeat(2048), 'utf8');
    const largeRes = await readSkillFile(skillDir, 'large.md', { maxBytes: 1024 });
    assert.equal(largeRes.ok, false);
    assert.equal(largeRes.errorCode, 'FILE_TOO_LARGE');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('listSkillBackups derives snapshot IDs from directory names instead of snapshot.json', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-skills-backup-ids-'));
  try {
    const backupRoot = path.join(tmpDir, 'backups');
    const snapshotDir = path.join(backupRoot, '2026-01-01T00-00-00-000Z-real');
    fs.mkdirSync(snapshotDir, { recursive: true });
    fs.writeFileSync(
      path.join(snapshotDir, 'snapshot.json'),
      JSON.stringify({
        id: '../forged-id',
        targetPath: path.join(tmpDir, 'target.md'),
        createdAt: '2026-01-01T00:00:00.000Z',
      }),
      'utf8',
    );

    const backups = await listSkillBackups({ backupRoot });
    assert.equal(backups.length, 1);
    assert.equal(backups[0].id, '2026-01-01T00-00-00-000Z-real');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('setAgentInjection injects via symlink into Windsurf and quarantines last remaining copy safely', async () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-skills-inject-'));
  const quarantineRoot = path.join(homeDir, '.gsm-disabled');
  try {
    const claudeDir = path.join(homeDir, '.claude', 'skills', 'my-skill');
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(
      path.join(claudeDir, 'SKILL.md'),
      '---\nname: My Skill\ndescription: Cross-agent test skill\n---\n# My Skill\n',
      'utf8',
    );

    const opts = { homedir: () => homeDir, disabledRoot: quarantineRoot };

    // Inject into Windsurf -> creates canonical store + symlink in Windsurf
    const injectRes = await setAgentInjection({
      ...opts,
      skillSlug: 'my-skill',
      sourceDirPath: claudeDir,
      agentId: 'windsurf',
      enabled: true,
      name: 'My Skill',
    });
    assert.equal(injectRes.ok, true);
    const windsurfTarget = path.join(homeDir, '.codeium', 'windsurf', 'skills', 'my-skill');
    assert.equal(fs.existsSync(path.join(windsurfTarget, 'SKILL.md')), true);

    // Scan discovers both claude and windsurf instances
    const scanned = await scanStandardSkillDirectories(opts);
    const scopes = scanned.map((s) => s.scope);
    assert.ok(scopes.includes('claude'));
    assert.ok(scopes.includes('windsurf'));

    // Uninject Windsurf symlink -> removes symlink without deleting canonical store
    const uninjectWindsurf = await setAgentInjection({
      ...opts,
      skillSlug: 'my-skill',
      sourceDirPath: windsurfTarget,
      agentId: 'windsurf',
      enabled: false,
    });
    assert.equal(uninjectWindsurf.ok, true);
    assert.equal(fs.existsSync(windsurfTarget), false);
    assert.equal(fs.existsSync(path.join(claudeDir, 'SKILL.md')), true);
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test('setAgentInjection quarantines last remaining real copy and supports forceCopyFallback', async () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-agent-quarantine-'));
  const quarantineRoot = path.join(homeDir, 'quarantine');
  try {
    const claudeDir = path.join(homeDir, '.claude', 'skills', 'solo-skill');
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(
      path.join(claudeDir, 'SKILL.md'),
      '---\nname: Solo Skill\ndescription: Last copy quarantine test\n---\n# Solo\n',
      'utf8',
    );
    const opts = { homedir: () => homeDir, disabledRoot: quarantineRoot };

    // forceCopyFallback copies instead of creating a symlink
    const copyRes = await setAgentInjection({
      ...opts,
      skillSlug: 'solo-skill',
      sourceDirPath: claudeDir,
      agentId: 'codex',
      enabled: true,
      forceCopyFallback: true,
    });
    assert.equal(copyRes.ok, true);
    assert.equal(copyRes.mode, 'copy');
    const codexDir = path.join(homeDir, '.codex', 'skills', 'solo-skill');
    assert.equal(fs.lstatSync(codexDir).isSymbolicLink(), false);
    assert.equal(fs.existsSync(path.join(codexDir, 'SKILL.md')), true);

    // Disabling codex removes codex copy (since claude still has a real copy)
    const disableCodex = await setAgentInjection({
      ...opts,
      skillSlug: 'solo-skill',
      sourceDirPath: codexDir,
      agentId: 'codex',
      enabled: false,
    });
    assert.equal(disableCodex.ok, true);
    assert.equal(disableCodex.mode, 'removed');
    assert.equal(fs.existsSync(codexDir), false);

    // Disabling claude (last remaining real copy) moves it into quarantine instead of deleting
    const disableClaude = await setAgentInjection({
      ...opts,
      skillSlug: 'solo-skill',
      sourceDirPath: claudeDir,
      agentId: 'claude',
      enabled: false,
      name: 'Solo Skill',
    });
    assert.equal(disableClaude.ok, true);
    assert.equal(disableClaude.mode, 'quarantined');
    assert.equal(disableClaude.quarantined, true);
    assert.equal(fs.existsSync(claudeDir), false);
    const quarantineEntries = fs.readdirSync(quarantineRoot);
    assert.equal(quarantineEntries.length, 1);
    const disabledId = quarantineEntries[0];

    // Passing claude's disabledId when enabling codex must NOT restore claude's quarantined skill
    const wrongAgentEnable = await setAgentInjection({
      ...opts,
      skillSlug: 'solo-skill',
      agentId: 'codex',
      enabled: true,
      disabledId,
    });
    assert.equal(wrongAgentEnable.ok, false);
    assert.equal(fs.existsSync(claudeDir), false);

    // Enabling claude with its own disabledId restores it cleanly
    const restoreClaude = await setAgentInjection({
      ...opts,
      skillSlug: 'solo-skill',
      agentId: 'claude',
      enabled: true,
      disabledId,
    });
    assert.equal(restoreClaude.ok, true);
    assert.equal(fs.existsSync(path.join(claudeDir, 'SKILL.md')), true);
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test('setAgentInjection migrates real copy and repoints dependent symlinks without dangling links', async () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-agent-migrate-'));
  const quarantineRoot = path.join(homeDir, 'quarantine');
  try {
    const claudeDir = path.join(homeDir, '.claude', 'skills', 'shared-skill');
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(
      path.join(claudeDir, 'SKILL.md'),
      '---\nname: Shared Skill\ndescription: Dependent symlink migration test\n---\n# Shared\n',
      'utf8',
    );
    const opts = { homedir: () => homeDir, disabledRoot: quarantineRoot };

    // Inject into codex and windsurf as symlinks pointing to claudeDir
    const codexInj = await setAgentInjection({
      ...opts,
      skillSlug: 'shared-skill',
      sourceDirPath: claudeDir,
      agentId: 'codex',
      enabled: true,
    });
    const windsurfInj = await setAgentInjection({
      ...opts,
      skillSlug: 'shared-skill',
      sourceDirPath: claudeDir,
      agentId: 'windsurf',
      enabled: true,
    });
    assert.equal(codexInj.ok, true);
    assert.equal(windsurfInj.ok, true);

    // Disable claude -> should migrate claudeDir to ~/.agents/skills/shared-skill and repoint codex & windsurf
    const disableClaude = await setAgentInjection({
      ...opts,
      skillSlug: 'shared-skill',
      sourceDirPath: claudeDir,
      agentId: 'claude',
      enabled: false,
    });
    assert.equal(disableClaude.ok, true);
    assert.equal(disableClaude.mode, 'removed');
    assert.equal(fs.existsSync(claudeDir), false);

    const canonicalDir = path.join(homeDir, '.agents', 'skills', 'shared-skill');
    const codexDir = path.join(homeDir, '.codex', 'skills', 'shared-skill');
    const windsurfDir = path.join(homeDir, '.codeium', 'windsurf', 'skills', 'shared-skill');
    assert.equal(fs.existsSync(path.join(canonicalDir, 'SKILL.md')), true);
    assert.equal(fs.existsSync(path.join(codexDir, 'SKILL.md')), true);
    assert.equal(fs.existsSync(path.join(windsurfDir, 'SKILL.md')), true);
    assert.equal(fs.realpathSync(codexDir), fs.realpathSync(canonicalDir));
    assert.equal(fs.realpathSync(windsurfDir), fs.realpathSync(canonicalDir));

    // Now disable agents (canonical store) -> should promote a dependent agent and repoint the other
    const disableAgents = await setAgentInjection({
      ...opts,
      skillSlug: 'shared-skill',
      sourceDirPath: canonicalDir,
      agentId: 'agents',
      enabled: false,
    });
    assert.equal(disableAgents.ok, true);
    assert.equal(fs.existsSync(canonicalDir), false);
    assert.equal(fs.existsSync(path.join(codexDir, 'SKILL.md')), true);
    assert.equal(fs.existsSync(path.join(windsurfDir, 'SKILL.md')), true);
    assert.equal(fs.lstatSync(codexDir).isSymbolicLink(), false);
    assert.equal(fs.realpathSync(windsurfDir), fs.realpathSync(codexDir));
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test('setAgentInjection blocks parent directory symlink escape on enable and disable', async () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-agent-escape-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-agent-outside-'));
  const quarantineRoot = path.join(homeDir, 'quarantine');
  try {
    // Create a legitimate source skill in claude
    const claudeDir = path.join(homeDir, '.claude', 'skills', 'safe-skill');
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(path.join(claudeDir, 'SKILL.md'), '# Safe\n', 'utf8');

    // Create a victim directory outside allowed roots and symlink ~/.codex/skills -> outsideDir
    const victimSkill = path.join(outsideDir, 'safe-skill');
    fs.mkdirSync(victimSkill, { recursive: true });
    fs.writeFileSync(path.join(victimSkill, 'keep.txt'), 'do not delete', 'utf8');
    fs.mkdirSync(path.join(homeDir, '.codex'), { recursive: true });
    fs.symlinkSync(outsideDir, path.join(homeDir, '.codex', 'skills'), 'dir');

    const opts = { homedir: () => homeDir, disabledRoot: quarantineRoot };

    // Disable on symlinked parent must be rejected and leave outsideDir untouched
    const disableEscaped = await setAgentInjection({
      ...opts,
      skillSlug: 'safe-skill',
      agentId: 'codex',
      enabled: false,
    });
    assert.equal(disableEscaped.ok, false);
    assert.equal(disableEscaped.errorCode, 'UNSAFE_PATH');
    assert.equal(fs.existsSync(path.join(victimSkill, 'keep.txt')), true);

    // Enable on symlinked parent must also be rejected before mkdir/symlink
    const enableEscaped = await setAgentInjection({
      ...opts,
      skillSlug: 'safe-skill',
      sourceDirPath: claudeDir,
      agentId: 'codex',
      enabled: true,
    });
    assert.equal(enableEscaped.ok, false);
    assert.equal(enableEscaped.errorCode, 'UNSAFE_PATH');
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('setAgentInjection supports disabling legacy Cursor skills under ~/.cursor', async () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-agent-cursor-legacy-'));
  const quarantineRoot = path.join(homeDir, 'quarantine');
  try {
    const legacyCursorSkill = path.join(homeDir, '.cursor', 'skills', 'legacy-skill');
    const claudeDir = path.join(homeDir, '.claude', 'skills', 'legacy-skill');
    fs.mkdirSync(legacyCursorSkill, { recursive: true });
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(path.join(legacyCursorSkill, 'SKILL.md'), '# Legacy Cursor\n', 'utf8');
    fs.writeFileSync(path.join(claudeDir, 'SKILL.md'), '# Claude Copy\n', 'utf8');

    const res = await setAgentInjection({
      homedir: () => homeDir,
      disabledRoot: quarantineRoot,
      skillSlug: 'legacy-skill',
      sourceDirPath: legacyCursorSkill,
      agentId: 'cursor',
      enabled: false,
    });
    assert.equal(res.ok, true);
    assert.equal(res.mode, 'removed');
    assert.equal(fs.existsSync(legacyCursorSkill), false);
    assert.equal(fs.existsSync(path.join(claudeDir, 'SKILL.md')), true);
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test('setSkillEnabled and deleteSkill unlink symlinked copies when disabling or deleting a merged skill', async () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-symlink-merged-'));
  const quarantineRoot = path.join(homeDir, 'quarantine');
  const backupRoot = path.join(homeDir, 'backups');
  try {
    const claudeDir = path.join(homeDir, '.claude', 'skills', 'shared-skill');
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(
      path.join(claudeDir, 'SKILL.md'),
      '---\nname: Shared Skill\ndescription: Merged symlink mutation test\n---\n# Shared\n',
      'utf8',
    );
    const opts = { homedir: () => homeDir, disabledRoot: quarantineRoot };
    const injectRes = await setAgentInjection({
      ...opts,
      skillSlug: 'shared-skill',
      sourceDirPath: claudeDir,
      agentId: 'codex',
      enabled: true,
    });
    assert.equal(injectRes.ok, true);
    const codexLink = path.join(homeDir, '.codex', 'skills', 'shared-skill');
    assert.equal(fs.lstatSync(codexLink).isSymbolicLink(), true);

    const scanned = await scanStandardSkillDirectories(opts);
    const targets = scanned.map((entry) => ({
      dirPath: path.dirname(entry.filePath),
      filePath: entry.filePath,
      fileName: entry.fileName,
      scope: entry.scope,
      relativePath: entry.relativePath,
      name: entry.name,
    }));

    const disableRes = await setSkillEnabled({
      targets,
      enabled: false,
      disabledRoot: quarantineRoot,
      homedir: () => homeDir,
    });
    assert.equal(disableRes.ok, true, JSON.stringify(disableRes));
    assert.equal(fs.existsSync(codexLink), false);
    assert.equal(fs.existsSync(claudeDir), false);

    const disabledEntry = (await scanStandardSkillDirectories(opts))[0];
    assert.ok(disabledEntry?.disabledId);
    const enableRes = await setSkillEnabled({
      targets: [{ disabledId: disabledEntry.disabledId }],
      enabled: true,
      disabledRoot: quarantineRoot,
      homedir: () => homeDir,
    });
    assert.equal(enableRes.ok, true, JSON.stringify(enableRes));
    assert.equal(fs.existsSync(claudeDir), true);

    const reinjectRes = await setAgentInjection({
      ...opts,
      skillSlug: 'shared-skill',
      sourceDirPath: claudeDir,
      agentId: 'codex',
      enabled: true,
    });
    assert.equal(reinjectRes.ok, true);
    assert.equal(fs.lstatSync(codexLink).isSymbolicLink(), true);

    const rescanned = await scanStandardSkillDirectories(opts);
    const deleteTargets = rescanned.map((entry) => ({
      dirPath: path.dirname(entry.filePath),
      filePath: entry.filePath,
      fileName: entry.fileName,
      scope: entry.scope,
      relativePath: entry.relativePath,
      name: entry.name,
    }));
    const deleteRes = await deleteSkill({
      targets: deleteTargets,
      backupRoot,
      disabledRoot: quarantineRoot,
      homedir: () => homeDir,
    });
    assert.equal(deleteRes.ok, true, JSON.stringify(deleteRes));
    assert.equal(fs.existsSync(claudeDir), false);
    assert.equal(fs.existsSync(codexLink), false);
    assert.equal(fs.existsSync(path.join(homeDir, '.codex', 'skills')), true);
    assert.equal(
      fs.readdirSync(path.join(homeDir, '.codex', 'skills')).includes('shared-skill'),
      false,
    );
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test('setAgentInjection disables a root-level Cursor rule file without touching the shared rules root', async () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-agent-cursor-file-'));
  const quarantineRoot = path.join(homeDir, 'quarantine');
  try {
    const rulesDir = path.join(homeDir, '.cursor', 'rules');
    fs.mkdirSync(rulesDir, { recursive: true });
    const ruleFile = path.join(rulesDir, 'style.mdc');
    fs.writeFileSync(ruleFile, '# Style\n', 'utf8');

    const scanned = await scanStandardSkillDirectories({
      homedir: () => homeDir,
      disabledRoot: quarantineRoot,
    });
    const ruleEntry = scanned.find((entry) => entry.scope === 'cursor');
    assert.ok(ruleEntry);

    const res = await setAgentInjection({
      homedir: () => homeDir,
      disabledRoot: quarantineRoot,
      skillSlug: 'style',
      sourceDirPath: path.dirname(ruleEntry.filePath),
      sourceFilePath: ruleEntry.filePath,
      agentId: 'cursor',
      enabled: false,
      name: 'Style',
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.mode, 'quarantined');
    assert.equal(fs.existsSync(ruleFile), false);
    assert.equal(fs.existsSync(rulesDir), true);

    const containerId = fs.readdirSync(quarantineRoot)[0];
    const manifest = JSON.parse(
      fs.readFileSync(path.join(quarantineRoot, containerId, 'manifest.json'), 'utf8'),
    );
    assert.equal(manifest.entryKind, 'file');
    assert.equal(manifest.entryFileName, 'style.mdc');
    assert.equal(manifest.originalDir, rulesDir);
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test('setAgentInjection repairs a dangling target symlink on enable', async () => {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-agent-dangling-'));
  try {
    const claudeDir = path.join(homeDir, '.claude', 'skills', 'demo');
    fs.mkdirSync(claudeDir, { recursive: true });
    fs.writeFileSync(
      path.join(claudeDir, 'SKILL.md'),
      '---\nname: Demo\ndescription: Dangling target link test\n---\n# Demo\n',
      'utf8',
    );
    const codexRoot = path.join(homeDir, '.codex', 'skills');
    fs.mkdirSync(codexRoot, { recursive: true });
    const codexTarget = path.join(codexRoot, 'demo');
    fs.symlinkSync(path.join(homeDir, 'missing-target'), codexTarget, 'dir');

    const res = await setAgentInjection({
      homedir: () => homeDir,
      disabledRoot: path.join(homeDir, 'quarantine'),
      skillSlug: 'demo',
      sourceDirPath: claudeDir,
      agentId: 'codex',
      enabled: true,
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.mode, 'symlink');
    assert.equal(fs.realpathSync(codexTarget), fs.realpathSync(claudeDir));
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});
