import { describe, it, expect } from 'vitest';
import { GET } from '../../src/pages/api/audio/[date]/[topic]/[part]';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/output');

describe('GET /api/audio/[date]/[topic]/[part]', () => {
  it('returns audio file for valid request', async () => {
    process.env.FEED_OUTPUT_DIR = FIXTURE_DIR;
    const response = await GET({
      request: new Request('http://localhost/api/audio/2026-06-12/llm-hardware/part1'),
      params: { date: '2026-06-12', topic: 'llm-hardware', part: 'part1' },
    } as any);
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('audio/ogg');
    expect(Number(response.headers.get('Content-Length'))).toBeGreaterThan(0);
    delete process.env.FEED_OUTPUT_DIR;
  });

  it('returns 404 for missing audio file', async () => {
    process.env.FEED_OUTPUT_DIR = FIXTURE_DIR;
    const response = await GET({
      request: new Request('http://localhost/api/audio/2026-06-12/llm-hardware/part99'),
      params: { date: '2026-06-12', topic: 'llm-hardware', part: 'part99' },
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
});
