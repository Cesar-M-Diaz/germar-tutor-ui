import type { Database as DatabaseType } from 'better-sqlite3';
import { v4 as uuidv4 } from 'uuid';
import type {
  GenerationRun,
  GenerationStatus,
  GenerationStep,
  GenerationTopic,
  GenerationTrigger,
} from '../../types/generation';
import { DEFAULT_USER_ID } from '../auth/user';

const RUN_COLUMNS =
  'id, topic_id, topic_name, trigger, status, step, session_date, session_topic, error, log, started_at, finished_at';

/** Tope del log de un run (caracteres); se conserva la cola. */
export const RUN_LOG_MAX_CHARS = 20_000;
/** Una línea de log no supera esta longitud (evita que una sola línea vacíe el log). */
const LOG_LINE_MAX_CHARS = 2000;
export const INTERRUPTED_RUN_ERROR = 'Interrumpido (reinicio del servidor)';

/** Ya existe un run programado de ese tema para esa fecha (índice único parcial). */
export class AlreadyScheduledError extends Error {
  readonly topicId: string;
  readonly sessionDate: string;

  constructor(topicId: string, sessionDate: string) {
    super(`Topic ${topicId} already has a scheduled run for ${sessionDate}`);
    this.name = 'AlreadyScheduledError';
    this.topicId = topicId;
    this.sessionDate = sessionDate;
  }
}

export interface CreateRunInput {
  topic: Pick<GenerationTopic, 'id' | 'name'>;
  trigger: GenerationTrigger;
  sessionDate: string;
  userId?: string;
}

export interface FinishRunInput {
  status: Exclude<GenerationStatus, 'running'>;
  error?: string | null;
  sessionTopic?: string | null;
}

export interface LogOptions {
  /** Instante de la línea (por defecto, ahora). */
  now?: Date;
  /** Zona para la hora HH:MM:SS (por defecto, la del servidor). */
  timeZone?: string;
}

function isScheduleConflict(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as Error & { code?: string }).code;
  return code === 'SQLITE_CONSTRAINT_UNIQUE' && err.message.includes('generation_runs.topic_id');
}

/**
 * Crea un run en estado 'running' con step NULL (la UI lo muestra como "En cola").
 * Un run 'schedule' duplicado para el mismo tema y fecha lanza AlreadyScheduledError.
 */
export function createRun(db: DatabaseType, input: CreateRunInput): GenerationRun {
  const userId = input.userId ?? DEFAULT_USER_ID;
  const run: GenerationRun = {
    id: uuidv4(),
    topic_id: input.topic.id,
    topic_name: input.topic.name,
    trigger: input.trigger,
    status: 'running',
    step: null,
    session_date: input.sessionDate,
    session_topic: null,
    error: null,
    log: '',
    started_at: Date.now(),
    finished_at: null,
  };

  try {
    db.prepare(`
      INSERT INTO generation_runs (
        id, user_id, topic_id, topic_name, trigger, status, step, session_date,
        session_topic, error, log, started_at, finished_at
      ) VALUES (
        @id, @user_id, @topic_id, @topic_name, @trigger, @status, @step, @session_date,
        @session_topic, @error, @log, @started_at, @finished_at
      )
    `).run({ ...run, user_id: userId });
  } catch (err) {
    if (input.trigger === 'schedule' && isScheduleConflict(err)) {
      throw new AlreadyScheduledError(input.topic.id, input.sessionDate);
    }
    throw err;
  }

  return run;
}

export function setRunStep(db: DatabaseType, id: string, step: GenerationStep): void {
  db.prepare('UPDATE generation_runs SET step = ? WHERE id = ?').run(step, id);
}

/** Línea "HH:MM:SS texto\n". Los saltos de línea del texto se convierten en espacios. */
export function formatLogLine(line: string, at: Date, timeZone?: string): string {
  const clock = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).format(at);
  let text = line.replace(/\r?\n/g, ' ');
  if (text.length > LOG_LINE_MAX_CHARS) text = `${text.slice(0, LOG_LINE_MAX_CHARS - 1)}…`;
  return `${clock} ${text}\n`;
}

