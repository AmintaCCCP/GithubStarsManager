/**
 * Cross-implementation sanitization vectors. The same fixture drives the
 * main-process copy (electron/redact.test.js, node:test) and the backend copy
 * (server/tests/services/logSanitizer.vectors.test.ts) so the three sanitizer
 * copies stay behaviorally identical.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { maskUrlDomain, redactUrl, sanitizeError, sanitizeForLog } from './logSanitizer';

/**
 * Join {"parts": [...]} placeholders at load time so synthetic tokens never
 * appear as literal secrets in the repository.
 */
function resolveVectorParts(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(resolveVectorParts);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (Object.keys(record).length === 1 && Array.isArray(record.parts)) {
      return (record.parts as string[]).join('');
    }
    return Object.fromEntries(
      Object.entries(record).map(([key, entry]) => [key, resolveVectorParts(entry)]),
    );
  }
  return value;
}

const VECTORS = resolveVectorParts(
  JSON.parse(
    readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        '..',
        '..',
        'tests',
        'fixtures',
        'sanitization-vectors.json',
      ),
      'utf8',
    ),
  ),
) as {
  strings: { name: string; input: string; expected: string }[];
  objects: { name: string; input: unknown; expected: unknown }[];
  errorMessages: { name: string; input: string; expected: string }[];
};

describe('logSanitizer shared sanitization vectors', () => {
  for (const vector of VECTORS.strings) {
    it(`string: ${vector.name}`, () => {
      expect(sanitizeForLog(vector.input)).toBe(vector.expected);
    });
  }

  for (const vector of VECTORS.objects) {
    it(`object: ${vector.name}`, () => {
      expect(sanitizeForLog(vector.input)).toEqual(vector.expected);
    });
  }

  for (const vector of VECTORS.errorMessages) {
    it(`error text: ${vector.name}`, () => {
      expect(sanitizeError(new Error(vector.input)).message).toBe(vector.expected);
      expect(sanitizeError(vector.input).message).toBe(vector.expected);
    });
  }
});

describe('logSanitizer renderer extras', () => {
  it('redactUrl strips embedded credentials while preserving host, port, and path', () => {
    const pass = 'INERT_URL_PASS_9988';
    const out = redactUrl(`http://demoUser:${pass}@192.0.2.1:8080/dav?token=abc`);
    expect(out).toBe('http://192.0.2.1:8080/dav?token=***');
    expect(out).not.toContain(pass);
    expect(out).not.toContain('demoUser');
  });

  it('maskUrlDomain strips embedded credentials and redacts query params on long and short hosts', () => {
    const pass = 'INERT_URL_PASS_9988';
    const longHostOut = maskUrlDomain(
      `https://demoUser:${pass}@backend.example.com:8443/api?token=abc`,
    );
    expect(longHostOut).not.toContain(pass);
    expect(longHostOut).not.toContain('demoUser');
    expect(longHostOut).toContain('token=***');
    expect(longHostOut).toContain('b***om:8443');

    const shortHostOut = maskUrlDomain(`http://demoUser:${pass}@a.io:3000/api?key=secretval`);
    expect(shortHostOut).toBe('http://a.io:3000/api?key=***');
    expect(shortHostOut).not.toContain(pass);
    expect(shortHostOut).not.toContain('demoUser');
  });

  it('sanitizeError redacts github_pat_ and gho_ tokens in message and stack', () => {
    const finePat = ['github', 'pat', '11' + 'A'.repeat(20), 'B'.repeat(59)].join('_');
    const ghoToken = ['gho', '_', 'INERT' + '0'.repeat(31)].join('');
    expect(sanitizeForLog(finePat)).toBe('***BBBB');
    const out = sanitizeError(new Error(`Auth failed for ${finePat} and ${ghoToken}`));
    expect(out.message).toBe('Auth failed for ***BBBB and ***0000');
    expect(out.message).not.toContain(finePat);
    expect(out.message).not.toContain(ghoToken);
    expect(out.stack).not.toContain(finePat);
    expect(out.stack).not.toContain(ghoToken);
  });

  it('sanitizeForLog redacts credentials embedded in free-form text', () => {
    const finePat = ['github', 'pat', '11' + 'A'.repeat(20), 'B'.repeat(59)].join('_');
    const ghoToken = ['gho', '_', 'INERT' + '0'.repeat(31)].join('');
    const classicPat = ['ghp', '_', 'a'.repeat(32)].join('');
    expect(sanitizeForLog(`Auth failed for token ${finePat}`)).toBe(
      'Auth failed for token ***BBBB',
    );
    expect(sanitizeForLog(`upstream rejected ${classicPat} (401)`)).toBe(
      'upstream rejected ***aaaa (401)',
    );
    expect(sanitizeForLog(`retrying with ${ghoToken} failed`)).toBe('retrying with ***0000 failed');
    expect(sanitizeForLog('Auth failed for user alice')).toBe('Auth failed for user alice');
  });

  it('sanitizeForLog handles a 64 KB boundary-free string without catastrophic backtracking', () => {
    const input = 'ab.'.repeat(Math.ceil((64 * 1024) / 3)).slice(0, 64 * 1024);
    const started = performance.now();
    const out = sanitizeForLog(input);
    const elapsed = performance.now() - started;
    expect(out).toBe(input);
    expect(elapsed).toBeLessThan(5000);
  });

  it('sanitizeForLog drops Cookie, Set-Cookie, and Proxy-Authorization headers', () => {
    const out = JSON.stringify(
      sanitizeForLog({
        headers: {
          Cookie: 'auth_token=INERT_COOKIE_AUTH_VAL_11; ct0=INERT_CT0',
          'Set-Cookie': 'session=INERT_SET_COOKIE; HttpOnly',
          'Proxy-Authorization': 'Digest username="demoUser", response="INERT_PROXY_DIGEST_44"',
        },
      }),
    );
    expect(out).not.toContain('INERT_COOKIE_AUTH_VAL_11');
    expect(out).not.toContain('INERT_SET_COOKIE');
    expect(out).not.toContain('INERT_PROXY_DIGEST_44');
  });
});
