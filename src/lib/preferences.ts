/**
 * User preferences (base language) and resolution of a request's language.
 *
 * The base language ('es' | 'en') decides the language the UI is shown in, the language
 * the sessions' reference text is written in (German is always the
 * language being studied), and the language the tutor replies in.
 *
 * It is stored per user in `app_settings` (key 'preferences') and, so that /login
 * (no session) also remembers the choice, in the `germar_lang` cookie. Without a row
 * or cookie, the default is 'es' (compatibility with the whole existing app).
 */
import type { Database as DatabaseType } from 'better-sqlite3';
import { isRecord } from './api';
import { getAppUrl, isSecureCookies } from './auth/config';
import { DEFAULT_USER_ID } from './auth/user';
import { logError } from './logSafe';

export const BASE_LANGUAGES = ['es', 'en'] as const;
export type BaseLanguage = (typeof BASE_LANGUAGES)[number];

/** Language cookie: readable by the client (it also sets the language on /login). */
export const LANG_COOKIE = 'germar_lang';
/** One year, in seconds (cookie maxAge contract). */
export const LANG_COOKIE_MAX_AGE = 31_536_000;

export interface UserPreferences {
  baseLanguage: BaseLanguage;
}

export const DEFAULT_USER_PREFERENCES: UserPreferences = { baseLanguage: 'es' };

/** `app_settings` key where the preferences JSON lives. */
const PREFERENCES_KEY = 'preferences';

/** Invalid baseLanguage value: the API responds 400 and writes nothing. */
export class PreferenceValidationError extends Error {
  readonly field = 'baseLanguage';

  constructor(message: string) {
    super(message);
    this.name = 'PreferenceValidationError';
  }
}

/**
 * Normalizes a value to BaseLanguage ('es' | 'en'), accepting uppercase and surrounding spaces.
 * Anything else (including objects and numbers) returns null.
 */
export function parseBaseLanguage(value: unknown): BaseLanguage | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return (BASE_LANGUAGES as readonly string[]).includes(normalized)
    ? (normalized as BaseLanguage)
    : null;
}

/** The user's saved row, or null if there is none (different from "there is a row with defaults"). */
function readStoredPreferences(db: DatabaseType, userId: string): UserPreferences | null {
  const row = db
    .prepare('SELECT value FROM app_settings WHERE user_id = ? AND key = ?')
    .get(userId, PREFERENCES_KEY) as { value: string } | undefined;
  if (!row) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(row.value);
  } catch {
    // Corrupt JSON: keeps the historical behaviour (Spanish) without breaking anything.
    return { ...DEFAULT_USER_PREFERENCES };
  }
  if (!isRecord(parsed)) return { ...DEFAULT_USER_PREFERENCES };
  return {
    baseLanguage: parseBaseLanguage(parsed.baseLanguage) ?? DEFAULT_USER_PREFERENCES.baseLanguage,
  };
}

/** User preferences (default 'es'). Tolerates missing or corrupt JSON. */
export function getUserPreferences(
  db: DatabaseType,
  userId: string = DEFAULT_USER_ID,
): UserPreferences {
  return readStoredPreferences(db, userId) ?? { ...DEFAULT_USER_PREFERENCES };
}

/**
 * Saves (upserts) the user's preferences. Only `baseLanguage` is validated and changed;
 * an invalid value throws PreferenceValidationError without writing anything.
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

/** The minimum part of Astro's `cookies` that resolveRequestLanguage needs (eases testing). */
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
 * Effective language of a request: the saved preferences of the authenticated user →
 * `germar_lang` cookie → 'es'. Without a session the database is never touched.
 */
export function resolveRequestLanguage(options: ResolveLanguageOptions = {}): BaseLanguage {
  const { cookies, db, userId, isAuthenticated } = options;

  if (isAuthenticated && db && userId) {
    try {
      const stored = readStoredPreferences(db, userId);
      if (stored) return stored.baseLanguage;
    } catch (err) {
      // An unavailable DB must not take the page down: it falls back to the cookie.
      logError('[preferences] could not read the preferences', '', err);
    }
  }

  return parseBaseLanguage(cookies?.get(LANG_COOKIE)?.value) ?? DEFAULT_USER_PREFERENCES.baseLanguage;
}

/**
 * Language cookie attributes: readable from JS (httpOnly false), SameSite=Lax,
 * one year, and Secure only when the app is served over https (or in production).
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
