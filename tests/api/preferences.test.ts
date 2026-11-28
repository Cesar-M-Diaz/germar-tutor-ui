import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ALL, GET, PUT } from '../../src/pages/api/preferences';
import { getDb, resetDb } from '../../src/lib/database';
import { getUserPreferences, saveUserPreferences } from '../../src/lib/preferences';

const AUTH_ENV = [
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'AUTH0_DOMAIN',
  'AUTH0_CLIENT_ID',
  'AUTH0_CLIENT_SECRET',
  'ALLOWED_EMAILS',
  'APP_PASSWORD',
  'APP_URL',
];

const OWNER = { email: 'dueno@example.com', userId: 'default', isOwner: true };
const OTHER = { email: 'otra@example.com', userId: 'otra@example.com', isOwner: false };

let tempDir: string;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'preferences-api-'));
  process.env.DATA_DIR = tempDir;
  resetDb();
});

afterEach(() => {
  resetDb();
  delete process.env.DATA_DIR;
  for (const name of AUTH_ENV) delete process.env[name];
  fs.rmSync(tempDir, { recursive: true, force: true });
});

/** Replica las cookies de Astro: get/set registran las escrituras. */
function cookieJar(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const sets: { name: string; value: string; options: Record<string, unknown> }[] = [];
  return {
    values,
    sets,
    get: (name: string) => (values.has(name) ? { value: values.get(name) as string } : undefined),
    set: (name: string, value: string, options: Record<string, unknown> = {}) => {
      values.set(name, value);
      sets.push({ name, value, options });
    },
  };
}

function req(method: string, body?: unknown): Request {
  const init: RequestInit =
    body === undefined
      ? { method }
      : {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: typeof body === 'string' ? body : JSON.stringify(body),
        };
  return new Request('http://localhost/api/preferences', init);
}

function ctx(request: Request, locals: Record<string, unknown> = {}, cookies = cookieJar()) {
  return { request, locals, cookies } as any;
}

/** Activa el modo google (sin sesión no se puede persistir). */
function googleMode(): void {
  process.env.GOOGLE_CLIENT_ID = 'id';
  process.env.GOOGLE_CLIENT_SECRET = 'secret';
}

describe('GET /api/preferences', () => {
  it('returns the germar_lang cookie for anonymous requests', async () => {
    googleMode();
    const res = await GET(ctx(req('GET'), {}, cookieJar({ germar_lang: 'en' })));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ baseLanguage: 'en' });
  });

  it("defaults to 'es' without cookie or session", async () => {
    googleMode();
    const res = await GET(ctx(req('GET')));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ baseLanguage: 'es' });
  });

  it('ignores an invalid cookie value', async () => {
    googleMode();
    const res = await GET(ctx(req('GET'), {}, cookieJar({ germar_lang: 'fr' })));
    expect(await res.json()).toEqual({ baseLanguage: 'es' });
  });

  it('prefers the stored preference of the authenticated user over the cookie', async () => {
    googleMode();
    saveUserPreferences(getDb(), 'default', { baseLanguage: 'en' });

    const res = await GET(ctx(req('GET'), { user: OWNER }, cookieJar({ germar_lang: 'es' })));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ baseLanguage: 'en' });
  });

  it('keeps users isolated: another user does not see the owner preference', async () => {
    googleMode();
    saveUserPreferences(getDb(), 'default', { baseLanguage: 'en' });

    const res = await GET(ctx(req('GET'), { user: OTHER }, cookieJar({})));

    expect(await res.json()).toEqual({ baseLanguage: 'es' });
  });

  it('reads the preference in single-user (no auth) mode too', async () => {
    saveUserPreferences(getDb(), 'default', { baseLanguage: 'en' });
    const res = await GET(ctx(req('GET')));
    expect(await res.json()).toEqual({ baseLanguage: 'en' });
  });
});

