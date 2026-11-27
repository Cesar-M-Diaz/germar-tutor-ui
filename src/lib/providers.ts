import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';
import { getDb } from './database';
import { getProviderKey, listProviderCredentials } from './providerCredentials';
import { REASONING_EFFORTS } from '../types/provider';
import type {
  AvailableProvider,
  KeySource,
  ModelInfo,
  ProviderConfig,
  ProviderCredentialSummary,
  ProviderErrorCategory,
  ProviderSettingsEntry,
  ProvidersConfigFile,
  ReasoningEffort,
} from '../types/provider';

const CONFIG_PATH = process.env.PROVIDERS_CONFIG_PATH
  ? path.resolve(process.env.PROVIDERS_CONFIG_PATH)
  : path.resolve(process.cwd(), 'providers.config.json');

/** Config degradada cuando el archivo falta o está corrupto: sin providers. */
const EMPTY_CONFIG: ProvidersConfigFile = { providers: [], defaultProvider: '' };

/**
 * Proveedores cuya API key se gestiona desde Ajustes. Añadir un id aquí lo habilita
 * en la UI y en la API de ajustes.
 */
export const CONFIGURABLE_PROVIDERS: readonly string[] = ['opencode-go'];

let _config: ProvidersConfigFile | null = null;
const _modelCache = new Map<string, { data: ModelInfo[]; expires: number }>();
const CACHE_TTL_MS = 5 * 60 * 1000;

/** Versión de package.json, para que el User-Agent identifique el tráfico de la app. */
function readAppVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf-8')) as {
      version?: unknown;
    };
    return typeof pkg.version === 'string' ? pkg.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const USER_AGENT = `germar-tutor/${readAppVersion()}`;

export function loadProvidersConfig(): ProvidersConfigFile {
  if (_config) return _config;
  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf-8');
    _config = JSON.parse(raw) as ProvidersConfigFile;
  } catch (err) {
    console.error('[providers] Failed to load providers.config.json:', err);
    _config = EMPTY_CONFIG;
  }
  return _config;
}

export function getProviderConfig(providerId: string): ProviderConfig | null {
  const config = loadProvidersConfig();
  return config.providers.find((p) => p.id === providerId) ?? null;
}

/** Respuesta no-OK de un proveedor. `body` sirve solo para clasificar el fallo: nunca va en el mensaje. */
export class ProviderRequestError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(status: number, body: string, message: string) {
    super(message);
    this.name = 'ProviderRequestError';
    this.status = status;
    this.body = body;
  }
}

interface ResolvedKey {
  apiKey: string;
  source: KeySource;
}

function errorMessageOf(err: unknown): string {
  return err instanceof Error ? err.message : 'error desconocido';
}

/**
 * Key efectiva de un proveedor: la guardada desde la UI (cifrada en BD) gana sobre la
 * variable de entorno `apiKeyEnv`. Si la BD no se puede leer o descifrar, se registra
 * (sin material secreto) y se usa la variable de entorno.
 */
function resolveProviderKey(config: ProviderConfig): ResolvedKey | null {
  try {
    const stored = getProviderKey(getDb(), config.id);
    if (stored) return { apiKey: stored, source: 'db' };
  } catch (err) {
    console.error(`[providers] no se pudo leer la key guardada de ${config.id}: ${errorMessageOf(err)}`);
  }
  const fromEnv = process.env[config.apiKeyEnv];
  return fromEnv ? { apiKey: fromEnv, source: 'env' } : null;
}

/** Key efectiva del proveedor (BD, luego entorno), o null si no hay ninguna. */
export function getProviderApiKey(providerId: string): string | null {
  const config = getProviderConfig(providerId);
  return config ? (resolveProviderKey(config)?.apiKey ?? null) : null;
}

