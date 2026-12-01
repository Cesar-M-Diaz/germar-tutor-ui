/**
 * Auth routes exist only in the mode they serve: /auth/google* answers only in 'google' mode and
 * /auth/auth0* only in 'auth0' mode. Any other mode gets a 404 before the route touches cookies,
 * the database or the identity provider.
 */
import { type AuthMode, type Env, getAuthMode } from './config';

/** The 404 of a route that is not active in the current mode. */
export function authRouteNotFound(): Response {
  return new Response('Not Found', {
    status: 404,
    headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

/** null if `mode` is the active sign-in mode (the route may run), otherwise the 404 response. */
export function requireAuthMode(mode: AuthMode, env: Env = process.env): Response | null {
  return getAuthMode(env) === mode ? null : authRouteNotFound();
}
