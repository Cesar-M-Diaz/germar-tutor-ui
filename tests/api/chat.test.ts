import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/output');

// Mock streamText/convertToModelMessages so no real model is called.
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
import { buildSystemPrompt, MAX_TEXT_CHARS } from '../../src/lib/chat';
import { MAX_ASSISTANT_TEXT_CHARS, MAX_TOTAL_CHAT_CHARS, MAX_USER_TEXT_CHARS } from '../../src/lib/chatMessages';
import { getModel, getProviderConfig } from '../../src/lib/providers';
import { POST, ALL } from '../../src/pages/api/chat';
import { getDb, resetDb } from '../../src/lib/database';
import { AI_LIMITS, consumeAiQuota, resetAiQuotaMemory, type AiBucket } from '../../src/lib/rateLimit';

const mockedStreamText = streamText as unknown as ReturnType<typeof vi.fn>;
const mockedGetModel = getModel as unknown as ReturnType<typeof vi.fn>;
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


// The quota lives in the DB: each test gets its own DATA_DIR, never the owner's real database.
let dataDir: string;
beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-test-'));
  process.env.DATA_DIR = dataDir;
  resetDb();
  resetAiQuotaMemory();
});

afterEach(() => {
  resetDb();
  delete process.env.DATA_DIR;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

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

  it('returns 404 when the session does not exist', async () => {
    const res = await POST(req({ ...baseBody(), sessionDate: '1999-01-01', sessionTopic: 'nope' }));

    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toContain('Session not found');
    expect(mockedStreamText).not.toHaveBeenCalled();
  });

  it('returns 400 with a sanitized message when getModel fails', async () => {
    mockedGetModel.mockImplementationOnce(() => {
      throw new Error('raw detail: KIMI_API_KEY expired');
    });

    const res = await POST(req(baseBody()));

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('Model configuration error');
    expect(JSON.stringify(body)).not.toContain('KIMI_API_KEY');
    expect(mockedStreamText).not.toHaveBeenCalled();
  });

  it('returns 500 with a generic message when streamText throws', async () => {
    mockedStreamText.mockImplementationOnce(() => {
      throw new Error('raw provider traceback');
    });

    const res = await POST(req(baseBody()));

    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error).toBe('Failed to start chat stream');
  });
});
function turns(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: `m${i}`,
    role: 'user',
    parts: [{ type: 'text', text: 'hola' }],
  }));
}

