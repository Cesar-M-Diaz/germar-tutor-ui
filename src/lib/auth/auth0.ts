/**
 * Inicio de sesión con Auth0: OAuth 2.0 / OIDC con PKCE S256 (arctic) y reglas de acceso.
 * Soporta registro abierto (`ALLOW_PUBLIC_SIGNUP=1`) o lista de correos (`ALLOWED_EMAILS`).
 */
import { Auth0, decodeIdToken, generateCodeVerifier, generateState } from 'arctic';
import type { APIContext } from 'astro';
import { authCookieAttributes, type Auth0Settings } from './config';
import {
  type AuthErrorCode,
  isEmailAllowed,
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
  name: string | null;
  picture: string | null;
}

export interface Auth0LoginConfig extends Auth0Settings {
  redirectUri: string;
}

/** Paso 1: URL de autorización de Auth0 con state y PKCE S256. */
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
 * Valida los claims del ID token emitido por Auth0 (llega directo por TLS desde
 * `/oauth/token` autenticado con client_secret, OIDC Core §3.1.3.7).
 */
export function verifyAuth0IdTokenClaims(
  claims: Record<string, unknown>,
  domain: string,
  clientId: string,
  nowMs: number = Date.now(),
): { email: string; emailVerified: boolean; name: string | null; picture: string | null } {
  const expectedIssuer = `https://${domain}/`;
  const { iss, aud, azp, exp, email } = claims;
  if (typeof iss !== 'string' || iss.toLowerCase() !== expectedIssuer.toLowerCase()) {
    throw new Auth0AuthError('exchange');
  }
  const audienceOk = aud === clientId || (Array.isArray(aud) && aud.includes(clientId) && azp === clientId);
  if (!audienceOk) throw new Auth0AuthError('exchange');
  if (typeof exp !== 'number' || !Number.isFinite(exp) || exp * 1000 <= nowMs) {
    throw new Auth0AuthError('exchange');
  }
  if (typeof email !== 'string' || email.trim() === '') throw new Auth0AuthError('exchange');
  return {
    email: email.trim().toLowerCase(),
    emailVerified: claims.email_verified === true,
    name: nonEmptyString(claims.name) ?? nonEmptyString(claims.nickname),
    picture: nonEmptyString(claims.picture),
  };
}

/** Decide si el correo tiene acceso según política de registro abierto / lista permitida / propietario. */
export function isAuth0EmailAllowed(
  email: string,
  config: Pick<Auth0Settings, 'allowPublicSignup' | 'allowedEmails' | 'ownerEmail'>,
): boolean {
  if (config.allowPublicSignup) return true;
  const normalized = email.trim().toLowerCase();
  if (config.ownerEmail && normalized === config.ownerEmail) return true;
  return isEmailAllowed(normalized, config.allowedEmails);
}

/** Paso 2: canjea el código con PKCE y devuelve la identidad verificada. */
export async function completeAuth0Login(
  config: Auth0LoginConfig,
  input: { code: string; codeVerifier: string },
  nowMs: number = Date.now(),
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
  if (!isAuth0EmailAllowed(identity.email, config)) throw new Auth0AuthError('not_allowed');
  return { email: identity.email, name: identity.name, picture: identity.picture };
}

/** URL de cierre de sesión en Auth0 para limpiar también la sesión SSO del tenant. */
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
