import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { getProviderApiKey } from '../../../src/lib/providers';
import { MP3_DELAY_SECONDS, synthesizePart, synthesizePreview } from '../../../src/lib/generator/tts';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
vi.mock('../../../src/lib/providers', () => ({ getProviderApiKey: vi.fn(() => 'sk-or-test-key') }));

const KEY = 'sk-or-test-key';
const MODEL = 'google/gemini-3.8-flash-lite-tts' as const;
const VOICE = 'Kore';
const RATE = 24_000;
const FAKE_MP3 = Buffer.from('ID3-fake-mp3');
const LEAD_IN = 0.08;
const GAP = 0.35;
const FAST_RETRY = { backoffMs: [0, 0] };
const SENTENCES = [
  'Das ist der erste Satz.',
  'Hier kommt der zweite Satz.',
  'Und hier der dritte.',
  'Zum Schluss noch einer.',
];
const TEXT = SENTENCES.join(' ');

function toneSamples(seconds: number): number[] {
  const count = Math.round(seconds * RATE);
  const out = new Array<number>(count);
  for (let i = 0; i < count; i += 1) {
    out[i] = Math.round(6000 * Math.sin((2 * Math.PI * 170 * i) / RATE));
  }
  return out;
}

function silenceSamples(seconds: number): number[] {
  return new Array<number>(Math.round(seconds * RATE)).fill(0);
}

function appendAll(target: number[], source: number[]): void {
  for (const value of source) target.push(value);
}

function pcmOf(samples: number[]): Buffer {
  const buffer = Buffer.alloc(samples.length * 2);
  samples.forEach((value, i) => buffer.writeInt16LE(value, i * 2));
  return buffer;
}

/** PCM de una frase suelta: 0,07 s por carácter. */
function sentencePcm(sentence: string): Buffer {
  return pcmOf(toneSamples(sentence.length * 0.07));
}

interface Speech {
  pcm: Buffer;
  /** Inicio real de cada frase (s). */
  onsets: number[];
  /** Fin real de la voz (s). */
  speechEnd: number;
}

/** Audio de la parte completa: frases con las pausas dadas (s) entre ellas. */
function speech(sentences: string[], pauses: number[]): Speech {
  const samples: number[] = [];
  appendAll(samples, silenceSamples(0.3));
  const onsets: number[] = [];
  sentences.forEach((sentence, k) => {
    if (k > 0) appendAll(samples, silenceSamples(pauses[k - 1]));
    onsets.push(samples.length / RATE);
    appendAll(samples, toneSamples(sentence.length * 0.07));
  });
  const speechEnd = samples.length / RATE;
  appendAll(samples, silenceSamples(0.3));
  return { pcm: pcmOf(samples), onsets, speechEnd };
}

function pcmResponse(pcm: Buffer, contentType = 'audio/pcm'): Response {
  return new Response(new Uint8Array(pcm), { status: 200, headers: { 'Content-Type': contentType } });
}

function errorResponse(status: number, body = ''): Response {
  return new Response(body, { status });
}

const fetchMock = vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>();

interface Encode {
  args: string[];
  stdin: Buffer;
}

let encodes: Encode[] = [];
let ffmpegMissing = false;
let dir = '';
let audioPath = '';
let cuesPath = '';

/** ffmpeg falso: recoge el PCM de stdin y devuelve un MP3 de prueba por stdout. */
function fakeFfmpeg(command: string, args: string[]) {
  const child = new EventEmitter() as EventEmitter & {
    stdin: Writable;
    stdout: PassThrough;
    stderr: PassThrough;
    kill: () => boolean;
  };
  const chunks: Buffer[] = [];
  child.stdin = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.from(chunk));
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
    encodes.push({ args: [...args], stdin: Buffer.concat(chunks) });
    child.stdout.once('end', () => child.emit('close', 0, null));
    child.stdout.end(FAKE_MP3);
    child.stderr.end();
  });
  return child;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tts-test-'));
  audioPath = path.join(dir, 'x-part1.ogg');
  cuesPath = path.join(dir, 'x-part1.cues.json');
  encodes = [];
  ffmpegMissing = false;
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  vi.mocked(spawn).mockReset();
  vi.mocked(spawn).mockImplementation(((command: string, args: string[]) => fakeFfmpeg(command, args)) as never);
  vi.mocked(getProviderApiKey).mockReset();
  vi.mocked(getProviderApiKey).mockReturnValue(KEY);
});

afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(dir, { recursive: true, force: true });
});

function run(extra: Partial<Parameters<typeof synthesizePart>[0]> = {}) {
  return synthesizePart({
    text: TEXT,
    audioPath,
    cuesPath,
    model: MODEL,
    voice: VOICE,
    transport: FAST_RETRY,
    ...extra,
  });
}

function readSidecar(): { voice: string; text: string; cues: Array<{ offset: number; duration: number; text: string }> } {
  return JSON.parse(fs.readFileSync(cuesPath, 'utf-8'));
}

async function errorOf(promise: Promise<unknown>): Promise<Error> {
  const err = await promise.then(
    () => {
      throw new Error('se esperaba un error');
    },
    (caught: unknown) => caught,
  );
  return err as Error;
}

describe('synthesizePart: camino normal', () => {
  it('una sola petición por parte, el PCM tal cual a ffmpeg y cues alineados', async () => {
    const whole = speech(SENTENCES, [0.6, 0.6, 0.6]);
    fetchMock.mockResolvedValueOnce(pcmResponse(whole.pcm));
    const logs: string[] = [];

    await run({ log: (line) => logs.push(line) });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://openrouter.ai/api/v1/audio/speech');
    expect(init?.method).toBe('POST');
    expect((init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
    expect((init?.headers as Record<string, string>).Accept).toBe('audio/pcm');
    expect(JSON.parse(String(init?.body))).toEqual({
      model: MODEL,
      input: TEXT,
      voice: VOICE,
      response_format: 'pcm',
    });

    expect(encodes).toHaveLength(1);
    expect(encodes[0].args).toEqual(
      expect.arrayContaining(['-f', 's16le', '-ar', '24000', '-ac', '1', '-i', 'pipe:0', '-b:a', '48k', 'pipe:1']),
    );
    expect(encodes[0].stdin.equals(whole.pcm)).toBe(true);
    expect(fs.readFileSync(audioPath)).toEqual(FAKE_MP3);
    expect(logs).toEqual(['Audio: parte alineada']);

    const sidecar = readSidecar();
    expect(sidecar.voice).toBe(`${MODEL}:${VOICE}`);
    expect(sidecar.text).toBe(TEXT);
    expect(sidecar.cues.map((cue) => cue.text)).toEqual(SENTENCES);
    sidecar.cues.forEach((cue, k) => {
      expect(Math.abs(cue.offset - Math.max(0, whole.onsets[k] + MP3_DELAY_SECONDS - LEAD_IN))).toBeLessThan(0.03);
    });
    const last = sidecar.cues[sidecar.cues.length - 1];
    expect(Math.abs(last.offset + last.duration - (whole.speechEnd + MP3_DELAY_SECONDS))).toBeLessThan(0.03);
  });

  it('compensa el retardo fijo del MP3 (1105 muestras a 24 kHz ≈ 46 ms) en los cues', () => {
    expect(MP3_DELAY_SECONDS).toBeCloseTo(0.046, 3);
  });

  it('reintenta la parte entera una vez si la primera síntesis no cuadra', async () => {
    const merged = speech(SENTENCES, [0, 0, 0]);
    const good = speech(SENTENCES, [0.6, 0.6, 0.6]);
    fetchMock.mockResolvedValueOnce(pcmResponse(merged.pcm)).mockResolvedValueOnce(pcmResponse(good.pcm));
    const logs: string[] = [];

    await run({ log: (line) => logs.push(line) });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(encodes[0].stdin.equals(good.pcm)).toBe(true);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/^Audio: reintento \(la primera síntesis no cuadró: faltan pausas/);
    const sidecar = readSidecar();
    sidecar.cues.forEach((cue, k) => {
      expect(Math.abs(cue.offset - Math.max(0, good.onsets[k] + MP3_DELAY_SECONDS - LEAD_IN))).toBeLessThan(0.03);
    });
  });

  it('si el reintento tampoco cuadra, sintetiza frase a frase con 350 ms de silencio y cues exactos', async () => {
    const merged = speech(SENTENCES, [0, 0, 0]);
    fetchMock
      .mockResolvedValueOnce(pcmResponse(merged.pcm))
      .mockResolvedValueOnce(pcmResponse(merged.pcm));
    fetchMock.mockImplementation(async (_url, init) => {
      const { input } = JSON.parse(String(init?.body)) as { input: string };
      return pcmResponse(sentencePcm(input));
    });
    const logs: string[] = [];

    await run({ log: (line) => logs.push(line) });

    expect(fetchMock).toHaveBeenCalledTimes(2 + SENTENCES.length);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/^Audio: frase a frase/);

    const pieces = SENTENCES.map(sentencePcm);
    const gap = pcmOf(silenceSamples(GAP));
    const expectedPcm = Buffer.concat(pieces.flatMap((piece, k) => (k === 0 ? [piece] : [gap, piece])));
    expect(encodes[0].stdin.equals(expectedPcm)).toBe(true);

    let cursor = 0;
    const starts: number[] = [];
    pieces.forEach((piece, k) => {
      if (k > 0) cursor += GAP;
      starts.push(cursor);
      cursor += piece.length / (RATE * 2);
    });
    const round3 = (value: number): number => Math.round(value * 1000) / 1000;
    const offsets = starts.map((start) => round3(Math.max(0, start + MP3_DELAY_SECONDS - LEAD_IN)));

    const sidecar = readSidecar();
    expect(sidecar.cues.map((cue) => cue.offset)).toEqual(offsets);
    expect(sidecar.cues.map((cue) => cue.text)).toEqual(SENTENCES);
    sidecar.cues.forEach((cue, k) => {
      const next = k + 1 < offsets.length ? offsets[k + 1] : round3(cursor + MP3_DELAY_SECONDS);
      expect(cue.duration).toBeCloseTo(next - cue.offset, 3);
    });
  });
});

describe('synthesizePart: errores y reintentos de red', () => {
  it('401: mensaje de API key en español, sin reintento y sin eco de la respuesta', async () => {
    fetchMock.mockResolvedValue(errorResponse(401, `clave inválida ${KEY}`));

    const err = await errorOf(run());

    expect(err.message).toBe('OpenRouter rechazó la API key (HTTP 401). Revísala en /settings.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(err)).not.toContain(KEY);
    expect(err.message).not.toContain('clave inválida');
  });

  it('400: error de petición sin reintento', async () => {
    fetchMock.mockResolvedValue(errorResponse(400, 'bad request'));
    const err = await errorOf(run());
    expect(err.message).toBe('OpenRouter rechazó la petición de audio (HTTP 400).');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('5xx se reintenta dos veces y después informa', async () => {
    fetchMock.mockImplementation(async () => errorResponse(500));
    const err = await errorOf(run());
    expect(err.message).toBe('OpenRouter no responde (HTTP 500).');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('un 429 seguido de éxito se resuelve con el reintento', async () => {
    const good = speech(SENTENCES, [0.6, 0.6, 0.6]);
    fetchMock.mockResolvedValueOnce(errorResponse(429)).mockResolvedValueOnce(pcmResponse(good.pcm));

    await run();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(encodes[0].stdin.equals(good.pcm)).toBe(true);
  });

  it('fallo de red: se reintenta y luego informa de la conexión', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    const err = await errorOf(run());
    expect(err.message).toBe('No se pudo conectar con OpenRouter.');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('una petición que supera el tiempo máximo se reintenta y luego informa', async () => {
    fetchMock.mockImplementation(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          signal?.addEventListener('abort', () => reject(signal.reason));
        }),
    );

    const err = await errorOf(run({ transport: { requestTimeoutMs: 20, backoffMs: [0] } }));

    expect(err.message).toBe('OpenRouter tardó demasiado en responder.');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('un Content-Type que no es audio/pcm falla sin reintento', async () => {
    fetchMock.mockResolvedValueOnce(pcmResponse(speech(SENTENCES, [0.6, 0.6, 0.6]).pcm, 'audio/mpeg'));
    const err = await errorOf(run());
    expect(err.message).toMatch(/formato de audio inesperado/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('un PCM de longitud impar o vacío falla sin reintento', async () => {
    fetchMock.mockResolvedValueOnce(new Response(new Uint8Array(3), { headers: { 'Content-Type': 'audio/pcm' } }));
    const err = await errorOf(run());
    expect(err.message).toMatch(/audio vacío, incompleto o demasiado grande/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('un audio declarado por encima de 32 MB se rechaza sin descargarlo', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(new Uint8Array(4), {
        headers: { 'Content-Type': 'audio/pcm', 'Content-Length': String(33 * 1024 * 1024) },
      }),
    );
    const err = await errorOf(run());
    expect(err.message).toMatch(/audio vacío, incompleto o demasiado grande/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('sin key de OpenRouter falla antes de cualquier petición', async () => {
    vi.mocked(getProviderApiKey).mockReturnValueOnce(null);
    const err = await errorOf(run());
    expect(err.message).toBe('Falta la API key de OpenRouter (configúrala en /settings)');
    expect(getProviderApiKey).toHaveBeenCalledWith('openrouter');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sin ffmpeg falla con un mensaje claro y no deja archivos', async () => {
    ffmpegMissing = true;
    fetchMock.mockResolvedValueOnce(pcmResponse(speech(SENTENCES, [0.6, 0.6, 0.6]).pcm));
    const err = await errorOf(run());
    expect(err.message).toBe('ffmpeg no está instalado');
    expect(fs.existsSync(audioPath)).toBe(false);
    expect(fs.existsSync(cuesPath)).toBe(false);
  });

  it('una cancelación antes de empezar no hace ninguna petición', async () => {
    const controller = new AbortController();
    controller.abort();
    const err = await errorOf(run({ signal: controller.signal }));
    expect(err.message).toBe('Generación cancelada');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('una cancelación durante la espera del reintento no vuelve a llamar a OpenRouter', async () => {
    fetchMock.mockImplementation(async () => errorResponse(503));
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);

    const err = await errorOf(run({ signal: controller.signal, transport: { backoffMs: [10_000] } }));

    expect(err.message).toBe('Generación cancelada');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('un texto vacío se rechaza sin tocar la red', async () => {
    const err = await errorOf(run({ text: '  \n ' }));
    expect(err.message).toMatch(/vacío/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('synthesizePreview', () => {
  it('una petición sin alineación y el MP3 de ffmpeg', async () => {
    fetchMock.mockResolvedValueOnce(pcmResponse(sentencePcm('Hallo! So klingt diese Stimme.')));

    const mp3 = await synthesizePreview({ model: MODEL, voice: VOICE, text: 'Hallo! So klingt diese Stimme.' });

    expect(mp3.equals(FAKE_MP3)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      model: MODEL,
      input: 'Hallo! So klingt diese Stimme.',
      voice: VOICE,
      response_format: 'pcm',
    });
    expect(encodes).toHaveLength(1);
  });
});

function wavOf(pcm: Buffer, sampleRate = RATE, channels = 1, bitsPerSample = 16): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * channels * (bitsPerSample / 8), 28);
  header.writeUInt16LE(channels * (bitsPerSample / 8), 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function googleAudioResponse(bytes: Buffer, mimeType = 'audio/L16;codec=pcm;rate=24000;channels=1'): Response {
  return new Response(
    JSON.stringify({
      candidates: [
        {
          content: {
            parts: [{ inlineData: { mimeType, data: bytes.toString('base64') } }],
          },
        },
      ],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('synthesizePart y synthesizePreview con Google AI directo', () => {
  it('envía x-goog-api-key (nunca en la URL), quita el prefijo google/ y decodifica PCM L16', async () => {
    const whole = speech(SENTENCES, [0.6, 0.6, 0.6]);
    fetchMock.mockResolvedValueOnce(googleAudioResponse(whole.pcm));

    await run({ provider: 'google' });

    expect(getProviderApiKey).toHaveBeenCalledWith('google');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash-lite-tts:generateContent');
    expect(String(url)).not.toContain(KEY);
    expect((init?.headers as Record<string, string>)['x-goog-api-key']).toBe(KEY);
    expect(JSON.parse(String(init?.body))).toEqual({
      contents: [{ parts: [{ text: TEXT }] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: VOICE },
          },
        },
      },
    });
    expect(encodes[0].stdin.equals(whole.pcm)).toBe(true);
    expect(readSidecar().cues.map((c) => c.text)).toEqual(SENTENCES);
  });

  it('extrae el PCM cuando Google devuelve contenedor audio/wav (24 kHz mono s16le)', async () => {
    const whole = speech(SENTENCES, [0.6, 0.6, 0.6]);
    fetchMock.mockResolvedValueOnce(googleAudioResponse(wavOf(whole.pcm), 'audio/wav'));

    await run({ provider: 'google' });

    expect(encodes[0].stdin.equals(whole.pcm)).toBe(true);
  });

  it('rechaza un WAV con frecuencia distinta de 24 kHz sin reintento', async () => {
    const whole = speech(SENTENCES, [0.6, 0.6, 0.6]);
    fetchMock.mockResolvedValueOnce(googleAudioResponse(wavOf(whole.pcm, 16_000), 'audio/wav'));

    const err = await errorOf(run({ provider: 'google' }));
    expect(err.message).toMatch(/Google AI devolvió un formato de audio inesperado/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('clasifica HTTP 400 API_KEY_INVALID de Google como error de API key sin reintento ni eco', async () => {
    fetchMock.mockResolvedValueOnce(errorResponse(400, `{"error":{"message":"API_KEY_INVALID ${KEY}"}}`));

    const err = await errorOf(run({ provider: 'google' }));
    expect(err.message).toBe('Google AI rechazó la API key (HTTP 401). Revísala en /settings.');
    expect(err.message).not.toContain(KEY);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('sin key de Google AI falla antes de tocar la red', async () => {
    vi.mocked(getProviderApiKey).mockReturnValueOnce(null);

    const err = await errorOf(run({ provider: 'google' }));
    expect(err.message).toBe('Falta la API key de Google AI (configúrala en /settings)');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('synthesizePreview con provider=google genera el MP3 directo', async () => {
    const pcm = sentencePcm('Hallo! So klingt diese Stimme.');
    fetchMock.mockResolvedValueOnce(googleAudioResponse(pcm));

    const mp3 = await synthesizePreview({
      provider: 'google',
      model: MODEL,
      voice: VOICE,
      text: 'Hallo! So klingt diese Stimme.',
    });

    expect(mp3.equals(FAKE_MP3)).toBe(true);
    expect(String(fetchMock.mock.calls[0][0])).toContain('generativelanguage.googleapis.com');
  });

  it('con Google AI y pausas breves (0.14 s) usa la mejor síntesis completa sin disparar N peticiones frase a frase', async () => {
    const first = speech(SENTENCES, [0.14, 0.5, 0.5]);
    const second = speech(SENTENCES, [0.16, 0.5, 0.5]);
    fetchMock
      .mockResolvedValueOnce(googleAudioResponse(first.pcm))
      .mockResolvedValueOnce(googleAudioResponse(second.pcm));
    const logs: string[] = [];

    await run({ provider: 'google', log: (line) => logs.push(line) });

    // Solo las 2 llamadas completas: nunca dispara las 4 llamadas frase a frase.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(encodes[0].stdin.equals(second.pcm)).toBe(true);
    expect(logs[0]).toMatch(/pausa breve \(0\.16 s/);
    expect(readSidecar().cues.map((c) => c.text)).toEqual(SENTENCES);
  });

  it('si el reintento de Google AI devuelve 429, aprovecha la primera síntesis completa utilizable', async () => {
    const first = speech(SENTENCES, [0.15, 0.5, 0.5]);
    fetchMock
      .mockResolvedValueOnce(googleAudioResponse(first.pcm))
      .mockImplementation(async () => errorResponse(429, '{"error":{"details":[{"retryDelay":"2s"}]}}'));
    const logs: string[] = [];

    await run({ provider: 'google', log: (line) => logs.push(line) });

    expect(encodes[0].stdin.equals(first.pcm)).toBe(true);
    expect(logs[0]).toMatch(/límite de peticiones en reintento/);
    expect(readSidecar().cues.map((c) => c.text)).toEqual(SENTENCES);
  });

  it('si el respaldo frase a frase recibe 429, conserva la síntesis completa en lugar de abortar la generación', async () => {
    const merged = speech(SENTENCES, [0, 0, 0]);
    fetchMock
      .mockResolvedValueOnce(googleAudioResponse(merged.pcm))
      .mockResolvedValueOnce(googleAudioResponse(merged.pcm))
      .mockImplementation(async () => errorResponse(429));
    const logs: string[] = [];

    await run({ provider: 'google', log: (line) => logs.push(line) });

    expect(encodes[0].stdin.equals(merged.pcm)).toBe(true);
    expect(logs.some((line) => /límite de peticiones en frase a frase/.test(line))).toBe(true);
    expect(readSidecar().cues.map((c) => c.text)).toEqual(SENTENCES);
  });
});