describe('POST /api/chat contract', () => {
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

  it('rejects an empty messages array with 400', async () => {
    const res = await POST(req({ ...baseBody(), messages: [] }));

    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain('messages');
    expect(mockedStreamText).not.toHaveBeenCalled();
  });

  it('rejects a messages value that is not an array', async () => {
    const res = await POST(req({ ...baseBody(), messages: 'hola' }));

    expect(res.status).toBe(400);
    expect(mockedStreamText).not.toHaveBeenCalled();
  });

  it('keeps the newest 200 messages of a longer conversation instead of rejecting it', async () => {
    const res = await POST(req({ ...baseBody(), messages: turns(201) }));

    expect(res.status).toBe(200);
    const sent = mockedStreamText.mock.calls[0][0].messages;
    expect(sent).toHaveLength(200);
    expect(sent[0].id).toBe('m1');
  });

  it('accepts exactly 200 messages', async () => {
    const res = await POST(req({ ...baseBody(), messages: turns(200) }));

    expect(res.status).toBe(200);
    expect(mockedStreamText).toHaveBeenCalledOnce();
  });

  it('passes the request abort signal to streamText so a closed browser stream cancels upstream', async () => {
    const request = new Request('http://localhost/api/chat', {
      method: 'POST',
      body: JSON.stringify(baseBody()),
      headers: { 'Content-Type': 'application/json' },
    });

    await POST({ request } as any);

    expect(mockedStreamText.mock.calls[0][0].abortSignal).toBe(request.signal);
  });

  it('answers 405 with Allow: POST for other methods', async () => {
    const res = await ALL({ request: new Request('http://localhost/api/chat', { method: 'GET' }) } as any);

    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('POST');
  });
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('POST /api/chat session id', () => {
  beforeEach(() => {
    process.env.FEED_OUTPUT_DIR = FIXTURE_DIR;
    mockedStreamText.mockReset();
    mockedStreamText.mockReturnValue({
      toUIMessageStreamResponse: vi.fn(() => new Response('ok')),
    });
    mockedGetModel.mockClear();
    vi.mocked(getProviderConfig).mockReturnValue(DEFAULT_PROVIDER_CONFIG);
  });

  afterEach(() => {
    delete process.env.FEED_OUTPUT_DIR;
  });

  it('passes the chat id from the body to the model as the session id', async () => {
    const res = await POST(req({ ...baseBody(), id: 'chat-AbC_123' }));

    expect(res.status).toBe(200);
    expect(mockedGetModel).toHaveBeenCalledWith('test', 'test-model', {
      sessionId: 'chat-AbC_123',
      userId: 'default',
    });
  });

  it('generates a fresh uuid per request when the body has no chat id', async () => {
    await POST(req(baseBody()));
    await POST(req(baseBody()));

    const sessionIds = mockedGetModel.mock.calls.map((call) => call[2].sessionId);
    expect(sessionIds).toHaveLength(2);
    expect(sessionIds[0]).toMatch(UUID_RE);
    expect(sessionIds[1]).toMatch(UUID_RE);
    expect(sessionIds[0]).not.toBe(sessionIds[1]);
  });

  it('replaces a chat id that is not header-safe with a generated uuid', async () => {
    const res = await POST(req({ ...baseBody(), id: 'bad id\r\nX-Injected: 1' }));

    expect(res.status).toBe(200);
    expect(mockedGetModel.mock.calls[0][2].sessionId).toMatch(UUID_RE);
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

  it('truncates over-long text and marks it', () => {
    const long = 'x'.repeat(MAX_TEXT_CHARS + 500);
    const prompt = buildSystemPrompt({ contentDe: long, contentEs: 'El texto corto.' });

    expect(prompt).not.toContain(long);
    expect(prompt).toContain('[...texto truncado por longitud...]');
    expect(prompt).toContain('El texto corto.');
  });
});

describe('buildSystemPrompt with English base language', () => {
  it('instructs the tutor in English and uses the English reference text', () => {
    const prompt = buildSystemPrompt({
      contentDe: 'Die Katze schläft auf dem Sofa.',
      contentEn: 'The cat sleeps on the sofa.',
      contentEs: 'El gato duerme en el sofá.',
      baseLanguage: 'en',
    });

    expect(prompt).toContain('The cat sleeps on the sofa.');
    expect(prompt).not.toContain('El gato duerme');
    expect(prompt.toLowerCase()).toContain('you are a german tutor for english speakers');
    expect(prompt).toContain('GERMAN TEXT');
    expect(prompt).toContain('ENGLISH TRANSLATION');
    expect(prompt.toLowerCase()).toContain('answer in english');
    expect(prompt.toLowerCase()).toContain('compound noun');
  });

  it('falls back to the Spanish reference when the session has no English text', () => {
    const prompt = buildSystemPrompt({
      contentDe: 'Test text',
      contentEs: 'Texto de prueba',
      baseLanguage: 'en',
    });

    expect(prompt).toContain('Texto de prueba');
  });

  it('is identical to the Spanish prompt when baseLanguage is omitted (backward compatible)', () => {
    const context = { contentDe: 'Die Katze.', contentEs: 'El gato.' };
    expect(buildSystemPrompt(context)).toBe(
      buildSystemPrompt({ ...context, baseLanguage: 'es' }),
    );
    expect(buildSystemPrompt(context)).toContain('TRADUCCIÓN AL ESPAÑOL');
  });

  it('uses English placeholders when the content is missing', () => {
    const prompt = buildSystemPrompt({ contentDe: null, baseLanguage: 'en' });
    expect(prompt).toContain('(text not available)');
    expect(prompt).not.toContain('texto no disponible');
  });
});

describe('POST /api/chat baseLanguage', () => {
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

  it('uses the English tutor prompt when the body asks for baseLanguage en', async () => {
    const res = await POST(req({ ...baseBody(), baseLanguage: 'en' }));

    expect(res.status).toBe(200);
    const call = mockedStreamText.mock.calls[0][0];
    expect(call.system).toContain('You are a German tutor for English speakers');
    expect(call.system).toContain('ENGLISH TRANSLATION');
    expect(call.system).not.toContain('TRADUCCIÓN AL ESPAÑOL');
  });

  it('keeps the Spanish tutor prompt by default', async () => {
    const res = await POST(req(baseBody()));

    expect(res.status).toBe(200);
    expect(mockedStreamText.mock.calls[0][0].system).toContain('TRADUCCIÓN AL ESPAÑOL');
  });

  it('ignores an invalid baseLanguage and falls back to Spanish', async () => {
    const res = await POST(req({ ...baseBody(), baseLanguage: 'fr' }));

    expect(res.status).toBe(200);
    expect(mockedStreamText.mock.calls[0][0].system).toContain('TRADUCCIÓN AL ESPAÑOL');
  });
});

describe('POST /api/chat message sanitization', () => {
  beforeEach(() => {
    process.env.FEED_OUTPUT_DIR = FIXTURE_DIR;
    mockedStreamText.mockReset();
    mockedStreamText.mockReturnValue({
      toUIMessageStreamResponse: vi.fn(() => new Response('ok')),
    });
    mockedGetModel.mockClear();
    vi.mocked(getProviderConfig).mockReturnValue(DEFAULT_PROVIDER_CONFIG);
  });

  afterEach(() => {
    delete process.env.FEED_OUTPUT_DIR;
  });

  it('rejects a file part from the user with 400 before any model is created', async () => {
    const res = await POST(req({
      ...baseBody(),
      messages: [{
        id: 'm1',
        role: 'user',
        parts: [
          { type: 'text', text: 'Mira esto' },
          { type: 'file', mediaType: 'application/pdf', url: 'https://example.com/big.pdf' },
        ],
      }],
    }));

    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Only text messages are supported');
    expect(mockedGetModel).not.toHaveBeenCalled();
    expect(mockedStreamText).not.toHaveBeenCalled();
  });

  it('rejects an oversize user message with 413 before any model is created', async () => {
    const res = await POST(req({
      ...baseBody(),
      messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'x'.repeat(MAX_USER_TEXT_CHARS + 1) }] }],
    }));

    expect(res.status).toBe(413);
    expect(mockedGetModel).not.toHaveBeenCalled();
    expect(mockedStreamText).not.toHaveBeenCalled();
  });

  it('cuts an oversize assistant turn instead of rejecting the request', async () => {
    const res = await POST(req({
      ...baseBody(),
      messages: [
        { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Explícame el caso' }] },
        { id: 'm2', role: 'assistant', parts: [{ type: 'text', text: 'x'.repeat(MAX_ASSISTANT_TEXT_CHARS + 5000) }] },
        { id: 'm3', role: 'user', parts: [{ type: 'text', text: 'Gracias' }] },
      ],
    }));

    expect(res.status).toBe(200);
    expect(mockedStreamText.mock.calls[0][0].messages[1].parts[0].text).toHaveLength(MAX_ASSISTANT_TEXT_CHARS);
  });

  it('answers a long conversation by dropping its oldest turns and keeps the new message', async () => {
    const history = Array.from({ length: 15 }, (_, i) => [
      { id: `u${i}`, role: 'user', parts: [{ type: 'text', text: 'Pregunta' }] },
      { id: `a${i}`, role: 'assistant', parts: [{ type: 'text', text: 'x'.repeat(MAX_ASSISTANT_TEXT_CHARS) }] },
    ]).flat();
    const res = await POST(req({
      ...baseBody(),
      messages: [...history, { id: 'last', role: 'user', parts: [{ type: 'text', text: 'Gracias' }] }],
    }));

    expect(res.status).toBe(200);
    const sent = mockedStreamText.mock.calls[0][0].messages;
    const total = sent.reduce((sum: number, m: { parts: Array<{ text: string }> }) => sum + m.parts[0].text.length, 0);
    expect(total).toBeLessThanOrEqual(MAX_TOTAL_CHAT_CHARS);
    expect(sent[0].role).toBe('user');
    expect(sent.at(-1)).toEqual({ id: 'last', role: 'user', parts: [{ type: 'text', text: 'Gracias' }] });
  });

  it('removes the inline <think> reasoning of an assistant turn before it reaches the model', async () => {
    const res = await POST(req({
      ...baseBody(),
      messages: [
        { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Hola' }] },
        { id: 'm2', role: 'assistant', parts: [{ type: 'text', text: '<think>pienso mucho</think>¡Hola!' }] },
        { id: 'm3', role: 'user', parts: [{ type: 'text', text: 'Bien' }] },
      ],
    }));

    expect(res.status).toBe(200);
    expect(mockedStreamText.mock.calls[0][0].messages[1].parts).toEqual([{ type: 'text', text: '¡Hola!' }]);
  });

  it('streams only the sanitized text: assistant reasoning and step parts never reach the model', async () => {
    const res = await POST(req({
      ...baseBody(),
      messages: [
        { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Hola' }] },
        {
          id: 'm2',
          role: 'assistant',
          parts: [
            { type: 'step-start' },
            { type: 'reasoning', text: 'pensando...' },
            { type: 'text', text: 'Hola, ¿qué tal?' },
          ],
        },
        { id: 'm3', role: 'user', parts: [{ type: 'text', text: 'Bien' }] },
      ],
    }));

    expect(res.status).toBe(200);
    expect(mockedStreamText.mock.calls[0][0].messages).toEqual([
      { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Hola' }] },
      { id: 'm2', role: 'assistant', parts: [{ type: 'text', text: 'Hola, ¿qué tal?' }] },
      { id: 'm3', role: 'user', parts: [{ type: 'text', text: 'Bien' }] },
    ]);
  });

  it('caps the output tokens and retries at most once', async () => {
    const res = await POST(req(baseBody()));

    expect(res.status).toBe(200);
    expect(mockedStreamText.mock.calls[0][0].maxOutputTokens).toBe(8192);
    expect(mockedStreamText.mock.calls[0][0].maxRetries).toBe(1);
  });
});

describe('POST /api/chat AI usage limits', () => {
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

  function fillMinute(bucket: AiBucket): void {
    for (let i = 0; i < AI_LIMITS[bucket].perMinute; i += 1) consumeAiQuota(getDb(), 'default', bucket);
  }

  function countedCalls(): number {
    return (getDb().prepare('SELECT COALESCE(SUM(count), 0) AS n FROM ai_usage').get() as { n: number }).n;
  }

  it('answers 429 with Retry-After once the minute window is full, and the refused call spends nothing', async () => {
    fillMinute('chat');
    const res = await POST(req(baseBody()));

    expect(res.status).toBe(429);
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
    expect(mockedStreamText).not.toHaveBeenCalled();
    expect(countedCalls()).toBe(AI_LIMITS.chat.perMinute);
  });

  it('answers 429 once the daily cap is used up, with Retry-After up to the next UTC midnight', async () => {
    const today = new Date().toISOString().slice(0, 10);
    getDb()
      .prepare('INSERT INTO ai_usage (user_id, bucket, day, count) VALUES (?, ?, ?, ?)')
      .run('default', 'chat', today, AI_LIMITS.chat.perDay);

    const res = await POST(req(baseBody()));

    expect(res.status).toBe(429);
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(Number(res.headers.get('Retry-After'))).toBeLessThanOrEqual(86_400);
    expect(await res.json()).toEqual({ error: expect.stringContaining('límite diario') });
    expect(mockedStreamText).not.toHaveBeenCalled();
  });

  it('answers invalid input with 400 and spends no quota; a valid reply counts one unit', async () => {
    const invalid = await POST(req({ ...baseBody(), providerId: undefined }));
    expect(invalid.status).toBe(400);
    expect(countedCalls()).toBe(0);

    const valid = await POST(req(baseBody()));
    expect(valid.status).toBe(200);
    expect(countedCalls()).toBe(1);
  });
});

