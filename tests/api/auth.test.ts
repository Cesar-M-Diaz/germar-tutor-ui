import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OAuth2Tokens } from 'arctic';
import { GET as startGet, ALL as startAll } from '../../src/pages/auth/google';
import { GET as callbackGet, ALL as callbackAll } from '../../src/pages/auth/google/callback';
import { POST as logoutPost, ALL as logoutAll } from '../../src/pages/auth/logout';
import { sanitizeNextPath } from '../../src/lib/auth/google';
import { SESSION_COOKIE, createSession, hashSessionToken } from '../../src/lib/auth/sessions';
import { getDb, resetDb } from '../../src/lib/database';

// Only the HTTP call to the token endpoint is replaced. The authorization URL
// (PKCE, scopes, redirect_uri) is still the real one from arctic.
const exchange = vi.hoisted(() => vi.fn());

vi.mock('arctic', async (importOriginal) => {
  const actual = await importOriginal<typeof import('arctic')>();
  class GoogleWithStubbedExchange extends actual.Google {
    validateAuthorizationCode(code: string, codeVerifier: string) {
      return exchange(code, codeVerifier);
    }
  }
  return { ...actual, Google: GoogleWithStubbedExchange };
});

const CLIENT_ID = 'test-client-id';
const ALLOWED = 'alumno@example.com';
const APP_URL = 'https://tutor.example.com';
const ORIGIN = 'http://localhost:4321';
const SESSION_MAX_AGE = 30 * 24 * 60 * 60;
const AUTH_ENV = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'ALLOWED_EMAILS', 'APP_URL', 'DATA_DIR'];

let tempDir: string;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-api-test-'));
  process.env.DATA_DIR = tempDir;
  process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
  process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
  process.env.ALLOWED_EMAILS = ALLOWED;
  process.env.APP_URL = APP_URL;
  resetDb();
  exchange.mockReset();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  resetDb();
  for (const name of AUTH_ENV) delete process.env[name];
  fs.rmSync(tempDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** Minimal Astro cookies (get/set/delete) that record the writes. */
function cookieJar(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const sets: { name: string; value: string; options: Record<string, unknown> }[] = [];
  const deletes: { name: string; options: Record<string, unknown> }[] = [];
  return {
    values,
    sets,
    deletes,
    get: (name: string) => (values.has(name) ? { value: values.get(name) as string } : undefined),
    has: (name: string) => values.has(name),
    set: (name: string, value: string, options: Record<string, unknown> = {}) => {
      values.set(name, value);
      sets.push({ name, value, options });
    },
    delete: (name: string, options: Record<string, unknown> = {}) => {
      values.delete(name);
      deletes.push({ name, options });
    },
  };
}

type Jar = ReturnType<typeof cookieJar>;

function ctx(url: string, cookies: Jar = cookieJar()): any {
  return { request: new Request(url), url: new URL(url), cookies, params: {}, locals: {} };
}

function countSessions(): number {
  return (getDb().prepare('SELECT COUNT(*) AS c FROM auth_sessions').get() as { c: number }).c;
}

function b64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

/** Unsigned ID token: the app does not verify the signature (see verifyIdTokenClaims). */
function idToken(claims: Record<string, unknown>): string {
  return `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url(claims)}.firma-no-verificada`;
}

function validClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    azp: CLIENT_ID,
    sub: '112233445566778899',
    email: ALLOWED,
    email_verified: true,
    name: 'Alumno Ejemplo',
    picture: 'https://lh3.example.com/a.png',
    iat: now,
    exp: now + 3600,
    ...overrides,
  };
}

function tokensFor(claims: Record<string, unknown>): OAuth2Tokens {
  return new OAuth2Tokens({
    token_type: 'Bearer',
    access_token: 'access-token',
    expires_in: 3600,
    id_token: idToken(claims),
  });
}

/** Cookies that /auth/google sets before Google sends the user back. */
function oauthCookies(extra: Record<string, string> = {}): Jar {
  return cookieJar({ google_oauth_state: 'state-ok', google_code_verifier: 'verifier-ok', ...extra });
}

function callback(query: string, cookies: Jar) {
  return callbackGet(ctx(`${ORIGIN}/auth/google/callback?${query}`, cookies));
}

describe('sanitizeNextPath', () => {
  it.each([
    ['/', '/'],
    ['/vocab', '/vocab'],
    ['/session/2026-06-12/llm-hardware', '/session/2026-06-12/llm-hardware'],
    ['/practice?tab=due#top', '/practice?tab=due#top'],
    ['/vocab/../practice', '/practice'],
  ])('keeps the same-origin path %j', (input, expected) => {
    expect(sanitizeNextPath(input)).toBe(expected);
  });

  it.each([
    undefined,
    null,
    42,
    '',
    'vocab',
    ' /vocab',
    '/ vocab',
    '/\tvocab',
    '/vocab\r\nSet-Cookie: x=1',
    '//evil.example',
    '///evil.example',
    '/.//evil.example',
    '/\\evil.example',
    '/\\/evil.example',
    '\\\\evil.example',
    'https://evil.example',
    'HTTPS://evil.example/vocab',
    'javascript:alert(1)',
    'mailto:alumno@example.com',
    '/login',
    '/login?next=/vocab',
    '/auth/google',
    '/auth/logout',
  ])('rejects the unsafe value %j', (value) => {
    expect(sanitizeNextPath(value)).toBeNull();
  });

  it('rejects a path longer than 2048 characters', () => {
    expect(sanitizeNextPath(`/${'a'.repeat(2048)}`)).toBeNull();
    expect(sanitizeNextPath(`/${'a'.repeat(2046)}`)).toBe(`/${'a'.repeat(2046)}`);
  });
});

