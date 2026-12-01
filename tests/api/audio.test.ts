import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { GET } from '../../src/pages/api/audio/[date]/[topic]/[part]';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/output');
/** Isolated feed (not scanned by scanSessions) for the empty-file case. */
const EMPTY_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/empty-output');
const AUDIO_FILE = path.join(FIXTURE_DIR, '2026-06-12-llm-hardware-part1.ogg');
const AUDIO_SIZE = fs.statSync(AUDIO_FILE).size;
const ETAG = `"${AUDIO_SIZE.toString(16)}-${Math.floor(fs.statSync(AUDIO_FILE).mtimeMs).toString(16)}"`;

async function getAudio(headers: Record<string, string> = {}, params: Record<string, string> = { date: '2026-06-12', topic: 'llm-hardware', part: 'part1' }) {
  process.env.FEED_OUTPUT_DIR = FIXTURE_DIR;
  try {
    return await GET({
      request: new Request('http://localhost/api/audio/2026-06-12/llm-hardware/part1', { headers }),
      params,
    } as any);
  } finally {
    delete process.env.FEED_OUTPUT_DIR;
  }
}

describe('GET /api/audio/[date]/[topic]/[part]', () => {
  it('returns audio file for valid request', async () => {
    const response = await getAudio();
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('audio/ogg');
    expect(Number(response.headers.get('Content-Length'))).toBe(AUDIO_SIZE);
    expect(response.headers.get('Accept-Ranges')).toBe('bytes');
    expect(response.headers.get('ETag')).toBe(ETAG);
    expect(response.headers.get('Cache-Control')).toBe('private, no-cache');
    const body = new Uint8Array(await response.arrayBuffer());
    expect(body.length).toBe(AUDIO_SIZE);
  });

  it('marks the audio private so that shared caches never store a user feed', async () => {
    const response = await getAudio();
    expect(response.headers.get('Cache-Control')).toContain('private');
    await response.arrayBuffer();
  });

  it('returns 304 when the client has the current ETag', async () => {
    const response = await getAudio({ 'If-None-Match': ETAG });
    expect(response.status).toBe(304);
    expect(await response.text()).toBe('');
  });

  it('revalidates on every use: private, no-cache, and a matching If-None-Match still gets a 304', async () => {
    const full = await getAudio();
    expect(full.status).toBe(200);
    expect(full.headers.get('Cache-Control')).toBe('private, no-cache');
    await full.arrayBuffer();

    const revalidated = await getAudio({ 'If-None-Match': ETAG });
    expect(revalidated.status).toBe(304);
    expect(revalidated.headers.get('Cache-Control')).toBe('private, no-cache');
    expect(await revalidated.text()).toBe('');
  });

  it('returns 304 for If-None-Match: *', async () => {
    const response = await getAudio({ 'If-None-Match': '*' });
    expect(response.status).toBe(304);
    expect(await response.text()).toBe('');
  });

  it('returns 304 for a weak If-None-Match ETag (RFC 7232 weak comparison)', async () => {
    const response = await getAudio({ 'If-None-Match': `W/${ETAG}` });
    expect(response.status).toBe(304);
  });

  it('applies the Range when If-Range matches the current ETag', async () => {
    const response = await getAudio({ 'If-Range': ETAG, Range: 'bytes=0-9' });
    expect(response.status).toBe(206);
    expect(response.headers.get('Content-Range')).toBe(`bytes 0-9/${AUDIO_SIZE}`);
    expect(Number(response.headers.get('Content-Length'))).toBe(10);
  });

  it('applies the Range when If-Range matches weakly (W/ prefix)', async () => {
    const response = await getAudio({ 'If-Range': `W/${ETAG}`, Range: 'bytes=0-9' });
    expect(response.status).toBe(206);
    expect(response.headers.get('Content-Range')).toBe(`bytes 0-9/${AUDIO_SIZE}`);
  });

  it('ignores the Range and serves the full file when If-Range does not match (RFC 7233 §3.2)', async () => {
    const response = await getAudio({ 'If-Range': '"old-etag-0"', Range: 'bytes=0-9' });
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Range')).toBeNull();
    expect(Number(response.headers.get('Content-Length'))).toBe(AUDIO_SIZE);
    const body = new Uint8Array(await response.arrayBuffer());
    expect(body.length).toBe(AUDIO_SIZE);
  });

  it('returns 206 with the requested byte range', async () => {
    const response = await getAudio({ Range: 'bytes=0-9' });
    expect(response.status).toBe(206);
    expect(response.headers.get('Content-Range')).toBe(`bytes 0-9/${AUDIO_SIZE}`);
    expect(Number(response.headers.get('Content-Length'))).toBe(10);
    const body = new Uint8Array(await response.arrayBuffer());
    expect(body.length).toBe(10);
  });

  it('clamps an open-ended range to the file size', async () => {
    const response = await getAudio({ Range: 'bytes=5-' });
    expect(response.status).toBe(206);
    expect(response.headers.get('Content-Range')).toBe(`bytes 5-${AUDIO_SIZE - 1}/${AUDIO_SIZE}`);
    expect(Number(response.headers.get('Content-Length'))).toBe(AUDIO_SIZE - 5);
  });

  it('serves the whole file for a suffix range longer than the file', async () => {
    const response = await getAudio({ Range: 'bytes=-100' });
    expect(response.status).toBe(206);
    expect(response.headers.get('Content-Range')).toBe(`bytes 0-${AUDIO_SIZE - 1}/${AUDIO_SIZE}`);
    const body = new Uint8Array(await response.arrayBuffer());
    expect(body.length).toBe(AUDIO_SIZE);
  });

  it('returns 416 for an unsatisfiable range', async () => {
    const response = await getAudio({ Range: `bytes=${AUDIO_SIZE}-` });
    expect(response.status).toBe(416);
    expect(response.headers.get('Content-Range')).toBe(`bytes */${AUDIO_SIZE}`);
  });

  it('serves a full 200 (no crash, no malformed Content-Range) for a Range on an empty file', async () => {
    process.env.FEED_OUTPUT_DIR = EMPTY_DIR;
    try {
      for (const range of ['bytes=-5', 'bytes=0-', 'bytes=0-0']) {
        const response = await GET({
          request: new Request('http://localhost/api/audio/2026-06-12/llm-hardware/empty', {
            headers: { Range: range },
          }),
          params: { date: '2026-06-12', topic: 'llm-hardware', part: 'empty' },
        } as any);
        expect(response.status, range).toBe(200);
        expect(response.headers.get('Content-Range'), range).toBeNull();
        expect(Number(response.headers.get('Content-Length')), range).toBe(0);
        expect(new Uint8Array(await response.arrayBuffer()).length, range).toBe(0);
      }
    } finally {
      delete process.env.FEED_OUTPUT_DIR;
    }
  });

  it('serves the full file for a malformed or multi-range header', async () => {
    for (const range of ['chunks=0-10', 'bytes=0-1,3-4', 'bytes=abc']) {
      const response = await getAudio({ Range: range });
      expect(response.status, range).toBe(200);
      expect(Number(response.headers.get('Content-Length'))).toBe(AUDIO_SIZE);
    }
  });

  it('returns 404 for missing audio file', async () => {
    const response = await getAudio({}, { date: '2026-06-12', topic: 'llm-hardware', part: 'part99' });
    expect(response.status).toBe(404);
  });

  it('treats traversal-looking params as literal filename (404, no escape)', async () => {
    // `..` in params becomes part of the file name (..-..-part1.ogg), which
    // stays inside the feed dir and simply does not exist. Astro prevents a `/`
    // from reaching the param via routing.
    const response = await getAudio({}, { date: '..', topic: '..', part: 'part1' });
    expect(response.status).toBe(404);
  });

  it('returns 403 when a param escapes the allowed dir', async () => {
    // Exercises the guard directly: if a `/` reached the param (for example
    // in a deployment with different routing), path.resolve would leave the feed dir.
    // The `date-` prefix turns the first `..` into a literal segment, and the
    // suffix `-part1.ogg` absorbs the last one, so four `..` in a row are needed
    // for path.resolve to escape the dir.
    const response = await getAudio({}, { date: '2026-06-12', topic: '../../../../', part: 'part1' });
    expect(response.status).toBe(403);
  });

  it('returns 400 for missing params', async () => {
    const response = await GET({
      request: new Request('http://localhost/api/audio///'),
      params: {},
    } as any);
    expect(response.status).toBe(400);
  });
});

