import { describe, it, expect } from 'vitest';
import { GET } from '../../src/pages/api/audio/[date]/[topic]/[part]';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/output');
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
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=86400');
    const body = new Uint8Array(await response.arrayBuffer());
    expect(body.length).toBe(AUDIO_SIZE);
  });

  it('returns 304 when the client has the current ETag', async () => {
    const response = await getAudio({ 'If-None-Match': ETAG });
    expect(response.status).toBe(304);
    expect(await response.text()).toBe('');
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
    // `..` en params se convierte en parte del nombre (..-..-part1.ogg), que
    // queda dentro del feed dir y simplemente no existe. Astro evita que un `/`
    // llegue al param vía routing.
    const response = await getAudio({}, { date: '..', topic: '..', part: 'part1' });
    expect(response.status).toBe(404);
  });

  it('returns 403 when a param escapes the allowed dir', async () => {
    // Ejercita la guarda directamente: si un `/` llegara al param (por ejemplo
    // en un despliegue con routing distinto), path.resolve saldría del feed dir.
    // El prefijo `date-` convierte el primer `..` en segmento literal y el
    // sufijo `-part1.ogg` absorbe el último, así que hacen falta cuatro `..`
    // consecutivos para que path.resolve escape del dir.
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
