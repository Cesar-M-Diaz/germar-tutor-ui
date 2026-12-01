import type { APIRoute } from 'astro';
import { randomUUID } from 'node:crypto';
import { generateText } from 'ai';
import { requestUser } from '../../../../../lib/auth/user';
import { getDb } from '../../../../../lib/database';
import { getServiceDefinition, resolveServiceKey } from '../../../../../lib/providerCredentials';
import {
  CONFIGURABLE_PROVIDERS,
  classifyProviderError,
  fetchProviderModels,
  getModel,
  getProviderApiKey,
  getProviderConfig,
  probeOpenRouterKey,
  probeService,
} from '../../../../../lib/providers';
import { jsonError, methodNotAllowed } from '../../../../../lib/api';
import { aiLimitResponse, consumeAiQuota } from '../../../../../lib/rateLimit';
import type { ModelInfo, ProviderTestResult } from '../../../../../types/provider';
import { logError } from '../../../../../lib/logSafe';

/** Cap on the test completion: the UI must not be left waiting. */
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

/** Only the category leaves the server: the provider's message and body may contain sensitive data. */
function failure(providerId: string, err: unknown): Response {
  const error = classifyProviderError(err);
  console.warn(`[settings] connection test failed (${providerId}): ${error}`);
  return resultResponse({ ok: false, error });
}

/** Counts one provider check, before the provider is contacted: a refused check answers 429. */
function checkQuota(userId: string): Response | null {
  const quota = consumeAiQuota(getDb(), userId, 'provider-check');
  return quota.ok ? null : aiLimitResponse(quota);
}

/**
 * Tests a service (e.g. Tavily) with the user's effective key.
 */
async function testService(serviceId: string, userId: string): Promise<Response> {
  let resolved: ReturnType<typeof resolveServiceKey>;
  try {
    resolved = resolveServiceKey(getDb(), serviceId, userId);
  } catch (err) {
    logError('[settings] could not read the service to test it', '', err);
    return jsonError(500, 'No se pudo leer el token');
  }
  if (!resolved) return jsonError(400, 'No hay ningún token configurado para este servicio');
  const refused = checkQuota(userId);
  if (refused) return refused;

  const result = await probeService(serviceId, resolved.apiKey);
  if (!result.ok) console.warn(`[settings] connection test failed (${serviceId}): ${result.error}`);
  return resultResponse(result);
}

/**
 * Tests the connection with the user's effective key.
 */
export const POST: APIRoute = async ({ params, request, locals }) => {
  if (!isJsonRequest(request)) return jsonError(415, 'Content-Type debe ser application/json');
  const { userId } = requestUser(locals);

  const service = params.providerId ? getServiceDefinition(params.providerId) : null;
  if (service) return testService(service.id, userId);

  const config = params.providerId ? getProviderConfig(params.providerId) : null;
  if (!config) return jsonError(404, 'Provider not found');
  if (!CONFIGURABLE_PROVIDERS.includes(config.id)) {
    return jsonError(400, 'Este proveedor todavía no admite configuración desde la UI');
  }
  const apiKey = getProviderApiKey(config.id, userId);
  if (!apiKey) {
    return jsonError(400, 'No hay ningún token configurado para este proveedor');
  }
  const refused = checkQuota(userId);
  if (refused) return refused;

  let models: ModelInfo[];
  try {
    models = await fetchProviderModels(config.id, { bypassCache: true, userId });
  } catch (err) {
    return failure(config.id, err);
  }
  if (models.length === 0) {
    console.warn(`[settings] connection test failed (${config.id}): no_models`);
    return resultResponse({ ok: false, error: 'no_models' });
  }

  // OpenRouter: /models is public (it does not validate the key), and a completion against the first
  // model may not be available to the account. /api/v1/key validates the key at no cost.
  if (config.id === 'openrouter') {
    const probe = await probeOpenRouterKey(apiKey);
    if (!probe.ok) console.warn(`[settings] connection test failed (openrouter): ${probe.error}`);
    return resultResponse(probe.ok ? { ok: true, models: models.length } : probe);
  }

  // Google AI: GET /v1beta/openai/models requires and validates the API key at no token cost,
  // so having obtained the models already confirms authentication.
  if (config.id === 'google') {
    return resultResponse({ ok: true, models: models.length });
  }

  try {
    await generateText({
      model: getModel(config.id, models[0].id, { sessionId: randomUUID(), userId }),
      prompt: 'Responde solo con: ok',
      maxOutputTokens: 5,
      // A test must fail fast and right away: no automatic retries.
      maxRetries: 0,
      abortSignal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
    });
  } catch (err) {
    return failure(config.id, err);
  }

  return resultResponse({ ok: true, models: models.length });
};

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
