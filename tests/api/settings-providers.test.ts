import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GET as listProviders, ALL as listAll } from '../../src/pages/api/settings/providers/index';
import { PUT, DELETE, ALL as providerAll } from '../../src/pages/api/settings/providers/[providerId]';
import { POST as testProvider, ALL as testAll } from '../../src/pages/api/settings/providers/[providerId]/test';
import { getDb, resetDb } from '../../src/lib/database';
import { getProviderKey } from '../../src/lib/providerCredentials';
import { clearModelCache, fetchProviderModels, loadProvidersConfig } from '../../src/lib/providers';
import { AI_LIMITS, consumeAiQuota, resetAiQuotaMemory } from '../../src/lib/rateLimit';

const BASE = 'http://localhost/api/settings/providers';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEY = 'sk-opencode-test-0123456789abcdef';
const KEY_HINT = '…cdef';
const PROVIDER_KEY_ENVS = loadProvidersConfig().providers.map((p) => p.apiKeyEnv);
const ORIGINAL_ENV = { ...process.env };
const ORIGINAL_FETCH = globalThis.fetch;

let dataDir: string;

beforeEach(() => {
  // The providers DB lives in a temporary directory: never touch the real DB.
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-providers-'));
  process.env.DATA_DIR = dataDir;
  process.env.SECRETS_KEY = 'settings-providers-test-key';
  process.env.NODE_ENV = 'test';
  for (const env of PROVIDER_KEY_ENVS) delete process.env[env];
  delete process.env.TAVILY_API_KEY;
  clearModelCache();
  resetAiQuotaMemory();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  resetDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
  process.env = { ...ORIGINAL_ENV };
  globalThis.fetch = ORIGINAL_FETCH;
  vi.restoreAllMocks();
});

/** Minimal APIRoute context: the handlers only use request and params. */
function ctx(request: Request, providerId?: string): any {
  return { request, params: { providerId } };
}

