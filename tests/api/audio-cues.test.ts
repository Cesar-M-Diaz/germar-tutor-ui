import { describe, it, expect } from 'vitest';
import { GET } from '../../src/pages/api/audio/[date]/[topic]/[part]/cues';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/output');

const CUE_PARAMS = { date: '2026-06-12', topic: 'llm-hardware', part: 'part1' };

async function getCues(headers: Record<string, string> = {}) {
  process.env.FEED_OUTPUT_DIR = FIXTURE_DIR;
  return GET({
    request: new Request('http://localhost/api/audio/2026-06-12/llm-hardware/part1/cues', { headers }),
    params: CUE_PARAMS,
  } as any);
}

describe('GET /api/audio/[date]/[topic]/[part]/cues', () => {
  it('returns the cues JSON when the sidecar exists', async () => {
    try {
      const response = await getCues();
      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Type')).toContain('application/json');
      const body = await response.json();
      expect(body.voice).toBe('de-DE-KatjaNeural');
      expect(body.cues).toHaveLength(2);
      expect(body.cues[0]).toMatchObject({ offset: 0.1, duration: 3.4 });
    } finally {
      delete process.env.FEED_OUTPUT_DIR;
    }
  });

  it('sends Cache-Control and an ETag derived from the body', async () => {
    try {
      const response = await getCues();
      expect(response.headers.get('Cache-Control')).toBe('private, max-age=300');
      const body = await response.text();
      const expected = `"${crypto.createHash('sha1').update(body).digest('hex')}"`;
      expect(response.headers.get('ETag')).toBe(expected);
    } finally {
      delete process.env.FEED_OUTPUT_DIR;
    }
  });

  it('marks the sidecar private so that shared caches never store a user feed', async () => {
    try {
      const response = await getCues();
      expect(response.headers.get('Cache-Control')).toContain('private');
    } finally {
      delete process.env.FEED_OUTPUT_DIR;
    }
  });

  it('returns 304 when the client has the current ETag', async () => {
    try {
      const first = await getCues();
      const etag = first.headers.get('ETag')!;
      expect(etag).toMatch(/^"[0-9a-f]{40}"$/);
      const second = await getCues({ 'If-None-Match': etag });
      expect(second.status).toBe(304);
      expect(await second.text()).toBe('');
    } finally {
      delete process.env.FEED_OUTPUT_DIR;
    }
  });

  it('returns 304 for a weak If-None-Match ETag (RFC 7232 weak comparison)', async () => {
    try {
      const first = await getCues();
      const etag = first.headers.get('ETag')!;
      const second = await getCues({ 'If-None-Match': `W/${etag}` });
      expect(second.status).toBe(304);
    } finally {
      delete process.env.FEED_OUTPUT_DIR;
    }
  });

  it('returns 304 when a weak tag appears in a multi-value If-None-Match list', async () => {
    try {
      const first = await getCues();
      const etag = first.headers.get('ETag')!;
      const second = await getCues({ 'If-None-Match': `"stale", W/${etag}` });
      expect(second.status).toBe(304);
    } finally {
      delete process.env.FEED_OUTPUT_DIR;
    }
  });

  it('returns 200 when If-None-Match does not match (weak or strong)', async () => {
    try {
      const response = await getCues({ 'If-None-Match': 'W/"not-the-etag"' });
      expect(response.status).toBe(200);
    } finally {
      delete process.env.FEED_OUTPUT_DIR;
    }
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

  it('returns 403 when a param escapes the allowed dir', async () => {
    process.env.FEED_OUTPUT_DIR = FIXTURE_DIR;
    try {
      const response = await GET({
        request: new Request('http://localhost/api/audio/2026-06-12/../../../../x/cues'),
        params: { date: '2026-06-12', topic: '../../../../', part: 'x' },
      } as any);
      expect(response.status).toBe(403);
    } finally {
      delete process.env.FEED_OUTPUT_DIR;
    }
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
