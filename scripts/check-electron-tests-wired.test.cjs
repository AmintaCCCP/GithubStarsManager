const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '..');
const PACKAGE_JSON_PATH = path.join(ROOT, 'package.json');
const ELECTRON_DIR = path.join(ROOT, 'electron');

function toPosixPath(filePath) {
  return filePath.split(path.sep).join('/');
}

function listElectronTestFiles(dir, results = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      listElectronTestFiles(fullPath, results);
    } else if (entry.isFile() && entry.name.endsWith('.test.js')) {
      results.push(toPosixPath(path.relative(ROOT, fullPath)));
    }
  }
  return results.sort();
}

function tokenizeCommand(command) {
  const tokens = [];
  let current = '';
  let quote = null;

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < command.length) {
        current += command[i + 1];
        i += 1;
      } else if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }

  if (current) {
    tokens.push(current);
  }
  return tokens;
}

function splitShellSegments(script) {
  return script
    .split(/\s*(?:&&|\|\||;)\s*/)
    .map((segment) => segment.trim())
    .filter(Boolean);
}

function collectNodeTestPatterns(scripts, entryScriptName, visited = new Set(), patterns = []) {
  if (visited.has(entryScriptName)) {
    return patterns;
  }
  visited.add(entryScriptName);

  const script = scripts[entryScriptName];
  assert.equal(
    typeof script,
    'string',
    `package.json scripts["${entryScriptName}"] must be defined`,
  );

  for (const segment of splitShellSegments(script)) {
    const tokens = tokenizeCommand(segment);
    if (tokens.length === 0) continue;

    if (tokens[0] === 'npm' && tokens[1] === 'run' && tokens[2]) {
      collectNodeTestPatterns(scripts, tokens[2], visited, patterns);
      continue;
    }

    if (tokens[0] === 'node' && tokens.includes('--test')) {
      const testFlagIndex = tokens.indexOf('--test');
      for (let i = testFlagIndex + 1; i < tokens.length; i += 1) {
        const token = tokens[i];
        if (!token.startsWith('-')) {
          patterns.push(token.replace(/^\.\//, ''));
        }
      }
    }
  }

  return patterns;
}

function globToRegExp(pattern) {
  let regexStr = '^';
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === '*' && pattern[i + 1] === '*') {
      regexStr += '.*';
      i += 1;
    } else if (ch === '*') {
      regexStr += '[^/]*';
    } else if (ch === '?') {
      regexStr += '[^/]';
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      regexStr += `\\${ch}`;
    } else {
      regexStr += ch;
    }
  }
  regexStr += '$';
  return new RegExp(regexStr);
}

test('all electron/*.test.js and electron/plugins/*.test.js files are wired into package.json test:node', () => {
  const pkg = JSON.parse(fs.readFileSync(PACKAGE_JSON_PATH, 'utf8'));
  const scripts = pkg.scripts || {};

  const discoveredFiles = listElectronTestFiles(ELECTRON_DIR);
  const topLevelTests = discoveredFiles.filter((file) => /^electron\/[^/]+\.test\.js$/.test(file));
  const pluginTests = discoveredFiles.filter((file) =>
    /^electron\/plugins\/[^/]+\.test\.js$/.test(file),
  );

  assert.ok(topLevelTests.length > 0, 'Expected at least one top-level electron/*.test.js file');
  assert.ok(pluginTests.length > 0, 'Expected at least one electron/plugins/*.test.js file');
  assert.ok(
    discoveredFiles.includes('electron/releaseDownloader.test.js'),
    'Expected electron/releaseDownloader.test.js to be present in electron/',
  );

  const patterns = collectNodeTestPatterns(scripts, 'test:node');
  assert.ok(patterns.length > 0, 'Expected test:node to invoke at least one node --test pattern');

  const matchers = patterns.map((pattern) => globToRegExp(pattern));
  const missingFiles = discoveredFiles.filter(
    (file) => !matchers.some((matcher) => matcher.test(file)),
  );

  assert.deepEqual(
    missingFiles,
    [],
    `The following Electron test files are not covered by package.json "test:node":\n${missingFiles.join('\n')}`,
  );
});
