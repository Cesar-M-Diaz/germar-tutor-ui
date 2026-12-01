import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Database as DatabaseType } from 'better-sqlite3';
import { openDatabase } from '../../src/lib/database';
import { AI_LIMITS, aiLimitResponse, consumeAiQuota, resetAiQuotaMemory } from '../../src/lib/rateLimit';

const MINUTE = 60_000;
/** 2026-06-15 10:00:00 UTC. */
const T0 = Date.UTC(2026, 5, 15, 10, 0, 0);
const TODAY = '2026-06-15';

let db: DatabaseType;

beforeEach(() => {
  db = openDatabase(':memory:');
  resetAiQuotaMemory();
});

afterEach(() => {
  db.close();
});

function dayCount(userId: string, bucket: string, day: string, database: DatabaseType = db): number | undefined {
  const row = database
    .prepare('SELECT count FROM ai_usage WHERE user_id = ? AND bucket = ? AND day = ?')
    .get(userId, bucket, day) as { count: number } | undefined;
  return row?.count;
}

function insertDayRow(userId: string, bucket: string, day: string, count: number): void {
  db.prepare('INSERT INTO ai_usage (user_id, bucket, day, count) VALUES (?, ?, ?, ?)').run(userId, bucket, day, count);
}

describe('consumeAiQuota minute window', () => {
  it('allows the per-minute calls and refuses the next one with a Retry-After until the oldest call leaves', () => {
    const { perMinute } = AI_LIMITS.translate;
    for (let i = 0; i < perMinute; i += 1) {
      expect(consumeAiQuota(db, 'alice', 'translate', T0 + i * 1000)).toEqual({ ok: true });
    }

    // The oldest call is at T0, so it leaves the window at T0 + 60 s: 50 s from now.
    expect(consumeAiQuota(db, 'alice', 'translate', T0 + 10_000)).toEqual({
      ok: false,
      scope: 'minute',
      retryAfterSeconds: 50,
    });
  });

  it('frees a slot exactly 60 seconds after the call that took it, and rounds Retry-After up', () => {
    for (let i = 0; i < AI_LIMITS.translate.perMinute; i += 1) consumeAiQuota(db, 'alice', 'translate', T0);

    expect(consumeAiQuota(db, 'alice', 'translate', T0 + MINUTE - 1)).toEqual({
      ok: false,
      scope: 'minute',
      retryAfterSeconds: 1,
    });
    expect(consumeAiQuota(db, 'alice', 'translate', T0 + MINUTE)).toEqual({ ok: true });
  });

  it('slides: only the calls of the last 60 seconds take up the window', () => {
    consumeAiQuota(db, 'alice', 'translate', T0);
    consumeAiQuota(db, 'alice', 'translate', T0 + 30_000);
    consumeAiQuota(db, 'alice', 'translate', T0 + 40_000);
    expect(consumeAiQuota(db, 'alice', 'translate', T0 + 45_000)).toMatchObject({ ok: false, scope: 'minute' });

    // At T0 + 60 s only the first call has left the window, so one slot is free again.
    expect(consumeAiQuota(db, 'alice', 'translate', T0 + MINUTE)).toEqual({ ok: true });
  });

  it('keeps the minute window separate per user and per bucket', () => {
    for (let i = 0; i < AI_LIMITS.translate.perMinute; i += 1) consumeAiQuota(db, 'alice', 'translate', T0);

    expect(consumeAiQuota(db, 'alice', 'translate', T0)).toMatchObject({ ok: false, scope: 'minute' });
    expect(consumeAiQuota(db, 'bob', 'translate', T0)).toEqual({ ok: true });
    expect(consumeAiQuota(db, 'alice', 'voice-preview', T0)).toEqual({ ok: true });
  });

  it('a call refused by the minute window does not count towards the day', () => {
    for (let i = 0; i < AI_LIMITS.translate.perMinute; i += 1) consumeAiQuota(db, 'alice', 'translate', T0);

    expect(consumeAiQuota(db, 'alice', 'translate', T0 + 1000)).toMatchObject({ ok: false, scope: 'minute' });
    expect(consumeAiQuota(db, 'alice', 'translate', T0 + 2000)).toMatchObject({ ok: false, scope: 'minute' });
    expect(dayCount('alice', 'translate', TODAY)).toBe(AI_LIMITS.translate.perMinute);
  });
});

