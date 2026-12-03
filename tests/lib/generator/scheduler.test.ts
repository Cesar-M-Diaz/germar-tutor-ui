import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Database as DatabaseType } from 'better-sqlite3';
import {
  DEFAULT_GENERATION_SETTINGS,
  type GenerationSettings,
  type GenerationTopic,
} from '../../../src/types/generation';
import { openDatabase } from '../../../src/lib/database';
import { computeDueTopics, runSchedulerTick } from '../../../src/lib/generator/scheduler';
import { createQueue, MAX_ACTIVE_RUNS_PER_USER } from '../../../src/lib/generator/queue';
import {
  AlreadyScheduledError,
  createRun,
  finishRun,
  listRuns,
  recoverInterruptedRuns,
} from '../../../src/lib/generator/runs';
import { createTopic } from '../../../src/lib/generator/topics';

// Calendar for 2026: 2026-06-15 is a Monday; 2026-03-29 and 2026-10-25 are Sundays
// (daylight-saving change in Europe/Berlin).
const BERLIN: GenerationSettings = { ...DEFAULT_GENERATION_SETTINGS, timezone: 'Europe/Berlin', runAt: '07:00' };
const UTC: GenerationSettings = { ...BERLIN, timezone: 'UTC' };

function topic(id: string, overrides: Partial<GenerationTopic> = {}): GenerationTopic {
  return {
    id,
    name: id,
    slug: id,
    instructions: '',
    days: [1],
    enabled: true,
    created_at: 0,
    updated_at: 0,
    ...overrides,
  };
}

function dueIds(
  now: string,
  {
    settings = BERLIN,
    topics = [topic('ia')],
    scheduled = new Set<string>(),
  }: { settings?: GenerationSettings; topics?: GenerationTopic[]; scheduled?: Set<string> } = {},
): string[] {
  return computeDueTopics({ now: new Date(now), settings, topics, scheduledRunsToday: scheduled }).map((t) => t.id);
}

