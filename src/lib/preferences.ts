/**
 * Preferencias del usuario (idioma base) y resolución del idioma de una petición.
 *
 * El idioma base ('es' | 'en') decide en qué idioma se muestra la interfaz, en qué
 * idioma se redacta el texto de referencia de las sesiones (el alemán siempre es el
 * idioma que se estudia) y en qué idioma responde el tutor.
 *
 * Se guarda por usuario en `app_settings` (clave 'preferences') y, para que /login
 * (sin sesión) también recuerde la elección, en la cookie `germar_lang`. Sin fila
 * ni cookie, el valor por defecto es 'es' (compatibilidad con toda la app existente).
 */
import type { Database as DatabaseType } from 'better-sqlite3';
import { isRecord } from './api';
import { getAppUrl, isSecureCookies } from './auth/config';
import { DEFAULT_USER_ID } from './auth/user';

export const BASE_LANGUAGES = ['es', 'en'] as const;
export type BaseLanguage = (typeof BASE_LANGUAGES)[number];

/** Cookie de idioma: legible por el cliente (también fija el idioma en /login). */
export const LANG_COOKIE = 'germar_lang';
/** Un año, en segundos (contrato de maxAge de cookies). */
export const LANG_COOKIE_MAX_AGE = 31_536_000;

export interface UserPreferences {
  baseLanguage: BaseLanguage;
}

export const DEFAULT_USER_PREFERENCES: UserPreferences = { baseLanguage: 'es' };

/** Clave de `app_settings` donde vive el JSON de preferencias. */
const PREFERENCES_KEY = 'preferences';

/** Valor de baseLanguage inválido: la API responde 400 y no escribe nada. */
export class PreferenceValidationError extends Error {
  readonly field = 'baseLanguage';

  constructor(message: string) {
    super(message);
    this.name = 'PreferenceValidationError';
  }
}

/**
 * Normaliza un valor a BaseLanguage ('es' | 'en'), aceptando mayúsculas y espacios.
 * Cualquier otra cosa (incluidos objetos y números) devuelve null.
 */
export function parseBaseLanguage(value: unknown): BaseLanguage | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return (BASE_LANGUAGES as readonly string[]).includes(normalized)
    ? (normalized as BaseLanguage)
    : null;
}

/** Fila guardada del usuario, o null si no hay ninguna (distinto de "hay fila con defaults"). */
function readStoredPreferences(db: DatabaseType, userId: string): UserPreferences | null {
  const row = db
    .prepare('SELECT value FROM app_settings WHERE user_id = ? AND key = ?')
    .get(userId, PREFERENCES_KEY) as { value: string } | undefined;
  if (!row) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    // JSON corrupto: se mantiene el comportamiento histórico (español) sin romper nada.
    return { ...DEFAULT_USER_PREFERENCES };
  }
  if (!isRecord(parsed)) return { ...DEFAULT_USER_PREFERENCES };
  return {
    baseLanguage: parseBaseLanguage(parsed.baseLanguage) ?? DEFAULT_USER_PREFERENCES.baseLanguage,
  };
}

/** Preferencias del usuario (por defecto, 'es'). Tolerante a JSON ausente o corrupto. */
export function getUserPreferences(
  db: DatabaseType,
  userId: string = DEFAULT_USER_ID,
): UserPreferences {
  return readStoredPreferences(db, userId) ?? { ...DEFAULT_USER_PREFERENCES };
}

/**
 * Guarda (upsert) las preferencias del usuario. Solo se valida y cambia `baseLanguage`;
 * un valor inválido lanza PreferenceValidationError sin escribir nada.
 */
export function saveUserPreferences(
  db: DatabaseType,
  userId: string = DEFAULT_USER_ID,
  patch: { baseLanguage?: unknown } = {},
): UserPreferences {
  const current = getUserPreferences(db, userId);
  let baseLanguage = current.baseLanguage;
  if (patch.baseLanguage !== undefined) {
    const parsed = parseBaseLanguage(patch.baseLanguage);
    if (!parsed) {
      throw new PreferenceValidationError(
        `baseLanguage must be one of ${BASE_LANGUAGES.join(', ')}`,
      );
    }
    baseLanguage = parsed;
  }

  const next: UserPreferences = { baseLanguage };
  db.prepare(`
    INSERT INTO app_settings (user_id, key, value) VALUES (?, ?, ?)
    ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value
  `).run(userId, PREFERENCES_KEY, JSON.stringify(next));
  return next;
}

/** Lo mínimo de `cookies` de Astro que necesita resolveRequestLanguage (facilita los tests). */
export interface CookieReader {
  get(name: string): { value: string } | undefined;
}

export interface ResolveLanguageOptions {
  cookies?: CookieReader;
  db?: DatabaseType;
  userId?: string | null;
  isAuthenticated?: boolean;
}

/**
 * Idioma efectivo de una petición: preferencias guardadas del usuario autenticado →
 * cookie `germar_lang` → 'es'. Sin sesión nunca se toca la base de datos.
 */
export function resolveRequestLanguage(options: ResolveLanguageOptions = {}): BaseLanguage {
  const { cookies, db, userId, isAuthenticated } = options;

  if (isAuthenticated && db && userId) {
    try {
      const stored = readStoredPreferences(db, userId);
      if (stored) return stored.baseLanguage;
    } catch (err) {
      // Una BD no disponible no debe tumbar la página: se cae a la cookie.
      console.error('[preferences] no se pudieron leer las preferencias:', err);
    }
  }

  return parseBaseLanguage(cookies?.get(LANG_COOKIE)?.value) ?? DEFAULT_USER_PREFERENCES.baseLanguage;
}

/**
 * Atributos de la cookie de idioma: legible desde JS (httpOnly false), SameSite=Lax,
 * un año y Secure solo cuando la app se sirve por https (o en producción).
 */
export function languageCookieAttributes(appUrl: string | undefined = getAppUrl()) {
  return {
    sameSite: 'lax' as const,
    path: '/' as const,
    maxAge: LANG_COOKIE_MAX_AGE,
    httpOnly: false as const,
    secure: isSecureCookies(appUrl),
  };
}
