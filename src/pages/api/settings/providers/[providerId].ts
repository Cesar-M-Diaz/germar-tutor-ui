import type { APIRoute } from 'astro';
import { requestUser } from '../../../../lib/auth/user';
import { getDb } from '../../../../lib/database';
import {
  deleteProviderKey,
  getServiceDefinition,
  setProviderKey,
} from '../../../../lib/providerCredentials';
import {
  CONFIGURABLE_PROVIDERS,
  clearModelCache,
  getProviderConfig,
  getProviderSettingsEntry,
} from '../../../../lib/providers';
import { isRecord, jsonError, methodNotAllowed } from '../../../../lib/api';
import { logError } from '../../../../lib/logSafe';

interface KeyLimits {
  min: number;
  max: number;
}

/** AI provider tokens: between 10 and 500 characters. */
const PROVIDER_KEY_LIMITS: KeyLimits = { min: 10, max: 500 };
/** Service tokens (Tavily keys are short): between 10 and 200 characters. */
const SERVICE_KEY_LIMITS: KeyLimits = { min: 10, max: 200 };

/** JSON only: the PUT/POST body is never interpreted as another format. */
function isJsonRequest(request: Request): boolean {
  const mediaType = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  return mediaType === 'application/json';
}

/**
 * Resolves the target of the path: a catalog service (always configurable) or an
 * enabled AI provider. If it does not exist or is not configurable, it returns the error response.
 */
function findConfigurable(
  providerId: string | undefined,
): { id: string; limits: KeyLimits } | Response {
  if (!providerId) return jsonError(404, 'Provider not found');
  if (getServiceDefinition(providerId)) return { id: providerId, limits: SERVICE_KEY_LIMITS };
  const config = getProviderConfig(providerId);
  if (!config) return jsonError(404, 'Provider not found');
  if (!CONFIGURABLE_PROVIDERS.includes(config.id)) {
    return jsonError(400, 'Este proveedor todavía no admite configuración desde la UI');
  }
  return { id: config.id, limits: PROVIDER_KEY_LIMITS };
}

/** Saves the user's (encrypted) key and returns the status of the provider or service, never the key. */
export const PUT: APIRoute = async ({ params, request, locals }) => {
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
  const { min, max } = target.limits;
  if (apiKey.length < min || apiKey.length > max) {
    return jsonError(400, `El token debe tener entre ${min} y ${max} caracteres`);
  }
  if (/\s/.test(apiKey)) {
    return jsonError(400, 'El token no puede contener espacios');
  }

  const { userId } = requestUser(locals);
  try {
    setProviderKey(getDb(), target.id, apiKey, userId);
  } catch (err) {
    // The detail (e.g. SECRETS_KEY missing) goes to the server log, not to the response.
    logError('[settings] PUT provider key error', '', err);
    return jsonError(500, 'No se pudo guardar el token');
  }
  clearModelCache(target.id, userId);

  const entry = getProviderSettingsEntry(target.id, userId);
  if (!entry) return jsonError(500, 'No se pudo leer el estado del proveedor');
  return new Response(JSON.stringify(entry), {
    headers: { 'Content-Type': 'application/json' },
  });
};

/** Deletes the user's saved key from the UI. */
export const DELETE: APIRoute = ({ params, locals }) => {
  const target = findConfigurable(params.providerId);
  if (target instanceof Response) return target;

  const { userId } = requestUser(locals);
  try {
    deleteProviderKey(getDb(), target.id, userId);
  } catch (err) {
    logError('[settings] DELETE provider key error', '', err);
    return jsonError(500, 'No se pudo eliminar el token');
  }
  clearModelCache(target.id, userId);
  return new Response(null, { status: 204 });
};

export const ALL: APIRoute = () => methodNotAllowed(['PUT', 'DELETE']);
