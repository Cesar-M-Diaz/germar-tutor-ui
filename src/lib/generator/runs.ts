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
import { cutText, redactSecrets, SHORT_ERROR_MAX_CHARS } from '../logSafe';

const RUN_COLUMNS =
  'id, topic_id, topic_name, trigger, status, step, session_date, session_topic, error, log, started_at, finished_at';

/** Cap on a run's log (characters); the tail is kept. */
export const RUN_LOG_MAX_CHARS = 20_000;
/** A log line never exceeds this length (prevents a single line from wiping the log). */
const LOG_LINE_MAX_CHARS = 2000;
export const INTERRUPTED_RUN_ERROR = 'Interrumpido (reinicio del servidor)';
/** Error of a run the user cancelled (queued or in progress). */
export const RUN_CANCELLED_ERROR = 'Cancelado';
/** Error of a run that passed its deadline (MAX_RUN_MS in queue.ts). */
export const RUN_TIMEOUT_ERROR = 'Tiempo máximo superado (20 min)';
/**
 * Interrupted scheduled runs of a topic on one session day after which the topic counts as covered.
 * The first interruption is retried once; if the retry is interrupted too, the day is covered, so a
 * run that itself crashes the VM (out of memory, say) is not retried forever.
 */
export const MAX_INTERRUPTED_SCHEDULED_RUNS_PER_DAY = 2;

/** A scheduled run of that topic already exists for that date (partial unique index). */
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
  /** Topic runs only: the audio regenerations are created by createAudioRun. */
  trigger: Exclude<GenerationTrigger, 'audio'>;
  sessionDate: string;
  userId?: string;
}

export interface FinishRunInput {
  status: Exclude<GenerationStatus, 'running'>;
  error?: string | null;
  sessionTopic?: string | null;
}

export interface LogOptions {
  /** Instant of the line (defaults to now). */
  now?: Date;
  /** Time zone for the HH:MM:SS time (defaults to the server's). */
  timeZone?: string;
}

function isScheduleConflict(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const code = (err as Error & { code?: string }).code;
  return code === 'SQLITE_CONSTRAINT_UNIQUE' && err.message.includes('generation_runs.topic_id');
}

/**
 * Creates a run in state 'running' with step NULL (the UI shows it as "En cola",
 * i.e. "queued"). A 'schedule' run for a topic and date throws AlreadyScheduledError while
 * another scheduled run of that topic and date is not interrupted; an interrupted one does not
 * count, so its retry can be created.
 */
/** A run queued (state 'running', step NULL) with the given identity; its id and start time are new. */
function newRun(
  fields: Pick<GenerationRun, 'topic_id' | 'topic_name' | 'trigger' | 'session_date' | 'session_topic'>,
): GenerationRun {
  return {
    id: uuidv4(),
    ...fields,
    status: 'running',
    step: null,
    error: null,
    log: '',
    started_at: Date.now(),
    finished_at: null,
  };
}

function insertRun(db: DatabaseType, run: GenerationRun, userId: string): void {
  db.prepare(`
      INSERT INTO generation_runs (
        id, user_id, topic_id, topic_name, trigger, status, step, session_date,
        session_topic, error, log, started_at, finished_at
      ) VALUES (
        @id, @user_id, @topic_id, @topic_name, @trigger, @status, @step, @session_date,
        @session_topic, @error, @log, @started_at, @finished_at
      )
    `).run({ ...run, user_id: userId });
}

export function createRun(db: DatabaseType, input: CreateRunInput): GenerationRun {
  const run = newRun({
    topic_id: input.topic.id,
    topic_name: input.topic.name,
    trigger: input.trigger,
    session_date: input.sessionDate,
    session_topic: null,
  });

  try {
    insertRun(db, run, input.userId ?? DEFAULT_USER_ID);
  } catch (err) {
    if (input.trigger === 'schedule' && isScheduleConflict(err)) {
      throw new AlreadyScheduledError(input.topic.id, input.sessionDate);
    }
    throw err;
  }

  return run;
}

export interface CreateAudioRunInput {
  /** Date of the session whose audio is regenerated (YYYY-MM-DD). */
  sessionDate: string;
  /** Slug of that session (its `<date>-<sessionTopic>-de.md` is the text read aloud). */
  sessionTopic: string;
  userId?: string;
}

