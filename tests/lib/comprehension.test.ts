import { describe, it, expect } from 'vitest';
import { compareTokens } from '../../src/lib/comprehension';

describe('compareTokens', () => {
  it('marks all tokens correct on exact match', () => {
    const r = compareTokens('Die Katze schläft', 'Die Katze schläft');
    expect(r.accuracy).toBe(1);
    expect(r.tokens.every((t) => t.correct)).toBe(true);
  });

  it('is case-insensitive', () => {
    const r = compareTokens('die KATZE schläft', 'Die Katze schläft');
    expect(r.accuracy).toBe(1);
  });

  it('ignores punctuation', () => {
    const r = compareTokens('Die Katze, schläft!', 'Die Katze schläft');
    expect(r.accuracy).toBe(1);
  });

  it('collapses accents for comparison', () => {
    const r = compareTokens('Die Katze Schlaft', 'Die Katze schläft');
    expect(r.accuracy).toBe(1);
  });

  it('penalizes a missing word (deletion)', () => {
    const r = compareTokens('Die schläft', 'Die Katze schläft');
    // 2 aciertos (Die, schläft), 1 omisión (Katze). accuracy = 2/(2+1) = 2/3.
    expect(r.accuracy).toBeCloseTo(2 / 3, 5);
    expect(r.tokens[1].correct).toBe(false); // 'katze' no fue dicha
  });

  it('penalizes a wrong word (substitution = deletion + insertion)', () => {
    const r = compareTokens('Die Hund schläft', 'Die Katze schläft');
    // 2 aciertos (Die, schläft), 1 omisión (Katze), 1 inserción (Hund).
    // accuracy = 2/(2+1+1) = 0.5 (estilo WER).
    expect(r.accuracy).toBeCloseTo(0.5, 5);
    expect(r.tokens[1].word).toBe('katze');
    expect(r.tokens[1].correct).toBe(false);
  });

  it('handles extra words from the user (insertion)', () => {
    const r = compareTokens('Die Katze schläft jetzt', 'Die Katze schläft');
    // 3 aciertos, 1 inserción (jetzt). accuracy = 3/(3+1) = 0.75.
    expect(r.accuracy).toBeCloseTo(0.75, 5);
  });

  it('returns 0 accuracy for empty expected', () => {
    const r = compareTokens('algo', '');
    expect(r.accuracy).toBe(0);
  });
});
