import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHash } from 'node:crypto';
import type { Database as DatabaseType } from 'better-sqlite3';
import { openDatabase } from '../../src/lib/database';
import {
  SESSION_COOKIE,
  SESSION_TTL_MS,
  createSession,
  deleteExpiredSessions,
  hashSessionToken,
  invalidateSession,
  sessionCookieOptions,
  validateSession,
} from '../../src/lib/auth/sessions';

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 10, 1); // 1 November 2026 (UTC)
const USER = { email: 'alumno@example.com', name: 'Alumno Ejemplo', picture: 'https://lh3.example.com/a.png' };

let db: DatabaseType;

beforeEach(() => {
  db = openDatabase(':memory:');
});

afterEach(() => {
  db.close();
  vi.unstubAllEnvs();
});

function countSessions(): number {
  return (db.prepare('SELECT COUNT(*) AS c FROM auth_sessions').get() as { c: number }).c;
}

describe('createSession', () => {
  it('returns a random 32-byte token encoded as base64url', () => {
    const token = createSession(db, USER, T0);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(createSession(db, USER, T0)).not.toBe(token);
  });

  it('stores only the sha256 of the token, never the token itself', () => {
    const token = createSession(db, USER, T0);
    const rows = db.prepare('SELECT * FROM auth_sessions').all() as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(createHash('sha256').update(token).digest('hex'));
    expect(rows[0].id).toBe(hashSessionToken(token));
    expect(rows[0].id).not.toBe(token);
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it('stores the user with a 30-day expiry', () => {
    createSession(db, USER, T0);
    expect(db.prepare('SELECT email, name, picture, created_at, expires_at FROM auth_sessions').get()).toEqual({
      email: USER.email,
      name: USER.name,
      picture: USER.picture,
      created_at: T0,
      expires_at: T0 + 30 * DAY,
    });
  });

  it('stores null name and picture when they are not provided', () => {
    createSession(db, { email: USER.email }, T0);
    expect(db.prepare('SELECT name, picture FROM auth_sessions').get()).toEqual({ name: null, picture: null });
  });

  it('stores the identity-provider subject, or null when it is not provided', () => {
    createSession(db, { ...USER, sub: 'google-oauth2|112233' }, T0);
    createSession(db, USER, T0);
    expect(db.prepare('SELECT sub FROM auth_sessions ORDER BY sub IS NULL, sub').all()).toEqual([
      { sub: 'google-oauth2|112233' },
      { sub: null },
    ]);
  });

  it('deletes expired sessions when it creates a new one', () => {
    createSession(db, USER, T0);
    createSession(db, USER, T0 + 31 * DAY);
    expect(countSessions()).toBe(1);
  });
});

describe('validateSession', () => {
  it('returns the user with renewed false for a fresh session', () => {
    const token = createSession(db, USER, T0);
    expect(validateSession(db, token, T0 + DAY)).toEqual({ user: { ...USER, sub: null }, renewed: false });
  });

  it('returns the subject the session was created with', () => {
    const token = createSession(db, { ...USER, sub: 'auth0|65a1' }, T0);
    expect(validateSession(db, token, T0 + DAY)).toEqual({ user: { ...USER, sub: 'auth0|65a1' }, renewed: false });
  });

  it('rejects missing, malformed and unknown tokens without throwing', () => {
    createSession(db, USER, T0);
    const candidates = [undefined, null, '', 'abc', 'x'.repeat(42), 'x'.repeat(44), '!'.repeat(43), 'x'.repeat(43)];
    for (const token of candidates) {
      expect(validateSession(db, token, T0)).toBeNull();
    }
  });

  it('rejects a session at its expiry instant and deletes it', () => {
    const token = createSession(db, USER, T0);
    expect(validateSession(db, token, T0 + 30 * DAY)).toBeNull();
    expect(countSessions()).toBe(0);
  });

  it('still accepts a session one millisecond before its expiry', () => {
    const token = createSession(db, USER, T0);
    expect(validateSession(db, token, T0 + 30 * DAY - 1)?.user.email).toBe(USER.email);
  });

  it('renews the session when less than 15 days remain', () => {
    const token = createSession(db, USER, T0);
    const now = T0 + 16 * DAY; // 14 days left
    expect(validateSession(db, token, now)).toEqual({ user: { ...USER, sub: null }, renewed: true });
    expect(db.prepare('SELECT expires_at FROM auth_sessions').get()).toEqual({ expires_at: now + SESSION_TTL_MS });
  });

  it('does not renew while 15 days or more remain', () => {
    const token = createSession(db, USER, T0);
    const now = T0 + 14 * DAY; // 16 days left
    expect(validateSession(db, token, now)).toEqual({ user: { ...USER, sub: null }, renewed: false });
    expect(db.prepare('SELECT expires_at FROM auth_sessions').get()).toEqual({ expires_at: T0 + 30 * DAY });
  });

  it('does not renew again right after a renewal', () => {
    const token = createSession(db, USER, T0);
    validateSession(db, token, T0 + 16 * DAY);
    expect(validateSession(db, token, T0 + 16 * DAY)?.renewed).toBe(false);
  });
});

describe('invalidateSession', () => {
  it('ends the session so it no longer validates', () => {
    const token = createSession(db, USER, T0);
    invalidateSession(db, token);
    expect(validateSession(db, token, T0)).toBeNull();
    expect(countSessions()).toBe(0);
  });

  it('ignores unknown and missing tokens', () => {
    createSession(db, USER, T0);
    expect(() => invalidateSession(db, 'x'.repeat(43))).not.toThrow();
    expect(() => invalidateSession(db, undefined)).not.toThrow();
    expect(countSessions()).toBe(1);
  });
});

describe('deleteExpiredSessions', () => {
  it('removes only the expired sessions and reports how many', () => {
    const old = createSession(db, USER, T0); // expires at T0 + 30 days
    const recent = createSession(db, USER, T0 + 20 * DAY); // expires at T0 + 50 days
    expect(deleteExpiredSessions(db, T0 + 35 * DAY)).toBe(1);
    expect(validateSession(db, old, T0 + 35 * DAY)).toBeNull();
    expect(validateSession(db, recent, T0 + 35 * DAY)?.user.email).toBe(USER.email);
  });
});

describe('sessionCookieOptions', () => {
  it('uses the germar_session name and is HttpOnly, SameSite=Lax, path / and 30 days long', () => {
    vi.stubEnv('NODE_ENV', 'development');
    expect(SESSION_COOKIE).toBe('germar_session');
    expect(sessionCookieOptions('http://localhost:4321')).toEqual({
      httpOnly: true,
      sameSite: 'lax',
      secure: false,
      path: '/',
      maxAge: 30 * 24 * 60 * 60,
    });
  });

  it('is Secure when APP_URL is https', () => {
    vi.stubEnv('NODE_ENV', 'development');
    expect(sessionCookieOptions('https://tutor.example.com').secure).toBe(true);
  });

  it('is Secure in a production build even over plain http', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(sessionCookieOptions('http://localhost:4321').secure).toBe(true);
  });
});
