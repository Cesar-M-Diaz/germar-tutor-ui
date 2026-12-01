import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadProvidersConfig } from '../../src/lib/providers';

const savedEnv = { ...process.env };
const PROVIDER_KEY_ENVS = loadProvidersConfig().providers.map((p) => p.apiKeyEnv);
const ORIGINAL_FETCH = globalThis.fetch;
let dataDir: string;

beforeEach(() => {
  // The providers DB lives in a temporary directory: never touch the real DB.
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'providers-api-'));
  process.env.DATA_DIR = dataDir;
  process.env.SECRETS_KEY = 'providers-api-test-key';
  for (const env of PROVIDER_KEY_ENVS) delete process.env[env];
});

afterEach(async () => {
  // Same database.ts instance the route used in this test: it is closed before modules are reset.
  const { resetDb } = await import('../../src/lib/database');
  resetDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
  process.env = { ...savedEnv };
  globalThis.fetch = ORIGINAL_FETCH;
  vi.restoreAllMocks();
  vi.resetModules();
});

async function seedUiKey(providerId: string, apiKey: string): Promise<void> {
  const { getDb } = await import('../../src/lib/database');
  const { setProviderKey } = await import('../../src/lib/providerCredentials');
  setProviderKey(getDb(), providerId, apiKey);
}

describe('GET /api/providers', () => {
  it('returns only providers with API keys set', async () => {
    process.env.KIMI_API_KEY = 'test-key';
    delete process.env.OPENCODE_GO_API_KEY;

    const { GET } = await import('../../src/pages/api/providers/index');
    const response = await GET({
      request: new Request('http://localhost/api/providers'),
    } as any);

    expect(response.status).toBe(200);
    const body = await response.json();
    const ids = body.providers.map((p: { id: string }) => p.id);
    expect(ids).toContain('kimi');
    expect(ids).not.toContain('opencode-go');
  });

  it('returns empty list when no keys configured', async () => {
    for (const key of ['OPENCODE_GO_API_KEY', 'KIMI_API_KEY', 'OPENROUTER_API_KEY', 'DEEPSEEK_API_KEY', 'GLM_API_KEY', 'LMSTUDIO_API_KEY']) {
      delete process.env[key];
    }

    const { GET } = await import('../../src/pages/api/providers/index');
    const response = await GET({
      request: new Request('http://localhost/api/providers'),
    } as any);

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.providers).toEqual([]);
  });

  it('reports the source of each key, and lists a provider with a key saved from the UI', async () => {
    process.env.KIMI_API_KEY = 'env-key-0000000000';
    await seedUiKey('deepseek', 'ui-key-1111111111');

    const { GET } = await import('../../src/pages/api/providers/index');
    const response = await GET({ request: new Request('http://localhost/api/providers') } as any);

    const body = await response.json();
    expect(body.providers).toEqual([
      expect.objectContaining({ id: 'kimi', source: 'env' }),
      expect.objectContaining({ id: 'deepseek', source: 'db' }),
    ]);
    expect(JSON.stringify(body)).not.toContain('ui-key-1111111111');
    expect(JSON.stringify(body)).not.toContain('env-key-0000000000');
  });
});

describe('GET /api/providers/:providerId/models and the AI quota', () => {
  // Listing models spends no tokens and fetchProviderModels caches the list for 5 minutes per
  // provider and user, so the route is not rate-limited: a 429 there would empty the model selector.
  it('never counts a listing against the AI quota', async () => {
    process.env.KIMI_API_KEY = 'test-key';
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ data: [{ id: 'moonshot-v1-8k' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const { getDb } = await import('../../src/lib/database');
    const { GET } = await import('../../src/pages/api/providers/[providerId]/models');
    const listing = { request: new Request('http://localhost/api/providers/kimi/models'), params: { providerId: 'kimi' } } as any;

    expect((await GET(listing)).status).toBe(200);
    expect((await GET(listing)).status).toBe(200);
    const counted = getDb().prepare('SELECT COALESCE(SUM(count), 0) AS n FROM ai_usage').get() as { n: number };
    expect(counted.n).toBe(0);
  });
});

describe('GET /api/providers/:providerId/models', () => {
  it('returns models from the provider', async () => {
    process.env.KIMI_API_KEY = 'test-key';

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({
        data: [
          { id: 'moonshot-v1-8k' },
          { id: 'moonshot-v1-32k' },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    );

    const { GET } = await import('../../src/pages/api/providers/[providerId]/models');
    const response = await GET({
      request: new Request('http://localhost/api/providers/kimi/models'),
      params: { providerId: 'kimi' },
    } as any);

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.models).toHaveLength(2);
    expect(body.models[0].id).toBe('moonshot-v1-8k');
  });

  it('returns models for a provider whose key was saved from the UI', async () => {
    await seedUiKey('kimi', 'ui-key-1111111111');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ data: [{ id: 'moonshot-v1-8k' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const { GET } = await import('../../src/pages/api/providers/[providerId]/models');
    const response = await GET({
      request: new Request('http://localhost/api/providers/kimi/models'),
      params: { providerId: 'kimi' },
    } as any);

    expect(response.status).toBe(200);
    const headers = fetchSpy.mock.calls[0][1]!.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer ui-key-1111111111');
  });

  it('returns 404 for unknown provider', async () => {
    const { GET } = await import('../../src/pages/api/providers/[providerId]/models');
    const response = await GET({
      request: new Request('http://localhost/api/providers/nonexistent/models'),
      params: { providerId: 'nonexistent' },
    } as any);

    expect(response.status).toBe(404);
  });

  it('returns 404 when the provider has no key from any source', async () => {
    const { GET } = await import('../../src/pages/api/providers/[providerId]/models');
    const response = await GET({
      request: new Request('http://localhost/api/providers/kimi/models'),
      params: { providerId: 'kimi' },
    } as any);

    expect(response.status).toBe(404);
  });

  it('returns 502 when provider endpoint fails', async () => {
    process.env.KIMI_API_KEY = 'test-key';

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('Internal Server Error', { status: 500 }),
    );

    const { GET } = await import('../../src/pages/api/providers/[providerId]/models');
    const response = await GET({
      request: new Request('http://localhost/api/providers/kimi/models'),
      params: { providerId: 'kimi' },
    } as any);

    expect(response.status).toBe(502);
  });
});

describe('provider config degradation', () => {
  it('returns an empty providers list when the config file is missing', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'providers-cfg-'));
    process.env.PROVIDERS_CONFIG_PATH = path.join(tmp, 'missing.json');
    try {
      const { GET } = await import('../../src/pages/api/providers/index');
      const response = await GET({ request: new Request('http://localhost/api/providers') } as any);

      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.providers).toEqual([]);
    } finally {
      delete process.env.PROVIDERS_CONFIG_PATH;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('returns an empty providers list when the config file is corrupt', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'providers-cfg-'));
    const cfgPath = path.join(tmp, 'providers.config.json');
    fs.writeFileSync(cfgPath, '{ not valid json');
    process.env.PROVIDERS_CONFIG_PATH = cfgPath;
    try {
      const { GET } = await import('../../src/pages/api/providers/index');
      const response = await GET({ request: new Request('http://localhost/api/providers') } as any);

      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.providers).toEqual([]);
    } finally {
      delete process.env.PROVIDERS_CONFIG_PATH;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