/** Proveedores con key disponible desde cualquier fuente, indicando cuál. Nunca expone keys ni URLs. */
export function getAvailableProviders(): AvailableProvider[] {
  const available: AvailableProvider[] = [];
  for (const provider of loadProvidersConfig().providers) {
    const resolved = resolveProviderKey(provider);
    if (resolved) available.push({ id: provider.id, name: provider.name, source: resolved.source });
  }
  return available;
}

function toSettingsEntry(
  config: ProviderConfig,
  credential: ProviderCredentialSummary | undefined,
): ProviderSettingsEntry {
  const resolved = resolveProviderKey(config);
  const fromDb = resolved?.source === 'db';
  return {
    id: config.id,
    name: config.name,
    configurable: CONFIGURABLE_PROVIDERS.includes(config.id),
    hasKey: resolved !== null,
    source: resolved?.source ?? null,
    keyHint: fromDb ? (credential?.key_hint ?? null) : null,
    updatedAt: fromDb ? (credential?.updated_at ?? null) : null,
  };
}

/** Catálogo de Ajustes: todos los providers del config con el estado de su key (sin secretos). */
export function listProviderSettings(): ProviderSettingsEntry[] {
  const credentials = new Map(listProviderCredentials(getDb()).map((c) => [c.provider_id, c]));
  return loadProvidersConfig().providers.map((p) => toSettingsEntry(p, credentials.get(p.id)));
}

/** Estado de un proveedor del catálogo, o null si el id no existe en el config. */
export function getProviderSettingsEntry(providerId: string): ProviderSettingsEntry | null {
  const config = getProviderConfig(providerId);
  if (!config) return null;
  const credential = listProviderCredentials(getDb()).find((c) => c.provider_id === providerId);
  return toSettingsEntry(config, credential);
}

/** Invalida la lista de modelos cacheada de un proveedor (o de todos si no se indica). */
export function clearModelCache(providerId?: string): void {
  if (providerId === undefined) _modelCache.clear();
  else _modelCache.delete(providerId);
}

export function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return typeof value === 'string' && (REASONING_EFFORTS as readonly string[]).includes(value);
}

/**
 * The `providerOptions` payloads this helper can produce. Both shapes are
 * JSON objects (namespace -> object), matching the SDK's
 * `SharedV3ProviderOptions` (`Record<string, JSONObject>`) contract for
 * `streamText`, without importing a transitive-package type.
 */
type ReasoningProviderOptions =
  | { openaiCompatible: { reasoningEffort: ReasoningEffort } }
  | { [namespace: string]: { reasoning: { effort: ReasoningEffort } } };

/**
 * Builds the `providerOptions` payload for a reasoning effort.
 *
 * Defaults to the adapter-generic `openaiCompatible.reasoningEffort`. Providers
 * declaring `reasoningSerialization: 'openrouter'` instead get OpenRouter's
 * nested `reasoning: { effort }` shape: the openai-compatible adapter passes
 * unknown keys under its provider options namespace (the provider `name` used
 * in `createOpenAICompatible`) straight through into the request body.
 */
export function buildReasoningProviderOptions(
  providerId: string,
  effort: ReasoningEffort,
): ReasoningProviderOptions {
  const providerConfig = getProviderConfig(providerId);
  if (providerConfig?.reasoningSerialization === 'openrouter') {
    return { [providerConfig.name]: { reasoning: { effort } } };
  }
  return { openaiCompatible: { reasoningEffort: effort } };
}

/**
 * Cabeceras de cada petición: identifican la app y, si el proveedor lo exige, el ID
 * de sesión. Sin `sessionId` (llamadas sueltas) se usa un ID nuevo, porque el
 * proveedor rechaza las peticiones sin la cabecera.
 */
function buildRequestHeaders(config: ProviderConfig, sessionId?: string): Record<string, string> {
  const headers: Record<string, string> = { 'User-Agent': USER_AGENT };
  if (config.sessionHeader) {
    headers[config.sessionHeader] = sessionId ?? randomUUID();
  }
  return headers;
}

