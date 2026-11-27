/**
 * Audio de una parte con Gemini TTS vía OpenRouter (POST /api/v1/audio/speech).
 *
 * Una petición por parte (prosodia natural). Las fronteras entre frases no vienen de la API:
 * se recuperan del propio audio (align.ts). Si no cuadran, se reintenta la parte entera una vez
 * (Gemini no es determinista) y, si tampoco, se sintetiza frase a frase con 350 ms de silencio
 * entre frases, de modo que los cues son exactos por construcción.
 *
 * El PCM se codifica a MP3 con ffmpeg y se guarda con extensión .ogg (contrato del feed).
 * Los errores son mensajes fijos en español: nunca incluyen la API key ni cuerpos de respuesta.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import type { TtsModel } from '../../types/generation';
import { splitSentences } from '../cloze';
import { getProviderApiKey } from '../providers';
import { alignSentences, type AlignmentResult } from './align';

const PROVIDER_ID = 'openrouter';
const SPEECH_URL = 'https://openrouter.ai/api/v1/audio/speech';
/** Gemini TTS devuelve PCM s16le, 24 kHz, mono (48 000 bytes por segundo). */
const SAMPLE_RATE = 24_000;
const BYTES_PER_SAMPLE = 2;
const MAX_PCM_BYTES = 32 * 1024 * 1024;
/** Margen antes de la voz: el resaltado empieza un poco antes de que se oiga la frase. */
const LEAD_IN_SECONDS = 0.08;
/**
 * Retardo fijo que añade el MP3 al codificar por pipe: 576 muestras del codificador LAME +
 * 529 del decodificador = 1105 muestras a 24 kHz ≈ 46 ms. Por pipe ffmpeg no escribe la
 * cabecera LAME/Xing con ese dato, así que NINGÚN navegador lo recorta: el desfase es el
 * mismo en todos y se compensa aquí (medido: voz a 0,546 s en el MP3 vs 0,500 s en el PCM).
 */
export const MP3_DELAY_SECONDS = 1105 / 24000;
const SENTENCE_GAP_SECONDS = 0.35;
const REQUEST_TIMEOUT_MS = 120_000;
const DEFAULT_BACKOFF_MS: readonly number[] = [2_000, 5_000];
const FFMPEG_TIMEOUT_MS = 120_000;
const FFMPEG_STDERR_CHARS = 300;
const MP3_BITRATE = '48k';

const TIMEOUT_MESSAGE = 'OpenRouter tardó demasiado en responder.';
const NETWORK_MESSAGE = 'No se pudo conectar con OpenRouter.';
const BAD_FORMAT_MESSAGE = 'OpenRouter devolvió un formato de audio inesperado (se esperaba PCM de 24 kHz mono).';
const BAD_AUDIO_MESSAGE = 'OpenRouter devolvió un audio vacío, incompleto o demasiado grande.';
const CANCELLED_MESSAGE = 'Generación cancelada';
const MISSING_KEY_MESSAGE = 'Falta la API key de OpenRouter (configúrala en /settings)';

/** Error para mostrar al usuario. `retryable` marca los fallos transitorios (red, timeout, 429, 5xx). */
export class TtsError extends Error {
  readonly retryable: boolean;

  constructor(message: string, retryable = false) {
    super(message);
    this.name = 'TtsError';
    this.retryable = retryable;
  }
}

export class MissingApiKeyError extends TtsError {
  constructor() {
    super(MISSING_KEY_MESSAGE);
    this.name = 'MissingApiKeyError';
  }
}

/** Solo para tests: tiempo máximo por petición y esperas antes de cada reintento. */
export interface SpeechTransportOptions {
  requestTimeoutMs?: number;
  backoffMs?: readonly number[];
}

export interface SynthesizePartInput {
  /** Texto de la parte: frases completas (2000–2500 caracteres). */
  text: string;
  /** Destino del audio. La extensión .ogg es el contrato del feed; el contenido es MP3. */
  audioPath: string;
  /** Destino del sidecar de alineación `.cues.json`. */
  cuesPath: string;
  model: TtsModel;
  voice: string;
  signal?: AbortSignal;
  /** Una línea por evento; indica qué camino de alineación se usó. */
  log?: (line: string) => void;
  transport?: SpeechTransportOptions;
}

