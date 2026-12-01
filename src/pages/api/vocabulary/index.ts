import type { APIRoute } from 'astro';
import { requestUser } from '../../../lib/auth/user';
import { getDb } from '../../../lib/database';
import { SAFE_DATE_REGEX, SAFE_TOPIC_REGEX } from '../../../lib/sessions';
import {
  countVocabulary,
  insertWord,
  getWordsBySession,
  getAllWords,
  normalizeOptionalText,
  MAX_WORDS_PER_USER,
  VOCAB_MAX_LENGTH,
  type VocabTextField,
} from '../../../lib/vocabulary';
import { jsonError, methodNotAllowed } from '../../../lib/api';
import type { NewVocabulary } from '../../../types/vocabulary';
import { logError } from '../../../lib/logSafe';

const OPTIONAL_TEXT_FIELDS: VocabTextField[] = ['translation', 'context', 'ai_note', 'cloze_sentence'];

function isTextOrNull(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isLanguage(value: unknown): value is 'de' | 'es' {
  return value === 'de' || value === 'es';
}

export const GET: APIRoute = async ({ url, locals }) => {
  try {
    const { userId } = requestUser(locals);
    const db = getDb();
    const date = url.searchParams.get('date');
    const topic = url.searchParams.get('topic');

    const words = date && topic
      ? getWordsBySession(db, date, topic, userId)
      : getAllWords(db, userId);

    return new Response(JSON.stringify({ words }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    logError('[vocabulary] GET /api/vocabulary error', '', err);
    return jsonError(500, 'Internal error');
  }
};

/**
 * POST /api/vocabulary — creates a word. Only the known fields are copied
 * (the rest of the body is ignored); id, dates and SRS state are assigned by the server.
 * session_date and session_topic follow the feed session format, and each user
 * has a cap of MAX_WORDS_PER_USER words (409 when it is exceeded).
 */
export const POST: APIRoute = async ({ request, locals }) => {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, 'Invalid JSON');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return jsonError(400, 'Body must be a JSON object');
  }
  const fields = body as Record<string, unknown>;

  if (!fields.word || !fields.session_date || !fields.session_topic) {
    return jsonError(400, 'Missing required fields: word, session_date, session_topic');
  }

  const { word, session_date, session_topic } = fields;
  if (
    typeof word !== 'string' ||
    typeof session_date !== 'string' ||
    typeof session_topic !== 'string'
  ) {
    return jsonError(400, 'Invalid field types: word, session_date and session_topic must be strings');
  }
  // Same format as the session routes: no "../" or long texts in the DB.
  if (!SAFE_DATE_REGEX.test(session_date)) {
    return jsonError(400, 'Invalid field: session_date must have the format YYYY-MM-DD');
  }
  if (!SAFE_TOPIC_REGEX.test(session_topic)) {
    return jsonError(400, 'Invalid field: session_topic must be 1-80 characters (letters, digits, "_" or "-")');
  }

  const trimmedWord = word.trim();
  if (trimmedWord === '') return jsonError(400, 'Invalid field: word must not be empty');
  if (trimmedWord.length > VOCAB_MAX_LENGTH.word) {
    return jsonError(400, `Field too long: word (max ${VOCAB_MAX_LENGTH.word} characters)`);
  }

  const optional: Partial<Record<VocabTextField, string | null>> = {};
  for (const field of OPTIONAL_TEXT_FIELDS) {
    const raw = fields[field];
    if (raw === undefined) continue;
    if (!isTextOrNull(raw)) {
      return jsonError(400, `Invalid field types: ${field} must be a string or null`);
    }
    const value = normalizeOptionalText(raw);
    if (value !== null && value.length > VOCAB_MAX_LENGTH[field]) {
      return jsonError(400, `Field too long: ${field} (max ${VOCAB_MAX_LENGTH[field]} characters)`);
    }
    optional[field] = value;
  }

  const language = fields.language ?? 'de';
  if (!isLanguage(language)) {
    return jsonError(400, 'Invalid field: language must be "de" or "es"');
  }

  const newWord: NewVocabulary = {
    word: trimmedWord,
    translation: optional.translation,
    context: optional.context,
    ai_note: optional.ai_note,
    cloze_sentence: optional.cloze_sentence,
    session_date,
    session_topic,
    language,
  };

  try {
    const { userId } = requestUser(locals);
    const db = getDb();
    // Per-user cap before inserting. With no await between the COUNT and the INSERT, two
    // concurrent inserts from the same process cannot overshoot it.
    if (countVocabulary(db, userId) >= MAX_WORDS_PER_USER) {
      return jsonError(409, 'Has llegado al límite de palabras guardadas');
    }
    const created = insertWord(db, newWord, userId);

    return new Response(JSON.stringify(created), {
      status: 201,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    logError('[vocabulary] POST /api/vocabulary error', '', err);
    return jsonError(500, 'Internal error');
  }
};

export const ALL: APIRoute = () => methodNotAllowed(['GET', 'POST']);
