import type { Database as DatabaseType } from 'better-sqlite3';
import type { Stats, DayActivity } from '../types/stats';
import { DEFAULT_USER_ID } from './auth/user';

/** Devuelve 'YYYY-MM-DD' en hora local para un epoch ms. */
export function localDay(epochMs: number): string {
  const d = new Date(epochMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Registra un evento de actividad (palabra nueva o repaso) en el log diario.
 * Idempotente por (usuario, día): inserta o incrementa atómicamente (UPSERT).
 */
export function recordActivity(
  db: DatabaseType,
  event: { kind: 'word' | 'review'; at: number },
  userId: string = DEFAULT_USER_ID,
): void {
  const day = localDay(event.at);
  const incWords = event.kind === 'word' ? 1 : 0;
  const incReviews = event.kind === 'review' ? 1 : 0;

  db.prepare(
    `INSERT INTO practice_log (user_id, day, words_added, reviews, first_at, last_at)
     VALUES (@user_id, @day, @incWords, @incReviews, @at, @at)
     ON CONFLICT(user_id, day) DO UPDATE SET
       words_added = words_added + @incWords,
       reviews = reviews + @incReviews,
       last_at = @at`,
  ).run({ user_id: userId, day, incWords, incReviews, at: event.at });
}

/** Total acumulado de palabras guardadas del usuario. */
function countTotalWords(db: DatabaseType, userId: string): number {
  const row = db
    .prepare('SELECT COUNT(*) AS c FROM vocabulary WHERE user_id = ?')
    .get(userId) as { c: number };
  return row.c;
}

/** Suma total de repasos del usuario desde el log. */
function countTotalReviews(db: DatabaseType, userId: string): number {
  const row = db
    .prepare('SELECT COALESCE(SUM(reviews), 0) AS c FROM practice_log WHERE user_id = ?')
    .get(userId) as { c: number };
  return row.c;
}

/**
 * Calcula la racha actual: días consecutivos hacia atrás desde hoy con al menos
 * 1 evento. Si hoy no hay actividad, la racha cuenta desde ayer (no se rompe
 * hasta que pase un día completo sin actividad).
 */
function computeStreak(rows: DayActivity[], today: string, yesterday: string): number {
  if (rows.length === 0) return 0;
  const byDay = new Map(rows.map((r) => [r.day, r]));

  const hasActivity = (day: string) => {
    const r = byDay.get(day);
    return !!r && (r.words_added > 0 || r.reviews > 0);
  };

  // Si hoy no hay actividad todavía, la racha sigue viva desde ayer.
  let cursor = hasActivity(today) ? today : hasActivity(yesterday) ? yesterday : null;
  if (!cursor) return 0;

  let streak = 0;
  const d = new Date(cursor + 'T00:00:00');
  while (hasActivity(localDay(d.getTime()))) {
    streak++;
    d.setDate(d.getDate() - 1);
  }
  return streak;
}

/**
 * Estadísticas agregadas para el dashboard: racha actual, si practicó hoy,
 * totales y los últimos 7 días de actividad (la más reciente primero).
 * La racha se calcula sobre todo el historial de practice_log; la ventana
 * de 7 días aplica únicamente a `last7Days`.
 */
export function getStats(
  db: DatabaseType,
  now: number = Date.now(),
  userId: string = DEFAULT_USER_ID,
): Stats {
  const today = localDay(now);
  const yesterdayObj = new Date(now);
  yesterdayObj.setDate(yesterdayObj.getDate() - 1);
  const yesterday = localDay(yesterdayObj.getTime());

  // Últimos 7 días (incluyendo hoy) desde el log.
  const sevenDaysAgo = new Date(now);
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);
  const since = localDay(sevenDaysAgo.getTime());

  const rows = db
    .prepare(
      `SELECT day, words_added, reviews
       FROM practice_log
       WHERE user_id = ? AND day >= ?
       ORDER BY day ASC`,
    )
    .all(userId, since) as DayActivity[];

  const streakRows = db
    .prepare(
      `SELECT day, words_added, reviews
       FROM practice_log
       WHERE user_id = ?
       ORDER BY day ASC`,
    )
    .all(userId) as DayActivity[];

  const last7Days = [...rows].reverse(); // más reciente primero

  const practicedToday = (() => {
    const r = rows.find((x) => x.day === today);
    return !!r && (r.words_added > 0 || r.reviews > 0);
  })();

  return {
    streak: computeStreak(streakRows, today, yesterday),
    practicedToday,
    totalWords: countTotalWords(db, userId),
    totalReviews: countTotalReviews(db, userId),
    last7Days,
  };
}
