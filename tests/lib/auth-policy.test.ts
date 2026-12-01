import { afterEach, describe, expect, it, vi } from 'vitest';
import { accessDenial, getOwnerSub, isEmailAllowed, isProduction, isSecureCookies } from '../../src/lib/auth/config';
import { authRouteNotFound, requireAuthMode } from '../../src/lib/auth/routeMode';
import { ANONYMOUS_USER_ID, DEFAULT_USER_ID, requestUser } from '../../src/lib/auth/user';

const OWNER = 'dueno@example.com';
const OWNER_SUB = 'google-oauth2|112233';
const GOOGLE = { GOOGLE_CLIENT_ID: 'client-id', GOOGLE_CLIENT_SECRET: 'client-secret', ALLOWED_EMAILS: OWNER };
const AUTH0 = { AUTH0_DOMAIN: 'mi-tenant.eu.auth0.com', AUTH0_CLIENT_ID: 'cid-123', AUTH0_CLIENT_SECRET: 'sec-456' };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('isEmailAllowed (the access policy)', () => {
  it('admits the owner, the listed emails in any case, and nobody else', () => {
    const env = { OWNER_EMAIL: OWNER, ALLOWED_EMAILS: ' Amiga@Example.com ,otra@example.com,, ' };
    expect(isEmailAllowed(OWNER, env)).toBe(true);
    expect(isEmailAllowed('AMIGA@example.com', env)).toBe(true);
    expect(isEmailAllowed('otra@example.com', env)).toBe(true);
    expect(isEmailAllowed('intruso@example.com', env)).toBe(false);
    expect(isEmailAllowed('   ', env)).toBe(false);
  });

  it('takes the first ALLOWED_EMAILS entry as the owner when OWNER_EMAIL is not set', () => {
    const env = { ALLOWED_EMAILS: 'primero@example.com, segundo@example.com' };
    expect(isEmailAllowed('primero@example.com', env)).toBe(true);
    expect(isEmailAllowed('segundo@example.com', env)).toBe(true);
  });

  it('admits any account only when ALLOW_PUBLIC_SIGNUP is 1 or true', () => {
    expect(isEmailAllowed('cualquiera@example.com', { ALLOW_PUBLIC_SIGNUP: 'true' })).toBe(true);
    expect(isEmailAllowed('cualquiera@example.com', { ALLOW_PUBLIC_SIGNUP: '1' })).toBe(true);
    expect(isEmailAllowed('cualquiera@example.com', { ALLOW_PUBLIC_SIGNUP: 'no' })).toBe(false);
    expect(isEmailAllowed('cualquiera@example.com', { ALLOWED_EMAILS: '' })).toBe(false);
  });
});

describe('accessDenial', () => {
  it('returns null for an allowed identity and not_allowed for everybody else', () => {
    expect(accessDenial({ email: OWNER, sub: null }, { ALLOWED_EMAILS: OWNER })).toBeNull();
    expect(accessDenial({ email: 'intruso@example.com', sub: OWNER_SUB }, { ALLOWED_EMAILS: OWNER })).toBe(
      'not_allowed',
    );
  });

  it('requires the pinned subject for the owner email when OWNER_SUB is set', () => {
    const env = { OWNER_EMAIL: OWNER, OWNER_SUB };
    expect(accessDenial({ email: OWNER, sub: OWNER_SUB }, env)).toBeNull();
    expect(accessDenial({ email: OWNER, sub: 'auth0|otra-persona' }, env)).toBe('owner_mismatch');
    expect(accessDenial({ email: OWNER, sub: null }, env)).toBe('owner_mismatch');
  });

  it('does not constrain the subject of other accounts', () => {
    const env = { OWNER_EMAIL: OWNER, OWNER_SUB, ALLOWED_EMAILS: 'amiga@example.com' };
    expect(accessDenial({ email: 'amiga@example.com', sub: 'auth0|amiga' }, env)).toBeNull();
  });

  it('keeps recognising the owner by email alone when OWNER_SUB is not set', () => {
    expect(accessDenial({ email: OWNER, sub: 'auth0|cualquiera' }, { OWNER_EMAIL: OWNER })).toBeNull();
  });
});