function jsonRequest(method: 'PUT' | 'POST', body: unknown, contentType = 'application/json'): Request {
  return new Request(`${BASE}/opencode-go`, {
    method,
    headers: { 'Content-Type': contentType },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function putKey(providerId: string, apiKey: string): Promise<Response> {
  return await PUT(ctx(jsonRequest('PUT', { apiKey }), providerId));
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const modelsOk = (ids: string[]) => () =>
  json(200, { data: ids.map((id) => ({ id })) });
const chatOk = () =>
  json(200, {
    id: 'chatcmpl-1',
    created: 0,
    model: 'model-a',
    choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
const failWith = (status: number, body = '{"error":"x"}') => () => new Response(body, { status });
const unreachable = () => {
  throw new TypeError('fetch failed');
};

interface Call {
  url: string;
  init: RequestInit;
}

/** Simulates the provider: each endpoint answers with its handler, and the calls are recorded. */
function mockProvider(handlers: { models?: () => Response; chat?: () => Response; key?: () => Response } = {}): Call[] {
  const calls: Call[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    calls.push({ url, init: init ?? {} });
    if (url === 'https://openrouter.ai/api/v1/key') return (handlers.key ?? (() => json(200, { data: { usage: 0 } })))();
    if (url.endsWith('/chat/completions')) return (handlers.chat ?? chatOk)();
    if (url.endsWith('/models')) return (handlers.models ?? modelsOk(['model-a']))();
    throw new Error(`unexpected request: ${url}`);
  });
  return calls;
}

function modelCalls(calls: Call[]): Call[] {
  return calls.filter((c) => c.url.endsWith('/models'));
}

/** The key must never appear in any response. */
function expectNoKey(text: string): void {
  expect(text).not.toContain(KEY);
}

async function listEntry(providerId: string) {
  const res = await listProviders(ctx(new Request(BASE)));
  const body = (await res.json()) as { providers: Array<Record<string, unknown>> };
  return body.providers.find((p) => p.id === providerId);
}

describe('GET /api/settings/providers', () => {
  it('lists the AI providers, then the services, with opencode-go, openrouter, google and tavily configurable', async () => {
    const res = await listProviders(ctx(new Request(BASE)));

    expect(res.status).toBe(200);
    const { providers } = (await res.json()) as {
      providers: Array<{ id: string; kind: string; configurable: boolean }>;
    };
    expect(providers.map((p) => p.id)).toEqual([...loadProvidersConfig().providers.map((p) => p.id), 'tavily']);
    expect(providers.filter((p) => p.kind === 'service').map((p) => p.id)).toEqual(['tavily']);
    expect(providers.filter((p) => p.configurable).map((p) => p.id)).toEqual([
      'opencode-go',
      'openrouter',
      'google',
      'tavily',
    ]);
    expect(await listEntry('opencode-go')).toEqual({
      id: 'opencode-go',
      name: 'OpenCode Go',
      kind: 'provider',
      description: null,
      configurable: true,
      hasKey: false,
      source: null,
      keyHint: null,
      updatedAt: null,
    });
  });

  it('shows an env-sourced key without a hint', async () => {
    process.env.OPENCODE_GO_API_KEY = 'env-key-0000000000';

    expect(await listEntry('opencode-go')).toEqual({
      id: 'opencode-go',
      name: 'OpenCode Go',
      kind: 'provider',
      description: null,
      configurable: true,
      hasKey: true,
      source: 'env',
      keyHint: null,
      updatedAt: null,
    });
  });

  it('shows a UI-saved key with its hint and timestamp, and never the key', async () => {
    await putKey('opencode-go', KEY);

    const res = await listProviders(ctx(new Request(BASE)));
    const text = await res.text();

    expect(JSON.parse(text).providers.find((p: { id: string }) => p.id === 'opencode-go')).toEqual({
      id: 'opencode-go',
      name: 'OpenCode Go',
      kind: 'provider',
      description: null,
      configurable: true,
      hasKey: true,
      source: 'db',
      keyHint: KEY_HINT,
      updatedAt: expect.any(Number),
    });
    expectNoKey(text);
  });
});

describe('PUT /api/settings/providers/:providerId', () => {
  it('stores the trimmed key and returns the provider entry without the key', async () => {
    const res = await putKey('opencode-go', `  ${KEY}  `);

    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      id: 'opencode-go',
      name: 'OpenCode Go',
      kind: 'provider',
      description: null,
      configurable: true,
      hasKey: true,
      source: 'db',
      keyHint: KEY_HINT,
      updatedAt: expect.any(Number),
    });
    expectNoKey(text);
    expect(getProviderKey(getDb(), 'opencode-go')).toBe(KEY);
  });

  it('stores the key encrypted at rest, with only its hint in plain text', async () => {
    await putKey('opencode-go', KEY);

    const row = getDb()
      .prepare('SELECT api_key_enc, key_hint FROM provider_credentials WHERE provider_id = ?')
      .get('opencode-go') as { api_key_enc: string; key_hint: string };
    expect(row.api_key_enc.startsWith('v1:')).toBe(true);
    expect(row.api_key_enc).not.toContain(KEY);
    expect(row.key_hint).toBe(KEY_HINT);
  });

  it('replaces the saved key and clears the cached model list', async () => {
    process.env.OPENCODE_GO_API_KEY = 'env-key-0000000000';
    const calls = mockProvider({ models: modelsOk(['model-a']) });
    await fetchProviderModels('opencode-go');
    expect(modelCalls(calls)).toHaveLength(1);

    await putKey('opencode-go', KEY);
    await fetchProviderModels('opencode-go');

    // After saving, the list is requested again and now uses the saved key (not the one from the environment).
    expect(modelCalls(calls)).toHaveLength(2);
    expect(new Headers(modelCalls(calls)[1].init.headers).get('authorization')).toBe(`Bearer ${KEY}`);
  });

  it('answers 415 unless the body is declared as JSON, and stores nothing', async () => {
    const form = await PUT(
      ctx(jsonRequest('PUT', `apiKey=${KEY}`, 'application/x-www-form-urlencoded'), 'opencode-go'),
    );
    const undeclared = await PUT(
      ctx(new Request(`${BASE}/opencode-go`, { method: 'PUT', body: JSON.stringify({ apiKey: KEY }) }), 'opencode-go'),
    );

    expect(form.status).toBe(415);
    expect(undeclared.status).toBe(415);
    expect(getProviderKey(getDb(), 'opencode-go')).toBeNull();
  });

  it('accepts a JSON content type with a charset parameter', async () => {
    const res = await PUT(
      ctx(jsonRequest('PUT', { apiKey: KEY }, 'application/json; charset=utf-8'), 'opencode-go'),
    );
    expect(res.status).toBe(200);
  });

  it('answers 404 for unknown providers', async () => {
    const res = await PUT(ctx(jsonRequest('PUT', { apiKey: KEY }), 'nope'));
    expect(res.status).toBe(404);
  });

  it('answers 400 for providers that are not configurable yet, and stores nothing', async () => {
    const res = await PUT(ctx(jsonRequest('PUT', { apiKey: KEY }), 'kimi'));

    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/no admite/);
    expect(getProviderKey(getDb(), 'kimi')).toBeNull();
  });

  it('rejects malformed keys with 400', async () => {
    const invalidBodies: unknown[] = [
      {},
      { apiKey: 42 },
      { apiKey: null },
      { apiKey: 'short' },
      { apiKey: 'x'.repeat(9) },
      { apiKey: 'x'.repeat(501) },
      { apiKey: '     ' },
      { apiKey: 'sk-abc def-1234567' },
      { apiKey: 'sk-abc\tdef-1234567' },
      { apiKey: ['sk-array-1234567890'] },
      null,
    ];
    for (const body of invalidBodies) {
      const res = await PUT(ctx(jsonRequest('PUT', body), 'opencode-go'));
      expect(res.status, JSON.stringify(body)).toBe(400);
    }

    const invalidJson = new Request(`${BASE}/opencode-go`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: '{not json',
    });
    expect((await PUT(ctx(invalidJson, 'opencode-go'))).status).toBe(400);
    expect(getProviderKey(getDb(), 'opencode-go')).toBeNull();
  });

  it('accepts keys of exactly 10 and 500 characters', async () => {
    expect((await putKey('opencode-go', 'x'.repeat(10))).status).toBe(200);
    expect((await putKey('opencode-go', 'x'.repeat(500))).status).toBe(200);
  });

  it('answers 500 without leaking the key or the config detail when encryption is unavailable', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.SECRETS_KEY;

    const res = await putKey('opencode-go', KEY);

    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text).error).toBe('No se pudo guardar el token');
    expect(text).not.toContain('SECRETS_KEY');
    expectNoKey(text);
    // The detail does reach the server log, but without the key.
    const logged = vi.mocked(console.error).mock.calls.map((args) => args.map(String).join(' ')).join('\n');
    expect(logged).toContain('SECRETS_KEY');
    expect(logged).not.toContain(KEY);
  });
});

