import { describe, it, expect, afterEach } from 'vitest';
import {
  DEFAULT_GENERATION_SETTINGS,
  type GenerationSettings,
  type GenerationTopic,
} from '../../../src/types/generation';
import { openDatabase } from '../../../src/lib/database';
import { computeDueTopics, runSchedulerTick } from '../../../src/lib/generator/scheduler';
import { createQueue } from '../../../src/lib/generator/queue';
import { AlreadyScheduledError, listRuns } from '../../../src/lib/generator/runs';
import { createTopic } from '../../../src/lib/generator/topics';

// Calendario de 2026: 2026-06-15 es lunes; 2026-03-29 y 2026-10-25 son domingos
// (cambio de hora en Europa/Berlín).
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
    // 06:59 del lunes en Berlín (CEST).
    expect(dueIds('2026-06-15T04:59:00Z')).toEqual([]);
  });

  it('is due from runAt on, on a selected weekday', () => {
    // 07:00 del lunes en Berlín.
    expect(dueIds('2026-06-15T05:00:00Z')).toEqual(['ia']);
  });

  it('catches up later the same day when the machine was down at runAt', () => {
    // 22:00 del lunes en Berlín, sin run programado todavía.
    expect(dueIds('2026-06-15T20:00:00Z')).toEqual(['ia']);
  });

  it('never runs on weekdays that are not selected', () => {
    // Martes 09:00 en Berlín con el tema solo los lunes.
    expect(dueIds('2026-06-16T07:00:00Z')).toEqual([]);
  });

  it('never back-fills a previous day', () => {
    // Martes 07:30 en Berlín: el lunes no se recupera.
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
    // 2026-06-15T22:30Z = martes 00:30 en Berlín, lunes 22:30 en UTC.
    const topics = [topic('lunes', { days: [1] }), topic('martes', { days: [2] })];
    const berlinMidnight: GenerationSettings = { ...BERLIN, runAt: '00:00' };
    const utcMidnight: GenerationSettings = { ...UTC, runAt: '00:00' };

    expect(dueIds('2026-06-15T22:30:00Z', { settings: berlinMidnight, topics })).toEqual(['martes']);
    expect(dueIds('2026-06-15T22:30:00Z', { settings: utcMidnight, topics })).toEqual(['lunes']);
  });

  it('compares runAt with the local clock of the timezone', () => {
    // 05:30Z = 07:30 en Berlín, pero 05:30 en UTC (aún no es runAt).
    expect(dueIds('2026-06-15T05:30:00Z', { settings: BERLIN })).toEqual(['ia']);
    expect(dueIds('2026-06-15T05:30:00Z', { settings: UTC })).toEqual([]);
  });

  it('handles the spring DST change (2026-03-29, Sunday) in Berlin', () => {
    const sunday = [topic('dom', { days: [0] })];
    // 04:59Z = 06:59 CEST (UTC+2): no; 05:00Z = 07:00 CEST: sí.
    expect(dueIds('2026-03-29T04:59:00Z', { topics: sunday })).toEqual([]);
    expect(dueIds('2026-03-29T05:00:00Z', { topics: sunday })).toEqual(['dom']);
  });

  it('handles the autumn DST change (2026-10-25, Sunday) in Berlin', () => {
    const sunday = [topic('dom', { days: [0] })];
    // 05:59Z = 06:59 CET (UTC+1): no; 06:00Z = 07:00 CET: sí.
    expect(dueIds('2026-10-25T05:59:00Z', { topics: sunday })).toEqual([]);
    expect(dueIds('2026-10-25T06:00:00Z', { topics: sunday })).toEqual(['dom']);
  });

  it('works for zones far from UTC', () => {
    // 22:30Z = 07:30 del martes en Tokio.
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
    // El runner nunca termina: los runs quedan en 'running' durante el test.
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
});
