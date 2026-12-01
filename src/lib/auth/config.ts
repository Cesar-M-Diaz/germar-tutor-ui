/**
 * Authentication configuration. Everything is read from the environment on each call (not at
 * import time), so tests can set process.env.
 *
 * Modes, in priority order (see getAuthMode):
 * - 'auth0': AUTH0_DOMAIN, AUTH0_CLIENT_ID and AUTH0_CLIENT_SECRET. With
 *   ALLOW_PUBLIC_SIGNUP=1 any verified account gets in; otherwise only
 *   ALLOWED_EMAILS and OWNER_EMAIL.
 * - 'google': GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET. Only accounts in
 *   ALLOWED_EMAILS get in (or any verified account if ALLOW_PUBLIC_SIGNUP=1).
 * - 'basic': APP_PASSWORD (HTTP Basic, see checkAuth in src/middleware.ts).
 * - 'none': no access configured (local development).
 */
import { getOwnerEmail } from './user';

export type AuthMode = 'auth0' | 'google' | 'basic' | 'none';

/** Shape of process.env: any variable may be missing. */
export type Env = Record<string, string | undefined>;

export interface GoogleSettings {
  clientId: string;
  clientSecret: string;
  /** Allowed emails, in lowercase and without spaces. */
  allowedEmails: string[];
  allowPublicSignup?: boolean;
}

export interface Auth0Settings {
  /** Tenant domain without scheme or slashes (e.g. "my-tenant.eu.auth0.com"). */
  domain: string;
  clientId: string;
  clientSecret: string;
  allowedEmails: string[];
  allowPublicSignup: boolean;
  ownerEmail: string | null;
}

/** Path of the Google OAuth callback. It must match the URI registered in Google Cloud. */
export const CALLBACK_PATH = '/auth/google/callback';
/** Path of the Auth0 OAuth callback. It must match Allowed Callback URLs in Auth0. */
export const AUTH0_CALLBACK_PATH = '/auth/auth0/callback';

const reported = new Set<string>();

/** Logs a configuration problem once per process. */
function reportOnce(key: string, message: string): void {
  if (reported.has(key)) return;
  reported.add(key);
  console.error(message);
}

function clean(value: string | undefined): string {
  return (value ?? '').trim();
}

/** ALLOWED_EMAILS: comma-separated list → lowercase emails, without empty entries. */
export function parseAllowedEmails(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter((email) => email.length > 0);
}

/** ALLOW_PUBLIC_SIGNUP=1|true allows open signup with a verified email. */
export function isPublicSignupAllowed(env: Env = process.env): boolean {
  const raw = clean(env.ALLOW_PUBLIC_SIGNUP).toLowerCase();
  return raw === '1' || raw === 'true';
}

