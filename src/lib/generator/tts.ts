/**
 * Audio of a part with Gemini TTS via OpenRouter (POST /api/v1/audio/speech) or directly
 * against the Gemini API of Google AI (POST /v1beta/models/<model>:generateContent).
 *
 * One request per part (natural prosody). The boundaries between sentences do not come from
 * the API: they are recovered from the audio itself (align.ts). If they do not line up, the
 * whole part is retried once (Gemini is not deterministic) and, if that fails too, it is
 * synthesized sentence by sentence with 350 ms of silence between sentences, so the cues are
 * exact by construction.
 *
 * The PCM is encoded to MP3 with ffmpeg and saved with a .ogg extension (feed contract).
 * Errors are fixed Spanish messages: they never include the API key or response bodies.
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
/**
 * Delivery direction sent with every OpenRouter request. Gemini 3.8 TTS reads `input` verbatim and
 * detects its language on its own, so a short sentence, a proper noun or an English loanword could
 * flip a part to English. OpenRouter forwards `instructions` as Gemini's `speech_metadata.style`,
 * which steers the delivery without being spoken. The whole feed audio is German.
 */
export const GERMAN_DELIVERY_STYLE =
  'Speak only German: a native German news presenter reading in standard German (Hochdeutsch), ' +
  'with German pronunciation for every sentence, including names and loanwords.';
const GOOGLE_MODELS_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
/** Gemini TTS returns PCM s16le, 24 kHz, mono (48,000 bytes per second). */
const SAMPLE_RATE = 24_000;
const BYTES_PER_SAMPLE = 2;
const MAX_PCM_BYTES = 32 * 1024 * 1024;
/** Cap on Google's JSON response (base64 adds ~33% on top of MAX_PCM_BYTES, plus the JSON wrapper). */
const MAX_GOOGLE_JSON_BYTES = 45 * 1024 * 1024;
/** Lead-in before the speech: the highlight starts a little before the sentence is heard. */
const LEAD_IN_SECONDS = 0.08;
/**
 * Fixed delay that the MP3 adds when encoded through a pipe: 576 samples from the LAME encoder +
 * 529 from the decoder = 1105 samples at 24 kHz ≈ 46 ms. Through a pipe, ffmpeg does not write the
 * LAME/Xing header with that figure, so NO browser trims it: the offset is the same in all of them
 * and is compensated here (measured: speech at 0.546 s in the MP3 vs 0.500 s in the PCM).
 */
export const MP3_DELAY_SECONDS = 1105 / 24000;
const SENTENCE_GAP_SECONDS = 0.35;
const REQUEST_TIMEOUT_MS = 120_000;
const DEFAULT_BACKOFF_MS: readonly number[] = [2_000, 5_000];
/** Waits for HTTP 429 when the provider limits RPM (e.g. Google AI Studio: 3-10 RPM). */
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

/** Error to show to the user. `retryable` marks transient failures (network, timeout, 429, 5xx). */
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

/** For tests only: maximum time per request and the waits before each retry. */
export interface SpeechTransportOptions {
  requestTimeoutMs?: number;
  backoffMs?: readonly number[];
}

export interface SynthesizePartInput {
  /** Text of the part: complete sentences (2000–2500 characters). */
  text: string;
  /** Audio destination. The .ogg extension is the feed contract; the content is MP3. */
  audioPath: string;
  /** Destination of the `.cues.json` alignment sidecar. */
  cuesPath: string;
  /** TTS provider (`openrouter` by default, for compatibility). */
  provider?: TtsProvider;
  /** User whose credentials are used (`'default'` by default). */
  userId?: string;
  model: TtsModel;
  voice: string;
  signal?: AbortSignal;
  /** One line per event; says which alignment path was used. */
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
  /** True if the caller passed an explicit backoffMs (e.g. tests); otherwise 429 uses the long waits. */
  customBackoff: boolean;
}

/** TTS provider key for the user (DB; the environment is used only for the owner). */
export function ttsApiKey(
  provider: TtsProvider = 'openrouter',
  userId: string = DEFAULT_USER_ID,
): string {
  const key = (userId === DEFAULT_USER_ID ? getProviderApiKey(provider) : getProviderApiKey(provider, userId))?.trim();
  if (!key) throw new MissingApiKeyError(provider);
  return key;
}

/** OpenRouter key (DB first, then OPENROUTER_API_KEY). Throws MissingApiKeyError if there is none. */
export function openRouterApiKey(userId: string = DEFAULT_USER_ID): string {
  return ttsApiKey('openrouter', userId);
}

/**
 * Synthesizes the audio and the cues sidecar of a part. Normal path: one request, alignment by
 * silences. If it does not line up: a retry of the whole part and, if that fails too, sentence
 * by sentence.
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

/** MP3 of a short text in a single request, without alignment (voice preview). */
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
 * True when the DP found real pauses for every boundary and the sentence durations are within
 * range (i.e. the only failure was a somewhat short pause, e.g. 0.14 s).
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

/** Picks the best aligned whole synthesis (prioritizing valid ratios and the longest minimum pause). */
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

/** Sentence by sentence with 350 ms silences: each start is the exact position in the final audio. */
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
    // The last sentence lasts until the end of the speech; the others until the next sentence.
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

/** PCM request with retries (network, timeout, 429, 5xx). 400/401/403 are not retried. */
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
  // If the time ran out, the reason is the timeout; otherwise it was a network failure.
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
        instructions: GERMAN_DELIVERY_STYLE,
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
 * Direct Gemini TTS against Google AI (POST /v1beta/models/<model>:generateContent).
 * The key travels in the `x-goog-api-key` header (never in the URL). It accepts both raw PCM
 * (`audio/l16` / `audio/pcm` 24 kHz mono) and a WAV container (`audio/wav`).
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
    // Google may return HTTP 400 with API_KEY_INVALID or HTTP 429 with retryDelay in the body.
    // A bounded snippet is inspected only to classify it; the text is never exposed or logged.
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

/** Converts the inlineData payload from Google (raw PCM or 24 kHz mono s16le WAV) to PCM s16le. */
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

/** Extracts the `data` chunk of a 24 kHz mono s16le PCM WAV; rejects other formats. */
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
    // RIFF chunks are aligned to 2 bytes.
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

/** audio/pcm or audio/l16 MIME type with the expected shape (24 kHz, mono if the server declares it). */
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

/** PCM s16le (little-endian, not depending on the Buffer's alignment) → samples. */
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

/** PCM s16le 24 kHz mono → 48 kbps mono MP3 via ffmpeg (no shell; PCM via stdin). */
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
    // ffmpeg may exit before reading all the PCM (EPIPE); the exit code tells the result.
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
