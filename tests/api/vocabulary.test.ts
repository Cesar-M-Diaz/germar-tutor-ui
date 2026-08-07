import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { GET as listGet, POST, ALL as listAll } from '../../src/pages/api/vocabulary/index';
import { DELETE, POST as reviewPost, ALL as reviewAll } from '../../src/pages/api/vocabulary/[id]';
import { GET as dueGet, ALL as dueAll } from '../../src/pages/api/vocabulary/due';
import { resetDb } from '../../src/lib/database';
import * as vocabLib from '../../src/lib/vocabulary';

let tempDir: string;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vocab-test-'));
  process.env.DATA_DIR = tempDir;
  resetDb();
});

afterEach(() => {
  resetDb();
  delete process.env.DATA_DIR;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('POST /api/vocabulary', () => {
  it('creates a word and returns 201', async () => {
    const response = await POST({
      request: new Request('http://localhost/api/vocabulary', {
        method: 'POST',
        body: JSON.stringify({
          word: 'beschleunigte Rechenleistung',
          context: 'Die beschleunigte Rechenleistung ist wichtig.',
          session_date: '2026-06-12',
          session_topic: 'llm-hardware',
        }),
        headers: { 'Content-Type': 'application/json' },
      }),
    } as any);

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.word).toBe('beschleunigte Rechenleistung');
    expect(body.id).toBeTruthy();
    expect(body.language).toBe('de');
  });

  it('stores cloze_sentence when provided', async () => {
    const response = await POST({
      request: new Request('http://localhost/api/vocabulary', {
        method: 'POST',
        body: JSON.stringify({
          word: 'Rechenleistung',
          cloze_sentence: 'Die {{Rechenleistung}} ist wichtig.',
          session_date: '2026-06-12',
          session_topic: 'llm-hardware',
        }),
        headers: { 'Content-Type': 'application/json' },
      }),
    } as any);

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.cloze_sentence).toBe('Die {{Rechenleistung}} ist wichtig.');
  });

  it('returns 400 when word is missing', async () => {
    const response = await POST({
      request: new Request('http://localhost/api/vocabulary', {
        method: 'POST',
        body: JSON.stringify({ session_date: '2026-06-12', session_topic: 'llm-hardware' }),
        headers: { 'Content-Type': 'application/json' },
      }),
    } as any);

    expect(response.status).toBe(400);
  });
});

describe('GET /api/vocabulary', () => {
  it('returns words filtered by session', async () => {
    await POST({
      request: new Request('http://localhost/api/vocabulary', {
        method: 'POST',
        body: JSON.stringify({ word: 'Haus', session_date: '2026-06-12', session_topic: 'llm-hardware' }),
        headers: { 'Content-Type': 'application/json' },
      }),
    } as any);
    await POST({
      request: new Request('http://localhost/api/vocabulary', {
        method: 'POST',
        body: JSON.stringify({ word: 'Hund', session_date: '2026-06-09', session_topic: 'politik' }),
        headers: { 'Content-Type': 'application/json' },
      }),
    } as any);

    const response = await listGet({
      request: new Request('http://localhost/api/vocabulary?date=2026-06-12&topic=llm-hardware'),
      url: new URL('http://localhost/api/vocabulary?date=2026-06-12&topic=llm-hardware'),
    } as any);

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.words).toHaveLength(1);
    expect(body.words[0].word).toBe('Haus');
  });

  it('returns all words when no filters', async () => {
    await POST({
      request: new Request('http://localhost/api/vocabulary', {
        method: 'POST',
        body: JSON.stringify({ word: 'Haus', session_date: '2026-06-12', session_topic: 'llm-hardware' }),
        headers: { 'Content-Type': 'application/json' },
      }),
    } as any);

    const response = await listGet({
      request: new Request('http://localhost/api/vocabulary'),
      url: new URL('http://localhost/api/vocabulary'),
    } as any);

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.words.length).toBeGreaterThanOrEqual(1);
  });
});

describe('DELETE /api/vocabulary/:id', () => {
  it('deletes a word and returns 204', async () => {
    const createRes = await POST({
      request: new Request('http://localhost/api/vocabulary', {
        method: 'POST',
        body: JSON.stringify({ word: 'Haus', session_date: '2026-06-12', session_topic: 'llm-hardware' }),
        headers: { 'Content-Type': 'application/json' },
      }),
    } as any);
    const created = await createRes.json();

    const response = await DELETE({
      request: new Request('http://localhost/api/vocabulary/' + created.id),
      params: { id: created.id },
    } as any);

    expect(response.status).toBe(204);
  });

  it('returns 404 for unknown id', async () => {
    const response = await DELETE({
      request: new Request('http://localhost/api/vocabulary/nope'),
      params: { id: 'nope' },
    } as any);

    expect(response.status).toBe(404);
  });
});

