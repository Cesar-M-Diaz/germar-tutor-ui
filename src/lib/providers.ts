import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';
import { DEFAULT_USER_ID, isOwnerUser } from './auth/user';
import { getDb } from './database';
import {
  getProviderKey,
  getServiceDefinition,
  listProviderCredentials,
  resolveServiceKey,
  SERVICE_CATALOG,
} from './providerCredentials';
import type { ServiceDefinition } from './providerCredentials';
import { REASONING_EFFORTS } from '../types/provider';
import type {
  AvailableProvider,
  KeySource,
  ModelInfo,
  ProviderConfig,
  ProviderCredentialSummary,
  ProviderErrorCategory,
  ProviderSettingsEntry,
  ProviderTestResult,
  ProvidersConfigFile,
  ReasoningEffort,
  SettingsEntryKind,
} from '../types/provider';

const CONFIG_PATH = process.env.PROVIDERS_CONFIG_PATH
  ? path.resolve(process.env.PROVIDERS_CONFIG_PATH)
  : path.resolve(process.cwd(), 'providers.config.json');

/** Config degradada cuando el archivo falta o está corrupto: sin providers. */
const EMPTY_CONFIG: ProvidersConfigFile = { providers: [], defaultProvider: '' };

/**
 * Proveedores de IA cuya API key se gestiona desde Ajustes. Añadir un id aquí lo habilita
 * en la UI y en la API de ajustes. Los servicios del catálogo (búsqueda web…) son siempre
 * configurables y no pasan por esta lista.
 */
export const CONFIGURABLE_PROVIDERS: readonly string[] = ['opencode-go', 'openrouter', 'google'];

/** Para qué se usa cada proveedor, mostrado en su tarjeta de Ajustes. */
const PROVIDER_DESCRIPTIONS: Readonly<Partial<Record<string, string>>> = {
  openrouter: 'Se usa para la voz (Gemini TTS) y, opcionalmente, como modelo de texto.',
  google: 'API directa de Google AI Studio: modelos Gemini, voz (Gemini TTS) y búsqueda web (Google Search).',
};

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
 * Key efectiva de un proveedor para un usuario: la guardada desde la UI (cifrada en BD)
 * gana sobre la variable de entorno `apiKeyEnv`. Las variables de entorno del servidor
 * SOLO se usan como respaldo para el propietario (`default`), nunca para otros usuarios.
 */
function resolveProviderKey(config: ProviderConfig, userId: string = DEFAULT_USER_ID): ResolvedKey | null {
  try {
    const stored = getProviderKey(getDb(), config.id, userId);
    if (stored) return { apiKey: stored, source: 'db' };
  } catch (err) {
    console.error(`[providers] no se pudo leer la key guardada de ${config.id}: ${errorMessageOf(err)}`);
  }
  if (!isOwnerUser(userId)) return null;
  const fromEnv = process.env[config.apiKeyEnv];
  return fromEnv ? { apiKey: fromEnv, source: 'env' } : null;
}

/** Key efectiva del proveedor para el usuario (BD; entorno solo para el propietario), o null. */
export function getProviderApiKey(providerId: string, userId: string = DEFAULT_USER_ID): string | null {
  const config = getProviderConfig(providerId);
  return config ? (resolveProviderKey(config, userId)?.apiKey ?? null) : null;
}

/** Proveedores con key disponible para el usuario. Nunca expone keys ni URLs. */
export function getAvailableProviders(userId: string = DEFAULT_USER_ID): AvailableProvider[] {
  const available: AvailableProvider[] = [];
  for (const provider of loadProvidersConfig().providers) {
    const resolved = resolveProviderKey(provider, userId);
    if (resolved) available.push({ id: provider.id, name: provider.name, source: resolved.source });
  }
  return available;
}

/** Lo que describe una entrada del catálogo de Ajustes, sea proveedor de IA o servicio. */
interface SettingsTarget {
  id: string;
  name: string;
  kind: SettingsEntryKind;
  configurable: boolean;
  description: string | null;
}