describe('GET /auth/google', () => {
  it('redirects to Google with state, PKCE challenge, scopes and the APP_URL callback', async () => {
    const cookies = cookieJar();
    const res = await startGet(ctx(`${ORIGIN}/auth/google?next=/vocab`, cookies));

    expect(res.status).toBe(302);
    const location = new URL(res.headers.get('Location') as string);
    expect(`${location.origin}${location.pathname}`).toBe('https://accounts.google.com/o/oauth2/v2/auth');

    const state = cookies.values.get('google_oauth_state');
    const verifier = cookies.values.get('google_code_verifier');
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const params = location.searchParams;
    expect(params.get('state')).toBe(state);
    expect(params.get('client_id')).toBe(CLIENT_ID);
    expect(params.get('redirect_uri')).toBe(`${APP_URL}/auth/google/callback`);
    expect(params.get('scope')).toBe('openid email profile');
    expect(params.get('code_challenge_method')).toBe('S256');
    expect(params.get('code_challenge')).toBe(createHash('sha256').update(verifier as string).digest('base64url'));
    expect(cookies.values.get('auth_next')).toBe('/vocab');
  });

  it('stores the one-time cookies as HttpOnly, SameSite=Lax, for 10 minutes', async () => {
    const cookies = cookieJar();
    await startGet(ctx(`${ORIGIN}/auth/google?next=/vocab`, cookies));
    for (const name of ['google_oauth_state', 'google_code_verifier', 'auth_next']) {
      const set = cookies.sets.find((s) => s.name === name);
      expect(set?.options).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/', secure: true, maxAge: 600 });
    }
  });

  it.each(['//evil.example', '/\\evil.example', 'https://evil.example/', '/\t/evil.example'])(
    'never stores the unsafe next value %j',
    async (next) => {
      const cookies = cookieJar();
      const url = new URL(`${ORIGIN}/auth/google`);
      url.searchParams.set('next', next);
      const res = await startGet(ctx(url.toString(), cookies));
      expect(res.status).toBe(302);
      expect(cookies.values.has('auth_next')).toBe(false);
      expect(cookies.deletes.map((d) => d.name)).toContain('auth_next');
    },
  );

  it('sends visitors to /login when Google is not configured', async () => {
    delete process.env.GOOGLE_CLIENT_SECRET;
    const res = await startGet(ctx(`${ORIGIN}/auth/google`, cookieJar()));
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/login');
  });

  it('answers 405 to POST', async () => {
    const res = await startAll(ctx(`${ORIGIN}/auth/google`));
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('GET');
  });
});

