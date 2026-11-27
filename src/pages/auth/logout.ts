import type { APIRoute } from 'astro';
import { getDb } from '../../lib/database';
import { authCookieAttributes, getAppUrl } from '../../lib/auth/config';
import { invalidateSession, SESSION_COOKIE } from '../../lib/auth/sessions';
import { methodNotAllowed } from '../../lib/api';

/**
 * POST /auth/logout — cierra la sesión (fila y cookie). Solo POST: así no se puede
 * disparar desde un enlace o una imagen.
 */
export const POST: APIRoute = ({ cookies }) => {
  invalidateSession(getDb(), cookies.get(SESSION_COOKIE)?.value);
  cookies.delete(SESSION_COOKIE, authCookieAttributes(getAppUrl(process.env)));
  return new Response(null, { status: 302, headers: { Location: '/login' } });
};

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