function toSettingsEntry(
  target: SettingsTarget,
  resolved: ResolvedKey | null,
  credential: ProviderCredentialSummary | undefined,
): ProviderSettingsEntry {
  const fromDb = resolved?.source === 'db';
  return {
    id: target.id,
    name: target.name,
    kind: target.kind,
    description: target.description,
    configurable: target.configurable,
    hasKey: resolved !== null,
    source: resolved?.source ?? null,
    keyHint: fromDb ? (credential?.key_hint ?? null) : null,
    updatedAt: fromDb ? (credential?.updated_at ?? null) : null,
  };
}

function providerEntry(
  config: ProviderConfig,
  credentials: ReadonlyMap<string, ProviderCredentialSummary>,
  userId: string,
): ProviderSettingsEntry {
  return toSettingsEntry(
    {
      id: config.id,
      name: config.name,
      kind: 'provider',
      configurable: CONFIGURABLE_PROVIDERS.includes(config.id),
      description: PROVIDER_DESCRIPTIONS[config.id] ?? null,
    },
    resolveProviderKey(config, userId),
    credentials.get(config.id),
  );
}

function serviceEntry(
  service: ServiceDefinition,
  credentials: ReadonlyMap<string, ProviderCredentialSummary>,
  userId: string,
): ProviderSettingsEntry {
  return toSettingsEntry(
    {
      id: service.id,
      name: service.name,
      kind: 'service',
      configurable: true,
      description: service.description,
    },
    resolveServiceKey(getDb(), service.id, userId),
    credentials.get(service.id),
  );
}

/**
 * Catálogo de Ajustes del usuario: los proveedores de IA del config seguidos de los servicios,
 * con el estado de cada key del usuario (sin secretos).
 */
export function listProviderSettings(userId: string = DEFAULT_USER_ID): ProviderSettingsEntry[] {
  const credentials = new Map(listProviderCredentials(getDb(), userId).map((c) => [c.provider_id, c]));
  return [
    ...loadProvidersConfig().providers.map((p) => providerEntry(p, credentials, userId)),
    ...SERVICE_CATALOG.map((s) => serviceEntry(s, credentials, userId)),
  ];
}

/** Estado de una entrada del catálogo (proveedor o servicio) para el usuario, o null si el id no existe. */
export function getProviderSettingsEntry(
  providerId: string,
  userId: string = DEFAULT_USER_ID,
): ProviderSettingsEntry | null {
  const credentials = new Map(listProviderCredentials(getDb(), userId).map((c) => [c.provider_id, c]));
  const config = getProviderConfig(providerId);
  if (config) return providerEntry(config, credentials, userId);
  const service = getServiceDefinition(providerId);
  return service ? serviceEntry(service, credentials, userId) : null;
}

function modelCacheKey(providerId: string, userId: string): string {
  return `${userId}:${providerId}`;
}

