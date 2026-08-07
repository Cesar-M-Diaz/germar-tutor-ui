import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { GET } from '../../src/pages/api/stats';
import { POST as vocabPost } from '../../src/pages/api/vocabulary/index';
import { getDb, resetDb } from '../../src/lib/database';
import { recordActivity } from '../../src/lib/stats';

let tempDir: string;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stats-test-'));
  process.env.DATA_DIR = tempDir;
  resetDb();
});

afterEach(() => {
  resetDb();
  delete process.env.DATA_DIR;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('GET /api/stats', () => {
  it('returns empty stats on a fresh database', async () => {
    const response = await GET({ url: new URL('http://localhost/api/stats') } as any);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.streak).toBe(0);
    expect(body.practicedToday).toBe(false);
    expect(body.totalWords).toBe(0);
    expect(body.totalReviews).toBe(0);
  });

  it('reflects a saved word in the stats', async () => {
    await vocabPost({
      request: new Request('http://localhost/api/vocabulary', {
        method: 'POST',
        body: JSON.stringify({ word: 'Haus', session_date: '2026-06-12', session_topic: 'llm-hardware' }),
        headers: { 'Content-Type': 'application/json' },
      }),
    } as any);

    const response = await GET({ url: new URL('http://localhost/api/stats') } as any);
    const body = await response.json();
    expect(body.totalWords).toBe(1);
    expect(body.practicedToday).toBe(true);
    expect(body.streak).toBe(1);
    expect(body.last7Days[0].words_added).toBe(1);
  });

  it('reports a streak longer than 7 days seeded through practice_log', async () => {
    const db = getDb();
    const d = new Date();
    for (let i = 0; i < 10; i++) {
      recordActivity(db, { kind: 'review', at: new Date(d.getFullYear(), d.getMonth(), d.getDate() - i).getTime() });
    }

    const response = await GET({ url: new URL('http://localhost/api/stats') } as any);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.streak).toBe(10);
  });
});
