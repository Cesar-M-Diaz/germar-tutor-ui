/**
 * Texto de audio a partir del Markdown alemán. Funciones puras, sin E/S.
 *
 * - `markdownToSpeechText`: quita la sección de gramática y el Markdown, y hace que
 *   cada línea (título, subtítulo, párrafo, viñeta) termine en signo de puntuación.
 *   Sin eso, edge-tts (SentenceBoundary) fusiona el título con la primera frase.
 * - `splitIntoParts`: parte el texto en bloques de hasta `max` caracteres cortando
 *   solo entre frases (splitSentences de cloze.ts, que respeta abreviaturas alemanas).
 */
import { splitSentences } from '../cloze';

/** Cabecera de la sección de gramática (`## 📐 GRAMMATIK DEUTSCH`). */
const GRAMMAR_HEADING_RE = /^#{1,6}[^\n]*GRAMMATIK DEUTSCH[^\n]*$/im;
/** Termina en .!?: (también tras comillas o paréntesis de cierre) o en elipsis. */
const ENDS_WITH_TERMINATOR_RE = /[.!?:…][”“"'»«)\]]*$/;
/** Una última parte más corta que esto se fusiona con la anterior si cabe. */
const TAIL_MIN_CHARS = 600;
/** Holgura sobre `max` que admite la fusión de la última parte. */
const TAIL_MERGE_SLACK_CHARS = 600;

/** Quita la sección de gramática y todo lo que sigue. */
export function stripGrammarSection(markdown: string): string {
  const match = GRAMMAR_HEADING_RE.exec(markdown);
  return match ? `${markdown.slice(0, match.index).trimEnd()}\n` : markdown;
}

function withTerminator(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  return ENDS_WITH_TERMINATOR_RE.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** Quita el Markdown en línea (enlaces, énfasis, código) dejando el texto. */
function stripInline(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<https?:\/\/[^>\s]+>/g, '')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, '$1')
    .replace(/(^|[\s(])\*(?=\S)([^*]+?)(?<=\S)\*(?=$|[\s).,;:!?])/g, '$1$2')
    .replace(/(^|[\s(])_(?=\S)([^_]+?)(?<=\S)_(?=$|[\s).,;:!?])/g, '$1$2')
    .replace(/<\/?[a-zA-Z][^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Convierte el Markdown del alemán en un único párrafo de texto para TTS:
 * sin sección de gramática, sin sintaxis Markdown, con espacios simples y cada
 * línea terminada en puntuación.
 */
export function markdownToSpeechText(markdown: string): string {
  const lines = stripGrammarSection(markdown).replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let inFence = false;

  for (const raw of lines) {
    if (/^\s*(```|~~~)/.test(raw)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(raw)) continue; // regla horizontal

    const heading = /^\s{0,3}#{1,6}\s+(.+?)(?:\s+#+)?\s*$/.exec(raw);
    if (heading) {
      const spoken = withTerminator(stripInline(heading[1]));
      if (spoken) out.push(spoken);
      continue;
    }

    const quoteless = raw.replace(/^\s{0,3}>\s?/, '');
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(quoteless);
    const body = bullet ? bullet[1] : quoteless;
    const spoken = withTerminator(stripInline(body));
    if (spoken) out.push(spoken);
  }

  return out.join(' ').replace(/\s+/g, ' ').trim();
}

export interface SplitOptions {
  /** Tamaño objetivo mínimo: las partes no finales se llenan hasta `max`, así que solo
   *  quedan por debajo de `min` si la siguiente frase no cabe (nunca se corta una frase). */
  min?: number;
  /** Máximo de caracteres por parte (una frase más larga va sola en su parte). */
  max?: number;
}

function joinedLength(sentences: readonly string[]): number {
  return sentences.reduce((n, s) => n + s.length, 0) + (sentences.length - 1);
}

/**
 * Parte el texto en bloques de frases completas. Invariantes:
 * - `parts.join(' ')` es el texto normalizado (espacios simples).
 * - Ninguna frase se corta; cada parte es un tramo contiguo de frases.
 * - Una parte no final mide <= max, salvo una frase sola más larga que max.
 * - Si la última parte mide < 600 y la anterior + ella caben en max + 600, se fusionan.
 */
export function splitIntoParts(text: string, { min = 2000, max = 2500 }: SplitOptions = {}): string[] {
  if (!Number.isFinite(min) || !Number.isFinite(max) || min < 1 || max < min) {
    throw new RangeError(`Rango de partes no válido: min=${min}, max=${max}`);
  }
  const sentences = splitSentences(text);
  if (sentences.length === 0) return [];

  const groups: string[][] = [];
  let current: string[] = [];
  let currentLen = 0;
  const flush = (): void => {
    if (current.length > 0) groups.push(current);
    current = [];
    currentLen = 0;
  };

  for (const sentence of sentences) {
    if (sentence.length > max) {
      flush();
      groups.push([sentence]);
      continue;
    }
    if (current.length > 0 && currentLen + 1 + sentence.length > max) flush();
    currentLen = current.length > 0 ? currentLen + 1 + sentence.length : sentence.length;
    current.push(sentence);
  }
  flush();

  if (groups.length >= 2) {
    const last = groups[groups.length - 1];
    const previous = groups[groups.length - 2];
    const lastLen = joinedLength(last);
    const mergedLen = joinedLength(previous) + 1 + lastLen;
    if (lastLen < TAIL_MIN_CHARS && mergedLen <= max + TAIL_MERGE_SLACK_CHARS) {
      groups.splice(groups.length - 2, 2, [...previous, ...last]);
    }
  }

  return groups.map((group) => group.join(' '));
}
