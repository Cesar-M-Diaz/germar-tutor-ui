import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { APIRoute } from 'astro';
import { isRecord, jsonError, methodNotAllowed } from '../../../lib/api';
import { getDataDir } from '../../../lib/config';
import { MissingApiKeyError, TtsError, synthesizePreview } from '../../../lib/generator/tts';
import {
  GEMINI_TTS_VOICES,
  TTS_MODELS,
  TTS_PROVIDERS,
  type TtsModel,
  type TtsProvider,
} from '../../../types/generation';

/** Frase fija: la vista previa cuesta lo mismo siempre y se cachea en disco. */
const PREVIEW_TEXT = 'Hallo! So klingt diese Stimme. Viel Spaß beim Deutschlernen.';
const CACHE_CONTROL = 'private, max-age=86400';

type JsonBody = { ok: true; body: Record<string, unknown> } | { ok: false; response: Response };

/** Cuerpo JSON: 415 sin Content-Type application/json, 400 si no es un objeto. */
async function readJsonObject(request: Request): Promise<JsonBody> {
  const mediaType = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') {
    return { ok: false, response: jsonError(415, 'Content-Type must be application/json') };
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return { ok: false, response: jsonError(400, 'Invalid JSON') };
  }
  if (!isRecord(body)) {
    return { ok: false, response: jsonError(400, 'Body must be a JSON object') };
  }
  return { ok: true, body };
}

function isTtsProvider(value: unknown): value is TtsProvider {
  return typeof value === 'string' && (TTS_PROVIDERS as readonly string[]).includes(value);
}

function parseProvider(value: unknown): TtsProvider | null {
  if (value === null || value === undefined || value === '') return 'openrouter';
  return isTtsProvider(value) ? value : null;
}

function isTtsModel(value: unknown): value is TtsModel {
  return typeof value === 'string' && (TTS_MODELS as readonly string[]).includes(value);
}

function isVoice(value: unknown): value is string {
  return typeof value === 'string' && (GEMINI_TTS_VOICES as readonly string[]).includes(value);
}

/** DATA_DIR/voice-previews/[google-]<modelo con «/» → «-»>-<voz>.mp3 */
function cacheFile(provider: TtsProvider, model: TtsModel, voice: string): string {
  const prefix = provider === 'google' ? 'google-' : '';
  return path.join(getDataDir(), 'voice-previews', `${prefix}${model.replace(/\//g, '-')}-${voice}.mp3`);
}

function readCache(file: string): Buffer | null {
  try {
    return fs.readFileSync(file);
  } catch {
    return null;
  }
}

/** Escritura atómica: un lector nunca ve un MP3 a medio escribir. Un fallo no impide responder. */
function writeCache(file: string, mp3: Buffer): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${randomUUID()}.tmp`;
    fs.writeFileSync(temp, mp3);
    fs.renameSync(temp, file);
  } catch (err) {
    console.error('[generation] no se pudo guardar la vista previa en caché:', err);
  }
}

function audioResponse(mp3: Buffer): Response {
  return new Response(new Uint8Array(mp3), {
    status: 200,
    headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': CACHE_CONTROL },
  });
}

/** Respuesta de audio para un proveedor/modelo/voz ya validados: caché de disco o síntesis (y se cachea). */
async function previewResponse(
  provider: TtsProvider,
  model: TtsModel,
  voice: string,
  signal: AbortSignal,
): Promise<Response> {
  const file = cacheFile(provider, model, voice);
  const cached = readCache(file);
  if (cached) return audioResponse(cached);

  try {
    const mp3 = await synthesizePreview({ provider, model, voice, text: PREVIEW_TEXT, signal });
    writeCache(file, mp3);
    return audioResponse(mp3);
  } catch (err) {
    if (err instanceof MissingApiKeyError) return jsonError(503, err.message);
    if (err instanceof TtsError) return jsonError(502, `No se pudo generar la vista previa: ${err.message}`);
    console.error('[generation] /api/generation/voice-preview error:', err);
    return jsonError(500, 'Internal error');
  }
}

/**
 * GET /api/generation/voice-preview?model=…&voice=…[&provider=…] → audio/mpeg de la frase de prueba.
 * Lo usa directamente un <audio src> creado en el gesto del clic: así iOS Safari permite
 * reproducirlo y la CSP (media-src 'self') lo acepta, cosa que no pasa con una URL blob:.
 * Es seguro como GET: la cookie de sesión es SameSite=Lax (no viaja en <audio>/<img> de
 * otros sitios) y las combinaciones posibles son finitas, cada una cacheada tras la primera.
 */
export const GET: APIRoute = async ({ url, request }) => {
  const provider = parseProvider(url.searchParams.get('provider'));
  const model = url.searchParams.get('model');
  const voice = url.searchParams.get('voice');
  if (!provider) return jsonError(400, 'Proveedor de voz no válido');
  if (!isTtsModel(model)) return jsonError(400, 'Modelo de voz no válido');
  if (!isVoice(voice)) return jsonError(400, 'Voz no válida');
  return previewResponse(provider, model, voice, request.signal);
};

/**
 * POST /api/generation/voice-preview {provider?, model, voice} → audio/mpeg de la frase de prueba.
 * La primera vez llama al proveedor elegido; después sale del caché de disco.
 */
export const POST: APIRoute = async ({ request }) => {
  const parsed = await readJsonObject(request);
  if (!parsed.ok) return parsed.response;

  const { provider: rawProvider, model, voice } = parsed.body;
  const provider = parseProvider(rawProvider);
  if (!provider) return jsonError(400, 'Proveedor de voz no válido');
  if (!isTtsModel(model)) return jsonError(400, 'Modelo de voz no válido');
  if (!isVoice(voice)) return jsonError(400, 'Voz no válida');
  return previewResponse(provider, model, voice, request.signal);
};

export const ALL: APIRoute = () => methodNotAllowed(['GET', 'POST']);
