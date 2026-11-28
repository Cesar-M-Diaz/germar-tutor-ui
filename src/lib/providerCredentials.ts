import type { Database as DatabaseType } from 'better-sqlite3';
import { DEFAULT_USER_ID, isOwnerUser } from './auth/user';
import { decryptSecret, encryptSecret } from './secrets';
import { getProviderConfig } from './providers';
import type { KeySource, ProviderCredentialSummary } from '../types/provider';

/** Pista visible de una key: "…" + últimos 4 caracteres. Es lo único que se muestra en la UI. */
export function keyHintOf(apiKey: string): string {
  return `…${apiKey.slice(-4)}`;
}

/**
 * Servicios no LLM cuya key se gestiona desde Ajustes. Guardan su key en la misma tabla
 * cifrada `provider_credentials` que los proveedores; `envVar` es la variable de respaldo.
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

/** Id válido para guardar una key: un proveedor de providers.config.json o un servicio del catálogo. */
function isKnownCredentialId(id: string): boolean {
  return getProviderConfig(id) !== null || getServiceDefinition(id) !== null;
}

function assertKnownCredentialId(id: string): void {
  if (!isKnownCredentialId(id)) {
    throw new Error(`Proveedor desconocido: ${id}`);
  }
}

function errorMessageOf(err: unknown): string {
  return err instanceof Error ? err.message : 'error desconocido';
}

/** Guarda (o reemplaza) la key de un proveedor o servicio para el usuario, cifrada en reposo. */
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

/** Key guardada del usuario para un proveedor o servicio, descifrada; null si no hay o el id no existe. */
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

/** Borra la key guardada del usuario. Devuelve true si había una. */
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

/** Metadatos de las keys guardadas del usuario (proveedores y servicios). Nunca incluye el secreto. */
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
 * Key efectiva de un servicio y de dónde sale: la guardada por el usuario (BD) gana sobre
 * la variable de entorno. Las variables de entorno del servidor SOLO aplican al propietario
 * (`default`), para que otros usuarios nunca gasten los créditos del servidor.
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
    console.error(`[credentials] no se pudo leer la key guardada de ${service.id}: ${errorMessageOf(err)}`);
  }
  if (!isOwnerUser(userId)) return null;
  const fromEnv = process.env[service.envVar]?.trim();
  return fromEnv ? { apiKey: fromEnv, source: 'env' } : null;
}

/** Key efectiva de un servicio (BD del usuario; entorno solo para el propietario), o null. */
export function getServiceKey(
  db: DatabaseType,
  serviceId: string,
  userId: string = DEFAULT_USER_ID,
): string | null {
  return resolveServiceKey(db, serviceId, userId)?.apiKey ?? null;
}
