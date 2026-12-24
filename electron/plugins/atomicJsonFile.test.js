'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { writeJsonFileAtomic } = require('./atomicJsonFile');

test('creates nested parent directories and writes formatted JSON with a trailing newline', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-atomic-json-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const targetPath = path.join(directory, 'nested', 'dir', 'state.json');
  const payload = { version: 1, items: ['a', 'b'] };

  writeJsonFileAtomic(targetPath, payload);

  const raw = fs.readFileSync(targetPath, 'utf8');
  assert.equal(raw, `${JSON.stringify(payload, null, 2)}\n`);
  assert.deepEqual(JSON.parse(raw), payload);
});

test(
  'writes the file with 0o600 permissions on POSIX platforms',
  { skip: process.platform === 'win32' },
  (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-atomic-json-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const targetPath = path.join(directory, 'secret-state.json');

    writeJsonFileAtomic(targetPath, { ok: true });

    const stat = fs.statSync(targetPath);
    assert.equal(stat.mode & 0o777, 0o600);
  },
);

test('atomically overwrites an existing file without leaving temporary files behind', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-atomic-json-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const targetPath = path.join(directory, 'state.json');

  writeJsonFileAtomic(targetPath, { step: 1, previous: true });
  writeJsonFileAtomic(targetPath, { step: 2 });

  assert.deepEqual(JSON.parse(fs.readFileSync(targetPath, 'utf8')), { step: 2 });
  assert.deepEqual(fs.readdirSync(directory), ['state.json']);
});

test('cleans up the temporary file and rethrows when rename fails', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-atomic-json-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const targetPath = path.join(directory, 'state.json');
  // Create a directory at targetPath so fs.renameSync(tmpFile, targetPath) fails.
  fs.mkdirSync(targetPath);

  assert.throws(() => writeJsonFileAtomic(targetPath, { fail: true }));

  const leftoverTmp = fs.readdirSync(directory).filter((entry) => entry.endsWith('.tmp'));
  assert.deepEqual(leftoverTmp, []);
});

test('rethrows the original write/rename error even if temp file cleanup fails', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gsm-atomic-json-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const targetPath = path.join(directory, 'state.json');
  const renameError = new Error('simulated rename failure');

  t.mock.method(fs, 'renameSync', () => {
    throw renameError;
  });
  t.mock.method(fs, 'unlinkSync', () => {
    throw new Error('simulated unlink failure');
  });

  assert.throws(
    () => writeJsonFileAtomic(targetPath, { ok: false }),
    (err) => err === renameError,
  );
});
