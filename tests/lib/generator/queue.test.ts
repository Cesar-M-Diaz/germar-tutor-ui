import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Database as DatabaseType } from 'better-sqlite3';
import {
  DEFAULT_GENERATION_SETTINGS,
  type GenerationRun,
  type GenerationTopic,
  type RegenerateAudioResult,
  type RunGenerationResult,
} from '../../../src/types/generation';
import { DEFAULT_USER_ID } from '../../../src/lib/auth/user';
import { openDatabase } from '../../../src/lib/database';
import { createTopic, deleteTopic } from '../../../src/lib/generator/topics';
import {
  AudioRunBusyError,
  createQueue,
  DailyManualLimitError,
  MAX_MANUAL_RUNS_PER_DAY,
  pickNextJob,
  RunQueueFullError,
  TopicBusyError,
  TopicNotFoundError,
  toShortError,
  type AudioRunner,
  type GenerationRunner,
} from '../../../src/lib/generator/queue';
import {
  AlreadyScheduledError,
  appendRunLog,
  capRunLog,
  countManualRunsOn,
  createRun,
  finishRun,
  formatLogLine,
  getRunningRun,
  getScheduledTopicIds,
  INTERRUPTED_RUN_ERROR,
  listRuns,
  recoverInterruptedRuns,
  RUN_LOG_MAX_CHARS,
  setRunStep,
} from '../../../src/lib/generator/runs';
import { SHORT_ERROR_MAX_CHARS } from '../../../src/lib/logSafe';

/** Monday 15 June 2026, 12:00 in Berlin. */
const NOW = new Date('2026-06-15T10:00:00Z');
const silentLogger = { info: () => {}, error: () => {} };
const RESULT: RunGenerationResult = {
  sessionDate: '2026-06-15',
  sessionTopic: 'inteligencia-artificial',
  files: ['2026-06-15-inteligencia-artificial-de.md'],
};

let db: DatabaseType;
let ia: GenerationTopic;
let historia: GenerationTopic;

beforeEach(() => {
  db = openDatabase(':memory:');
  ia = createTopic(db, { name: 'Inteligencia Artificial', days: [1] });
  historia = createTopic(db, { name: 'Historia', days: [1] });
});

