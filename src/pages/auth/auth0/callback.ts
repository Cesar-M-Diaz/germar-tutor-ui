import type { APIRoute } from 'astro';
import { getDb } from '../../../lib/database';
import {
  AUTH0_CALLBACK_PATH,
  getAppUrl,
  getAuth0Settings,
  getRedirectUri,
} from '../../../lib/auth/config';
import {
  createSession,
  invalidateSession,
  SESSION_COOKIE,
  sessionCookieOptions,
} from '../../../lib/auth/sessions';
import {
  AUTH0_STATE_COOKIE,
  AUTH0_VERIFIER_COOKIE,
  Auth0AuthError,
  type Auth0Identity,
  clearAuth0Cookies,
  completeAuth0Login,
  stateMatches,
} from '../../../lib/auth/auth0';
import { type AuthErrorCode, NEXT_COOKIE, sanitizeNextPath } from '../../../lib/auth/google';
import { methodNotAllowed } from '../../../lib/api';
import { requireAuthMode } from '../../../lib/auth/routeMode';

function redirectTo(location: string): Response {
  return new Response(null, { status: 302, headers: { Location: location } });
}

/**
 * GET /auth/auth0/callback — returns from Auth0: validates state, exchanges the PKCE code and opens a session.
 * It exists only in 'auth0' mode (404 otherwise), checked before the flow cookies are read.
 */
export const GET: APIRoute = async ({ request, cookies }) => {
  const denied = requireAuthMode('auth0');
  if (denied) return denied;
  const appUrl = getAppUrl(process.env);
  const url = new URL(request.url);

  const expectedState = cookies.get(AUTH0_STATE_COOKIE)?.value;
  const codeVerifier = cookies.get(AUTH0_VERIFIER_COOKIE)?.value;
  const nextCookie = cookies.get(NEXT_COOKIE)?.value;
  clearAuth0Cookies(cookies, appUrl);

  const settings = getAuth0Settings(process.env);
  if (!settings) return redirectTo('/login');

  const fail = (code: AuthErrorCode) => redirectTo(`/login?error=${code}`);

  if (!stateMatches(url.searchParams.get('state'), expectedState) || !codeVerifier) return fail('state');
  const code = url.searchParams.get('code');
  if (!code) return fail('exchange');

  let identity: Auth0Identity;
  try {
    identity = await completeAuth0Login(
      { ...settings, redirectUri: getRedirectUri(request, process.env, AUTH0_CALLBACK_PATH) },
      { code, codeVerifier },
    );
  } catch (error) {
    const reason: AuthErrorCode = error instanceof Auth0AuthError ? error.code : 'exchange';
    console.warn(`[auth] Auth0 sign-in rejected: ${reason}`);
    return fail(reason);
  }

  const db = getDb();
  invalidateSession(db, cookies.get(SESSION_COOKIE)?.value);
  const token = createSession(db, identity);
  cookies.set(SESSION_COOKIE, token, sessionCookieOptions(appUrl));
  return redirectTo(sanitizeNextPath(nextCookie) ?? '/');
};

export const ALL: APIRoute = () => methodNotAllowed(['GET']);