export interface SynthesizePreviewInput {
  model: TtsModel;
  voice: string;
  text: string;
  signal?: AbortSignal;
  transport?: SpeechTransportOptions;
}

interface Cue {
  offset: number;
  duration: number;
  text: string;
}

interface SpeechRequest {
  apiKey: string;
  model: TtsModel;
  voice: string;
  input: string;
  signal?: AbortSignal;
  timeoutMs: number;
  backoffMs: readonly number[];
}

/** Key de OpenRouter (BD primero, luego OPENROUTER_API_KEY). Lanza MissingApiKeyError si no hay. */
export function openRouterApiKey(): string {
  const key = getProviderApiKey(PROVIDER_ID)?.trim();
  if (!key) throw new MissingApiKeyError();
  return key;
}

/**
 * Sintetiza el audio y el sidecar de cues de una parte. Camino normal: una petición, alineación
 * por silencios. Si no cuadra: reintento de la parte entera y, si tampoco, frase a frase.
 */
export async function synthesizePart(input: SynthesizePartInput): Promise<void> {
  const { text, audioPath, cuesPath, model, voice, signal } = input;
  const log = input.log ?? (() => {});
  const sentences = splitSentences(text);
  if (sentences.length === 0) throw new TtsError('El texto de la parte está vacío.');
  throwIfCancelled(signal);

  const request = { apiKey: openRouterApiKey(), model, voice, signal, ...transportOf(input.transport) };

  const whole = await synthesizeWhole(text, sentences, request);
  let audio: Synthesized;
  if (whole.alignment.confidence.ok) {
    log('Audio: parte alineada');
    audio = { pcm: whole.pcm, starts: whole.alignment.starts, speechEnd: whole.alignment.speechEnd };
  } else {
    const firstReason = whole.alignment.confidence.reason ?? 'sin alineación';
    const retry = await synthesizeWhole(text, sentences, request);
    if (retry.alignment.confidence.ok) {
      log(`Audio: reintento (la primera síntesis no cuadró: ${firstReason})`);
      audio = { pcm: retry.pcm, starts: retry.alignment.starts, speechEnd: retry.alignment.speechEnd };
    } else {
      const retryReason = retry.alignment.confidence.reason ?? 'sin alineación';
      log(`Audio: frase a frase (la síntesis completa no cuadró ni en el reintento: ${retryReason})`);
      audio = await synthesizeEachSentence(sentences, request);
    }
  }

  throwIfCancelled(signal);
  const mp3 = await encodeMp3(audio.pcm);
  const cues = buildCues(sentences, audio.starts, audio.speechEnd);
  const sidecar = { voice: `${model}:${voice}`, text: sentences.join(' '), cues };
  await fs.promises.writeFile(audioPath, mp3);
  await fs.promises.writeFile(cuesPath, JSON.stringify(sidecar, null, 2));
}

/** MP3 de un texto corto en una sola petición, sin alineación (vista previa de voces). */
export async function synthesizePreview(input: SynthesizePreviewInput): Promise<Buffer> {
  throwIfCancelled(input.signal);
  const pcm = await requestPcm({
    apiKey: openRouterApiKey(),
    model: input.model,
    voice: input.voice,
    input: input.text,
    signal: input.signal,
    ...transportOf(input.transport),
  });
  return encodeMp3(pcm);
}

interface Synthesized {
  pcm: Buffer;
  starts: number[];
  speechEnd: number;
}

async function synthesizeWhole(
  text: string,
  sentences: readonly string[],
  request: Omit<SpeechRequest, 'input'>,
): Promise<{ pcm: Buffer; alignment: AlignmentResult }> {
  const pcm = await requestPcm({ ...request, input: text });
  const alignment = alignSentences(sentences, pcmToSamples(pcm), SAMPLE_RATE);
  return { pcm, alignment };
}

