import { describe, expect, it } from 'vitest';
import {
  markdownToSpeechText,
  splitIntoParts,
  stripGrammarSection,
} from '../../../src/lib/generator/speech';
import { splitSentences } from '../../../src/lib/cloze';

const MIN = 2000;
const MAX = 2500;
const TAIL_SLACK = 600;

/** Deterministic PRNG (mulberry32) so the random cases are reproducible. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Sentence of approximate length `len`, ending in . ! or ?. */
function sentence(len: number, random: () => number, terminator: string): string {
  const vocabulary = ['Die', 'Regierung', 'z.B.', 'Dr.', 'ca.', 'Nr.', '3.000', 'Maßnahmen', 'sagte', 'heute', 'in', 'Berlin', 'und', 'Hamburg', 'Millionen'];
  const words: string[] = [];
  let length = 0;
  while (length < len) {
    const word = vocabulary[Math.floor(random() * vocabulary.length)];
    words.push(word);
    length += word.length + 1;
  }
  return `${words.join(' ')}${terminator}`;
}

function randomText(random: () => number): string {
  const count = 1 + Math.floor(random() * 60);
  const sentences: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const long = random() < 0.05;
    const len = long ? MAX + 100 + Math.floor(random() * 700) : 20 + Math.floor(random() * 320);
    const terminator = ['.', '!', '?'][Math.floor(random() * 3)];
    sentences.push(sentence(len, random, terminator));
  }
  // Noise of spaces and line breaks: the normalization must absorb it.
  return sentences.join(random() < 0.5 ? ' ' : '\n\n  ');
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

describe('markdownToSpeechText', () => {
  it('ends each title with a period so it does not merge with the next sentence', () => {
    const md = '# Título sin punto\n## Subtítulo sin punto\n\n### Sección\n\nPrimer párrafo.';
    expect(markdownToSpeechText(md)).toBe(
      'Título sin punto. Subtítulo sin punto. Sección. Primer párrafo.',
    );
  });

  it('respects the terminators it already has (. ! ? :)', () => {
    const md = '# ¿Qué pasa?\n## Algo!\n### Resumen:\n\nTexto.';
    expect(markdownToSpeechText(md)).toBe('¿Qué pasa? Algo! Resumen: Texto.');
  });

  it('removes emphasis, links, code and bullets, leaving the text', () => {
    const md = [
      '**Negrita** und *kursiv* mit [Link](https://example.de/x) und `code`.',
      '',
      '- Punkt eins',
      '- Punkt zwei',
    ].join('\n');
    expect(markdownToSpeechText(md)).toBe('Negrita und kursiv mit Link und code. Punkt eins. Punkt zwei.');
  });

  it('removes the grammar section and everything after it', () => {
    const md = [
      '# Titel',
      '## Untertitel',
      '### Abschnitt',
      'Der Text endet hier.',
      '',
      '## 📐 GRAMMATIK DEUTSCH',
      '',
      '1. "Obwohl die Lage ernst ist, bleibt sie stabil."',
      '   → Struktur: Nebensatz.',
    ].join('\n');
    const speech = markdownToSpeechText(md);
    expect(speech).toBe('Titel. Untertitel. Abschnitt. Der Text endet hier.');
    expect(speech).not.toContain('Obwohl');
  });

  it('leaves a single line with single spaces', () => {
    const speech = markdownToSpeechText('# A\n\n\n## B   con   espacios\n\nC\tD\n');
    expect(speech).not.toMatch(/\n/);
    expect(speech).not.toMatch(/ {2}/);
    expect(speech).toBe('A. B con espacios. C D.');
  });
});

describe('stripGrammarSection', () => {
  it('cuts before the grammar heading', () => {
    expect(stripGrammarSection('# T\n\nCuerpo.\n\n## 📐 GRAMMATIK DEUTSCH\n\n1. x')).toBe('# T\n\nCuerpo.\n');
  });

  it('returns the text intact if there is no grammar section', () => {
    expect(stripGrammarSection('# T\n\nCuerpo.')).toBe('# T\n\nCuerpo.');
  });
});

describe('splitIntoParts', () => {
  it('returns [] for an empty text and a single part for a short text', () => {
    expect(splitIntoParts('   ')).toEqual([]);
    expect(splitIntoParts('Hola.  Mundo.')).toEqual(['Hola. Mundo.']);
  });

  it('a sentence longer than max goes alone in its part', () => {
    const long = `${'a'.repeat(MAX + 300)}.`;
    const tail = `${'c'.repeat(699)}.`;
    const parts = splitIntoParts(`Corta uno. ${long} ${tail}`);
    expect(parts).toEqual(['Corta uno.', long, tail]);
  });

  it('a short tail after a long sentence merges with it if it fits in max + 600', () => {
    const long = `${'a'.repeat(MAX + 300)}.`;
    const parts = splitIntoParts(`${long} Corta dos.`);
    expect(parts).toEqual([`${long} Corta dos.`]);
  });

  it('merges a last part shorter than 600 characters if the previous one plus it fit in max + 600', () => {
    const a = `${'a'.repeat(1199)}.`;
    const b = `${'b'.repeat(1199)}.`;
    const tiny = `${'c'.repeat(199)}.`;
    const parts = splitIntoParts(`${a} ${b} ${tiny}`);
    expect(parts).toHaveLength(1);
    expect(parts[0].length).toBe(2401 + 1 + 200);
  });

  it('does not merge a last part of 600 or more characters', () => {
    const a = `${'a'.repeat(1199)}.`;
    const b = `${'b'.repeat(1199)}.`;
    const tail = `${'c'.repeat(699)}.`;
    expect(splitIntoParts(`${a} ${b} ${tail}`)).toHaveLength(2);
  });

  it('rejects an invalid range', () => {
    expect(() => splitIntoParts('x', { min: 3000, max: 2500 })).toThrow(RangeError);
  });

  it('invariants over random texts: concatenation, whole sentences and sizes', () => {
    const random = seeded(20261127);
    for (let iteration = 0; iteration < 400; iteration += 1) {
      const text = randomText(random);
      const parts = splitIntoParts(text, { min: MIN, max: MAX });
      const allSentences = splitSentences(text);

      // 1. The concatenation (with a space) reproduces the normalized text.
      expect(parts.join(' ')).toBe(normalize(text));

      // 2. No sentence is cut: each part's sentences are the contiguous global span.
      const perPart = parts.map((part) => splitSentences(part));
      expect(perPart.flat()).toEqual(allSentences);
      for (const part of parts) expect(part.length).toBeGreaterThan(0);

      // 3. Non-final parts measure <= max, except a single sentence.
      for (let i = 0; i < parts.length - 1; i += 1) {
        expect(parts[i].length <= MAX || perPart[i].length === 1).toBe(true);
      }

      // 4. The last part measures <= max + 600 (merge), except a single sentence.
      const last = parts.length - 1;
      expect(parts[last].length <= MAX + TAIL_SLACK || perPart[last].length === 1).toBe(true);

      // 5. A non-final part below min only happens if the next sentence does not fit.
      for (let i = 0; i < parts.length - 1; i += 1) {
        if (parts[i].length < MIN) {
          expect(perPart[i + 1][0].length).toBeGreaterThan(MAX - MIN);
        }
      }

      // 6. A short last part is only left if merging would have exceeded max + 600.
      if (parts.length >= 2 && parts[last].length < 600) {
        expect(parts[last - 1].length + 1 + parts[last].length).toBeGreaterThan(MAX + TAIL_SLACK);
      }
    }
  });
});
