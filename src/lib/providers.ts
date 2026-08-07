import fs from 'node:fs';
import path from 'node:path';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';
import { REASONING_EFFORTS } from '../types/provider';
import type { ProvidersConfigFile, ProviderConfig, AvailableProvider, ModelInfo, ReasoningEffort } from '../types/provider';

const CONFIG_PATH = process.env.PROVIDERS_CONFIG_PATH
  ? path.resolve(process.env.PROVIDERS_CONFIG_PATH)
  : path.resolve(process.cwd(), 'providers.config.json');

/** Config degradada cuando el archivo falta o está corrupto: sin providers. */
const EMPTY_CONFIG: ProvidersConfigFile = { providers: [], defaultProvider: '' };

let _config: ProvidersConfigFile | null = null;
const _modelCache = new Map<string, { data: ModelInfo[]; expires: number }>();
const CACHE_TTL_MS = 5 * 60 * 1000;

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

export function getAvailableProviders(): AvailableProvider[] {
  const config = loadProvidersConfig();
  return config.providers
    .filter((p) => {
      const key = process.env[p.apiKeyEnv];
      return key !== undefined && key !== '';
    })
    .map((p) => ({ id: p.id, name: p.name }));
}

export function getProviderConfig(providerId: string): ProviderConfig | null {
  const config = loadProvidersConfig();
  return config.providers.find((p) => p.id === providerId) ?? null;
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

export function getModel(providerId: string, modelId: string): LanguageModel {
  const providerConfig = getProviderConfig(providerId);
  if (!providerConfig) {
    throw new Error(`Unknown provider: ${providerId}`);
  }
  const apiKey = process.env[providerConfig.apiKeyEnv];
  if (!apiKey) {
    throw new Error(`Provider ${providerId} is not configured`);
  }
  const provider = createOpenAICompatible({
    baseURL: providerConfig.baseURL,
    apiKey,
    name: providerConfig.name,
  });
  return provider(modelId);
}

export async function fetchProviderModels(providerId: string): Promise<ModelInfo[]> {
  const cacheKey = providerId;
  const cached = _modelCache.get(cacheKey);
  if (cached && cached.expires > Date.now()) {
    return cached.data;
  }

  const providerConfig = getProviderConfig(providerId);
  if (!providerConfig) {
    throw new Error(`Unknown provider: ${providerId}`);
  }
  const apiKey = process.env[providerConfig.apiKeyEnv];
  if (!apiKey) {
    throw new Error(`Provider ${providerId} is not configured`);
  }

  const url = `${providerConfig.baseURL.replace(/\/$/, '')}/models`;
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${apiKey}` },
    // Fail-fast: un provider local/inalcanzable no debe colgar la petición.
    signal: AbortSignal.timeout(5000),
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch models from ${providerId}: ${response.status}`);
  }

  const data = await response.json();
  const models: ModelInfo[] = (data.data ?? []).map((m: { id: string; owned_by?: string }) => ({
    id: m.id,
    name: m.id,
  }));

  _modelCache.set(cacheKey, { data: models, expires: Date.now() + CACHE_TTL_MS });
  return models;
}
