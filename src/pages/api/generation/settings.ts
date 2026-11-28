import type { APIRoute } from 'astro';
import { requestUser } from '../../../lib/auth/user';
import { getDb } from '../../../lib/database';
import {
  getGenerationSettings,
  SettingsValidationError,
  updateGenerationSettings,
} from '../../../lib/generator/settings';
import { isRecord, jsonError, methodNotAllowed } from '../../../lib/api';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function fieldError(err: { message: string; field: string }): Response {
  return json({ error: err.message, field: err.field }, 400);
}

type JsonBody = { ok: true; body: Record<string, unknown> } | { ok: false; response: Response };

/** Cuerpo JSON: 415 sin Content-Type application/json, 400 si no es un objeto. */
async function readJsonObject(request: Request): Promise<JsonBody> {
  const mediaType = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') {
    return { ok: false, response: jsonError(415, 'Content-Type must be application/json') };
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return { ok: false, response: jsonError(400, 'Invalid JSON') };
  }
  if (!isRecord(body)) {
    return { ok: false, response: jsonError(400, 'Body must be a JSON object') };
  }
  return { ok: true, body };
}

/** GET /api/generation/settings → ajustes efectivos del usuario (defaults + lo guardado). */
export const GET: APIRoute = ({ locals }) => {
  try {
    const { userId } = requestUser(locals);
    return json(getGenerationSettings(getDb(), userId));
  } catch (err) {
    console.error('[generation] GET /api/generation/settings error:', err);
    return jsonError(500, 'Internal error');
  }
};

/**
 * PUT /api/generation/settings → ajustes resultantes del usuario.
 */
export const PUT: APIRoute = async ({ request, locals }) => {
  const parsed = await readJsonObject(request);
  if (!parsed.ok) return parsed.response;

  try {
    const { userId } = requestUser(locals);
    return json(updateGenerationSettings(getDb(), parsed.body, userId));
  } catch (err) {
    if (err instanceof SettingsValidationError) return fieldError(err);
    console.error('[generation] PUT /api/generation/settings error:', err);
    return jsonError(500, 'Internal error');
  }
};

export const ALL: APIRoute = () => methodNotAllowed(['GET', 'PUT']);
