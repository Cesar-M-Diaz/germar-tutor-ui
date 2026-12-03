import { describe, it, expect } from 'vitest';
import { buildCloze, splitSentences, renderClozeBlank, extractClozeWord } from '../../src/lib/cloze';

describe('splitSentences', () => {
  it('splits on period + space', () => {
    expect(splitSentences('Hola. Mundo.')).toEqual(['Hola.', 'Mundo.']);
  });

  it('does not split common German abbreviations', () => {
    const s = splitSentences('Das kostet ca. 5 Euro. Das ist viel.');
    expect(s).toEqual(['Das kostet ca. 5 Euro.', 'Das ist viel.']);
  });

  it('splits on ! and ?', () => {
    expect(splitSentences('Komm! Wirklich? Ja.')).toEqual(['Komm!', 'Wirklich?', 'Ja.']);
  });

  it('collapses whitespace', () => {
    expect(splitSentences('Zeile 1.\n\n  Zeile 2.')).toEqual(['Zeile 1.', 'Zeile 2.']);
  });

  it('keeps an ordinal date in one sentence', () => {
    expect(
      splitSentences('Am 1. Dezember 2026 sprach der Minister. Das Gewehr wurde am 8. Mai vorgestellt.'),
    ).toEqual(['Am 1. Dezember 2026 sprach der Minister.', 'Das Gewehr wurde am 8. Mai vorgestellt.']);
    expect(splitSentences('Der Text, ursprünglich am 29. Oktober eingebracht, liegt vor.')).toEqual([
      'Der Text, ursprünglich am 29. Oktober eingebracht, liegt vor.',
    ]);
    expect(splitSentences('Am Mittwoch, 2. Dezember, tagte der Ausschuss.')).toHaveLength(1);
  });

  it('does not split after an ordinal followed by a lowercase word', () => {
    expect(splitSentences('Zwischen dem 14. und 16. Mai wurden zwei Soldaten verletzt. Danach endete es.')).toEqual([
      'Zwischen dem 14. und 16. Mai wurden zwei Soldaten verletzt.',
      'Danach endete es.',
    ]);
  });

  it('still splits after a number that ends a sentence', () => {
    expect(splitSentences('Der Leitzins liegt bei 9. Die Bank wartet ab.')).toEqual([
      'Der Leitzins liegt bei 9.',
      'Die Bank wartet ab.',
    ]);
    expect(splitSentences('Das war im Jahr 2026. Mai ist ein Monat.')).toEqual([
      'Das war im Jahr 2026.',
      'Mai ist ein Monat.',
    ]);
  });
});

describe('buildCloze', () => {
  it('wraps the target word in the containing sentence', () => {
    const result = buildCloze('Die beschleunigte Rechenleistung ist wichtig. Das ist klar.', 'Rechenleistung');
    expect(result?.cloze_sentence).toBe('Die beschleunigte {{Rechenleistung}} ist wichtig.');
  });

  it('matches case-insensitively but preserves original casing', () => {
    const result = buildCloze('Die Rechenleistung ist wichtig.', 'rechenleistung');
    expect(result?.cloze_sentence).toBe('Die {{Rechenleistung}} ist wichtig.');
  });

  it('picks the sentence that actually contains the word among many', () => {
    const text = 'Er geht nach Hause. Die Rechenleistung ist gut. Wir tanzen.';
    const result = buildCloze(text, 'Rechenleistung');
    expect(result?.cloze_sentence).toBe('Die {{Rechenleistung}} ist gut.');
  });

  it('returns null when the word is not present', () => {
    expect(buildCloze('Das ist ein kurzer Text.', 'NichtVorhanden')).toBeNull();
  });

  it('returns null for a sentence too short to be useful', () => {
    // "Hund." is too short (< 15 chars) and the word won't qualify.
    expect(buildCloze('Hund.', 'Hund')).toBeNull();
  });

  it('only marks the first occurrence', () => {
    const result = buildCloze('Haus Haus Haus Haus Haus Haus.', 'Haus');
    expect(result?.cloze_sentence).toBe('{{Haus}} Haus Haus Haus Haus Haus.');
  });
});

describe('renderClozeBlank / extractClozeWord', () => {
  it('renderClozeBlank replaces the marker with the blank', () => {
    expect(renderClozeBlank('Die {{Rechenleistung}} ist wichtig.')).toBe('Die _____ ist wichtig.');
  });

  it('extractClozeWord returns the hidden word', () => {
    expect(extractClozeWord('Die {{Rechenleistung}} ist wichtig.')).toBe('Rechenleistung');
  });

  it('extractClozeWord returns null when no marker', () => {
    expect(extractClozeWord('Sin marcador.')).toBeNull();
  });
});
