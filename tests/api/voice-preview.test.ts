import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { getProviderApiKey } from '../../src/lib/providers';
import { getDb, resetDb } from '../../src/lib/database';
import { AI_LIMITS, consumeAiQuota, resetAiQuotaMemory, type AiBucket } from '../../src/lib/rateLimit';
import { ALL, GET, POST } from '../../src/pages/api/generation/voice-preview';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
vi.mock('../../src/lib/providers', () => ({ getProviderApiKey: vi.fn(() => 'sk-or-test-key') }));

const MODEL = 'google/gemini-3.8-flash-lite-tts';
const VOICE = 'Kore';
const PREVIEW_TEXT = 'Hallo! So klingt diese Stimme. Viel Spaß beim Deutschlernen.';
const FAKE_MP3 = Buffer.from('ID3-preview-mp3');
const RATE = 24_000;

const fetchMock = vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>();
let ffmpegMissing = false;
let dataDir = '';
let cacheFile = '';

/** Fake ffmpeg: consumes the PCM from stdin and returns a test MP3 on stdout. */
function fakeFfmpeg(command: string) {
  const child = new EventEmitter() as EventEmitter & {
    stdin: Writable;
    stdout: PassThrough;
    stderr: PassThrough;
    kill: () => boolean;
  };
  child.stdin = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => true;
  if (ffmpegMissing) {
    setImmediate(() =>
      child.emit('error', Object.assign(new Error(`spawn ${command} ENOENT`), { code: 'ENOENT' })),
    );
    return child;
  }
  child.stdin.on('finish', () => {
    child.stdout.once('end', () => child.emit('close', 0, null));
    child.stdout.end(FAKE_MP3);
    child.stderr.end();
  });
  return child;
}

function pcmResponse(): Response {
  const samples = new Int16Array(RATE / 2);
  return new Response(new Uint8Array(samples.buffer), {
    status: 200,
    headers: { 'Content-Type': 'audio/pcm' },
  });
}

