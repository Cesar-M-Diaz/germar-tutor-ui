import { describe, it, expect } from 'vitest';
import { GET } from '../../src/pages/api/sessions';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/output');

describe('GET /api/sessions', () => {
  it('returns JSON array of sessions', async () => {
    process.env.FEED_OUTPUT_DIR = FIXTURE_DIR;
    const response = await GET({
      request: new Request('http://localhost/api/sessions'),
    } as any);
    expect(response.headers.get('Content-Type')).toContain('application/json');
    const body = await response.json();
    expect(Array.isArray(body)).toBe(true);
    expect(body.length).toBeGreaterThan(0);
    expect(body[0]).toHaveProperty('date');
    expect(body[0]).toHaveProperty('topic');
    delete process.env.FEED_OUTPUT_DIR;
  });
});
