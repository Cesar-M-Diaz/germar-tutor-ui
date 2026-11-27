import type { APIRoute } from 'astro';
import { getDb } from '../../../../lib/database';
import { deleteProviderKey, setProviderKey } from '../../../../lib/providerCredentials';
import {
  CONFIGURABLE_PROVIDERS,
  clearModelCache,
  getProviderConfig,
  getProviderSettingsEntry,
} from '../../../../lib/providers';
import { isRecord, jsonError, methodNotAllowed } from '../../../../lib/api';

const MIN_KEY_LENGTH = 10;
const MAX_KEY_LENGTH = 500;

/** Solo JSON: el cuerpo de PUT/POST nunca se interpreta como otro formato. */
function isJsonRequest(request: Request): boolean {
  const mediaType = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  return mediaType === 'application/json';
}

/** Resuelve el proveedor configurable del path, o devuelve la respuesta de error. */
function findConfigurable(providerId: string | undefined): { id: string } | Response {
  const config = providerId ? getProviderConfig(providerId) : null;
  if (!config) return jsonError(404, 'Provider not found');
  if (!CONFIGURABLE_PROVIDERS.includes(config.id)) {
    return jsonError(400, 'Este proveedor todavía no admite configuración desde la UI');
  }
  return { id: config.id };
}

/** Guarda la key (cifrada) y devuelve el estado del proveedor, nunca la key. */
export const PUT: APIRoute = async ({ params, request }) => {
  if (!isJsonRequest(request)) return jsonError(415, 'Content-Type debe ser application/json');
  const target = findConfigurable(params.providerId);
  if (target instanceof Response) return target;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, 'Invalid JSON');
  }
  if (!isRecord(body) || typeof body.apiKey !== 'string') {
    return jsonError(400, 'El cuerpo debe ser { "apiKey": string }');
  }
  const apiKey = body.apiKey.trim();
  if (apiKey.length < MIN_KEY_LENGTH || apiKey.length > MAX_KEY_LENGTH) {
    return jsonError(400, `El token debe tener entre ${MIN_KEY_LENGTH} y ${MAX_KEY_LENGTH} caracteres`);
  }
  if (/\s/.test(apiKey)) {
    return jsonError(400, 'El token no puede contener espacios');
  }

  try {
    setProviderKey(getDb(), target.id, apiKey);
  } catch (err) {
    // El detalle (p. ej. SECRETS_KEY ausente) queda en el log del servidor, no en la respuesta.
    console.error('[settings] PUT provider key error:', err);
    return jsonError(500, 'No se pudo guardar el token');
  }
  clearModelCache(target.id);

  const entry = getProviderSettingsEntry(target.id);
  if (!entry) return jsonError(500, 'No se pudo leer el estado del proveedor');
  return new Response(JSON.stringify(entry), {
    headers: { 'Content-Type': 'application/json' },
  });
};

/** Borra la key guardada desde la UI. Si hay variable de entorno, esa sigue activa. */
export const DELETE: APIRoute = ({ params }) => {
  const target = findConfigurable(params.providerId);
  if (target instanceof Response) return target;

  try {
    deleteProviderKey(getDb(), target.id);
  } catch (err) {
    console.error('[settings] DELETE provider key error:', err);
    return jsonError(500, 'No se pudo eliminar el token');
  }
  clearModelCache(target.id);
  return new Response(null, { status: 204 });
};

export const ALL: APIRoute = () => methodNotAllowed(['PUT', 'DELETE']);
