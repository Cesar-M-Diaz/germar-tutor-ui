/**
 * Audio de una parte con Gemini TTS vía OpenRouter (POST /api/v1/audio/speech) o directamente
 * contra la Gemini API de Google AI (POST /v1beta/models/<model>:generateContent).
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
import type { TtsModel, TtsProvider } from '../../types/generation';
import { isRecord } from '../api';
import { DEFAULT_USER_ID } from '../auth/user';
import { splitSentences } from '../cloze';
import { getProviderApiKey } from '../providers';
import { alignSentences, type AlignmentResult } from './align';

const OPENROUTER_SPEECH_URL = 'https://openrouter.ai/api/v1/audio/speech';
const GOOGLE_MODELS_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
/** Gemini TTS devuelve PCM s16le, 24 kHz, mono (48 000 bytes por segundo). */
const SAMPLE_RATE = 24_000;
const BYTES_PER_SAMPLE = 2;
const MAX_PCM_BYTES = 32 * 1024 * 1024;
/** Tope de respuesta JSON de Google (base64 añade ~33% sobre MAX_PCM_BYTES + envoltorio JSON). */
const MAX_GOOGLE_JSON_BYTES = 45 * 1024 * 1024;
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
/** Espera para HTTP 429 cuando el proveedor limita RPM (p. ej. Google AI Studio: 3-10 RPM). */
const RATE_LIMIT_BACKOFF_MS: readonly number[] = [15_000, 30_000, 45_000];
const MAX_RETRY_AFTER_MS = 65_000;
const MIN_USABLE_RATIO = 0.35;
const MAX_USABLE_RATIO = 2.8;
const FFMPEG_TIMEOUT_MS = 120_000;
const FFMPEG_STDERR_CHARS = 300;
const MP3_BITRATE = '48k';

const CANCELLED_MESSAGE = 'Generación cancelada';
const GOOGLE_AUTH_BODY_RE = /API_KEY_INVALID|INVALID_ARGUMENT.*API key/i;
const GOOGLE_RETRY_DELAY_RE = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i;

function providerLabel(provider: TtsProvider): string {
  return provider === 'google' ? 'Google AI' : 'OpenRouter';
}

function timeoutMessage(provider: TtsProvider): string {
  return `${providerLabel(provider)} tardó demasiado en responder.`;
}

function networkMessage(provider: TtsProvider): string {
  return `No se pudo conectar con ${providerLabel(provider)}.`;
}

function badFormatMessage(provider: TtsProvider): string {
  return `${providerLabel(provider)} devolvió un formato de audio inesperado (se esperaba PCM de 24 kHz mono).`;
}

function badAudioMessage(provider: TtsProvider): string {
  return `${providerLabel(provider)} devolvió un audio vacío, incompleto o demasiado grande.`;
}

function missingKeyMessage(provider: TtsProvider): string {
  return `Falta la API key de ${providerLabel(provider)} (configúrala en /settings)`;
}

/** Error para mostrar al usuario. `retryable` marca los fallos transitorios (red, timeout, 429, 5xx). */
export class TtsError extends Error {
  readonly retryable: boolean;
  readonly rateLimited: boolean;
  readonly retryAfterMs?: number;

  constructor(
    message: string,
    retryable = false,
    options?: { rateLimited?: boolean; retryAfterMs?: number },
  ) {
    super(message);
    this.name = 'TtsError';
    this.retryable = retryable;
    this.rateLimited = options?.rateLimited ?? false;
    this.retryAfterMs = options?.retryAfterMs;
  }
}