describe('computeDueTopics', () => {
  it('is not due before runAt', () => {
    // 06:59 on Monday in Berlin (CEST).
    expect(dueIds('2026-06-15T04:59:00Z')).toEqual([]);
  });

  it('is due from runAt on, on a selected weekday', () => {
    // 07:00 on Monday in Berlin.
    expect(dueIds('2026-06-15T05:00:00Z')).toEqual(['ia']);
  });

  it('catches up later the same day when the machine was down at runAt', () => {
    // 22:00 on Monday in Berlin, with no scheduled run yet.
    expect(dueIds('2026-06-15T20:00:00Z')).toEqual(['ia']);
  });

  it('never runs on weekdays that are not selected', () => {
    // Tuesday 09:00 in Berlin, with the topic on Mondays only.
    expect(dueIds('2026-06-16T07:00:00Z')).toEqual([]);
  });

  it('never back-fills a previous day', () => {
    // Tuesday 07:30 in Berlin: Monday is not caught up.
    expect(dueIds('2026-06-16T05:30:00Z', { topics: [topic('ia', { days: [1] })] })).toEqual([]);
  });

  it('skips disabled topics', () => {
    expect(dueIds('2026-06-15T05:00:00Z', { topics: [topic('ia', { enabled: false })] })).toEqual([]);
  });

  it('skips topics that already have a scheduled run today', () => {
    expect(dueIds('2026-06-15T05:00:00Z', { scheduled: new Set(['ia']) })).toEqual([]);
  });

  it('skips a topic with no days', () => {
    expect(dueIds('2026-06-15T05:00:00Z', { topics: [topic('ia', { days: [] })] })).toEqual([]);
  });

  it('returns every due topic in the given order', () => {
    const topics = [topic('beta', { days: [1, 2] }), topic('alfa', { days: [1] }), topic('tue', { days: [2] })];
    expect(dueIds('2026-06-15T05:00:00Z', { topics })).toEqual(['beta', 'alfa']);
  });

  it('decides the weekday in the settings timezone (Berlin already Tuesday, UTC still Monday)', () => {
    // 2026-06-15T22:30Z = Tuesday 00:30 in Berlin, Monday 22:30 in UTC.
    const topics = [topic('lunes', { days: [1] }), topic('martes', { days: [2] })];
    const berlinMidnight: GenerationSettings = { ...BERLIN, runAt: '00:00' };
    const utcMidnight: GenerationSettings = { ...UTC, runAt: '00:00' };

    expect(dueIds('2026-06-15T22:30:00Z', { settings: berlinMidnight, topics })).toEqual(['martes']);
    expect(dueIds('2026-06-15T22:30:00Z', { settings: utcMidnight, topics })).toEqual(['lunes']);
  });

  it('compares runAt with the local clock of the timezone', () => {
    // 05:30Z = 07:30 in Berlin, but 05:30 in UTC (not yet runAt).
    expect(dueIds('2026-06-15T05:30:00Z', { settings: BERLIN })).toEqual(['ia']);
    expect(dueIds('2026-06-15T05:30:00Z', { settings: UTC })).toEqual([]);
  });

  it('handles the spring DST change (2026-03-29, Sunday) in Berlin', () => {
    const sunday = [topic('dom', { days: [0] })];
    // 04:59Z = 06:59 CEST (UTC+2): no; 05:00Z = 07:00 CEST: yes.
    expect(dueIds('2026-03-29T04:59:00Z', { topics: sunday })).toEqual([]);
    expect(dueIds('2026-03-29T05:00:00Z', { topics: sunday })).toEqual(['dom']);
  });

  it('handles the autumn DST change (2026-10-25, Sunday) in Berlin', () => {
    const sunday = [topic('dom', { days: [0] })];
    // 05:59Z = 06:59 CET (UTC+1): no; 06:00Z = 07:00 CET: yes.
    expect(dueIds('2026-10-25T05:59:00Z', { topics: sunday })).toEqual([]);
    expect(dueIds('2026-10-25T06:00:00Z', { topics: sunday })).toEqual(['dom']);
  });

  it('works for zones far from UTC', () => {
    // 22:30Z = 07:30 on Tuesday in Tokyo.
    const tokyo: GenerationSettings = { ...BERLIN, timezone: 'Asia/Tokyo' };
    expect(dueIds('2026-06-15T22:30:00Z', { settings: tokyo, topics: [topic('mar', { days: [2] })] })).toEqual(['mar']);
  });

  it('throws for an invalid timezone (the tick logs it)', () => {
    expect(() => dueIds('2026-06-15T05:00:00Z', { settings: { ...BERLIN, timezone: 'Nope/Zone' } })).toThrow();
  });
});

