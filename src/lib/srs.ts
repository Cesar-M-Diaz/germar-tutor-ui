import type { ReviewGrade } from '../types/vocabulary';

export const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const MIN_EASE = 1.3;
const DEFAULT_EASE = 2.5;

/** Spaced-repetition state persisted on a vocabulary row. */
export interface SrsState {
  ease_factor: number;
  interval_days: number;
  repetitions: number;
  due_at: number | null;
  last_reviewed: number | null;
}

export const FRESH_STATE: SrsState = {
  ease_factor: DEFAULT_EASE,
  interval_days: 0,
  repetitions: 0,
  due_at: null,
  last_reviewed: null,
};

/** Ease deltas per grade (again/hard hurt ease; good is neutral; easy boosts it). */
const EASE_DELTA: Record<ReviewGrade, number> = {
  again: -0.2,
  hard: -0.15,
  good: 0,
  easy: 0.15,
};

/**
 * Interval (days) for a successful `good` review, in classic SM-2 terms: it is
 * derived from the PREVIOUS INTERVAL, never from the repetition count alone.
 *
 * - no previous interval (new card, or one just forgotten): 1 day;
 * - second success: 6 days;
 * - afterwards: previous interval × ease, and always at least one day more than
 *   the previous interval, so it can never stall or shrink.
 *
 * From a fresh card at ease 2.5 this gives the ladder 1 → 6 → 15 → 38.
 */
function goodInterval(prev: SrsState, ease: number): number {
  if (prev.repetitions === 0 || prev.interval_days === 0) return 1;
  if (prev.repetitions === 1) return Math.max(6, prev.interval_days + 1);
  return Math.max(prev.interval_days + 1, Math.round(prev.interval_days * ease));
}

/**
 * Apply one SM-2 review to a card and return its next scheduled state.
 *
 * - `again`: the card is forgotten — repetitions reset to 0 and it becomes
 *   due again in ~10 minutes (same session).
 * - `hard`: grows the interval by ×1.2 and by at least one day, so it strictly
 *   increases on every grade and never gets stuck. A card with no interval yet
 *   becomes 1 day.
 * - `good`: the next `goodInterval` step, so it never schedules sooner than the
 *   current interval.
 * - `easy`: the `good` step stretched by ×1.3, so never less than `good`.
 *
 * On a fresh card `easy` also schedules 1 day, since there is no prior interval
 * to stretch yet.
 *
 * `now` is epoch ms; the returned `due_at` is `now + interval_days * DAY_MS`
 * for successful grades, or `now + 10 min` for `again`.
 */
export function applyReview(grade: ReviewGrade, prev: SrsState, now: number): SrsState {
  const easeFactor = Math.max(MIN_EASE, prev.ease_factor + EASE_DELTA[grade]);

  if (grade === 'again') {
    return {
      ease_factor: easeFactor,
      interval_days: 0,
      repetitions: 0,
      due_at: now + 10 * MINUTE_MS,
      last_reviewed: now,
    };
  }

  let intervalDays: number;
  if (grade === 'hard') {
    intervalDays =
      prev.interval_days === 0
        ? 1
        : Math.max(prev.interval_days + 1, Math.round(prev.interval_days * 1.2));
  } else if (grade === 'good') {
    intervalDays = goodInterval(prev, easeFactor);
  } else {
    const good = goodInterval(prev, easeFactor);
    intervalDays = Math.max(good, Math.round(good * 1.3));
  }

  return {
    ease_factor: easeFactor,
    interval_days: intervalDays,
    repetitions: prev.repetitions + 1,
    due_at: now + intervalDays * DAY_MS,
    last_reviewed: now,
  };
}
