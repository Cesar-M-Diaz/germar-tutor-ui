import type { APIRoute } from 'astro';
import { requestUser } from '../../../lib/auth/user';
import { getDb } from '../../../lib/database';
import {
  deleteWord,
  normalizeOptionalText,
  reviewWord,
  updateWord,
  VOCAB_MAX_LENGTH,
} from '../../../lib/vocabulary';
import type { ReviewGrade, VocabularyPatch } from '../../../types/vocabulary';
import { jsonError, methodNotAllowed } from '../../../lib/api';
import { logError } from '../../../lib/logSafe';

const VALID_GRADES: ReviewGrade[] = ['again', 'hard', 'good', 'easy'];

const EDITABLE_TEXT_FIELDS = ['translation', 'context'] as const;

function isTextOrNull(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

export const DELETE: APIRoute = async ({ params, locals }) => {
  const { id } = params;
  if (!id) return jsonError(400, 'Missing id');

  const { userId } = requestUser(locals);
  const db = getDb();
  const deleted = deleteWord(db, id, userId);

  if (!deleted) return jsonError(404, 'Not found');

  return new Response(null, { status: 204 });
};

/**
 * PATCH /api/vocabulary/:id — edits word, translation and/or context. Only
 * those fields are copied (the rest of the body is ignored); `null` or empty text in translation/context
 * clears the value. Responds with the updated word.
 */
export const PATCH: APIRoute = async ({ params, request, locals }) => {
  const { id } = params;
  if (!id) return jsonError(400, 'Missing id');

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

  const patch: VocabularyPatch = {};

  if (fields.word !== undefined) {
    const word = fields.word;
    if (typeof word !== 'string') {
      return jsonError(400, 'Invalid field types: word must be a string');
    }
    const trimmed = word.trim();
    if (trimmed === '') return jsonError(400, 'Invalid field: word must not be empty');
    if (trimmed.length > VOCAB_MAX_LENGTH.word) {
      return jsonError(400, `Field too long: word (max ${VOCAB_MAX_LENGTH.word} characters)`);
    }
    patch.word = trimmed;
  }

  for (const field of EDITABLE_TEXT_FIELDS) {
    const raw = fields[field];
    if (raw === undefined) continue;
    if (!isTextOrNull(raw)) {
      return jsonError(400, `Invalid field types: ${field} must be a string or null`);
    }
    const value = normalizeOptionalText(raw);
    if (value !== null && value.length > VOCAB_MAX_LENGTH[field]) {
      return jsonError(400, `Field too long: ${field} (max ${VOCAB_MAX_LENGTH[field]} characters)`);
    }
    patch[field] = value;
  }

  if (Object.keys(patch).length === 0) {
    return jsonError(400, 'No updatable fields: send word, translation and/or context');
  }

  try {
    const { userId } = requestUser(locals);
    const db = getDb();
    const updated = updateWord(db, id, patch, userId);

    if (!updated) return jsonError(404, 'Not found');

    return new Response(JSON.stringify(updated), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    logError('[vocabulary] PATCH /api/vocabulary/:id error', '', err);
    return jsonError(500, 'Internal error');
  }
};

export const POST: APIRoute = async ({ params, request, locals }) => {
  const { id } = params;
  if (!id) return jsonError(400, 'Missing id');

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, 'Invalid JSON');
  }

  if (!body.grade || !VALID_GRADES.includes(body.grade)) {
    return jsonError(400, 'Missing or invalid field: grade (again|hard|good|easy)');
  }

  const { userId } = requestUser(locals);
  const db = getDb();
  const updated = reviewWord(db, id, body.grade as ReviewGrade, Date.now(), userId);

  if (!updated) return jsonError(404, 'Not found');

  return new Response(JSON.stringify(updated), {
    headers: { 'Content-Type': 'application/json' },
  });
};

export const ALL: APIRoute = () => methodNotAllowed(['DELETE', 'PATCH', 'POST']);
