import type { Database as DatabaseType } from 'better-sqlite3';
import type {
  GenerationRun,
  GenerationStep,
  GenerationTrigger,
  RegenerateAudioInput,
  RegenerateAudioResult,
  RunGenerationInput,
  RunGenerationResult,
} from '../../types/generation';
import { DEFAULT_USER_ID, isOwnerUser } from '../auth/user';
import { getDb } from '../database';
import { getUserPreferences } from '../preferences';
import { getTopic } from './topics';
import { getGenerationSettings, sessionDateFor, sessionDayStart } from './settings';
import {
  appendRunLog,
  countAudioRunsSince,
  countManualRunsOn,
  createAudioRun,
  createRun,
  finishRun,
  getRunningAudioRun,
  getRunningRun,
  recoverInterruptedRuns,
  RUN_CANCELLED_ERROR,
  RUN_TIMEOUT_ERROR,
  setRunStep,
  type FinishRunInput,
} from './runs';
import { errorLine, logError, toShortError } from '../logSafe';

export { toShortError };

/** Runs one user may have queued or running at the same time (RunQueueFullError beyond it). */
export const MAX_ACTIVE_RUNS_PER_USER = 3;
/**
 * Manual runs one user may request per session day, failed or cancelled ones included
 * (DailyManualLimitError beyond it). Scheduled runs do not count; audio regenerations do.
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

/** The session's audio is already queued or being regenerated. The API responds 409. */
export class AudioRunBusyError extends Error {
  readonly sessionDate: string;
  readonly sessionTopic: string;

  constructor(sessionDate: string, sessionTopic: string) {
    super(`An audio regeneration is already queued or running for ${sessionDate}/${sessionTopic}`);
    this.name = 'AudioRunBusyError';
    this.sessionDate = sessionDate;
    this.sessionTopic = sessionTopic;
  }
}

export type GenerationRunner = (input: RunGenerationInput) => Promise<RunGenerationResult>;
export type AudioRunner = (input: RegenerateAudioInput) => Promise<RegenerateAudioResult>;

export interface EnqueueRunInput {
  topicId: string;
  trigger: Exclude<GenerationTrigger, 'audio'>;
  userId?: string;
}

export interface EnqueueAudioInput {
  sessionDate: string;
  sessionTopic: string;
  userId?: string;
}

/**
 * Operator log of the queue. `error` receives one line already formatted by errorLine, so no
 * error object reaches the console.
 */
export interface GenerationLogger {
  info(message: string): void;
  error(message: string): void;
}