/** Frase a frase con silencios de 350 ms: cada inicio es la posición exacta en el audio final. */
async function synthesizeEachSentence(
  sentences: readonly string[],
  request: Omit<SpeechRequest, 'input'>,
): Promise<Synthesized> {
  const gap = Buffer.alloc(Math.round(SENTENCE_GAP_SECONDS * SAMPLE_RATE) * BYTES_PER_SAMPLE);
  const chunks: Buffer[] = [];
  const starts: number[] = [];
  let cursor = 0;
  for (let index = 0; index < sentences.length; index += 1) {
    if (index > 0) {
      chunks.push(gap);
      cursor += pcmSeconds(gap);
    }
    const pcm = await requestPcm({ ...request, input: sentences[index] });
    starts.push(cursor);
    chunks.push(pcm);
    cursor += pcmSeconds(pcm);
  }
  return { pcm: Buffer.concat(chunks), starts, speechEnd: cursor };
}

function buildCues(sentences: readonly string[], starts: readonly number[], speechEnd: number): Cue[] {
  const offsets = starts.map((start) => round3(Math.max(0, start + MP3_DELAY_SECONDS - LEAD_IN_SECONDS)));
  return sentences.map((text, k) => {
    const offset = offsets[k];
    // La última frase dura hasta el final de la voz; las demás, hasta la siguiente frase.
    const next = k + 1 < offsets.length ? offsets[k + 1] : round3(Math.max(speechEnd + MP3_DELAY_SECONDS, offset));
    return { offset, duration: round3(next - offset), text };
  });
}

function transportOf(options?: SpeechTransportOptions): Pick<SpeechRequest, 'timeoutMs' | 'backoffMs'> {
  return {
    timeoutMs: options?.requestTimeoutMs ?? REQUEST_TIMEOUT_MS,
    backoffMs: options?.backoffMs ?? DEFAULT_BACKOFF_MS,
  };
}

function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new TtsError(CANCELLED_MESSAGE);
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new TtsError(CANCELLED_MESSAGE));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new TtsError(CANCELLED_MESSAGE));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Petición de PCM con reintentos (red, timeout, 429, 5xx). Los 400/401/403 no se reintentan. */
async function requestPcm(request: SpeechRequest): Promise<Buffer> {
  for (let attempt = 0; ; attempt += 1) {
    throwIfCancelled(request.signal);
    try {
      return await requestPcmOnce(request);
    } catch (err) {
      throwIfCancelled(request.signal);
      const canRetry = err instanceof TtsError && err.retryable && attempt < request.backoffMs.length;
      if (!canRetry) throw err;
      await sleep(request.backoffMs[attempt], request.signal);
    }
  }
}

