import type { APIRoute } from 'astro';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { getOutputDir, getAllowedAudioDir } from '../../../../../lib/config';

const CONTENT_TYPE = 'audio/ogg';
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

function baseHeaders(size: number, mtimeMs: number): Headers {
  const headers = new Headers();
  headers.set('Content-Type', CONTENT_TYPE);
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Cache-Control', CACHE_CONTROL);
  headers.set('ETag', etagFor(size, mtimeMs));
  headers.set('Last-Modified', new Date(mtimeMs).toUTCString());
  return headers;
}

export const GET: APIRoute = async ({ request, params }) => {
  const { date, topic, part } = params;
  if (!date || !topic || !part) {
    return new Response('Missing params', { status: 400 });
  }

  const fileName = `${date}-${topic}-${part}.ogg`;
  const filePath = path.resolve(getOutputDir(), fileName);
  const allowedDir = getAllowedAudioDir();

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

  const headers = baseHeaders(stat.size, stat.mtimeMs);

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
