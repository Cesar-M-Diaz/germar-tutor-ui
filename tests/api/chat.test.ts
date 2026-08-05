import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/output');

// Mockeamos streamText/convertToModelMessages para no llamar a un modelo real.
vi.mock('ai', () => ({
  streamText: vi.fn(),
  convertToModelMessages: vi.fn(async (m: unknown) => m),
}));

vi.mock('../../src/lib/providers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/providers')>();
  return {
    ...actual,
    getModel: vi.fn(() => ({ modelId: 'test-model' })),
    getProviderConfig: vi.fn<typeof actual.getProviderConfig>(() => ({
      id: 'test',
      name: 'Test',
      baseURL: 'http://x',
      apiKeyEnv: 'X',
    })),
  };
});

import { streamText } from 'ai';
import { buildSystemPrompt } from '../../src/lib/chat';
import { getProviderConfig } from '../../src/lib/providers';
import { POST } from '../../src/pages/api/chat';

const mockedStreamText = streamText as unknown as ReturnType<typeof vi.fn>;
const DEFAULT_PROVIDER_CONFIG = { id: 'test', name: 'Test', baseURL: 'http://x', apiKeyEnv: 'X' };

function req(body: Record<string, unknown>) {
  return {
    request: new Request('http://localhost/api/chat', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    }),
  } as any;
}

function baseBody() {
  return {
    messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Hola' }] }],
    providerId: 'test',
    modelId: 'test-model',
    sessionDate: '2026-06-09',
    sessionTopic: 'politik',
  };
}


describe('POST /api/chat reasoningEffort', () => {
  beforeEach(() => {
    process.env.FEED_OUTPUT_DIR = FIXTURE_DIR;
    mockedStreamText.mockReset();
    mockedStreamText.mockReturnValue({
      toUIMessageStreamResponse: vi.fn(() => new Response('ok')),
    });
    vi.mocked(getProviderConfig).mockReturnValue(DEFAULT_PROVIDER_CONFIG);
  });

  afterEach(() => {
    delete process.env.FEED_OUTPUT_DIR;
  });

  it('forwards a valid reasoningEffort to the model as providerOptions', async () => {
    const res = await POST(req({ ...baseBody(), reasoningEffort: 'high' }));

    expect(res.status).toBe(200);
    expect(mockedStreamText).toHaveBeenCalledOnce();
    const callArgs = mockedStreamText.mock.calls[0][0];
    expect(callArgs.providerOptions).toEqual({
      openaiCompatible: { reasoningEffort: 'high' },
    });
  });

  it('omits providerOptions when no reasoningEffort is given', async () => {
    const res = await POST(req(baseBody()));

    expect(res.status).toBe(200);
    const callArgs = mockedStreamText.mock.calls[0][0];
    expect(callArgs).not.toHaveProperty('providerOptions');
  });

  it('accepts reasoningEffort: null as Auto and omits providerOptions', async () => {
    const res = await POST(req({ ...baseBody(), reasoningEffort: null }));

    expect(res.status).toBe(200);
    const callArgs = mockedStreamText.mock.calls[0][0];
    expect(callArgs).not.toHaveProperty('providerOptions');
  });

  it('serializes reasoning effort as nested OpenRouter provider options when configured', async () => {
    vi.mocked(getProviderConfig).mockReturnValue({
      id: 'openrouter',
      name: 'OpenRouter',
      baseURL: 'https://openrouter.ai/api/v1',
      apiKeyEnv: 'OPENROUTER_API_KEY',
      reasoningSerialization: 'openrouter',
    });

    const res = await POST(req({ ...baseBody(), providerId: 'openrouter', reasoningEffort: 'medium' }));

    expect(res.status).toBe(200);
    const callArgs = mockedStreamText.mock.calls[0][0];
    expect(callArgs.providerOptions).toEqual({
      OpenRouter: { reasoning: { effort: 'medium' } },
    });
  });

  it('rejects an invalid reasoningEffort with 400', async () => {
    const res = await POST(req({ ...baseBody(), reasoningEffort: 'ultra' }));

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain('reasoningEffort');
    expect(mockedStreamText).not.toHaveBeenCalled();
  });
});
describe('buildSystemPrompt', () => {
  it('includes German and Spanish text in the prompt', () => {
    const prompt = buildSystemPrompt({
      contentDe: 'Die Katze schläft auf dem sofa.',
      contentEs: 'El gato duerme en el sofá.',
    });

    expect(prompt).toContain('Die Katze schläft auf dem sofa.');
    expect(prompt).toContain('El gato duerme en el sofá.');
  });

  it('instructs the tutor to respond in Spanish', () => {
    const prompt = buildSystemPrompt({
      contentDe: 'Test text',
      contentEs: 'Texto de prueba',
    });

    expect(prompt.toLowerCase()).toContain('español');
  });

  it('instructs to decompose compound words', () => {
    const prompt = buildSystemPrompt({
      contentDe: 'Test',
      contentEs: 'Prueba',
    });

    expect(prompt.toLowerCase()).toContain('compuesta');
  });

  it('handles null content gracefully', () => {
    const prompt = buildSystemPrompt({
      contentDe: null,
      contentEs: null,
    });

    expect(prompt).toBeTruthy();
    expect(prompt).toContain('no disponible');
  });
});