describe('getOwnerSub', () => {
  it('reads OWNER_SUB trimmed, or null when it is empty or missing', () => {
    expect(getOwnerSub({ OWNER_SUB: '  auth0|65a1  ' })).toBe('auth0|65a1');
    expect(getOwnerSub({ OWNER_SUB: '   ' })).toBeNull();
    expect(getOwnerSub({})).toBeNull();
  });
});

describe('isProduction and the Secure cookies', () => {
  it('is production when the build says so or NODE_ENV does, either one alone', () => {
    expect(isProduction({}, true)).toBe(true);
    expect(isProduction({ NODE_ENV: 'production' }, false)).toBe(true);
    expect(isProduction({ NODE_ENV: 'development' }, false)).toBe(false);
    expect(isProduction({}, false)).toBe(false);
  });

  it('is Secure over https, and in production whatever the runtime variable says', () => {
    expect(isSecureCookies(undefined, {}, true)).toBe(true);
    expect(isSecureCookies('https://tutor.example.com', { NODE_ENV: 'development' }, false)).toBe(true);
    expect(isSecureCookies('http://localhost:4321', { NODE_ENV: 'development' }, false)).toBe(false);
  });
});

describe('requestUser', () => {
  it('is anonymous without a session in auth0 and google modes, so it owns no data', () => {
    const anonymous = { userId: ANONYMOUS_USER_ID, isOwner: false, email: null };
    expect(requestUser({}, AUTH0)).toEqual(anonymous);
    expect(requestUser(undefined, GOOGLE)).toEqual(anonymous);
    expect(requestUser(null, GOOGLE)).toEqual(anonymous);
  });

  it('falls back to the owner without a session in basic and none modes', () => {
    const owner = { userId: DEFAULT_USER_ID, isOwner: true, email: null };
    expect(requestUser({}, { APP_PASSWORD: 'secreto' })).toEqual(owner);
    expect(requestUser({}, {})).toEqual(owner);
    expect(requestUser(null, {})).toEqual(owner);
  });

  it('uses the session user when there is one, in any mode', () => {
    const locals = {
      user: { email: 'amiga@example.com', name: null, picture: null, userId: 'amiga@example.com', isOwner: false },
    };
    expect(requestUser(locals, GOOGLE)).toEqual({ userId: 'amiga@example.com', isOwner: false, email: 'amiga@example.com' });
  });

  it('never gives the owner context to a session user with isOwner false', () => {
    const locals = {
      user: { email: OWNER, name: null, picture: null, userId: 'amiga@example.com', isOwner: false },
    };
    expect(requestUser(locals, GOOGLE).isOwner).toBe(false);
  });
});

describe('requireAuthMode', () => {
  it('lets a route run in its own mode and answers 404 in any other', async () => {
    expect(requireAuthMode('google', GOOGLE)).toBeNull();
    expect(requireAuthMode('auth0', GOOGLE)?.status).toBe(404);
    expect(requireAuthMode('google', AUTH0)?.status).toBe(404);
    expect(requireAuthMode('google', {})?.status).toBe(404);
    const denied = authRouteNotFound();
    expect(denied.status).toBe(404);
    expect(await denied.text()).toBe('Not Found');
  });
});

describe('OWNER_SUB advice (logged once per process)', () => {
  it('warns in production when there is an owner but no OWNER_SUB, once', async () => {
    vi.resetModules();
    const config = await import('../../src/lib/auth/config');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const env = { ...AUTH0, NODE_ENV: 'production', OWNER_EMAIL: OWNER };
    expect(config.getAuthMode(env)).toBe('auth0');
    expect(config.getAuthMode(env)).toBe('auth0');
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0][0])).toContain('OWNER_SUB');
  });

  it('stays silent outside production and when OWNER_SUB is set', async () => {
    vi.resetModules();
    const config = await import('../../src/lib/auth/config');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    config.getAuthMode({ ...AUTH0, OWNER_EMAIL: OWNER });
    config.getAuthMode({ ...AUTH0, NODE_ENV: 'production', OWNER_EMAIL: OWNER, OWNER_SUB });
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns when OWNER_SUB is set but there is no owner to pin', async () => {
    vi.resetModules();
    const config = await import('../../src/lib/auth/config');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(config.getAuthMode({ ...GOOGLE, ALLOWED_EMAILS: '', ALLOW_PUBLIC_SIGNUP: '1', OWNER_SUB })).toBe('google');
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0][0])).toContain('OWNER_SUB');
  });
});
