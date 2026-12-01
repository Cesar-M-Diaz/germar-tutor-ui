import type { APIRoute } from 'astro';
import { requestUser } from '../../../lib/auth/user';
import { getDb } from '../../../lib/database';
import { getDueWords } from '../../../lib/vocabulary';
import { jsonError, methodNotAllowed } from '../../../lib/api';
import { logError } from '../../../lib/logSafe';

export const GET: APIRoute = async ({ locals }) => {
  try {
    const { userId } = requestUser(locals);
    const db = getDb();
    const words = getDueWords(db, Date.now(), userId);
    return new Response(JSON.stringify({ words }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    logError('[vocabulary] GET /api/vocabulary/due error', '', err);
    return jsonError(500, 'Internal error');
  }
};

export const ALL: APIRoute = () => methodNotAllowed(['GET']);