/**
 * Creates the run of an audio regeneration (trigger 'audio'). It has no topic (topic_id NULL), so the
 * scheduler never counts it as covering one; topic_name and session_topic are the session's slug.
 */
export function createAudioRun(db: DatabaseType, input: CreateAudioRunInput): GenerationRun {
  const run = newRun({
    topic_id: null,
    topic_name: input.sessionTopic,
    trigger: 'audio',
    session_date: input.sessionDate,
    session_topic: input.sessionTopic,
  });
  insertRun(db, run, input.userId ?? DEFAULT_USER_ID);
  return run;
}

export function setRunStep(db: DatabaseType, id: string, step: GenerationStep): void {
  db.prepare('UPDATE generation_runs SET step = ? WHERE id = ?').run(step, id);
}

/** Line "HH:MM:SS text\n". Line breaks in the text are turned into spaces. */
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

/** Trims the log to RUN_LOG_MAX_CHARS, keeping the tail and without leaving a line half-written. */
export function capRunLog(log: string): string {
  if (log.length <= RUN_LOG_MAX_CHARS) return log;
  const start = log.length - RUN_LOG_MAX_CHARS;
  const boundary = log.indexOf('\n', start - 1);
  return boundary === -1 ? log.slice(start) : log.slice(boundary + 1);
}

/**
 * Appends a line to the run's log. The line is redacted before the caps apply, so a secret cut by
 * the length limit could not survive in part.
 */
export function appendRunLog(db: DatabaseType, id: string, line: string, options: LogOptions = {}): void {
  const entry = formatLogLine(redactSecrets(line), options.now ?? new Date(), options.timeZone);
  db.transaction(() => {
    const row = db.prepare('SELECT log FROM generation_runs WHERE id = ?').get(id) as
      | { log: string }
      | undefined;
    if (!row) return;
    db.prepare('UPDATE generation_runs SET log = ? WHERE id = ?').run(capRunLog(row.log + entry), id);
  })();
}

/** A run's error as stored: redacted and capped like the messages of toShortError. */
function storedRunError(text: string): string {
  return cutText(redactSecrets(text), SHORT_ERROR_MAX_CHARS);
}

/**
 * Closes a run that is still 'running'. A run that is already closed is not modified
 * (returns false). A success marks step 'done'; an error keeps the last step reached.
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
    error: input.error == null ? null : storedRunError(input.error),
    sessionTopic: input.sessionTopic ?? null,
    finishedAt: Date.now(),
  });
  return result.changes > 0;
}

/** One run of the user, or null when it does not exist or belongs to another user. */
export function getRun(db: DatabaseType, id: string, userId: string): GenerationRun | null {
  const row = db
    .prepare(`SELECT ${RUN_COLUMNS} FROM generation_runs WHERE id = ? AND user_id = ?`)
    .get(id, userId);
  return (row as GenerationRun | undefined) ?? null;
}

/**
 * Manual runs the user created for a session date, whatever their status: failed and
 * cancelled ones count too, since they were still requested. Scheduled runs do not count.
 */