async function requestPcmOnce(request: SpeechRequest): Promise<Buffer> {
  const timeout = AbortSignal.timeout(request.timeoutMs);
  const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
  // Si el tiempo se agotó, el motivo es el timeout; si no, fue un fallo de red.
  const transportFailure = (): TtsError =>
    timeout.aborted ? new TtsError(TIMEOUT_MESSAGE, true) : new TtsError(NETWORK_MESSAGE, true);

  let response: Response;
  try {
    response = await fetch(SPEECH_URL, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        Authorization: `Bearer ${request.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'audio/pcm',
      },
      body: JSON.stringify({
        model: request.model,
        input: request.input,
        voice: request.voice,
        response_format: 'pcm',
      }),
    });
  } catch {
    throw transportFailure();
  }

  if (!response.ok) {
    discardBody(response);
    throw httpError(response.status);
  }
  if (!isPcmResponse(response.headers)) {
    discardBody(response);
    throw new TtsError(BAD_FORMAT_MESSAGE);
  }
  try {
    return await readPcm(response);
  } catch (err) {
    if (err instanceof TtsError) throw err;
    throw transportFailure();
  }
}

function httpError(status: number): TtsError {
  if (status === 401 || status === 403) {
    return new TtsError(`OpenRouter rechazó la API key (HTTP ${status}). Revísala en /settings.`);
  }
  if (status === 429) return new TtsError('OpenRouter está limitando las peticiones (HTTP 429).', true);
  if (status >= 500) return new TtsError(`OpenRouter no responde (HTTP ${status}).`, true);
  return new TtsError(`OpenRouter rechazó la petición de audio (HTTP ${status}).`);
}

function discardBody(response: Response): void {
  void response.body?.cancel().catch(() => {});
}

/** Content-Type audio/pcm con la forma esperada (24 kHz, mono si el servidor lo declara). */
function isPcmResponse(headers: Headers): boolean {
  const [type, ...params] = (headers.get('content-type') ?? '')
    .toLowerCase()
    .split(';')
    .map((part) => part.trim());
  const param = (name: string): string | undefined => {
    for (const part of params) {
      const [key, value] = part.split('=').map((text) => text.trim());
      if (key === name) return value;
    }
    return undefined;
  };
  const rate = param('rate');
  const channels = param('channels');
  return (
    type === 'audio/pcm' &&
    (rate === undefined || rate === String(SAMPLE_RATE)) &&
    (channels === undefined || channels === '1')
  );
}

async function readPcm(response: Response): Promise<Buffer> {
  const declared = response.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_PCM_BYTES)) {
    discardBody(response);
    throw new TtsError(BAD_AUDIO_MESSAGE);
  }
  if (!response.body) throw new TtsError(BAD_AUDIO_MESSAGE);

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_PCM_BYTES) throw new TtsError(BAD_AUDIO_MESSAGE);
      chunks.push(Buffer.from(value));
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  if (size === 0 || size % BYTES_PER_SAMPLE !== 0) throw new TtsError(BAD_AUDIO_MESSAGE);
  return Buffer.concat(chunks, size);
}

/** PCM s16le (little-endian, sin depender de la alineación del Buffer) → muestras. */
function pcmToSamples(pcm: Buffer): Int16Array {
  const samples = new Int16Array(pcm.length / BYTES_PER_SAMPLE);
  for (let i = 0; i < samples.length; i += 1) {
    samples[i] = pcm.readInt16LE(i * BYTES_PER_SAMPLE);
  }
  return samples;
}

function pcmSeconds(pcm: Buffer): number {
  return pcm.length / (SAMPLE_RATE * BYTES_PER_SAMPLE);
}

/** PCM s16le 24 kHz mono → MP3 48 kbps mono por ffmpeg (sin shell; PCM por stdin). */
function encodeMp3(pcm: Buffer): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const args = [
      '-loglevel', 'error',
      '-f', 's16le',
      '-ar', String(SAMPLE_RATE),
      '-ac', '1',
      '-i', 'pipe:0',
      '-b:a', MP3_BITRATE,
      '-f', 'mp3',
      'pipe:1',
    ];
    const child = spawn('ffmpeg', args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const out: Buffer[] = [];
    let stderr = '';
    let settled = false;
    const finish = (action: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      action();
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(() => reject(new TtsError('ffmpeg tardó demasiado en codificar el audio.')));
    }, FFMPEG_TIMEOUT_MS);

    child.stdout?.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf-8')).slice(-FFMPEG_STDERR_CHARS);
    });
    // ffmpeg puede terminar antes de leer todo el PCM (EPIPE); el código de salida dice el resultado.
    child.stdin?.on('error', () => {});
    child.on('error', (err: NodeJS.ErrnoException) => {
      finish(() =>
        reject(
          err.code === 'ENOENT'
            ? new TtsError('ffmpeg no está instalado')
            : new TtsError('ffmpeg no se pudo ejecutar.'),
        ),
      );
    });
    child.on('close', (code) => {
      finish(() => {
        if (code !== 0) {
          const detail = stderr.trim();
          reject(new TtsError(`ffmpeg falló al codificar el audio (código ${code ?? 'desconocido'})${detail ? `: ${detail}` : '.'}`));
          return;
        }
        const mp3 = Buffer.concat(out);
        if (mp3.length === 0) reject(new TtsError('ffmpeg no produjo audio.'));
        else resolve(mp3);
      });
    });
    child.stdin?.end(pcm);
  });
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}