function normalizeAuth0Domain(raw: string): string {
  const stripped = raw
    .replace(/^https?:\/\//i, '')
    .replace(/\/+.*$/, '')
    .trim()
    .toLowerCase();
  // Valid hostnames only (no spaces, slashes or credentials).
  return /^[a-z0-9.-]+$/.test(stripped) && stripped.includes('.') ? stripped : '';
}

/** Auth0 settings, or null if domain, clientId or clientSecret is missing. */
export function getAuth0Settings(env: Env = process.env): Auth0Settings | null {
  const domain = normalizeAuth0Domain(clean(env.AUTH0_DOMAIN));
  const clientId = clean(env.AUTH0_CLIENT_ID);
  const clientSecret = clean(env.AUTH0_CLIENT_SECRET);
  if (!domain || !clientId || !clientSecret) return null;
  return {
    domain,
    clientId,
    clientSecret,
    allowedEmails: parseAllowedEmails(env.ALLOWED_EMAILS),
    allowPublicSignup: isPublicSignupAllowed(env),
    ownerEmail: getOwnerEmail(env),
  };
}

/** Google settings, or null if the client id or secret is missing. */
export function getGoogleSettings(env: Env = process.env): GoogleSettings | null {
  const clientId = clean(env.GOOGLE_CLIENT_ID);
  const clientSecret = clean(env.GOOGLE_CLIENT_SECRET);
  if (!clientId || !clientSecret) return null;
  return {
    clientId,
    clientSecret,
    allowedEmails: parseAllowedEmails(env.ALLOWED_EMAILS),
    allowPublicSignup: isPublicSignupAllowed(env),
  };
}

/**
 * Active access mode: auth0 → google → basic → none.
 */
export function getAuthMode(env: Env = process.env): AuthMode {
  const auth0 = getAuth0Settings(env);
  if (auth0) {
    if (!auth0.allowPublicSignup && auth0.allowedEmails.length === 0 && !auth0.ownerEmail) {
      reportOnce(
        'empty-auth0-access',
        '[auth] Auth0 is enabled without ALLOW_PUBLIC_SIGNUP=1 or ALLOWED_EMAILS/OWNER_EMAIL: nobody can sign in.',
      );
    }
    return 'auth0';
  }
  if (clean(env.AUTH0_DOMAIN) || clean(env.AUTH0_CLIENT_ID) || clean(env.AUTH0_CLIENT_SECRET)) {
    reportOnce(
      'partial-auth0',
      '[auth] AUTH0_DOMAIN, AUTH0_CLIENT_ID and AUTH0_CLIENT_SECRET must be set together: Auth0 is disabled.',
    );
  }

  const google = getGoogleSettings(env);
  if (google) {
    if (!google.allowPublicSignup && google.allowedEmails.length === 0) {
      reportOnce(
        'empty-allowlist',
        '[auth] ALLOWED_EMAILS is empty: with Google sign-in enabled, nobody can sign in.',
      );
    }
    return 'google';
  }
  if (clean(env.GOOGLE_CLIENT_ID) || clean(env.GOOGLE_CLIENT_SECRET)) {
    reportOnce(
      'partial-google',
      '[auth] GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set together: Google sign-in is disabled.',
    );
  }
  return env.APP_PASSWORD ? 'basic' : 'none';
}

/**
 * APP_URL without trailing slashes, or undefined if it is not set. If it is not an
 * absolute http(s) URL it is ignored and a warning is logged once.
 */
export function getAppUrl(env: Env = process.env): string | undefined {
  const raw = clean(env.APP_URL);
  if (!raw) return undefined;
  let valid = false;
  try {
    valid = ['http:', 'https:'].includes(new URL(raw).protocol);
  } catch {
    valid = false;
  }
  if (!valid) {
    reportOnce('invalid-app-url', '[auth] APP_URL is not a valid absolute http(s) URL: it is ignored.');
    return undefined;
  }
  return raw.replace(/\/+$/, '');
}

/**
 * Redirect URI for Google: APP_URL + /auth/google/callback. Without APP_URL the
 * request origin is used (development). In production a warning is logged, because it will almost never
 * match the one registered in Google.
 */
export function getRedirectUri(
  request: Request,
  env: Env = process.env,
  callbackPath: string = CALLBACK_PATH,
): string {
  const appUrl = getAppUrl(env);
  if (appUrl) return `${appUrl}${callbackPath}`;
  if (env.NODE_ENV === 'production') {
    reportOnce(
      'missing-app-url',
      '[auth] APP_URL is not set in production: the redirect URI uses the request origin and will not match the one registered with the OAuth provider.',
    );
  }
  return `${new URL(request.url).origin}${callbackPath}`;
}

/** Secure on the auth cookies: when APP_URL is https or the build is a production build. */
export function isSecureCookies(appUrl: string | undefined, env: Env = process.env): boolean {
  return /^https:\/\//i.test(appUrl ?? '') || env.NODE_ENV === 'production';
}

/**
 * Common attributes of the auth cookies. To clear a cookie, only these are used
 * (no maxAge or expires).
 */
export function authCookieAttributes(appUrl: string | undefined, env: Env = process.env) {
  return {
    httpOnly: true as const,
    sameSite: 'lax' as const,
    secure: isSecureCookies(appUrl, env),
    path: '/' as const,
  };
}
