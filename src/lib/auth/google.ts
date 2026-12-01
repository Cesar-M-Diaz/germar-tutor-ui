/**
 * Sign-in with Google: OAuth 2.0 with PKCE (arctic) and access rules.
 * The HTTP steps live in src/pages/auth/*; the testable logic is here.
 */
import { Google, decodeIdToken, generateCodeVerifier, generateState } from 'arctic';
import type { APIContext } from 'astro';
import { timingSafeEqual } from 'node:crypto';
import { accessDenial, authCookieAttributes, type Env, type GoogleSettings, MAX_SUB_LENGTH } from './config';

/** Single-use cookies of the OAuth flow. */
export const OAUTH_STATE_COOKIE = 'google_oauth_state';
export const OAUTH_VERIFIER_COOKIE = 'google_code_verifier';
/** Path to return to after login (already sanitized when it was stored). */
export const NEXT_COOKIE = 'auth_next';

const OAUTH_COOKIE_MAX_AGE_SECONDS = 10 * 60;
export const GOOGLE_SCOPES = ['openid', 'email', 'profile'];
const GOOGLE_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);

/** Codes the user sees at /login?error=… (never provider text). */
export type AuthErrorCode = 'state' | 'exchange' | 'unverified' | 'not_allowed' | 'owner_mismatch';

export class GoogleAuthError extends Error {
  readonly code: AuthErrorCode;

  constructor(code: AuthErrorCode, options?: { cause?: unknown }) {
    super(code, options);
    this.name = 'GoogleAuthError';
    this.code = code;
  }
}

export interface GoogleIdentity {
  email: string;
  /** Google account subject (ID token `sub`), stable for the account. */
  sub: string;
  name: string | null;
  picture: string | null;
}

export interface GoogleLoginConfig extends Pick<GoogleSettings, 'clientId' | 'clientSecret'> {
  redirectUri: string;
}

/** Step 1: Google authorization URL with state and PKCE challenge (S256). */
export function startGoogleLogin(
  config: Pick<GoogleLoginConfig, 'clientId' | 'clientSecret' | 'redirectUri'>,
): { url: URL; state: string; codeVerifier: string } {
  const google = new Google(config.clientId, config.clientSecret, config.redirectUri);
  const state = generateState();
  const codeVerifier = generateCodeVerifier();
  return { url: google.createAuthorizationURL(state, codeVerifier, GOOGLE_SCOPES), state, codeVerifier };
}

/** Compares the received state with the one stored in the cookie in constant time. */
export function stateMatches(received: string | null | undefined, expected: string | null | undefined): boolean {
  if (!received || !expected) return false;
  const a = Buffer.from(received, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Validates the ID token claims. The signature is not verified: the token arrives directly
 * from Google's token endpoint over TLS, authenticated with the client secret
 * (OIDC Core 3.1.3.7). A failure here is 'exchange'.
 */
export function verifyIdTokenClaims(
  claims: Record<string, unknown>,
  clientId: string,
  nowMs: number = Date.now(),
): { email: string; sub: string; emailVerified: boolean; name: string | null; picture: string | null } {
  const { iss, aud, azp, exp, email, sub } = claims;
  if (typeof iss !== 'string' || !GOOGLE_ISSUERS.has(iss)) throw new GoogleAuthError('exchange');
  const audienceOk = aud === clientId || (Array.isArray(aud) && aud.includes(clientId) && azp === clientId);
  if (!audienceOk) throw new GoogleAuthError('exchange');
  if (typeof exp !== 'number' || !Number.isFinite(exp) || exp * 1000 <= nowMs) {
    throw new GoogleAuthError('exchange');
  }
  if (typeof email !== 'string' || email.trim() === '') throw new GoogleAuthError('exchange');
  if (typeof sub !== 'string' || sub.length === 0 || sub.length > MAX_SUB_LENGTH) {
    throw new GoogleAuthError('exchange');
  }
  return {
    email: email.trim().toLowerCase(),
    sub,
    emailVerified: claims.email_verified === true,
    name: nonEmptyString(claims.name),
    picture: nonEmptyString(claims.picture),
  };
}

/**
 * Step 2: exchanges the code (with the code_verifier from the cookie) and decides access
 * with the shared policy (accessDenial). Throws GoogleAuthError; its code is the one shown at
 * /login?error=….
 */
export async function completeGoogleLogin(
  config: GoogleLoginConfig,
  input: { code: string; codeVerifier: string },
  nowMs: number = Date.now(),
  env: Env = process.env,
): Promise<GoogleIdentity> {
  const google = new Google(config.clientId, config.clientSecret, config.redirectUri);
  let claims: Record<string, unknown>;
  try {
    const tokens = await google.validateAuthorizationCode(input.code, input.codeVerifier);
    claims = decodeIdToken(tokens.idToken()) as Record<string, unknown>;
  } catch (cause) {
    throw new GoogleAuthError('exchange', { cause });
  }
  const identity = verifyIdTokenClaims(claims, config.clientId, nowMs);
  if (!identity.emailVerified) throw new GoogleAuthError('unverified');
  const denial = accessDenial(identity, env);
  if (denial) throw new GoogleAuthError(denial);
  return { email: identity.email, sub: identity.sub, name: identity.name, picture: identity.picture };
}

const NEXT_BASE = 'http://next.invalid';
const NEXT_MAX_LENGTH = 2048;

/**
 * Path to return to after login, or null if it is not safe. Only paths relative to
 * the site itself are accepted. Rejected: "//host", "/\host" (the browser treats it
 * as "//host"), absolute URLs, spaces and control characters, and the auth paths
 * (loops).
 */
export function sanitizeNextPath(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > NEXT_MAX_LENGTH) return null;
  if (!raw.startsWith('/') || raw.startsWith('//')) return null;
  if (/[\\\s\u0000-\u001f\u007f]/.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw, NEXT_BASE);
  } catch {
    return null;
  }
  // Normalization can turn a path into one starting with "//" (e.g. "/.//host"): check again.
  if (url.origin !== NEXT_BASE || url.pathname.startsWith('//')) return null;
  if (url.pathname === '/login' || url.pathname === '/auth' || url.pathname.startsWith('/auth/')) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

type Cookies = APIContext['cookies'];

/** Attributes of the flow's short-lived cookies (10 minutes). */
export function oauthCookieOptions(appUrl: string | undefined) {
  return { ...authCookieAttributes(appUrl), maxAge: OAUTH_COOKIE_MAX_AGE_SECONDS };
}

/** Clears the flow's single-use cookies. Called on every path of the callback. */
export function clearOauthCookies(cookies: Cookies, appUrl: string | undefined): void {
  const attributes = authCookieAttributes(appUrl);
  cookies.delete(OAUTH_STATE_COOKIE, attributes);
  cookies.delete(OAUTH_VERIFIER_COOKIE, attributes);
  cookies.delete(NEXT_COOKIE, attributes);
}
