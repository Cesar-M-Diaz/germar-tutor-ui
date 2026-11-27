import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { encryptSecret, decryptSecret } from '../../src/lib/secrets';

const ORIGINAL_ENV = { ...process.env };
const PLAIN = 'sk-opencode-test-0123456789abcdef';

/** Descifra con una clave dada, sin pasar por el módulo: fija el formato y la derivación de la clave. */
function decryptWithKey(encrypted: string, key: Buffer): string {
  const payload = Buffer.from(encrypted.slice('v1:'.length), 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', key, payload.subarray(0, 12), { authTagLength: 16 });
  decipher.setAuthTag(payload.subarray(12, 28));
  return Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString('utf8');
}

beforeEach(() => {
  process.env.NODE_ENV = 'test';
  process.env.SECRETS_KEY = 'test-secrets-key-for-unit-tests';
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  vi.restoreAllMocks();
});

describe('encryptSecret / decryptSecret', () => {
  it('round-trips a plaintext', () => {
    expect(decryptSecret(encryptSecret(PLAIN))).toBe(PLAIN);
  });

  it('produces a v1-prefixed base64url payload that does not contain the plaintext', () => {
    const encrypted = encryptSecret(PLAIN);
    expect(encrypted.startsWith('v1:')).toBe(true);
    expect(encrypted).toMatch(/^v1:[A-Za-z0-9_-]+$/);
    expect(encrypted).not.toContain(PLAIN);
  });

  it('uses a fresh random IV on every call, so equal plaintexts encrypt differently', () => {
    const a = encryptSecret(PLAIN);
    const b = encryptSecret(PLAIN);
    expect(a).not.toBe(b);
    // El IV ocupa los primeros 12 bytes del payload.
    const ivOf = (enc: string) => Buffer.from(enc.slice(3), 'base64url').subarray(0, 12).toString('hex');
    expect(ivOf(a)).not.toBe(ivOf(b));
    expect(decryptSecret(a)).toBe(PLAIN);
    expect(decryptSecret(b)).toBe(PLAIN);
  });

  it('throws when the ciphertext is tampered with', () => {
    const raw = Buffer.from(encryptSecret(PLAIN).slice(3), 'base64url');
    raw[raw.length - 1] ^= 0x01;
    expect(() => decryptSecret(`v1:${raw.toString('base64url')}`)).toThrow(/descifrar/);
  });

  it('throws when the IV or the auth tag is tampered with', () => {
    for (const offset of [0, 13]) {
      const raw = Buffer.from(encryptSecret(PLAIN).slice(3), 'base64url');
      raw[offset] ^= 0x80;
      expect(() => decryptSecret(`v1:${raw.toString('base64url')}`)).toThrow(/descifrar/);
    }
  });

  it('throws when decrypting with a different key', () => {
    const encrypted = encryptSecret(PLAIN);
    process.env.SECRETS_KEY = 'another-secrets-key-entirely';
    expect(() => decryptSecret(encrypted)).toThrow(/descifrar/);
  });

  it('does not leak the key or the ciphertext in the decrypt error', () => {
    const encrypted = encryptSecret(PLAIN);
    process.env.SECRETS_KEY = 'another-secrets-key-entirely';
    try {
      decryptSecret(encrypted);
      expect.unreachable('decryptSecret should have thrown');
    } catch (err) {
      const message = (err as Error).message;
      expect(message).not.toContain('another-secrets-key-entirely');
      expect(message).not.toContain(encrypted);
      expect(message).not.toContain(PLAIN);
    }
  });

  it('rejects values without the v1 prefix', () => {
    expect(() => decryptSecret('v2:AAAA')).toThrow(/formato/i);
    expect(() => decryptSecret('no-prefix-at-all')).toThrow(/formato/i);
  });

  it('rejects truncated payloads', () => {
    expect(() => decryptSecret('v1:AAAA')).toThrow(/malformado/);
  });

  it('uses a 32-byte base64 SECRETS_KEY as the raw AES key', () => {
    const rawKey = randomBytes(32);
    process.env.SECRETS_KEY = rawKey.toString('base64');
    const encrypted = encryptSecret(PLAIN);
    expect(decryptWithKey(encrypted, rawKey)).toBe(PLAIN);
  });

  it('derives the key with SHA-256 when SECRETS_KEY is any other string', () => {
    const passphrase = 'una frase secreta cualquiera';
    process.env.SECRETS_KEY = passphrase;
    const encrypted = encryptSecret(PLAIN);
    const derived = createHash('sha256').update(passphrase, 'utf8').digest();
    expect(decryptWithKey(encrypted, derived)).toBe(PLAIN);
  });

  it('treats a base64 string that does not decode to 32 bytes as a passphrase', () => {
    const shortB64 = randomBytes(16).toString('base64');
    process.env.SECRETS_KEY = shortB64;
    const encrypted = encryptSecret(PLAIN);
    const derived = createHash('sha256').update(shortB64, 'utf8').digest();
    expect(decryptWithKey(encrypted, derived)).toBe(PLAIN);
  });

  it('ignores surrounding whitespace in SECRETS_KEY', () => {
    process.env.SECRETS_KEY = '  test-secrets-key-for-unit-tests\n';
    const encrypted = encryptSecret(PLAIN);
    process.env.SECRETS_KEY = 'test-secrets-key-for-unit-tests';
    expect(decryptSecret(encrypted)).toBe(PLAIN);
  });

  it('throws in production when SECRETS_KEY is missing, for encrypt and decrypt', () => {
    const encrypted = encryptSecret(PLAIN);
    process.env.NODE_ENV = 'production';
    delete process.env.SECRETS_KEY;

    expect(() => encryptSecret(PLAIN)).toThrow('SECRETS_KEY no está configurada');
    expect(() => decryptSecret(encrypted)).toThrow('SECRETS_KEY no está configurada');
  });

  it('treats an empty SECRETS_KEY as missing in production', () => {
    process.env.NODE_ENV = 'production';
    process.env.SECRETS_KEY = '   ';
    expect(() => encryptSecret(PLAIN)).toThrow('SECRETS_KEY no está configurada');
  });

  it('falls back to a development key outside production and warns only once', async () => {
    vi.resetModules();
    const { encryptSecret: encryptFresh, decryptSecret: decryptFresh } = await import(
      '../../src/lib/secrets'
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    delete process.env.SECRETS_KEY;
    process.env.NODE_ENV = 'development';

    const first = encryptFresh(PLAIN);
    const second = encryptFresh(PLAIN);

    expect(decryptFresh(first)).toBe(PLAIN);
    expect(decryptFresh(second)).toBe(PLAIN);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('SECRETS_KEY');
  });
});
