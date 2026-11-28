import type { APIRoute } from 'astro';
import { getDb } from '../../lib/database';
import { authCookieAttributes, getAppUrl, getAuth0Settings, getAuthMode } from '../../lib/auth/config';
import { buildAuth0LogoutUrl } from '../../lib/auth/auth0';
import { invalidateSession, SESSION_COOKIE } from '../../lib/auth/sessions';
import { methodNotAllowed } from '../../lib/api';

/**
 * POST /auth/logout — cierra la sesión (fila y cookie). En modo Auth0 con APP_URL
 * cierra también la sesión del tenant para permitir cambiar de cuenta limpiamente.
 */
export const POST: APIRoute = ({ cookies }) => {
  const appUrl = getAppUrl(process.env);
  invalidateSession(getDb(), cookies.get(SESSION_COOKIE)?.value);
  cookies.delete(SESSION_COOKIE, authCookieAttributes(appUrl));

  if (getAuthMode(process.env) === 'auth0' && appUrl) {
    const auth0 = getAuth0Settings(process.env);
    if (auth0) {
      return new Response(null, {
        status: 302,
        headers: { Location: buildAuth0LogoutUrl(auth0, `${appUrl}/login`) },
      });
    }
  }
  return new Response(null, { status: 302, headers: { Location: '/login' } });
};

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