export class MissingApiKeyError extends TtsError {
  constructor(provider: TtsProvider = 'openrouter') {
    super(missingKeyMessage(provider));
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
  /** Proveedor de TTS (`openrouter` por defecto para compatibilidad). */
  provider?: TtsProvider;
  /** Usuario cuyas credenciales se usan (`'default'` por defecto). */
  userId?: string;
  model: TtsModel;
  voice: string;
  signal?: AbortSignal;
  /** Una línea por evento; indica qué camino de alineación se usó. */
  log?: (line: string) => void;
  transport?: SpeechTransportOptions;
}

export interface SynthesizePreviewInput {
  provider?: TtsProvider;
  userId?: string;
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
  provider: TtsProvider;
  apiKey: string;
  model: TtsModel;
  voice: string;
  input: string;
  signal?: AbortSignal;
  timeoutMs: number;
  backoffMs: readonly number[];
  /** True si el llamante pasó backoffMs explícito (p. ej. tests); si no, 429 usa esperas largas. */
  customBackoff: boolean;
}

/** Key del proveedor de TTS para el usuario (BD; entorno solo para el propietario). */
export function ttsApiKey(
  provider: TtsProvider = 'openrouter',
  userId: string = DEFAULT_USER_ID,
): string {
  const key = (userId === DEFAULT_USER_ID ? getProviderApiKey(provider) : getProviderApiKey(provider, userId))?.trim();
  if (!key) throw new MissingApiKeyError(provider);
  return key;
}

/** Key de OpenRouter (BD primero, luego OPENROUTER_API_KEY). Lanza MissingApiKeyError si no hay. */
export function openRouterApiKey(userId: string = DEFAULT_USER_ID): string {
  return ttsApiKey('openrouter', userId);
}

/**
 * Sintetiza el audio y el sidecar de cues de una parte. Camino normal: una petición, alineación
 * por silencios. Si no cuadra: reintento de la parte entera y, si tampoco, frase a frase.
 */
export async function synthesizePart(input: SynthesizePartInput): Promise<void> {
  const { text, audioPath, cuesPath, model, voice, signal } = input;
  const provider: TtsProvider = input.provider ?? 'openrouter';
  const userId = input.userId ?? DEFAULT_USER_ID;
  const log = input.log ?? (() => {});
  const sentences = splitSentences(text);
  if (sentences.length === 0) throw new TtsError('El texto de la parte está vacío.');
  throwIfCancelled(signal);

  const request = { provider, apiKey: ttsApiKey(provider, userId), model, voice, signal, ...transportOf(input.transport) };

  const whole = await synthesizeWhole(text, sentences, request);
  let audio: Synthesized = toSynthesized(whole);
  if (whole.alignment.confidence.ok) {
    log('Audio: parte alineada');
  } else {
    const firstReason = whole.alignment.confidence.reason ?? 'sin alineación';
    let retry: WholeSynthesis | null = null;
    try {
      retry = await synthesizeWhole(text, sentences, request);
    } catch (err) {
      if (err instanceof TtsError && err.rateLimited && hasUsableWholeAlignment(whole.alignment)) {
        log(`Audio: límite de peticiones en reintento; usando la primera síntesis completa (${firstReason})`);
      } else {
        throw err;
      }
    }

    if (retry) {
      if (retry.alignment.confidence.ok) {
        log(`Audio: reintento (la primera síntesis no cuadró: ${firstReason})`);
        audio = toSynthesized(retry);
      } else {
        const retryReason = retry.alignment.confidence.reason ?? 'sin alineación';
        const bestWhole = pickBetterWhole(whole, retry);
        if (provider === 'google' && hasUsableWholeAlignment(bestWhole.alignment)) {
          log(
            `Audio: parte alineada con pausa breve (${bestWhole.alignment.confidence.minChosenGap.toFixed(2)} s; se evita frase a frase en Google AI para cuidar el límite de peticiones)`,
          );
          audio = toSynthesized(bestWhole);
        } else {
          log(`Audio: frase a frase (la síntesis completa no cuadró ni en el reintento: ${retryReason})`);
          try {
            audio = await synthesizeEachSentence(sentences, request);
          } catch (err) {
            if (err instanceof TtsError && err.rateLimited && bestWhole.alignment.starts.length === sentences.length) {
              log(`Audio: límite de peticiones en frase a frase; usando la mejor síntesis completa (${retryReason})`);
              audio = toSynthesized(bestWhole);
            } else {
              throw err;
            }
          }
        }
      }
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
  const provider: TtsProvider = input.provider ?? 'openrouter';
  const userId = input.userId ?? DEFAULT_USER_ID;
  const pcm = await requestPcm({
    provider,
    apiKey: ttsApiKey(provider, userId),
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

interface WholeSynthesis {
  pcm: Buffer;
  alignment: AlignmentResult;
}

function toSynthesized(whole: WholeSynthesis): Synthesized {
  return { pcm: whole.pcm, starts: whole.alignment.starts, speechEnd: whole.alignment.speechEnd };
}

/**
 * True cuando la DP encontró pausas reales para cada frontera y las duraciones de las frases
 * están dentro de rango (es decir, el único fallo fue una pausa algo corta, p. ej. 0,14 s).
 */
function hasUsableWholeAlignment(alignment: AlignmentResult): boolean {
  const { minChosenGap, minDurationRatio, maxDurationRatio } = alignment.confidence;
  return (
    Number.isFinite(minChosenGap) &&
    minChosenGap > 0 &&
    Number.isFinite(minDurationRatio) &&
    Number.isFinite(maxDurationRatio) &&
    minDurationRatio >= MIN_USABLE_RATIO &&
    maxDurationRatio <= MAX_USABLE_RATIO
  );
}

/** Elige la síntesis completa mejor alineada (priorizando ratios válidos y mayor pausa mínima). */
function pickBetterWhole(first: WholeSynthesis, second: WholeSynthesis): WholeSynthesis {
  const firstUsable = hasUsableWholeAlignment(first.alignment);
  const secondUsable = hasUsableWholeAlignment(second.alignment);
  if (firstUsable !== secondUsable) return secondUsable ? second : first;
  const firstGap = Number.isFinite(first.alignment.confidence.minChosenGap)
    ? first.alignment.confidence.minChosenGap
    : -1;
  const secondGap = Number.isFinite(second.alignment.confidence.minChosenGap)
    ? second.alignment.confidence.minChosenGap
    : -1;
  return secondGap > firstGap ? second : first;
}

async function synthesizeWhole(
  text: string,
  sentences: readonly string[],
  request: Omit<SpeechRequest, 'input'>,
): Promise<WholeSynthesis> {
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

function transportOf(options?: SpeechTransportOptions): Pick<SpeechRequest, 'timeoutMs' | 'backoffMs' | 'customBackoff'> {
  return {
    timeoutMs: options?.requestTimeoutMs ?? REQUEST_TIMEOUT_MS,
    backoffMs: options?.backoffMs ?? DEFAULT_BACKOFF_MS,
    customBackoff: options?.backoffMs !== undefined,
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
      if (!(err instanceof TtsError) || !err.retryable) throw err;
      const schedule =
        err.rateLimited && !request.customBackoff ? RATE_LIMIT_BACKOFF_MS : request.backoffMs;
      if (attempt >= schedule.length) throw err;
      const waitMs =
        err.rateLimited && !request.customBackoff && err.retryAfterMs !== undefined
          ? Math.max(schedule[attempt], err.retryAfterMs)
          : schedule[attempt];
      await sleep(waitMs, request.signal);
    }
  }
}

async function requestPcmOnce(request: SpeechRequest): Promise<Buffer> {
  if (request.provider === 'google') return requestGooglePcmOnce(request);
  return requestOpenRouterPcmOnce(request);
}

async function requestOpenRouterPcmOnce(request: SpeechRequest): Promise<Buffer> {
  const timeout = AbortSignal.timeout(request.timeoutMs);
  const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
  // Si el tiempo se agotó, el motivo es el timeout; si no, fue un fallo de red.
  const transportFailure = (): TtsError =>
    timeout.aborted ? new TtsError(timeoutMessage('openrouter'), true) : new TtsError(networkMessage('openrouter'), true);

  let response: Response;
  try {
    response = await fetch(OPENROUTER_SPEECH_URL, {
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
    const retryAfterMs = response.status === 429 ? parseRetryAfterHeader(response.headers.get('retry-after')) : undefined;
    discardBody(response);
    throw httpError('openrouter', response.status, retryAfterMs);
  }
  if (!isPcmMime(response.headers.get('content-type') ?? '')) {
    discardBody(response);
    throw new TtsError(badFormatMessage('openrouter'));
  }
  try {
    return await readPcm(response, 'openrouter');
  } catch (err) {
    if (err instanceof TtsError) throw err;
    throw transportFailure();
  }
}

/**
 * Gemini TTS directo contra Google AI (POST /v1beta/models/<model>:generateContent).
 * La key viaja en cabecera `x-goog-api-key` (nunca en la URL). Acepta tanto PCM crudo
 * (`audio/l16` / `audio/pcm` 24 kHz mono) como contenedor WAV (`audio/wav`).
 */
async function requestGooglePcmOnce(request: SpeechRequest): Promise<Buffer> {
  const timeout = AbortSignal.timeout(request.timeoutMs);
  const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
  const transportFailure = (): TtsError =>
    timeout.aborted ? new TtsError(timeoutMessage('google'), true) : new TtsError(networkMessage('google'), true);

  const googleModel = request.model.replace(/^google\//, '');
  const url = `${GOOGLE_MODELS_BASE_URL}/${encodeURIComponent(googleModel)}:generateContent`;

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        'x-goog-api-key': request.apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: request.input }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: request.voice,
              },
            },
          },
        },
      }),
    });
  } catch {
    throw transportFailure();
  }

  if (!response.ok) {
    // Google puede devolver HTTP 400 con API_KEY_INVALID o HTTP 429 con retryDelay en el cuerpo.
    // Se inspecciona un fragmento acotado solo para clasificarlo; nunca se expone ni se registra el texto.
    const shouldInspect = response.status === 400 || response.status === 429;
    const sample = shouldInspect ? await readTextSnippet(response, 2048) : '';
    if (!shouldInspect) discardBody(response);
    if (response.status === 400 && GOOGLE_AUTH_BODY_RE.test(sample)) {
      throw httpError('google', 401);
    }
    const retryAfterMs =
      response.status === 429
        ? parseRetryAfterHeader(response.headers.get('retry-after')) ?? parseGoogleRetryDelay(sample)
        : undefined;
    throw httpError('google', response.status, retryAfterMs);
  }

  let body: unknown;
  try {
    const raw = await readBoundedBytes(response, MAX_GOOGLE_JSON_BYTES, 'google');
    body = JSON.parse(raw.toString('utf-8')) as unknown;
  } catch (err) {
    if (err instanceof TtsError) throw err;
    throw new TtsError(badFormatMessage('google'));
  }

  const audioPart = extractGoogleInlineAudio(body);
  if (!audioPart) throw new TtsError(badAudioMessage('google'));

  const bytes = Buffer.from(audioPart.data, 'base64');
  if (bytes.length === 0) throw new TtsError(badAudioMessage('google'));

  const pcm = decodeGoogleAudioToPcm(bytes, audioPart.mimeType);
  if (pcm.length === 0 || pcm.length > MAX_PCM_BYTES || pcm.length % BYTES_PER_SAMPLE !== 0) {
    throw new TtsError(badAudioMessage('google'));
  }
  return pcm;
}

