import type { Database as DatabaseType } from 'better-sqlite3';
import type {
  GenerationRun,
  GenerationTrigger,
  RunGenerationInput,
  RunGenerationResult,
} from '../../types/generation';
import { DEFAULT_USER_ID, isOwnerUser } from '../auth/user';
import { getDb } from '../database';
import { getUserPreferences } from '../preferences';
import { getTopic } from './topics';
import { getGenerationSettings, sessionDateFor } from './settings';
import {
  appendRunLog,
  countManualRunsOn,
  createRun,
  finishRun,
  getRunningRun,
  recoverInterruptedRuns,
  RUN_CANCELLED_ERROR,
  RUN_TIMEOUT_ERROR,
  setRunStep,
  type FinishRunInput,
} from './runs';

/** Runs one user may have queued or running at the same time (RunQueueFullError beyond it). */
export const MAX_ACTIVE_RUNS_PER_USER = 3;
/**
 * Manual runs one user may request per session day, failed or cancelled ones included
 * (DailyManualLimitError beyond it). Scheduled runs do not count.
 */
export const MAX_MANUAL_RUNS_PER_DAY = 10;
/** A run is aborted this long after it starts (queued time does not count). */
export const MAX_RUN_MS = 20 * 60_000;

/** The topic does not exist (or was deleted). The API responds 404. */
export class TopicNotFoundError extends Error {
  readonly topicId: string;

  constructor(topicId: string) {
    super(`Topic not found: ${topicId}`);
    this.name = 'TopicNotFoundError';
    this.topicId = topicId;
  }
}

/** A run is already in progress for that topic. The API responds 409. */
export class TopicBusyError extends Error {
  readonly topicId: string;

  constructor(topicId: string) {
    super(`A generation is already running for topic ${topicId}`);
    this.name = 'TopicBusyError';
    this.topicId = topicId;
  }
}

/** The user already has MAX_ACTIVE_RUNS_PER_USER runs queued or running. The API responds 429. */
export class RunQueueFullError extends Error {
  readonly limit: number;

  constructor(limit: number) {
    super(`A user can have at most ${limit} runs queued or running`);
    this.name = 'RunQueueFullError';
    this.limit = limit;
  }
}

/** The user already requested MAX_MANUAL_RUNS_PER_DAY manual runs today. The API responds 429. */
export class DailyManualLimitError extends Error {
  readonly limit: number;

  constructor(limit: number) {
    super(`A user can request at most ${limit} manual runs per day`);
    this.name = 'DailyManualLimitError';
    this.limit = limit;
  }
}

/** Abort reason of a run that passed its deadline, so the deadline is told apart from a user cancel. */
export class RunDeadlineError extends Error {
  readonly maxRunMs: number;

  constructor(maxRunMs: number) {
    super(`The run exceeded its ${maxRunMs} ms deadline`);
    this.name = 'RunDeadlineError';
    this.maxRunMs = maxRunMs;
  }
}

export type GenerationRunner = (input: RunGenerationInput) => Promise<RunGenerationResult>;

export interface EnqueueRunInput {
  topicId: string;
  trigger: GenerationTrigger;
  userId?: string;
}

export interface GenerationLogger {
  info(message: string): void;
  error(message: string, err?: unknown): void;
}

export interface GenerationQueueOptions {
  getDb: () => DatabaseType;
  runner: GenerationRunner;
  now?: () => Date;
  logger?: GenerationLogger;
  /** Deadline of one run, counted from its start (defaults to MAX_RUN_MS; tests inject a short one). */
  maxRunMs?: number;
  /** Owners are served before other users (defaults to isOwnerUser). */
  isOwner?: (userId: string) => boolean;
}

export interface GenerationQueue {
  /**
   * Creates the run (status 'running', step NULL) and processes it in the background.
   * Throws, without creating anything: TopicNotFoundError, TopicBusyError (manual runs),
   * DailyManualLimitError (manual runs) or RunQueueFullError.
   */
  enqueueRun(input: EnqueueRunInput): GenerationRun;
  /** Removes a pending run or aborts the one in progress. False if it is not in the queue. */
  cancelRun(runId: string): boolean;
  /** Resolves when no pending or in-progress run is left. */
  whenIdle(): Promise<void>;
}

const SHORT_ERROR_MAX_CHARS = 300;
const MIN_SECRET_LENGTH = 8;
/** Environment variable names whose value must not appear in a saved message. */
const SECRET_ENV_NAME = /KEY|TOKEN|SECRET|PASS/i;

function redactSecrets(text: string): string {
  let redacted = text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[redacted]');
  for (const [name, value] of Object.entries(process.env)) {
    if (!value || value.length < MIN_SECRET_LENGTH || !SECRET_ENV_NAME.test(name)) continue;
    if (redacted.includes(value)) redacted = redacted.split(value).join('[redacted]');
  }
  return redacted;
}

