'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const redact = require('./redact');

/**
 * Join {"parts": [...]} placeholders at load time so synthetic tokens never
 * appear as literal secrets in the repository.
 */
function resolveVectorParts(value) {
  if (Array.isArray(value)) return value.map(resolveVectorParts);
  if (value && typeof value === 'object') {
    if (Object.keys(value).length === 1 && Array.isArray(value.parts)) {
      return value.parts.join('');
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, resolveVectorParts(entry)]),
    );
  }
  return value;
}

const VECTORS = resolveVectorParts(
  JSON.parse(
    fs.readFileSync(
      path.join(__dirname, '..', 'tests', 'fixtures', 'sanitization-vectors.json'),
      'utf8',
    ),
  ),
);

describe('redact shared sanitization vectors', () => {
  for (const vector of VECTORS.strings) {
    it(`string: ${vector.name}`, () => {
      assert.equal(redact.sanitizeForLog(vector.input), vector.expected);
    });
  }

  for (const vector of VECTORS.objects) {
    it(`object: ${vector.name}`, () => {
      assert.deepEqual(redact.sanitizeForLog(vector.input), vector.expected);
    });
  }

  for (const vector of VECTORS.errorMessages) {
    it(`error text: ${vector.name}`, () => {
      assert.equal(redact.sanitizeError(new Error(vector.input)).message, vector.expected);
      assert.equal(redact.sanitizeError(vector.input).message, vector.expected);
    });
  }
});

describe('redact main-process extras', () => {
  it('dropped header values never enter the journal', () => {
    const out = redact.sanitizeForLog({
      headers: {
        Cookie: 'auth_token=super-secret; ct0=also-secret',
        'Set-Cookie': 'sid=xyz',
        Accept: 'application/json',
      },
    });
    assert.equal(out.headers.Cookie, '***');
    assert.equal(out.headers['Set-Cookie'], '***');
    assert.equal(out.headers.Accept, 'application/json');
  });

  it('oversized strings are truncated', () => {
    // Prose-like text (spaces) so masking never shortens it first
    const huge = 'lorem ipsum dolor '.repeat(2000);
    const out = redact.sanitizeForLog(huge);
    assert.ok(out.length < redact.MAX_STRING_LENGTH + 20);
    assert.match(out, /…\[truncated\]$/);
  });

  it('sanitizeError keeps name/message and masks full-string secrets', () => {
    const err = new Error('boom');
    const out = redact.sanitizeError(err);
    assert.equal(out.name, 'Error');
    assert.equal(out.message, 'boom');
    assert.ok(typeof out.stack === 'string');
    // A message that is exactly a token is masked; embedded tokens are
    // covered by the shared errorMessages vectors (redactInline).
    const tokenError = new Error(`ghp_${'a'.repeat(36)}`);
    assert.equal(redact.sanitizeError(tokenError).message, '***aaaa');
  });

  it('sanitizeError tolerates non-Error values', () => {
    assert.deepEqual(redact.sanitizeError('plain failure'), { message: 'plain failure' });
  });

  it('redactUrl leaves non-URL input untouched', () => {
    assert.equal(redact.redactUrl('not a url'), 'not a url');
  });

  it('redactUrl strips embedded credentials while preserving host, port, and path', () => {
    const pass = 'INERT_URL_PASS_9988';
    const out = redact.redactUrl(`http://demoUser:${pass}@192.0.2.1:8080/dav?token=abc`);
    assert.equal(out, 'http://192.0.2.1:8080/dav?token=***');
    assert.ok(!out.includes(pass));
    assert.ok(!out.includes('demoUser'));
  });

  it('sanitizeError redacts github_pat_ and gho_ tokens in message and stack', () => {
    const finePat = ['github', 'pat', '11' + 'A'.repeat(20), 'B'.repeat(59)].join('_');
    const ghoToken = ['gho', '_', 'INERT' + '0'.repeat(31)].join('');
    assert.equal(redact.sanitizeForLog(finePat), '***BBBB');
    const err = new Error(`Auth failed for ${finePat} and ${ghoToken}`);
    const out = redact.sanitizeError(err);
    assert.equal(out.message, 'Auth failed for ***BBBB and ***0000');
    assert.ok(!out.message.includes(finePat));
    assert.ok(!out.message.includes(ghoToken));
    assert.ok(!out.stack.includes(finePat));
    assert.ok(!out.stack.includes(ghoToken));
  });

  it('sanitizeForLog redacts credentials embedded in free-form text', () => {
    const finePat = ['github', 'pat', '11' + 'A'.repeat(20), 'B'.repeat(59)].join('_');
    const ghoToken = ['gho', '_', 'INERT' + '0'.repeat(31)].join('');
    const classicPat = ['ghp', '_', 'a'.repeat(32)].join('');
    assert.equal(
      redact.sanitizeForLog(`Auth failed for token ${finePat}`),
      'Auth failed for token ***BBBB',
    );
    assert.equal(
      redact.sanitizeForLog(`upstream rejected ${classicPat} (401)`),
      'upstream rejected ***aaaa (401)',
    );
    assert.equal(
      redact.sanitizeForLog(`retrying with ${ghoToken} failed`),
      'retrying with ***0000 failed',
    );
    assert.equal(redact.sanitizeForLog('Auth failed for user alice'), 'Auth failed for user alice');
  });

  it('sanitizeForLog drops Cookie, Set-Cookie, and Proxy-Authorization headers and masks short/Digest auth', () => {
    const out = JSON.stringify(
      redact.sanitizeForLog({
        headers: {
          Cookie: 'auth_token=INERT_COOKIE_AUTH_VAL_11; ct0=INERT_CT0',
          'Set-Cookie': 'session=INERT_SET_COOKIE; HttpOnly',
          'Proxy-Authorization': 'Digest username="demoUser", response="INERT_PROXY_DIGEST_44"',
          Authorization: 'Digest username="demoUser", response="INERT_DIGEST_55"',
          'X-Api-Key': 'abc',
        },
      }),
    );
    assert.ok(!out.includes('INERT_COOKIE_AUTH_VAL_11'));
    assert.ok(!out.includes('INERT_SET_COOKIE'));
    assert.ok(!out.includes('INERT_PROXY_DIGEST_44'));
    assert.ok(!out.includes('INERT_DIGEST_55'));
    assert.ok(!out.includes('"abc"'));
  });

  it('sanitizeForLog handles a 64 KB boundary-free string without catastrophic backtracking', () => {
    const input = 'ab.'.repeat(Math.ceil((64 * 1024) / 3)).slice(0, 64 * 1024);
    const started = performance.now();
    const out = redact.sanitizeForLog(input);
    const elapsed = performance.now() - started;
    assert.ok(out.startsWith(input.slice(0, 1024)));
    assert.ok(elapsed < 5000, `sanitizeForLog took ${elapsed.toFixed(0)}ms (expected < 5000ms)`);
  });
});
