import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('ai', () => ({ generateText: vi.fn() }));

vi.mock('../../src/lib/providers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/providers')>();
  return {
    ...actual,
    getModel: vi.fn(() => ({ modelId: 'test-model' })),
    getProviderConfig: vi.fn(() => ({
      id: 'test',
      name: 'Test',
      baseURL: 'http://x',
      apiKeyEnv: 'TEST_API_KEY',
    })),
  };
});

import { generateText } from 'ai';
import { getModel } from '../../src/lib/providers';
import { ALL, POST } from '../../src/pages/api/sessions/[date]/[topic]/translate';
import { userDirKey } from '../../src/lib/config';
import { getDb, resetDb } from '../../src/lib/database';
import { AI_LIMITS, consumeAiQuota, resetAiQuotaMemory, type AiBucket } from '../../src/lib/rateLimit';

const DATE = '2026-06-12';
const TOPIC = 'llm-hardware';
const URL = `http://localhost/api/sessions/${DATE}/${TOPIC}/translate`;

const GERMAN_MD = [
  '# Lokale Hardware und Modelle',
  '## Eine Woche im Überblick',
  '',
  '### Erste Geschichte',
  '',
  'Die Firma zeigte am Montag neue Zahlen aus Berlin.',
  '',
  '### Zweite Geschichte',
  '',
  'Der Minister sagte, dass die Preise steigen werden.',
  '',
  '## 📐 GRAMMATIK DEUTSCH',
  '',
  '1. "Die Firma zeigte am Montag neue Zahlen aus Berlin."',
  '   → Explicación gramatical breve.',
].join('\n');

const ENGLISH_MD = [
  '# Local hardware and models',
  '## A week in review',
  '',
  '### First story',
  '',
  'The company presented new figures from Berlin on Monday.',
  '',
  '### Second story',
  '',
  'The minister said that prices will rise.',
].join('\n');

const ENGLISH_RESPONSE = { text: JSON.stringify({ markdown: ENGLISH_MD }) };

const OWNER = { email: 'dueno@example.com', userId: 'default', isOwner: true };
const OTHER = { email: 'otra@example.com', userId: 'otra@example.com', isOwner: false };

let feedDir: string;
let dataDir: string;

const mockedGenerateText = generateText as unknown as ReturnType<typeof vi.fn>;
const mockedGetModel = getModel as unknown as ReturnType<typeof vi.fn>;

beforeEach(() => {
  feedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-translate-feed-'));
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-translate-data-'));
  process.env.FEED_OUTPUT_DIR = feedDir;
  process.env.DATA_DIR = dataDir;
  resetDb();
  resetAiQuotaMemory();
  mockedGenerateText.mockReset();
  mockedGetModel.mockReset();
  mockedGetModel.mockImplementation(() => ({ modelId: 'test-model' }));
});

