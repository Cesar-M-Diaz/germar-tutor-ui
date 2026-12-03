import type { Database as DatabaseType } from 'better-sqlite3';
import type { GenerationSettings, GenerationTopic, Weekday } from '../../types/generation';
import { type Env, isEmailAllowed } from '../auth/config';
import { isOwnerUser } from '../auth/user';
import { getDb } from '../database';
import { logError } from '../logSafe';
import { getGenerationSettings, sessionDateFor } from './settings';
import { listTopics, listTopicUserIds } from './topics';
import { AlreadyScheduledError, getScheduledTopicIds, purgeOldRuns, recoverInterruptedRuns } from './runs';
import { enqueueRun, MAX_ACTIVE_RUNS_PER_USER, RunQueueFullError, TopicNotFoundError } from './queue';

const TICK_INTERVAL_MS = 60_000;
const SCHEDULER_STATE_KEY = '__germarGenerationScheduler__';
const WEEKDAY_BY_NAME: Record<string, Weekday> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

const clockFormats = new Map<string, Intl.DateTimeFormat>();

function clockFormat(timeZone: string): Intl.DateTimeFormat {
  let format = clockFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    clockFormats.set(timeZone, format);
  }
  return format;
}

/** Day of the week and minutes since midnight of the instant `now` in the given time zone. */
function zonedClock(now: Date, timeZone: string): { weekday: Weekday; minutes: number } {
  const parts = clockFormat(timeZone).formatToParts(now);
  const field = (type: string): string => parts.find((part) => part.type === type)?.value ?? '';
  const weekday = WEEKDAY_BY_NAME[field('weekday')];
  if (weekday === undefined) throw new Error(`Cannot resolve the weekday in ${timeZone}`);
  return { weekday, minutes: Number(field('hour')) * 60 + Number(field('minute')) };
}

function toMinutes(time: string): number {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

export interface DueTopicsInput {
  now: Date;
  settings: GenerationSettings;
  topics: GenerationTopic[];
  /** Ids of topics already covered today (see getScheduledTopicIds). */
  scheduledRunsToday: Set<string>;
}

/**
 * Topics to launch now: enabled, with today (in settings.timezone) among their
 * days, from settings.runAt onwards and not already covered today. If the
 * machine was off at runAt, the topic is launched later the same day; earlier
 * days are never recovered.
 */
export function computeDueTopics({ now, settings, topics, scheduledRunsToday }: DueTopicsInput): GenerationTopic[] {
  const clock = zonedClock(now, settings.timezone);
  if (clock.minutes < toMinutes(settings.runAt)) return [];
  return topics.filter(
    (topic) =>
      topic.enabled &&
      topic.days.includes(clock.weekday) &&
      !scheduledRunsToday.has(topic.id),
  );
}

export interface SchedulerTickDeps {
  getDb?: () => DatabaseType;
  now?: () => Date;
  enqueue?: typeof enqueueRun;
  /** Environment for the access policy (process.env by default). */
  env?: Env;
}

/** userIds whose skip has already been logged in this process (the log is not repeated every minute). */
const skippedUserIds = new Set<string>();

/**
 * The owner always keeps their topics. Any other user has an email as userId, so their
 * topics run only while the access policy admits that email (removed from ALLOWED_EMAILS
 * or public signup switched off: their due topics are skipped, nothing is thrown).
 */
function userMayGenerate(userId: string, env: Env): boolean {
  if (isOwnerUser(userId) || isEmailAllowed(userId, env)) return true;
  if (!skippedUserIds.has(userId)) {
    skippedUserIds.add(userId);
    console.warn('[scheduler] skipped the topics of a user who is no longer allowed by the access policy');
  }
  return false;
}

/** UTC day of the last purge of the old runs in this process. */
let lastPurgeDay: string | null = null;

/**
 * Purges the old runs at most once per UTC day, at start and then from the ticks. A failure is
 * logged, and the purge is not retried until the next day.
 */
function purgeOldRunsOncePerUtcDay(db: DatabaseType, now: Date): void {
  const day = now.toISOString().slice(0, 10);
  if (day === lastPurgeDay) return;
  lastPurgeDay = day;
  try {
    const deleted = purgeOldRuns(db, now);
    if (deleted > 0) console.log(`[scheduler] purged ${deleted} old run(s)`);
  } catch (err) {
    logError('[scheduler] could not purge the old runs', '', err);
  }
}

/** One scheduler cycle: enqueues each user's due topics. Returns how many it enqueued. */
export function runSchedulerTick(deps: SchedulerTickDeps = {}): number {
  const db = (deps.getDb ?? getDb)();
  const now = deps.now ? deps.now() : new Date();
  const enqueue = deps.enqueue ?? enqueueRun;
  const env = deps.env ?? process.env;
  purgeOldRunsOncePerUtcDay(db, now);

  let queued = 0;
  for (const userId of listTopicUserIds(db)) {
    if (!userMayGenerate(userId, env)) continue;
    const settings = getGenerationSettings(db, userId);
    const sessionDate = sessionDateFor(now, settings.timezone);
    const due = computeDueTopics({
      now,
      settings,
      topics: listTopics(db, userId),
      scheduledRunsToday: getScheduledTopicIds(db, sessionDate, userId),
    });

    for (const [index, topic] of due.entries()) {
      try {
        enqueue({ topicId: topic.id, trigger: 'schedule', userId });
        queued += 1;
        console.log(`[scheduler] enqueued "${topic.name}" for ${sessionDate}`);
      } catch (err) {
        if (err instanceof RunQueueFullError) {
          // The user's run slots are full and nothing frees up during this tick: the rest of
          // their due topics wait for a later tick (no run row is created for them).
          console.warn(
            `[scheduler] ${due.length - index} due topic(s) wait: ` +
              `${MAX_ACTIVE_RUNS_PER_USER} runs already queued or running for this user`,
          );
          break;
        }
        // Another process or an earlier tick already scheduled it, or the topic was deleted: nothing to do.
        if (err instanceof AlreadyScheduledError || err instanceof TopicNotFoundError) continue;
        logError('[scheduler] could not enqueue', topic.name, err);
      }
    }
  }
  return queued;
}

function tickSafely(): void {
  try {
    runSchedulerTick();
  } catch (err) {
    logError('[scheduler] tick failed', '', err);
  }
}

let started = false;

/**
 * Starts the scheduler once per process: recovers the interrupted runs, purges the old ones (once
 * per UTC day), does one immediate tick and then one every 60 s (timer unref'd, so it does not keep
 * the process alive). Does nothing in tests (VITEST) or with DISABLE_SCHEDULER=1.
 */
export function ensureSchedulerStarted(): void {
  if (process.env.VITEST || process.env.DISABLE_SCHEDULER === '1') return;
  const state = globalThis as unknown as Record<string, boolean | undefined>;
  if (started || state[SCHEDULER_STATE_KEY]) return;
  started = true;
  state[SCHEDULER_STATE_KEY] = true;

  try {
    const db = getDb();
    recoverInterruptedRuns(db);
    purgeOldRunsOncePerUtcDay(db, new Date());
  } catch (err) {
    logError('[scheduler] could not recover the interrupted runs', '', err);
  }
  tickSafely();
  setInterval(tickSafely, TICK_INTERVAL_MS).unref();
}
