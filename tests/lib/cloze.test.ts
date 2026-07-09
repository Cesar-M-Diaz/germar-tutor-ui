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