/** Short message for the run: first line, no secrets and no stack traces. */
export function toShortError(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const firstLine = raw.split(/\r?\n/, 1)[0].trim();
  const text = redactSecrets(firstLine);
  if (!text) return 'Error desconocido al generar la sesión';
  return text.length > SHORT_ERROR_MAX_CHARS ? `${text.slice(0, SHORT_ERROR_MAX_CHARS - 1)}…` : text;
}

/**
 * Index in `pending` (arrival order) of the job to run next, or -1 when nothing is pending.
 * The owner's oldest job goes first. Otherwise the user served least recently takes the
 * turn, and that user's oldest job runs. `lastServed` maps a user to the sequence number of
 * their last served job; a user missing from it was never served, so counts as least recent.
 * Ties go to the job that arrived first.
 */
export function pickNextJob<T extends { userId: string }>(
  pending: readonly T[],
  lastServed: ReadonlyMap<string, number>,
  isOwner: (userId: string) => boolean,
): number {
  if (pending.length === 0) return -1;
  const ownerJob = pending.findIndex((job) => isOwner(job.userId));
  if (ownerJob !== -1) return ownerJob;
  let best = 0;
  for (let index = 1; index < pending.length; index += 1) {
    const bestServed = lastServed.get(pending[best].userId) ?? 0;
    if ((lastServed.get(pending[index].userId) ?? 0) < bestServed) best = index;
  }
  return best;
}

interface Job {
  runId: string;
  userId: string;
  topicId: string;
  sessionDate: string;
  controller: AbortController;
}

/** Error recorded for a run whose signal was aborted: the deadline, or else a user cancel. */
function abortedRunError(job: Job): string {
  return job.controller.signal.reason instanceof RunDeadlineError ? RUN_TIMEOUT_ERROR : RUN_CANCELLED_ERROR;
}

/**
 * Queue with one run at a time. The caller receives the run at once; it is processed in
 * the background, and the next run is picked by pickNextJob (owner first, then turns
 * between users). Each user has at most MAX_ACTIVE_RUNS_PER_USER runs queued or running.
 * Each run has a deadline of maxRunMs from its start. An error in one run never stops the queue.
 */
