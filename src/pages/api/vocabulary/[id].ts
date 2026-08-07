import type { APIRoute } from 'astro';
import { getDb } from '../../../lib/database';
import { deleteWord, reviewWord } from '../../../lib/vocabulary';
import type { ReviewGrade } from '../../../types/vocabulary';
import { methodNotAllowed } from '../../../lib/api';

const VALID_GRADES: ReviewGrade[] = ['again', 'hard', 'good', 'easy'];

export const DELETE: APIRoute = async ({ params }) => {
  const { id } = params;
  if (!id) {
    return new Response(JSON.stringify({ error: 'Missing id' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const db = getDb();
  const deleted = deleteWord(db, id);

  if (!deleted) {
    return new Response(JSON.stringify({ error: 'Not found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  return new Response(null, { status: 204 });
};

export const POST: APIRoute = async ({ params, request }) => {
  const { id } = params;
  if (!id) {
    return new Response(JSON.stringify({ error: 'Missing id' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  if (!body.grade || !VALID_GRADES.includes(body.grade)) {
    return new Response(
      JSON.stringify({ error: 'Missing or invalid field: grade (again|hard|good|easy)' }),
      { status: 400, headers: { 'Content-Type': 'application/json' } },
    );
  }

  const db = getDb();
  const updated = reviewWord(db, id, body.grade as ReviewGrade, Date.now());

  if (!updated) {
    return new Response(JSON.stringify({ error: 'Not found' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  return new Response(JSON.stringify(updated), {
    headers: { 'Content-Type': 'application/json' },
  });
};

export const ALL: APIRoute = () => methodNotAllowed(['DELETE', 'POST']);
