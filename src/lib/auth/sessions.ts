/**
 * Sign-in sessions (auth_sessions table). The cookie carries a random token;
 * the database stores only its sha256, so a database dump is useless for
 * impersonating anyone.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Database as DatabaseType } from 'better-sqlite3';
import { authCookieAttributes } from './config';

export const SESSION_COOKIE = 'germar_session';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Lifetime of a session; also that of its cookie. */
export const SESSION_TTL_MS = 30 * DAY_MS;
export const SESSION_MAX_AGE_SECONDS = SESSION_TTL_MS / 1000;
/** Sliding renewal: if less than this remains, the session lasts 30 days again. */
export const RENEW_BELOW_MS = 15 * DAY_MS;

/** 32 bytes in base64url, unpadded: 43 characters. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** Who signed in. `sub` is the identity provider's subject (null for sessions created before migration v7). */
export interface SessionUser {
  email: string;
  name: string | null;
  picture: string | null;
  sub: string | null;
}

export interface NewSessionUser {
  email: string;
  name?: string | null;
  picture?: string | null;
  sub?: string | null;
}

export interface ValidSession {
  user: SessionUser;
  /** true if the session was extended: the cookie must be sent again with the new expiry. */
  renewed: boolean;
}

interface SessionRow {
  email: string;
  name: string | null;
  picture: string | null;
  sub: string | null;
  expires_at: number;
}

/** Id stored in the table: the token's sha256 in hex. */
export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Creates a session and returns the token for the cookie (the only place it exists in plain text). */
export function createSession(db: DatabaseType, user: NewSessionUser, now: number = Date.now()): string {
  deleteExpiredSessions(db, now);
  const token = randomBytes(32).toString('base64url');
  db.prepare(
    'INSERT INTO auth_sessions (id, email, name, picture, sub, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(
    hashSessionToken(token),
    user.email,
    user.name ?? null,
    user.picture ?? null,
    user.sub ?? null,
    now,
    now + SESSION_TTL_MS,
  );
  return token;
}

/** User of a valid session, or null (token missing, malformed, unknown or expired). */
export function validateSession(
  db: DatabaseType,
  token: string | null | undefined,
  now: number = Date.now(),
): ValidSession | null {
  if (!token || !TOKEN_PATTERN.test(token)) return null;
  const id = hashSessionToken(token);
  const row = db
    .prepare('SELECT email, name, picture, sub, expires_at FROM auth_sessions WHERE id = ?')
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
  return {
    user: { email: row.email, name: row.name, picture: row.picture, sub: row.sub },
    renewed,
  };
}

/** Ends a session (logout). An unknown or missing token does nothing. */
export function invalidateSession(db: DatabaseType, token: string | null | undefined): void {
  if (!token) return;
  db.prepare('DELETE FROM auth_sessions WHERE id = ?').run(hashSessionToken(token));
}

/** Deletes expired sessions and returns how many. */
export function deleteExpiredSessions(db: DatabaseType, now: number = Date.now()): number {
  return db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(now).changes;
}

/** Session cookie options when creating or renewing it. */
export function sessionCookieOptions(appUrl: string | undefined) {
  return { ...authCookieAttributes(appUrl), maxAge: SESSION_MAX_AGE_SECONDS };
}