export interface GenerationQueueOptions {
  getDb: () => DatabaseType;
  runner: GenerationRunner;
  /** Audio regenerations (defaults to pipeline.ts regenerateSessionAudio). */
  audioRunner?: AudioRunner;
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
  /**
   * Creates the audio regeneration of a session (trigger 'audio', no topic) and queues it.
   * Throws, without creating anything: AudioRunBusyError, DailyManualLimitError or RunQueueFullError.
   */
  enqueueAudioRun(input: EnqueueAudioInput): GenerationRun;
  /** Removes a pending run or aborts the one in progress. False if it is not in the queue. */
  cancelRun(runId: string): boolean;
  /** Resolves when no pending or in-progress run is left. */
  whenIdle(): Promise<void>;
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

interface JobBase {
  runId: string;
  userId: string;
  sessionDate: string;
  controller: AbortController;
}

/** A topic run: its topic is read when it starts. */
interface TopicJob extends JobBase {
  kind: 'topic';
  topicId: string;
}

/** An audio regeneration of a session (`sessionDate` is the session's date). */
interface AudioJob extends JobBase {
  kind: 'audio';
  sessionTopic: string;
}

type Job = TopicJob | AudioJob;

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
  const audioRunner = options.audioRunner ?? runAudio;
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
      logger.error(errorLine('[generator] could not close run', runId, err));
    }
  }

  function safely(action: () => void, what: string): void {
    try {
      action();
    } catch (err) {
      logger.error(errorLine(`[generator] could not ${what}`, '', err));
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
      const settings = getGenerationSettings(db, job.userId);
      const hooks = {
        onStep: (step: GenerationStep) => safely(() => setRunStep(getDb(), job.runId, step), 'record the step'),
        log: (line: string) =>
          safely(
            () => appendRunLog(getDb(), job.runId, line, { now: now(), timeZone: settings.timezone }),
            'record the log',
          ),
        signal: job.controller.signal,
      };

      let outcome: { sessionTopic: string; label: string };
      if (job.kind === 'topic') {
        const topic = getTopic(db, job.topicId, job.userId);
        if (!topic) throw new Error('El tema se eliminó antes de generarse');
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
          ...hooks,
        });
        outcome = { sessionTopic: result.sessionTopic, label: `"${topic.name}"` };
      } else {
        logger.info(
          `[generator] regenerating the audio of ${job.sessionDate}/${job.sessionTopic} (run ${job.runId})`,
        );
        const result = await audioRunner({
          runId: job.runId,
          userId: job.userId,
          sessionDate: job.sessionDate,
          sessionTopic: job.sessionTopic,
          settings,
          ...hooks,
        });
        outcome = { sessionTopic: result.sessionTopic, label: `audio of ${job.sessionTopic}` };
      }

      if (job.controller.signal.aborted) {
        recordFinish(job.runId, { status: 'error', error: abortedRunError(job) });
        return;
      }
      recordFinish(job.runId, { status: 'success', sessionTopic: outcome.sessionTopic });
      logger.info(`[generator] ${outcome.label} finished as ${outcome.sessionTopic}`);
    } catch (err) {
      if (job.controller.signal.aborted) {
        recordFinish(job.runId, { status: 'error', error: abortedRunError(job) });
      } else {
        logger.error(errorLine('[generator] run failed', job.runId, err));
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

  /**
   * Manual runs the user requested today, the count behind MAX_MANUAL_RUNS_PER_DAY: topic runs by
   * their session date and audio regenerations by when they were requested.
   */
  function manualRunsToday(db: DatabaseType, userId: string, timeZone: string): number {
    const at = now();
    return (
      countManualRunsOn(db, sessionDateFor(at, timeZone), userId) +
      countAudioRunsSince(db, userId, sessionDayStart(at, timeZone))
    );
  }

  async function drain(): Promise<void> {
    for (let job = takeNext(); job; job = takeNext()) {
      await runJob(job);
    }
  }

  function kick(): void {
    if (draining) return;
    draining = drain()
      .catch((err: unknown) => logger.error(errorLine('[generator] unexpected error in the queue', '', err)))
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
    if (trigger === 'manual' && manualRunsToday(db, userId, settings.timezone) >= MAX_MANUAL_RUNS_PER_DAY) {
      throw new DailyManualLimitError(MAX_MANUAL_RUNS_PER_DAY);
    }
    if (activeRunsOf(userId) >= MAX_ACTIVE_RUNS_PER_USER) {
      throw new RunQueueFullError(MAX_ACTIVE_RUNS_PER_USER);
    }

    const run = createRun(db, { topic, trigger, sessionDate, userId });
    pending.push({
      kind: 'topic',
      runId: run.id,
      userId,
      topicId,
      sessionDate,
      controller: new AbortController(),
    });
    kick();
    return run;
  }

  function enqueueAudioRun({
    sessionDate,
    sessionTopic,
    userId = DEFAULT_USER_ID,
  }: EnqueueAudioInput): GenerationRun {
    const db = getDb();
    if (getRunningAudioRun(db, userId, sessionDate, sessionTopic)) {
      throw new AudioRunBusyError(sessionDate, sessionTopic);
    }

    const settings = getGenerationSettings(db, userId);
    if (manualRunsToday(db, userId, settings.timezone) >= MAX_MANUAL_RUNS_PER_DAY) {
      throw new DailyManualLimitError(MAX_MANUAL_RUNS_PER_DAY);
    }
    if (activeRunsOf(userId) >= MAX_ACTIVE_RUNS_PER_USER) {
      throw new RunQueueFullError(MAX_ACTIVE_RUNS_PER_USER);
    }

    const run = createAudioRun(db, { sessionDate, sessionTopic, userId });
    pending.push({
      kind: 'audio',
      runId: run.id,
      userId,
      sessionDate,
      sessionTopic,
      controller: new AbortController(),
    });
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

  return { enqueueRun, enqueueAudioRun, cancelRun, whenIdle };
}

/** Real pipeline, imported on the first run so it is not loaded in tests or at startup. */
const runPipeline: GenerationRunner = async (input) => {
  const { runGeneration } = await import('./pipeline');
  return runGeneration(input);
};

/** Real audio regeneration (pipeline.ts), imported on the first run like the pipeline. */
const runAudio: AudioRunner = async (input) => {
  const { regenerateSessionAudio } = await import('./pipeline');
  return regenerateSessionAudio(input);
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
      logError('[generator] could not recover the interrupted runs', '', err);
    }
    queue = createQueue({ getDb, runner: runPipeline, audioRunner: runAudio });
    state[QUEUE_STATE_KEY] = queue;
  }
  return queue;
}

export function enqueueRun(input: EnqueueRunInput): GenerationRun {
  return defaultQueue().enqueueRun(input);
}

export function enqueueAudioRun(input: EnqueueAudioInput): GenerationRun {
  return defaultQueue().enqueueAudioRun(input);
}

export function cancelRun(runId: string): boolean {
  return defaultQueue().cancelRun(runId);
}

/** Waits until the process queue is empty (tests and orderly shutdown). */
export function waitForGenerationIdle(): Promise<void> {
  return defaultQueue().whenIdle();
}