describe('consumeAiQuota day cap', () => {
  it('keeps the day cap across a restart, because the count lives in the database', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rate-limit-'));
    const file = path.join(dir, 'vocab.db');
    let fileDb = openDatabase(file);
    try {
      // One call per minute, so only the day cap can refuse.
      for (let i = 0; i < AI_LIMITS.translate.perDay; i += 1) {
        expect(consumeAiQuota(fileDb, 'alice', 'translate', T0 + i * MINUTE)).toEqual({ ok: true });
      }
      expect(consumeAiQuota(fileDb, 'alice', 'translate', T0 + 30 * MINUTE)).toMatchObject({
        ok: false,
        scope: 'day',
      });

      // Simulated restart: the process forgets the minute windows and the database is reopened.
      fileDb.close();
      resetAiQuotaMemory();
      fileDb = openDatabase(file);
      expect(consumeAiQuota(fileDb, 'alice', 'translate', T0 + 31 * MINUTE)).toMatchObject({
        ok: false,
        scope: 'day',
      });
      expect(dayCount('alice', 'translate', TODAY, fileDb)).toBe(AI_LIMITS.translate.perDay);
    } finally {
      fileDb.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a refused call consumes nothing: the day count stays at the cap', () => {
    for (let i = 0; i < AI_LIMITS.translate.perDay; i += 1) {
      consumeAiQuota(db, 'alice', 'translate', T0 + i * MINUTE);
    }

    expect(consumeAiQuota(db, 'alice', 'translate', T0 + 40 * MINUTE)).toMatchObject({ ok: false, scope: 'day' });
    expect(consumeAiQuota(db, 'alice', 'translate', T0 + 41 * MINUTE)).toMatchObject({ ok: false, scope: 'day' });
    expect(dayCount('alice', 'translate', TODAY)).toBe(AI_LIMITS.translate.perDay);
  });

  it('keeps users and buckets independent', () => {
    for (let i = 0; i < AI_LIMITS.translate.perDay; i += 1) {
      consumeAiQuota(db, 'alice', 'translate', T0 + i * MINUTE);
    }

    expect(consumeAiQuota(db, 'alice', 'translate', T0 + 40 * MINUTE)).toMatchObject({ ok: false, scope: 'day' });
    expect(consumeAiQuota(db, 'bob', 'translate', T0 + 40 * MINUTE)).toEqual({ ok: true });
    expect(consumeAiQuota(db, 'alice', 'chat', T0 + 40 * MINUTE)).toEqual({ ok: true });
  });

  it('gives the day-scope Retry-After as the seconds to the next UTC midnight', () => {
    insertDayRow('alice', 'translate', TODAY, AI_LIMITS.translate.perDay);

    expect(consumeAiQuota(db, 'alice', 'translate', Date.UTC(2026, 5, 15, 23, 0, 0))).toEqual({
      ok: false,
      scope: 'day',
      retryAfterSeconds: 3600,
    });
    // A fraction of a second still rounds up to a whole second.
    expect(consumeAiQuota(db, 'alice', 'translate', Date.UTC(2026, 5, 15, 23, 59, 59, 500))).toEqual({
      ok: false,
      scope: 'day',
      retryAfterSeconds: 1,
    });
  });

  it('starts a new count on the next UTC day', () => {
    insertDayRow('alice', 'translate', TODAY, AI_LIMITS.translate.perDay);

    expect(consumeAiQuota(db, 'alice', 'translate', Date.UTC(2026, 5, 16, 0, 0, 1))).toEqual({ ok: true });
    expect(dayCount('alice', 'translate', '2026-06-16')).toBe(1);
  });
});

describe('ai_usage retention', () => {
  it('deletes day rows older than seven days and keeps the recent ones', () => {
    insertDayRow('alice', 'chat', '2026-06-01', 5);
    insertDayRow('alice', 'chat', '2026-06-08', 7);
    insertDayRow('alice', 'chat', '2026-06-14', 9);

    consumeAiQuota(db, 'alice', 'chat', T0);

    const days = db
      .prepare('SELECT day FROM ai_usage WHERE user_id = ? ORDER BY day')
      .all('alice')
      .map((row) => (row as { day: string }).day);
    expect(days).toEqual(['2026-06-08', '2026-06-14', TODAY]);
  });

  it('runs the purge at most once an hour per process', () => {
    const oldRows = () =>
      (db.prepare('SELECT COUNT(*) AS n FROM ai_usage WHERE day = ?').get('2020-01-01') as { n: number }).n;

    consumeAiQuota(db, 'alice', 'chat', T0);
    insertDayRow('bob', 'chat', '2020-01-01', 1);

    consumeAiQuota(db, 'alice', 'chat', T0 + 59 * MINUTE);
    expect(oldRows()).toBe(1);

    consumeAiQuota(db, 'alice', 'chat', T0 + 61 * MINUTE);
    expect(oldRows()).toBe(0);
  });
});

describe('aiLimitResponse', () => {
  it('answers 429 with a JSON error and Retry-After, and a message that depends on the scope', async () => {
    const minute = aiLimitResponse({ ok: false, scope: 'minute', retryAfterSeconds: 12 });
    expect(minute.status).toBe(429);
    expect(minute.headers.get('Content-Type')).toBe('application/json');
    expect(minute.headers.get('Retry-After')).toBe('12');
    expect(await minute.json()).toEqual({
      error: 'Demasiadas peticiones seguidas. Espera unos segundos y vuelve a intentarlo.',
    });

    const day = aiLimitResponse({ ok: false, scope: 'day', retryAfterSeconds: 3600 });
    expect(day.status).toBe(429);
    expect(day.headers.get('Retry-After')).toBe('3600');
    expect(await day.json()).toEqual({
      error: 'Has alcanzado el límite diario de uso de la IA para esta función. Vuelve a intentarlo mañana.',
    });
  });
});
