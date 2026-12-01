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

/** Degraded config used when the file is missing or corrupt: no providers. */
const EMPTY_CONFIG: ProvidersConfigFile = { providers: [], defaultProvider: '' };

/**
 * AI providers whose API key is managed from Settings. Adding an id here enables it
 * in the UI and in the settings API. Catalog services (web search…) are always
 * configurable and do not go through this list.
 */
export const CONFIGURABLE_PROVIDERS: readonly string[] = ['opencode-go', 'openrouter', 'google'];

/** What each provider is used for, shown on its Settings card. */
const PROVIDER_DESCRIPTIONS: Readonly<Partial<Record<string, string>>> = {
  openrouter: 'Se usa para la voz (Gemini TTS) y, opcionalmente, como modelo de texto.',
  google: 'API directa de Google AI Studio: modelos Gemini, voz (Gemini TTS) y búsqueda web (Google Search).',
};

let _config: ProvidersConfigFile | null = null;
const _modelCache = new Map<string, { data: ModelInfo[]; expires: number }>();
const CACHE_TTL_MS = 5 * 60 * 1000;

/** package.json version, so that the User-Agent identifies the app's traffic. */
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

/** Non-OK response from a provider. `body` is only used to classify the failure: it never goes into the message. */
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
  return err instanceof Error ? err.message : 'unknown error';
}

/**
 * Effective key of a provider for a user: the one saved from the UI (encrypted in the DB)
 * takes precedence over the `apiKeyEnv` environment variable. Server environment variables
 * are used ONLY as a fallback for the owner (`default`), never for other users.
 */
function resolveProviderKey(config: ProviderConfig, userId: string = DEFAULT_USER_ID): ResolvedKey | null {
  try {
    const stored = getProviderKey(getDb(), config.id, userId);
    if (stored) return { apiKey: stored, source: 'db' };
  } catch (err) {
    console.error(`[providers] could not read the saved key for ${config.id}: ${errorMessageOf(err)}`);
  }
  if (!isOwnerUser(userId)) return null;
  const fromEnv = process.env[config.apiKeyEnv];
  return fromEnv ? { apiKey: fromEnv, source: 'env' } : null;
}

/** Effective key of the provider for the user (DB; environment only for the owner), or null. */
export function getProviderApiKey(providerId: string, userId: string = DEFAULT_USER_ID): string | null {
  const config = getProviderConfig(providerId);
  return config ? (resolveProviderKey(config, userId)?.apiKey ?? null) : null;
}

/** Providers with a key available to the user. Never exposes keys or URLs. */
export function getAvailableProviders(userId: string = DEFAULT_USER_ID): AvailableProvider[] {
  const available: AvailableProvider[] = [];
  for (const provider of loadProvidersConfig().providers) {
    const resolved = resolveProviderKey(provider, userId);
    if (resolved) available.push({ id: provider.id, name: provider.name, source: resolved.source });
  }
  return available;
}

/** What describes an entry in the Settings catalog, whether an AI provider or a service. */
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
 * User's Settings catalog: the AI providers from the config, followed by the services,
 * with the status of each of the user's keys (no secrets).
 */
export function listProviderSettings(userId: string = DEFAULT_USER_ID): ProviderSettingsEntry[] {
  const credentials = new Map(listProviderCredentials(getDb(), userId).map((c) => [c.provider_id, c]));
  return [
    ...loadProvidersConfig().providers.map((p) => providerEntry(p, credentials, userId)),
    ...SERVICE_CATALOG.map((s) => serviceEntry(s, credentials, userId)),
  ];
}

/** Status of a catalog entry (provider or service) for the user, or null if the id does not exist. */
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

/** Invalidates a provider's cached model list (or all of them if no id is given). */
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
 * Request headers: they identify the app and, if the provider requires it, the session
 * ID. Without a `sessionId` (one-off calls) a new ID is used, because the
 * provider rejects requests without the header.
 */
function buildRequestHeaders(config: ProviderConfig, sessionId?: string): Record<string, string> {
  const headers: Record<string, string> = { 'User-Agent': USER_AGENT };
  if (config.sessionHeader) {
    headers[config.sessionHeader] = sessionId ?? randomUUID();
  }
  return headers;
}

/**
 * fetch of the chat requests. The SDK sets its own `user-agent` on each call,
 * which replaces the `User-Agent` header from the config; that is why the app token is
 * prepended here, in the last layer.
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

/** Id of a model-list entry, or null if it is not a text id. */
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
    // Fail fast: an unreachable or local provider must not hang the request.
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

  // Format `{ data: [{ id, ... }] }`. OpenRouter adds fields (name, pricing…) that are not used:
  // only the id is taken, and entries without a text id are discarded.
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
  // fetch() rejects with TypeError('fetch failed'); the SDK wraps it as "Cannot connect to API".
  return (err.name === 'TypeError' && /fetch failed/i.test(err.message)) || /Cannot connect to API/.test(err.message);
}

/**
 * Maps a provider failure to a UI-safe category. It looks at the status and
 * the error body (e.g. OpenCode `api_key_expired`), but it never returns or
 * logs its content.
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
 * Category of a Tavily status. 432 (plan limit exhausted) and 433 (pay-as-you-go limit
 * reached) are treated as 429.
 */
function tavilyStatusCategory(status: number): ProviderErrorCategory {
  if (status === 401 || status === 403) return 'auth';
  if (status === 429 || status === 432 || status === 433) return 'rate_limit';
  return 'unknown';
}

const OPENROUTER_KEY_URL = 'https://openrouter.ai/api/v1/key';

/**
 * Tests the OpenRouter key at no cost: GET /api/v1/key (authenticated) instead of a
 * completion against an arbitrary model, which may not be available to the account and
 * would give a false "unknown". 401/403 → auth; 402 (no credits) → rate_limit.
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
 * Tavily test: a minimal search (costs one credit). Only the failure category is
 * returned; the response body is never returned or logged.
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
    // The body is not needed: it is discarded to free the connection.
    void response.body?.cancel().catch(() => undefined);
    if (response.ok) return { ok: true };
    return { ok: false, error: tavilyStatusCategory(response.status) };
  } catch (err) {
    return { ok: false, error: isNetworkError(err) ? 'network' : 'unknown' };
  }
}

/** Connection test for each catalog service, by id. */
const SERVICE_PROBES: Readonly<Partial<Record<string, (apiKey: string) => Promise<ProviderTestResult>>>> = {
  tavily: probeTavily,
};

/** Tests a service with its effective key. A service without a test responds `unknown`. */
export async function probeService(serviceId: string, apiKey: string): Promise<ProviderTestResult> {
  const probe = SERVICE_PROBES[serviceId];
  if (!probe) return { ok: false, error: 'unknown' };
  return probe(apiKey);
}
