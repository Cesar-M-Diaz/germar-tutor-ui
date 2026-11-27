import { describe, it, expect } from 'vitest';
import { applyReview, FRESH_STATE, DAY_MS } from '../../src/lib/srs';
import type { SrsState } from '../../src/lib/srs';
import type { ReviewGrade } from '../../src/types/vocabulary';

const NOW = 1_700_000_000_000;

describe('applyReview — SM-2 sequence', () => {
  it('first "good" review schedules for 1 day', () => {
    const result = applyReview('good', FRESH_STATE, NOW);
    expect(result.repetitions).toBe(1);
    expect(result.interval_days).toBe(1);
    expect(result.due_at).toBe(NOW + 1 * DAY_MS);
    expect(result.last_reviewed).toBe(NOW);
  });

  it('second "good" review schedules for 6 days', () => {
    const after1 = applyReview('good', FRESH_STATE, NOW);
    const after2 = applyReview('good', after1, NOW);
    expect(after2.repetitions).toBe(2);
    expect(after2.interval_days).toBe(6);
    expect(after2.due_at).toBe(NOW + 6 * DAY_MS);
  });

  it('intervals grow multiplicatively by the ease factor on later reviews', () => {
    let state = applyReview('good', FRESH_STATE, NOW); // 1 day
    state = applyReview('good', state, NOW); // 6 days
    state = applyReview('good', state, NOW); // ~15 days
    expect(state.repetitions).toBe(3);
    expect(state.interval_days).toBe(15);
    state = applyReview('good', state, NOW); // ~38 days
    expect(state.interval_days).toBe(38);
  });
});

describe('applyReview — grades', () => {
  it('"again" resets repetitions to 0 and sets a short (~10 min) due', () => {
    const learned: SrsState = { ease_factor: 2.5, interval_days: 6, repetitions: 2, due_at: NOW, last_reviewed: null };
    const result = applyReview('again', learned, NOW);
    expect(result.repetitions).toBe(0);
    expect(result.interval_days).toBe(0);
    expect(result.due_at).toBe(NOW + 10 * 60 * 1000);
  });

  it('"again" lowers the ease factor', () => {
    const result = applyReview('again', FRESH_STATE, NOW);
    expect(result.ease_factor).toBeCloseTo(2.3, 5);
  });

  it('ease factor never drops below 1.3', () => {
    let state: SrsState = FRESH_STATE;
    for (let i = 0; i < 20; i++) {
      state = applyReview('again', state, NOW);
    }
    expect(state.ease_factor).toBeGreaterThanOrEqual(1.3);
  });

  it('"easy" boosts the ease factor', () => {
    const result = applyReview('easy', FRESH_STATE, NOW);
    expect(result.ease_factor).toBeCloseTo(2.65, 5);
  });

  it('"hard" lowers ease and grows the interval modestly', () => {
    const learned: SrsState = { ease_factor: 2.5, interval_days: 6, repetitions: 2, due_at: NOW, last_reviewed: null };
    const result = applyReview('hard', learned, NOW);
    expect(result.repetitions).toBe(3);
    expect(result.ease_factor).toBeCloseTo(2.35, 5);
    expect(result.interval_days).toBe(7); // max(6 + 1, round(6 × 1.2))
  });

  it('always sets last_reviewed to now', () => {
    for (const grade of ['again', 'hard', 'good', 'easy'] as const) {
      const result = applyReview(grade, FRESH_STATE, NOW);
      expect(result.last_reviewed).toBe(NOW);
    }
  });
});

describe('applyReview — monotonicity (no interval regressions)', () => {
  it('"good" never regresses below the current interval (62→49 hard-chain case)', () => {
    // A card that grew to 62 days through hard chains: the old code recomputed
    // the ladder from the fixed base and could drop to ~49 days on a "good".
    const big: SrsState = { ease_factor: 1.6, interval_days: 62, repetitions: 4, due_at: NOW, last_reviewed: NOW };
    const result = applyReview('good', big, NOW);
    expect(result.interval_days).toBeGreaterThanOrEqual(62);
    expect(result.due_at).toBe(NOW + result.interval_days * DAY_MS);
  });

  it('"easy" never regresses either', () => {
    const big: SrsState = { ease_factor: 2.0, interval_days: 30, repetitions: 5, due_at: NOW, last_reviewed: NOW };
    const result = applyReview('easy', big, NOW);
    expect(result.interval_days).toBeGreaterThanOrEqual(30);
    expect(result.interval_days).toBeGreaterThanOrEqual(
      Math.round((big.interval_days || 1) * 1.3),
    );
  });

  it('intervals stay non-decreasing across a hard-heavy sequence', () => {
    let state: SrsState = FRESH_STATE;
    const intervals: number[] = [];
    for (const grade of ['hard', 'hard', 'hard', 'good', 'good'] as const) {
      state = applyReview(grade, state, NOW);
      intervals.push(state.interval_days);
    }
    for (let i = 1; i < intervals.length; i++) {
      expect(intervals[i]).toBeGreaterThanOrEqual(intervals[i - 1]);
    }
  });
});

