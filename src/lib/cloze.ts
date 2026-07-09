/**
 * Cloze-deletion helpers.
 *
 * Given the text of the block a selection lives in (e.g. a <p>) and the
 * selected word, produce an Anki-style cloze sentence: the target word
 * wrapped in {{...}} so the UI can render it as a blank.
 *
 * These functions are pure (no DOM) so they unit-test cleanly.
 */

/** Minimum length for a sentence to be a usable cloze carrier. */
const MIN_SENTENCE_LEN = 15;

/**
 * Split block text into sentences. Splits on `.`, `!`, `?` that are followed
 * by whitespace and a capital letter or end-of-string, while sparing a small
 * allowlist of common German abbreviations (z.B., ca., etc.).
 */
export function splitSentences(text: string): string[] {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned.length === 0) return [];

  // Known abbreviations whose trailing dot should NOT end a sentence.
  // `current` ends in the dot here; the caller already checked the next char
  // is whitespace, so we match the abbreviation without requiring the space.
  const ABBREV = /(?:\b(?:z|ca|evtl|bzw|u|ggf|sog|vgl|Nr|Dr|Prof|Sr|Jr)\.$)$/i;

  const sentences: string[] = [];
  let current = '';

  for (let i = 0; i < cleaned.length; i++) {
    current += cleaned[i];

    const ch = cleaned[i];
    const next = cleaned[i + 1];
    const isTerminator = ch === '.' || ch === '!' || ch === '?';

    if (
      isTerminator &&
      (next === undefined || /\s/.test(next)) &&
      // Don't split after a known abbreviation.
      !ABBREV.test(current)
    ) {
      const trimmed = current.trim();
      if (trimmed.length > 0) sentences.push(trimmed);
      current = '';
    }
  }

  const tail = current.trim();
  if (tail.length > 0) sentences.push(tail);
  return sentences;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Build a cloze sentence for `word` from the surrounding `blockText`.
 *
 * Returns the containing sentence with the first (case-insensitive) match of
 * `word` wrapped as `{{word}}`, or `null` if the word can't be located in any
 * sentence long enough to be meaningful.
 */
export function buildCloze(
  blockText: string,
  word: string,
): { cloze_sentence: string } | null {
  const target = word.trim();
  if (target.length === 0) return null;

  const sentences = splitSentences(blockText);
  const pattern = new RegExp(escapeRegExp(target), 'i');

  for (const sentence of sentences) {
    if (sentence.length < MIN_SENTENCE_LEN) continue;
    const match = sentence.match(pattern);
    if (!match || match.index === undefined) continue;

    // Replace only the first occurrence, preserving the original casing.
    const before = sentence.slice(0, match.index);
    const matched = sentence.slice(match.index, match.index + match[0].length);
    const after = sentence.slice(match.index + match[0].length);
    const cloze_sentence = `${before}{{${matched}}}${after}`;
    return { cloze_sentence };
  }

  return null;
}

/** The text to show as the blank (front of card). */
export const CLOZE_BLANK = '_____';

/** Render a cloze sentence for display, replacing {{word}} with the blank. */
export function renderClozeBlank(cloze_sentence: string): string {
  return cloze_sentence.replace(/\{\{[^}]+\}\}/g, CLOZE_BLANK);
}

/** Extract the hidden word from a cloze sentence. */
export function extractClozeWord(cloze_sentence: string): string | null {
  const match = cloze_sentence.match(/\{\{([^}]+)\}\}/);
  return match ? match[1] : null;
}
