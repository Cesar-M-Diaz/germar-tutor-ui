/**
 * Sesiones de inicio de sesión (tabla auth_sessions). La cookie lleva un token
 * aleatorio; la base guarda solo su sha256, así que un volcado de la base no sirve
 * para suplantar a nadie.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Database as DatabaseType } from 'better-sqlite3';
import { authCookieAttributes } from './config';

export const SESSION_COOKIE = 'germar_session';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Vida de una sesión; también la de su cookie. */
export const SESSION_TTL_MS = 30 * DAY_MS;
export const SESSION_MAX_AGE_SECONDS = SESSION_TTL_MS / 1000;
/** Renovación deslizante: si quedan menos de esto, la sesión vuelve a durar 30 días. */
export const RENEW_BELOW_MS = 15 * DAY_MS;

/** 32 bytes en base64url, sin relleno: 43 caracteres. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export interface SessionUser {
  email: string;
  name: string | null;
  picture: string | null;
}

export interface ValidSession {
  user: SessionUser;
  /** true si la sesión se extendió: la cookie debe reenviarse con la nueva caducidad. */
  renewed: boolean;
}

interface SessionRow {
  email: string;
  name: string | null;
  picture: string | null;
  expires_at: number;
}

/** Id que se guarda en la tabla: sha256 en hex del token. */
export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Crea una sesión y devuelve el token para la cookie (el único lugar donde vive en claro). */
export function createSession(
  db: DatabaseType,
  user: { email: string; name?: string | null; picture?: string | null },
  now: number = Date.now(),
): string {
  deleteExpiredSessions(db, now);
  const token = randomBytes(32).toString('base64url');
  db.prepare(
    'INSERT INTO auth_sessions (id, email, name, picture, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(hashSessionToken(token), user.email, user.name ?? null, user.picture ?? null, now, now + SESSION_TTL_MS);
  return token;
}

/** Usuario de una sesión válida, o null (token ausente, malformado, desconocido o caducado). */
export function validateSession(
  db: DatabaseType,
  token: string | null | undefined,
  now: number = Date.now(),
): ValidSession | null {
  if (!token || !TOKEN_PATTERN.test(token)) return null;
  const id = hashSessionToken(token);
  const row = db
    .prepare('SELECT email, name, picture, expires_at FROM auth_sessions WHERE id = ?')
    .get(id) as SessionRow | undefined;
  if (!row) return null;
  if (row.expires_at <= now) {
    db.prepare('DELETE FROM auth_sessions WHERE id = ?').run(id);
    return null;
  }
  const renewed = row.expires_at - now < RENEW_BELOW_MS;
  if (renewed) {
    db.prepare('UPDATE auth_sessions SET expires_at = ? WHERE id = ?').run(now + SESSION_TTL_MS, id);
  }
  return { user: { email: row.email, name: row.name, picture: row.picture }, renewed };
}

/** Cierra una sesión (logout). Un token desconocido o ausente no hace nada. */
export function invalidateSession(db: DatabaseType, token: string | null | undefined): void {
  if (!token) return;
  db.prepare('DELETE FROM auth_sessions WHERE id = ?').run(hashSessionToken(token));
}

/** Borra las sesiones caducadas y devuelve cuántas. */
export function deleteExpiredSessions(db: DatabaseType, now: number = Date.now()): number {
  return db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(now).changes;
}

/** Opciones de la cookie de sesión al crearla o renovarla. */
export function sessionCookieOptions(appUrl: string | undefined) {
  return { ...authCookieAttributes(appUrl), maxAge: SESSION_MAX_AGE_SECONDS };
}
