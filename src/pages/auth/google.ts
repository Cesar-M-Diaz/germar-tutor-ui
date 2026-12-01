import type { APIRoute } from 'astro';
import { authCookieAttributes, getAppUrl, getGoogleSettings, getRedirectUri } from '../../lib/auth/config';
import {
  NEXT_COOKIE,
  OAUTH_STATE_COOKIE,
  OAUTH_VERIFIER_COOKIE,
  oauthCookieOptions,
  sanitizeNextPath,
  startGoogleLogin,
} from '../../lib/auth/google';
import { methodNotAllowed } from '../../lib/api';
import { requireAuthMode } from '../../lib/auth/routeMode';

/**
 * GET /auth/google?next=/path — saves state and code_verifier in short-lived cookies
 * and redirects to Google. `next` is only saved if it is a safe internal path.
 * It exists only in 'google' mode (404 otherwise).
 */
export const GET: APIRoute = ({ request, cookies }) => {
  const denied = requireAuthMode('google');
  if (denied) return denied;
  const settings = getGoogleSettings(process.env);
  if (!settings) return new Response(null, { status: 302, headers: { Location: '/login' } });

  const appUrl = getAppUrl(process.env);
  const { url, state, codeVerifier } = startGoogleLogin({
    clientId: settings.clientId,
    clientSecret: settings.clientSecret,
    redirectUri: getRedirectUri(request, process.env),
  });

  const options = oauthCookieOptions(appUrl);
  cookies.set(OAUTH_STATE_COOKIE, state, options);
  cookies.set(OAUTH_VERIFIER_COOKIE, codeVerifier, options);

  const next = sanitizeNextPath(new URL(request.url).searchParams.get('next'));
  if (next) cookies.set(NEXT_COOKIE, next, options);
  else cookies.delete(NEXT_COOKIE, authCookieAttributes(appUrl));

  return new Response(null, { status: 302, headers: { Location: url.toString() } });
};

export const ALL: APIRoute = () => methodNotAllowed(['GET']);
