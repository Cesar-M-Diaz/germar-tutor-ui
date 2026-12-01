// Shared by the chat route (server) and the chat drawer (browser): no server-only imports here.
import type { UIMessage } from 'ai';
import { isRecord } from './api';

/** Maximum number of messages kept in a conversation: the oldest are dropped beyond it. */
export const MAX_CHAT_MESSAGES = 200;
/** Maximum text of a user message: an older one is cut to it, the new one is rejected with 413. */
export const MAX_USER_TEXT_CHARS = 8000;
/** Maximum text of an assistant message: a longer one is cut to it. */
export const MAX_ASSISTANT_TEXT_CHARS = 20000;
/** Maximum text across the whole conversation: the oldest messages are dropped beyond it. */
export const MAX_TOTAL_CHAT_CHARS = 200000;

/** Appended to an assistant message, or an older user message, that is cut to its cap. */
const CUT_MARKER = '\n\n[…]';

/** A message id longer than this is not kept: a new one is generated. */
const MAX_MESSAGE_ID_CHARS = 200;

const THINK_OPEN = '<think>';
const THINK_CLOSE = '</think>';

export type SanitizeChatMessagesResult =
  | { ok: true; messages: UIMessage[] }
  | { ok: false; status: 400 | 413; error: string };

/** A message as the caps see it: its id, its role and its text. */
interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
}

/** A message of the chat request body: the route reads its id, its role and its text part. */
export interface RequestMessage {
  id: string;
  role: 'user' | 'assistant';
  parts: Array<{ type: 'text'; text: string }>;
}

function reject(status: 400 | 413, error: string): SanitizeChatMessagesResult {
  return { ok: false, status, error };
}

/**
 * Removes the inline reasoning some models write in their text: every `<think>…</think>` block, and an
 * unclosed `<think>` with everything after it. It runs in one pass over the text (no backtracking), because
 * the text comes from the request body.
 */
export function stripThinking(text: string): string {
  const kept: string[] = [];
  let position = 0;
  let open = text.indexOf(THINK_OPEN);
  while (open !== -1) {
    kept.push(text.slice(position, open));
    const close = text.indexOf(THINK_CLOSE, open + THINK_OPEN.length);
    if (close === -1) return kept.join('').trim();
    position = close + THINK_CLOSE.length;
    open = text.indexOf(THINK_OPEN, position);
  }
  kept.push(text.slice(position));
  return kept.join('').trim();
}

/**
 * `text` cut to at most `max` characters: its beginning followed by `marker`, unless it already fits.
 * The cut never leaves half of a surrogate pair.
 */
export function truncateText(text: string, max: number, marker: string): string {
  if (text.length <= max) return text;
  let end = Math.max(0, max - marker.length);
  const lastUnit = text.charCodeAt(end - 1);
  if (end > 0 && lastUnit >= 0xd800 && lastUnit <= 0xdbff) end -= 1;
  return text.slice(0, end) + marker;
}

/** The text a message keeps: its non-blank text parts joined, and the assistant's reasoning removed. */
function messageText(role: 'user' | 'assistant', texts: readonly string[]): string {
  const joined = texts.filter((text) => text.trim() !== '').join('\n\n');
  return role === 'assistant' ? stripThinking(joined) : joined;
}

/**
 * Fits a conversation to the caps by cutting and dropping, never by rejecting. An older turn over its cap is
 * cut to it. While there are more than MAX_CHAT_MESSAGES turns, or more than MAX_TOTAL_CHAT_CHARS characters,
 * the oldest turns are dropped, and after a drop the conversation starts with a user turn if one is left.
 * The last turn, the new user message, is neither cut nor dropped: its size is checked by the caller.
 */
