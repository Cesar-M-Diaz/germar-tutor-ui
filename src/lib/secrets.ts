import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { isProduction } from './auth/config';

/**
 * Encryption at rest of secrets (provider API keys) with AES-256-GCM.
 *
 * Format: `v1:` + base64url(iv(12) | authTag(16) | ciphertext), with a random IV
 * per encryption. The key comes from the SECRETS_KEY variable, which is read on each call:
 * - base64 that decodes to 32 bytes → that key as is;
 * - any other text → SHA-256 of the text.
 * Without SECRETS_KEY: production throws an error; in development a fixed
 * (insecure) key is used and a warning is logged once.
 */

const FORMAT_PREFIX = 'v1:';
const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const DEV_FALLBACK_SEED = 'germar-tutor:dev-only-secrets-key';

let warnedDevFallback = false;

function deriveKey(secret: string): Buffer {
  const decoded = Buffer.from(secret, 'base64');
  // Buffer.from ignores invalid characters: the base64 must be canonical.
  const canonical = decoded.toString('base64').replace(/=+$/, '') === secret.replace(/=+$/, '');
  if (decoded.length === 32 && canonical) return decoded;
  return createHash('sha256').update(secret, 'utf8').digest();
}

function getKey(): Buffer {
  const configured = process.env.SECRETS_KEY?.trim();
  if (configured) return deriveKey(configured);
  // The build flag or NODE_ENV: a production build without NODE_ENV must not fall back to the dev key.
  if (isProduction()) {
    throw new Error('SECRETS_KEY no está configurada');
  }
  if (!warnedDevFallback) {
    warnedDevFallback = true;
    console.warn(
      '[secrets] SECRETS_KEY is not set: an insecure development key is used. Set SECRETS_KEY before deploying.',
    );
  }
  return deriveKey(DEV_FALLBACK_SEED);
}

export function encryptSecret(plain: string): string {
  const key = getKey();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return FORMAT_PREFIX + Buffer.concat([iv, tag, ciphertext]).toString('base64url');
}

/**
 * Decrypts a value from `encryptSecret`. Throws an Error with a generic message if the
 * format is unknown, the data was altered or the key does not match; it never
 * includes the ciphertext or the key in the message.
 */
export function decryptSecret(encrypted: string): string {
  // A missing SECRETS_KEY in production propagates as is: it is a configuration error.
  const key = getKey();
  if (!encrypted.startsWith(FORMAT_PREFIX)) {
    throw new Error('Formato de secreto no reconocido');
  }
  const payload = Buffer.from(encrypted.slice(FORMAT_PREFIX.length), 'base64url');
  if (payload.length < IV_BYTES + TAG_BYTES) {
    throw new Error('Secreto cifrado malformado');
  }
  const iv = payload.subarray(0, IV_BYTES);
  const tag = payload.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
  const ciphertext = payload.subarray(IV_BYTES + TAG_BYTES);
  try {
    const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('No se pudo descifrar el secreto: clave incorrecta o datos alterados');
  }
}
