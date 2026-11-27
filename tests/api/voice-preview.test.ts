import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { getProviderApiKey } from '../../src/lib/providers';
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

/** ffmpeg falso: consume el PCM de stdin y devuelve un MP3 de prueba por stdout. */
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
  delete process.env.DATA_DIR;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('POST /api/generation/voice-preview: validación', () => {
  it('sin Content-Type application/json responde 415', async () => {
    const res = await post('{"model":"x","voice":"Kore"}', 'text/plain');
    expect(res.status).toBe(415);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('un cuerpo que no es JSON responde 400', async () => {
    const res = await post('no es json');
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('un JSON que no es objeto responde 400', async () => {
    const res = await post([MODEL, VOICE]);
    expect(res.status).toBe(400);
  });

  it('un modelo fuera de la lista responde 400', async () => {
    const res = await post({ model: 'openai/tts-1', voice: VOICE });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Modelo de voz no válido' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('una voz fuera de la lista responde 400', async () => {
    const res = await post({ model: MODEL, voice: 'Nadie' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Voz no válida' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('cualquier otro método responde 405 con Allow: GET, POST', async () => {
    const res = (await ALL({} as any)) as Response;
    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('GET, POST');
  });
});

describe('POST /api/generation/voice-preview: caché y upstream', () => {
  it('la primera vez sintetiza, responde audio/mpeg y guarda la caché en DATA_DIR', async () => {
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
      response_format: 'pcm',
    });
  });

  it('una segunda petición sale de la caché y no llama a OpenRouter', async () => {
    fetchMock.mockResolvedValueOnce(pcmResponse());
    await post({ model: MODEL, voice: VOICE });

    const res = await post({ model: MODEL, voice: VOICE });

    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(FAKE_MP3)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('con la caché ya escrita responde sin consultar la key ni la red', async () => {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, 'CACHED-MP3');
    vi.mocked(getProviderApiKey).mockReturnValue(null);

    const res = await post({ model: MODEL, voice: VOICE });

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('CACHED-MP3');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('un fallo de OpenRouter responde 502 en español y no guarda nada en caché', async () => {
    fetchMock.mockResolvedValueOnce(new Response('clave sk-or-test-key rechazada', { status: 401 }));

    const res = await post({ model: MODEL, voice: VOICE });

    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/^No se pudo generar la vista previa: OpenRouter rechazó la API key/);
    expect(body.error).not.toContain('sk-or-test-key');
    expect(fs.existsSync(cacheFile)).toBe(false);
  });

  it('sin key de OpenRouter responde 503 con el mensaje de configuración', async () => {
    vi.mocked(getProviderApiKey).mockReturnValue(null);

    const res = await post({ model: MODEL, voice: VOICE });

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'Falta la API key de OpenRouter (configúrala en /settings)' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sin ffmpeg responde 502 con un mensaje claro', async () => {
    ffmpegMissing = true;
    fetchMock.mockResolvedValueOnce(pcmResponse());

    const res = await post({ model: MODEL, voice: VOICE });

    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: 'No se pudo generar la vista previa: ffmpeg no está instalado' });
  });
});

describe('GET /api/generation/voice-preview (para <audio src>, iOS Safari y CSP media-src self)', () => {
  function get(query: string): Promise<Response> {
    const url = new URL(`http://localhost/api/generation/voice-preview?${query}`);
    return Promise.resolve(GET({ url, request: new Request(url) } as any));
  }

  it('valida modelo y voz como el POST, sin llamar a OpenRouter', async () => {
    expect((await get('model=otro&voice=Kore')).status).toBe(400);
    expect((await get(`model=${encodeURIComponent(MODEL)}&voice=Nadie`)).status).toBe(400);
    expect((await get('')).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sirve el MP3 de la caché de disco sin sintetizar otra vez', async () => {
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

  it('acepta provider=google en POST y GET con caché separada y rechaza proveedores inválidos', async () => {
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

    // Segunda petición por GET sale de la caché de Google sin volver a llamar a la red.
    const res2 = await get(`provider=google&model=${encodeURIComponent(MODEL)}&voice=${VOICE}`);
    expect(res2.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
