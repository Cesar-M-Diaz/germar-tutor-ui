import type { APIRoute } from 'astro';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { requestUser } from '../../../../../lib/auth/user';
import { getUserOutputDir, getAllowedAudioDir } from '../../../../../lib/config';

// The feed's `.ogg` files contain MP3, both the legacy edge-tts ones and the generator's.
// Chrome sniffs the content, but Safari/iOS may reject `audio/ogg` with MP3 bytes,
// so the type is detected from the first bytes (see `sniffContentType`).
const FALLBACK_CONTENT_TYPE = 'audio/ogg';
/** WAV needs 12 bytes: `RIFF` + size + `WAVE`. */
const SNIFF_BYTES = 12;
/** Cap on the detection cache: the feed grows with the sessions, so there is no need to keep everything. */
const SNIFF_CACHE_MAX = 256;
// `private, no-cache`: the feed is per user, so only that user's browser may keep a copy (`private`
// keeps shared caches out), and it revalidates on every use (no max-age).
// With max-age=86400 it reused the .ogg for 24 h without asking; when it is regenerated (backfill
// of cues) the shadowing highlight, which follows the .cues.json sidecar (max-age=300),
// went out of sync. Revalidation is cheap: if the ETag matches, it is a 304 with no body.
const CACHE_CONTROL = 'private, no-cache';

type RangeResult =
  | { kind: 'ok'; start: number; end: number }
  | { kind: 'unsatisfiable' }
  | { kind: 'ignore' };

/**
 * Parses a `Range` header with a single range `bytes=start-end`.
 * - `ok` → servable range (end clamped to the size).
 * - `unsatisfiable` → 416 (start >= size, start > end, or suffix 0).
 * - `ignore` → malformed or multi-range: RFC 7233 §4.1 allows ignoring it and
 *   responding 200 with the full resource (players only send one range).
 */
function parseRange(header: string, size: number): RangeResult {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return { kind: 'ignore' };

  const [, startRaw, endRaw] = match;
  if (startRaw === '' && endRaw === '') return { kind: 'ignore' };

  if (startRaw === '') {
    // Suffix range: the last N bytes.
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

/** Weak entity-tag comparison (RFC 7232 §2.3.2): ignores the W/ prefix. */
function weakEtagEqual(a: string, b: string): boolean {
  const strip = (v: string) => v.trim().replace(/^W\//, '');
  return strip(a) === strip(b);
}

const ascii = (text: string): Uint8Array => Uint8Array.from(text, (ch) => ch.charCodeAt(0));

function startsWithBytes(head: Uint8Array, signature: Uint8Array, offset = 0): boolean {
  if (head.length < offset + signature.length) return false;
  return signature.every((byte, i) => head[offset + i] === byte);
}

/** MIME type from the header. Anything unrecognized keeps `audio/ogg` (previous behaviour). */
function sniffContentType(head: Uint8Array): string {
  if (startsWithBytes(head, ascii('OggS'))) return 'audio/ogg';
  if (startsWithBytes(head, ascii('ID3'))) return 'audio/mpeg';
  // MPEG frame sync: 11 bits set to 1, i.e. 0xFF followed by a byte with its top 3 bits set to 1.
  if (head.length >= 2 && head[0] === 0xff && ((head[1] ?? 0) & 0xe0) === 0xe0) return 'audio/mpeg';
  if (startsWithBytes(head, ascii('RIFF')) && startsWithBytes(head, ascii('WAVE'), 8)) return 'audio/wav';
  return FALLBACK_CONTENT_TYPE;
}

type SniffEntry = { mtimeMs: number; size: number; contentType: string };
/** Per-path cache. Each entry is only valid for the mtime and size it was read with. */
const sniffCache = new Map<string, SniffEntry>();

/** Reads only the file header, never the body. */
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
    // Best effort: if the header cannot be read, it is served with the default type and
    // not cached, so the next request tries again.
    return FALLBACK_CONTENT_TYPE;
  }
  sniffCache.delete(filePath); // on reinsertion, the entry moves to the end of the insertion order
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

  // Conditional revalidation: 304 if the client already has this version.
  const ifNoneMatch = request.headers.get('if-none-match');
  if (ifNoneMatch) {
    const etags = ifNoneMatch.split(',').map((v) => v.trim());
    // RFC 7232 §3.2: `*` matches any current representation; the
    // entity-tag comparison must be weak (W/ ignored).
    if (etags.includes('*') || etags.some((v) => weakEtagEqual(v, headers.get('ETag')!))) {
      return new Response(null, { status: 304, headers });
    }
  }

  if (stat.size === 0) {
    // RFC 7233 §2.1: a Range over a zero-length representation is ignored.
    // Without this guard, a suffix range (bytes=-N) produced `bytes 0--1/0` and
    // createReadStream({ start: 0, end: -1 }) threw ERR_OUT_OF_RANGE.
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
    // kind === 'ignore': serve the full resource (200).
  }

  headers.set('Content-Length', String(stat.size));
  const stream = Readable.toWeb(fs.createReadStream(filePath)) as ReadableStream;
  return new Response(stream, { status: 200, headers });
};
