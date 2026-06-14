import type { APIRoute } from 'astro';
import { getDb } from '../../../lib/database';
import { insertWord, getWordsBySession, getAllWords } from '../../../lib/vocabulary';

export const GET: APIRoute = async ({ url }) => {
  const db = getDb();
  const date = url.searchParams.get('date');
  const topic = url.searchParams.get('topic');

  const words = date && topic
    ? getWordsBySession(db, date, topic)
    : getAllWords(db);

  return new Response(JSON.stringify({ words }), {
    headers: { 'Content-Type': 'application/json' },
  });
};

export const POST: APIRoute = async ({ request }) => {
  let body;
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (!body.word || !body.session_date || !body.session_topic) {
    return new Response(
      JSON.stringify({ error: 'Missing required fields: word, session_date, session_topic' }),
      { status: 400, headers: { 'Content-Type': 'application/json' } },
    );
  }

  const db = getDb();
  const word = insertWord(db, body);

  return new Response(JSON.stringify(word), {
    status: 201,
    headers: { 'Content-Type': 'application/json' },
  });
};