describe('DELETE /api/settings/providers/:providerId', () => {
  it('removes the saved key with 204 and falls back to the env var', async () => {
    process.env.OPENCODE_GO_API_KEY = 'env-key-0000000000';
    await putKey('opencode-go', KEY);

    const res = await DELETE(ctx(new Request(`${BASE}/opencode-go`, { method: 'DELETE' }), 'opencode-go'));

    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect(getProviderKey(getDb(), 'opencode-go')).toBeNull();
    expect(await listEntry('opencode-go')).toMatchObject({ hasKey: true, source: 'env', keyHint: null });
  });

  it('leaves the provider without a key when no env var exists', async () => {
    await putKey('opencode-go', KEY);

    await DELETE(ctx(new Request(`${BASE}/opencode-go`, { method: 'DELETE' }), 'opencode-go'));

    expect(await listEntry('opencode-go')).toMatchObject({ hasKey: false, source: null, keyHint: null });
  });

  it('answers 204 when there was nothing to delete', async () => {
    const first = await DELETE(ctx(new Request(`${BASE}/opencode-go`, { method: 'DELETE' }), 'opencode-go'));
    const second = await DELETE(ctx(new Request(`${BASE}/opencode-go`, { method: 'DELETE' }), 'opencode-go'));

    expect(first.status).toBe(204);
    expect(second.status).toBe(204);
  });

  it('clears the cached model list', async () => {
    process.env.OPENCODE_GO_API_KEY = 'env-key-0000000000';
    const calls = mockProvider({ models: modelsOk(['model-a']) });
    await fetchProviderModels('opencode-go');

    await DELETE(ctx(new Request(`${BASE}/opencode-go`, { method: 'DELETE' }), 'opencode-go'));
    await fetchProviderModels('opencode-go');

    expect(modelCalls(calls)).toHaveLength(2);
  });

  it('answers 404 for unknown providers and 400 for non-configurable ones', async () => {
    const unknown = await DELETE(ctx(new Request(`${BASE}/nope`, { method: 'DELETE' }), 'nope'));
    const notConfigurable = await DELETE(ctx(new Request(`${BASE}/kimi`, { method: 'DELETE' }), 'kimi'));

    expect(unknown.status).toBe(404);
    expect(notConfigurable.status).toBe(400);
  });
});

