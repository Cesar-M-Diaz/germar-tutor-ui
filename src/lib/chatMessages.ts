import type { UIMessage } from 'ai';
import { isRecord } from './api';

/** Máximo de mensajes por petición de chat. */
export const MAX_CHAT_MESSAGES = 200;
/** Máximo de texto de un mensaje del usuario (suma de sus partes de texto). */
export const MAX_USER_TEXT_CHARS = 8000;
/** Máximo de texto de un mensaje del asistente (suma de sus partes de texto). */
export const MAX_ASSISTANT_TEXT_CHARS = 20000;
/** Máximo de texto en toda la conversación. */
export const MAX_TOTAL_CHAT_CHARS = 200000;

/** Un id de mensaje más largo que esto no se conserva: se genera otro. */
const MAX_MESSAGE_ID_CHARS = 200;

export type SanitizeChatMessagesResult =
  | { ok: true; messages: UIMessage[] }
  | { ok: false; status: 400 | 413; error: string };

function reject(status: 400 | 413, error: string): SanitizeChatMessagesResult {
  return { ok: false, status, error };
}

/**
 * Valida el historial que envía el cliente y lo rehace solo con texto, antes de
 * convertirlo para el modelo. Es la frontera de confianza de /api/chat: el cliente
 * no puede introducir mensajes `system` ni partes que el SDK descargue o ejecute.
 *
 * - Solo roles `user` y `assistant`. El prompt de sistema lo construye el servidor.
 * - Un mensaje del usuario solo puede tener partes de texto. Cualquier otra (un
 *   `file` con URL, p. ej.) es 400: el SDK la descargaría en el servidor.
 * - Un mensaje del asistente conserva solo su texto; razonamiento, pasos, fuentes
 *   y herramientas se descartan en silencio porque la propia UI los produce.
 * - Los mensajes sin texto se descartan, y el último debe ser del usuario.
 * - Errores de forma: 400. Exceso de texto: 413.
 */
export function sanitizeChatMessages(raw: unknown): SanitizeChatMessagesResult {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_CHAT_MESSAGES) {
    return reject(400, `messages must be a non-empty array with at most ${MAX_CHAT_MESSAGES} entries`);
  }

  const messages: UIMessage[] = [];
  let totalChars = 0;

  for (const item of raw) {
    if (!isRecord(item)) return reject(400, 'Each message must be an object');
    const { role, parts } = item;
    if (role !== 'user' && role !== 'assistant') {
      return reject(400, 'Only user and assistant messages are supported');
    }
    if (!Array.isArray(parts)) return reject(400, 'Each message must have a parts array');

    const texts: string[] = [];
    let messageChars = 0;
    for (const part of parts) {
      if (!isRecord(part) || part.type !== 'text') {
        if (role === 'user') return reject(400, 'Only text messages are supported');
        continue;
      }
      if (typeof part.text !== 'string') return reject(400, 'Text parts must have a string text');
      texts.push(part.text);
      messageChars += part.text.length;
    }

    const cap = role === 'user' ? MAX_USER_TEXT_CHARS : MAX_ASSISTANT_TEXT_CHARS;
    if (messageChars > cap) return reject(413, `${role} message exceeds ${cap} characters of text`);
    totalChars += messageChars;
    if (totalChars > MAX_TOTAL_CHAT_CHARS) {
      return reject(413, `Conversation exceeds ${MAX_TOTAL_CHAT_CHARS} characters of text`);
    }

    // Varias partes de texto de un mismo mensaje (una por paso de herramienta, p. ej.) se unen en una.
    const text = texts.filter((piece) => piece.trim() !== '').join('\n\n');
    if (text === '') continue;

    messages.push({ id: messageId(item.id), role, parts: [{ type: 'text', text }] });
  }

  const last = messages.at(-1);
  if (!last) return reject(400, 'The conversation has no text');
  if (last.role !== 'user') return reject(400, 'The last message must be from the user');
  return { ok: true, messages };
}

/** El id que envía el cliente si es razonable; si no, uno nuevo. */
function messageId(id: unknown): string {
  return typeof id === 'string' && id.length > 0 && id.length <= MAX_MESSAGE_ID_CHARS
    ? id
    : crypto.randomUUID();
}