describe('PUT /api/preferences', () => {
  it('saves the preference and sets the cookie for an authenticated user', async () => {
    googleMode();
    const jar = cookieJar();
    const res = await PUT(ctx(req('PUT', { baseLanguage: 'en' }), { user: OWNER }, jar));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ baseLanguage: 'en' });
    expect(getUserPreferences(getDb(), 'default')).toEqual({ baseLanguage: 'en' });
    expect(jar.sets).toHaveLength(1);
    expect(jar.sets[0]).toMatchObject({
      name: 'germar_lang',
      value: 'en',
      options: { httpOnly: false, sameSite: 'lax', path: '/', maxAge: 31_536_000 },
    });
  });

  it('only sets the cookie for anonymous requests and never touches the database', async () => {
    googleMode();
    saveUserPreferences(getDb(), 'default', { baseLanguage: 'es' });
    const jar = cookieJar();

    const res = await PUT(ctx(req('PUT', { baseLanguage: 'en' }), {}, jar));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ baseLanguage: 'en' });
    expect(jar.values.get('germar_lang')).toBe('en');
    // La preferencia guardada del usuario no se modificó.
    expect(getUserPreferences(getDb(), 'default')).toEqual({ baseLanguage: 'es' });
  });

  it('normalises the value (trim + case) before saving', async () => {
    googleMode();
    const res = await PUT(ctx(req('PUT', { baseLanguage: '  EN  ' }), { user: OWNER }, cookieJar()));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ baseLanguage: 'en' });
    expect(getUserPreferences(getDb(), 'default')).toEqual({ baseLanguage: 'en' });
  });

  it('rejects an invalid baseLanguage with 400 and writes nothing', async () => {
    googleMode();
    const jar = cookieJar();
    const res = await PUT(ctx(req('PUT', { baseLanguage: 'fr' }), { user: OWNER }, jar));

    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('baseLanguage must be one of es, en');
    expect(jar.sets).toEqual([]);
    expect(getUserPreferences(getDb(), 'default')).toEqual({ baseLanguage: 'es' });
  });

  it('rejects a missing baseLanguage with 400', async () => {
    const res = await PUT(ctx(req('PUT', {}) , { user: OWNER }));
    expect(res.status).toBe(400);
  });

  it('rejects malformed JSON and non-object bodies with 400', async () => {
    for (const body of ['{no-json', 'null', '[]', '"en"']) {
      const res = await PUT(ctx(req('PUT', body), { user: OWNER }));
      expect(res.status, body).toBe(400);
      expect((await res.json()).error).toBeTruthy();
    }
  });

  it('isolates preferences per user', async () => {
    googleMode();
    await PUT(ctx(req('PUT', { baseLanguage: 'en' }), { user: OWNER }, cookieJar()));
    await PUT(ctx(req('PUT', { baseLanguage: 'es' }), { user: OTHER }, cookieJar()));

    expect(getUserPreferences(getDb(), 'default')).toEqual({ baseLanguage: 'en' });
    expect(getUserPreferences(getDb(), 'otra@example.com')).toEqual({ baseLanguage: 'es' });
  });

  it('persists for the owner in single-user (no auth) mode', async () => {
    const res = await PUT(ctx(req('PUT', { baseLanguage: 'en' })));

    expect(res.status).toBe(200);
    expect(getUserPreferences(getDb(), 'default')).toEqual({ baseLanguage: 'en' });
  });

  it('marks the cookie Secure when APP_URL is https', async () => {
    googleMode();
    process.env.APP_URL = 'https://tutor.example.com';
    const jar = cookieJar();

    await PUT(ctx(req('PUT', { baseLanguage: 'en' }), { user: OWNER }, jar));

    expect(jar.sets[0].options.secure).toBe(true);
  });
});

describe('ALL /api/preferences', () => {
  it('answers 405 with the allowed methods', async () => {
    const res = await ALL(ctx(new Request('http://localhost/api/preferences', { method: 'DELETE' })));

    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('GET, PUT');
  });
});
