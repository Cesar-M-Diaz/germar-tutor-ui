import type { APIRoute } from 'astro';
import { randomUUID } from 'node:crypto';
import { generateText } from 'ai';
import {
  CONFIGURABLE_PROVIDERS,
  classifyProviderError,
  fetchProviderModels,
  getModel,
  getProviderApiKey,
  getProviderConfig,
} from '../../../../../lib/providers';
import { jsonError, methodNotAllowed } from '../../../../../lib/api';
import type { ModelInfo, ProviderTestResult } from '../../../../../types/provider';

/** Tope de la completion de prueba: la UI no debe quedarse esperando. */
const CHAT_TIMEOUT_MS = 15_000;

function isJsonRequest(request: Request): boolean {
  const mediaType = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  return mediaType === 'application/json';
}

function resultResponse(body: ProviderTestResult): Response {
  return new Response(JSON.stringify(body), {
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Solo la categoría sale del servidor: el mensaje y el cuerpo del proveedor pueden contener datos sensibles. */
function failure(providerId: string, err: unknown): Response {
  const error = classifyProviderError(err);
  console.warn(`[settings] prueba de conexión fallida (${providerId}): ${error}`);
  return resultResponse({ ok: false, error });
}

/**
 * Prueba la conexión con la key efectiva: lista de modelos sin caché y una
 * completion mínima. Responde 200 con `{ ok, models?, error? }` en cualquier
 * resultado de la prueba; los errores de la petición en sí usan 4xx.
 */
export const POST: APIRoute = async ({ params, request }) => {
  if (!isJsonRequest(request)) return jsonError(415, 'Content-Type debe ser application/json');

  const config = params.providerId ? getProviderConfig(params.providerId) : null;
  if (!config) return jsonError(404, 'Provider not found');
  if (!CONFIGURABLE_PROVIDERS.includes(config.id)) {
    return jsonError(400, 'Este proveedor todavía no admite configuración desde la UI');
  }
  if (!getProviderApiKey(config.id)) {
    return jsonError(400, 'No hay ningún token configurado para este proveedor');
  }

  let models: ModelInfo[];
  try {
    models = await fetchProviderModels(config.id, { bypassCache: true });
  } catch (err) {
    return failure(config.id, err);
  }
  if (models.length === 0) {
    console.warn(`[settings] prueba de conexión fallida (${config.id}): no_models`);
    return resultResponse({ ok: false, error: 'no_models' });
  }

  try {
    await generateText({
      model: getModel(config.id, models[0].id, { sessionId: randomUUID() }),
      prompt: 'Responde solo con: ok',
      maxOutputTokens: 5,
      // Una prueba debe fallar rápido y en el momento: sin reintentos automáticos.
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
    });
  } catch (err) {
    return failure(config.id, err);
  }

  return resultResponse({ ok: true, models: models.length });
};

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