describe('GET /auth/google/callback', () => {
  it('rejects a state that does not match the cookie, without calling Google', async () => {
    const cookies = oauthCookies();
    const res = await callback('code=abc&state=otro', cookies);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/login?error=state');
    expect(exchange).not.toHaveBeenCalled();
    expect(countSessions()).toBe(0);
  });

  it('rejects a callback without the state cookie', async () => {
    const res = await callback('code=abc&state=state-ok', cookieJar({ google_code_verifier: 'verifier-ok' }));
    expect(res.headers.get('Location')).toBe('/login?error=state');
  });

  it('rejects a callback without the code verifier cookie', async () => {
    const res = await callback('code=abc&state=state-ok', cookieJar({ google_oauth_state: 'state-ok' }));
    expect(res.headers.get('Location')).toBe('/login?error=state');
  });

  it('clears the one-time cookies on every outcome', async () => {
    const cookies = oauthCookies({ auth_next: '/vocab' });
    await callback('code=abc&state=otro', cookies);
    expect(cookies.deletes.map((d) => d.name)).toEqual(
      expect.arrayContaining(['google_oauth_state', 'google_code_verifier', 'auth_next']),
    );
    expect(cookies.has('google_oauth_state')).toBe(false);
  });

  it('maps a missing code to exchange', async () => {
    const res = await callback('state=state-ok', oauthCookies());
    expect(res.headers.get('Location')).toBe('/login?error=exchange');
  });

  it('maps a failed token exchange to exchange without echoing the provider message', async () => {
    exchange.mockRejectedValueOnce(new Error('invalid_grant: detalles internos del proveedor'));
    const res = await callback('code=abc&state=state-ok', oauthCookies());
    expect(res.headers.get('Location')).toBe('/login?error=exchange');
    expect(countSessions()).toBe(0);
  });

  it('maps a malformed ID token to exchange', async () => {
    exchange.mockResolvedValueOnce(
      new OAuth2Tokens({ token_type: 'Bearer', access_token: 'a', expires_in: 3600, id_token: 'no-es-un-jwt' }),
    );
    const res = await callback('code=abc&state=state-ok', oauthCookies());
    expect(res.headers.get('Location')).toBe('/login?error=exchange');
  });

  it.each([
    ['an unverified email', { email_verified: false }, 'unverified'],
    ['an issuer that is not Google', { iss: 'https://evil.example' }, 'exchange'],
    ['a token issued for another client', { aud: 'otro-cliente', azp: 'otro-cliente' }, 'exchange'],
    ['an expired token', { exp: Math.floor(Date.now() / 1000) - 60 }, 'exchange'],
    ['a token without an email claim', { email: undefined }, 'exchange'],
    ['an account outside ALLOWED_EMAILS', { email: 'intruso@example.com' }, 'not_allowed'],
  ])('rejects %s and creates no session', async (_label, overrides, expected) => {
    exchange.mockResolvedValueOnce(tokensFor(validClaims(overrides)));
    const cookies = oauthCookies();
    const res = await callback('code=abc&state=state-ok', cookies);
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe(`/login?error=${expected}`);
    expect(cookies.has(SESSION_COOKIE)).toBe(false);
    expect(countSessions()).toBe(0);
  });

  it('denies every account when ALLOWED_EMAILS is empty', async () => {
    process.env.ALLOWED_EMAILS = '';
    exchange.mockResolvedValueOnce(tokensFor(validClaims()));
    const res = await callback('code=abc&state=state-ok', oauthCookies());
    expect(res.headers.get('Location')).toBe('/login?error=not_allowed');
    expect(countSessions()).toBe(0);
  });

  it('creates a session, sets the session cookie and redirects to the saved next path', async () => {
    exchange.mockResolvedValueOnce(tokensFor(validClaims({ email: 'ALUMNO@Example.com' })));
    const cookies = oauthCookies({ auth_next: '/vocab?tab=due' });

    const res = await callback('code=auth-code&state=state-ok', cookies);

    expect(exchange).toHaveBeenCalledWith('auth-code', 'verifier-ok');
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/vocab?tab=due');

    const sessionSet = cookies.sets.find((s) => s.name === SESSION_COOKIE);
    expect(sessionSet?.value).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(sessionSet?.options).toMatchObject({
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      secure: true,
      maxAge: SESSION_MAX_AGE,
    });

    // The database stores the sha256 of the token, never the token; the email is kept in lowercase.
    const rows = getDb().prepare('SELECT id, email, name, picture FROM auth_sessions').all();
    expect(rows).toEqual([
      {
        id: hashSessionToken(sessionSet?.value as string),
        email: ALLOWED,
        name: 'Alumno Ejemplo',
        picture: 'https://lh3.example.com/a.png',
      },
    ]);

    for (const name of ['google_oauth_state', 'google_code_verifier', 'auth_next']) {
      expect(cookies.has(name)).toBe(false);
    }
  });

  it('ends the previous session of the same browser when signing in again', async () => {
    const previous = createSession(getDb(), { email: ALLOWED, name: null, picture: null });
    exchange.mockResolvedValueOnce(tokensFor(validClaims()));
    const cookies = oauthCookies({ [SESSION_COOKIE]: previous });

    await callback('code=auth-code&state=state-ok', cookies);

    const current = cookies.sets.find((s) => s.name === SESSION_COOKIE)?.value as string;
    expect(getDb().prepare('SELECT id FROM auth_sessions').all()).toEqual([{ id: hashSessionToken(current) }]);
  });

  it('redirects to / when there is no saved next path', async () => {
    exchange.mockResolvedValueOnce(tokensFor(validClaims()));
    const res = await callback('code=auth-code&state=state-ok', oauthCookies());
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/');
  });

  it('ignores a tampered unsafe next cookie and redirects to /', async () => {
    exchange.mockResolvedValueOnce(tokensFor(validClaims()));
    const res = await callback('code=auth-code&state=state-ok', oauthCookies({ auth_next: '//evil.example' }));
    expect(res.headers.get('Location')).toBe('/');
  });

  it('answers 405 to POST', async () => {
    const res = await callbackAll(ctx(`${ORIGIN}/auth/google/callback`));
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('GET');
  });
});

describe('POST /auth/logout', () => {
  it('ends the session server-side, clears the cookie and redirects to /login', async () => {
    const token = createSession(getDb(), { email: ALLOWED, name: null, picture: null });
    const cookies = cookieJar({ [SESSION_COOKIE]: token });

    const res = await logoutPost(ctx(`${ORIGIN}/auth/logout`, cookies));

    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/login');
    expect(countSessions()).toBe(0);
    expect(cookies.deletes.map((d) => d.name)).toEqual([SESSION_COOKIE]);
  });

  it('works without a session', async () => {
    const res = await logoutPost(ctx(`${ORIGIN}/auth/logout`, cookieJar()));
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/login');
  });

  it('answers GET with 405 so a link or an image cannot log the user out', async () => {
    const res = await logoutAll(ctx(`${ORIGIN}/auth/logout`));
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('POST');
  });
});
