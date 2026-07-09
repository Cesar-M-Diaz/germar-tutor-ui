import { describe, it, expect } from 'vitest';
import { applyReview, FRESH_STATE, DAY_MS } from '../../src/lib/srs';
import type { SrsState } from '../../src/lib/srs';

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
    expect(result.interval_days).toBeGreaterThanOrEqual(6);
  });

  it('always sets last_reviewed to now', () => {
    for (const grade of ['again', 'hard', 'good', 'easy'] as const) {
      const result = applyReview(grade, FRESH_STATE, NOW);
      expect(result.last_reviewed).toBe(NOW);
    }
  });
});
