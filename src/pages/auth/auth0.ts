import type { APIRoute } from 'astro';
import {
  AUTH0_CALLBACK_PATH,
  authCookieAttributes,
  getAppUrl,
  getAuth0Settings,
  getRedirectUri,
} from '../../lib/auth/config';
import {
  AUTH0_STATE_COOKIE,
  AUTH0_VERIFIER_COOKIE,
  oauthCookieOptions,
  startAuth0Login,
} from '../../lib/auth/auth0';
import { NEXT_COOKIE, sanitizeNextPath } from '../../lib/auth/google';
import { methodNotAllowed } from '../../lib/api';
import { requireAuthMode } from '../../lib/auth/routeMode';

/**
 * GET /auth/auth0?next=/path[&mode=signup] — saves state and code_verifier in cookies
 * with a short lifetime and redirects to Auth0 Universal Login. It exists only in
 * 'auth0' mode (404 otherwise).
 */
export const GET: APIRoute = ({ request, cookies }) => {
  const denied = requireAuthMode('auth0');
  if (denied) return denied;
  const settings = getAuth0Settings(process.env);
  if (!settings) return new Response(null, { status: 302, headers: { Location: '/login' } });

  const urlObj = new URL(request.url);
  const mode = urlObj.searchParams.get('mode');
  const screenHint = mode === 'signup' && settings.allowPublicSignup ? 'signup' : undefined;

  const appUrl = getAppUrl(process.env);
  const { url, state, codeVerifier } = startAuth0Login(
    {
      domain: settings.domain,
      clientId: settings.clientId,
      clientSecret: settings.clientSecret,
      redirectUri: getRedirectUri(request, process.env, AUTH0_CALLBACK_PATH),
    },
    { screenHint },
  );

  const options = oauthCookieOptions(appUrl);
  cookies.set(AUTH0_STATE_COOKIE, state, options);
  cookies.set(AUTH0_VERIFIER_COOKIE, codeVerifier, options);

  const next = sanitizeNextPath(urlObj.searchParams.get('next'));
  if (next) cookies.set(NEXT_COOKIE, next, options);
  else cookies.delete(NEXT_COOKIE, authCookieAttributes(appUrl));

  return new Response(null, { status: 302, headers: { Location: url.toString() } });
};

export const ALL: APIRoute = () => methodNotAllowed(['GET']);
