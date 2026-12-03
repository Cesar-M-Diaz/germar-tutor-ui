import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Database as DatabaseType } from 'better-sqlite3';
import { DEFAULT_USER_ID } from '../../../src/lib/auth/user';
import { openDatabase } from '../../../src/lib/database';
import {
  AlreadyScheduledError,
  countAudioRunsSince,
  createAudioRun,
  createRun,
  finishRun,
  getRunningAudioRun,
  getScheduledTopicIds,
  MAX_FINISHED_RUNS_PER_USER,
  purgeOldRuns,
  recoverInterruptedRuns,
} from '../../../src/lib/generator/runs';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-06-15T10:00:00Z');
const topic = { id: 'ia', name: 'Inteligencia Artificial' };

let db: DatabaseType;

beforeEach(() => {
  db = openDatabase(':memory:');
});

afterEach(() => {
  db.close();
});

/** Inserts a run with fixed times (createRun stamps the current time). */
function insertRun(run: {
  id?: string;
  userId?: string;
  status: 'running' | 'success' | 'error';
  startedAt: number;
  finishedAt: number | null;
}): void {
  db.prepare(
    `INSERT INTO generation_runs (id, user_id, topic_id, topic_name, trigger, status, session_date, log, started_at, finished_at)
     VALUES (?, ?, 'ia', 'Inteligencia Artificial', 'manual', ?, '2026-06-15', '', ?, ?)`,
  ).run(run.id ?? randomUUID(), run.userId ?? DEFAULT_USER_ID, run.status, run.startedAt, run.finishedAt);
}

function daysAgo(days: number): number {
  return NOW.getTime() - days * DAY_MS;
}

function remainingIds(userId?: string): string[] {
  const rows =
    userId === undefined
      ? (db.prepare('SELECT id FROM generation_runs ORDER BY id').all() as { id: string }[])
      : (db
          .prepare('SELECT id FROM generation_runs WHERE user_id = ? ORDER BY finished_at DESC, rowid DESC')
          .all(userId) as { id: string }[]);
  return rows.map((row) => row.id);
}

describe('retry of a scheduled run after an interruption', () => {
  const scheduled = { topic, trigger: 'schedule' as const, sessionDate: '2026-06-15' };

  it('allows the retry once the interrupted run is closed, but not while the retry is active', () => {
    createRun(db, scheduled);
    expect(() => createRun(db, scheduled)).toThrow(AlreadyScheduledError);

    recoverInterruptedRuns(db);
    expect(() => createRun(db, scheduled)).not.toThrow();
    expect(() => createRun(db, scheduled)).toThrow(AlreadyScheduledError);
  });

  it('still allows only one scheduled run per day after an ordinary error', () => {
    const run = createRun(db, scheduled);
    finishRun(db, run.id, { status: 'error', error: 'Fallo al generar el texto' });

    expect(() => createRun(db, scheduled)).toThrow(AlreadyScheduledError);
  });
});

describe('purgeOldRuns', () => {
  it('deletes the finished runs older than 90 days and keeps the recent ones', () => {
    insertRun({ id: 'old', status: 'success', startedAt: daysAgo(92), finishedAt: daysAgo(91) });
    insertRun({ id: 'recent', status: 'success', startedAt: daysAgo(89), finishedAt: daysAgo(88) });

    expect(purgeOldRuns(db, NOW)).toBe(1);
    expect(remainingIds()).toEqual(['recent']);
  });

  it('ages a run without finished_at by its started_at', () => {
    insertRun({ id: 'old', status: 'error', startedAt: daysAgo(100), finishedAt: null });
    insertRun({ id: 'recent', status: 'error', startedAt: daysAgo(10), finishedAt: null });

    expect(purgeOldRuns(db, NOW)).toBe(1);
    expect(remainingIds()).toEqual(['recent']);
  });

  it('never deletes a run that is still running or queued, however old', () => {
    insertRun({ id: 'running', status: 'running', startedAt: daysAgo(400), finishedAt: null });

    expect(purgeOldRuns(db, NOW)).toBe(0);
    expect(remainingIds()).toEqual(['running']);
  });

  it('keeps the newest MAX_FINISHED_RUNS_PER_USER finished runs of each user; running runs do not count', () => {
    const alice = 'alice@example.com';
    const bob = 'bob@example.com';
    const extra = 10;
    /** One finished run per minute, the newest first; all of them are within 90 days. */
    const addFinishedRuns = (label: string, userId: string, count: number) => {
      for (let i = 0; i < count; i++) {
        const at = NOW.getTime() - i * 60_000;
        insertRun({ id: `${label}-${i}`, userId, status: 'success', startedAt: at - 1000, finishedAt: at });
      }
    };
    db.transaction(() => {
      addFinishedRuns('alice', alice, MAX_FINISHED_RUNS_PER_USER + extra);
      insertRun({ id: 'alice-running', userId: alice, status: 'running', startedAt: daysAgo(1), finishedAt: null });
      // Exactly the cap in finished runs: the running one must not push out a finished run.
      addFinishedRuns('bob', bob, MAX_FINISHED_RUNS_PER_USER);
      insertRun({ id: 'bob-running', userId: bob, status: 'running', startedAt: daysAgo(1), finishedAt: null });
    })();

    expect(purgeOldRuns(db, NOW)).toBe(extra);

    const aliceIds = remainingIds(alice);
    expect(aliceIds).toHaveLength(MAX_FINISHED_RUNS_PER_USER + 1); // the cap plus her running run
    expect(aliceIds).toContain('alice-0');
    expect(aliceIds).toContain(`alice-${MAX_FINISHED_RUNS_PER_USER - 1}`);
    expect(aliceIds).not.toContain(`alice-${MAX_FINISHED_RUNS_PER_USER}`);
    expect(aliceIds).toContain('alice-running');
    expect(remainingIds(bob)).toHaveLength(MAX_FINISHED_RUNS_PER_USER + 1);
  });

  it('returns 0 and changes nothing when no run is old or over the cap', () => {
    insertRun({ id: 'recent', status: 'success', startedAt: daysAgo(1), finishedAt: daysAgo(1) });

    expect(purgeOldRuns(db, NOW)).toBe(0);
    expect(remainingIds()).toEqual(['recent']);
  });
});