describe('GET /api/vocabulary/due', () => {
  it('returns never-reviewed words as due', async () => {
    await POST({
      request: new Request('http://localhost/api/vocabulary', {
        method: 'POST',
        body: JSON.stringify({ word: 'Haus', session_date: '2026-06-12', session_topic: 'llm-hardware' }),
        headers: { 'Content-Type': 'application/json' },
      }),
    } as any);

    const response = await dueGet({ url: new URL('http://localhost/api/vocabulary/due') } as any);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.words).toHaveLength(1);
    expect(body.words[0].word).toBe('Haus');
  });
});

describe('POST /api/vocabulary/:id (review)', () => {
  it('records a review grade and returns the updated word', async () => {
    const createRes = await POST({
      request: new Request('http://localhost/api/vocabulary', {
        method: 'POST',
        body: JSON.stringify({ word: 'Haus', session_date: '2026-06-12', session_topic: 'llm-hardware' }),
        headers: { 'Content-Type': 'application/json' },
      }),
    } as any);
    const created = await createRes.json();

    const response = await reviewPost({
      request: new Request('http://localhost/api/vocabulary/' + created.id, {
        method: 'POST',
        body: JSON.stringify({ grade: 'good' }),
        headers: { 'Content-Type': 'application/json' },
      }),
      params: { id: created.id },
    } as any);

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.repetitions).toBe(1);
    expect(body.interval_days).toBe(1);
    expect(body.due_at).toBeGreaterThan(Date.now());
  });

  it('returns 400 for an invalid grade', async () => {
    const createRes = await POST({
      request: new Request('http://localhost/api/vocabulary', {
        method: 'POST',
        body: JSON.stringify({ word: 'Haus', session_date: '2026-06-12', session_topic: 'llm-hardware' }),
        headers: { 'Content-Type': 'application/json' },
      }),
    } as any);
    const created = await createRes.json();

    const response = await reviewPost({
      request: new Request('http://localhost/api/vocabulary/' + created.id, {
        method: 'POST',
        body: JSON.stringify({ grade: 'maybe' }),
        headers: { 'Content-Type': 'application/json' },
      }),
      params: { id: created.id },
    } as any);

    expect(response.status).toBe(400);
  });

  it('returns 404 for an unknown id', async () => {
    const response = await reviewPost({
      request: new Request('http://localhost/api/vocabulary/nope', {
        method: 'POST',
        body: JSON.stringify({ grade: 'good' }),
        headers: { 'Content-Type': 'application/json' },
      }),
      params: { id: 'nope' },
    } as any);

    expect(response.status).toBe(404);
  });
});

describe('405 método no soportado (contrato JSON + Allow)', () => {
  it('returns 405 with Allow header for PUT on /api/vocabulary', async () => {
    const response = await listAll({
      request: new Request('http://localhost/api/vocabulary', { method: 'PUT' }),
    } as any);
    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('GET, POST');
    const body = await response.json();
    expect(body.error).toBe('Method Not Allowed');
  });

  it('returns 405 with Allow header for PATCH on /api/vocabulary/:id', async () => {
    const response = await reviewAll({
      request: new Request('http://localhost/api/vocabulary/x', { method: 'PATCH' }),
      params: { id: 'x' },
    } as any);
    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('DELETE, POST');
  });

  it('returns 405 with Allow header for DELETE on /api/vocabulary/due', async () => {
    const response = await dueAll({
      request: new Request('http://localhost/api/vocabulary/due', { method: 'DELETE' }),
    } as any);
    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('GET');
  });
});

describe('POST /api/vocabulary con tipos inválidos', () => {
  it('returns 400 JSON (no 500 HTML) when word is not a string', async () => {
    const response = await POST({
      request: new Request('http://localhost/api/vocabulary', {
        method: 'POST',
        body: JSON.stringify({ word: 123, session_date: '2026-06-12', session_topic: 'llm-hardware' }),
        headers: { 'Content-Type': 'application/json' },
      }),
    } as any);
    expect(response.status).toBe(400);
    expect(response.headers.get('Content-Type')).toContain('application/json');
    const body = await response.json();
    expect(body.error).toContain('Invalid field types');
  });

  it('returns 500 JSON when insertWord throws', async () => {
    const spy = vi.spyOn(vocabLib, 'insertWord').mockImplementation(() => {
      throw new Error('boom');
    });
    try {
      const response = await POST({
        request: new Request('http://localhost/api/vocabulary', {
          method: 'POST',
          body: JSON.stringify({ word: 'Haus', session_date: '2026-06-12', session_topic: 'llm-hardware' }),
          headers: { 'Content-Type': 'application/json' },
        }),
      } as any);
      expect(response.status).toBe(500);
      expect(response.headers.get('Content-Type')).toContain('application/json');
      const body = await response.json();
      expect(body.error).toBe('Internal error');
      expect(JSON.stringify(body)).not.toContain('boom');
    } finally {
      spy.mockRestore();
    }
  });
});
