import type { UIMessage } from 'ai';
import { isRecord } from './api';

/** Maximum number of messages per chat request. */
export const MAX_CHAT_MESSAGES = 200;
/** Maximum text of a user message (sum of its text parts). */
export const MAX_USER_TEXT_CHARS = 8000;
/** Maximum text of an assistant message (sum of its text parts). */
export const MAX_ASSISTANT_TEXT_CHARS = 20000;
/** Maximum text across the whole conversation. */
export const MAX_TOTAL_CHAT_CHARS = 200000;

/** A message id longer than this is not kept: a new one is generated. */
const MAX_MESSAGE_ID_CHARS = 200;

export type SanitizeChatMessagesResult =
  | { ok: true; messages: UIMessage[] }
  | { ok: false; status: 400 | 413; error: string };

function reject(status: 400 | 413, error: string): SanitizeChatMessagesResult {
  return { ok: false, status, error };
}

/**
 * Validates the history the client sends and rebuilds it with text only, before
 * converting it for the model. It is the trust boundary of /api/chat: the client
 * cannot inject `system` messages or parts that the SDK would download or execute.
 *
 * - Only the `user` and `assistant` roles. The server builds the system prompt.
 * - A user message can only have text parts. Any other part (for example, a
 *   `file` with a URL) is a 400: the SDK would download it on the server.
 * - An assistant message keeps only its text; reasoning, steps, sources
 *   and tool parts are silently dropped because the UI itself produces them.
 * - Messages without text are dropped, and the last one must be from the user.
 * - Shape errors: 400. Excess text: 413.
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

    // Several text parts of the same message (one per tool step, for example) are joined into one.
    const text = texts.filter((piece) => piece.trim() !== '').join('\n\n');
    if (text === '') continue;

    messages.push({ id: messageId(item.id), role, parts: [{ type: 'text', text }] });
  }

  const last = messages.at(-1);
  if (!last) return reject(400, 'The conversation has no text');
  if (last.role !== 'user') return reject(400, 'The last message must be from the user');
  return { ok: true, messages };
}

/** The client's id if it is reasonable; otherwise a new one. */
function messageId(id: unknown): string {
  return typeof id === 'string' && id.length > 0 && id.length <= MAX_MESSAGE_ID_CHARS
    ? id
    : crypto.randomUUID();
}