function extractGoogleInlineAudio(body: unknown): { mimeType: string; data: string } | null {
  if (!isRecord(body) || !Array.isArray(body.candidates)) return null;
  for (const candidate of body.candidates) {
    if (!isRecord(candidate) || !isRecord(candidate.content) || !Array.isArray(candidate.content.parts)) continue;
    for (const part of candidate.content.parts) {
      if (!isRecord(part) || !isRecord(part.inlineData)) continue;
      const { mimeType, data } = part.inlineData;
      if (typeof mimeType === 'string' && typeof data === 'string' && data.length > 0) {
        return { mimeType, data };
      }
    }
  }
  return null;
}

/** Convierte la carga inlineData de Google (PCM crudo o WAV 24 kHz mono s16le) a PCM s16le. */
function decodeGoogleAudioToPcm(bytes: Buffer, mimeType: string): Buffer {
  const baseType = mimeType.toLowerCase().split(';')[0].trim();
  const isWavHeader =
    bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WAVE';

  if (baseType === 'audio/wav' || baseType === 'audio/x-wav' || isWavHeader) {
    return extractWavPcm(bytes);
  }
  if (isPcmMime(mimeType)) {
    return bytes;
  }
  throw new TtsError(badFormatMessage('google'));
}

/** Extrae el chunk `data` de un WAV PCM s16le 24 kHz mono; rechaza otros formatos. */
function extractWavPcm(wav: Buffer): Buffer {
  if (
    wav.length < 44 ||
    wav.subarray(0, 4).toString('ascii') !== 'RIFF' ||
    wav.subarray(8, 12).toString('ascii') !== 'WAVE'
  ) {
    throw new TtsError(badFormatMessage('google'));
  }

  let offset = 12;
  let fmtOk = false;
  let pcm: Buffer | null = null;

  while (offset + 8 <= wav.length) {
    const id = wav.subarray(offset, offset + 4).toString('ascii');
    const size = wav.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = Math.min(wav.length, dataStart + size);
    if (id === 'fmt ' && size >= 16 && dataStart + 16 <= wav.length) {
      const audioFormat = wav.readUInt16LE(dataStart);
      const channels = wav.readUInt16LE(dataStart + 2);
      const sampleRate = wav.readUInt32LE(dataStart + 4);
      const bitsPerSample = wav.readUInt16LE(dataStart + 14);
      if (audioFormat !== 1 || channels !== 1 || sampleRate !== SAMPLE_RATE || bitsPerSample !== 16) {
        throw new TtsError(badFormatMessage('google'));
      }
      fmtOk = true;
    } else if (id === 'data') {
      pcm = wav.subarray(dataStart, dataEnd);
    }
    // Los chunks RIFF se alinean a 2 bytes.
    offset = dataStart + size + (size % 2);
  }

  if (!fmtOk || !pcm) throw new TtsError(badFormatMessage('google'));
  return pcm;
}

