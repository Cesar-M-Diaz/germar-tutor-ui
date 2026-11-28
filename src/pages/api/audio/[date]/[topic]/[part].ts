import type { APIRoute } from 'astro';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { requestUser } from '../../../../../lib/auth/user';
import { getUserOutputDir, getAllowedAudioDir } from '../../../../../lib/config';

// Los `.ogg` del feed contienen MP3, tanto los legados de edge-tts como los del generador.
// Chrome sniffa el contenido, pero Safari/iOS puede rechazar `audio/ogg` con bytes MP3,
// así que el tipo se detecta de los primeros bytes (ver `sniffContentType`).
const FALLBACK_CONTENT_TYPE = 'audio/ogg';
/** WAV necesita 12 bytes: `RIFF` + tamaño + `WAVE`. */
const SNIFF_BYTES = 12;
/** Tope del caché de detección: el feed crece con las sesiones, no hace falta guardar todo. */
const SNIFF_CACHE_MAX = 256;
// `no-cache` (sin max-age): el navegador guarda la copia pero revalida en cada uso.
// Con max-age=86400 reutilizaba el .ogg 24 h sin preguntar; al regenerarlo (backfill
// de cues) el highlight del shadowing, que sigue al sidecar .cues.json (max-age=300),
// quedaba desincronizado. La revalidación es barata: si el ETag coincide, 304 sin cuerpo.
const CACHE_CONTROL = 'no-cache';

type RangeResult =
  | { kind: 'ok'; start: number; end: number }
  | { kind: 'unsatisfiable' }
  | { kind: 'ignore' };

/**
 * Parsea un header `Range` de un único rango `bytes=start-end`.
 * - `ok` → rango servible (end clampado al tamaño).
 * - `unsatisfiable` → 416 (start >= tamaño, start > end, o suffix 0).
 * - `ignore` → malformado o multi-rango: RFC 7233 §4.1 permite ignorarlo y
 *   responder 200 con el recurso completo (los reproductores solo envían un rango).
 */
function parseRange(header: string, size: number): RangeResult {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return { kind: 'ignore' };

  const [, startRaw, endRaw] = match;
  if (startRaw === '' && endRaw === '') return { kind: 'ignore' };

  if (startRaw === '') {
    // Suffix range: los últimos N bytes.
    const suffix = Number(endRaw);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { kind: 'ignore' };
    if (suffix >= size) return { kind: 'ok', start: 0, end: size - 1 };
    return { kind: 'ok', start: size - suffix, end: size - 1 };
  }

  const start = Number(startRaw);
  const end = endRaw === '' ? size - 1 : Math.min(Number(endRaw), size - 1);
  if (!Number.isSafeInteger(start) || start < 0 || start >= size || start > end) {
    return { kind: 'unsatisfiable' };
  }
  return { kind: 'ok', start, end };
}

function etagFor(size: number, mtimeMs: number): string {
  return `"${size.toString(16)}-${Math.floor(mtimeMs).toString(16)}"`;
}