describe('audio regeneration runs', () => {
  /** An audio run inserted with a fixed start time (createAudioRun stamps the current time). */
  function insertAudioRun(id: string, startedAt: number, userId: string = DEFAULT_USER_ID): void {
    db.prepare(
      `INSERT INTO generation_runs (id, user_id, topic_id, topic_name, trigger, status, session_date, session_topic, log, started_at)
       VALUES (?, ?, NULL, 'llm', 'audio', 'success', '2026-06-01', 'llm', '', ?)`,
    ).run(id, userId, startedAt);
  }

  it('creates a queued audio run without a topic, named after the session', () => {
    const run = createAudioRun(db, { sessionDate: '2026-06-12', sessionTopic: 'llm-hardware', userId: 'alice@example.com' });

    expect(run).toMatchObject({
      trigger: 'audio',
      status: 'running',
      step: null,
      topic_id: null,
      topic_name: 'llm-hardware',
      session_date: '2026-06-12',
      session_topic: 'llm-hardware',
    });
    expect(db.prepare('SELECT user_id FROM generation_runs WHERE id = ?').get(run.id)).toEqual({
      user_id: 'alice@example.com',
    });
  });

  it('finds the regeneration of a session while it is queued or running, for that user only', () => {
    const run = createAudioRun(db, { sessionDate: '2026-06-12', sessionTopic: 'llm-hardware' });

    expect(getRunningAudioRun(db, DEFAULT_USER_ID, '2026-06-12', 'llm-hardware')?.id).toBe(run.id);
    expect(getRunningAudioRun(db, DEFAULT_USER_ID, '2026-06-13', 'llm-hardware')).toBeNull();
    expect(getRunningAudioRun(db, 'bob@example.com', '2026-06-12', 'llm-hardware')).toBeNull();

    finishRun(db, run.id, { status: 'success', sessionTopic: 'llm-hardware' });
    expect(getRunningAudioRun(db, DEFAULT_USER_ID, '2026-06-12', 'llm-hardware')).toBeNull();
  });

  it('counts the audio regenerations requested since a time, and no other kind of run', () => {
    insertAudioRun('old', NOW.getTime() - 2 * DAY_MS);
    insertAudioRun('today', NOW.getTime() - 1000);
    insertAudioRun('other-user', NOW.getTime() - 1000, 'bob@example.com');
    insertRun({ status: 'success', startedAt: NOW.getTime() - 1000, finishedAt: null });

    expect(countAudioRunsSince(db, DEFAULT_USER_ID, NOW.getTime() - 60 * 60_000)).toBe(1);
    expect(countAudioRunsSince(db, DEFAULT_USER_ID, 0)).toBe(2);
  });

  it('never covers a topic for the scheduler, so the topic still gets its scheduled run that day', () => {
    const run = createAudioRun(db, { sessionDate: '2026-06-15', sessionTopic: 'ia' });
    finishRun(db, run.id, { status: 'success', sessionTopic: 'ia' });

    expect(getScheduledTopicIds(db, '2026-06-15', DEFAULT_USER_ID).size).toBe(0);
    expect(() =>
      createRun(db, { topic, trigger: 'schedule', sessionDate: '2026-06-15' }),
    ).not.toThrow();
  });
});
