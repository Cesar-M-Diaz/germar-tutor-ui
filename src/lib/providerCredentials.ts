import type { Database as DatabaseType } from 'better-sqlite3';
import { decryptSecret, encryptSecret } from './secrets';
import { getProviderConfig } from './providers';
import type { ProviderCredentialSummary } from '../types/provider';

/** Pista visible de una key: "…" + últimos 4 caracteres. Es lo único que se muestra en la UI. */
export function keyHintOf(apiKey: string): string {
  return `…${apiKey.slice(-4)}`;
}

function assertKnownProvider(providerId: string): void {
  if (!getProviderConfig(providerId)) {
    throw new Error(`Proveedor desconocido: ${providerId}`);
  }
}

/** Guarda (o reemplaza) la key de un proveedor, cifrada en reposo. */
export function setProviderKey(db: DatabaseType, providerId: string, apiKey: string): void {
  assertKnownProvider(providerId);
  if (apiKey.length === 0) {
    throw new Error('La API key no puede estar vacía');
  }
  const now = Date.now();
  db.prepare(
    `INSERT INTO provider_credentials (provider_id, api_key_enc, key_hint, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(provider_id) DO UPDATE SET
       api_key_enc = excluded.api_key_enc,
       key_hint = excluded.key_hint,
       updated_at = excluded.updated_at`,
  ).run(providerId, encryptSecret(apiKey), keyHintOf(apiKey), now, now);
}

/** Key guardada del proveedor descifrada, o null si no hay (o el id no existe). */
export function getProviderKey(db: DatabaseType, providerId: string): string | null {
  if (!getProviderConfig(providerId)) return null;
  const row = db
    .prepare('SELECT api_key_enc FROM provider_credentials WHERE provider_id = ?')
    .get(providerId) as { api_key_enc: string } | undefined;
  return row ? decryptSecret(row.api_key_enc) : null;
}

/** Borra la key guardada. Devuelve true si había una. */
export function deleteProviderKey(db: DatabaseType, providerId: string): boolean {
  assertKnownProvider(providerId);
  const result = db.prepare('DELETE FROM provider_credentials WHERE provider_id = ?').run(providerId);
  return result.changes > 0;
}

/** Metadatos de las keys guardadas. Nunca incluye el secreto. */
export function listProviderCredentials(db: DatabaseType): ProviderCredentialSummary[] {
  return db
    .prepare('SELECT provider_id, key_hint, updated_at FROM provider_credentials ORDER BY provider_id')
    .all() as ProviderCredentialSummary[];
}
