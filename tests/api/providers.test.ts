import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const savedEnv = { ...process.env };

afterEach(() => {
  process.env = { ...savedEnv };
  vi.restoreAllMocks();
  vi.resetModules();
});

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

  it('returns 404 for unknown provider', async () => {
    const { GET } = await import('../../src/pages/api/providers/[providerId]/models');
    const response = await GET({
      request: new Request('http://localhost/api/providers/nonexistent/models'),
      params: { providerId: 'nonexistent' },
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
