/**
 * Sign-in with Auth0: OAuth 2.0 / OIDC with PKCE S256 (arctic) and access rules.
 * Access follows the shared policy (accessDenial in config.ts): open signup
 * (`ALLOW_PUBLIC_SIGNUP=1`), an email list (`ALLOWED_EMAILS`) and the owner.
 */
import { Auth0, decodeIdToken, generateCodeVerifier, generateState } from 'arctic';
import type { APIContext } from 'astro';
import { accessDenial, authCookieAttributes, type Auth0Settings, type Env, MAX_SUB_LENGTH } from './config';
import {
  type AuthErrorCode,
  NEXT_COOKIE,
  oauthCookieOptions,
  stateMatches,
} from './google';

export const AUTH0_STATE_COOKIE = 'auth0_oauth_state';
export const AUTH0_VERIFIER_COOKIE = 'auth0_code_verifier';
export const AUTH0_SCOPES = ['openid', 'email', 'profile'];

export class Auth0AuthError extends Error {
  readonly code: AuthErrorCode;

  constructor(code: AuthErrorCode, options?: { cause?: unknown }) {
    super(code, options);
    this.name = 'Auth0AuthError';
    this.code = code;
  }
}

export interface Auth0Identity {
  email: string;
  /** Auth0 subject (ID token `sub`), e.g. `google-oauth2|…` or `auth0|…`. */
  sub: string;
  name: string | null;
  picture: string | null;
}

export interface Auth0LoginConfig extends Pick<Auth0Settings, 'domain' | 'clientId' | 'clientSecret'> {
  redirectUri: string;
}

/** Step 1: Auth0 authorization URL with state and PKCE S256. */
export function startAuth0Login(
  config: Pick<Auth0LoginConfig, 'domain' | 'clientId' | 'clientSecret' | 'redirectUri'>,
  options: { screenHint?: 'signup' | 'login' } = {},
): { url: URL; state: string; codeVerifier: string } {
  const auth0 = new Auth0(config.domain, config.clientId, config.clientSecret, config.redirectUri);
  const state = generateState();
  const codeVerifier = generateCodeVerifier();
  const url = auth0.createAuthorizationURL(state, codeVerifier, AUTH0_SCOPES);
  if (options.screenHint) url.searchParams.set('screen_hint', options.screenHint);
  return { url, state, codeVerifier };
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Validates the claims of the ID token issued by Auth0 (it arrives directly over TLS from
 * `/oauth/token`, authenticated with client_secret, OIDC Core §3.1.3.7).
 */
export function verifyAuth0IdTokenClaims(
  claims: Record<string, unknown>,
  domain: string,
  clientId: string,
  nowMs: number = Date.now(),
): { email: string; sub: string; emailVerified: boolean; name: string | null; picture: string | null } {
  const expectedIssuer = `https://${domain}/`;
  const { iss, aud, azp, exp, email, sub } = claims;
  if (typeof iss !== 'string' || iss.toLowerCase() !== expectedIssuer.toLowerCase()) {
    throw new Auth0AuthError('exchange');
  }
  const audienceOk = aud === clientId || (Array.isArray(aud) && aud.includes(clientId) && azp === clientId);
  if (!audienceOk) throw new Auth0AuthError('exchange');
  if (typeof exp !== 'number' || !Number.isFinite(exp) || exp * 1000 <= nowMs) {
    throw new Auth0AuthError('exchange');
  }
  if (typeof email !== 'string' || email.trim() === '') throw new Auth0AuthError('exchange');
  if (typeof sub !== 'string' || sub.length === 0 || sub.length > MAX_SUB_LENGTH) {
    throw new Auth0AuthError('exchange');
  }
  return {
    email: email.trim().toLowerCase(),
    sub,
    emailVerified: claims.email_verified === true,
    name: nonEmptyString(claims.name) ?? nonEmptyString(claims.nickname),
    picture: nonEmptyString(claims.picture),
  };
}

/**
 * Step 2: exchanges the code with PKCE and returns the verified identity. An unverified email
 * is refused before the access policy (accessDenial) is asked.
 */
export async function completeAuth0Login(
  config: Auth0LoginConfig,
  input: { code: string; codeVerifier: string },
  nowMs: number = Date.now(),
  env: Env = process.env,
): Promise<Auth0Identity> {
  const auth0 = new Auth0(config.domain, config.clientId, config.clientSecret, config.redirectUri);
  let claims: Record<string, unknown>;
  try {
    const tokens = await auth0.validateAuthorizationCode(input.code, input.codeVerifier);
    claims = decodeIdToken(tokens.idToken()) as Record<string, unknown>;
  } catch (cause) {
    throw new Auth0AuthError('exchange', { cause });
  }
  const identity = verifyAuth0IdTokenClaims(claims, config.domain, config.clientId, nowMs);
  if (!identity.emailVerified) throw new Auth0AuthError('unverified');
  const denial = accessDenial(identity, env);
  if (denial) throw new Auth0AuthError(denial);
  return { email: identity.email, sub: identity.sub, name: identity.name, picture: identity.picture };
}

/** Auth0 logout URL, which also clears the tenant's SSO session. */
export function buildAuth0LogoutUrl(
  config: Pick<Auth0Settings, 'domain' | 'clientId'>,
  returnTo: string,
): string {
  const url = new URL(`https://${config.domain}/v2/logout`);
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('returnTo', returnTo);
  return url.toString();
}

type Cookies = APIContext['cookies'];

export function clearAuth0Cookies(cookies: Cookies, appUrl: string | undefined): void {
  const attributes = authCookieAttributes(appUrl);
  cookies.delete(AUTH0_STATE_COOKIE, attributes);
  cookies.delete(AUTH0_VERIFIER_COOKIE, attributes);
  cookies.delete(NEXT_COOKIE, attributes);
}

export { oauthCookieOptions, stateMatches };