export function countManualRunsOn(db: DatabaseType, sessionDate: string, userId: string): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM generation_runs WHERE user_id = ? AND trigger = 'manual' AND session_date = ?`,
    )
    .get(userId, sessionDate) as { n: number };
  return row.n;
}

/**
 * Audio regenerations the user requested since `sinceMs` (epoch ms). Their session_date is the session
 * regenerated, not the day requested, so they are counted by started_at (the daily cap of queue.ts).
 */
export function countAudioRunsSince(db: DatabaseType, userId: string, sinceMs: number): number {
  const row = db
    .prepare(`SELECT COUNT(*) AS n FROM generation_runs WHERE user_id = ? AND trigger = 'audio' AND started_at >= ?`)
    .get(userId, sinceMs) as { n: number };
  return row.n;
}

/** The audio regeneration of a session that is queued or running, or null when there is none. */
export function getRunningAudioRun(
  db: DatabaseType,
  userId: string,
  sessionDate: string,
  sessionTopic: string,
): GenerationRun | null {
  const row = db
    .prepare(`SELECT ${RUN_COLUMNS} FROM generation_runs
              WHERE user_id = ? AND trigger = 'audio' AND status = 'running'
                AND session_date = ? AND session_topic = ?
              ORDER BY started_at ASC, rowid ASC LIMIT 1`)
    .get(userId, sessionDate, sessionTopic);
  return (row as GenerationRun | undefined) ?? null;
}

/** The user's most recent runs first (limit defaults to 20). */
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

/** Run in progress (queued or executing), for the given topic or for any of the user's topics. */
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
 * Marks as errors the runs that were still 'running' when the process started
 * (crash or redeploy). Returns how many it changed. Without this, a topic would
 * stay blocked (409).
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

/**
 * The user's topics already covered on a session date, so the scheduler does not start them again.
 * Any scheduled run covers its topic, except one interrupted by a restart: that one is retried once,
 * and the day is covered only after MAX_INTERRUPTED_SCHEDULED_RUNS_PER_DAY interruptions. A manual run
 * covers the topic when it succeeded or is still running (a failed one does not count).
 */
export function getScheduledTopicIds(db: DatabaseType, sessionDate: string, userId: string): Set<string> {
  // One row per topic of the user, so the result is bounded by MAX_TOPICS_PER_USER.
  const rows = db
    .prepare(`
      SELECT topic_id,
        SUM(CASE WHEN trigger = 'schedule' AND status = 'error' AND error = @interruptedError THEN 1 ELSE 0 END)
          AS interrupted,
        SUM(CASE WHEN trigger = 'schedule' AND status = 'error' AND error = @interruptedError THEN 0 ELSE 1 END)
          AS covering
      FROM generation_runs
      WHERE user_id = @userId AND session_date = @sessionDate AND topic_id IS NOT NULL
        AND (
          trigger = 'schedule'
          -- A successful (or running) manual generation that day already covers the topic:
          -- the scheduler does not duplicate it with a "-2" session. A failed manual one does not count.
          OR (trigger = 'manual' AND status IN ('success', 'running'))
        )
      GROUP BY topic_id
    `)
    .all({ userId, sessionDate, interruptedError: INTERRUPTED_RUN_ERROR }) as {
    topic_id: string;
    interrupted: number;
    covering: number;
  }[];
  return new Set(
    rows
      .filter((row) => row.covering > 0 || row.interrupted >= MAX_INTERRUPTED_SCHEDULED_RUNS_PER_DAY)
      .map((row) => row.topic_id),
  );
}

/** Finished runs older than this are purged (by finished_at, or started_at when that is null). */
export const RUN_RETENTION_DAYS = 90;
/** Each user keeps at most this many finished runs: the newest ones. */
export const MAX_FINISHED_RUNS_PER_USER = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Users whose runs the purge visits in one pass (a bound for the enumeration, rule 3). */
const MAX_PURGE_USERS = 10_000;

/**
 * Users that have runs: the purge's user enumeration, the run-history counterpart of the
 * scheduler's (listTopicUserIds). Every other query of the purge filters by one of these ids.
 */
function listRunUserIds(db: DatabaseType): string[] {
  const rows = db
    .prepare('SELECT DISTINCT user_id FROM generation_runs ORDER BY user_id ASC LIMIT ?')
    .all(MAX_PURGE_USERS) as { user_id: string }[];
  return rows.map((row) => row.user_id);
}

/**
 * Deletes, for each user, the finished runs (not queued or running) older than RUN_RETENTION_DAYS
 * and the finished runs beyond the newest MAX_FINISHED_RUNS_PER_USER. A queued run is stored as
 * 'running' (see createRun), so it is never deleted. Each DELETE filters by user_id (Security
 * rule 1). Returns how many runs it deleted.
 */
export function purgeOldRuns(db: DatabaseType, now: Date): number {
  const cutoff = now.getTime() - RUN_RETENTION_DAYS * DAY_MS;
  const purgeUser = db.prepare(`
    DELETE FROM generation_runs
    WHERE user_id = @userId
      AND status <> 'running'
      AND (
        COALESCE(finished_at, started_at) < @cutoff
        OR id IN (
          SELECT id FROM generation_runs
          WHERE user_id = @userId AND status <> 'running'
          ORDER BY COALESCE(finished_at, started_at) DESC, rowid DESC
          LIMIT -1 OFFSET @keep
        )
      )
  `);
  let deleted = 0;
  db.transaction(() => {
    for (const userId of listRunUserIds(db)) {
      deleted += purgeUser.run({ userId, cutoff, keep: MAX_FINISHED_RUNS_PER_USER }).changes;
    }
  })();
  return deleted;
}