function post(body: unknown, contentType = 'application/json'): Promise<Response> {
  const request = new Request('http://localhost/api/generation/voice-preview', {
    method: 'POST',
    headers: { 'content-type': contentType },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return Promise.resolve(POST({ request } as any));
}

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-preview-test-'));
  process.env.DATA_DIR = dataDir;
  resetDb();
  resetAiQuotaMemory();
  cacheFile = path.join(dataDir, 'voice-previews', 'google-gemini-3.8-flash-lite-tts-Kore.mp3');
  ffmpegMissing = false;
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.mocked(spawn).mockReset();
  vi.mocked(spawn).mockImplementation(((command: string) => fakeFfmpeg(command)) as never);
  vi.mocked(getProviderApiKey).mockReset();
  vi.mocked(getProviderApiKey).mockReturnValue('sk-or-test-key');
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetDb();
  delete process.env.DATA_DIR;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('POST /api/generation/voice-preview: validation', () => {
  it('answers 415 without Content-Type application/json', async () => {
    const res = await post('{"model":"x","voice":"Kore"}', 'text/plain');
    expect(res.status).toBe(415);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers 400 for a body that is not JSON', async () => {
    const res = await post('no es json');
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers 400 for JSON that is not an object', async () => {
    const res = await post([MODEL, VOICE]);
    expect(res.status).toBe(400);
  });

  it('answers 400 for a model not in the list', async () => {
    const res = await post({ model: 'openai/tts-1', voice: VOICE });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Modelo de voz no válido' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers 400 for a voice not in the list', async () => {
    const res = await post({ model: MODEL, voice: 'Nadie' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Voz no válida' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers 405 with Allow: GET, POST for any other method', async () => {
    const res = (await ALL({} as any)) as Response;
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('GET, POST');
  });
});

describe('POST /api/generation/voice-preview: cache and upstream', () => {
  it('the first request synthesizes, answers audio/mpeg and stores the cache in DATA_DIR', async () => {
    fetchMock.mockResolvedValueOnce(pcmResponse());

    const res = await post({ model: MODEL, voice: VOICE });

    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('audio/mpeg');
    expect(res.headers.get('Cache-Control')).toBe('private, max-age=86400');
    expect(Buffer.from(await res.arrayBuffer()).equals(FAKE_MP3)).toBe(true);
    expect(fs.readFileSync(cacheFile).equals(FAKE_MP3)).toBe(true);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      model: MODEL,
      input: PREVIEW_TEXT,
      voice: VOICE,
      instructions: expect.stringContaining('Speak only German'),
      response_format: 'pcm',
    });
  });

  it('a second request is served from the cache and does not call OpenRouter', async () => {
    fetchMock.mockResolvedValueOnce(pcmResponse());
    await post({ model: MODEL, voice: VOICE });

    const res = await post({ model: MODEL, voice: VOICE });

    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(FAKE_MP3)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('with the cache already written, it answers without checking the key or the network', async () => {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, 'CACHED-MP3');
    vi.mocked(getProviderApiKey).mockReturnValue(null);

    const res = await post({ model: MODEL, voice: VOICE });

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('CACHED-MP3');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('an OpenRouter failure answers 502 in Spanish and caches nothing', async () => {
    fetchMock.mockResolvedValueOnce(new Response('clave sk-or-test-key rechazada', { status: 401 }));

    const res = await post({ model: MODEL, voice: VOICE });

    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/^No se pudo generar la vista previa: OpenRouter rechazó la API key/);
    expect(body.error).not.toContain('sk-or-test-key');
    expect(fs.existsSync(cacheFile)).toBe(false);
  });

  it('without an OpenRouter key it answers 503 with the configuration message', async () => {
    vi.mocked(getProviderApiKey).mockReturnValue(null);

    const res = await post({ model: MODEL, voice: VOICE });

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'Falta la API key de OpenRouter (configúrala en /settings)' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('without ffmpeg it answers 502 with a clear message', async () => {
    ffmpegMissing = true;
    fetchMock.mockResolvedValueOnce(pcmResponse());

    const res = await post({ model: MODEL, voice: VOICE });

    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'No se pudo generar la vista previa: ffmpeg no está instalado' });
  });
});

describe('GET /api/generation/voice-preview (for <audio src>, iOS Safari and CSP media-src self)', () => {
  function get(query: string): Promise<Response> {
    const url = new URL(`http://localhost/api/generation/voice-preview?${query}`);
    return Promise.resolve(GET({ url, request: new Request(url) } as any));
  }

  it('validates model and voice like the POST, without calling OpenRouter', async () => {
    expect((await get('model=otro&voice=Kore')).status).toBe(400);
    expect((await get(`model=${encodeURIComponent(MODEL)}&voice=Nadie`)).status).toBe(400);
    expect((await get('')).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('serves the MP3 from the disk cache without synthesizing again', async () => {
    const dir = path.join(process.env.DATA_DIR as string, 'voice-previews');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${MODEL.replace(/\//g, '-')}-${VOICE}.mp3`), FAKE_MP3);
    const calls = fetchMock.mock.calls.length;

    const res = await get(`model=${encodeURIComponent(MODEL)}&voice=${VOICE}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('audio/mpeg');
    expect(Buffer.from(await res.arrayBuffer())).toEqual(FAKE_MP3);
    expect(fetchMock.mock.calls.length).toBe(calls);
  });

  it('accepts provider=google on POST and GET with a separate cache and rejects invalid providers', async () => {
    expect((await post({ provider: 'otro', model: MODEL, voice: VOICE })).status).toBe(400);
    expect((await get(`provider=otro&model=${encodeURIComponent(MODEL)}&voice=${VOICE}`)).status).toBe(400);

    const pcm = Buffer.alloc(RATE);
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          candidates: [
            { content: { parts: [{ inlineData: { mimeType: 'audio/l16;rate=24000;channels=1', data: pcm.toString('base64') } }] } },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const res = await post({ provider: 'google', model: MODEL, voice: VOICE });
    expect(res.status).toBe(200);
    expect(String(fetchMock.mock.calls[0][0])).toContain('generativelanguage.googleapis.com');
    const googleCache = path.join(dataDir, 'voice-previews', 'google-google-gemini-3.8-flash-lite-tts-Kore.mp3');
    expect(fs.existsSync(googleCache)).toBe(true);
    expect(fs.existsSync(cacheFile)).toBe(false);

    // The second GET request is served from the Google cache without calling the network again.
    const res2 = await get(`provider=google&model=${encodeURIComponent(MODEL)}&voice=${VOICE}`);
    expect(res2.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('voice preview AI usage limits', () => {
  async function getPreview(query: string): Promise<Response> {
    const url = new URL(`http://localhost/api/generation/voice-preview?${query}`);
    return await GET({ url, request: new Request(url) } as any);
  }

  function fillMinute(bucket: AiBucket): void {
    for (let i = 0; i < AI_LIMITS[bucket].perMinute; i += 1) consumeAiQuota(getDb(), 'default', bucket);
  }

  function countedCalls(): number {
    return (getDb().prepare('SELECT COALESCE(SUM(count), 0) AS n FROM ai_usage').get() as { n: number }).n;
  }

  it('counts only synthesized previews: the cache hit that follows the first one spends nothing', async () => {
    fetchMock.mockResolvedValueOnce(pcmResponse());
    expect((await post({ model: MODEL, voice: VOICE })).status).toBe(200);
    expect(countedCalls()).toBe(1);

    expect((await post({ model: MODEL, voice: VOICE })).status).toBe(200);
    expect(countedCalls()).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a cache miss answers 429 with Retry-After once the minute window is full, before any synthesis', async () => {
    fillMinute('voice-preview');
    const res = await post({ model: MODEL, voice: VOICE });

    expect(res.status).toBe(429);
    expect(Number(res.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(fs.existsSync(cacheFile)).toBe(false);
  });

  it('a cached preview is served even when the bucket is exhausted, and spends nothing', async () => {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, FAKE_MP3);
    fillMinute('voice-preview');

    const res = await getPreview(`model=${encodeURIComponent(MODEL)}&voice=${VOICE}`);

    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(FAKE_MP3)).toBe(true);
    expect(countedCalls()).toBe(AI_LIMITS['voice-preview'].perMinute);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers 429 with the daily message once the daily cap is used up', async () => {
    const today = new Date().toISOString().slice(0, 10);
    getDb()
      .prepare('INSERT INTO ai_usage (user_id, bucket, day, count) VALUES (?, ?, ?, ?)')
      .run('default', 'voice-preview', today, AI_LIMITS['voice-preview'].perDay);

    const res = await post({ model: MODEL, voice: VOICE });

    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: expect.stringContaining('límite diario') });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers invalid input with 400 and spends no quota', async () => {
    expect((await post({ model: MODEL, voice: 'Nadie' })).status).toBe(400);
    expect((await getPreview(`model=${encodeURIComponent(MODEL)}&voice=Nadie`)).status).toBe(400);
    expect(countedCalls()).toBe(0);
  });
});