afterEach(() => {
  resetDb();
  delete process.env.FEED_OUTPUT_DIR;
  delete process.env.DATA_DIR;
  delete process.env.MAX_USER_FEED_MB;
  fs.rmSync(feedDir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function writeSession(dir = feedDir, { de = true, es = false, en = false } = {}): void {
  fs.mkdirSync(dir, { recursive: true });
  if (de) fs.writeFileSync(path.join(dir, `${DATE}-${TOPIC}-de.md`), GERMAN_MD);
  if (es) fs.writeFileSync(path.join(dir, `${DATE}-${TOPIC}-es.md`), '# Texto en español\n');
  if (en) fs.writeFileSync(path.join(dir, `${DATE}-${TOPIC}-en.md`), '# Existing English\n');
}

function userDir(userId: string): string {
  return path.join(feedDir, '.users', userDirKey(userId));
}

function request(body: unknown, method = 'POST'): Request {
  return new Request(URL, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

function ctx(
  req: Request,
  params: Record<string, string | undefined> = { date: DATE, topic: TOPIC },
  locals: Record<string, unknown> = {},
) {
  return { request: req, params, locals } as any;
}

describe('POST /api/sessions/[date]/[topic]/translate validation', () => {
  it('rejects an invalid targetLanguage with 400', async () => {
    writeSession();
    for (const targetLanguage of ['fr', '', null, 42, undefined]) {
      const res = await POST(ctx(request({ targetLanguage })));
      expect(res.status, String(targetLanguage)).toBe(400);
      expect((await res.json()).error).toContain('targetLanguage');
    }
    expect(mockedGenerateText).not.toHaveBeenCalled();
  });

  it('rejects malformed JSON and non-object bodies with 400', async () => {
    for (const body of ['{no-json', 'null', '[]']) {
      const res = await POST(ctx(request(body)));
      expect(res.status).toBe(400);
    }
  });

  it('rejects path traversal in date or topic with 400 before touching the filesystem', async () => {
    writeSession();
    const cases: Array<[string, string]> = [
      ['../../etc', 'passwd'],
      [DATE, '..'],
      [DATE, '../..'],
      ['2026/06/12', TOPIC],
      [DATE, 'llm/hardware'],
      ['2026-06-12/../..', TOPIC],
      ['.', TOPIC],
      [DATE, 'llm.hardware'],
    ];
    for (const [date, topic] of cases) {
      const res = await POST(ctx(request({ targetLanguage: 'en' }), { date, topic }));
      expect(res.status, `${date}/${topic}`).toBe(400);
      expect((await res.json()).error).toBeTruthy();
    }
    expect(fs.readdirSync(feedDir)).toEqual([`${DATE}-${TOPIC}-de.md`]);
    expect(mockedGenerateText).not.toHaveBeenCalled();
  });

  it('returns 404 when the session does not exist', async () => {
    const res = await POST(ctx(request({ targetLanguage: 'en' })));
    expect(res.status).toBe(404);
    expect(mockedGenerateText).not.toHaveBeenCalled();
  });

  it('returns 404 when the German text is missing', async () => {
    writeSession(feedDir, { de: false, es: true });
    const res = await POST(ctx(request({ targetLanguage: 'en' })));
    expect(res.status).toBe(404);
    expect(mockedGenerateText).not.toHaveBeenCalled();
  });

  it('answers 405 with Allow: POST for other methods', async () => {
    const res = await ALL(ctx(new Request(URL, { method: 'GET' })));
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('POST');
  });
});

describe('POST /api/sessions/[date]/[topic]/translate cache', () => {
  it('renders an existing translation without calling the model', async () => {
    writeSession(feedDir, { en: true });
    const before = fs.readFileSync(path.join(feedDir, `${DATE}-${TOPIC}-en.md`), 'utf-8');

    const res = await POST(ctx(request({ targetLanguage: 'en' })));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ language: 'en', cached: true, title: 'Existing English' });
    expect(body.html).toContain('<h1>Existing English</h1>');
    expect(mockedGenerateText).not.toHaveBeenCalled();
    // The file is not rewritten.
    expect(fs.readFileSync(path.join(feedDir, `${DATE}-${TOPIC}-en.md`), 'utf-8')).toBe(before);
  });
});

describe('POST /api/sessions/[date]/[topic]/translate generation', () => {
  it('translates German into English, writes it atomically and returns the HTML', async () => {
    writeSession();
    mockedGenerateText.mockResolvedValueOnce(ENGLISH_RESPONSE);

    const res = await POST(ctx(request({ targetLanguage: 'en' }), undefined, { user: OWNER }));

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ language: 'en', cached: false, title: 'Local hardware and models' });
    expect(body.html).toContain('<h1>Local hardware and models</h1>');
    expect(body.html).toContain('<h3>First story</h3>');

    const written = fs.readFileSync(path.join(feedDir, `${DATE}-${TOPIC}-en.md`), 'utf-8');
    expect(written.trim()).toBe(ENGLISH_MD);
    // No temporary files from the atomic write.
    expect(fs.readdirSync(feedDir).filter((name) => name.startsWith('.tmp-translate-'))).toEqual([]);

    // The German text being translated is sent without the grammar section.
    const call = mockedGenerateText.mock.calls[0][0] as any;
    const prompt = call.messages[0].content as string;
    expect(prompt).toContain('Die Firma zeigte am Montag neue Zahlen aus Berlin.');
    expect(prompt).not.toContain('GRAMMATIK DEUTSCH');
    // Without providerId/modelId in the body, the user's settings (the defaults) are used.
    expect(mockedGetModel).toHaveBeenCalledWith('opencode-go', 'glm-5.1', expect.objectContaining({ sessionId: expect.any(String) }));
  });

  it('uses the requested provider/model when provided and valid', async () => {
    writeSession();
    mockedGenerateText.mockResolvedValueOnce(ENGLISH_RESPONSE);

    const res = await POST(
      ctx(request({ targetLanguage: 'en', providerId: 'test', modelId: 'mi-modelo' }), undefined, {
        user: OWNER,
      }),
    );

    expect(res.status).toBe(200);
    expect(mockedGetModel).toHaveBeenCalledWith(
      'test',
      'mi-modelo',
      expect.objectContaining({ sessionId: expect.any(String) }),
    );
  });

  it('translates into Spanish as well', async () => {
    writeSession();
    const spanish = '# Hardware local\n## Una semana\n\n### Primera\n\nLa empresa presentó cifras.\n\n### Segunda\n\nEl ministro dijo que subirán los precios.';
    mockedGenerateText.mockResolvedValueOnce({ text: JSON.stringify({ markdown: spanish }) });

    const res = await POST(ctx(request({ targetLanguage: 'es' }), undefined, { user: OWNER }));

    expect(res.status).toBe(200);
    expect((await res.json()).language).toBe('es');
    expect(fs.existsSync(path.join(feedDir, `${DATE}-${TOPIC}-es.md`))).toBe(true);
  });

  it('returns 400 without leaking the provider error when there is no API key', async () => {
    writeSession();
    mockedGetModel.mockImplementationOnce(() => {
      throw new Error('Provider openrouter is not configured (KEY=sk-secret-leak)');
    });

    const res = await POST(ctx(request({ targetLanguage: 'en' }), undefined, { user: OWNER }));
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(JSON.stringify(body)).not.toContain('sk-secret-leak');
    expect(body.error).toContain('API key');
    expect(fs.existsSync(path.join(feedDir, `${DATE}-${TOPIC}-en.md`))).toBe(false);
  });

  it('returns 500 (sanitized) when the model fails', async () => {
    writeSession();
    mockedGenerateText.mockRejectedValueOnce(new Error('raw upstream traceback sk-secret'));

    const res = await POST(ctx(request({ targetLanguage: 'en' })));
    const body = await res.json();

    expect(res.status).toBe(500);
    expect(JSON.stringify(body)).not.toContain('sk-secret');
    expect(fs.existsSync(path.join(feedDir, `${DATE}-${TOPIC}-en.md`))).toBe(false);
  });

  it('maps provider rate limits to 429', async () => {
    writeSession();
    mockedGenerateText.mockRejectedValueOnce(Object.assign(new Error('too many requests'), { statusCode: 429 }));

    const res = await POST(ctx(request({ targetLanguage: 'en' })));
    expect(res.status).toBe(429);
  });

  it('rejects an unknown provider and an over-long modelId with 400', async () => {
    writeSession();
    const { getProviderConfig } = await import('../../src/lib/providers');
    vi.mocked(getProviderConfig).mockReturnValueOnce(null as any);

    const unknown = await POST(
      ctx(request({ targetLanguage: 'en', providerId: 'nope', modelId: 'm' })),
    );
    expect(unknown.status).toBe(400);

    const longModel = await POST(
      ctx(request({ targetLanguage: 'en', providerId: 'test', modelId: 'x'.repeat(201) })),
    );
    expect(longModel.status).toBe(400);
    expect(mockedGenerateText).not.toHaveBeenCalled();
  });
});

describe('POST /api/sessions/[date]/[topic]/translate multi-user isolation', () => {
  it('never serves another user\'s session', async () => {
    writeSession();
    const res = await POST(ctx(request({ targetLanguage: 'en' }), undefined, { user: OTHER }));

    expect(res.status).toBe(404);
    expect(mockedGenerateText).not.toHaveBeenCalled();
  });

  it('writes the translation in the requesting user\'s own feed', async () => {
    writeSession(userDir(OTHER.userId));
    mockedGenerateText.mockResolvedValueOnce(ENGLISH_RESPONSE);

    const res = await POST(ctx(request({ targetLanguage: 'en' }), undefined, { user: OTHER }));

    expect(res.status).toBe(200);
    expect((await res.json()).cached).toBe(false);
    expect(fs.existsSync(path.join(userDir(OTHER.userId), `${DATE}-${TOPIC}-en.md`))).toBe(true);
    // The owner's root feed is not touched.
    expect(fs.existsSync(path.join(feedDir, `${DATE}-${TOPIC}-en.md`))).toBe(false);
  });

  it('enforces the disk quota for non-owner users only', async () => {
    writeSession(userDir(OTHER.userId));
    process.env.MAX_USER_FEED_MB = '0.000001';

    const blocked = await POST(ctx(request({ targetLanguage: 'en' }), undefined, { user: OTHER }));
    expect(blocked.status).toBe(429);
    expect((await blocked.json()).error).toContain('límite de espacio');
    expect(mockedGenerateText).not.toHaveBeenCalled();

    // The owner has no quota.
    writeSession();
    mockedGenerateText.mockResolvedValueOnce(ENGLISH_RESPONSE);
    const owner = await POST(ctx(request({ targetLanguage: 'en' }), undefined, { user: OWNER }));
    expect(owner.status).toBe(200);
  });
});

describe('POST /api/sessions/[date]/[topic]/translate AI usage limits', () => {
  function fillMinute(bucket: AiBucket): void {
    for (let i = 0; i < AI_LIMITS[bucket].perMinute; i += 1) consumeAiQuota(getDb(), 'default', bucket);
  }

  function countedCalls(): number {
    return (getDb().prepare('SELECT COALESCE(SUM(count), 0) AS n FROM ai_usage').get() as { n: number }).n;
  }

  it('answers a saved translation without consuming quota, even when the minute window is full', async () => {
    writeSession(feedDir, { es: true });
    fillMinute('translate');

    const res = await POST(ctx(request({ targetLanguage: 'es' })));

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ language: 'es', cached: true });
    expect(mockedGenerateText).not.toHaveBeenCalled();
    expect(countedCalls()).toBe(AI_LIMITS.translate.perMinute);
  });

  it('answers 429 with Retry-After once the minute window is full, before calling the model', async () => {
    writeSession();
    fillMinute('translate');

    const res = await POST(ctx(request({ targetLanguage: 'en' })));

    expect(res.status).toBe(429);
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
    expect(mockedGenerateText).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(feedDir, `${DATE}-${TOPIC}-en.md`))).toBe(false);
  });

  it('answers 429 with the daily message once the daily cap is used up', async () => {
    writeSession();
    const today = new Date().toISOString().slice(0, 10);
    getDb()
      .prepare('INSERT INTO ai_usage (user_id, bucket, day, count) VALUES (?, ?, ?, ?)')
      .run('default', 'translate', today, AI_LIMITS.translate.perDay);

    const res = await POST(ctx(request({ targetLanguage: 'en' })));

    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: expect.stringContaining('límite diario') });
  });

  it('answers invalid input with 400 and spends no quota; a model translation counts one unit', async () => {
    writeSession();
    const invalid = await POST(ctx(request({ targetLanguage: 'fr' })));
    expect(invalid.status).toBe(400);
    expect(countedCalls()).toBe(0);

    mockedGenerateText.mockResolvedValueOnce(ENGLISH_RESPONSE);
    const valid = await POST(ctx(request({ targetLanguage: 'en' })));
    expect(valid.status).toBe(200);
    expect(countedCalls()).toBe(1);
  });
});
