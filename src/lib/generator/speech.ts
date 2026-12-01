/**
 * Audio text built from the German Markdown. Pure functions, no I/O.
 *
 * - `markdownToSpeechText`: removes the grammar section and the Markdown, and makes
 *   each line (heading, subtitle, paragraph, bullet) end with a punctuation mark.
 *   Without that, edge-tts (SentenceBoundary) merges the title with the first sentence.
 * - `splitIntoParts`: splits the text into blocks of up to `max` characters, cutting
 *   only between sentences (splitSentences from cloze.ts, which respects German abbreviations).
 */
import { splitSentences } from '../cloze';

/** Heading of the grammar section (`## 📐 GRAMMATIK DEUTSCH`). */
const GRAMMAR_HEADING_RE = /^#{1,6}[^\n]*GRAMMATIK DEUTSCH[^\n]*$/im;
/** Ends in .!?: (also after closing quotes or parentheses) or in an ellipsis. */
const ENDS_WITH_TERMINATOR_RE = /[.!?:…][”“"'»«)\]]*$/;
/** A last part shorter than this is merged with the previous one if it fits. */
const TAIL_MIN_CHARS = 600;
/** Slack above `max` allowed when merging the last part. */
const TAIL_MERGE_SLACK_CHARS = 600;

/** Removes the grammar section and everything after it. */
export function stripGrammarSection(markdown: string): string {
  const match = GRAMMAR_HEADING_RE.exec(markdown);
  return match ? `${markdown.slice(0, match.index).trimEnd()}\n` : markdown;
}

function withTerminator(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  return ENDS_WITH_TERMINATOR_RE.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** Removes inline Markdown (links, emphasis, code), leaving the text. */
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
 * Converts the German Markdown into a single paragraph of text for TTS: no grammar
 * section, no Markdown syntax, single spaces, and each line ended with punctuation.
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
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(raw)) continue; // horizontal rule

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
  /** Minimum target size: non-final parts are filled up to `max`, so they only fall
   *  below `min` if the next sentence does not fit (a sentence is never cut). */
  min?: number;
  /** Maximum characters per part (a sentence longer than that goes alone in its part). */
  max?: number;
}

function joinedLength(sentences: readonly string[]): number {
  return sentences.reduce((n, s) => n + s.length, 0) + (sentences.length - 1);
}

/**
 * Splits the text into blocks of complete sentences. Invariants:
 * - `parts.join(' ')` is the normalized text (single spaces).
 * - No sentence is cut; each part is a contiguous run of sentences.
 * - A non-final part measures <= max, except a single sentence longer than max.
 * - If the last part measures < 600 and the previous part plus it fit in max + 600, they are merged.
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
