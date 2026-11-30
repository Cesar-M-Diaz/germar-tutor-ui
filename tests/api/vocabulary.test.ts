import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { GET as listGet, POST, ALL as listAll } from '../../src/pages/api/vocabulary/index';
import { DELETE, PATCH, POST as reviewPost, ALL as reviewAll } from '../../src/pages/api/vocabulary/[id]';
import { GET as dueGet, ALL as dueAll } from '../../src/pages/api/vocabulary/due';
import { getDb, resetDb } from '../../src/lib/database';
import { FRESH_STATE } from '../../src/lib/srs';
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

  it('returns 405 with Allow header for PUT on /api/vocabulary/:id', async () => {
    const response = await reviewAll({
      request: new Request('http://localhost/api/vocabulary/x', { method: 'PUT' }),
      params: { id: 'x' },
    } as any);
    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('DELETE, PATCH, POST');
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

const BASE_WORD = { word: 'Haus', session_date: '2026-06-12', session_topic: 'llm-hardware' };

function postWord(body: unknown) {
  return POST({
    request: new Request('http://localhost/api/vocabulary', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    }),
  } as any);
}

function patchRaw(id: string, rawBody: string) {
  return PATCH({
    request: new Request(`http://localhost/api/vocabulary/${id}`, {
      method: 'PATCH',
      body: rawBody,
      headers: { 'Content-Type': 'application/json' },
    }),
    params: { id },
  } as any);
}

function patchWord(id: string, body: unknown) {
  return patchRaw(id, JSON.stringify(body));
}

async function createWord(fields: Record<string, unknown> = {}) {
  const res = await postWord({ ...BASE_WORD, ...fields });
  return res.json();
}

describe('PATCH /api/vocabulary/:id', () => {
  it('sets translation and context and returns the updated word', async () => {
    const created = await createWord();
    const response = await patchWord(created.id, { translation: 'casa', context: 'Das Haus ist groß.' });

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toContain('application/json');
    const body = await response.json();
    expect(body.id).toBe(created.id);
    expect(body.translation).toBe('casa');
    expect(body.context).toBe('Das Haus ist groß.');
  });

  it('persists the change (visible in the list)', async () => {
    const created = await createWord();
    await patchWord(created.id, { translation: 'casa' });

    const listed = await listGet({
      request: new Request('http://localhost/api/vocabulary'),
      url: new URL('http://localhost/api/vocabulary'),
    } as any);
    const { words } = await listed.json();
    expect(words.find((w: { id: string }) => w.id === created.id).translation).toBe('casa');
  });

  it('updates only the fields present in the body', async () => {
    const created = await createWord({ translation: 'casa' });
    const response = await patchWord(created.id, { context: 'Frase nueva.' });

    const body = await response.json();
    expect(body.translation).toBe('casa');
    expect(body.context).toBe('Frase nueva.');
  });

  it('stores null when translation or context is blank or null', async () => {
    const created = await createWord({ translation: 'casa', context: 'Das Haus.' });
    const blank = await patchWord(created.id, { translation: '', context: '   ' });
    expect(blank.status).toBe(200);
    const blankBody = await blank.json();
    expect(blankBody.translation).toBeNull();
    expect(blankBody.context).toBeNull();

    await patchWord(created.id, { translation: 'casa' });
    const cleared = await patchWord(created.id, { translation: null });
    expect((await cleared.json()).translation).toBeNull();
  });

  it('trims whitespace and can rename the word', async () => {
    const created = await createWord();
    const response = await patchWord(created.id, { word: '  Hund  ' });

    expect(response.status).toBe(200);
    expect((await response.json()).word).toBe('Hund');
  });

  it('returns 400 when word is empty or blank', async () => {
    const created = await createWord();
    expect((await patchWord(created.id, { word: '' })).status).toBe(400);
    expect((await patchWord(created.id, { word: '   ' })).status).toBe(400);
  });

  it('returns 400 for invalid field types (JSON error body)', async () => {
    const created = await createWord();
    const invalid = [{ translation: 123 }, { context: ['x'] }, { translation: true }, { word: 42 }, { word: null }];

    for (const body of invalid) {
      const response = await patchWord(created.id, body);
      expect(response.status).toBe(400);
      expect(response.headers.get('Content-Type')).toContain('application/json');
      expect((await response.json()).error).toBeTruthy();
    }
  });

  it('returns 400 when a text field exceeds its maximum length', async () => {
    const created = await createWord();
    const tooLong = [
      { word: 'a'.repeat(201) },
      { translation: 'a'.repeat(501) },
      { context: 'a'.repeat(2001) },
    ];

    for (const body of tooLong) {
      const response = await patchWord(created.id, body);
      expect(response.status).toBe(400);
      expect((await response.json()).error).toContain('too long');
    }
  });

  it('accepts a value exactly at the maximum length', async () => {
    const created = await createWord();
    const response = await patchWord(created.id, { translation: 'a'.repeat(500), context: 'b'.repeat(2000) });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.translation).toHaveLength(500);
    expect(body.context).toHaveLength(2000);
  });

  it('returns 400 when the body has no editable fields', async () => {
    const created = await createWord();

    expect((await patchWord(created.id, {})).status).toBe(400);
    // Un typo en el nombre del campo no debe pasar en silencio.
    expect((await patchWord(created.id, { tranlation: 'casa' })).status).toBe(400);
  });

  it('returns 400 for invalid JSON or a non-object body', async () => {
    const created = await createWord();

    expect((await patchRaw(created.id, '{not json')).status).toBe(400);
    expect((await patchWord(created.id, null)).status).toBe(400);
    expect((await patchWord(created.id, ['translation'])).status).toBe(400);
  });

  it('returns 404 for an unknown id', async () => {
    const response = await patchWord('nope', { translation: 'casa' });

    expect(response.status).toBe(404);
    expect((await response.json()).error).toBe('Not found');
  });

  it('ignores fields outside the editable set', async () => {
    const created = await createWord();
    const response = await patchWord(created.id, {
      translation: 'casa',
      id: 'other-id',
      ease_factor: 99,
      due_at: 1,
    });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.id).toBe(created.id);
    expect(body.translation).toBe('casa');
    expect(body.ease_factor).toBe(FRESH_STATE.ease_factor);
    expect(body.due_at).toBeNull();
  });

  it('returns 500 JSON when updateWord throws', async () => {
    const created = await createWord();
    const spy = vi.spyOn(vocabLib, 'updateWord').mockImplementation(() => {
      throw new Error('boom');
    });
    try {
      const response = await patchWord(created.id, { translation: 'casa' });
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

describe('POST /api/vocabulary validation of optional fields', () => {
  it('returns 400 when an optional text field has the wrong type', async () => {
    for (const field of ['translation', 'context', 'ai_note', 'cloze_sentence']) {
      const response = await postWord({ ...BASE_WORD, [field]: 123 });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toContain(field);
    }
  });

  it('accepts null and omitted optional fields', async () => {
    const response = await postWord({ ...BASE_WORD, translation: null, context: null });
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.translation).toBeNull();
    expect(body.context).toBeNull();
  });

  it('returns 400 for a language other than de or es', async () => {
    expect((await postWord({ ...BASE_WORD, language: 'fr' })).status).toBe(400);
  });

  it('accepts language es', async () => {
    const response = await postWord({ ...BASE_WORD, language: 'es' });
    expect(response.status).toBe(201);
    expect((await response.json()).language).toBe('es');
  });

  it('returns 400 when a text field exceeds its maximum length', async () => {
    const tooLong = [
      { word: 'a'.repeat(201) },
      { translation: 'a'.repeat(501) },
      { context: 'a'.repeat(2001) },
      { cloze_sentence: 'a'.repeat(2001) },
      { ai_note: 'a'.repeat(20001) },
    ];

    for (const fields of tooLong) {
      const response = await postWord({ ...BASE_WORD, ...fields });
      expect(response.status).toBe(400);
    }
  });

  it('accepts ai_note up to 20000 characters', async () => {
    const response = await postWord({ ...BASE_WORD, ai_note: 'a'.repeat(20000) });
    expect(response.status).toBe(201);
  });

  it('trims word and stores blank optional text as null', async () => {
    const response = await postWord({ ...BASE_WORD, word: '  Haus  ', translation: '   ', context: '' });

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.word).toBe('Haus');
    expect(body.translation).toBeNull();
    expect(body.context).toBeNull();
  });

  it('returns 400 when word is only whitespace', async () => {
    expect((await postWord({ ...BASE_WORD, word: '   ' })).status).toBe(400);
  });

  it('returns 400 for a non-object JSON body', async () => {
    expect((await postWord(null)).status).toBe(400);
    expect((await postWord(['Haus'])).status).toBe(400);
  });

  it('ignores unknown fields and server-managed fields', async () => {
    const response = await postWord({
      ...BASE_WORD,
      id: 'forced-id',
      ease_factor: 99,
      repetitions: 50,
      due_at: 1,
      created_at: 1,
      unknown: 'x',
    });

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.id).not.toBe('forced-id');
    expect(body.created_at).not.toBe(1);
    expect(body.ease_factor).toBe(FRESH_STATE.ease_factor);
    expect(body.repetitions).toBe(0);
    expect(body.due_at).toBeNull();
    expect(body).not.toHaveProperty('unknown');
  });
});

/** Inserta `count` palabras de `userId` directamente en la BD, sin pasar por la API. */
function seedWords(userId: string, count: number) {
  const db = getDb();
  const insert = db.prepare(
    `INSERT INTO vocabulary (id, user_id, word, session_date, session_topic, language, created_at)
     VALUES (@id, @user_id, @word, '2026-06-12', 'llm-hardware', 'de', @created_at)`,
  );
  db.transaction(() => {
    for (let i = 0; i < count; i++) {
      insert.run({ id: `${userId}-${i}`, user_id: userId, word: `palabra ${i}`, created_at: i });
    }
  })();
}

describe('POST /api/vocabulary: formato de sesión y tope por usuario', () => {
  it('returns 400 when session_date is not YYYY-MM-DD', async () => {
    for (const session_date of ['2026-6-12', '12-06-2026', '2026/06/12', '2026-06-12 ', '../2026-06-12']) {
      const response = await postWord({ ...BASE_WORD, session_date });
      expect(response.status).toBe(400);
      expect((await response.json()).error).toContain('session_date');
    }
  });

  it('returns 400 JSON when session_topic has unsafe characters or is longer than 80', async () => {
    for (const session_topic of ['../x', 'a/b', 'con espacios', 'a'.repeat(81), 'a'.repeat(200)]) {
      const response = await postWord({ ...BASE_WORD, session_topic });
      expect(response.status).toBe(400);
      expect(response.headers.get('Content-Type')).toContain('application/json');
      expect((await response.json()).error).toContain('session_topic');
    }
  });

  it('accepts topics of letters (umlauts), digits, _ and - up to 80 characters', async () => {
    for (const session_topic of ['llm-hardware', 'Größe_politik-2', 'a'.repeat(80)]) {
      expect((await postWord({ ...BASE_WORD, session_topic })).status).toBe(201);
    }
  });

  it('answers 409 once the user has MAX_WORDS_PER_USER words, and stores nothing more', async () => {
    seedWords('default', vocabLib.MAX_WORDS_PER_USER - 1);

    // La última palabra que cabe entra; la siguiente ya supera el tope.
    expect((await postWord(BASE_WORD)).status).toBe(201);

    const blocked = await postWord({ ...BASE_WORD, word: 'Hund' });
    expect(blocked.status).toBe(409);
    expect(await blocked.json()).toEqual({ error: 'Has llegado al límite de palabras guardadas' });
    expect(vocabLib.countVocabulary(getDb())).toBe(vocabLib.MAX_WORDS_PER_USER);
  });

  it('counts only the words of the requesting user toward the cap', async () => {
    seedWords('otro@example.com', vocabLib.MAX_WORDS_PER_USER);

    expect((await postWord(BASE_WORD)).status).toBe(201);
  });
});
