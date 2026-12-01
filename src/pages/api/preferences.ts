/**
 * User preferences: base language of the UI and of the reference text.
 *
 * - GET  → { baseLanguage } resolved from app_settings (with a session) or from the germar_lang cookie.
 * - PUT  → validates { baseLanguage: 'es' | 'en' }, saves it if there is a user, and ALWAYS sets the
 *          germar_lang cookie, so that /login (no session) remembers the choice.
 *
 * The route is public in the middleware (it is used from /login). Without a session the database
 * is not touched and no user data is returned: only the cookie or the default value.
 */
import type { APIRoute } from 'astro';
import { isRecord, jsonError, methodNotAllowed } from '../../lib/api';
import { getAuthMode } from '../../lib/auth/config';
import { requestUser } from '../../lib/auth/user';
import { getDb } from '../../lib/database';
import {
  BASE_LANGUAGES,
  LANG_COOKIE,
  PreferenceValidationError,
  languageCookieAttributes,
  parseBaseLanguage,
  resolveRequestLanguage,
  saveUserPreferences,
} from '../../lib/preferences';
import { logError } from '../../lib/logSafe';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

/**
 * Can it be persisted in the DB? With a session (google/auth0) always. In single-user local installs
 * (basic/none) too, with the implicit owner.
 * In 'google' without a session NO: only the cookie is written.
 */
function canPersist(locals: App.Locals | undefined): boolean {
  if (locals?.user) return true;
  const mode = getAuthMode(process.env);
  return mode === 'none' || mode === 'basic';
}

export const GET: APIRoute = ({ locals, cookies }) => {
  const { userId } = requestUser(locals);
  const persist = canPersist(locals);
  const baseLanguage = resolveRequestLanguage({
    cookies,
    ...(persist ? { db: getDb(), userId, isAuthenticated: true } : {}),
  });
  return json({ baseLanguage });
};

export const PUT: APIRoute = async ({ request, locals, cookies }) => {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, 'Invalid JSON');
  }
  if (!isRecord(body)) return jsonError(400, 'Request body must be a JSON object');

  const baseLanguage = parseBaseLanguage(body.baseLanguage);
  if (!baseLanguage) {
    return jsonError(400, `baseLanguage must be one of ${BASE_LANGUAGES.join(', ')}`);
  }

  let saved = baseLanguage;
  if (canPersist(locals)) {
    const { userId } = requestUser(locals);
    try {
      saved = saveUserPreferences(getDb(), userId, { baseLanguage }).baseLanguage;
    } catch (err) {
      if (err instanceof PreferenceValidationError) return jsonError(400, err.message);
      logError('[preferences] could not save the preferences', '', err);
      return jsonError(500, 'Failed to save preferences');
    }
  }

  // Always the cookie: /login has no session and must keep the choice.
  cookies.set(LANG_COOKIE, saved, languageCookieAttributes());
  return json({ baseLanguage: saved });
};

export const ALL: APIRoute = () => methodNotAllowed(['GET', 'PUT']);
