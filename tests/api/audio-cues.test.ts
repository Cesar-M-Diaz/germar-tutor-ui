import { describe, it, expect } from 'vitest';
import { GET } from '../../src/pages/api/audio/[date]/[topic]/[part]/cues';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/output');

describe('GET /api/audio/[date]/[topic]/[part]/cues', () => {
  it('returns the cues JSON when the sidecar exists', async () => {
    process.env.FEED_OUTPUT_DIR = FIXTURE_DIR;
    const response = await GET({
      request: new Request('http://localhost/api/audio/2026-06-12/llm-hardware/part1/cues'),
      params: { date: '2026-06-12', topic: 'llm-hardware', part: 'part1' },
    } as any);
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toContain('application/json');
    const body = await response.json();
    expect(body.voice).toBe('de-DE-KatjaNeural');
    expect(body.cues).toHaveLength(2);
    expect(body.cues[0]).toMatchObject({ offset: 0.1, duration: 3.4 });
    delete process.env.FEED_OUTPUT_DIR;
  });

  it('returns 404 when the sidecar is absent', async () => {
    process.env.FEED_OUTPUT_DIR = FIXTURE_DIR;
    const response = await GET({
      request: new Request('http://localhost/api/audio/2026-06-12/llm-hardware/part2/cues'),
      params: { date: '2026-06-12', topic: 'llm-hardware', part: 'part2' },
    } as any);
    expect(response.status).toBe(404);
    delete process.env.FEED_OUTPUT_DIR;
  });

  it('returns 400 for missing params', async () => {
    const response = await GET({
      request: new Request('http://localhost/api/audio///'),
      params: {},
    } as any);
    expect(response.status).toBe(400);
  });

  it('treats traversal-looking params as literal filename (404, no escape)', async () => {
    // `..` in params becomes part of the filename (..-..-x.cues.json), which
    // stays inside the feed dir and simply doesn't exist. The path guard would
    // only trigger if a `/` reached the param, which Astro routing prevents.
    process.env.FEED_OUTPUT_DIR = FIXTURE_DIR;
    const response = await GET({
      request: new Request('http://localhost/api/audio/../../../x/cues'),
      params: { date: '..', topic: '..', part: 'x' },
    } as any);
    expect(response.status).toBe(404);
    delete process.env.FEED_OUTPUT_DIR;
  });
});
