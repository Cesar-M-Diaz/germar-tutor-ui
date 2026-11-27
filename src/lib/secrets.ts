import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

/**
 * Cifrado en reposo de secretos (API keys de proveedores) con AES-256-GCM.
 *
 * Formato: `v1:` + base64url(iv(12) | authTag(16) | ciphertext), con IV aleatorio
 * por cifrado. La clave sale de la variable SECRETS_KEY, que se lee en cada llamada:
 * - base64 que decodifica a 32 bytes → esa clave tal cual;
 * - cualquier otro texto → SHA-256 del texto.
 * Sin SECRETS_KEY: en producción se lanza error; en desarrollo se usa una clave
 * fija (insegura) y se avisa una sola vez.
 */

const FORMAT_PREFIX = 'v1:';
const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const DEV_FALLBACK_SEED = 'germar-tutor:dev-only-secrets-key';

let warnedDevFallback = false;

function deriveKey(secret: string): Buffer {
  const decoded = Buffer.from(secret, 'base64');
  // Buffer.from ignora caracteres inválidos: se exige que la base64 sea canónica.
  const canonical = decoded.toString('base64').replace(/=+$/, '') === secret.replace(/=+$/, '');
  if (decoded.length === 32 && canonical) return decoded;
  return createHash('sha256').update(secret, 'utf8').digest();
}

function getKey(): Buffer {
  const configured = process.env.SECRETS_KEY?.trim();
  if (configured) return deriveKey(configured);
  if (process.env.NODE_ENV === 'production') {
    throw new Error('SECRETS_KEY no está configurada');
  }
  if (!warnedDevFallback) {
    warnedDevFallback = true;
    console.warn(
      '[secrets] SECRETS_KEY no está configurada: se usa una clave de desarrollo insegura. Define SECRETS_KEY antes de desplegar.',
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
 * Descifra un valor de `encryptSecret`. Lanza Error con un mensaje genérico si el
 * formato es desconocido, el dato fue alterado o la clave no coincide; nunca
 * incluye el ciphertext ni la clave en el mensaje.
 */
export function decryptSecret(encrypted: string): string {
  // Un SECRETS_KEY ausente en producción se propaga tal cual: es un error de configuración.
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