describe('POST /api/settings/providers/:providerId/test AI usage limits', () => {
  function fillMinute(): void {
    for (let i = 0; i < AI_LIMITS['provider-check'].perMinute; i += 1) {
      consumeAiQuota(getDb(), 'default', 'provider-check');
    }
  }

  function countedCalls(): number {
    return (getDb().prepare('SELECT COALESCE(SUM(count), 0) AS n FROM ai_usage').get() as { n: number }).n;
  }

  it('a test without a saved token answers 400 and spends no quota', async () => {
    const res = await testProvider(ctx(jsonRequest('POST', {}), 'opencode-go'));

    expect(res.status).toBe(400);
    expect(countedCalls()).toBe(0);
  });

  it('answers 429 with Retry-After once the minute window is full, before the provider is contacted', async () => {
    await putKey('opencode-go', KEY);
    const calls = mockProvider({ models: modelsOk(['model-a']) });
    fillMinute();

    const res = await testProvider(ctx(jsonRequest('POST', {}), 'opencode-go'));

    expect(res.status).toBe(429);
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
    expect(calls).toHaveLength(0);
  });

  it('a provider test that reaches the provider counts one unit', async () => {
    await putKey('opencode-go', KEY);
    mockProvider({ models: modelsOk(['model-a']) });

    const res = await testProvider(ctx(jsonRequest('POST', {}), 'opencode-go'));

    expect(res.status).toBe(200);
    expect(countedCalls()).toBe(1);
  });

  it('answers 429 with the daily message once the daily cap is used up', async () => {
    await putKey('opencode-go', KEY);
    const calls = mockProvider({ models: modelsOk(['model-a']) });
    const today = new Date().toISOString().slice(0, 10);
    getDb()
      .prepare('INSERT INTO ai_usage (user_id, bucket, day, count) VALUES (?, ?, ?, ?)')
      .run('default', 'provider-check', today, AI_LIMITS['provider-check'].perDay);

    const res = await testProvider(ctx(jsonRequest('POST', {}), 'opencode-go'));

    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: expect.stringContaining('límite diario') });
    expect(calls).toHaveLength(0);
  });
});

