import fs from 'node:fs';
import path from 'node:path';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';
import type { ProvidersConfigFile, ProviderConfig, AvailableProvider, ModelInfo } from '../types/provider';

const CONFIG_PATH = path.resolve(process.cwd(), 'providers.config.json');

let _config: ProvidersConfigFile | null = null;
const _modelCache = new Map<string, { data: ModelInfo[]; expires: number }>();
const CACHE_TTL_MS = 5 * 60 * 1000;

export function loadProvidersConfig(): ProvidersConfigFile {
  if (_config) return _config;
  const raw = fs.readFileSync(CONFIG_PATH, 'utf-8');
  _config = JSON.parse(raw) as ProvidersConfigFile;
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

export function getModel(providerId: string, modelId: string): LanguageModel {
  const providerConfig = getProviderConfig(providerId);
  if (!providerConfig) {
    throw new Error(`Unknown provider: ${providerId}`);
  }
  const apiKey = process.env[providerConfig.apiKeyEnv];
  if (!apiKey) {
    throw new Error(`Provider ${providerId} is not configured (missing ${providerConfig.apiKeyEnv})`);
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
