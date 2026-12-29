import crypto from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const MAX_KEY_CACHE_SIZE = 16;

const keyBufferCache = new Map<string, Buffer>();

function resolveKeyBuffer(key: string): Buffer {
  const cached = keyBufferCache.get(key);
  if (cached) {
    return cached;
  }

  const keyBuffer = Buffer.from(key, 'hex');
  if (keyBuffer.length !== 32) {
    throw new Error(
      `Invalid encryption key: expected 32 bytes (64 hex chars), got ${keyBuffer.length} bytes`,
    );
  }

  if (keyBufferCache.size >= MAX_KEY_CACHE_SIZE) {
    const oldestKey = keyBufferCache.keys().next().value;
    if (oldestKey !== undefined) {
      keyBufferCache.delete(oldestKey);
    }
  }
  keyBufferCache.set(key, keyBuffer);
  return keyBuffer;
}

export function clearKeyBufferCache(): void {
  keyBufferCache.clear();
}

export function encrypt(plaintext: string, key: string): string {
  const keyBuffer = resolveKeyBuffer(key);
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, keyBuffer, iv);

  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);

  const authTag = cipher.getAuthTag();

  return [iv.toString('base64'), encrypted.toString('base64'), authTag.toString('base64')].join(
    ':',
  );
}

export function decrypt(encryptedStr: string, key: string): string {
  const parts = encryptedStr.split(':');
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted string format');
  }

  const [ivB64, ciphertextB64, authTagB64] = parts;
  const keyBuffer = resolveKeyBuffer(key);
  const iv = Buffer.from(ivB64, 'base64');
  const ciphertext = Buffer.from(ciphertextB64, 'base64');
  const authTag = Buffer.from(authTagB64, 'base64');

  const decipher = crypto.createDecipheriv(ALGORITHM, keyBuffer, iv);
  decipher.setAuthTag(authTag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

  return decrypted.toString('utf8');
}

export function maskSecret(secret: string | null | undefined): string {
  if (!secret || typeof secret !== 'string') return '';
  if (secret.length <= 4) return '****';
  return '***' + secret.slice(-4);
}