describe('applyReview — easy on a fresh card', () => {
  it('"easy" on a fresh card schedules 1 day (no prior interval to multiply)', () => {
    const result = applyReview('easy', FRESH_STATE, NOW);
    expect(result.interval_days).toBe(1);
    expect(result.due_at).toBe(NOW + DAY_MS);
  });
});

describe('applyReview — regressions: "hard" never stalls and "good" follows the interval', () => {
  it('(a) four "hard" grades from fresh then "good" schedules at most 10 days (was 40)', () => {
    let state: SrsState = FRESH_STATE;
    for (let i = 0; i < 4; i++) {
      state = applyReview('hard', state, NOW);
    }
    state = applyReview('good', state, NOW);
    expect(state.interval_days).toBeGreaterThan(4);
    expect(state.interval_days).toBeLessThanOrEqual(10);
  });

  it('(b) repeated "hard" strictly increases the interval on every grade', () => {
    let state: SrsState = FRESH_STATE;
    const intervals: number[] = [];
    for (let i = 0; i < 8; i++) {
      state = applyReview('hard', state, NOW);
      intervals.push(state.interval_days);
    }
    expect(intervals[0]).toBe(1);
    for (let i = 1; i < intervals.length; i++) {
      expect(intervals[i]).toBeGreaterThan(intervals[i - 1]);
    }
  });

  it('"hard" on a 1-day card moves it to 2 days instead of staying at 1', () => {
    const oneDay: SrsState = { ease_factor: 2.5, interval_days: 1, repetitions: 1, due_at: NOW, last_reviewed: NOW };
    expect(applyReview('hard', oneDay, NOW).interval_days).toBe(2);
  });

  it('"hard" on a long interval grows it by ×1.2', () => {
    const long: SrsState = { ease_factor: 2.5, interval_days: 40, repetitions: 5, due_at: NOW, last_reviewed: NOW };
    expect(applyReview('hard', long, NOW).interval_days).toBe(48);
  });

  it('(c) "good" ladder from a fresh card is 1 → 6 → 15 → 38 at ease 2.5', () => {
    let state: SrsState = FRESH_STATE;
    const intervals: number[] = [];
    for (let i = 0; i < 4; i++) {
      state = applyReview('good', state, NOW);
      intervals.push(state.interval_days);
    }
    expect(intervals).toEqual([1, 6, 15, 38]);
    expect(state.ease_factor).toBeCloseTo(2.5, 5);
  });

  it('(d) "good" and "easy" never shrink the interval, for any sequence', () => {
    const sequences: ReviewGrade[][] = [
      ['good', 'good', 'good', 'good', 'good', 'good'],
      ['easy', 'easy', 'easy', 'easy', 'easy', 'easy'],
      ['good', 'easy', 'good', 'easy', 'easy', 'good'],
      ['easy', 'good', 'good', 'easy', 'good', 'easy'],
    ];
    for (const sequence of sequences) {
      let state: SrsState = FRESH_STATE;
      let previous = 0;
      for (const grade of sequence) {
        state = applyReview(grade, state, NOW);
        expect(state.interval_days).toBeGreaterThanOrEqual(previous);
        previous = state.interval_days;
      }
    }
  });

  it('a legacy card stuck at 1 day with many repetitions grows from its interval, not its repetition count', () => {
    const legacy: SrsState = { ease_factor: 2.5, interval_days: 1, repetitions: 4, due_at: NOW, last_reviewed: NOW };
    const result = applyReview('good', legacy, NOW);
    expect(result.interval_days).toBeGreaterThanOrEqual(2);
    expect(result.interval_days).toBeLessThanOrEqual(3);
  });
});
