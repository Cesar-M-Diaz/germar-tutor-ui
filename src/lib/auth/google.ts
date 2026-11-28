/**
 * Inicio de sesión con Google: OAuth 2.0 con PKCE (arctic) y reglas de acceso.
 * Los pasos HTTP viven en src/pages/auth/*; aquí está la lógica testeable.
 */
import { Google, decodeIdToken, generateCodeVerifier, generateState } from 'arctic';
import type { APIContext } from 'astro';
import { timingSafeEqual } from 'node:crypto';
import { authCookieAttributes, type GoogleSettings } from './config';

/** Cookies de un solo uso del flujo OAuth. */
export const OAUTH_STATE_COOKIE = 'google_oauth_state';
export const OAUTH_VERIFIER_COOKIE = 'google_code_verifier';
/** Ruta a la que volver tras el login (ya sanitizada al guardarla). */
export const NEXT_COOKIE = 'auth_next';

const OAUTH_COOKIE_MAX_AGE_SECONDS = 10 * 60;
export const GOOGLE_SCOPES = ['openid', 'email', 'profile'];
const GOOGLE_ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);

/** Códigos que ve el usuario en /login?error=… (nunca texto del proveedor). */
export type AuthErrorCode = 'state' | 'exchange' | 'unverified' | 'not_allowed';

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
  name: string | null;
  picture: string | null;
}

export interface GoogleLoginConfig extends GoogleSettings {
  redirectUri: string;
}

/** Paso 1: URL de autorización de Google con state y reto PKCE (S256). */
export function startGoogleLogin(
  config: Pick<GoogleLoginConfig, 'clientId' | 'clientSecret' | 'redirectUri'>,
): { url: URL; state: string; codeVerifier: string } {
  const google = new Google(config.clientId, config.clientSecret, config.redirectUri);
  const state = generateState();
  const codeVerifier = generateCodeVerifier();
  return { url: google.createAuthorizationURL(state, codeVerifier, GOOGLE_SCOPES), state, codeVerifier };
}

/** Compara en tiempo constante el state recibido con el que guarda la cookie. */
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
 * Valida los claims del ID token. No se verifica la firma: el token llega directamente
 * del endpoint de tokens de Google por TLS, autenticado con el client secret
 * (OIDC Core 3.1.3.7). Un fallo aquí es 'exchange'.
 */
export function verifyIdTokenClaims(
  claims: Record<string, unknown>,
  clientId: string,
  nowMs: number = Date.now(),
): { email: string; emailVerified: boolean; name: string | null; picture: string | null } {
  const { iss, aud, azp, exp, email } = claims;
  if (typeof iss !== 'string' || !GOOGLE_ISSUERS.has(iss)) throw new GoogleAuthError('exchange');
  const audienceOk = aud === clientId || (Array.isArray(aud) && aud.includes(clientId) && azp === clientId);
  if (!audienceOk) throw new GoogleAuthError('exchange');
  if (typeof exp !== 'number' || !Number.isFinite(exp) || exp * 1000 <= nowMs) {
    throw new GoogleAuthError('exchange');
  }
  if (typeof email !== 'string' || email.trim() === '') throw new GoogleAuthError('exchange');
  return {
    email: email.trim().toLowerCase(),
    emailVerified: claims.email_verified === true,
    name: nonEmptyString(claims.name),
    picture: nonEmptyString(claims.picture),
  };
}

/** La cuenta figura en ALLOWED_EMAILS. Con la lista vacía, nadie. */
export function isEmailAllowed(email: string, allowedEmails: readonly string[]): boolean {
  const normalized = email.trim().toLowerCase();
  return allowedEmails.some((allowed) => allowed.trim().toLowerCase() === normalized);
}

/**
 * Paso 2: canjea el código (con el code_verifier de la cookie) y decide el acceso.
 * Lanza GoogleAuthError; su código es el que se muestra en /login?error=….
 */
export async function completeGoogleLogin(
  config: GoogleLoginConfig,
  input: { code: string; codeVerifier: string },
  nowMs: number = Date.now(),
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
  if (!config.allowPublicSignup && !isEmailAllowed(identity.email, config.allowedEmails)) {
    throw new GoogleAuthError('not_allowed');
  }
  return { email: identity.email, name: identity.name, picture: identity.picture };
}

const NEXT_BASE = 'http://next.invalid';
const NEXT_MAX_LENGTH = 2048;

/**
 * Ruta a la que volver tras el login, o null si no es segura. Solo se aceptan rutas
 * relativas al propio sitio. Quedan fuera: "//host", "/\host" (el navegador lo trata
 * como "//host"), URLs absolutas, espacios y caracteres de control, y las rutas de
 * autenticación (bucles).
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
  // La normalización puede volver una ruta de "//" (p. ej. "/.//host"): se comprueba otra vez.
  if (url.origin !== NEXT_BASE || url.pathname.startsWith('//')) return null;
  if (url.pathname === '/login' || url.pathname === '/auth' || url.pathname.startsWith('/auth/')) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

type Cookies = APIContext['cookies'];

/** Atributos de las cookies de vida corta del flujo (10 minutos). */
export function oauthCookieOptions(appUrl: string | undefined) {
  return { ...authCookieAttributes(appUrl), maxAge: OAUTH_COOKIE_MAX_AGE_SECONDS };
}

/** Borra las cookies de un solo uso del flujo. Se llama en todos los caminos del callback. */
export function clearOauthCookies(cookies: Cookies, appUrl: string | undefined): void {
  const attributes = authCookieAttributes(appUrl);
  cookies.delete(OAUTH_STATE_COOKIE, attributes);
  cookies.delete(OAUTH_VERIFIER_COOKIE, attributes);
  cookies.delete(NEXT_COOKIE, attributes);
}