function fitChatHistory(turns: readonly ChatTurn[]): ChatTurn[] {
  const last = turns.length - 1;
  const fitted = turns.map((turn, index) => {
    if (index === last) return turn;
    const cap = turn.role === 'user' ? MAX_USER_TEXT_CHARS : MAX_ASSISTANT_TEXT_CHARS;
    return turn.text.length > cap ? { ...turn, text: truncateText(turn.text, cap, CUT_MARKER) } : turn;
  });

  let total = fitted.reduce((sum, turn) => sum + turn.text.length, 0);
  let first = 0;
  while (first < last && (fitted.length - first > MAX_CHAT_MESSAGES || total > MAX_TOTAL_CHAT_CHARS)) {
    total -= fitted[first].text.length;
    first += 1;
  }
  if (first > 0) {
    while (first < last && fitted[first].role !== 'user') first += 1;
  }
  return fitted.slice(first);
}

/**
 * Validates the history the client sends and rebuilds it with text only, before converting it for the model.
 * It is the trust boundary of /api/chat: the client cannot inject `system` messages or parts that the SDK would
 * download or execute.
 *
 * - Only the `user` and `assistant` roles. The server builds the system prompt.
 * - A user message can only have text parts. Any other part (for example, a `file` with a URL) is a 400: the
 *   SDK would download it on the server.
 * - An assistant message keeps only its text, without inline `<think>` reasoning. Reasoning, steps, sources
 *   and tool parts are silently dropped because the UI itself produces them.
 * - Messages without text are dropped, and the last one must be from the user.
 * - The history is fitted to the caps, never rejected (see fitChatHistory). Only the new user message over
 *   MAX_USER_TEXT_CHARS is a 413. Malformed input is a 400.
 */
export function sanitizeChatMessages(raw: unknown): SanitizeChatMessagesResult {
  if (!Array.isArray(raw) || raw.length === 0) {
    return reject(400, 'messages must be a non-empty array');
  }

  const turns: ChatTurn[] = [];
  for (const item of raw) {
    if (!isRecord(item)) return reject(400, 'Each message must be an object');
    const { role, parts } = item;
    if (role !== 'user' && role !== 'assistant') {
      return reject(400, 'Only user and assistant messages are supported');
    }
    if (!Array.isArray(parts)) return reject(400, 'Each message must have a parts array');

    const texts: string[] = [];
    for (const part of parts) {
      if (!isRecord(part) || part.type !== 'text') {
        if (role === 'user') return reject(400, 'Only text messages are supported');
        continue;
      }
      if (typeof part.text !== 'string') return reject(400, 'Text parts must have a string text');
      texts.push(part.text);
    }

    const text = messageText(role, texts);
    if (text === '') continue;
    turns.push({ id: messageId(item.id), role, text });
  }

  const last = turns.at(-1);
  if (!last) return reject(400, 'The conversation has no text');
  if (last.role !== 'user') return reject(400, 'The last message must be from the user');
  if (last.text.length > MAX_USER_TEXT_CHARS) {
    return reject(413, `user message exceeds ${MAX_USER_TEXT_CHARS} characters of text`);
  }

  const messages = fitChatHistory(turns).map(
    (turn): UIMessage => ({ id: turn.id, role: turn.role, parts: [{ type: 'text', text: turn.text }] }),
  );
  return { ok: true, messages };
}

/**
 * The history a chat request carries, built by the browser: the text of each user and assistant message, with
 * the assistant's inline reasoning removed, fitted to the same caps the route applies. The route keeps exactly
 * this history, and sending less keeps the body under the server's size limit, which the full history of a long
 * conversation would exceed.
 */
export function requestHistory(messages: readonly UIMessage[]): RequestMessage[] {
  const turns: ChatTurn[] = [];
  for (const message of messages) {
    if (message.role !== 'user' && message.role !== 'assistant') continue;
    const texts = message.parts.flatMap((part) => (part.type === 'text' ? [part.text] : []));
    const text = messageText(message.role, texts);
    if (text !== '') turns.push({ id: message.id, role: message.role, text });
  }
  return fitChatHistory(turns).map((turn) => ({
    id: turn.id,
    role: turn.role,
    parts: [{ type: 'text', text: turn.text }],
  }));
}

/** The client's id if it is reasonable; otherwise a new one. */
function messageId(id: unknown): string {
  return typeof id === 'string' && id.length > 0 && id.length <= MAX_MESSAGE_ID_CHARS
    ? id
    : crypto.randomUUID();
}
