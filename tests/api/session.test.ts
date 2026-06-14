import { describe, it, expect } from 'vitest';
import { GET } from '../../src/pages/api/session/[date]/[topic]';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/output');

describe('GET /api/session/[date]/[topic]', () => {
  it('returns session content for valid params', async () => {
    process.env.FEED_OUTPUT_DIR = FIXTURE_DIR;
    const response = await GET({
      request: new Request('http://localhost/api/session/2026-06-12/llm-hardware'),
      params: { date: '2026-06-12', topic: 'llm-hardware' },
    } as any);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.date).toBe('2026-06-12');
    expect(body.topic).toBe('llm-hardware');
    expect(body.contentEs).toContain('La Revolucion');
    delete process.env.FEED_OUTPUT_DIR;
  });

  it('returns 404 for missing session', async () => {
    process.env.FEED_OUTPUT_DIR = FIXTURE_DIR;
    const response = await GET({
      request: new Request('http://localhost/api/session/2099-01-01/nope'),
      params: { date: '2099-01-01', topic: 'nope' },
    } as any);
    expect(response.status).toBe(404);
    delete process.env.FEED_OUTPUT_DIR;
  });

  it('returns 400 for missing params', async () => {
    const response = await GET({
      request: new Request('http://localhost/api/session//'),
      params: {},
    } as any);
    expect(response.status).toBe(400);
  });
});
