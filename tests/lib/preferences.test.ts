import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { Database as DatabaseType } from 'better-sqlite3';
import { openDatabase } from '../../src/lib/database';
import {
  BASE_LANGUAGES,
  DEFAULT_USER_PREFERENCES,
  LANG_COOKIE,
  PreferenceValidationError,
  getUserPreferences,
  languageCookieAttributes,
  parseBaseLanguage,
  resolveRequestLanguage,
  saveUserPreferences,
} from '../../src/lib/preferences';

let db: DatabaseType;

beforeEach(() => {
  db = openDatabase(':memory:');
});

afterEach(() => {
  db.close();
  delete process.env.APP_URL;
});

/** Lector de cookies mínimo, con la misma forma que el de Astro. */
function cookies(values: Record<string, string>) {
  return {
    get: (name: string) => (values[name] === undefined ? undefined : { value: values[name] }),
  };
}

describe('parseBaseLanguage', () => {
  it('accepts es and en, case-insensitive and trimmed', () => {
    expect(parseBaseLanguage('es')).toBe('es');
    expect(parseBaseLanguage('en')).toBe('en');
    expect(parseBaseLanguage(' ES ')).toBe('es');
    expect(parseBaseLanguage('En\n')).toBe('en');
  });

  it('rejects everything else', () => {
    for (const value of [null, undefined, '', '   ', 'fr', 'es-ES', 'english', 42, true, {}, ['en']]) {
      expect(parseBaseLanguage(value), String(value)).toBeNull();
    }
  });
});

describe('preferences constants', () => {
  it('exposes the supported base languages and the default', () => {
    expect([...BASE_LANGUAGES]).toEqual(['es', 'en']);
    expect(DEFAULT_USER_PREFERENCES).toEqual({ baseLanguage: 'es' });
    expect(LANG_COOKIE).toBe('germar_lang');
  });
});

describe('getUserPreferences / saveUserPreferences', () => {
  it('defaults to Spanish when the user has no stored preferences', () => {
    expect(getUserPreferences(db)).toEqual({ baseLanguage: 'es' });
    expect(getUserPreferences(db, 'otro@example.com')).toEqual({ baseLanguage: 'es' });
  });

  it('saves and reads the preference per user', () => {
    expect(saveUserPreferences(db, 'default', { baseLanguage: 'en' })).toEqual({ baseLanguage: 'en' });
    expect(getUserPreferences(db, 'default')).toEqual({ baseLanguage: 'en' });

    expect(saveUserPreferences(db, 'default', { baseLanguage: 'es' })).toEqual({ baseLanguage: 'es' });
    expect(getUserPreferences(db, 'default')).toEqual({ baseLanguage: 'es' });
  });

  it('keeps users isolated from each other', () => {
    saveUserPreferences(db, 'a@example.com', { baseLanguage: 'en' });
    expect(getUserPreferences(db, 'b@example.com')).toEqual({ baseLanguage: 'es' });
    expect(getUserPreferences(db, 'a@example.com')).toEqual({ baseLanguage: 'en' });
  });

  it('throws PreferenceValidationError and writes nothing on an invalid value', () => {
    saveUserPreferences(db, 'default', { baseLanguage: 'en' });

    expect(() => saveUserPreferences(db, 'default', { baseLanguage: 'fr' })).toThrow(
      PreferenceValidationError,
    );
    expect(() => saveUserPreferences(db, 'default', { baseLanguage: 3 })).toThrow(
      /baseLanguage must be one of es, en/,
    );
    expect(getUserPreferences(db, 'default')).toEqual({ baseLanguage: 'en' });

    const rows = db.prepare('SELECT COUNT(*) AS n FROM app_settings').get() as { n: number };
    expect(rows.n).toBe(1);
  });

  it('keeps the current value when the patch does not carry baseLanguage', () => {
    saveUserPreferences(db, 'default', { baseLanguage: 'en' });
    expect(saveUserPreferences(db, 'default', {})).toEqual({ baseLanguage: 'en' });
  });

  it('tolerates corrupt JSON and out-of-range stored values', () => {
    const insert = db.prepare('INSERT INTO app_settings (user_id, key, value) VALUES (?, ?, ?)');
    insert.run('corrupt@example.com', 'preferences', 'no es json');
    insert.run('raro@example.com', 'preferences', JSON.stringify({ baseLanguage: 'fr' }));
    insert.run('lista@example.com', 'preferences', JSON.stringify(['en']));

    expect(getUserPreferences(db, 'corrupt@example.com')).toEqual({ baseLanguage: 'es' });
    expect(getUserPreferences(db, 'raro@example.com')).toEqual({ baseLanguage: 'es' });
    expect(getUserPreferences(db, 'lista@example.com')).toEqual({ baseLanguage: 'es' });

    // Guardar de nuevo repara la fila.
    expect(saveUserPreferences(db, 'raro@example.com', { baseLanguage: 'en' })).toEqual({
      baseLanguage: 'en',
    });
  });
});