function parseRetryAfterHeader(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const seconds = Number(raw.trim());
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
  return Math.min(MAX_RETRY_AFTER_MS, Math.ceil(seconds * 1000) + 1000);
}

function parseGoogleRetryDelay(sample: string): number | undefined {
  const match = GOOGLE_RETRY_DELAY_RE.exec(sample);
  if (!match) return undefined;
  const seconds = Number(match[1]);
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
  return Math.min(MAX_RETRY_AFTER_MS, Math.ceil(seconds * 1000) + 1000);
}

function httpError(provider: TtsProvider, status: number, retryAfterMs?: number): TtsError {
  const label = providerLabel(provider);
  if (status === 401 || status === 403) {
    return new TtsError(`${label} rechazó la API key (HTTP ${status}). Revísala en /settings.`);
  }
  if (status === 429) {
    return new TtsError(`${label} está limitando las peticiones (HTTP 429).`, true, {
      rateLimited: true,
      retryAfterMs,
    });
  }
  if (status >= 500) return new TtsError(`${label} no responde (HTTP ${status}).`, true);
  return new TtsError(`${label} rechazó la petición de audio (HTTP ${status}).`);
}

function discardBody(response: Response): void {
  void response.body?.cancel().catch(() => {});
}

async function readTextSnippet(response: Response, maxBytes: number): Promise<string> {
  if (!response.body || response.body.locked) return '';
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    while (size < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      const slice = value.subarray(0, maxBytes - size);
      chunks.push(Buffer.from(slice));
      size += slice.byteLength;
    }
  } catch {
    return '';
  } finally {
    void reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks, size).toString('utf-8');
}

/** MIME audio/pcm o audio/l16 con la forma esperada (24 kHz, mono si el servidor lo declara). */
function isPcmMime(contentType: string): boolean {
  const [type, ...params] = contentType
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
    (type === 'audio/pcm' || type === 'audio/l16') &&
    (rate === undefined || rate === String(SAMPLE_RATE)) &&
    (channels === undefined || channels === '1')
  );
}

async function readBoundedBytes(response: Response, maxBytes: number, provider: TtsProvider): Promise<Buffer> {
  const declared = response.headers.get('content-length');
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) {
    discardBody(response);
    throw new TtsError(badAudioMessage(provider));
  }
  if (!response.body) throw new TtsError(badAudioMessage(provider));

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new TtsError(badAudioMessage(provider));
      chunks.push(Buffer.from(value));
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks, size);
}

async function readPcm(response: Response, provider: TtsProvider): Promise<Buffer> {
  const pcm = await readBoundedBytes(response, MAX_PCM_BYTES, provider);
  if (pcm.length === 0 || pcm.length % BYTES_PER_SAMPLE !== 0) throw new TtsError(badAudioMessage(provider));
  return pcm;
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