describe('POST /api/settings/providers/:providerId/test', () => {
  it('reports ok with the model count, and sends a session-scoped 5-token completion with the saved key', async () => {
    await putKey('opencode-go', KEY);
    const calls = mockProvider({ models: modelsOk(['model-a', 'model-b']) });

    const res = await testProvider(ctx(jsonRequest('POST', {}), 'opencode-go'));

    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ ok: true, models: 2 });
    expectNoKey(text);

    const chat = calls.find((c) => c.url.endsWith('/chat/completions'))!;
    const headers = new Headers(chat.init.headers);
    expect(headers.get('x-opencode-session')).toMatch(UUID_RE);
    expect(headers.get('authorization')).toBe(`Bearer ${KEY}`);
    expect(headers.get('user-agent')).toMatch(/^germar-tutor\//);
    expect(JSON.parse(String(chat.init.body))).toMatchObject({ model: 'model-a', max_tokens: 5 });
  });

  it('bypasses the cached model list', async () => {
    process.env.OPENCODE_GO_API_KEY = 'env-key-0000000000';
    const calls = mockProvider({ models: modelsOk(['model-a']) });
    await fetchProviderModels('opencode-go');

    await testProvider(ctx(jsonRequest('POST', {}), 'opencode-go'));

    expect(modelCalls(calls)).toHaveLength(2);
  });

  it('reports auth when the provider rejects the key', async () => {
    await putKey('opencode-go', KEY);
    mockProvider({ models: failWith(401) });

    const res = await testProvider(ctx(jsonRequest('POST', {}), 'opencode-go'));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: false, error: 'auth' });
  });

  it('reports auth for OpenCode api_key_expired and never echoes the provider message', async () => {
    await putKey('opencode-go', KEY);
    mockProvider({
      models: failWith(
        400,
        '{"type":"error","error":{"code":"api_key_expired","message":"Your API key has expired"}}',
      ),
    });

    const res = await testProvider(ctx(jsonRequest('POST', {}), 'opencode-go'));
    const text = await res.text();

    expect(JSON.parse(text)).toEqual({ ok: false, error: 'auth' });
    expect(text).not.toContain('expired');
    expectNoKey(text);
  });

  it('reports auth when the chat completion is forbidden', async () => {
    await putKey('opencode-go', KEY);
    mockProvider({ chat: failWith(403) });

    const res = await testProvider(ctx(jsonRequest('POST', {}), 'opencode-go'));

    expect(await res.json()).toEqual({ ok: false, error: 'auth' });
  });

  it('reports rate_limit for 429', async () => {
    await putKey('opencode-go', KEY);
    mockProvider({ models: failWith(429) });

    const res = await testProvider(ctx(jsonRequest('POST', {}), 'opencode-go'));

    expect(await res.json()).toEqual({ ok: false, error: 'rate_limit' });
  });

  it('reports network when the models endpoint or the chat endpoint is unreachable', async () => {
    await putKey('opencode-go', KEY);

    mockProvider({ models: unreachable });
    const listing = await testProvider(ctx(jsonRequest('POST', {}), 'opencode-go'));
    expect(await listing.json()).toEqual({ ok: false, error: 'network' });

    vi.restoreAllMocks();
    mockProvider({ chat: unreachable });
    const completion = await testProvider(ctx(jsonRequest('POST', {}), 'opencode-go'));
    expect(await completion.json()).toEqual({ ok: false, error: 'network' });
  });

  it('reports unknown for other failures and never echoes the provider body', async () => {
    await putKey('opencode-go', KEY);
    mockProvider({ models: failWith(500, 'SECRET-PROVIDER-DETAIL internal trace') });

    const res = await testProvider(ctx(jsonRequest('POST', {}), 'opencode-go'));
    const text = await res.text();

    expect(JSON.parse(text)).toEqual({ ok: false, error: 'unknown' });
    expect(text).not.toContain('SECRET-PROVIDER-DETAIL');
  });

  it('reports no_models without running a completion when the provider lists nothing', async () => {
    await putKey('opencode-go', KEY);
    const calls = mockProvider({ models: modelsOk([]) });

    const res = await testProvider(ctx(jsonRequest('POST', {}), 'opencode-go'));

    expect(await res.json()).toEqual({ ok: false, error: 'no_models' });
    expect(calls.some((c) => c.url.endsWith('/chat/completions'))).toBe(false);
  });

  it('answers 400 when no key is configured, without calling the provider', async () => {
    const calls = mockProvider();

    const res = await testProvider(ctx(jsonRequest('POST', {}), 'opencode-go'));

    expect(res.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('answers 415 unless the request is declared as JSON', async () => {
    await putKey('opencode-go', KEY);

    const res = await testProvider(
      ctx(new Request(`${BASE}/opencode-go/test`, { method: 'POST', body: '{}' }), 'opencode-go'),
    );

    expect(res.status).toBe(415);
  });

  it('answers 404 for unknown providers and 400 for non-configurable ones', async () => {
    expect((await testProvider(ctx(jsonRequest('POST', {}), 'nope'))).status).toBe(404);
    expect((await testProvider(ctx(jsonRequest('POST', {}), 'kimi'))).status).toBe(400);
  });
});

describe('settings endpoints: method guards', () => {
  it('answers 405 with Allow for other methods on every route', async () => {
    const list = await listAll(ctx(new Request(BASE, { method: 'POST' })));
    const item = await providerAll(ctx(new Request(`${BASE}/opencode-go`, { method: 'PATCH' }), 'opencode-go'));
    const test = await testAll(ctx(new Request(`${BASE}/opencode-go/test`, { method: 'GET' }), 'opencode-go'));

    expect(list.status).toBe(405);
    expect(list.headers.get('Allow')).toBe('GET');
    expect(item.status).toBe(405);
    expect(item.headers.get('Allow')).toBe('PUT, DELETE');
    expect(test.status).toBe(405);
    expect(test.headers.get('Allow')).toBe('POST');
  });
});

const TAVILY_KEY = 'tvly-test-0123456789abcdefwxyz';
const TAVILY_URL = 'https://api.tavily.com/search';
const TAVILY_DESCRIPTION = 'Búsqueda web de noticias para la generación';

/** Simulates Tavily: records each call and answers with `respond`. */
function mockTavily(respond: () => Response): Call[] {
  const calls: Call[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    calls.push({ url: String(input), init: init ?? {} });
    return respond();
  });
  return calls;
}