export function createQueue(options: GenerationQueueOptions): GenerationQueue {
  const { getDb, runner } = options;
  const now = options.now ?? (() => new Date());
  const logger: GenerationLogger = options.logger ?? console;
  const maxRunMs = options.maxRunMs ?? MAX_RUN_MS;
  const isOwner = options.isOwner ?? isOwnerUser;
  const pending: Job[] = [];
  const lastServed = new Map<string, number>();
  let servedCount = 0;
  let active: Job | null = null;
  let draining: Promise<void> | null = null;

  function recordFinish(runId: string, input: FinishRunInput): void {
    try {
      finishRun(getDb(), runId, input);
    } catch (err) {
      logger.error(`[generator] could not close run ${runId}`, err);
    }
  }

  function safely(action: () => void, what: string): void {
    try {
      action();
    } catch (err) {
      logger.error(`[generator] could not ${what}`, err);
    }
  }

  async function runJob(job: Job): Promise<void> {
    active = job;
    // The deadline starts with the run and is cleared when the run ends, whatever the outcome.
    const deadline = setTimeout(() => {
      logger.info(`[generator] run ${job.runId} reached its ${maxRunMs} ms deadline and is aborted`);
      job.controller.abort(new RunDeadlineError(maxRunMs));
    }, maxRunMs);
    deadline.unref();
    try {
      const db = getDb();
      const topic = getTopic(db, job.topicId, job.userId);
      if (!topic) throw new Error('El tema se eliminó antes de generarse');
      const settings = getGenerationSettings(db, job.userId);
      // The user's base language: decides whether the reference text is `-es.md` or `-en.md`.
      const baseLanguage = getUserPreferences(db, job.userId).baseLanguage;
      logger.info(`[generator] starting "${topic.name}" (${job.sessionDate}, run ${job.runId})`);

      const result = await runner({
        runId: job.runId,
        userId: job.userId,
        topic,
        settings,
        baseLanguage,
        sessionDate: job.sessionDate,
        onStep: (step) => safely(() => setRunStep(getDb(), job.runId, step), 'record the step'),
        log: (line) =>
          safely(
            () => appendRunLog(getDb(), job.runId, line, { now: now(), timeZone: settings.timezone }),
            'record the log',
          ),
        signal: job.controller.signal,
      });

      if (job.controller.signal.aborted) {
        recordFinish(job.runId, { status: 'error', error: abortedRunError(job) });
        return;
      }
      recordFinish(job.runId, { status: 'success', sessionTopic: result.sessionTopic });
      logger.info(`[generator] "${topic.name}" finished as ${result.sessionTopic}`);
    } catch (err) {
      if (job.controller.signal.aborted) {
        recordFinish(job.runId, { status: 'error', error: abortedRunError(job) });
      } else {
        logger.error(`[generator] run ${job.runId} failed`, err);
        recordFinish(job.runId, { status: 'error', error: toShortError(err) });
      }
    } finally {
      clearTimeout(deadline);
      active = null;
    }
  }

  /** Takes the next job (see pickNextJob) and records that its user was served. */
  function takeNext(): Job | undefined {
    const index = pickNextJob(pending, lastServed, isOwner);
    if (index === -1) return undefined;
    const [job] = pending.splice(index, 1);
    servedCount += 1;
    lastServed.set(job.userId, servedCount);
    return job;
  }

  /** Runs of the user that are queued or in progress (the per-user cap counts them). */
  function activeRunsOf(userId: string): number {
    let count = active?.userId === userId ? 1 : 0;
    for (const job of pending) {
      if (job.userId === userId) count += 1;
    }
    return count;
  }

  async function drain(): Promise<void> {
    for (let job = takeNext(); job; job = takeNext()) {
      await runJob(job);
    }
  }

  function kick(): void {
    if (draining) return;
    draining = drain()
      .catch((err: unknown) => logger.error('[generator] unexpected error in the queue', err))
      .finally(() => {
        draining = null;
        if (pending.length > 0) kick();
      });
  }

  function enqueueRun({ topicId, trigger, userId = DEFAULT_USER_ID }: EnqueueRunInput): GenerationRun {
    const db = getDb();
    const topic = getTopic(db, topicId, userId);
    if (!topic) throw new TopicNotFoundError(topicId);
    if (trigger === 'manual' && getRunningRun(db, topicId, userId)) throw new TopicBusyError(topicId);

    const settings = getGenerationSettings(db, userId);
    const sessionDate = sessionDateFor(now(), settings.timezone);
    if (trigger === 'manual' && countManualRunsOn(db, sessionDate, userId) >= MAX_MANUAL_RUNS_PER_DAY) {
      throw new DailyManualLimitError(MAX_MANUAL_RUNS_PER_DAY);
    }
    if (activeRunsOf(userId) >= MAX_ACTIVE_RUNS_PER_USER) {
      throw new RunQueueFullError(MAX_ACTIVE_RUNS_PER_USER);
    }

    const run = createRun(db, { topic, trigger, sessionDate, userId });
    pending.push({ runId: run.id, userId, topicId, sessionDate, controller: new AbortController() });
    kick();
    return run;
  }

  function cancelRun(runId: string): boolean {
    const queuedAt = pending.findIndex((job) => job.runId === runId);
    if (queuedAt !== -1) {
      const [job] = pending.splice(queuedAt, 1);
      job.controller.abort();
      recordFinish(runId, { status: 'error', error: RUN_CANCELLED_ERROR });
      return true;
    }
    const current = active;
    if (current && current.runId === runId) {
      // The run is recorded as finished when the pipeline notices the abort.
      current.controller.abort();
      return true;
    }
    return false;
  }

  async function whenIdle(): Promise<void> {
    while (draining) await draining;
  }

  return { enqueueRun, cancelRun, whenIdle };
}

/** Real pipeline, imported on the first run so it is not loaded in tests or at startup. */
const runPipeline: GenerationRunner = async (input) => {
  const { runGeneration } = await import('./pipeline');
  return runGeneration(input);
};

const QUEUE_STATE_KEY = '__germarGenerationQueue__';

/**
 * The process-wide queue (globalThis avoids two queues after an HMR in dev). Its first
 * use marks the 'running' runs of a previous process as interrupted, so they do not
 * block topics with 409.
 */
function defaultQueue(): GenerationQueue {
  const state = globalThis as unknown as Record<string, GenerationQueue | undefined>;
  let queue = state[QUEUE_STATE_KEY];
  if (!queue) {
    try {
      recoverInterruptedRuns(getDb());
    } catch (err) {
      console.error('[generator] could not recover the interrupted runs', err);
    }
    queue = createQueue({ getDb, runner: runPipeline });
    state[QUEUE_STATE_KEY] = queue;
  }
  return queue;
}

export function enqueueRun(input: EnqueueRunInput): GenerationRun {
  return defaultQueue().enqueueRun(input);
}

export function cancelRun(runId: string): boolean {
  return defaultQueue().cancelRun(runId);
}

/** Waits until the process queue is empty (tests and orderly shutdown). */
export function waitForGenerationIdle(): Promise<void> {
  return defaultQueue().whenIdle();
}
