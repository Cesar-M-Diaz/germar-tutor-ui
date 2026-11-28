import type { Database as DatabaseType } from 'better-sqlite3';
import type {
  GenerationRun,
  GenerationTrigger,
  RunGenerationInput,
  RunGenerationResult,
} from '../../types/generation';
import { DEFAULT_USER_ID } from '../auth/user';
import { getDb } from '../database';
import { getUserPreferences } from '../preferences';
import { getTopic } from './topics';
import { getGenerationSettings, sessionDateFor } from './settings';
import {
  appendRunLog,
  createRun,
  finishRun,
  getRunningRun,
  recoverInterruptedRuns,
  setRunStep,
  type FinishRunInput,
} from './runs';

/** El tema no existe (o se eliminó). La API responde 404. */
export class TopicNotFoundError extends Error {
  readonly topicId: string;

  constructor(topicId: string) {
    super(`Topic not found: ${topicId}`);
    this.name = 'TopicNotFoundError';
    this.topicId = topicId;
  }
}

/** Ya hay un run en curso para ese tema. La API responde 409. */
export class TopicBusyError extends Error {
  readonly topicId: string;

  constructor(topicId: string) {
    super(`A generation is already running for topic ${topicId}`);
    this.name = 'TopicBusyError';
    this.topicId = topicId;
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
}

export interface GenerationQueue {
  /** Crea el run (status 'running', step NULL) y lo procesa en segundo plano. */
  enqueueRun(input: EnqueueRunInput): GenerationRun;
  /** Quita un run pendiente o aborta el que está en curso. False si no está en la cola. */
  cancelRun(runId: string): boolean;
  /** Resuelve cuando no queda ningún run pendiente ni en curso. */
  whenIdle(): Promise<void>;
}

const SHORT_ERROR_MAX_CHARS = 300;
const MIN_SECRET_LENGTH = 8;
/** Nombres de variables de entorno cuyo valor no debe aparecer en un mensaje guardado. */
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

/** Mensaje corto para el run: primera línea, sin secretos y sin trazas. */
export function toShortError(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const firstLine = raw.split(/\r?\n/, 1)[0].trim();
  const text = redactSecrets(firstLine);
  if (!text) return 'Error desconocido al generar la sesión';
  return text.length > SHORT_ERROR_MAX_CHARS ? `${text.slice(0, SHORT_ERROR_MAX_CHARS - 1)}…` : text;
}

interface Job {
  runId: string;
  userId: string;
  topicId: string;
  sessionDate: string;
  controller: AbortController;
}

/**
 * Cola FIFO con un solo run a la vez. Los runs se procesan en segundo plano; el
 * llamador recibe el run al instante. Un error de un run nunca para la cola.
 */
export function createQueue(options: GenerationQueueOptions): GenerationQueue {
  const { getDb, runner } = options;
  const now = options.now ?? (() => new Date());
  const logger: GenerationLogger = options.logger ?? console;
  const pending: Job[] = [];
  let active: Job | null = null;
  let draining: Promise<void> | null = null;

  function recordFinish(runId: string, input: FinishRunInput): void {
    try {
      finishRun(getDb(), runId, input);
    } catch (err) {
      logger.error(`[generator] no se pudo cerrar el run ${runId}`, err);
    }
  }

  function safely(action: () => void, what: string): void {
    try {
      action();
    } catch (err) {
      logger.error(`[generator] no se pudo ${what}`, err);
    }
  }

  async function runJob(job: Job): Promise<void> {
    active = job;
    try {
      const db = getDb();
      const topic = getTopic(db, job.topicId, job.userId);
      if (!topic) throw new Error('El tema se eliminó antes de generarse');
      const settings = getGenerationSettings(db, job.userId);
      // Idioma base del usuario: decide si el texto de referencia es `-es.md` o `-en.md`.
      const baseLanguage = getUserPreferences(db, job.userId).baseLanguage;
      logger.info(`[generator] iniciando "${topic.name}" (${job.sessionDate}, run ${job.runId})`);

      const result = await runner({
        runId: job.runId,
        userId: job.userId,
        topic,
        settings,
        baseLanguage,
        sessionDate: job.sessionDate,
        onStep: (step) => safely(() => setRunStep(getDb(), job.runId, step), 'registrar el paso'),
        log: (line) =>
          safely(
            () => appendRunLog(getDb(), job.runId, line, { now: now(), timeZone: settings.timezone }),
            'registrar el log',
          ),
        signal: job.controller.signal,
      });

      if (job.controller.signal.aborted) {
        recordFinish(job.runId, { status: 'error', error: 'Cancelado' });
        return;
      }
      recordFinish(job.runId, { status: 'success', sessionTopic: result.sessionTopic });
      logger.info(`[generator] "${topic.name}" terminado como ${result.sessionTopic}`);
    } catch (err) {
      if (job.controller.signal.aborted) {
        recordFinish(job.runId, { status: 'error', error: 'Cancelado' });
      } else {
        logger.error(`[generator] run ${job.runId} falló`, err);
        recordFinish(job.runId, { status: 'error', error: toShortError(err) });
      }
    } finally {
      active = null;
    }
  }

  async function drain(): Promise<void> {
    while (pending.length > 0) {
      const job = pending.shift() as Job;
      await runJob(job);
    }
  }

  function kick(): void {
    if (draining) return;
    draining = drain()
      .catch((err: unknown) => logger.error('[generator] error inesperado en la cola', err))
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
      recordFinish(runId, { status: 'error', error: 'Cancelado' });
      return true;
    }
    const current = active;
    if (current && current.runId === runId) {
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

/** Pipeline real, importado al primer run para no cargarlo en los tests ni al arrancar. */
const runPipeline: GenerationRunner = async (input) => {
  const { runGeneration } = await import('./pipeline');
  return runGeneration(input);
};

const QUEUE_STATE_KEY = '__germarGenerationQueue__';

/**
 * Cola única del proceso (globalThis evita dos colas tras un HMR en dev). Su primer
 * uso marca como interrumpidos los runs 'running' de un proceso anterior, para que
 * no bloqueen temas con 409.
 */
function defaultQueue(): GenerationQueue {
  const state = globalThis as unknown as Record<string, GenerationQueue | undefined>;
  let queue = state[QUEUE_STATE_KEY];
  if (!queue) {
    try {
      recoverInterruptedRuns(getDb());
    } catch (err) {
      console.error('[generator] no se pudieron recuperar los runs interrumpidos', err);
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

/** Espera a que la cola del proceso quede vacía (tests y apagado ordenado). */
export function waitForGenerationIdle(): Promise<void> {
  return defaultQueue().whenIdle();
}
