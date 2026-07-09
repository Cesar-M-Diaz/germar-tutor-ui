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

/** Next interval (days) after the n-th successful repetition. */
function nextIntervalDays(repetitions: number, ease: number): number {
  if (repetitions <= 1) return 1;
  if (repetitions === 2) return 6;
  // SM-2 grows by the ease factor each subsequent step.
  return Math.round(repeatInterval(repetitions - 1, ease) * ease);
}

// Avoid floating drift: compute the (reps-1) interval by iteration.
function repeatInterval(reps: number, ease: number): number {
  if (reps <= 1) return 1;
  if (reps === 2) return 6;
  return Math.round(repeatInterval(reps - 1, ease) * ease);
}

/**
 * Apply one SM-2 review to a card and return its next scheduled state.
 *
 * - `again`: the card is forgotten — repetitions reset to 0 and it becomes
 *   due again in ~10 minutes (same session).
 * - `hard`/`good`/`easy`: the card advances. `good` is the "expected" path;
 *   `hard` keeps the current interval (×1.2), `easy` jumps further (×1.3).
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

  let intervalDays: number;
  if (grade === 'hard') {
    // Don't grow the interval much — keep it close to the previous one.
    intervalDays = Math.max(1, Math.round((prev.interval_days || 1) * 1.2));
  } else if (grade === 'easy') {
    intervalDays = Math.max(nextIntervalDays(repetitions, easeFactor), Math.round((prev.interval_days || 1) * 1.3));
  } else {
    intervalDays = nextIntervalDays(repetitions, easeFactor);
  }

  return {
    ease_factor: easeFactor,
    interval_days: intervalDays,
    repetitions,
    due_at: now + intervalDays * DAY_MS,
    last_reviewed: lastReviewed,
  };
}
