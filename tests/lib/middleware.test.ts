import { describe, it, expect, afterEach, vi } from 'vitest';
import { checkAuth, onRequest } from '../../src/middleware';

const SECRET = 'secreto';

function basic(user: string, pass: string): string {
  return `Basic ${Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')}`;
}

function req(headers: Record<string, string> = {}, host = 'localhost:4321'): Request {
  return new Request(`http://${host}/api/chat`, { headers: { host, ...headers } });
}

const ok = () => Promise.resolve(new Response('contenido', { status: 200 }));

afterEach(() => {
  delete process.env.APP_PASSWORD;
  delete process.env.APP_USER;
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
