import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { loadProvidersConfig, getAvailableProviders, getProviderConfig } from '../../src/lib/providers';

describe('loadProvidersConfig', () => {
  it('loads the config file with providers array', () => {
    const config = loadProvidersConfig();
    expect(config.providers.length).toBeGreaterThan(0);
    expect(config.defaultProvider).toBeTruthy();
  });

  it('each provider has id, name, baseURL, apiKeyEnv', () => {
    const config = loadProvidersConfig();
    for (const p of config.providers) {
      expect(p.id).toBeTruthy();
      expect(p.name).toBeTruthy();
      expect(p.baseURL).toBeTruthy();
      expect(p.apiKeyEnv).toBeTruthy();
    }
  });
});

describe('getAvailableProviders', () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it('returns only providers whose API key env var is set', () => {
    process.env.KIMI_API_KEY = 'test-key';
    delete process.env.OPENCODE_GO_API_KEY;
    delete process.env.OPENROUTER_API_KEY;

    const providers = getAvailableProviders();
    const ids = providers.map((p) => p.id);
    expect(ids).toContain('kimi');
    expect(ids).not.toContain('opencode-go');
  });

  it('returns empty array when no keys configured', () => {
    for (const key of ['OPENCODE_GO_API_KEY', 'KIMI_API_KEY', 'OPENROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'GLM_API_KEY', 'LMSTUDIO_API_KEY']) {
      delete process.env[key];
    }
    expect(getAvailableProviders()).toEqual([]);
  });

  it('does not expose API keys or base URLs', () => {
    process.env.KIMI_API_KEY = 'secret-key';
    const providers = getAvailableProviders();
    const json = JSON.stringify(providers);
    expect(json).not.toContain('secret-key');
    for (const p of providers) {
      expect(p).not.toHaveProperty('baseURL');
      expect(p).not.toHaveProperty('apiKeyEnv');
    }
  });
});

describe('getProviderConfig', () => {
  it('returns the full config for a known provider', () => {
    const config = getProviderConfig('kimi');
    expect(config).toBeTruthy();
    expect(config!.id).toBe('kimi');
    expect(config!.baseURL).toBeTruthy();
  });

  it('returns null for unknown provider', () => {
    expect(getProviderConfig('nonexistent')).toBeNull();
  });
});
