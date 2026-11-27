import type { APIRoute } from 'astro';
import { getDb } from '../../../lib/database';
import { getAppUrl, getGoogleSettings, getRedirectUri } from '../../../lib/auth/config';
import {
  createSession,
  invalidateSession,
  SESSION_COOKIE,
  sessionCookieOptions,
} from '../../../lib/auth/sessions';
import {
  type AuthErrorCode,
  clearOauthCookies,
  completeGoogleLogin,
  GoogleAuthError,
  type GoogleIdentity,
  NEXT_COOKIE,
  OAUTH_STATE_COOKIE,
  OAUTH_VERIFIER_COOKIE,
  sanitizeNextPath,
  stateMatches,
} from '../../../lib/auth/google';
import { methodNotAllowed } from '../../../lib/api';

function redirectTo(location: string): Response {
  return new Response(null, { status: 302, headers: { Location: location } });
}

/** GET /auth/google/callback — vuelve de Google: valida state, canjea el código y abre sesión. */
export const GET: APIRoute = async ({ request, cookies }) => {
  const appUrl = getAppUrl(process.env);
  const url = new URL(request.url);

  // Se leen antes de borrarlas: las cookies del flujo sirven una sola vez.
  const expectedState = cookies.get(OAUTH_STATE_COOKIE)?.value;
  const codeVerifier = cookies.get(OAUTH_VERIFIER_COOKIE)?.value;
  const nextCookie = cookies.get(NEXT_COOKIE)?.value;
  clearOauthCookies(cookies, appUrl);

  const settings = getGoogleSettings(process.env);
  if (!settings) return redirectTo('/login');

  const fail = (code: AuthErrorCode) => redirectTo(`/login?error=${code}`);

  if (!stateMatches(url.searchParams.get('state'), expectedState) || !codeVerifier) return fail('state');
  const code = url.searchParams.get('code');
  if (!code) return fail('exchange');

  let identity: GoogleIdentity;
  try {
    identity = await completeGoogleLogin(
      { ...settings, redirectUri: getRedirectUri(request, process.env) },
      { code, codeVerifier },
    );
  } catch (error) {
    const reason: AuthErrorCode = error instanceof GoogleAuthError ? error.code : 'exchange';
    console.warn(`[auth] inicio de sesión rechazado: ${reason}`);
    return fail(reason);
  }

  // Un inicio de sesión nuevo sustituye la sesión que hubiera en este navegador.
  const db = getDb();
  invalidateSession(db, cookies.get(SESSION_COOKIE)?.value);
  const token = createSession(db, identity);
  cookies.set(SESSION_COOKIE, token, sessionCookieOptions(appUrl));
  return redirectTo(sanitizeNextPath(nextCookie) ?? '/');
};

export const ALL: APIRoute = () => methodNotAllowed(['GET']);