afterEach(() => {
  db.close();
  delete process.env.TEST_PROVIDER_KEY;
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function makeQueue(runner: GenerationRunner, logger = silentLogger) {
  return createQueue({ getDb: () => db, runner, now: () => NOW, logger });
}

function getRun(id: string): GenerationRun {
  return db.prepare('SELECT * FROM generation_runs WHERE id = ?').get(id) as GenerationRun;
}

function topicRef(topic: GenerationTopic = ia) {
  return { id: topic.id, name: topic.name };
}

describe('enqueueRun', () => {
  it('creates the run at once as running with step null, then processes it in the background', async () => {
    const gate = deferred<RunGenerationResult>();
    const runner = vi.fn<GenerationRunner>(() => gate.promise);
    const queue = makeQueue(runner);

    const run = queue.enqueueRun({ topicId: ia.id, trigger: 'manual' });

    expect(run).toMatchObject({
      status: 'running',
      step: null,
      trigger: 'manual',
      topic_id: ia.id,
      topic_name: ia.name,
      session_date: '2026-06-15',
    });
    await vi.waitFor(() => expect(runner).toHaveBeenCalledTimes(1));

    gate.resolve(RESULT);
    await queue.whenIdle();
    expect(getRun(run.id)).toMatchObject({ status: 'success', step: 'done', session_topic: RESULT.sessionTopic, error: null });
    expect(getRun(run.id).finished_at).not.toBeNull();
  });

  it('gives the runner the topic, the settings, the session date and an abort signal', async () => {
    const runner = vi.fn<GenerationRunner>(async () => RESULT);
    const queue = makeQueue(runner);

    queue.enqueueRun({ topicId: ia.id, trigger: 'manual' });
    await queue.whenIdle();

    const input = runner.mock.calls[0][0];
    expect(input).toMatchObject({
      topic: { id: ia.id, slug: 'inteligencia-artificial' },
      settings: DEFAULT_GENERATION_SETTINGS,
      sessionDate: '2026-06-15',
    });
    expect(input.signal).toBeInstanceOf(AbortSignal);
  });

  it('runs queued runs one at a time, in order', async () => {
    const gates = [deferred<RunGenerationResult>(), deferred<RunGenerationResult>()];
    const started: string[] = [];
    const runner: GenerationRunner = (input) => {
      started.push(input.topic.name);
      return gates[started.length - 1].promise;
    };
    const queue = makeQueue(runner);

    const first = queue.enqueueRun({ topicId: ia.id, trigger: 'schedule' });
    const second = queue.enqueueRun({ topicId: historia.id, trigger: 'schedule' });

    await flush();
    expect(started).toEqual([ia.name]);
    expect(getRun(second.id)).toMatchObject({ status: 'running', step: null });

    gates[0].resolve(RESULT);
    await flush();
    expect(started).toEqual([ia.name, historia.name]);

    gates[1].resolve(RESULT);
    await queue.whenIdle();
    expect(getRun(first.id).status).toBe('success');
    expect(getRun(second.id).status).toBe('success');
  });

  it('records each step and the log lines, stamped in the settings timezone', async () => {
    const stepsSeen: (string | null)[] = [];
    const runner: GenerationRunner = async (input) => {
      input.onStep('research');
      stepsSeen.push(getRun(input.runId).step);
      input.log('buscando fuentes');
      input.onStep('write');
      stepsSeen.push(getRun(input.runId).step);
      input.log('línea 1\nlínea 2');
      input.onStep('done');
      return RESULT;
    };
    const queue = makeQueue(runner);

    const run = queue.enqueueRun({ topicId: ia.id, trigger: 'manual' });
    await queue.whenIdle();

    expect(stepsSeen).toEqual(['research', 'write']);
    expect(getRun(run.id)).toMatchObject({ status: 'success', step: 'done' });
    expect(getRun(run.id).log).toBe('12:00:00 buscando fuentes\n12:00:00 línea 1 línea 2\n');
  });

  it('stores a short, redacted message for a failing run and logs a redacted summary', async () => {
    process.env.TEST_PROVIDER_KEY = 'hunter2-secret-value';
    const boom = new Error(
      'Proveedor 500 con clave hunter2-secret-value y sk-ABCDEFGH12345678\n    at fetch (node:internal)',
    );
    const logger = { info: vi.fn(), error: vi.fn() };
    const queue = makeQueue(async () => {
      throw boom;
    }, logger);

    const run = queue.enqueueRun({ topicId: ia.id, trigger: 'manual' });
    await queue.whenIdle();

    expect(getRun(run.id)).toMatchObject({
      status: 'error',
      step: null,
      error: 'Proveedor 500 con clave [redacted] y [redacted]',
    });
    // One string, with the error's name and redacted first line, and never the error object.
    expect(logger.error).toHaveBeenCalledWith(
      `[generator] run failed (${run.id}): Error: Proveedor 500 con clave [redacted] y [redacted]`,
    );
  });

  it('keeps going after a failed run, including non-Error rejections', async () => {
    const runner = vi
      .fn<GenerationRunner>()
      .mockRejectedValueOnce('texto plano')
      .mockResolvedValueOnce(RESULT);
    const queue = makeQueue(runner);

    const failed = queue.enqueueRun({ topicId: ia.id, trigger: 'manual' });
    const ok = queue.enqueueRun({ topicId: historia.id, trigger: 'manual' });
    await queue.whenIdle();

    expect(getRun(failed.id)).toMatchObject({ status: 'error', error: 'texto plano' });
    expect(getRun(ok.id)).toMatchObject({ status: 'success' });
  });

  it('turns a synchronous throw from the runner into a run error', async () => {
    const queue = makeQueue(() => {
      throw new Error('fallo síncrono');
    });

    const run = queue.enqueueRun({ topicId: ia.id, trigger: 'manual' });
    await queue.whenIdle();

    expect(getRun(run.id)).toMatchObject({ status: 'error', error: 'fallo síncrono' });
  });

  it('rejects an unknown topic', () => {
    const queue = makeQueue(async () => RESULT);
    expect(() => queue.enqueueRun({ topicId: 'missing', trigger: 'manual' })).toThrow(TopicNotFoundError);
  });

  it('rejects a manual run while the topic is running (409), but not a scheduled one', async () => {
    const gate = deferred<RunGenerationResult>();
    const queue = makeQueue(() => gate.promise);
    queue.enqueueRun({ topicId: ia.id, trigger: 'manual' });

    expect(() => queue.enqueueRun({ topicId: ia.id, trigger: 'manual' })).toThrow(TopicBusyError);
    expect(() => queue.enqueueRun({ topicId: ia.id, trigger: 'schedule' })).not.toThrow();

    gate.resolve(RESULT);
    await queue.whenIdle();
    expect(getRunningRun(db)).toBeNull();
    expect(() => queue.enqueueRun({ topicId: ia.id, trigger: 'manual' })).not.toThrow();
    await queue.whenIdle();
  });

  it('throws AlreadyScheduledError for a second scheduled run of the topic on the same day', async () => {
    const queue = makeQueue(async () => RESULT);
    queue.enqueueRun({ topicId: ia.id, trigger: 'schedule' });

    expect(() => queue.enqueueRun({ topicId: ia.id, trigger: 'schedule' })).toThrow(AlreadyScheduledError);
    await queue.whenIdle();
    expect(listRuns(db)).toHaveLength(1);
  });

  it('cancels a queued run without running it, and aborts the active one', async () => {
    const runner = vi.fn<GenerationRunner>(
      (input) =>
        new Promise<RunGenerationResult>((_resolve, reject) => {
          input.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const queue = makeQueue(runner);
    const active = queue.enqueueRun({ topicId: ia.id, trigger: 'manual' });
    const queued = queue.enqueueRun({ topicId: historia.id, trigger: 'manual' });
    await vi.waitFor(() => expect(runner).toHaveBeenCalledTimes(1));

    expect(queue.cancelRun(queued.id)).toBe(true);
    expect(getRun(queued.id)).toMatchObject({ status: 'error', error: 'Cancelado' });

    expect(queue.cancelRun(active.id)).toBe(true);
    await queue.whenIdle();
    expect(runner).toHaveBeenCalledTimes(1);
    expect(getRun(active.id)).toMatchObject({ status: 'error', error: 'Cancelado' });
    expect(queue.cancelRun('missing')).toBe(false);
  });

  it('fails a queued run whose topic was deleted meanwhile, and the queue goes on', async () => {
    const gate = deferred<RunGenerationResult>();
    const runner = vi.fn<GenerationRunner>(() => gate.promise);
    const queue = makeQueue(runner);
    const first = queue.enqueueRun({ topicId: ia.id, trigger: 'manual' });
    const second = queue.enqueueRun({ topicId: historia.id, trigger: 'manual' });

    deleteTopic(db, historia.id);
    gate.resolve(RESULT);
    await queue.whenIdle();

    expect(getRun(first.id).status).toBe('success');
    expect(getRun(second.id)).toMatchObject({ status: 'error', error: expect.stringContaining('eliminó') });
    expect(runner).toHaveBeenCalledTimes(1);
  });
});

describe('toShortError', () => {
  it('keeps only the first line of the message', () => {
    expect(toShortError(new Error('primera línea\n    at x (file.js:1:1)'))).toBe('primera línea');
  });

  it('redacts bearer tokens and env-declared secrets', () => {
    process.env.TEST_PROVIDER_KEY = 'hunter2-secret-value';
    try {
      expect(toShortError(new Error('Bearer abc.def-123 rechazado'))).toBe('Bearer [redacted] rechazado');
      expect(toShortError(new Error('usando hunter2-secret-value'))).toBe('usando [redacted]');
    } finally {
      delete process.env.TEST_PROVIDER_KEY;
    }
  });

  it('accepts plain strings and falls back for empty or non-text errors', () => {
    expect(toShortError('cadena suelta')).toBe('cadena suelta');
    expect(toShortError(new Error(''))).toBe('Error desconocido al generar la sesión');
    expect(toShortError(42)).toBe('Error desconocido al generar la sesión');
  });

  it('caps the message at 300 characters', () => {
    const text = toShortError(new Error('x'.repeat(500)));
    expect(text).toHaveLength(300);
    expect(text.endsWith('…')).toBe(true);
  });
});

describe('runs', () => {
  it('caps the log at 20 000 characters, keeping the newest whole lines', () => {
    const run = createRun(db, { topic: topicRef(), trigger: 'manual', sessionDate: '2026-06-15' });

    for (let i = 0; i < 60; i++) {
      appendRunLog(db, run.id, `línea ${i} ${'x'.repeat(700)}`, { now: NOW, timeZone: 'UTC' });
    }

    const { log } = getRun(run.id);
    expect(log.length).toBeLessThanOrEqual(RUN_LOG_MAX_CHARS);
    const lines = log.split('\n').filter(Boolean);
    expect(lines.every((line) => /^10:00:00 línea \d+ x+$/.test(line))).toBe(true);
    expect(lines.at(-1)).toBe(`10:00:00 línea 59 ${'x'.repeat(700)}`);
  });

  it('leaves logs within the cap untouched', () => {
    expect(capRunLog('abc\n')).toBe('abc\n');
    expect(capRunLog('a'.repeat(RUN_LOG_MAX_CHARS))).toHaveLength(RUN_LOG_MAX_CHARS);
  });

  it('redacts key-looking tokens and env-declared secrets from run log lines', () => {
    process.env.TEST_PROVIDER_KEY = 'hunter2-secret-value';
    try {
      const run = createRun(db, { topic: topicRef(), trigger: 'manual', sessionDate: '2026-06-15' });

      appendRunLog(db, run.id, 'Respuesta con sk-ABCDEFGH12345678 y hunter2-secret-value', {
        now: NOW,
        timeZone: 'UTC',
      });

      expect(getRun(run.id).log).toBe('10:00:00 Respuesta con [redacted] y [redacted]\n');
    } finally {
      delete process.env.TEST_PROVIDER_KEY;
    }
  });

  it('redacts the stored error of a run and caps it at SHORT_ERROR_MAX_CHARS', () => {
    const run = createRun(db, { topic: topicRef(), trigger: 'manual', sessionDate: '2026-06-15' });

    finishRun(db, run.id, { status: 'error', error: `Clave sk-ABCDEFGH12345678 ${'x'.repeat(400)}` });

    const stored = getRun(run.id).error ?? '';
    expect(stored).not.toContain('sk-ABCDEFGH12345678');
    expect(stored.startsWith('Clave [redacted] ')).toBe(true);
    expect(stored).toHaveLength(SHORT_ERROR_MAX_CHARS);
  });

  it('formats lines as HH:MM:SS in the given zone, one line per event', () => {
    expect(formatLogLine('hola\nmundo', new Date('2026-06-15T10:05:09Z'), 'Europe/Berlin')).toBe(
      '12:05:09 hola mundo\n',
    );
  });

  it('allows one scheduled run per topic and day, and any number of manual runs', () => {
    const scheduled = { topic: topicRef(), trigger: 'schedule' as const, sessionDate: '2026-06-15' };
    createRun(db, scheduled);

    expect(() => createRun(db, scheduled)).toThrow(AlreadyScheduledError);
    expect(() => createRun(db, { ...scheduled, sessionDate: '2026-06-16' })).not.toThrow();
    expect(() => createRun(db, { ...scheduled, trigger: 'manual' })).not.toThrow();
    expect(() => createRun(db, { ...scheduled, trigger: 'manual' })).not.toThrow();
  });

  it('marks runs left running by a previous process as interrupted', () => {
    const interrupted = createRun(db, { topic: topicRef(), trigger: 'manual', sessionDate: '2026-06-15' });
    setRunStep(db, interrupted.id, 'write');
    const finished = createRun(db, { topic: topicRef(), trigger: 'manual', sessionDate: '2026-06-14' });
    finishRun(db, finished.id, { status: 'success', sessionTopic: 'ia' });

    expect(recoverInterruptedRuns(db)).toBe(1);

    expect(getRun(interrupted.id)).toMatchObject({
      status: 'error',
      error: INTERRUPTED_RUN_ERROR,
      step: 'write',
    });
    expect(getRun(interrupted.id).finished_at).not.toBeNull();
    expect(getRun(finished.id)).toMatchObject({ status: 'success', error: null });
    expect(recoverInterruptedRuns(db)).toBe(0);
  });

  it('finishes a run only once', () => {
    const run = createRun(db, { topic: topicRef(), trigger: 'manual', sessionDate: '2026-06-15' });

    expect(finishRun(db, run.id, { status: 'error', error: 'primero' })).toBe(true);
    expect(finishRun(db, run.id, { status: 'success', sessionTopic: 'x' })).toBe(false);
    expect(getRun(run.id)).toMatchObject({ status: 'error', error: 'primero', session_topic: null });
  });

  it('lists runs newest first, up to the limit', () => {
    for (const day of ['2026-06-13', '2026-06-14', '2026-06-15']) {
      createRun(db, { topic: topicRef(), trigger: 'manual', sessionDate: day });
    }

    expect(listRuns(db, { limit: 2 }).map((run) => run.session_date)).toEqual(['2026-06-15', '2026-06-14']);
  });

  it('finds the run in progress, for a topic or overall', () => {
    expect(getRunningRun(db)).toBeNull();

    const run = createRun(db, { topic: topicRef(), trigger: 'manual', sessionDate: '2026-06-15' });
    expect(getRunningRun(db, ia.id)?.id).toBe(run.id);
    expect(getRunningRun(db, historia.id)).toBeNull();
    expect(getRunningRun(db)?.id).toBe(run.id);

    finishRun(db, run.id, { status: 'success', sessionTopic: 'ia' });
    expect(getRunningRun(db)).toBeNull();
  });

  it('lists the topics already covered on a date: any scheduled run, or a manual one that succeeded or is running', () => {
    createRun(db, { topic: topicRef(), trigger: 'schedule', sessionDate: '2026-06-15' });
    const manual = createRun(db, { topic: topicRef(historia), trigger: 'manual', sessionDate: '2026-06-15' });

    // A manual run in progress covers the topic (the scheduler must not start another "-2" session).
    expect(new Set(getScheduledTopicIds(db, '2026-06-15', DEFAULT_USER_ID))).toEqual(new Set([ia.id, historia.id]));

    finishRun(db, manual.id, { status: 'success', sessionTopic: 'historia' });
    expect(getScheduledTopicIds(db, '2026-06-15', DEFAULT_USER_ID).has(historia.id)).toBe(true);
    expect(getScheduledTopicIds(db, '2026-06-16', DEFAULT_USER_ID).size).toBe(0);
  });

  it('does not count a failed manual run: the scheduler still generates that topic', () => {
    const manual = createRun(db, { topic: topicRef(historia), trigger: 'manual', sessionDate: '2026-06-15' });
    finishRun(db, manual.id, { status: 'error', error: 'fallo' });
    expect(getScheduledTopicIds(db, '2026-06-15', DEFAULT_USER_ID).has(historia.id)).toBe(false);
  });

  it('counts a user\'s manual runs of a session day, whatever their status, and no scheduled ones', () => {
    createRun(db, { topic: topicRef(), trigger: 'manual', sessionDate: '2026-06-15' });
    const failed = createRun(db, { topic: topicRef(), trigger: 'manual', sessionDate: '2026-06-15' });
    finishRun(db, failed.id, { status: 'error', error: 'fallo' });
    createRun(db, { topic: topicRef(historia), trigger: 'schedule', sessionDate: '2026-06-15' });
    createRun(db, { topic: topicRef(), trigger: 'manual', sessionDate: '2026-06-14' });
    createRun(db, { topic: topicRef(), trigger: 'manual', sessionDate: '2026-06-15', userId: 'alice@example.com' });

    expect(countManualRunsOn(db, '2026-06-15', DEFAULT_USER_ID)).toBe(2);
    expect(countManualRunsOn(db, '2026-06-15', 'alice@example.com')).toBe(1);
  });
});

describe('pickNextJob', () => {
  type Job = { userId: string; label: string };
  const isOwner = (userId: string) => userId === DEFAULT_USER_ID;
  const job = (userId: string, label: string): Job => ({ userId, label });

  /** Labels in the order the queue would run the jobs (each pick is recorded as served). */
  function order(pending: Job[]): string[] {
    const waiting = [...pending];
    const served = new Map<string, number>();
    const labels: string[] = [];
    while (waiting.length > 0) {
      const [next] = waiting.splice(pickNextJob(waiting, served, isOwner), 1);
      served.set(next.userId, labels.length + 1);
      labels.push(next.label);
    }
    return labels;
  }

  it('returns -1 when nothing is pending', () => {
    expect(pickNextJob([], new Map(), isOwner)).toBe(-1);
  });

  it('serves the owner first, and the owner\'s oldest job', () => {
    const pending = [job('alice', 'a1'), job('bob', 'b1'), job(DEFAULT_USER_ID, 'o1'), job(DEFAULT_USER_ID, 'o2')];

    expect(pickNextJob(pending, new Map([[DEFAULT_USER_ID, 9]]), isOwner)).toBe(2);
    expect(order(pending)).toEqual(['o1', 'o2', 'a1', 'b1']);
  });

  it('gives the turn to the user served least recently, and runs that user\'s oldest job', () => {
    const pending = [job('alice', 'a1'), job('alice', 'a2'), job('bob', 'b1')];

    expect(pending[pickNextJob(pending, new Map([['alice', 4], ['bob', 2]]), isOwner)].label).toBe('b1');
    // Nobody served yet: the job that arrived first goes.
    expect(pending[pickNextJob(pending, new Map(), isOwner)].label).toBe('a1');
  });

  it('keeps FIFO order within one user', () => {
    expect(order([job('alice', 'a1'), job('alice', 'a2'), job('alice', 'a3')])).toEqual(['a1', 'a2', 'a3']);
  });

  it('alternates between users when one of them has a backlog', () => {
    const pending = [job('alice', 'a1'), job('alice', 'a2'), job('alice', 'a3'), job('bob', 'b1'), job('bob', 'b2')];

    expect(order(pending)).toEqual(['a1', 'b1', 'a2', 'b2', 'a3']);
  });
});

describe('fair order, per-user caps and the run deadline', () => {
  const ALICE = 'alice@example.com';

  it('runs the owner\'s queued run before the queued runs of other users', async () => {
    const aliceFirst = createTopic(db, { name: 'Alicia uno', days: [1] }, ALICE);
    const aliceSecond = createTopic(db, { name: 'Alicia dos', days: [1] }, ALICE);
    const started: string[] = [];
    const queue = makeQueue(async (input) => {
      started.push(input.topic.name);
      return RESULT;
    });

    queue.enqueueRun({ topicId: aliceFirst.id, trigger: 'manual', userId: ALICE });
    queue.enqueueRun({ topicId: aliceSecond.id, trigger: 'manual', userId: ALICE });
    queue.enqueueRun({ topicId: ia.id, trigger: 'manual' });
    await queue.whenIdle();

    expect(started).toEqual(['Alicia uno', ia.name, 'Alicia dos']);
  });

  it('refuses a fourth run of one user until a slot frees, without affecting other users', async () => {
    const gate = deferred<RunGenerationResult>();
    const queue = makeQueue(() => gate.promise);
    const ciencia = createTopic(db, { name: 'Ciencia', days: [1] });
    const arte = createTopic(db, { name: 'Arte', days: [1] });
    const aliceTopic = createTopic(db, { name: 'Alicia', days: [1] }, ALICE);

    const running = queue.enqueueRun({ topicId: ia.id, trigger: 'manual' });
    const queued = queue.enqueueRun({ topicId: historia.id, trigger: 'manual' });
    queue.enqueueRun({ topicId: ciencia.id, trigger: 'manual' });

    expect(() => queue.enqueueRun({ topicId: arte.id, trigger: 'manual' })).toThrow(RunQueueFullError);
    expect(() => queue.enqueueRun({ topicId: arte.id, trigger: 'schedule' })).toThrow(RunQueueFullError);
    expect(getRunningRun(db, arte.id)).toBeNull();
    expect(() => queue.enqueueRun({ topicId: aliceTopic.id, trigger: 'manual', userId: ALICE })).not.toThrow();

    // Cancelling a queued run frees its slot at once.
    expect(queue.cancelRun(queued.id)).toBe(true);
    expect(() => queue.enqueueRun({ topicId: arte.id, trigger: 'manual' })).not.toThrow();

    gate.resolve(RESULT);
    await queue.whenIdle();
    expect(getRun(running.id).status).toBe('success');
  });

  it('refuses a manual run after the daily maximum, while scheduled runs still go through', async () => {
    for (let i = 0; i < MAX_MANUAL_RUNS_PER_DAY; i += 1) {
      const run = createRun(db, { topic: topicRef(), trigger: 'manual', sessionDate: '2026-06-15' });
      finishRun(db, run.id, { status: 'error', error: 'fallo' });
    }
    const queue = makeQueue(async () => RESULT);

    expect(() => queue.enqueueRun({ topicId: historia.id, trigger: 'manual' })).toThrow(DailyManualLimitError);
    expect(() => queue.enqueueRun({ topicId: historia.id, trigger: 'schedule' })).not.toThrow();
    await queue.whenIdle();
  });

  it('ends a run that passes its deadline as an error with the timeout message, and aborts it', async () => {
    const runner = vi.fn<GenerationRunner>(
      (input) =>
        new Promise<RunGenerationResult>((_resolve, reject) => {
          input.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const queue = createQueue({ getDb: () => db, runner, now: () => NOW, logger: silentLogger, maxRunMs: 20 });

    const run = queue.enqueueRun({ topicId: ia.id, trigger: 'manual' });
    await queue.whenIdle();

    expect(getRun(run.id)).toMatchObject({ status: 'error', error: 'Tiempo máximo superado (20 min)', step: null });
    expect(runner.mock.calls[0][0].signal?.aborted).toBe(true);
  });

  it('starts the next run after one that timed out', async () => {
    const runner = vi.fn<GenerationRunner>((input) =>
      input.topic.name === ia.name
        ? new Promise<RunGenerationResult>((_resolve, reject) => {
            input.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          })
        : Promise.resolve(RESULT),
    );
    const queue = createQueue({ getDb: () => db, runner, now: () => NOW, logger: silentLogger, maxRunMs: 20 });

    const slow = queue.enqueueRun({ topicId: ia.id, trigger: 'manual' });
    const next = queue.enqueueRun({ topicId: historia.id, trigger: 'manual' });
    await queue.whenIdle();

    expect(getRun(slow.id)).toMatchObject({ status: 'error', error: 'Tiempo máximo superado (20 min)' });
    expect(getRun(next.id)).toMatchObject({ status: 'success' });
  });

  it('records a user cancel as Cancelado even when the deadline is far away', async () => {
    const runner = vi.fn<GenerationRunner>(
      (input) =>
        new Promise<RunGenerationResult>((_resolve, reject) => {
          input.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const queue = createQueue({ getDb: () => db, runner, now: () => NOW, logger: silentLogger, maxRunMs: 60_000 });

    const run = queue.enqueueRun({ topicId: ia.id, trigger: 'manual' });
    await vi.waitFor(() => expect(runner).toHaveBeenCalledTimes(1));
    expect(queue.cancelRun(run.id)).toBe(true);
    await queue.whenIdle();

    expect(getRun(run.id)).toMatchObject({ status: 'error', error: 'Cancelado' });
  });

  it('arms the deadline timer when the run starts and clears it when the run ends', async () => {
    vi.useFakeTimers();
    try {
      const gate = deferred<RunGenerationResult>();
      const queue = createQueue({ getDb: () => db, runner: () => gate.promise, now: () => NOW, logger: silentLogger });

      const run = queue.enqueueRun({ topicId: ia.id, trigger: 'manual' });
      expect(vi.getTimerCount()).toBe(1);

      gate.resolve(RESULT);
      await queue.whenIdle();
      expect(getRun(run.id).status).toBe('success');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('audio regeneration in the queue', () => {
  const SESSION = { sessionDate: '2026-06-12', sessionTopic: 'llm-hardware' };

  function makeAudioQueue(audioRunner: AudioRunner, runner: GenerationRunner = async () => RESULT) {
    return createQueue({ getDb: () => db, runner, audioRunner, now: () => NOW, logger: silentLogger });
  }

  const finished = (input: { sessionDate: string; sessionTopic: string }): RegenerateAudioResult => ({
    sessionDate: input.sessionDate,
    sessionTopic: input.sessionTopic,
    parts: 1,
  });

  it('queues the regeneration as an audio run without a topic, and runs it with the session and the settings', async () => {
    const audioRunner = vi.fn<AudioRunner>(async (input) => finished(input));
    const runner = vi.fn<GenerationRunner>(async () => RESULT);
    const queue = makeAudioQueue(audioRunner, runner);

    const run = queue.enqueueAudioRun(SESSION);
    expect(run).toMatchObject({
      trigger: 'audio',
      status: 'running',
      topic_id: null,
      session_date: SESSION.sessionDate,
      session_topic: SESSION.sessionTopic,
    });

    await queue.whenIdle();
    expect(audioRunner).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: run.id,
        userId: DEFAULT_USER_ID,
        sessionDate: SESSION.sessionDate,
        sessionTopic: SESSION.sessionTopic,
        settings: expect.objectContaining({ ttsVoice: 'Kore' }),
        signal: expect.any(AbortSignal),
      }),
    );
    expect(runner).not.toHaveBeenCalled();
    expect(getRun(run.id)).toMatchObject({ status: 'success', step: 'done', error: null });
  });

  it('refuses a second regeneration of the same session while one is queued or running, not another session', async () => {
    const gate = deferred<RegenerateAudioResult>();
    const queue = makeAudioQueue(() => gate.promise);

    const first = queue.enqueueAudioRun(SESSION);
    expect(() => queue.enqueueAudioRun(SESSION)).toThrow(AudioRunBusyError);
    expect(() => queue.enqueueAudioRun({ ...SESSION, sessionTopic: 'otro-tema' })).not.toThrow();

    gate.resolve(finished(SESSION));
    await queue.whenIdle();
    expect(getRun(first.id).status).toBe('success');
  });

  it('counts audio regenerations toward the daily maximum of manual runs, for audio and topic runs alike', async () => {
    for (let i = 0; i < MAX_MANUAL_RUNS_PER_DAY - 1; i += 1) {
      const run = createRun(db, { topic: topicRef(), trigger: 'manual', sessionDate: '2026-06-15' });
      finishRun(db, run.id, { status: 'error', error: 'fallo' });
    }
    const queue = makeAudioQueue(async (input) => finished(input));

    expect(() => queue.enqueueAudioRun(SESSION)).not.toThrow();
    expect(() => queue.enqueueAudioRun({ ...SESSION, sessionTopic: 'otro-tema' })).toThrow(DailyManualLimitError);
    expect(() => queue.enqueueRun({ topicId: historia.id, trigger: 'manual' })).toThrow(DailyManualLimitError);
    expect(() => queue.enqueueRun({ topicId: historia.id, trigger: 'schedule' })).not.toThrow();
    await queue.whenIdle();
  });

  it('refuses a regeneration past the per-user cap of queued and running runs', async () => {
    const gate = deferred<RunGenerationResult>();
    const queue = createQueue({
      getDb: () => db,
      runner: () => gate.promise,
      audioRunner: async (input) => finished(input),
      now: () => NOW,
      logger: silentLogger,
    });
    const ciencia = createTopic(db, { name: 'Ciencia', days: [1] });
    queue.enqueueRun({ topicId: ia.id, trigger: 'manual' });
    queue.enqueueRun({ topicId: historia.id, trigger: 'manual' });
    queue.enqueueRun({ topicId: ciencia.id, trigger: 'manual' });

    expect(() => queue.enqueueAudioRun(SESSION)).toThrow(RunQueueFullError);
    expect(db.prepare("SELECT COUNT(*) AS n FROM generation_runs WHERE trigger = 'audio'").get()).toEqual({ n: 0 });

    gate.resolve(RESULT);
    await queue.whenIdle();
  });

  it('cancels a queued regeneration without running it, and the queue goes on', async () => {
    const gate = deferred<RunGenerationResult>();
    const audioRunner = vi.fn<AudioRunner>(async (input) => finished(input));
    const queue = createQueue({ getDb: () => db, runner: () => gate.promise, audioRunner, now: () => NOW, logger: silentLogger });
    const topicRun = queue.enqueueRun({ topicId: ia.id, trigger: 'manual' });
    const audio = queue.enqueueAudioRun(SESSION);

    expect(queue.cancelRun(audio.id)).toBe(true);
    expect(getRun(audio.id)).toMatchObject({ status: 'error', error: 'Cancelado' });

    gate.resolve(RESULT);
    await queue.whenIdle();
    expect(audioRunner).not.toHaveBeenCalled();
    expect(getRun(topicRun.id).status).toBe('success');
  });

  it('records a failing regeneration as an error, and the next run still starts', async () => {
    const runner = vi.fn<GenerationRunner>(async () => RESULT);
    const queue = makeAudioQueue(async () => {
      throw new Error('Regeneración del audio fallida: sin red');
    }, runner);

    const audio = queue.enqueueAudioRun(SESSION);
    const topicRun = queue.enqueueRun({ topicId: ia.id, trigger: 'manual' });
    await queue.whenIdle();

    expect(getRun(audio.id)).toMatchObject({ status: 'error', error: 'Regeneración del audio fallida: sin red' });
    expect(getRun(topicRun.id).status).toBe('success');
  });
});
