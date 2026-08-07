import type { APIRoute } from 'astro';
import { getDb } from '../../../lib/database';
import { insertWord, getWordsBySession, getAllWords } from '../../../lib/vocabulary';
import { jsonError, methodNotAllowed } from '../../../lib/api';

export const GET: APIRoute = async ({ url }) => {
  try {
    const db = getDb();
    const date = url.searchParams.get('date');
    const topic = url.searchParams.get('topic');

    const words = date && topic
      ? getWordsBySession(db, date, topic)
      : getAllWords(db);

    return new Response(JSON.stringify({ words }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    console.error('[vocabulary] GET /api/vocabulary error:', err);
    return jsonError(500, 'Internal error');
  }
};

export const POST: APIRoute = async ({ request }) => {
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, 'Invalid JSON');
  }

  if (!body.word || !body.session_date || !body.session_topic) {
    return jsonError(400, 'Missing required fields: word, session_date, session_topic');
  }

  if (
    typeof body.word !== 'string' ||
    typeof body.session_date !== 'string' ||
    typeof body.session_topic !== 'string'
  ) {
    return jsonError(400, 'Invalid field types: word, session_date and session_topic must be strings');
  }

  try {
    const db = getDb();
    const word = insertWord(db, body);

    return new Response(JSON.stringify(word), {
      status: 201,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    console.error('[vocabulary] POST /api/vocabulary error:', err);
    return jsonError(500, 'Internal error');
  }
};

export const ALL: APIRoute = () => methodNotAllowed(['GET', 'POST']);