describe('GET /api/audio: content type based on the actual bytes', () => {
  // All cases measure the same and share padding, so only the header changes.
  const SIZE = 2004;
  const DATE = '2026-06-13';
  const TOPIC = 'sniff';
  let dir: string;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-sniff-'));
  });
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const padded = (head: string | number[]): Buffer => {
    const bytes = typeof head === 'string' ? Buffer.from(head, 'latin1') : Buffer.from(head);
    return Buffer.concat([bytes, Buffer.alloc(SIZE - bytes.length, 7)]);
  };

  const wav = (): Buffer => {
    const riffSize = Buffer.alloc(4);
    riffSize.writeUInt32LE(SIZE - 8, 0);
    return Buffer.concat([Buffer.from('RIFF'), riffSize, Buffer.from('WAVE'), Buffer.alloc(SIZE - 12, 7)]);
  };

  function writePart(part: string, bytes: Buffer, mtime = new Date('2026-06-13T10:00:00Z')): string {
    const file = path.join(dir, `${DATE}-${TOPIC}-${part}.ogg`);
    fs.writeFileSync(file, bytes);
    fs.utimesSync(file, mtime, mtime);
    return file;
  }

  async function fetchPart(part: string, headers: Record<string, string> = {}) {
    process.env.FEED_OUTPUT_DIR = dir;
    try {
      return await GET({
        request: new Request(`http://localhost/api/audio/${DATE}/${TOPIC}/${part}`, { headers }),
        params: { date: DATE, topic: TOPIC, part },
      } as any);
    } finally {
      delete process.env.FEED_OUTPUT_DIR;
    }
  }

  /** Returns only the Content-Type and discards the body so no streams are left open. */
  async function typeOf(part: string): Promise<string | null> {
    const response = await fetchPart(part);
    await response.body?.cancel();
    return response.headers.get('Content-Type');
  }

  const cases = [
    { name: 'MP3 con etiqueta ID3', part: 'id3', bytes: padded('ID3'), type: 'audio/mpeg' },
    { name: 'MP3 solo con frame sync MPEG', part: 'frame', bytes: padded([0xff, 0xfb, 0x90, 0x64]), type: 'audio/mpeg' },
    { name: 'Ogg (OggS)', part: 'ogg', bytes: padded('OggS'), type: 'audio/ogg' },
    { name: 'WAV (RIFF....WAVE)', part: 'wav', bytes: wav(), type: 'audio/wav' },
    { name: 'bytes desconocidos', part: 'unknown', bytes: padded('not audio'), type: 'audio/ogg' },
    { name: 'RIFF que no es WAVE', part: 'avi', bytes: padded('RIFF....AVI '), type: 'audio/ogg' },
    { name: 'FF sin byte de frame sync', part: 'ff00', bytes: padded([0xff, 0x00]), type: 'audio/ogg' },
    { name: 'fichero más corto que cualquier firma', part: 'tiny', bytes: Buffer.from('ID'), type: 'audio/ogg' },
  ];

  it.each(cases)('serves $name as $type', async ({ part, bytes, type }) => {
    writePart(part, bytes);
    const response = await fetchPart(part);
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe(type);
    expect(Number(response.headers.get('Content-Length'))).toBe(bytes.length);
    expect(Buffer.from(await response.arrayBuffer()).equals(bytes)).toBe(true);
  });

  it('keeps Range working for sniffed MP3: 206 with the detected Content-Type', async () => {
    writePart('range', padded('ID3'));
    const response = await fetchPart('range', { Range: 'bytes=0-9' });
    expect(response.status).toBe(206);
    expect(response.headers.get('Content-Type')).toBe('audio/mpeg');
    expect(response.headers.get('Content-Range')).toBe(`bytes 0-9/${SIZE}`);
    expect(Number(response.headers.get('Content-Length'))).toBe(10);
    expect((await response.arrayBuffer()).byteLength).toBe(10);
  });

  it('keeps ETag and 304 working for sniffed files', async () => {
    writePart('etag', wav());
    const full = await fetchPart('etag');
    const etag = full.headers.get('ETag') ?? '';
    await full.arrayBuffer();
    expect(etag).not.toBe('');
    const revalidated = await fetchPart('etag', { 'If-None-Match': etag });
    expect(revalidated.status).toBe(304);
    expect(await revalidated.text()).toBe('');
  });

  it('reads the header once per (path, mtime, size): range requests reuse the cached type', async () => {
    writePart('cached', padded('ID3'));
    const open = vi.spyOn(fs.promises, 'open');
    try {
      for (const range of ['bytes=0-9', 'bytes=10-19', 'bytes=20-29']) {
        const response = await fetchPart('cached', { Range: range });
        expect(response.headers.get('Content-Type')).toBe('audio/mpeg');
        await response.body?.cancel();
      }
      const sniffs = open.mock.calls.filter(([file]) => String(file).endsWith(`${DATE}-${TOPIC}-cached.ogg`));
      expect(sniffs).toHaveLength(1);
    } finally {
      open.mockRestore();
    }
  });

  it('sniffs again when the file changes: new mtime (same size) or new size (same mtime)', async () => {
    const file = writePart('swap', padded('ID3'), new Date('2026-06-13T10:00:00Z'));
    expect(await typeOf('swap')).toBe('audio/mpeg');

    fs.writeFileSync(file, padded('OggS'));
    const later = new Date('2026-06-13T10:05:00Z');
    fs.utimesSync(file, later, later);
    expect(await typeOf('swap')).toBe('audio/ogg');

    fs.writeFileSync(file, Buffer.concat([padded('ID3'), Buffer.from('extra')]));
    fs.utimesSync(file, later, later);
    expect(await typeOf('swap')).toBe('audio/mpeg');
  });
});