/**
 * fetch de las peticiones de chat. El SDK fija su propio `user-agent` en cada llamada,
 * lo que sustituye la cabecera `User-Agent` de la config; por eso el token de la app se
 * antepone aquí, en la última capa.
 */
const identifiedFetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const headers = new Headers(init?.headers);
  headers.set('user-agent', [USER_AGENT, headers.get('user-agent')].filter(Boolean).join(' '));
  return fetch(input, { ...init, headers });
};

export function getModel(
  providerId: string,
  modelId: string,
  opts: { sessionId?: string } = {},
): LanguageModel {
  const providerConfig = getProviderConfig(providerId);
  if (!providerConfig) {
    throw new Error(`Unknown provider: ${providerId}`);
  }
  const apiKey = getProviderApiKey(providerId);
  if (!apiKey) {
    throw new Error(`Provider ${providerId} is not configured`);
  }
  const provider = createOpenAICompatible({
    baseURL: providerConfig.baseURL,
    apiKey,
    name: providerConfig.name,
    headers: buildRequestHeaders(providerConfig, opts.sessionId),
    fetch: identifiedFetch,
  });
  return provider(modelId);
}

export async function fetchProviderModels(
  providerId: string,
  opts: { bypassCache?: boolean } = {},
): Promise<ModelInfo[]> {
  const cached = _modelCache.get(providerId);
  if (!opts.bypassCache && cached && cached.expires > Date.now()) {
    return cached.data;
  }

  const providerConfig = getProviderConfig(providerId);
  if (!providerConfig) {
    throw new Error(`Unknown provider: ${providerId}`);
  }
  const apiKey = getProviderApiKey(providerId);
  if (!apiKey) {
    throw new Error(`Provider ${providerId} is not configured`);
  }

  const url = `${providerConfig.baseURL.replace(/\/$/, '')}/models`;
  const response = await fetch(url, {
    headers: { ...buildRequestHeaders(providerConfig), Authorization: `Bearer ${apiKey}` },
    // Fail-fast: un provider local/inalcanzable no debe colgar la petición.
    signal: AbortSignal.timeout(5000),
  });

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new ProviderRequestError(
      response.status,
      body,
      `Failed to fetch models from ${providerId}: ${response.status}`,
    );
  }

  const data = await response.json();
  const models: ModelInfo[] = (data.data ?? []).map((m: { id: string; owned_by?: string }) => ({
    id: m.id,
    name: m.id,
  }));

  _modelCache.set(providerId, { data: models, expires: Date.now() + CACHE_TTL_MS });
  return models;
}

const AUTH_BODY_PATTERN = /api_key_expired|invalid_api_key/i;

function statusOf(err: unknown): number | undefined {
  if (err instanceof ProviderRequestError) return err.status;
  const statusCode = (err as { statusCode?: unknown } | null)?.statusCode;
  return typeof statusCode === 'number' ? statusCode : undefined;
}

function bodyOf(err: unknown): string {
  if (err instanceof ProviderRequestError) return err.body;
  const responseBody = (err as { responseBody?: unknown } | null)?.responseBody;
  return typeof responseBody === 'string' ? responseBody : '';
}

function isNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return true;
  // fetch() rechaza con TypeError('fetch failed'); el SDK lo envuelve como "Cannot connect to API".
  return (err.name === 'TypeError' && /fetch failed/i.test(err.message)) || /Cannot connect to API/.test(err.message);
}

/**
 * Traduce un fallo de proveedor a una categoría segura para la UI. Mira el status y
 * el cuerpo del error (p. ej. OpenCode `api_key_expired`), pero nunca devuelve ni
 * registra su contenido.
 */
export function classifyProviderError(err: unknown): ProviderErrorCategory {
  const status = statusOf(err);
  if (status === 401 || status === 403 || AUTH_BODY_PATTERN.test(bodyOf(err))) return 'auth';
  if (status === 429) return 'rate_limit';
  if (status !== undefined) return 'unknown';
  return isNetworkError(err) ? 'network' : 'unknown';
}
