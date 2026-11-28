import type { Database as DatabaseType } from 'better-sqlite3';
import type { GenerationSettings, GenerationTopic, Weekday } from '../../types/generation';
import { getDb } from '../database';
import { getGenerationSettings, sessionDateFor } from './settings';
import { listTopics, listTopicUserIds } from './topics';
import { AlreadyScheduledError, getScheduledTopicIds, recoverInterruptedRuns } from './runs';
import { enqueueRun, TopicNotFoundError } from './queue';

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

/** Día de la semana y minutos desde medianoche del instante `now` en la zona dada. */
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
  /** Ids de temas que ya tienen un run 'schedule' para la fecha de hoy. */
  scheduledRunsToday: Set<string>;
}

/**
 * Temas que toca lanzar ahora: habilitados, con hoy (en settings.timezone) entre
 * sus días, a partir de settings.runAt y sin run programado hoy. Si la máquina
 * estuvo apagada a runAt, el tema se lanza más tarde el mismo día; nunca se
 * recuperan días anteriores.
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
}

/** Un ciclo del scheduler: encola los temas vencidos de cada usuario. Devuelve cuántos encoló. */
export function runSchedulerTick(deps: SchedulerTickDeps = {}): number {
  const db = (deps.getDb ?? getDb)();
  const now = deps.now ? deps.now() : new Date();
  const enqueue = deps.enqueue ?? enqueueRun;

  let queued = 0;
  for (const userId of listTopicUserIds(db)) {
    const settings = getGenerationSettings(db, userId);
    const sessionDate = sessionDateFor(now, settings.timezone);
    const due = computeDueTopics({
      now,
      settings,
      topics: listTopics(db, userId),
      scheduledRunsToday: getScheduledTopicIds(db, sessionDate, userId),
    });

    for (const topic of due) {
      try {
        enqueue(userId === 'default' ? { topicId: topic.id, trigger: 'schedule' } : { topicId: topic.id, trigger: 'schedule', userId });
        queued += 1;
        console.log(`[scheduler] encolado "${topic.name}" para ${sessionDate}`);
      } catch (err) {
        // Otro proceso o un tick anterior ya lo programó, o el tema desapareció: nada que hacer.
        if (err instanceof AlreadyScheduledError || err instanceof TopicNotFoundError) continue;
        console.error(`[scheduler] no se pudo encolar "${topic.name}"`, err);
      }
    }
  }
  return queued;
}

function tickSafely(): void {
  try {
    runSchedulerTick();
  } catch (err) {
    console.error('[scheduler] tick fallido', err);
  }
}

let started = false;

/**
 * Arranca el scheduler una sola vez por proceso: recupera los runs interrumpidos,
 * hace un tick inmediato y luego cada 60 s (timer unref, no retiene el proceso).
 * No hace nada en tests (VITEST) ni con DISABLE_SCHEDULER=1.
 */
export function ensureSchedulerStarted(): void {
  if (process.env.VITEST || process.env.DISABLE_SCHEDULER === '1') return;
  const state = globalThis as unknown as Record<string, boolean | undefined>;
  if (started || state[SCHEDULER_STATE_KEY]) return;
  started = true;
  state[SCHEDULER_STATE_KEY] = true;

  try {
    recoverInterruptedRuns(getDb());
  } catch (err) {
    console.error('[scheduler] no se pudieron recuperar los runs interrumpidos', err);
  }
  tickSafely();
  setInterval(tickSafely, TICK_INTERVAL_MS).unref();
}
