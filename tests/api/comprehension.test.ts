import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/output');

// Mock generateText so no real model is called.
vi.mock('ai', () => ({
  generateText: vi.fn(),
}));

// And the provider config, so one is always available without an API key.
vi.mock('../../src/lib/providers', () => ({
  getModel: vi.fn(() => ({})),
  getProviderConfig: vi.fn(() => ({ id: 'test', name: 'Test', baseURL: 'http://x', apiKeyEnv: 'X' })),
}));

import { generateText } from 'ai';
import { getModel } from '../../src/lib/providers';
import { getDb, resetDb } from '../../src/lib/database';
import { AI_LIMITS, consumeAiQuota, resetAiQuotaMemory, type AiBucket } from '../../src/lib/rateLimit';
import {
  POST as generatePost,
  ALL as generateAll,
} from '../../src/pages/api/comprehension/generate-questions';
import {
  POST as evaluatePost,
  ALL as evaluateAll,
} from '../../src/pages/api/comprehension/evaluate-answer';

const mockedGenerateText = generateText as unknown as ReturnType<typeof vi.fn>;
const mockedGetModel = getModel as unknown as ReturnType<typeof vi.fn>;

const GENERATE_URL = 'http://localhost/api/comprehension/generate-questions';
const EVALUATE_URL = 'http://localhost/api/comprehension/evaluate-answer';

// The quota lives in the DB: each test gets its own DATA_DIR, never the owner's real database.
let dataDir: string;

beforeEach(() => {
  process.env.FEED_OUTPUT_DIR = FIXTURE_DIR;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'comprehension-test-'));
  process.env.DATA_DIR = dataDir;
  resetDb();
  resetAiQuotaMemory();
  mockedGenerateText.mockReset();
  mockedGetModel.mockClear();
});

