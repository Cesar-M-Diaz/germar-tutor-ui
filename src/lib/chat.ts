interface SessionContext {
  contentDe: string | null;
  contentEs: string | null;
}

/** Límite por columna de texto embebido en el prompt del tutor. */
export const MAX_TEXT_CHARS = 6000;
const TRUNCATION_MARKER = '\n[...texto truncado por longitud...]';

/** Acota un texto al límite por columna; null/undefined → placeholder. */
export function truncateText(text: string | null | undefined): string {
  if (text == null) return '(texto no disponible)';
  if (text.length <= MAX_TEXT_CHARS) return text;
  return `${text.slice(0, MAX_TEXT_CHARS)}${TRUNCATION_MARKER}`;
}

export function buildSystemPrompt(context: SessionContext): string {
  const germanText = truncateText(context.contentDe);
  const spanishText = truncateText(context.contentEs);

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