describe('services: Tavily key (PUT, DELETE, list)', () => {
  it('lists Tavily as a configurable service with its kind and description, no key by default', async () => {
    expect(await listEntry('tavily')).toEqual({
      id: 'tavily',
      name: 'Tavily',
      kind: 'service',
      description: TAVILY_DESCRIPTION,
      configurable: true,
      hasKey: false,
      source: null,
      keyHint: null,
      updatedAt: null,
    });
  });

  it('stores a Tavily key with PUT, returns the entry without the key, and lists it as db', async () => {
    const res = await putKey('tavily', `  ${TAVILY_KEY}  `);

    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      id: 'tavily',
      name: 'Tavily',
      kind: 'service',
      description: TAVILY_DESCRIPTION,
      configurable: true,
      hasKey: true,
      source: 'db',
      keyHint: '…wxyz',
      updatedAt: expect.any(Number),
    });
    expect(text).not.toContain(TAVILY_KEY);
    expect(getProviderKey(getDb(), 'tavily')).toBe(TAVILY_KEY);

    const listing = await (await listProviders(ctx(new Request(BASE)))).text();
    expect(listing).not.toContain(TAVILY_KEY);
    expect(await listEntry('tavily')).toMatchObject({ hasKey: true, source: 'db', keyHint: '…wxyz' });
  });

  it('accepts Tavily keys of 10 and 200 characters and rejects other lengths and whitespace', async () => {
    expect((await putKey('tavily', 'x'.repeat(10))).status).toBe(200);
    expect((await putKey('tavily', 'x'.repeat(200))).status).toBe(200);
    expect((await putKey('tavily', 'x'.repeat(9))).status).toBe(400);
    expect((await putKey('tavily', 'x'.repeat(201))).status).toBe(400);
    expect((await putKey('tavily', 'tvly-with space-0123456')).status).toBe(400);
    expect(getProviderKey(getDb(), 'tavily')).toBe('x'.repeat(200));
  });

  it('keeps the 500-character limit for AI provider keys', async () => {
    expect((await putKey('openrouter', 'x'.repeat(500))).status).toBe(200);
    expect((await putKey('openrouter', 'x'.repeat(501))).status).toBe(400);
  });

  it('deletes the saved Tavily key with 204 and falls back to TAVILY_API_KEY', async () => {
    process.env.TAVILY_API_KEY = 'tvly-env-0000000000';
    await putKey('tavily', TAVILY_KEY);

    const res = await DELETE(ctx(new Request(`${BASE}/tavily`, { method: 'DELETE' }), 'tavily'));

    expect(res.status).toBe(204);
    expect(getProviderKey(getDb(), 'tavily')).toBeNull();
    expect(await listEntry('tavily')).toMatchObject({ hasKey: true, source: 'env', keyHint: null });
  });
});