describe('resolveRequestLanguage', () => {
  it("returns 'es' when there is no cookie and no stored preference", () => {
    expect(resolveRequestLanguage({})).toBe('es');
    expect(resolveRequestLanguage({ cookies: cookies({}) })).toBe('es');
  });

  it('reads the germar_lang cookie for anonymous requests', () => {
    expect(resolveRequestLanguage({ cookies: cookies({ germar_lang: 'en' }) })).toBe('en');
    expect(resolveRequestLanguage({ cookies: cookies({ germar_lang: ' EN ' }) })).toBe('en');
    expect(resolveRequestLanguage({ cookies: cookies({ germar_lang: 'fr' }) })).toBe('es');
  });

  it('never touches the database when the request is not authenticated', () => {
    saveUserPreferences(db, 'default', { baseLanguage: 'en' });

    // Aunque haya preferencia guardada, sin sesión manda la cookie (o el default).
    expect(
      resolveRequestLanguage({
        cookies: cookies({ germar_lang: 'es' }),
        db,
        userId: 'default',
        isAuthenticated: false,
      }),
    ).toBe('es');
  });

  it('prefers the stored preference over the cookie for authenticated users', () => {
    saveUserPreferences(db, 'default', { baseLanguage: 'en' });

    expect(
      resolveRequestLanguage({
        cookies: cookies({ germar_lang: 'es' }),
        db,
        userId: 'default',
        isAuthenticated: true,
      }),
    ).toBe('en');
  });

  it('falls back to the cookie, and then to es, when there is no stored preference', () => {
    expect(
      resolveRequestLanguage({
        cookies: cookies({ germar_lang: 'en' }),
        db,
        userId: 'sin-preferencias@example.com',
        isAuthenticated: true,
      }),
    ).toBe('en');

    expect(
      resolveRequestLanguage({
        cookies: cookies({}),
        db,
        userId: 'sin-preferencias@example.com',
        isAuthenticated: true,
      }),
    ).toBe('es');
  });

  it('ignores a userId when the request is not authenticated', () => {
    saveUserPreferences(db, 'a@example.com', { baseLanguage: 'en' });
    expect(
      resolveRequestLanguage({
        cookies: cookies({}),
        db,
        userId: 'a@example.com',
        isAuthenticated: false,
      }),
    ).toBe('es');
  });
});

describe('languageCookieAttributes', () => {
  it('is client-readable, Lax, root path and one year long', () => {
    const attributes = languageCookieAttributes('http://localhost:4321');
    expect(attributes).toMatchObject({
      sameSite: 'lax',
      path: '/',
      maxAge: 31_536_000,
      httpOnly: false,
    });
    expect(attributes.secure).toBe(false);
  });

  it('sets Secure when the app is served over https', () => {
    expect(languageCookieAttributes('https://tutor.example.com').secure).toBe(true);
  });
});