afterEach(() => {
  resetDb();
  delete process.env.FEED_OUTPUT_DIR;
  delete process.env.DATA_DIR;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function req(url: string, body: unknown) {
  return {
    request: new Request(url, {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    }),
  } as any;
}

describe('POST /api/comprehension/generate-questions', () => {
  it('returns open-mode questions parsed from the model JSON', async () => {
    mockedGenerateText.mockResolvedValueOnce({
      text: '{"questions": ["¿Qué dijo Petro?", "¿Cuándo fue?"]}',
    });

    const res = await generatePost(
      req('http://localhost/api/comprehension/generate-questions', {
        date: '2026-06-12',
        topic: 'llm-hardware',
        part: 'part1',
        mode: 'open',
        providerId: 'test',
        modelId: 'm',
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.mode).toBe('open');
    expect(body.questions).toHaveLength(2);
    expect(body.questions[0]).toContain('Petro');
  });

  it('tolerates JSON wrapped in code fences', async () => {
    mockedGenerateText.mockResolvedValueOnce({
      text: '```json\n{"questions": ["Pregunta 1"]}\n```',
    });

    const res = await generatePost(
      req('http://localhost/api/comprehension/generate-questions', {
        date: '2026-06-12',
        topic: 'llm-hardware',
        part: 'part1',
        mode: 'open',
        providerId: 'test',
        modelId: 'm',
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.questions).toEqual(['Pregunta 1']);
  });

  it('returns mc-mode items parsed from the model JSON', async () => {
    mockedGenerateText.mockResolvedValueOnce({
      text: '{"items":[{"statement":"A","answer":true,"explanation":"porque"}]}',
    });

    const res = await generatePost(
      req('http://localhost/api/comprehension/generate-questions', {
        date: '2026-06-12',
        topic: 'llm-hardware',
        part: 'part1',
        mode: 'mc',
        providerId: 'test',
        modelId: 'm',
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.mode).toBe('mc');
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({ statement: 'A', answer: true });
  });

  it('returns 400 when required fields are missing', async () => {
    const res = await generatePost(
      req('http://localhost/api/comprehension/generate-questions', { mode: 'open' }),
    );
    expect(res.status).toBe(400);
  });

  it('returns 400 when the body is valid JSON but not an object', async () => {
    const res = await generatePost(req('http://localhost/api/comprehension/generate-questions', null));
    expect(res.status).toBe(400);
    expect(mockedGenerateText).not.toHaveBeenCalled();
  });

  it('returns 404 when the part has no cues sidecar', async () => {
    const res = await generatePost(
      req('http://localhost/api/comprehension/generate-questions', {
        date: '2026-06-12',
        topic: 'llm-hardware',
        part: 'part99',
        mode: 'open',
        providerId: 'test',
        modelId: 'm',
      }),
    );
    expect(res.status).toBe(404);
  });

  it('returns 404 and never calls the model for a path-traversal part', async () => {
    const res = await generatePost(
      req('http://localhost/api/comprehension/generate-questions', {
        date: '2026-06-12',
        topic: 'llm-hardware',
        part: '../../../etc/passwd',
        mode: 'open',
        providerId: 'test',
        modelId: 'm',
      }),
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: expect.any(String) });
    expect(mockedGenerateText).not.toHaveBeenCalled();
  });

  it('returns 404 for traversal attempts through date and topic', async () => {
    for (const body of [
      { date: '../../etc', topic: 'passwd', part: 'part1' },
      { date: '2026-06-12', topic: '..', part: 'part1' },
      { date: '2026-06-12', topic: 'llm-hardware', part: 'part1/../../x' },
      { date: '2026/06/12', topic: 'llm-hardware', part: 'part1' },
      { date: '2026-06-12', topic: 'LLM_Hardware!', part: 'part1' },
    ]) {
      const res = await generatePost(
        req('http://localhost/api/comprehension/generate-questions', {
          ...body,
          mode: 'open',
          providerId: 'test',
          modelId: 'm',
        }),
      );
      expect(res.status).toBe(404);
      expect(mockedGenerateText).not.toHaveBeenCalled();
    }
  });

  it('returns 502 when the model returns a non-array questions field', async () => {
    mockedGenerateText.mockResolvedValueOnce({ text: '{"questions": "no soy un array"}' });
    const res = await generatePost(
      req('http://localhost/api/comprehension/generate-questions', {
        date: '2026-06-12',
        topic: 'llm-hardware',
        part: 'part1',
        mode: 'open',
        providerId: 'test',
        modelId: 'm',
      }),
    );
    expect(res.status).toBe(502);
  });

  it('returns 502 when an open question is not a non-empty string', async () => {
    mockedGenerateText.mockResolvedValueOnce({ text: '{"questions": ["Bien", 42, ""]}' });
    const res = await generatePost(
      req('http://localhost/api/comprehension/generate-questions', {
        date: '2026-06-12',
        topic: 'llm-hardware',
        part: 'part1',
        mode: 'open',
        providerId: 'test',
        modelId: 'm',
      }),
    );
    expect(res.status).toBe(502);
  });

  it('returns 502 when the questions array is empty', async () => {
    mockedGenerateText.mockResolvedValueOnce({ text: '{"questions": []}' });
    const res = await generatePost(
      req('http://localhost/api/comprehension/generate-questions', {
        date: '2026-06-12',
        topic: 'llm-hardware',
        part: 'part1',
        mode: 'open',
        providerId: 'test',
        modelId: 'm',
      }),
    );
    expect(res.status).toBe(502);
  });

  it('returns 502 when an mc item has a non-boolean answer', async () => {
    mockedGenerateText.mockResolvedValueOnce({
      text: '{"items": [{"statement": "A", "answer": "verdadero", "explanation": "x"}]}',
    });
    const res = await generatePost(
      req('http://localhost/api/comprehension/generate-questions', {
        date: '2026-06-12',
        topic: 'llm-hardware',
        part: 'part1',
        mode: 'mc',
        providerId: 'test',
        modelId: 'm',
      }),
    );
    expect(res.status).toBe(502);
  });

  it('returns 502 when an mc item is missing the explanation', async () => {
    mockedGenerateText.mockResolvedValueOnce({
      text: '{"items": [{"statement": "A", "answer": true}]}',
    });
    const res = await generatePost(
      req('http://localhost/api/comprehension/generate-questions', {
        date: '2026-06-12',
        topic: 'llm-hardware',
        part: 'part1',
        mode: 'mc',
        providerId: 'test',
        modelId: 'm',
      }),
    );
    expect(res.status).toBe(502);
  });

  it('returns 502 when the model fails', async () => {
    mockedGenerateText.mockRejectedValueOnce(new Error('upstream down'));
    const res = await generatePost(
      req('http://localhost/api/comprehension/generate-questions', {
        date: '2026-06-12',
        topic: 'llm-hardware',
        part: 'part1',
        mode: 'open',
        providerId: 'test',
        modelId: 'm',
      }),
    );
    expect(res.status).toBe(502);
  });

  it('does not leak the provider error when getModel throws', async () => {
    mockedGetModel.mockImplementationOnce(() => {
      throw new Error('SECRET_LEAK_MARKER getModel');
    });
    const res = await generatePost(
      req('http://localhost/api/comprehension/generate-questions', {
        date: '2026-06-12',
        topic: 'llm-hardware',
        part: 'part1',
        mode: 'open',
        providerId: 'test',
        modelId: 'm',
      }),
    );
    expect(res.status).toBe(400);
    const body = JSON.stringify(await res.json());
    expect(body).not.toContain('SECRET_LEAK_MARKER');
    expect(body).toContain('Proveedor');
  });

  it('does not leak the model error in the 502 body', async () => {
    mockedGenerateText.mockRejectedValueOnce(new Error('SECRET_LEAK_MARKER generateText'));
    const res = await generatePost(
      req('http://localhost/api/comprehension/generate-questions', {
        date: '2026-06-12',
        topic: 'llm-hardware',
        part: 'part1',
        mode: 'open',
        providerId: 'test',
        modelId: 'm',
      }),
    );
    expect(res.status).toBe(502);
    const body = JSON.stringify(await res.json());
    expect(body).not.toContain('SECRET_LEAK_MARKER');
  });

  it('logs a provider failure without the prompt, the response or the key', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // Shaped like an AI SDK APICallError: the request body carries the prompt, the URL the key.
      mockedGenerateText.mockRejectedValueOnce(
        Object.assign(new Error('Bad Request'), {
          name: 'AI_APICallError',
          statusCode: 400,
          url: 'https://openrouter.ai/api/v1/chat/completions?key=sk-or-v1-LOGGEDKEY0123456789',
          requestBodyValues: { messages: [{ role: 'user', content: 'LOG_PROMPT_MARKER' }] },
          responseBody: 'LOG_RESPONSE_MARKER',
        }),
      );
      const res = await generatePost(
        req(GENERATE_URL, {
          date: '2026-06-12',
          topic: 'llm-hardware',
          part: 'part1',
          mode: 'open',
          providerId: 'test',
          modelId: 'm',
        }),
      );

      expect(res.status).toBe(502);
      expect(error).toHaveBeenCalledTimes(1);
      const logged = String(error.mock.calls[0][0]);
      expect(logged).toBe(
        '[comprehension/generate] error: AI_APICallError: Bad Request (HTTP 400)',
      );
      expect(logged).not.toContain('LOG_PROMPT_MARKER');
      expect(logged).not.toContain('LOG_RESPONSE_MARKER');
      expect(logged).not.toContain('LOGGEDKEY');
    } finally {
      error.mockRestore();
    }
  });

  it('asks the model to generate questions/statements in German', async () => {
    mockedGenerateText.mockResolvedValueOnce({
      text: '{"questions": ["Frage?"]}',
    });

    await generatePost(
      req('http://localhost/api/comprehension/generate-questions', {
        date: '2026-06-12',
        topic: 'llm-hardware',
        part: 'part1',
        mode: 'open',
        providerId: 'test',
        modelId: 'm',
      }),
    );

    const call = mockedGenerateText.mock.calls[0][0];
    const prompt = `${call.system} ${call.prompt}`;
    // The exercise is German listening comprehension: questions in German.
    expect(prompt.toLowerCase()).toContain('alem');
    expect(prompt.toLowerCase()).toMatch(/auf deutsch|en alemán|in alemán/);
  });

  it('passes an abort signal to the model call', async () => {
    mockedGenerateText.mockResolvedValueOnce({ text: '{"questions": ["Frage?"]}' });

    await generatePost(
      req(GENERATE_URL, {
        date: '2026-06-12',
        topic: 'llm-hardware',
        part: 'part1',
        mode: 'open',
        providerId: 'test',
        modelId: 'm',
      }),
    );

    expect(mockedGenerateText.mock.calls[0][0].abortSignal).toBeInstanceOf(AbortSignal);
  });

  it('aborts the model call when the client closes the request', async () => {
    const controller = new AbortController();
    const request = new Request(GENERATE_URL, {
      method: 'POST',
      body: JSON.stringify({
        date: '2026-06-12',
        topic: 'llm-hardware',
        part: 'part1',
        mode: 'open',
        providerId: 'test',
        modelId: 'm',
      }),
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
    });
    mockedGenerateText.mockResolvedValueOnce({ text: '{"questions": ["Frage?"]}' });

    await generatePost({ request } as any);

    const signal: AbortSignal = mockedGenerateText.mock.calls[0][0].abortSignal;
    expect(signal.aborted).toBe(false);
    controller.abort();
    expect(signal.aborted).toBe(true);
  });

  it('returns 405 with Allow: POST for other methods', async () => {
    const res = await generateAll({ request: new Request(GENERATE_URL, { method: 'GET' }) } as any);
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('POST');
  });
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('comprehension model session id', () => {
  const generateBody = {
    date: '2026-06-12',
    topic: 'llm-hardware',
    part: 'part1',
    mode: 'open',
    providerId: 'test',
    modelId: 'm',
  };
  const evaluateBody = {
    question: '¿Qué pasó?',
    userAnswer: 'Algo correcto',
    date: '2026-06-12',
    topic: 'llm-hardware',
    part: 'part1',
    providerId: 'test',
    modelId: 'm',
  };

  it('generate-questions gives every request its own uuid session', async () => {
    mockedGenerateText.mockResolvedValue({ text: '{"questions": ["Frage?"]}' });

    await generatePost(req(GENERATE_URL, generateBody));
    await generatePost(req(GENERATE_URL, generateBody));

    const sessionIds = mockedGetModel.mock.calls.map((call) => call[2].sessionId);
    expect(mockedGetModel).toHaveBeenCalledWith('test', 'm', {
      sessionId: expect.stringMatching(UUID_RE),
      userId: 'default',
    });
    expect(sessionIds).toHaveLength(2);
    expect(sessionIds[0]).not.toBe(sessionIds[1]);
  });

  it('evaluate-answer gives every request its own uuid session', async () => {
    mockedGenerateText.mockResolvedValue({ text: '{"correct": true, "feedback": "Bien."}' });

    await evaluatePost(req(EVALUATE_URL, evaluateBody));
    await evaluatePost(req(EVALUATE_URL, evaluateBody));

    const sessionIds = mockedGetModel.mock.calls.map((call) => call[2].sessionId);
    expect(mockedGetModel).toHaveBeenCalledWith('test', 'm', {
      sessionId: expect.stringMatching(UUID_RE),
      userId: 'default',
    });
    expect(sessionIds).toHaveLength(2);
    expect(sessionIds[0]).not.toBe(sessionIds[1]);
  });
});

describe('POST /api/comprehension/evaluate-answer', () => {
  // Part of the fixture with a cues sidecar: the German text comes from there.
  const valid = {
    question: '¿Qué pasó?',
    userAnswer: 'Algo correcto',
    date: '2026-06-12',
    topic: 'llm-hardware',
    part: 'part1',
    providerId: 'test',
    modelId: 'm',
  };

  it('returns the evaluation parsed from the model JSON', async () => {
    mockedGenerateText.mockResolvedValueOnce({
      text: '{"correct": true, "feedback": "Bien."}',
    });

    const res = await evaluatePost(req(EVALUATE_URL, valid));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ correct: true, feedback: 'Bien.' });
  });

  it('takes the German source text from the feed cues and ignores a germanText from the client', async () => {
    mockedGenerateText.mockResolvedValueOnce({
      text: '{"correct": true, "feedback": "Bien."}',
    });

    const res = await evaluatePost(
      req(EVALUATE_URL, { ...valid, germanText: 'Texto inventado por el cliente.' }),
    );

    expect(res.status).toBe(200);
    expect(mockedGenerateText).toHaveBeenCalledOnce();
    const prompt: string = mockedGenerateText.mock.calls[0][0].prompt;
    expect(prompt).toContain('Die beschleunigte Rechenleistung ist wichtig.');
    expect(prompt).not.toContain('Texto inventado por el cliente.');
  });

  it('returns 400 when date, topic or part is missing', async () => {
    for (const field of ['date', 'topic', 'part'] as const) {
      const body: Record<string, unknown> = { ...valid };
      delete body[field];
      const res = await evaluatePost(req(EVALUATE_URL, body));
      expect(res.status).toBe(400);
    }
    expect(mockedGenerateText).not.toHaveBeenCalled();
  });

  it('returns 400 when required fields are missing', async () => {
    const res = await evaluatePost(req(EVALUATE_URL, { question: 'x' }));
    expect(res.status).toBe(400);
  });

  it('returns 404 and never calls the model when the part has no cues', async () => {
    const res = await evaluatePost(req(EVALUATE_URL, { ...valid, part: 'part99' }));
    expect(res.status).toBe(404);
    expect(mockedGenerateText).not.toHaveBeenCalled();
  });

  it('returns 404 for path-traversal attempts through date, topic and part', async () => {
    for (const override of [
      { date: '../../etc' },
      { topic: '..' },
      { part: 'part1/../../x' },
      { date: '2026/06/12' },
    ]) {
      const res = await evaluatePost(req(EVALUATE_URL, { ...valid, ...override }));
      expect(res.status).toBe(404);
    }
    expect(mockedGenerateText).not.toHaveBeenCalled();
  });

  it('rejects a question longer than 500 characters with 400', async () => {
    const res = await evaluatePost(req(EVALUATE_URL, { ...valid, question: 'q'.repeat(501) }));
    expect(res.status).toBe(400);
    expect(mockedGenerateText).not.toHaveBeenCalled();
  });

  it('rejects a user answer longer than 2000 characters with 400', async () => {
    const res = await evaluatePost(req(EVALUATE_URL, { ...valid, userAnswer: 'a'.repeat(2001) }));
    expect(res.status).toBe(400);
    expect(mockedGenerateText).not.toHaveBeenCalled();
  });

  it('accepts a question of exactly 500 and an answer of exactly 2000 characters', async () => {
    mockedGenerateText.mockResolvedValueOnce({ text: '{"correct": false, "feedback": "No."}' });

    const res = await evaluatePost(
      req(EVALUATE_URL, { ...valid, question: 'q'.repeat(500), userAnswer: 'a'.repeat(2000) }),
    );

    expect(res.status).toBe(200);
  });

  it('returns 400 when question is not a string', async () => {
    const res = await evaluatePost(req(EVALUATE_URL, { ...valid, question: 42 }));
    expect(res.status).toBe(400);
    expect(mockedGenerateText).not.toHaveBeenCalled();
  });

  it('returns 502 when correct is not a boolean', async () => {
    mockedGenerateText.mockResolvedValueOnce({
      text: '{"correct": "verdadero", "feedback": "x"}',
    });
    const res = await evaluatePost(req(EVALUATE_URL, valid));
    expect(res.status).toBe(502);
  });

  it('returns 502 when feedback is missing', async () => {
    mockedGenerateText.mockResolvedValueOnce({ text: '{"correct": true}' });
    const res = await evaluatePost(req(EVALUATE_URL, valid));
    expect(res.status).toBe(502);
  });

  it('does not leak the provider error when getModel throws', async () => {
    mockedGetModel.mockImplementationOnce(() => {
      throw new Error('SECRET_LEAK_MARKER evaluate getModel');
    });
    const res = await evaluatePost(req(EVALUATE_URL, valid));
    expect(res.status).toBe(400);
    const body = JSON.stringify(await res.json());
    expect(body).not.toContain('SECRET_LEAK_MARKER');
    expect(body).toContain('Proveedor');
  });

  it('does not leak the model error in the 502 body', async () => {
    mockedGenerateText.mockRejectedValueOnce(new Error('SECRET_LEAK_MARKER evaluate'));
    const res = await evaluatePost(req(EVALUATE_URL, valid));
    expect(res.status).toBe(502);
    const body = JSON.stringify(await res.json());
    expect(body).not.toContain('SECRET_LEAK_MARKER');
  });

  it('returns 405 with Allow: POST for other methods', async () => {
    const res = await evaluateAll({ request: new Request(EVALUATE_URL, { method: 'GET' }) } as any);
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('POST');
  });
});

describe('AI usage limits and model caps (comprehension)', () => {
  const GENERATE_BODY = {
    date: '2026-06-12',
    topic: 'llm-hardware',
    part: 'part1',
    mode: 'open',
    providerId: 'test',
    modelId: 'test-model',
  };
  const EVALUATE_BODY = {
    question: '¿Qué pasó?',
    userAnswer: 'Algo',
    date: '2026-06-12',
    topic: 'llm-hardware',
    part: 'part1',
    providerId: 'test',
    modelId: 'test-model',
  };

  function fillMinute(bucket: AiBucket): void {
    for (let i = 0; i < AI_LIMITS[bucket].perMinute; i += 1) consumeAiQuota(getDb(), 'default', bucket);
  }

  function countedCalls(): number {
    return (getDb().prepare('SELECT COALESCE(SUM(count), 0) AS n FROM ai_usage').get() as { n: number }).n;
  }

  it('generate-questions answers 429 with Retry-After once the minute window is full, before the model', async () => {
    fillMinute('comprehension');
    const res = await generatePost(req(GENERATE_URL, GENERATE_BODY));

    expect(res.status).toBe(429);
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
    expect(mockedGenerateText).not.toHaveBeenCalled();
  });

  it('evaluate-answer shares the comprehension bucket, so it answers 429 too', async () => {
    fillMinute('comprehension');
    const res = await evaluatePost(req(EVALUATE_URL, EVALUATE_BODY));

    expect(res.status).toBe(429);
    expect(mockedGenerateText).not.toHaveBeenCalled();
  });

  it('answers 429 with the daily message once the daily cap is used up', async () => {
    const today = new Date().toISOString().slice(0, 10);
    getDb()
      .prepare('INSERT INTO ai_usage (user_id, bucket, day, count) VALUES (?, ?, ?, ?)')
      .run('default', 'comprehension', today, AI_LIMITS.comprehension.perDay);

    const res = await evaluatePost(req(EVALUATE_URL, EVALUATE_BODY));

    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: expect.stringContaining('límite diario') });
  });

  it('answers invalid input with 400 and spends no quota', async () => {
    expect((await generatePost(req(GENERATE_URL, { mode: 'open' }))).status).toBe(400);
    expect((await evaluatePost(req(EVALUATE_URL, { question: 'x' }))).status).toBe(400);
    expect(countedCalls()).toBe(0);
  });

  it('a call that reaches the model counts one unit and is capped at 4096 tokens and 1 retry', async () => {
    mockedGenerateText.mockResolvedValueOnce({ text: '{"questions": ["¿Qué?"]}' });
    const res = await generatePost(req(GENERATE_URL, GENERATE_BODY));

    expect(res.status).toBe(200);
    expect(countedCalls()).toBe(1);
    expect(mockedGenerateText.mock.calls[0][0]).toMatchObject({ maxOutputTokens: 4096, maxRetries: 1 });
  });

  it('evaluate-answer is capped at 2048 output tokens and 1 retry', async () => {
    mockedGenerateText.mockResolvedValueOnce({ text: '{"correct": true, "feedback": "Bien."}' });
    const res = await evaluatePost(req(EVALUATE_URL, EVALUATE_BODY));

    expect(res.status).toBe(200);
    expect(mockedGenerateText.mock.calls[0][0]).toMatchObject({ maxOutputTokens: 2048, maxRetries: 1 });
  });
});