describe('POST /api/settings/providers/tavily/test', () => {
  const tavilyTest = () => testProvider(ctx(jsonRequest('POST', {}), 'tavily'));

  it('reports ok after one minimal Tavily search sent with the saved key', async () => {
    await putKey('tavily', TAVILY_KEY);
    const calls = mockTavily(() => json(200, { results: [] }));

    const res = await tavilyTest();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(TAVILY_URL);
    expect(calls[0].init.method).toBe('POST');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TAVILY_KEY}`);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      query: 'Bundestag',
      max_results: 1,
      search_depth: 'basic',
    });
  });

  it('tests the TAVILY_API_KEY env var when nothing is saved in the UI', async () => {
    process.env.TAVILY_API_KEY = 'tvly-env-0000000000';
    const calls = mockTavily(() => json(200, { results: [] }));

    expect(await (await tavilyTest()).json()).toEqual({ ok: true });
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer tvly-env-0000000000');
  });

  it.each([
    [401, 'auth'],
    [403, 'auth'],
    [429, 'rate_limit'],
    [432, 'rate_limit'],
    [500, 'unknown'],
  ])('maps Tavily HTTP %i to %s without echoing the response body', async (status, error) => {
    await putKey('tavily', TAVILY_KEY);
    mockTavily(() => new Response(JSON.stringify({ detail: { error: `bad key ${TAVILY_KEY}` } }), { status }));

    const res = await tavilyTest();
    const text = await res.text();

    expect(res.status).toBe(200);
    expect(JSON.parse(text)).toEqual({ ok: false, error });
    expect(text).not.toContain(TAVILY_KEY);
  });

  it('reports network when Tavily is unreachable or times out', async () => {
    await putKey('tavily', TAVILY_KEY);
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
    expect(await (await tavilyTest()).json()).toEqual({ ok: false, error: 'network' });

    vi.spyOn(globalThis, 'fetch').mockRejectedValue(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));
    expect(await (await tavilyTest()).json()).toEqual({ ok: false, error: 'network' });
  });

  it('answers 400 without calling Tavily when no Tavily key is configured', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const res = await tavilyTest();

    expect(res.status).toBe(400);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('answers 415 unless the request is declared as JSON', async () => {
    await putKey('tavily', TAVILY_KEY);

    const res = await testProvider(ctx(new Request(`${BASE}/tavily/test`, { method: 'POST', body: '{}' }), 'tavily'));

    expect(res.status).toBe(415);
  });
});

describe('OpenRouter: configurable voice provider', () => {
  const OPENROUTER_DESCRIPTION = 'Se usa para la voz (Gemini TTS) y, opcionalmente, como modelo de texto.';

  it('stores an OpenRouter key from the UI and describes the provider, never the key', async () => {
    const res = await putKey('openrouter', KEY);

    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      id: 'openrouter',
      name: 'OpenRouter',
      kind: 'provider',
      description: OPENROUTER_DESCRIPTION,
      configurable: true,
      hasKey: true,
      source: 'db',
      keyHint: KEY_HINT,
      updatedAt: expect.any(Number),
    });
    expectNoKey(text);
  });

  it('removes an OpenRouter key from the UI with 204', async () => {
    await putKey('openrouter', KEY);

    const res = await DELETE(ctx(new Request(`${BASE}/openrouter`, { method: 'DELETE' }), 'openrouter'));

    expect(res.status).toBe(204);
    expect(await listEntry('openrouter')).toMatchObject({ hasKey: false, source: null });
  });

  it('validates the key for free with GET /api/v1/key instead of a completion against a random model', async () => {
    await putKey('openrouter', KEY);
    const calls = mockProvider({
      models: () =>
        json(200, { data: [{ id: 'google/gemini-2.5-flash', name: 'Google: Gemini 2.5 Flash', pricing: { prompt: '0' } }] }),
    });

    const res = await testProvider(ctx(jsonRequest('POST', {}), 'openrouter'));

    expect(await res.json()).toEqual({ ok: true, models: 1 });
    expect(calls.map((c) => c.url)).toEqual(['https://openrouter.ai/api/v1/models', 'https://openrouter.ai/api/v1/key']);
    expect(new Headers(calls[1].init.headers as HeadersInit).get('authorization')).toBe(`Bearer ${KEY}`);
  });

  it('reports auth when OpenRouter rejects the key, and rate_limit on 402 (no credits)', async () => {
    await putKey('openrouter', KEY);
    mockProvider({ key: () => json(401, { error: { message: 'No auth credentials found' } }) });
    const res = await testProvider(ctx(jsonRequest('POST', {}), 'openrouter'));
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ ok: false, error: 'auth' });
    expectNoKey(text);

    vi.restoreAllMocks();
    mockProvider({ key: () => json(402, { error: { message: 'Insufficient credits' } }) });
    const res2 = await testProvider(ctx(jsonRequest('POST', {}), 'openrouter'));
    expect(await res2.json()).toEqual({ ok: false, error: 'rate_limit' });
  });
});

describe('Google AI (Gemini): configurable direct provider', () => {
  const GOOGLE_DESCRIPTION =
    'API directa de Google AI Studio: modelos Gemini, voz (Gemini TTS) y búsqueda web (Google Search).';

  it('stores a Google AI key from the UI and validates it for free with GET /v1beta/openai/models', async () => {
    const put = await putKey('google', KEY);
    expect(put.status).toBe(200);
    expect(await put.json()).toMatchObject({
      id: 'google',
      name: 'Google AI (Gemini)',
      kind: 'provider',
      description: GOOGLE_DESCRIPTION,
      configurable: true,
      hasKey: true,
      source: 'db',
      keyHint: KEY_HINT,
    });

    const calls = mockProvider({
      models: () => json(200, { data: [{ id: 'models/gemini-3.8-flash' }, { id: 'models/gemini-3.8-pro' }] }),
    });

    const res = await testProvider(ctx(jsonRequest('POST', {}), 'google'));
    expect(await res.json()).toEqual({ ok: true, models: 2 });
    expect(calls.map((c) => c.url)).toEqual(['https://generativelanguage.googleapis.com/v1beta/openai/models']);
    expect(new Headers(calls[0].init.headers as HeadersInit).get('authorization')).toBe(`Bearer ${KEY}`);
  });

  it('reports auth when Google AI returns HTTP 400 API_KEY_INVALID', async () => {
    await putKey('google', KEY);
    mockProvider({
      models: () => json(400, { error: { status: 'INVALID_ARGUMENT', message: 'API_KEY_INVALID' } }),
    });

    const res = await testProvider(ctx(jsonRequest('POST', {}), 'google'));
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ ok: false, error: 'auth' });
    expectNoKey(text);
  });
});
