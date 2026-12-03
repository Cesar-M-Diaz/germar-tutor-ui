import { describe, it, expect } from 'vitest';
import {
  TUTOR_WIDTH_DEFAULT,
  TUTOR_WIDTH_MIN,
  clampTutorWidth,
  parseStoredTutorWidth,
  tutorWidthForDrag,
  tutorWidthForKey,
  tutorWidthMax,
} from '../../src/lib/tutorWidth';

describe('tutorWidthMax', () => {
  it('is 70% of the viewport while that stays under 960px', () => {
    expect(tutorWidthMax(1000)).toBe(700);
    expect(tutorWidthMax(1001)).toBe(700);
    expect(tutorWidthMax(800)).toBe(560);
  });

  it('is capped at 960px on wide viewports', () => {
    expect(tutorWidthMax(1400)).toBe(960);
    expect(tutorWidthMax(1371)).toBe(959);
  });

  it('does not lose a pixel to floating point (650px is exactly 455px)', () => {
    expect(tutorWidthMax(650)).toBe(455);
  });

  it('never goes below the 320px minimum', () => {
    expect(tutorWidthMax(400)).toBe(TUTOR_WIDTH_MIN);
  });
});

describe('clampTutorWidth', () => {
  it('keeps a width inside the range unchanged', () => {
    expect(clampTutorWidth(420, 1400)).toBe(420);
  });

  it('raises a width below the minimum to 320px', () => {
    expect(clampTutorWidth(100, 1400)).toBe(TUTOR_WIDTH_MIN);
  });

  it('lowers a width above 70% of the viewport', () => {
    expect(clampTutorWidth(900, 1000)).toBe(700);
  });

  it('applies the 960px cap', () => {
    expect(clampTutorWidth(1200, 2560)).toBe(960);
  });

  it('re-clamps the same width when the viewport shrinks', () => {
    expect(clampTutorWidth(600, 1400)).toBe(600);
    expect(clampTutorWidth(600, 800)).toBe(560);
  });

  it('rounds fractional pointer positions to whole pixels', () => {
    expect(clampTutorWidth(420.4, 1400)).toBe(420);
    expect(clampTutorWidth(420.6, 1400)).toBe(421);
  });

  it('falls back to the default for widths that are not finite', () => {
    expect(clampTutorWidth(Number.NaN, 1400)).toBe(TUTOR_WIDTH_DEFAULT);
    expect(clampTutorWidth(Number.POSITIVE_INFINITY, 1400)).toBe(TUTOR_WIDTH_DEFAULT);
  });
});

describe('parseStoredTutorWidth', () => {
  it('reads a whole number inside the range, including both limits', () => {
    expect(parseStoredTutorWidth('420')).toBe(420);
    expect(parseStoredTutorWidth('320')).toBe(320);
    expect(parseStoredTutorWidth('960')).toBe(960);
  });

  it('ignores a missing value', () => {
    expect(parseStoredTutorWidth(null)).toBeNull();
  });

  it('ignores empty, non-numeric and fractional values', () => {
    for (const raw of ['', 'abc', '420px', '420.5', '1e3', ' 420', '-420', 'NaN']) {
      expect(parseStoredTutorWidth(raw)).toBeNull();
    }
  });

  it('ignores values outside the minimum and the cap', () => {
    expect(parseStoredTutorWidth('319')).toBeNull();
    expect(parseStoredTutorWidth('961')).toBeNull();
    expect(parseStoredTutorWidth('0')).toBeNull();
    expect(parseStoredTutorWidth('99999999999999999999')).toBeNull();
  });
});

describe('tutorWidthForKey', () => {
  it('widens with ArrowLeft and narrows with ArrowRight in 24px steps', () => {
    expect(tutorWidthForKey(420, 'ArrowLeft', 1400)).toBe(444);
    expect(tutorWidthForKey(420, 'ArrowRight', 1400)).toBe(396);
  });

  it('stops at the minimum, the cap and the viewport limit', () => {
    expect(tutorWidthForKey(330, 'ArrowRight', 1400)).toBe(TUTOR_WIDTH_MIN);
    expect(tutorWidthForKey(950, 'ArrowLeft', 1400)).toBe(960);
    expect(tutorWidthForKey(700, 'ArrowLeft', 1000)).toBe(700);
  });

  it('sends Home to the widest drawer and End to the narrowest', () => {
    expect(tutorWidthForKey(420, 'Home', 1000)).toBe(700);
    expect(tutorWidthForKey(420, 'End', 1000)).toBe(TUTOR_WIDTH_MIN);
  });

  it('returns null for keys it does not handle', () => {
    expect(tutorWidthForKey(420, 'ArrowUp', 1400)).toBeNull();
    expect(tutorWidthForKey(420, 'a', 1400)).toBeNull();
  });
});

describe('tutorWidthForDrag', () => {
  it('widens when the pointer moves left and narrows when it moves right', () => {
    expect(tutorWidthForDrag(420, 800, 750, 1400)).toBe(470);
    expect(tutorWidthForDrag(420, 800, 850, 1400)).toBe(370);
  });

  it('is clamped to the viewport and to the minimum', () => {
    expect(tutorWidthForDrag(420, 800, 0, 1000)).toBe(700);
    expect(tutorWidthForDrag(420, 800, 1200, 1400)).toBe(TUTOR_WIDTH_MIN);
  });
});
