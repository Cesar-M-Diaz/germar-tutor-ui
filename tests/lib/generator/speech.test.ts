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

/** PRNG determinista (mulberry32) para que los casos aleatorios sean reproducibles. */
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

/** Frase de longitud aproximada `len`, terminada en . ! o ?. */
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
  // Ruido de espacios y saltos de línea: la normalización debe absorberlo.
  return sentences.join(random() < 0.5 ? ' ' : '\n\n  ');
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

describe('markdownToSpeechText', () => {
  it('termina cada título en punto para que no se fusione con la frase siguiente', () => {
    const md = '# Título sin punto\n## Subtítulo sin punto\n\n### Sección\n\nPrimer párrafo.';
    expect(markdownToSpeechText(md)).toBe(
      'Título sin punto. Subtítulo sin punto. Sección. Primer párrafo.',
    );
  });

  it('respeta los terminadores que ya tiene (. ! ? :)', () => {
    const md = '# ¿Qué pasa?\n## Algo!\n### Resumen:\n\nTexto.';
    expect(markdownToSpeechText(md)).toBe('¿Qué pasa? Algo! Resumen: Texto.');
  });

  it('quita énfasis, enlaces, código y viñetas dejando el texto', () => {
    const md = [
      '**Negrita** und *kursiv* mit [Link](https://example.de/x) und `code`.',
      '',
      '- Punkt eins',
      '- Punkt zwei',
    ].join('\n');
    expect(markdownToSpeechText(md)).toBe('Negrita und kursiv mit Link und code. Punkt eins. Punkt zwei.');
  });

  it('elimina la sección de gramática y todo lo que sigue', () => {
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

  it('deja una única línea con espacios simples', () => {
    const speech = markdownToSpeechText('# A\n\n\n## B   con   espacios\n\nC\tD\n');
    expect(speech).not.toMatch(/\n/);
    expect(speech).not.toMatch(/ {2}/);
    expect(speech).toBe('A. B con espacios. C D.');
  });
});

describe('stripGrammarSection', () => {
  it('corta antes del encabezado de gramática', () => {
    expect(stripGrammarSection('# T\n\nCuerpo.\n\n## 📐 GRAMMATIK DEUTSCH\n\n1. x')).toBe('# T\n\nCuerpo.\n');
  });

  it('devuelve el texto intacto si no hay sección de gramática', () => {
    expect(stripGrammarSection('# T\n\nCuerpo.')).toBe('# T\n\nCuerpo.');
  });
});

describe('splitIntoParts', () => {
  it('devuelve [] para un texto vacío y una sola parte para un texto corto', () => {
    expect(splitIntoParts('   ')).toEqual([]);
    expect(splitIntoParts('Hola.  Mundo.')).toEqual(['Hola. Mundo.']);
  });

  it('una frase más larga que max va sola en su parte', () => {
    const long = `${'a'.repeat(MAX + 300)}.`;
    const tail = `${'c'.repeat(699)}.`;
    const parts = splitIntoParts(`Corta uno. ${long} ${tail}`);
    expect(parts).toEqual(['Corta uno.', long, tail]);
  });

  it('una cola corta tras una frase larga se fusiona con ella si cabe en max + 600', () => {
    const long = `${'a'.repeat(MAX + 300)}.`;
    const parts = splitIntoParts(`${long} Corta dos.`);
    expect(parts).toEqual([`${long} Corta dos.`]);
  });

  it('fusiona una última parte menor de 600 caracteres si la anterior + ella caben en max + 600', () => {
    const a = `${'a'.repeat(1199)}.`;
    const b = `${'b'.repeat(1199)}.`;
    const tiny = `${'c'.repeat(199)}.`;
    const parts = splitIntoParts(`${a} ${b} ${tiny}`);
    expect(parts).toHaveLength(1);
    expect(parts[0].length).toBe(2401 + 1 + 200);
  });

  it('no fusiona una última parte de 600 o más caracteres', () => {
    const a = `${'a'.repeat(1199)}.`;
    const b = `${'b'.repeat(1199)}.`;
    const tail = `${'c'.repeat(699)}.`;
    expect(splitIntoParts(`${a} ${b} ${tail}`)).toHaveLength(2);
  });

  it('rechaza un rango inválido', () => {
    expect(() => splitIntoParts('x', { min: 3000, max: 2500 })).toThrow(RangeError);
  });

  it('invariantes sobre textos aleatorios: concatenación, frases enteras y tamaños', () => {
    const random = seeded(20261127);
    for (let iteration = 0; iteration < 400; iteration += 1) {
      const text = randomText(random);
      const parts = splitIntoParts(text, { min: MIN, max: MAX });
      const allSentences = splitSentences(text);

      // 1. La concatenación (con espacio) reproduce el texto normalizado.
      expect(parts.join(' ')).toBe(normalize(text));

      // 2. Ninguna frase se corta: las frases de cada parte son el tramo contiguo global.
      const perPart = parts.map((part) => splitSentences(part));
      expect(perPart.flat()).toEqual(allSentences);
      for (const part of parts) expect(part.length).toBeGreaterThan(0);

      // 3. Las partes no finales miden <= max, salvo una frase sola.
      for (let i = 0; i < parts.length - 1; i += 1) {
        expect(parts[i].length <= MAX || perPart[i].length === 1).toBe(true);
      }

      // 4. La última parte mide <= max + 600 (fusión), salvo una frase sola.
      const last = parts.length - 1;
      expect(parts[last].length <= MAX + TAIL_SLACK || perPart[last].length === 1).toBe(true);

      // 5. Una parte no final por debajo de min solo ocurre si la siguiente frase no cabe.
      for (let i = 0; i < parts.length - 1; i += 1) {
        if (parts[i].length < MIN) {
          expect(perPart[i + 1][0].length).toBeGreaterThan(MAX - MIN);
        }
      }

      // 6. Una última parte corta solo queda si la fusión habría superado max + 600.
      if (parts.length >= 2 && parts[last].length < 600) {
        expect(parts[last - 1].length + 1 + parts[last].length).toBeGreaterThan(MAX + TAIL_SLACK);
      }
    }
  });
});
