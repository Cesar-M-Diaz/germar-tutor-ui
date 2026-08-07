import { describe, it, expect, vi, afterEach } from 'vitest';
import { generateText } from 'ai';
import {
  loadProvidersConfig,
  getAvailableProviders,
  getProviderConfig,
  getModel,
  buildReasoningProviderOptions,
  fetchProviderModels,
} from '../../src/lib/providers';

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

describe('getModel error sanitization', () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  it('throws without leaking the env var name when the key is missing', () => {
    delete process.env.LMSTUDIO_API_KEY;

    expect(() => getModel('lmstudio', 'local-model')).toThrow(/not configured/);
    expect(() => getModel('lmstudio', 'local-model')).not.toThrow(/LMSTUDIO_API_KEY/);
  });

  it('fetchProviderModels sends an AbortSignal timeout so unreachable providers fail fast', async () => {
    process.env.LMSTUDIO_API_KEY = 'test-key';
    let capturedSignal: unknown = null;
    global.fetch = vi.fn(async (_url: unknown, init: unknown) => {
      capturedSignal = (init as { signal?: unknown }).signal;
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    await fetchProviderModels('lmstudio');

    expect(capturedSignal).toBeInstanceOf(AbortSignal);
    expect((capturedSignal as AbortSignal).aborted).toBe(false);
  });
});

describe('OpenRouter reasoning serialization (integration)', () => {
  const savedEnv = { ...process.env };
  const originalFetch = global.fetch;

  afterEach(() => {
    process.env = { ...savedEnv };
    global.fetch = originalFetch;
  });

  it('sends `reasoning: { effort }` in the outgoing request body and no top-level reasoning_effort', async () => {
    process.env.OPENROUTER_API_KEY = 'test-key';

    let capturedUrl = '';
    let capturedBody: Record<string, unknown> | null = null;
    global.fetch = vi.fn(async (url: unknown, init: unknown) => {
      capturedUrl = String(url);
      capturedBody = JSON.parse((init as { body: string }).body) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          id: 'chatcmpl-1',
          created: 0,
          model: 'test-model',
          choices: [
            { index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    const model = getModel('openrouter', 'test-model');
    await generateText({
      model,
      prompt: 'Hallo',
      providerOptions: buildReasoningProviderOptions('openrouter', 'medium'),
    });

    expect(capturedUrl).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(capturedBody).not.toBeNull();
    expect(capturedBody!.reasoning).toEqual({ effort: 'medium' });
    expect(capturedBody!).not.toHaveProperty('reasoning_effort');
  });
});