/** Invalida la lista de modelos cacheada de un proveedor (o de todos si no se indica). */
export function clearModelCache(providerId?: string, userId?: string): void {
  if (providerId === undefined) {
    _modelCache.clear();
    return;
  }
  if (userId !== undefined) {
    _modelCache.delete(modelCacheKey(providerId, userId));
    return;
  }
  for (const key of _modelCache.keys()) {
    if (key.endsWith(`:${providerId}`)) _modelCache.delete(key);
  }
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
  opts: { sessionId?: string; userId?: string } = {},
): LanguageModel {
  const providerConfig = getProviderConfig(providerId);
  if (!providerConfig) {
    throw new Error(`Unknown provider: ${providerId}`);
  }
  const userId = opts.userId ?? DEFAULT_USER_ID;
  const apiKey = getProviderApiKey(providerId, userId);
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

/** Id de una entrada de la lista de modelos, o null si no es un id de texto. */
function modelIdOf(item: unknown): string | null {
  if (typeof item !== 'object' || item === null) return null;
  const id = (item as { id?: unknown }).id;
  return typeof id === 'string' && id !== '' ? id : null;
}

export async function fetchProviderModels(
  providerId: string,
  opts: { bypassCache?: boolean; userId?: string } = {},
): Promise<ModelInfo[]> {
  const userId = opts.userId ?? DEFAULT_USER_ID;
  const cacheKey = modelCacheKey(providerId, userId);
  const cached = _modelCache.get(cacheKey);
  if (!opts.bypassCache && cached && cached.expires > Date.now()) {
    return cached.data;
  }

  const providerConfig = getProviderConfig(providerId);
  if (!providerConfig) {
    throw new Error(`Unknown provider: ${providerId}`);
  }
  const apiKey = getProviderApiKey(providerId, userId);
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

  // Formato `{ data: [{ id, ... }] }`. OpenRouter añade campos (name, pricing…) que no se usan:
  // solo se toma el id, y se descartan las entradas sin id de texto.
  const data = (await response.json()) as { data?: unknown };
  const items: unknown[] = Array.isArray(data.data) ? data.data : [];
  const models: ModelInfo[] = items.flatMap((item) => {
    const rawId = modelIdOf(item);
    if (!rawId) return [];
    const id = providerId === 'google' && rawId.startsWith('models/') ? rawId.slice('models/'.length) : rawId;
    return [{ id, name: id }];
  });

  _modelCache.set(cacheKey, { data: models, expires: Date.now() + CACHE_TTL_MS });
  return models;
}

const AUTH_BODY_PATTERN = /api_key_expired|invalid_api_key|api_key_invalid/i;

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

const TAVILY_SEARCH_URL = 'https://api.tavily.com/search';
const TAVILY_TIMEOUT_MS = 15_000;

/**
 * Categoría de un status de Tavily. 432 (límite del plan agotado) y 433 (límite de pago por
 * uso) se tratan como 429.
 */
function tavilyStatusCategory(status: number): ProviderErrorCategory {
  if (status === 401 || status === 403) return 'auth';
  if (status === 429 || status === 432 || status === 433) return 'rate_limit';
  return 'unknown';
}

const OPENROUTER_KEY_URL = 'https://openrouter.ai/api/v1/key';

/**
 * Prueba de la key de OpenRouter sin coste: GET /api/v1/key (autenticado) en vez de una
 * completion contra un modelo cualquiera, que puede no estar disponible para la cuenta y
 * daría un falso "unknown". 401/403 → auth; 402 (sin créditos) → rate_limit.
 */
export async function probeOpenRouterKey(apiKey: string): Promise<ProviderTestResult> {
  try {
    const res = await fetch(OPENROUTER_KEY_URL, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(TAVILY_TIMEOUT_MS),
    });
    void res.body?.cancel().catch(() => {});
    if (res.ok) return { ok: true };
    if (res.status === 401 || res.status === 403) return { ok: false, error: 'auth' };
    if (res.status === 402 || res.status === 429) return { ok: false, error: 'rate_limit' };
    return { ok: false, error: 'unknown' };
  } catch {
    return { ok: false, error: 'network' };
  }
}

/**
 * Prueba de Tavily: una búsqueda mínima (consume un crédito). Solo sale la categoría del
 * fallo; el cuerpo de la respuesta nunca se devuelve ni se registra.
 */
async function probeTavily(apiKey: string): Promise<ProviderTestResult> {
  try {
    const response = await fetch(TAVILY_SEARCH_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'User-Agent': USER_AGENT,
      },
      body: JSON.stringify({ query: 'Bundestag', max_results: 1, search_depth: 'basic' }),
      signal: AbortSignal.timeout(TAVILY_TIMEOUT_MS),
    });
    // El cuerpo no interesa: se descarta para liberar la conexión.
    void response.body?.cancel().catch(() => undefined);
    if (response.ok) return { ok: true };
    return { ok: false, error: tavilyStatusCategory(response.status) };
  } catch (err) {
    return { ok: false, error: isNetworkError(err) ? 'network' : 'unknown' };
  }
}

/** Prueba de conexión de cada servicio del catálogo, por id. */
const SERVICE_PROBES: Readonly<Partial<Record<string, (apiKey: string) => Promise<ProviderTestResult>>>> = {
  tavily: probeTavily,
};

/** Prueba un servicio con su key efectiva. Un servicio sin prueba responde `unknown`. */
export async function probeService(serviceId: string, apiKey: string): Promise<ProviderTestResult> {
  const probe = SERVICE_PROBES[serviceId];
  if (!probe) return { ok: false, error: 'unknown' };
  return probe(apiKey);
}
