const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');
const PACKAGE_JSON_PATH = path.join(ROOT, 'package.json');
const PRE_COMMIT_PATH = path.join(ROOT, '.husky', 'pre-commit');
const AGENTS_MD_PATH = path.join(ROOT, 'AGENTS.md');

function expandPatternExtensions(pattern) {
  const braceMatch = pattern.match(/^\*\.\{([^}]+)\}$/);
  if (braceMatch) {
    return braceMatch[1]
      .split(',')
      .map((ext) => ext.trim())
      .filter(Boolean);
  }
  const singleMatch = pattern.match(/^\*\.([a-z0-9]+)$/i);
  if (singleMatch) {
    return [singleMatch[1]];
  }
  return [];
}

function getCommandsByExtension(lintStagedConfig) {
  const byExt = new Map();
  for (const [pattern, rawCommands] of Object.entries(lintStagedConfig)) {
    const commands = Array.isArray(rawCommands) ? rawCommands : [rawCommands];
    for (const ext of expandPatternExtensions(pattern)) {
      const existing = byExt.get(ext) || [];
      byExt.set(ext, existing.concat(commands));
    }
  }
  return byExt;
}

test('.husky/pre-commit invokes npx lint-staged', () => {
  const preCommit = fs.readFileSync(PRE_COMMIT_PATH, 'utf8');
  assert.match(preCommit, /\bnpx\s+lint-staged\b/, '.husky/pre-commit must invoke npx lint-staged');
});

test('package.json lint-staged covers JS/TS with Prettier + ESLint and HTML with Prettier', () => {
  const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8'));
  const lintStaged = pkg['lint-staged'];

  assert.ok(
    lintStaged && typeof lintStaged === 'object',
    'package.json must define a lint-staged configuration',
  );

  const byExt = getCommandsByExtension(lintStaged);

  for (const ext of ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs']) {
    const commands = byExt.get(ext) || [];
    const prettierIdx = commands.indexOf('prettier --write');
    const eslintIdx = commands.indexOf('eslint --no-warn-ignored --max-warnings=0');

    assert.notEqual(prettierIdx, -1, `lint-staged must run "prettier --write" for *.${ext} files`);
    assert.notEqual(
      eslintIdx,
      -1,
      `lint-staged must run "eslint --no-warn-ignored --max-warnings=0" for *.${ext} files`,
    );
    assert.ok(
      prettierIdx < eslintIdx,
      `lint-staged must run "prettier --write" before ESLint for *.${ext} files`,
    );
  }

  const htmlCommands = byExt.get('html') || [];
  assert.ok(
    htmlCommands.includes('prettier --write'),
    'lint-staged must include html in Prettier formatting rules ("prettier --write")',
  );
});

test('AGENTS.md pre-commit hook file patterns match package.json lint-staged configuration', () => {
  const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8'));
  const lintStaged = pkg['lint-staged'] || {};
  const agentsMd = fs.readFileSync(AGENTS_MD_PATH, 'utf8');

  const preCommitSectionMatch = agentsMd.match(
    /## Pre-Commit Hook Behavior([\s\S]*?)(?=\n## |\s*$)/,
  );
  assert.ok(
    preCommitSectionMatch,
    'AGENTS.md must contain a "## Pre-Commit Hook Behavior" section',
  );

  const preCommitSection = preCommitSectionMatch[1];
  for (const pattern of Object.keys(lintStaged)) {
    assert.ok(
      preCommitSection.includes(`\`${pattern}\``),
      `AGENTS.md Pre-Commit Hook Behavior must document lint-staged pattern \`${pattern}\``,
    );
  }
});
