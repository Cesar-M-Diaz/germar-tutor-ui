import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateText } from 'ai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import {
  CONFIGURABLE_PROVIDERS,
  loadProvidersConfig,
  getAvailableProviders,
  getProviderConfig,
  getProviderApiKey,
  getModel,
  buildReasoningProviderOptions,
  fetchProviderModels,
  clearModelCache,
  classifyProviderError,
  getProviderSettingsEntry,
  listProviderSettings,
  probeService,
  ProviderRequestError,
} from '../../src/lib/providers';
import { getDb, resetDb } from '../../src/lib/database';
import { setProviderKey } from '../../src/lib/providerCredentials';

// Envolvemos createOpenAICompatible con un espía que sigue usando la implementación real.
vi.mock('@ai-sdk/openai-compatible', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ai-sdk/openai-compatible')>();
  return { ...actual, createOpenAICompatible: vi.fn(actual.createOpenAICompatible) };
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PROVIDER_KEY_ENVS = loadProvidersConfig().providers.map((p) => p.apiKeyEnv);
const ORIGINAL_FETCH = globalThis.fetch;

let dataDir: string;

beforeEach(() => {
  // La BD de proveedores vive en un directorio temporal: nunca tocar la BD real.
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'providers-lib-'));
  process.env.DATA_DIR = dataDir;
  process.env.SECRETS_KEY = 'providers-lib-test-key';
  for (const env of PROVIDER_KEY_ENVS) delete process.env[env];
  delete process.env.TAVILY_API_KEY;
  clearModelCache();
  vi.mocked(createOpenAICompatible).mockClear();
});

afterEach(() => {
  resetDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
  // Algunos tests sustituyen fetch a mano: restaurarlo evita que las llamadas se acumulen entre tests.
  globalThis.fetch = ORIGINAL_FETCH;
  vi.restoreAllMocks();
});

function lastCreateOptions(): { baseURL: string; headers?: Record<string, string> } {
  const calls = vi.mocked(createOpenAICompatible).mock.calls;
  return calls[calls.length - 1][0] as { baseURL: string; headers?: Record<string, string> };
}

function mockFetch(respond: (url: string, init: RequestInit) => Response) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) =>
    respond(String(input), init ?? {}),
  );
}

