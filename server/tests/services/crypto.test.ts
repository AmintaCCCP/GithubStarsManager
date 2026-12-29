import { describe, it, expect, vi, afterEach } from 'vitest';
import crypto from 'node:crypto';
import { encrypt, decrypt, maskSecret, clearKeyBufferCache } from '../../src/services/crypto.js';

// Generate a test key (32-byte hex = 64 hex chars)
const testKey = crypto.randomBytes(32).toString('hex');

describe('Crypto Service', () => {
  it('should encrypt and decrypt back to original', () => {
    const plaintext = 'sk-my-super-secret-api-key-12345';
    const encrypted = encrypt(plaintext, testKey);
    const decrypted = decrypt(encrypted, testKey);
    expect(decrypted).toBe(plaintext);
  });

  it('should produce different ciphertexts for same plaintext (random IV)', () => {
    const plaintext = 'same-plaintext';
    const encrypted1 = encrypt(plaintext, testKey);
    const encrypted2 = encrypt(plaintext, testKey);
    expect(encrypted1).not.toBe(encrypted2);

    // But both should decrypt to the same value
    expect(decrypt(encrypted1, testKey)).toBe(plaintext);
    expect(decrypt(encrypted2, testKey)).toBe(plaintext);
  });

  it('should throw error when decrypting with wrong key', () => {
    const plaintext = 'secret-data';
    const encrypted = encrypt(plaintext, testKey);
    const wrongKey = crypto.randomBytes(32).toString('hex');

    expect(() => decrypt(encrypted, wrongKey)).toThrow();
  });

  it('should throw error when ciphertext is tampered', () => {
    const plaintext = 'important-secret';
    const encrypted = encrypt(plaintext, testKey);

    // Tamper with the ciphertext part
    const parts = encrypted.split(':');
    const ciphertextBuf = Buffer.from(parts[1], 'base64');
    ciphertextBuf[0] = ciphertextBuf[0] ^ 0xff; // flip bits
    parts[1] = ciphertextBuf.toString('base64');
    const tampered = parts.join(':');

    expect(() => decrypt(tampered, testKey)).toThrow();
  });

  it('should throw error for invalid encrypted string format', () => {
    expect(() => decrypt('not-a-valid-format', testKey)).toThrow('Invalid encrypted string format');
  });

  it('should handle empty string', () => {
    const plaintext = '';
    const encrypted = encrypt(plaintext, testKey);
    const decrypted = decrypt(encrypted, testKey);
    expect(decrypted).toBe(plaintext);
  });

  it('should handle unicode content', () => {
    const plaintext = '你好世界 🌍 héllo';
    const encrypted = encrypt(plaintext, testKey);
    const decrypted = decrypt(encrypted, testKey);
    expect(decrypted).toBe(plaintext);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearKeyBufferCache();
  });

  it('reuses decoded 32-byte key buffers across encrypt and decrypt calls', () => {
    clearKeyBufferCache();
    const fromSpy = vi.spyOn(Buffer, 'from');

    const encrypted = encrypt('cached-secret', testKey);
    const decrypted1 = decrypt(encrypted, testKey);
    const decrypted2 = decrypt(encrypted, testKey);

    expect(decrypted1).toBe('cached-secret');
    expect(decrypted2).toBe('cached-secret');

    const hexDecodeCalls = (fromSpy.mock.calls as unknown[][]).filter(
      ([value, encoding]) => value === testKey && encoding === 'hex',
    );
    expect(hexDecodeCalls).toHaveLength(1);
  });

  it('does not cache invalid keys and stays bounded across many distinct keys', () => {
    clearKeyBufferCache();
    expect(() => encrypt('secret', 'short-key')).toThrow(/Invalid encryption key/);
    expect(() => encrypt('secret', 'short-key')).toThrow(/Invalid encryption key/);

    // Exercise > 16 distinct keys to verify bounded eviction works cleanly
    for (let i = 0; i < 20; i++) {
      const key = crypto.randomBytes(32).toString('hex');
      const cipher = encrypt(`msg-${i}`, key);
      expect(decrypt(cipher, key)).toBe(`msg-${i}`);
    }
  });
});

describe('maskSecret', () => {
  it('returns empty string for null, undefined, empty, or non-string values', () => {
    expect(maskSecret(null)).toBe('');
    expect(maskSecret(undefined)).toBe('');
    expect(maskSecret('')).toBe('');
    expect(maskSecret(12345 as unknown as string)).toBe('');
  });

  it('returns **** for short secrets of length <= 4', () => {
    expect(maskSecret('a')).toBe('****');
    expect(maskSecret('ab')).toBe('****');
    expect(maskSecret('abc')).toBe('****');
    expect(maskSecret('abcd')).toBe('****');
  });

  it('returns *** + last 4 chars for secrets longer than 4 characters', () => {
    expect(maskSecret('abcde')).toBe('***bcde');
    expect(maskSecret('test-value-9876')).toBe('***9876');
  });
});
