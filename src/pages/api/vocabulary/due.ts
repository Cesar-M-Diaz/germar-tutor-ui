import type { APIRoute } from 'astro';
import { getDb } from '../../../lib/database';
import { getDueWords } from '../../../lib/vocabulary';

export const GET: APIRoute = async () => {
  const db = getDb();
  const words = getDueWords(db, Date.now());
  return new Response(JSON.stringify({ words }), {
    headers: { 'Content-Type': 'application/json' },
  });
};