/** Recorta el log a RUN_LOG_MAX_CHARS conservando la cola y sin dejar una línea a medias. */
export function capRunLog(log: string): string {
  if (log.length <= RUN_LOG_MAX_CHARS) return log;
  const start = log.length - RUN_LOG_MAX_CHARS;
  const boundary = log.indexOf('\n', start - 1);
  return boundary === -1 ? log.slice(start) : log.slice(boundary + 1);
}

export function appendRunLog(db: DatabaseType, id: string, line: string, options: LogOptions = {}): void {
  const entry = formatLogLine(line, options.now ?? new Date(), options.timeZone);
  db.transaction(() => {
    const row = db.prepare('SELECT log FROM generation_runs WHERE id = ?').get(id) as
      | { log: string }
      | undefined;
    if (!row) return;
    db.prepare('UPDATE generation_runs SET log = ? WHERE id = ?').run(capRunLog(row.log + entry), id);
  })();
}

/**
 * Cierra un run que sigue en 'running'. Un run ya cerrado no se modifica (devuelve
 * false). Un éxito marca step 'done'; un error conserva el último step alcanzado.
 */
export function finishRun(db: DatabaseType, id: string, input: FinishRunInput): boolean {
  const result = db.prepare(`
    UPDATE generation_runs
    SET status = @status,
        error = @error,
        session_topic = COALESCE(@sessionTopic, session_topic),
        step = CASE WHEN @status = 'success' THEN 'done' ELSE step END,
        finished_at = @finishedAt
    WHERE id = @id AND status = 'running'
  `).run({
    id,
    status: input.status,
    error: input.error ?? null,
    sessionTopic: input.sessionTopic ?? null,
    finishedAt: Date.now(),
  });
  return result.changes > 0;
}

/** Runs más recientes primero del usuario (limit por defecto 20). */
export function listRuns(
  db: DatabaseType,
  options: { limit?: number; userId?: string } = {},
): GenerationRun[] {
  const limit = Math.min(100, Math.max(1, Math.trunc(options.limit ?? 20)));
  const userId = options.userId ?? DEFAULT_USER_ID;
  return db
    .prepare(
      `SELECT ${RUN_COLUMNS} FROM generation_runs WHERE user_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?`,
    )
    .all(userId, limit) as GenerationRun[];
}

/** Run en curso (en cola o ejecutándose), del tema indicado o de cualquiera del usuario. */
export function getRunningRun(
  db: DatabaseType,
  topicId?: string,
  userId: string = DEFAULT_USER_ID,
): GenerationRun | null {
  const row =
    topicId === undefined
      ? db
          .prepare(`SELECT ${RUN_COLUMNS} FROM generation_runs WHERE user_id = ? AND status = 'running'
                    ORDER BY started_at ASC, rowid ASC LIMIT 1`)
          .get(userId)
      : db
          .prepare(`SELECT ${RUN_COLUMNS} FROM generation_runs WHERE user_id = ? AND status = 'running' AND topic_id = ?
                    ORDER BY started_at ASC, rowid ASC LIMIT 1`)
          .get(userId, topicId);
  return (row as GenerationRun | undefined) ?? null;
}

/**
 * Marca como error los runs que seguían 'running' al arrancar el proceso (crash o
 * redeploy). Devuelve cuántos cambió. Sin esto, un tema quedaría bloqueado (409).
 */
export function recoverInterruptedRuns(db: DatabaseType): number {
  const result = db
    .prepare(`
      UPDATE generation_runs
      SET status = 'error', error = ?, finished_at = ?
      WHERE status = 'running'
    `)
    .run(INTERRUPTED_RUN_ERROR, Date.now());
  return result.changes;
}

/** Temas del usuario con un run programado ('schedule') para esa fecha de sesión. */
export function getScheduledTopicIds(
  db: DatabaseType,
  sessionDate: string,
  userId: string = DEFAULT_USER_ID,
): Set<string> {
  const rows = db
    .prepare(`
      SELECT DISTINCT topic_id FROM generation_runs
      WHERE user_id = ? AND session_date = ? AND topic_id IS NOT NULL
        AND (
          trigger = 'schedule'
          -- Una generación manual correcta (o en curso) ese día ya cubre el tema:
          -- el scheduler no la duplica con una sesión "-2". Una manual fallida no cuenta.
          OR (trigger = 'manual' AND status IN ('success', 'running'))
        )
    `)
    .all(userId, sessionDate) as { topic_id: string }[];
  return new Set(rows.map((row) => row.topic_id));
}