function modelsResponse(ids: string[]): Response {
  return new Response(JSON.stringify({ data: ids.map((id) => ({ id })) }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function chatCompletionResponse(): Response {
  return new Response(
    JSON.stringify({
      id: 'chatcmpl-1',
      created: 0,
      model: 'test-model',
      choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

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

  it('declares OpenCode Go with its documented base URL and session header', () => {
    expect(getProviderConfig('opencode-go')).toMatchObject({
      baseURL: 'https://opencode.ai/inference/go/v1',
      sessionHeader: 'x-opencode-session',
    });
  });

  it('declares no session header for providers that do not need one', () => {
    expect(getProviderConfig('kimi')!.sessionHeader).toBeUndefined();
  });
});

describe('API key resolution: saved key before env var', () => {
  it('uses the key saved from the UI over the env var', () => {
    process.env.KIMI_API_KEY = 'env-key-0000000000';
    setProviderKey(getDb(), 'kimi', 'ui-key-1111111111');

    expect(getProviderApiKey('kimi')).toBe('ui-key-1111111111');
    expect(getAvailableProviders()).toEqual([{ id: 'kimi', name: expect.any(String), source: 'db' }]);
  });

  it('falls back to the env var when nothing is saved and reports source env', () => {
    process.env.KIMI_API_KEY = 'env-key-0000000000';

    expect(getProviderApiKey('kimi')).toBe('env-key-0000000000');
    expect(getAvailableProviders()).toEqual([expect.objectContaining({ id: 'kimi', source: 'env' })]);
  });

  it('returns null and no provider when neither source has a key', () => {
    expect(getProviderApiKey('kimi')).toBeNull();
    expect(getProviderApiKey('nonexistent')).toBeNull();
    expect(getAvailableProviders()).toEqual([]);
  });

  it('uses the env var when the saved key cannot be decrypted, without logging the key', () => {
    setProviderKey(getDb(), 'kimi', 'ui-key-1111111111');
    process.env.SECRETS_KEY = 'rotated-key-without-the-old-one';
    process.env.KIMI_API_KEY = 'env-key-0000000000';
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(getProviderApiKey('kimi')).toBe('env-key-0000000000');
    expect(error).toHaveBeenCalled();
    expect(JSON.stringify(error.mock.calls)).not.toContain('ui-key-1111111111');
  });

  it('describes the settings catalog with source, hint and timestamp, never the key', () => {
    process.env.KIMI_API_KEY = 'env-key-0000000000';
    setProviderKey(getDb(), 'opencode-go', 'sk-opencode-test-1234567890abcd');

    const entries = listProviderSettings();
    const opencode = entries.find((e) => e.id === 'opencode-go')!;
    expect(opencode).toMatchObject({ configurable: true, hasKey: true, source: 'db', keyHint: '…abcd' });
    expect(typeof opencode.updatedAt).toBe('number');

    const kimi = entries.find((e) => e.id === 'kimi')!;
    expect(kimi).toMatchObject({ configurable: false, hasKey: true, source: 'env', keyHint: null, updatedAt: null });

    expect(JSON.stringify(entries)).not.toContain('sk-opencode-test-1234567890abcd');
    expect(JSON.stringify(entries)).not.toContain('env-key-0000000000');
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

describe('getModel request headers', () => {
  it('passes the chat session id as the OpenCode session header', () => {
    process.env.OPENCODE_GO_API_KEY = 'sk-opencode-test-1234567890abcd';

    getModel('opencode-go', 'model-x', { sessionId: 'chat-abc' });

    const options = lastCreateOptions();
    expect(options.baseURL).toBe('https://opencode.ai/inference/go/v1');
    expect(options.headers).toMatchObject({ 'x-opencode-session': 'chat-abc' });
  });

  it('keeps the two-argument form working, with a fresh session id', () => {
    process.env.OPENCODE_GO_API_KEY = 'sk-opencode-test-1234567890abcd';

    getModel('opencode-go', 'model-x');

    expect(lastCreateOptions().headers!['x-opencode-session']).toMatch(UUID_RE);
  });

  it('adds no session header for providers that do not require one', () => {
    process.env.KIMI_API_KEY = 'kimi-test-key-0000000000';

    getModel('kimi', 'moonshot-v1-8k', { sessionId: 'chat-abc' });

    expect(lastCreateOptions().headers).not.toHaveProperty('x-opencode-session');
  });

  it('identifies the app as germar-tutor/<package version> for every provider', () => {
    const { version } = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf-8')) as { version: string };
    process.env.KIMI_API_KEY = 'kimi-test-key-0000000000';

    getModel('kimi', 'moonshot-v1-8k');

    expect(lastCreateOptions().headers!['User-Agent']).toBe(`germar-tutor/${version}`);
  });

  it('puts the session id and the User-Agent on the wire', async () => {
    process.env.OPENCODE_GO_API_KEY = 'sk-opencode-test-1234567890abcd';
    const fetchSpy = mockFetch(() => chatCompletionResponse());

    await generateText({
      model: getModel('opencode-go', 'model-x', { sessionId: 'chat-wire' }),
      prompt: 'Hallo',
    });

    const headers = new Headers(fetchSpy.mock.calls[0][1]?.headers);
    expect(headers.get('x-opencode-session')).toBe('chat-wire');
    expect(headers.get('user-agent')).toMatch(/^germar-tutor\/\S+/);
  });

  it('authenticates with the saved UI key when no env var is set', async () => {
    setProviderKey(getDb(), 'kimi', 'ui-key-1111111111');
    const fetchSpy = mockFetch(() => chatCompletionResponse());

    await generateText({ model: getModel('kimi', 'moonshot-v1-8k'), prompt: 'Hallo' });

    expect(new Headers(fetchSpy.mock.calls[0][1]?.headers).get('authorization')).toBe(
      'Bearer ui-key-1111111111',
    );
  });
});

describe('fetchProviderModels', () => {
  it('authenticates with the saved UI key when no env var is set', async () => {
    setProviderKey(getDb(), 'kimi', 'ui-key-1111111111');
    const fetchSpy = mockFetch(() => modelsResponse(['moonshot-v1-8k']));

    const models = await fetchProviderModels('kimi');

    expect(models.map((m) => m.id)).toEqual(['moonshot-v1-8k']);
    const headers = fetchSpy.mock.calls[0][1]!.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer ui-key-1111111111');
    expect(headers['User-Agent']).toMatch(/^germar-tutor\//);
  });

  it('sends a session header to providers that require one', async () => {
    process.env.OPENCODE_GO_API_KEY = 'sk-opencode-test-1234567890abcd';
    const fetchSpy = mockFetch(() => modelsResponse(['model-x']));

    await fetchProviderModels('opencode-go');

    const headers = fetchSpy.mock.calls[0][1]!.headers as Record<string, string>;
    expect(headers['x-opencode-session']).toMatch(UUID_RE);
  });

  it('serves the cache until it is bypassed or cleared', async () => {
    process.env.KIMI_API_KEY = 'kimi-test-key-0000000000';
    const fetchSpy = mockFetch(() => modelsResponse(['moonshot-v1-8k']));

    await fetchProviderModels('kimi');
    await fetchProviderModels('kimi');
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    await fetchProviderModels('kimi', { bypassCache: true });
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    clearModelCache('kimi');
    await fetchProviderModels('kimi');
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it('throws a ProviderRequestError with the status but without the body in the message', async () => {
    process.env.KIMI_API_KEY = 'kimi-test-key-0000000000';
    mockFetch(() => new Response('{"error":"secret-provider-detail"}', { status: 401 }));

    const err = await fetchProviderModels('kimi').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ProviderRequestError);
    expect((err as ProviderRequestError).status).toBe(401);
    expect((err as Error).message).not.toContain('secret-provider-detail');
  });
});

describe('classifyProviderError', () => {
  it('maps 401 and 403 to auth', () => {
    expect(classifyProviderError(new ProviderRequestError(401, '', 'x'))).toBe('auth');
    expect(classifyProviderError(new ProviderRequestError(403, '', 'x'))).toBe('auth');
  });

  it('maps OpenCode api_key_expired bodies to auth whatever the status', () => {
    const err = new ProviderRequestError(400, '{"error":{"code":"api_key_expired"}}', 'x');
    expect(classifyProviderError(err)).toBe('auth');
  });

  it('maps AI SDK APICallError status codes the same way', () => {
    expect(classifyProviderError(Object.assign(new Error('x'), { statusCode: 401 }))).toBe('auth');
    expect(classifyProviderError(Object.assign(new Error('x'), { statusCode: 429 }))).toBe('rate_limit');
  });

  it('maps 429 to rate_limit and other statuses to unknown', () => {
    expect(classifyProviderError(new ProviderRequestError(429, '', 'x'))).toBe('rate_limit');
    expect(classifyProviderError(new ProviderRequestError(500, '', 'x'))).toBe('unknown');
    expect(classifyProviderError(new ProviderRequestError(400, 'MissingSessionID', 'x'))).toBe('unknown');
  });

  it('maps fetch failures, timeouts and AI SDK connection errors to network', () => {
    expect(classifyProviderError(new TypeError('fetch failed'))).toBe('network');

    const timeout = new Error('The operation was aborted due to timeout');
    timeout.name = 'TimeoutError';
    expect(classifyProviderError(timeout)).toBe('network');

    const wrapped = Object.assign(new Error('Cannot connect to API: fetch failed'), { name: 'AI_APICallError' });
    expect(classifyProviderError(wrapped)).toBe('network');
  });

  it('maps anything else to unknown', () => {
    expect(classifyProviderError(new Error('boom'))).toBe('unknown');
    expect(classifyProviderError('not an error')).toBe('unknown');
  });
});

describe('getModel reasoning and provider options (unchanged contract)', () => {
  it('builds the openaiCompatible reasoning option by default', () => {
    expect(buildReasoningProviderOptions('kimi', 'low')).toEqual({
      openaiCompatible: { reasoningEffort: 'low' },
    });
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

describe('settings catalog: OpenRouter, Google AI and services', () => {
  it('makes OpenRouter and Google AI configurable next to OpenCode Go', () => {
    expect(CONFIGURABLE_PROVIDERS).toEqual(['opencode-go', 'openrouter', 'google']);
  });

  it('describes Google AI as direct models, TTS and Google Search', () => {
    expect(getProviderSettingsEntry('google')).toMatchObject({
      kind: 'provider',
      configurable: true,
      description: 'API directa de Google AI Studio: modelos Gemini, voz (Gemini TTS) y búsqueda web (Google Search).',
    });
  });

  it('strips models/ prefix from Google AI /models payloads', async () => {
    process.env.GEMINI_API_KEY = 'AIzaSy-test-key-000000';
    mockFetch(
      () =>
        new Response(
          JSON.stringify({
            data: [{ id: 'models/gemini-3.8-flash' }, { id: 'gemini-3.8-pro' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );

    const models = await fetchProviderModels('google', { bypassCache: true });
    expect(models).toEqual([
      { id: 'gemini-3.8-flash', name: 'gemini-3.8-flash' },
      { id: 'gemini-3.8-pro', name: 'gemini-3.8-pro' },
    ]);
  });

  it('classifies Google HTTP 400 API_KEY_INVALID as auth', () => {
    const err = new ProviderRequestError(400, '{"error":{"status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}', 'bad');
    expect(classifyProviderError(err)).toBe('auth');
  });

  it('describes OpenRouter as the voice provider, optionally a text model', () => {
    expect(getProviderSettingsEntry('openrouter')).toMatchObject({
      kind: 'provider',
      configurable: true,
      description: 'Se usa para la voz (Gemini TTS) y, opcionalmente, como modelo de texto.',
    });
  });

  it('lists Tavily as a configurable service after the AI providers, outside the model selector', () => {
    const entries = listProviderSettings();

    expect(entries[entries.length - 1]).toMatchObject({
      id: 'tavily',
      name: 'Tavily',
      kind: 'service',
      configurable: true,
      description: 'Búsqueda web de noticias para la generación',
      hasKey: false,
      source: null,
    });
    expect(entries.filter((e) => e.kind === 'provider').map((e) => e.id)).not.toContain('tavily');
    expect(getAvailableProviders().map((p) => p.id)).not.toContain('tavily');
  });

  it('reports a Tavily key by source: the one saved in the UI first, then TAVILY_API_KEY', () => {
    process.env.TAVILY_API_KEY = 'tvly-env-0000000000';
    expect(getProviderSettingsEntry('tavily')).toMatchObject({
      hasKey: true,
      source: 'env',
      keyHint: null,
      updatedAt: null,
    });

    setProviderKey(getDb(), 'tavily', 'tvly-ui-key-9999wxyz');
    expect(getProviderSettingsEntry('tavily')).toMatchObject({
      kind: 'service',
      hasKey: true,
      source: 'db',
      keyHint: '…wxyz',
    });
    expect(JSON.stringify(listProviderSettings())).not.toContain('tvly-ui-key-9999wxyz');
  });

  it('returns null for an id that is neither a provider nor a service', () => {
    expect(getProviderSettingsEntry('nonexistent')).toBeNull();
  });

  it('resolves an OpenRouter key saved from the UI over OPENROUTER_API_KEY', () => {
    process.env.OPENROUTER_API_KEY = 'env-or-0000000000';
    setProviderKey(getDb(), 'openrouter', 'ui-or-1111111111');

    expect(getProviderApiKey('openrouter')).toBe('ui-or-1111111111');
  });

  it('reads OpenRouter /models payloads: ids only, extra fields and id-less entries ignored', async () => {
    process.env.OPENROUTER_API_KEY = 'env-or-0000000000';
    mockFetch(
      () =>
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'google/gemini-2.5-flash',
                name: 'Google: Gemini 2.5 Flash',
                created: 1,
                context_length: 1048576,
                pricing: { prompt: '0' },
              },
              { name: 'entry without id' },
              { id: 'openrouter/auto', name: 'Auto Router' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );

    expect(await fetchProviderModels('openrouter', { bypassCache: true })).toEqual([
      { id: 'google/gemini-2.5-flash', name: 'google/gemini-2.5-flash' },
      { id: 'openrouter/auto', name: 'openrouter/auto' },
    ]);
  });

  it('answers an empty model list when the payload has no data array', async () => {
    process.env.OPENROUTER_API_KEY = 'env-or-0000000000';
    mockFetch(() => new Response(JSON.stringify({ error: 'unexpected' }), { status: 200 }));

    expect(await fetchProviderModels('openrouter', { bypassCache: true })).toEqual([]);
  });
});

describe('probeService: Tavily check', () => {
  const TAVILY = 'tvly-probe-0123456789abcdef';

  it('sends one minimal search with the key as a bearer token and reports ok', async () => {
    const fetchSpy = mockFetch(() => new Response(JSON.stringify({ results: [] }), { status: 200 }));

    expect(await probeService('tavily', TAVILY)).toEqual({ ok: true });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.tavily.com/search');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TAVILY}`);
    expect(JSON.parse(String(init.body))).toEqual({ query: 'Bundestag', max_results: 1, search_depth: 'basic' });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    [401, 'auth'],
    [403, 'auth'],
    [429, 'rate_limit'],
    [432, 'rate_limit'],
    [400, 'unknown'],
    [500, 'unknown'],
  ])('maps HTTP %i to %s and never echoes the response body', async (status, error) => {
    mockFetch(() => new Response(JSON.stringify({ error: TAVILY }), { status }));

    const result = await probeService('tavily', TAVILY);
    expect(result).toEqual({ ok: false, error });
    expect(JSON.stringify(result)).not.toContain(TAVILY);
  });

  it('maps unreachable hosts and timeouts to network', async () => {
    mockFetch(() => {
      throw new TypeError('fetch failed');
    });
    expect(await probeService('tavily', TAVILY)).toEqual({ ok: false, error: 'network' });

    mockFetch(() => {
      throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    });
    expect(await probeService('tavily', TAVILY)).toEqual({ ok: false, error: 'network' });
  });

  it('maps any other failure to unknown', async () => {
    mockFetch(() => {
      throw new Error('something else');
    });
    expect(await probeService('tavily', TAVILY)).toEqual({ ok: false, error: 'unknown' });
  });

  it('answers unknown without any request for a service without a probe', async () => {
    const fetchSpy = mockFetch(() => new Response('{}', { status: 200 }));

    expect(await probeService('no-such-service', TAVILY)).toEqual({ ok: false, error: 'unknown' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
