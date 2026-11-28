/**
 * Preferencias del usuario: idioma base de la interfaz y del texto de referencia.
 *
 * - GET  → { baseLanguage } resuelto de app_settings (con sesión) o de la cookie germar_lang.
 * - PUT  → valida { baseLanguage: 'es' | 'en' }, lo guarda si hay usuario y SIEMPRE deja la
 *          cookie germar_lang, para que /login (sin sesión) recuerde la elección.
 *
 * La ruta es pública en el middleware (se usa desde /login). Sin sesión no se toca la base
 * de datos ni se devuelve ningún dato de usuario: solo la cookie o el valor por defecto.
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

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

/**
 * ¿Se puede persistir en la BD? Con sesión (google/auth0) siempre. En instalaciones
 * locales de un solo usuario (basic/none) también, con el propietario implícito.
 * En 'google' sin sesión NO: solo se escribe la cookie.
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
      console.error('[preferences] no se pudieron guardar las preferencias:', err);
      return jsonError(500, 'Failed to save preferences');
    }
  }

  // Siempre la cookie: /login no tiene sesión y debe conservar la elección.
  cookies.set(LANG_COOKIE, saved, languageCookieAttributes());
  return json({ baseLanguage: saved });
};

export const ALL: APIRoute = () => methodNotAllowed(['GET', 'PUT']);
