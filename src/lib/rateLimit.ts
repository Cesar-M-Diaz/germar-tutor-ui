/**
 * Per-user quotas for the routes that call a paid AI or TTS provider.
 *
 * Each (user, bucket) pair has two windows:
 * - minute: a sliding 60-second window kept in memory (a restart clears it; it is a burst guard);
 * - day: a UTC calendar-day counter in the `ai_usage` table, so it survives restarts.
 *
 * A call is counted only when both windows allow it. Routes validate their input first and
 * call `consumeAiQuota` right before the provider call, so a malformed request spends nothing.
 */
import type { Database as DatabaseType } from 'better-sqlite3';
import { jsonError } from './api';

export type AiBucket = 'chat' | 'comprehension' | 'translate' | 'voice-preview' | 'provider-check' | 'realign';

/** Limits per user and bucket. Generous on purpose: they stop loops and abuse, not normal use. */
export const AI_LIMITS: Readonly<Record<AiBucket, { perMinute: number; perDay: number }>> = {
  chat: { perMinute: 20, perDay: 400 },
  comprehension: { perMinute: 20, perDay: 300 },
  translate: { perMinute: 3, perDay: 30 },
  'voice-preview': { perMinute: 6, perDay: 40 },
  'provider-check': { perMinute: 10, perDay: 100 },
  // Re-alignment decodes audio with ffmpeg (CPU only, no provider call).
  realign: { perMinute: 5, perDay: 30 },
};

export type AiLimitResult =
  | { ok: true }
  | { ok: false; scope: 'minute' | 'day'; retryAfterSeconds: number };

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** Day rows older than this many days are deleted. */
const RETENTION_DAYS = 7;
/** The purge of old rows runs at most once per interval, per process. */
const PURGE_INTERVAL_MS = 60 * 60_000;

/** Timestamps of the calls still inside the minute window, per `userId:bucket`. */
const minuteWindows = new Map<string, number[]>();
let lastPurgeAt: number | null = null;

/** UTC calendar day (YYYY-MM-DD) of an instant. */
function utcDay(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

/** Seconds until the next UTC midnight, at least 1 so that Retry-After is never 0. */
function secondsUntilNextUtcMidnight(now: number): number {
  const date = new Date(now);
  const nextMidnight = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
  return Math.max(1, Math.ceil((nextMidnight - now) / 1000));
}

/** Drops the timestamps that left their window and the keys left empty, so the map stays small. */
function sweepMinuteWindows(now: number): void {
  for (const [key, stamps] of minuteWindows) {
    const live = stamps.filter((at) => now - at < MINUTE_MS);
    if (live.length === 0) minuteWindows.delete(key);
    else minuteWindows.set(key, live);
  }
}

/** Deletes the day rows older than the retention window, at most once per PURGE_INTERVAL_MS. */
function purgeOldUsage(db: DatabaseType, now: number): void {
  if (lastPurgeAt !== null && now - lastPurgeAt < PURGE_INTERVAL_MS) return;
  lastPurgeAt = now;
  db.prepare('DELETE FROM ai_usage WHERE day < ?').run(utcDay(now - RETENTION_DAYS * DAY_MS));
}

/**
 * Takes one unit of the day's cap if one is left. The check and the increment share a
 * transaction, so two concurrent requests cannot both take the last unit.
 */
function takeDailyUnit(
  db: DatabaseType,
  userId: string,
  bucket: AiBucket,
  day: string,
  perDay: number,
): boolean {
  return db.transaction((): boolean => {
    const row = db
      .prepare('SELECT count FROM ai_usage WHERE user_id = ? AND bucket = ? AND day = ?')
      .get(userId, bucket, day) as { count: number } | undefined;
    if ((row?.count ?? 0) >= perDay) return false;
    db.prepare(
      `INSERT INTO ai_usage (user_id, bucket, day, count) VALUES (?, ?, ?, 1)
       ON CONFLICT (user_id, bucket, day) DO UPDATE SET count = count + 1`,
    ).run(userId, bucket, day);
    return true;
  })();
}

/**
 * Counts one call of `userId` in `bucket`. Returns `{ ok: false }` and consumes nothing when
 * the minute window or the day cap is full. The minute window is checked first, then the day.
 */
export function consumeAiQuota(
  db: DatabaseType,
  userId: string,
  bucket: AiBucket,
  now: number = Date.now(),
): AiLimitResult {
  const limits = AI_LIMITS[bucket];
  sweepMinuteWindows(now);
  purgeOldUsage(db, now);

  const key = `${userId}:${bucket}`;
  const stamps = minuteWindows.get(key) ?? [];
  if (stamps.length >= limits.perMinute) {
    const oldest = Math.min(...stamps);
    return {
      ok: false,
      scope: 'minute',
      retryAfterSeconds: Math.max(1, Math.ceil((oldest + MINUTE_MS - now) / 1000)),
    };
  }
  if (!takeDailyUnit(db, userId, bucket, utcDay(now), limits.perDay)) {
    return { ok: false, scope: 'day', retryAfterSeconds: secondsUntilNextUtcMidnight(now) };
  }

  stamps.push(now);
  minuteWindows.set(key, stamps);
  return { ok: true };
}

/** 429 for a refused call: the message the UI shows, and Retry-After in seconds. */
export function aiLimitResponse(result: Extract<AiLimitResult, { ok: false }>): Response {
  const message =
    result.scope === 'minute'
      ? 'Demasiadas peticiones seguidas. Espera unos segundos y vuelve a intentarlo.'
      : 'Has alcanzado el límite diario de uso de la IA para esta función. Vuelve a intentarlo mañana.';
  const response = jsonError(429, message);
  response.headers.set('Retry-After', String(result.retryAfterSeconds));
  return response;
}

/** Tests only: forgets the in-memory minute windows and the purge timer. Day counts live in the DB. */
export function resetAiQuotaMemory(): void {
  minuteWindows.clear();
  lastPurgeAt = null;
}
