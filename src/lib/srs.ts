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
 * Interval (days) after the n-th successful repetition on the "pure good"
 * ladder from a fresh card: 1 → 6 → 15 → 38 at ease 2.5. Later repetitions
 * grow multiplicatively by the current ease factor.
 */
function nextIntervalDays(repetitions: number, ease: number): number {
  if (repetitions <= 1) return 1;
  if (repetitions === 2) return 6;
  return Math.round(nextIntervalDays(repetitions - 1, ease) * ease);
}

/**
 * Apply one SM-2 review to a card and return its next scheduled state.
 *
 * - `again`: the card is forgotten — repetitions reset to 0 and it becomes
 *   due again in ~10 minutes (same session).
 * - `hard`: grows the current interval by ×1.2 (never below 1 day).
 * - `good`: the "expected" path — the next ladder step, but never less than
 *   the current interval, so a card that grew through `hard` chains never
 *   regresses (this was a bug: 62 days could drop back to ~49 on a `good`).
 * - `easy`: like `good` plus an extra ×1.3 jump, also never regressing.
 *
 * On a fresh card (interval 0) `good` and `easy` both schedule 1 day: with no
 * prior interval to multiply, `easy` cannot jump ahead of `good` yet.
 *
 * `now` is epoch ms; the returned `due_at` is `now + interval_days * DAY_MS`
 * for successful grades, or `now + 10 min` for `again`.
 */
export function applyReview(grade: ReviewGrade, prev: SrsState, now: number): SrsState {
  const lastReviewed = now;
  const easeFactor = Math.max(MIN_EASE, prev.ease_factor + EASE_DELTA[grade]);

  if (grade === 'again') {
    return {
      ease_factor: easeFactor,
      interval_days: 0,
      repetitions: 0,
      due_at: now + 10 * MINUTE_MS,
      last_reviewed: lastReviewed,
    };
  }

  const repetitions = prev.repetitions + 1;
  const ladder = nextIntervalDays(repetitions, easeFactor);
  // A card never scheduled yet (interval 0) has no interval to respect.
  const prevInterval = prev.interval_days || 1;

  let intervalDays: number;
  if (grade === 'hard') {
    intervalDays = Math.max(1, Math.round(prevInterval * 1.2));
  } else if (grade === 'easy') {
    intervalDays = Math.max(ladder, Math.round(prevInterval * 1.3), prevInterval);
  } else {
    intervalDays = Math.max(ladder, prevInterval);
  }

  return {
    ease_factor: easeFactor,
    interval_days: intervalDays,
    repetitions,
    due_at: now + intervalDays * DAY_MS,
    last_reviewed: lastReviewed,
  };
}
