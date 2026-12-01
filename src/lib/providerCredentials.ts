import type { Database as DatabaseType } from 'better-sqlite3';
import { DEFAULT_USER_ID, isOwnerUser } from './auth/user';
import { decryptSecret, encryptSecret } from './secrets';
import { getProviderConfig } from './providers';
import type { KeySource, ProviderCredentialSummary } from '../types/provider';

/** Visible hint of a key: "…" + last 4 characters. It is the only part shown in the UI. */
export function keyHintOf(apiKey: string): string {
  return `…${apiKey.slice(-4)}`;
}

/**
 * Non-LLM services whose key is managed from Settings. They store their key in the same
 * encrypted `provider_credentials` table as the providers; `envVar` is the fallback variable.
 */
export interface ServiceDefinition {
  id: string;
  name: string;
  description: string;
  envVar: string;
}

export const SERVICE_CATALOG: readonly ServiceDefinition[] = [
  {
    id: 'tavily',
    name: 'Tavily',
    description: 'Búsqueda web de noticias para la generación',
    envVar: 'TAVILY_API_KEY',
  },
];

export function getServiceDefinition(serviceId: string): ServiceDefinition | null {
  return SERVICE_CATALOG.find((service) => service.id === serviceId) ?? null;
}

/** Valid id for saving a key: a provider from providers.config.json or a service from the catalog. */
function isKnownCredentialId(id: string): boolean {
  return getProviderConfig(id) !== null || getServiceDefinition(id) !== null;
}

function assertKnownCredentialId(id: string): void {
  if (!isKnownCredentialId(id)) {
    throw new Error(`Proveedor desconocido: ${id}`);
  }
}

function errorMessageOf(err: unknown): string {
  return err instanceof Error ? err.message : 'unknown error';
}

/** Saves (or replaces) a provider's or service's key for the user, encrypted at rest. */
export function setProviderKey(
  db: DatabaseType,
  providerId: string,
  apiKey: string,
  userId: string = DEFAULT_USER_ID,
): void {
  assertKnownCredentialId(providerId);
  if (apiKey.length === 0) {
    throw new Error('La API key no puede estar vacía');
  }
  const now = Date.now();
  db.prepare(
    `INSERT INTO provider_credentials (user_id, provider_id, api_key_enc, key_hint, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, provider_id) DO UPDATE SET
       api_key_enc = excluded.api_key_enc,
       key_hint = excluded.key_hint,
       updated_at = excluded.updated_at`,
  ).run(userId, providerId, encryptSecret(apiKey), keyHintOf(apiKey), now, now);
}

/** The user's saved key for a provider or service, decrypted; null if there is none or the id does not exist. */
export function getProviderKey(
  db: DatabaseType,
  providerId: string,
  userId: string = DEFAULT_USER_ID,
): string | null {
  if (!isKnownCredentialId(providerId)) return null;
  const row = db
    .prepare('SELECT api_key_enc FROM provider_credentials WHERE user_id = ? AND provider_id = ?')
    .get(userId, providerId) as { api_key_enc: string } | undefined;
  return row ? decryptSecret(row.api_key_enc) : null;
}

/** Deletes the user's saved key. Returns true if there was one. */
export function deleteProviderKey(
  db: DatabaseType,
  providerId: string,
  userId: string = DEFAULT_USER_ID,
): boolean {
  assertKnownCredentialId(providerId);
  const result = db
    .prepare('DELETE FROM provider_credentials WHERE user_id = ? AND provider_id = ?')
    .run(userId, providerId);
  return result.changes > 0;
}

/** Metadata of the user's saved keys (providers and services). Never includes the secret. */
export function listProviderCredentials(
  db: DatabaseType,
  userId: string = DEFAULT_USER_ID,
): ProviderCredentialSummary[] {
  return db
    .prepare(
      'SELECT provider_id, key_hint, updated_at FROM provider_credentials WHERE user_id = ? ORDER BY provider_id',
    )
    .all(userId) as ProviderCredentialSummary[];
}

/**
 * Effective key of a service and where it comes from: the key saved by the user (DB) takes precedence over
 * the environment variable. Server environment variables apply ONLY to the owner
 * (`default`), so other users never spend the server's credits.
 */
export function resolveServiceKey(
  db: DatabaseType,
  serviceId: string,
  userId: string = DEFAULT_USER_ID,
): { apiKey: string; source: KeySource } | null {
  const service = getServiceDefinition(serviceId);
  if (!service) return null;
  try {
    const stored = getProviderKey(db, service.id, userId);
    if (stored) return { apiKey: stored, source: 'db' };
  } catch (err) {
    console.error(`[credentials] could not read the saved key for ${service.id}: ${errorMessageOf(err)}`);
  }
  if (!isOwnerUser(userId)) return null;
  const fromEnv = process.env[service.envVar]?.trim();
  return fromEnv ? { apiKey: fromEnv, source: 'env' } : null;
}

/** Effective key of a service (the user's DB; environment only for the owner), or null. */
export function getServiceKey(
  db: DatabaseType,
  serviceId: string,
  userId: string = DEFAULT_USER_ID,
): string | null {
  return resolveServiceKey(db, serviceId, userId)?.apiKey ?? null;
}
