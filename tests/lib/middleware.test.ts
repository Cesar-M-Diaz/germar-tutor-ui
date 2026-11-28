import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkAuth, onRequest } from '../../src/middleware';
import { getAppUrl, getAuthMode, getRedirectUri, parseAllowedEmails } from '../../src/lib/auth/config';
import { SESSION_COOKIE, createSession } from '../../src/lib/auth/sessions';
import { getDb, resetDb } from '../../src/lib/database';

const SECRET = 'secreto';
const DAY = 24 * 60 * 60 * 1000;
const USER = { email: 'alumno@example.com', name: 'Alumno Ejemplo', picture: 'https://lh3.example.com/a.png' };
/** Variables que controlan el acceso: se limpian antes y después de cada test. */
const AUTH_ENV = [
  'APP_PASSWORD',
  'APP_USER',
  'GOOGLE_CLIENT_ID',
  'GOOGLE_CLIENT_SECRET',
  'ALLOWED_EMAILS',
  'APP_URL',
  'DATA_DIR',
];

function basic(user: string, pass: string): string {
  return `Basic ${Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')}`;
}

function req(headers: Record<string, string> = {}, host = 'localhost:4321'): Request {
  return new Request(`http://${host}/api/chat`, { headers: { host, ...headers } });
}

function reqTo(pathAndQuery: string): Request {
  return new Request(`http://localhost:4321${pathAndQuery}`);
}

const ok = () => Promise.resolve(new Response('contenido', { status: 200 }));

/** Cookies de Astro mínimas (get/set/delete) que registran las escrituras. */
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

/** Contexto mínimo del middleware en modo 'google': request, cookies y locals. */
function googleContext(pathAndQuery: string, cookies = cookieJar()) {
  return { request: reqTo(pathAndQuery), cookies, locals: {} as Record<string, unknown> } as any;
}

beforeEach(() => {
  for (const name of AUTH_ENV) delete process.env[name];
});

