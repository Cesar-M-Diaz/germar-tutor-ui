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
    console.error('[vocabulary] GET /api/vocabulary error:', err);
    return jsonError(500, 'Internal error');
  }
};

/**
 * POST /api/vocabulary — alta de una palabra. Solo se copian los campos conocidos
 * (el resto del body se ignora); id, fechas y estado SRS los asigna el servidor.
 * session_date y session_topic siguen el formato de las sesiones del feed, y cada usuario
 * tiene un tope de MAX_WORDS_PER_USER palabras (409 al superarlo).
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
  // Mismo formato que las rutas de sesión: sin "../" ni textos largos en la BD.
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
    // Tope por usuario antes de insertar. Sin await entre el COUNT y el INSERT, dos altas
    // concurrentes del mismo proceso no pueden adelantarse y superarlo.
    if (countVocabulary(db, userId) >= MAX_WORDS_PER_USER) {
      return jsonError(409, 'Has llegado al límite de palabras guardadas');
    }
    const created = insertWord(db, newWord, userId);

    return new Response(JSON.stringify(created), {
      status: 201,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    console.error('[vocabulary] POST /api/vocabulary error:', err);
    return jsonError(500, 'Internal error');
  }
};

export const ALL: APIRoute = () => methodNotAllowed(['GET', 'POST']);
