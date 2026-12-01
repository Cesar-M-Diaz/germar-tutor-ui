import { MAX_USER_TEXT_CHARS, truncateText } from './chatMessages';
import type { BaseLanguage } from './preferences';

/** What the reader's Traducir / Gramática buttons ask the tutor about the selected text. */
export type SeedMode = 'translate' | 'grammar';

/**
 * Instructions sent to the tutor when Traducir / Gramática is pressed in the
 * reader. They are not UI copy (they are never shown); they are written in the
 * base language so the model answers in that same language.
 */
const SEED_PROMPTS: Record<BaseLanguage, Record<SeedMode, (text: string) => string>> = {
  es: {
    translate: (text) => `Traduce esta frase o palabra del alemán: "${text}"`,
    grammar: (text) => `Explica la gramática de esta frase o palabra del alemán: "${text}"`,
  },
  en: {
    translate: (text) => `Translate this German sentence or word: "${text}"`,
    grammar: (text) => `Explain the grammar of this German sentence or word: "${text}"`,
  },
};

/**
 * The message a Traducir / Gramática press sends for the selected text, and the text as it appears in that
 * message. The message is a user turn, which the route caps at MAX_USER_TEXT_CHARS, so a selection too long for
 * it is cut (ending in "…") to the room the template leaves.
 */
export function buildSeedMessage(
  lang: BaseLanguage,
  mode: SeedMode,
  selection: string,
): { prompt: string; text: string } {
  const template = (SEED_PROMPTS[lang] ?? SEED_PROMPTS.es)[mode];
  const room = MAX_USER_TEXT_CHARS - template('').length;
  const text = truncateText(selection, room, '…');
  return { prompt: template(text), text };
}