describe('runSchedulerTick', () => {
  let cleanup: (() => void) | undefined;

  afterEach(() => {
    cleanup?.();
    cleanup = undefined;
  });

  it('enqueues each due topic once and skips the ones already scheduled today', () => {
    const db = openDatabase(':memory:');
    cleanup = () => db.close();
    const now = new Date('2026-06-15T05:00:00Z');
    createTopic(db, { name: 'Alfa', days: [1] });
    createTopic(db, { name: 'Beta', days: [1], enabled: false });
    createTopic(db, { name: 'Gamma', days: [2] });
    // The runner never finishes: the runs stay in 'running' during the test.
    const queue = createQueue({ getDb: () => db, runner: () => new Promise(() => {}), now: () => now, logger: { info: () => {}, error: () => {} } });
    const deps = { getDb: () => db, now: () => now, enqueue: queue.enqueueRun };

    expect(runSchedulerTick(deps)).toBe(1);
    expect(runSchedulerTick(deps)).toBe(0);

    const scheduled = listRuns(db).filter((run) => run.trigger === 'schedule');
    expect(scheduled.map((run) => run.topic_name)).toEqual(['Alfa']);
    expect(scheduled[0].session_date).toBe('2026-06-15');
  });

  it('ignores a topic whose scheduled run was created concurrently', () => {
    const db = openDatabase(':memory:');
    cleanup = () => db.close();
    createTopic(db, { name: 'Alfa', days: [1] });
    const enqueue = () => {
      throw new AlreadyScheduledError('x', '2026-06-15');
    };

    expect(runSchedulerTick({ getDb: () => db, now: () => new Date('2026-06-15T05:00:00Z'), enqueue })).toBe(0);
  });

  it('leaves the due topics of a user at the run cap for a later tick, without throwing', () => {
    const db = openDatabase(':memory:');
    cleanup = () => db.close();
    const now = new Date('2026-06-15T05:00:00Z');
    for (const name of ['Alfa', 'Beta', 'Gamma', 'Delta']) createTopic(db, { name, days: [1] });
    // The runner never finishes: the user's runs keep their slots during the test.
    const queue = createQueue({ getDb: () => db, runner: () => new Promise(() => {}), now: () => now, logger: { info: () => {}, error: () => {} } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const deps = { getDb: () => db, now: () => now, enqueue: queue.enqueueRun };

    try {
      expect(runSchedulerTick(deps)).toBe(MAX_ACTIVE_RUNS_PER_USER);
      expect(runSchedulerTick(deps)).toBe(0);
    } finally {
      warn.mockRestore();
    }

    const scheduled = listRuns(db).filter((run) => run.trigger === 'schedule');
    expect(scheduled.map((run) => run.topic_name).sort()).toEqual(['Alfa', 'Beta', 'Gamma']);
  });

  it('skips the due topics of a user the access policy no longer admits, logs it once and keeps the owner', () => {
    const db = openDatabase(':memory:');
    cleanup = () => db.close();
    const now = new Date('2026-06-15T05:00:00Z');
    createTopic(db, { name: 'Dueno', days: [1] });
    createTopic(db, { name: 'Exalumno', days: [1] }, 'ex-alumno@example.com');
    const enqueued: Array<{ userId?: string }> = [];
    const enqueue = ((input: { userId?: string }) => {
      enqueued.push(input);
      return {} as never;
    }) as never;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // ex-alumno@example.com is not listed any more; the owner is.
    const env = { OWNER_EMAIL: 'dueno@example.com', ALLOWED_EMAILS: 'dueno@example.com' };

    try {
      expect(runSchedulerTick({ getDb: () => db, now: () => now, enqueue, env })).toBe(1);
      expect(runSchedulerTick({ getDb: () => db, now: () => now, enqueue, env })).toBe(1);
      expect(warn).toHaveBeenCalledOnce();
    } finally {
      warn.mockRestore();
    }
    expect(enqueued.map((input) => input.userId)).toEqual(['default', 'default']);
  });

  it('keeps the topics of any account while public signup admits every verified account', () => {
    const db = openDatabase(':memory:');
    cleanup = () => db.close();
    const now = new Date('2026-06-15T05:00:00Z');
    createTopic(db, { name: 'Exalumno', days: [1] }, 'ex-alumno@example.com');
    const enqueued: Array<{ userId?: string }> = [];
    const enqueue = ((input: { userId?: string }) => {
      enqueued.push(input);
      return {} as never;
    }) as never;

    expect(runSchedulerTick({ getDb: () => db, now: () => now, enqueue, env: { ALLOW_PUBLIC_SIGNUP: '1' } })).toBe(1);
    expect(enqueued.map((input) => input.userId)).toEqual(['ex-alumno@example.com']);
  });
});

describe('scheduled runs interrupted by a restart', () => {
  /** 05:00 UTC on Monday 15 June 2026 is 07:00 in Berlin, the default runAt: the topic is due. */
  const DUE = new Date('2026-06-15T05:00:00Z');
  let db: DatabaseType;

  beforeEach(() => {
    db = openDatabase(':memory:');
  });

  afterEach(() => {
    db.close();
  });

  /** One scheduler tick at `now`. Returns the ids of the topics it enqueued. */
  function tick(now: Date = DUE): string[] {
    const enqueued: string[] = [];
    const enqueue = ((input: { topicId: string }) => {
      enqueued.push(input.topicId);
      return {} as never;
    }) as never;
    runSchedulerTick({ getDb: () => db, now: () => now, enqueue });
    return enqueued;
  }

  it('retries a scheduled run interrupted by a restart, once', () => {
    const alfa = createTopic(db, { name: 'Alfa', days: [1] });
    createRun(db, { topic: alfa, trigger: 'schedule', sessionDate: '2026-06-15' });
    recoverInterruptedRuns(db);

    expect(tick()).toEqual([alfa.id]);
  });

  it('counts the day as covered once the retry is interrupted too', () => {
    const alfa = createTopic(db, { name: 'Alfa', days: [1] });
    createRun(db, { topic: alfa, trigger: 'schedule', sessionDate: '2026-06-15' });
    recoverInterruptedRuns(db);
    // The retry that the first tick enqueues.
    createRun(db, { topic: alfa, trigger: 'schedule', sessionDate: '2026-06-15' });
    recoverInterruptedRuns(db);

    expect(tick()).toEqual([]);
  });

  it('does not retry again while the retry is queued or running', () => {
    const alfa = createTopic(db, { name: 'Alfa', days: [1] });
    createRun(db, { topic: alfa, trigger: 'schedule', sessionDate: '2026-06-15' });
    recoverInterruptedRuns(db);
    createRun(db, { topic: alfa, trigger: 'schedule', sessionDate: '2026-06-15' });

    expect(tick()).toEqual([]);
  });

  it('does not retry a scheduled run that failed with an ordinary error', () => {
    const alfa = createTopic(db, { name: 'Alfa', days: [1] });
    const run = createRun(db, { topic: alfa, trigger: 'schedule', sessionDate: '2026-06-15' });
    finishRun(db, run.id, { status: 'error', error: 'Fallo al generar el texto' });

    expect(tick()).toEqual([]);
  });

  it('does not retry a scheduled run that succeeded', () => {
    const alfa = createTopic(db, { name: 'Alfa', days: [1] });
    const run = createRun(db, { topic: alfa, trigger: 'schedule', sessionDate: '2026-06-15' });
    finishRun(db, run.id, { status: 'success', sessionTopic: 'alfa' });

    expect(tick()).toEqual([]);
  });

  it('purges the runs past the retention period at most once per UTC day', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const alfa = createTopic(db, { name: 'Alfa', days: [1] });
    /** A manual run finished in January 2029: older than 90 days at the 2030 ticks below. */
    const addOldRun = () => {
      const run = createRun(db, { topic: alfa, trigger: 'manual', sessionDate: '2029-01-10' });
      finishRun(db, run.id, { status: 'success', sessionTopic: 'alfa' });
      db.prepare('UPDATE generation_runs SET started_at = ?, finished_at = ? WHERE id = ?').run(
        Date.parse('2029-01-10T05:00:00Z'),
        Date.parse('2029-01-10T05:10:00Z'),
        run.id,
      );
    };
    const runCount = () => (db.prepare('SELECT COUNT(*) AS n FROM generation_runs').get() as { n: number }).n;

    try {
      addOldRun();
      tick(new Date('2030-01-01T05:00:00Z'));
      expect(runCount()).toBe(0);
      expect(log).toHaveBeenCalledWith('[scheduler] purged 1 old run(s)');

      addOldRun();
      tick(new Date('2030-01-01T09:00:00Z')); // the same UTC day: no purge
      expect(runCount()).toBe(1);

      tick(new Date('2030-01-02T05:00:00Z')); // the next UTC day
      expect(runCount()).toBe(0);
    } finally {
      log.mockRestore();
    }
  });
});
