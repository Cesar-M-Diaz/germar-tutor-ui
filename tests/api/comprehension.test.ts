import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/output');

// Mockeamos generateText para no llamar a un modelo real.
vi.mock('ai', () => ({
  generateText: vi.fn(),
}));

// Y el provider config para que siempre haya uno disponible sin API key.
vi.mock('../../src/lib/providers', () => ({
  getModel: vi.fn(() => ({})),
  getProviderConfig: vi.fn(() => ({ id: 'test', name: 'Test', baseURL: 'http://x', apiKeyEnv: 'X' })),
}));

import { generateText } from 'ai';
import { getModel } from '../../src/lib/providers';
import { POST as generatePost } from '../../src/pages/api/comprehension/generate-questions';
import { POST as evaluatePost } from '../../src/pages/api/comprehension/evaluate-answer';

const mockedGenerateText = generateText as unknown as ReturnType<typeof vi.fn>;
const mockedGetModel = getModel as unknown as ReturnType<typeof vi.fn>;

beforeEach(() => {
  process.env.FEED_OUTPUT_DIR = FIXTURE_DIR;
  mockedGenerateText.mockReset();
});

afterEach(() => {
  delete process.env.FEED_OUTPUT_DIR;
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
    // El ejercicio es comprensión auditiva de alemán: preguntas en alemán.
    expect(prompt.toLowerCase()).toContain('alem');
    expect(prompt.toLowerCase()).toMatch(/auf deutsch|en alemán|in alemán/);
  });
});

describe('POST /api/comprehension/evaluate-answer', () => {
  it('returns the evaluation parsed from the model JSON', async () => {
    mockedGenerateText.mockResolvedValueOnce({
      text: '{"correct": true, "feedback": "Bien."}',
    });

    const res = await evaluatePost(
      req('http://localhost/api/comprehension/evaluate-answer', {
        question: '¿Qué pasó?',
        userAnswer: 'Algo correcto',
        germanText: 'Ein deutscher Text.',
        providerId: 'test',
        modelId: 'm',
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ correct: true, feedback: 'Bien.' });
  });

  it('returns 400 when required fields are missing', async () => {
    const res = await evaluatePost(
      req('http://localhost/api/comprehension/evaluate-answer', { question: 'x' }),
    );
    expect(res.status).toBe(400);
  });

  it('returns 502 when correct is not a boolean', async () => {
    mockedGenerateText.mockResolvedValueOnce({
      text: '{"correct": "verdadero", "feedback": "x"}',
    });
    const res = await evaluatePost(
      req('http://localhost/api/comprehension/evaluate-answer', {
        question: '¿Qué pasó?',
        userAnswer: 'Algo',
        germanText: 'Ein deutscher Text.',
        providerId: 'test',
        modelId: 'm',
      }),
    );
    expect(res.status).toBe(502);
  });

  it('returns 502 when feedback is missing', async () => {
    mockedGenerateText.mockResolvedValueOnce({ text: '{"correct": true}' });
    const res = await evaluatePost(
      req('http://localhost/api/comprehension/evaluate-answer', {
        question: '¿Qué pasó?',
        userAnswer: 'Algo',
        germanText: 'Ein deutscher Text.',
        providerId: 'test',
        modelId: 'm',
      }),
    );
    expect(res.status).toBe(502);
  });

  it('does not leak the provider error when getModel throws', async () => {
    mockedGetModel.mockImplementationOnce(() => {
      throw new Error('SECRET_LEAK_MARKER evaluate getModel');
    });
    const res = await evaluatePost(
      req('http://localhost/api/comprehension/evaluate-answer', {
        question: '¿Qué pasó?',
        userAnswer: 'Algo',
        germanText: 'Ein deutscher Text.',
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
    mockedGenerateText.mockRejectedValueOnce(new Error('SECRET_LEAK_MARKER evaluate'));
    const res = await evaluatePost(
      req('http://localhost/api/comprehension/evaluate-answer', {
        question: '¿Qué pasó?',
        userAnswer: 'Algo',
        germanText: 'Ein deutscher Text.',
        providerId: 'test',
        modelId: 'm',
      }),
    );
    expect(res.status).toBe(502);
    const body = JSON.stringify(await res.json());
    expect(body).not.toContain('SECRET_LEAK_MARKER');
  });
});
