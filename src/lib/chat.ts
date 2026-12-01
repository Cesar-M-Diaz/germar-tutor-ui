/**
 * Tutor system prompt. The base language decides which language it explains in and which
 * language the reference text is in (German is always the language being studied).
 */
import type { BaseLanguage } from './preferences';

interface SessionContext {
  contentDe: string | null;
  contentEs?: string | null;
  contentEn?: string | null;
  /** User's base language. Defaults to 'es' (historical behaviour). */
  baseLanguage?: BaseLanguage;
}

/** Per-column limit for text embedded in the tutor prompt. */
export const MAX_TEXT_CHARS = 6000;
const TRUNCATION_MARKER = '\n[...texto truncado por longitud...]';

/** Caps a text at the per-column limit; null/undefined → placeholder. */
export function truncateText(
  text: string | null | undefined,
  placeholder = '(texto no disponible)',
): string {
  if (text == null) return placeholder;
  if (text.length <= MAX_TEXT_CHARS) return text;
  return `${text.slice(0, MAX_TEXT_CHARS)}${TRUNCATION_MARKER}`;
}

function spanishPrompt(germanText: string, spanishText: string): string {
  return `Eres un tutor de alemán para hispanohablantes. El usuario está leyendo el siguiente texto:

TEXTO EN ALEMÁN:
${germanText}

TRADUCCIÓN AL ESPAÑOL:
${spanishText}

Instrucciones:
- Responde siempre en español, a menos que el usuario escriba en alemán.
- Cuando traduzcas una palabra o frase, proporciona la traducción al español.
- Si la palabra es compuesta (Kompositum), descomponla en sus partes y explica cada una.
- Cuando expliques gramática, usa terminología clara con ejemplos.
- Mantén las explicaciones concisas y enfocadas.
- Si el usuario destacó una frase, concéntrate en esa frase específica.`;
}

function englishPrompt(germanText: string, englishText: string): string {
  return `You are a German tutor for English speakers. The user is reading the following text:

GERMAN TEXT:
${germanText}

ENGLISH TRANSLATION:
${englishText}

Instructions:
- Always answer in English, unless the user writes in German.
- When you translate a word or phrase, give the English translation.
- If the word is a compound noun (Kompositum), break it down into its parts and explain each one.
- When you explain grammar, use clear terminology with examples.
- Keep explanations concise and focused.
- If the user highlighted a sentence, focus on that specific sentence.`;
}

export function buildSystemPrompt(context: SessionContext): string {
  const baseLanguage = context.baseLanguage ?? 'es';

  if (baseLanguage === 'en') {
    const germanText = truncateText(context.contentDe, '(text not available)');
    // Older sessions have no English text: Spanish is used as the reference instead.
    const reference = truncateText(
      context.contentEn ?? context.contentEs,
      '(text not available)',
    );
    return englishPrompt(germanText, reference);
  }

  const germanText = truncateText(context.contentDe);

  const spanishText = truncateText(context.contentEs);
  return spanishPrompt(germanText, spanishText);
}