/** Comparación débil de entity-tags (RFC 7232 §2.3.2): ignora el prefijo W/. */
function weakEtagEqual(a: string, b: string): boolean {
  const strip = (v: string) => v.trim().replace(/^W\//, '');
  return strip(a) === strip(b);
}

const ascii = (text: string): Uint8Array => Uint8Array.from(text, (ch) => ch.charCodeAt(0));

function startsWithBytes(head: Uint8Array, signature: Uint8Array, offset = 0): boolean {
  if (head.length < offset + signature.length) return false;
  return signature.every((byte, i) => head[offset + i] === byte);
}

/** Tipo MIME según la cabecera. Lo no reconocido conserva `audio/ogg` (comportamiento previo). */
function sniffContentType(head: Uint8Array): string {
  if (startsWithBytes(head, ascii('OggS'))) return 'audio/ogg';
  if (startsWithBytes(head, ascii('ID3'))) return 'audio/mpeg';
  // Frame sync MPEG: 11 bits a 1, es decir, 0xFF seguido de un byte con los 3 bits altos a 1.
  if (head.length >= 2 && head[0] === 0xff && ((head[1] ?? 0) & 0xe0) === 0xe0) return 'audio/mpeg';
  if (startsWithBytes(head, ascii('RIFF')) && startsWithBytes(head, ascii('WAVE'), 8)) return 'audio/wav';
  return FALLBACK_CONTENT_TYPE;
}

type SniffEntry = { mtimeMs: number; size: number; contentType: string };
/** Caché por ruta. Cada entrada solo vale para el mtime y el tamaño con los que se leyó. */
const sniffCache = new Map<string, SniffEntry>();

/** Lee solo la cabecera del fichero, nunca el cuerpo. */
async function sniffFile(filePath: string): Promise<string> {
  const handle = await fs.promises.open(filePath, 'r');
  try {
    const head = Buffer.alloc(SNIFF_BYTES);
    const { bytesRead } = await handle.read(head, 0, SNIFF_BYTES, 0);
    return sniffContentType(head.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
}

async function contentTypeFor(filePath: string, stat: fs.Stats): Promise<string> {
  const cached = sniffCache.get(filePath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return cached.contentType;
  }
  let contentType: string;
  try {
    contentType = await sniffFile(filePath);
  } catch {
    // Es un mejor esfuerzo: si la cabecera no se puede leer, se sirve con el tipo por
    // defecto y no se cachea, así que la siguiente petición vuelve a intentarlo.
    return FALLBACK_CONTENT_TYPE;
  }
  sniffCache.delete(filePath); // al reinsertar, la entrada pasa al final del orden de inserción
  sniffCache.set(filePath, { mtimeMs: stat.mtimeMs, size: stat.size, contentType });
  if (sniffCache.size > SNIFF_CACHE_MAX) {
    const oldest = sniffCache.keys().next();
    if (!oldest.done) sniffCache.delete(oldest.value);
  }
  return contentType;
}

function baseHeaders(size: number, mtimeMs: number, contentType: string): Headers {
  const headers = new Headers();
  headers.set('Content-Type', contentType);
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Cache-Control', CACHE_CONTROL);
  headers.set('ETag', etagFor(size, mtimeMs));
  headers.set('Last-Modified', new Date(mtimeMs).toUTCString());
  return headers;
}

export const GET: APIRoute = async ({ request, params, locals }) => {
  const { date, topic, part } = params;
  if (!date || !topic || !part) {
    return new Response('Missing params', { status: 400 });
  }

  const { userId } = requestUser(locals);
  const fileName = `${date}-${topic}-${part}.ogg`;
  const filePath = path.resolve(getUserOutputDir(userId), fileName);
  const allowedDir = getAllowedAudioDir(userId);

  if (!filePath.startsWith(allowedDir + path.sep) && filePath !== allowedDir) {
    return new Response('Forbidden', { status: 403 });
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return new Response('Not found', { status: 404 });
  }
  if (!stat.isFile()) {
    return new Response('Not found', { status: 404 });
  }

  const contentType = await contentTypeFor(filePath, stat);
  const headers = baseHeaders(stat.size, stat.mtimeMs, contentType);

  // Revalidación condicional: 304 si el cliente ya tiene esta versión.
  const ifNoneMatch = request.headers.get('if-none-match');
  if (ifNoneMatch) {
    const etags = ifNoneMatch.split(',').map((v) => v.trim());
    // RFC 7232 §3.2: `*` casa con cualquier representación actual; la
    // comparación de entity-tags debe ser débil (W/ ignorado).
    if (etags.includes('*') || etags.some((v) => weakEtagEqual(v, headers.get('ETag')!))) {
      return new Response(null, { status: 304, headers });
    }
  }

  if (stat.size === 0) {
    // RFC 7233 §2.1: un Range sobre una representación de longitud 0 se ignora.
    // Sin este guard, un suffix range (bytes=-N) producía `bytes 0--1/0` y
    // createReadStream({ start: 0, end: -1 }) lanzaba ERR_OUT_OF_RANGE.
    headers.set('Content-Length', '0');
    const stream = Readable.toWeb(fs.createReadStream(filePath)) as ReadableStream;
    return new Response(stream, { status: 200, headers });
  }

  const rangeHeader = request.headers.get('range');
  const ifRange = request.headers.get('if-range');
  if (rangeHeader && (!ifRange || weakEtagEqual(ifRange, headers.get('ETag')!))) {
    const range = parseRange(rangeHeader, stat.size);
    if (range.kind === 'unsatisfiable') {
      const h = new Headers(headers);
      h.set('Content-Range', `bytes */${stat.size}`);
      return new Response(null, { status: 416, headers: h });
    }
    if (range.kind === 'ok') {
      const { start, end } = range;
      const h = new Headers(headers);
      h.set('Content-Range', `bytes ${start}-${end}/${stat.size}`);
      h.set('Content-Length', String(end - start + 1));
      const stream = Readable.toWeb(fs.createReadStream(filePath, { start, end })) as ReadableStream;
      return new Response(stream, { status: 206, headers: h });
    }
    // kind === 'ignore': servir el recurso completo (200).
  }

  headers.set('Content-Length', String(stat.size));
  const stream = Readable.toWeb(fs.createReadStream(filePath)) as ReadableStream;
  return new Response(stream, { status: 200, headers });
};
