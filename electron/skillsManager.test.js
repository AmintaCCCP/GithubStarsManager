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
  setSkillEnabled,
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