afterEach(() => {
  for (const name of AUTH_ENV) delete process.env[name];
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('checkAuth', () => {
  it('lets every request through when APP_PASSWORD is unset', () => {
    expect(checkAuth(req(), {})).toBeNull();
  });

  it('treats an empty APP_PASSWORD as unset', () => {
    expect(checkAuth(req(), { APP_PASSWORD: '' })).toBeNull();
  });

  it('answers 401 with a Basic challenge when no credentials are sent', () => {
    const res = checkAuth(req(), { APP_PASSWORD: SECRET });
    expect(res?.status).toBe(401);
    expect(res?.headers.get('WWW-Authenticate')).toBe('Basic realm="germar-tutor", charset="UTF-8"');
  });

  it('rejects a wrong password', () => {
    const res = checkAuth(req({ authorization: basic('cualquiera', 'mal') }), { APP_PASSWORD: SECRET });
    expect(res?.status).toBe(401);
  });

  it('accepts the correct password and ignores the username when APP_USER is unset', () => {
    expect(
      checkAuth(req({ authorization: basic('lo-que-sea', SECRET) }), { APP_PASSWORD: SECRET }),
    ).toBeNull();
  });

  it('accepts a password that contains colons', () => {
    expect(checkAuth(req({ authorization: basic('u', 'a:b:c') }), { APP_PASSWORD: 'a:b:c' })).toBeNull();
  });

  it('requires the matching username when APP_USER is set', () => {
    const env = { APP_PASSWORD: SECRET, APP_USER: 'cesar' };
    expect(checkAuth(req({ authorization: basic('cesar', SECRET) }), env)).toBeNull();
    expect(checkAuth(req({ authorization: basic('otro', SECRET) }), env)?.status).toBe(401);
  });

  it('answers 401 for malformed credentials without throwing', () => {
    const env = { APP_PASSWORD: SECRET };
    const malformed = [
      '',
      'Basic',
      'Basic ',
      'Basic !!!',
      'Basic %%%%',
      'Bearer abc',
      `Basic ${btoa('sin-separador')}`,
    ];
    for (const authorization of malformed) {
      expect(() => checkAuth(req({ authorization }), env)).not.toThrow();
      expect(checkAuth(req({ authorization }), env)?.status).toBe(401);
    }
  });
});

describe('onRequest', () => {
  it('passes the request on when no password is configured', async () => {
    const next = vi.fn(ok);
    const res = (await onRequest({ request: req() } as any, next as any)) as Response;
    expect(res.status).toBe(200);
    expect(next).toHaveBeenCalledOnce();
  });

  it('blocks before the route runs when APP_PASSWORD is set and no credentials are sent', async () => {
    process.env.APP_PASSWORD = SECRET;
    const next = vi.fn(ok);
    const res = (await onRequest({ request: req() } as any, next as any)) as Response;
    expect(res.status).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('passes the request on with the correct credentials', async () => {
    process.env.APP_PASSWORD = SECRET;
    const next = vi.fn(ok);
    const request = req({ authorization: basic('x', SECRET) });
    const res = (await onRequest({ request } as any, next as any)) as Response;
    expect(res.status).toBe(200);
    expect(next).toHaveBeenCalledOnce();
  });

  it('keeps the Basic challenge on every path when only APP_PASSWORD is set', async () => {
    process.env.APP_PASSWORD = SECRET;
    const next = vi.fn(ok);
    const res = (await onRequest({ request: reqTo('/login') } as any, next as any)) as Response;
    expect(res.status).toBe(401);
    expect(res.headers.get('WWW-Authenticate')).toContain('Basic');
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    expect(next).not.toHaveBeenCalled();
  });
});

describe('exposure warning (no APP_PASSWORD)', () => {
  // El aviso es de una sola vez por proceso: cada test carga un módulo fresco.
  async function freshOnRequest() {
    vi.resetModules();
    const mod = await import('../../src/middleware');
    return mod.onRequest;
  }

  it('warns once when a non-local host reaches the app, and still lets it through', async () => {
    const onReq = await freshOnRequest();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const next = vi.fn(ok);
    await onReq({ request: req({}, 'abc.ngrok-free.app') } as any, next as any);
    await onReq({ request: req({}, 'abc.ngrok-free.app') } as any, next as any);
    expect(warn).toHaveBeenCalledOnce();
    expect(next).toHaveBeenCalledTimes(2);
  });

  it('stays silent for localhost, 127.0.0.1 and [::1]', async () => {
    const onReq = await freshOnRequest();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const next = vi.fn(ok);
    for (const host of ['localhost:4321', '127.0.0.1:4321', '[::1]:4321']) {
      await onReq({ request: req({}, host) } as any, next as any);
    }
    expect(warn).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledTimes(3);
  });

  it('warns when a proxy forwards the request even if the Host header looks local', async () => {
    const onReq = await freshOnRequest();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await onReq({ request: req({ 'x-forwarded-for': '203.0.113.7' }) } as any, vi.fn(ok) as any);
    expect(warn).toHaveBeenCalledOnce();
  });

  it('does not warn when APP_PASSWORD is set', async () => {
    process.env.APP_PASSWORD = SECRET;
    const onReq = await freshOnRequest();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await onReq({ request: req({ authorization: basic('x', SECRET) }, 'abc.ngrok-free.app') } as any, vi.fn(ok) as any);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('google mode', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'middleware-auth-'));
    process.env.DATA_DIR = tempDir;
    process.env.GOOGLE_CLIENT_ID = 'test-client-id';
    process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
    process.env.ALLOWED_EMAILS = USER.email;
    process.env.APP_URL = 'https://tutor.example.com';
    resetDb();
  });

  afterEach(() => {
    resetDb();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it.each([
    '/login',
    '/auth/google',
    '/auth/google/callback',
    '/auth/logout',
    '/api/health',
    '/api/preferences',
    '/favicon.ico',
    '/favicon.svg',
    '/_astro/client.abc123.js',
  ])('lets %s through without a session', async (pathname) => {
    const next = vi.fn(ok);
    const res = (await onRequest(googleContext(pathname), next as any)) as Response;
    expect(res.status).toBe(200);
    expect(next).toHaveBeenCalledOnce();
  });

  it('lets Vite dev paths through outside production only', async () => {
    const next = vi.fn(ok);
    // vitest usa NODE_ENV=test, que cuenta como desarrollo.
    for (const pathname of ['/@vite/client', '/src/components/x.tsx']) {
      const res = (await onRequest(googleContext(pathname), next as any)) as Response;
      expect(res.status).toBe(200);
    }
    vi.stubEnv('NODE_ENV', 'production');
    for (const pathname of ['/@vite/client', '/src/components/x.tsx']) {
      const res = (await onRequest(googleContext(pathname), next as any)) as Response;
      expect(res.status).toBe(302);
    }
  });

  it('answers 401 JSON to API requests without a session', async () => {
    const next = vi.fn(ok);
    const res = (await onRequest(googleContext('/api/vocabulary'), next as any)) as Response;
    expect(res.status).toBe(401);
    expect(res.headers.get('Content-Type')).toBe('application/json');
    expect(res.headers.get('WWW-Authenticate')).toBeNull();
    expect(await res.json()).toEqual({ error: 'Unauthorized' });
    expect(next).not.toHaveBeenCalled();
  });

  it('redirects pages to /login with the original path and query in next', async () => {
    const next = vi.fn(ok);
    const res = (await onRequest(googleContext('/vocab?x=1'), next as any)) as Response;
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('/login?next=%2Fvocab%3Fx%3D1');
    expect(next).not.toHaveBeenCalled();
  });

  it('lets a valid session through and exposes the user on locals', async () => {
    const token = createSession(getDb(), USER);
    const next = vi.fn(ok);
    const context = googleContext('/vocab', cookieJar({ [SESSION_COOKIE]: token }));
    const res = (await onRequest(context, next as any)) as Response;
    expect(res.status).toBe(200);
    expect(next).toHaveBeenCalledOnce();
    expect(context.locals.user).toEqual({ ...USER, userId: 'default', isOwner: true });
    expect(context.cookies.sets).toHaveLength(0);
  });

  it('resolves the session user on public paths such as /api/preferences', async () => {
    const token = createSession(getDb(), USER);
    const next = vi.fn(ok);
    const context = googleContext('/api/preferences', cookieJar({ [SESSION_COOKIE]: token }));
    const res = (await onRequest(context, next as any)) as Response;
    expect(res.status).toBe(200);
    expect(next).toHaveBeenCalledOnce();
    // El usuario llega a locals para que la ruta pueda persistir sus preferencias.
    expect(context.locals.user).toEqual({ ...USER, userId: 'default', isOwner: true });
    expect(context.cookies.sets).toHaveLength(0);
  });

  it('still lets anonymous requests reach /api/preferences', async () => {
    const next = vi.fn(ok);
    const context = googleContext('/api/preferences', cookieJar({}));
    const res = (await onRequest(context, next as any)) as Response;
    expect(res.status).toBe(200);
    expect(context.locals.user).toBeUndefined();
  });

  it('re-sets the cookie when the session was renewed', async () => {
    // Creada hace 16 días: quedan 14, por debajo del umbral de 15, así que se renueva.
    const token = createSession(getDb(), USER, Date.now() - 16 * DAY);
    const context = googleContext('/vocab', cookieJar({ [SESSION_COOKIE]: token }));
    const res = (await onRequest(context, vi.fn(ok) as any)) as Response;
    expect(res.status).toBe(200);
    expect(context.cookies.sets).toHaveLength(1);
    const [set] = context.cookies.sets;
    expect(set.name).toBe(SESSION_COOKIE);
    expect(set.value).toBe(token);
    expect(set.options).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/', maxAge: 30 * 24 * 60 * 60 });
  });

  it('rejects an expired session cookie and clears it', async () => {
    // Creada hace 31 días: caducó hace un día.
    const token = createSession(getDb(), USER, Date.now() - 31 * DAY);
    const context = googleContext('/vocab', cookieJar({ [SESSION_COOKIE]: token }));
    const res = (await onRequest(context, vi.fn(ok) as any)) as Response;
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toMatch(/^\/login\?next=/);
    expect(context.cookies.deletes.map((d: { name: string }) => d.name)).toEqual([SESSION_COOKIE]);
    expect(context.locals.user).toBeUndefined();
  });

  it('rejects an expired session on the API with 401', async () => {
    const token = createSession(getDb(), USER, Date.now() - 31 * DAY);
    const context = googleContext('/api/vocabulary', cookieJar({ [SESSION_COOKIE]: token }));
    const res = (await onRequest(context, vi.fn(ok) as any)) as Response;
    expect(res.status).toBe(401);
  });

  it('rejects unknown and malformed session cookies', async () => {
    for (const value of ['x'.repeat(43), 'no-es-un-token', '']) {
      const context = googleContext('/api/vocabulary', cookieJar({ [SESSION_COOKIE]: value }));
      const res = (await onRequest(context, vi.fn(ok) as any)) as Response;
      expect(res.status).toBe(401);
    }
  });

  it('adds security headers to redirects, rejections and passthrough responses', async () => {
    const token = createSession(getDb(), USER);
    const responses = [
      (await onRequest(googleContext('/vocab'), vi.fn(ok) as any)) as Response,
      (await onRequest(googleContext('/api/vocabulary'), vi.fn(ok) as any)) as Response,
      (await onRequest(
        googleContext('/vocab', cookieJar({ [SESSION_COOKIE]: token })),
        vi.fn(ok) as any,
      )) as Response,
    ];
    for (const res of responses) {
      expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
      expect(res.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
      expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    }
  });

  it('copies a response with immutable headers instead of failing', async () => {
    const token = createSession(getDb(), USER);
    const redirect = () => Promise.resolve(Response.redirect('https://ejemplo.invalid/', 302));
    const res = (await onRequest(
      googleContext('/vocab', cookieJar({ [SESSION_COOKIE]: token })),
      redirect as any,
    )) as Response;
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe('https://ejemplo.invalid/');
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
  });
});

describe('getAuthMode', () => {
  it('is none without any auth variables', () => {
    expect(getAuthMode({})).toBe('none');
  });

  it('is basic when only APP_PASSWORD is set', () => {
    expect(getAuthMode({ APP_PASSWORD: SECRET })).toBe('basic');
  });

  it('is google when both Google variables are set, and wins over APP_PASSWORD', () => {
    expect(
      getAuthMode({
        GOOGLE_CLIENT_ID: 'id',
        GOOGLE_CLIENT_SECRET: 'secret',
        ALLOWED_EMAILS: USER.email,
        APP_PASSWORD: SECRET,
      }),
    ).toBe('google');
  });

  it('ignores a half-configured Google login and logs the problem once', async () => {
    vi.resetModules();
    const config = await import('../../src/lib/auth/config');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(config.getAuthMode({ GOOGLE_CLIENT_ID: 'id' })).toBe('none');
    expect(config.getAuthMode({ GOOGLE_CLIENT_ID: 'id', APP_PASSWORD: SECRET })).toBe('basic');
    expect(error).toHaveBeenCalledOnce();
  });

  it('stays google with an empty allowlist, denies everyone and logs the problem once', async () => {
    vi.resetModules();
    const config = await import('../../src/lib/auth/config');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const env = { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret', ALLOWED_EMAILS: '  ' };
    expect(config.getAuthMode(env)).toBe('google');
    expect(config.getAuthMode(env)).toBe('google');
    expect(error).toHaveBeenCalledOnce();
  });
});

describe('APP_URL, redirect URI and allowlist parsing', () => {
  it('builds the callback URI from APP_URL, dropping trailing slashes', () => {
    const request = new Request('http://localhost:4321/auth/google');
    expect(getRedirectUri(request, { APP_URL: 'https://tutor.example.com/' })).toBe(
      'https://tutor.example.com/auth/google/callback',
    );
  });

  it('falls back to the request origin when APP_URL is unset (development)', () => {
    const request = new Request('http://localhost:4321/auth/google');
    expect(getRedirectUri(request, {})).toBe('http://localhost:4321/auth/google/callback');
  });

  it('ignores an APP_URL that is not an absolute http(s) URL', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(getAppUrl({ APP_URL: 'tutor.example.com' })).toBeUndefined();
    expect(getAppUrl({ APP_URL: 'ftp://tutor.example.com' })).toBeUndefined();
  });

  it('normalises ALLOWED_EMAILS: trimmed, lowercase, no empty entries', () => {
    expect(parseAllowedEmails(' Alumno@Example.com , otra@example.com,, ')).toEqual([
      'alumno@example.com',
      'otra@example.com',
    ]);
    expect(parseAllowedEmails(undefined)).toEqual([]);
    expect(parseAllowedEmails('   ')).toEqual([]);
  });
});

describe('fail closed in production', () => {
  it('blocks every page and API with 503 when production has no auth configured', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    for (const path of [
      '/',
      '/api/vocabulary',
      '/admin',
      '/api/admin/feed',
      '/settings',
      // La ruta de idioma es pública, pero en producción sin auth sigue fallando cerrada.
      '/api/preferences',
    ]) {
      const next = vi.fn(ok);
      const res = (await onRequest({ request: reqTo(path) } as any, next as any)) as Response;
      expect(res.status, path).toBe(503);
      expect(next).not.toHaveBeenCalled();
    }
  });

  it('still answers /api/health so the platform does not restart the machine in a loop', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const next = vi.fn(ok);
    const res = (await onRequest({ request: reqTo('/api/health') } as any, next as any)) as Response;
    expect(res.status).toBe(200);
    expect(next).toHaveBeenCalledOnce();
  });

  it('treats a half-configured Google login (only the client id) as not configured: 503, not open', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    process.env.GOOGLE_CLIENT_ID = 'id-sin-secreto';
    const next = vi.fn(ok);
    const res = (await onRequest({ request: reqTo('/') } as any, next as any)) as Response;
    expect(res.status).toBe(503);
    expect(next).not.toHaveBeenCalled();
  });

  it('keeps working in production with APP_PASSWORD (basic) or Google configured', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    process.env.APP_PASSWORD = SECRET;
    const res = (await onRequest({ request: req() } as any, vi.fn(ok) as any)) as Response;
    expect(res.status).toBe(401);
  });

  it('stays open in development (local use without any auth)', async () => {
    vi.stubEnv('NODE_ENV', 'development');
    const res = (await onRequest({ request: reqTo('/') } as any, vi.fn(ok) as any)) as Response;
    expect(res.status).toBe(200);
  });
});
