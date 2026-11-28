import type { APIRoute } from 'astro';
import { requestUser } from '../../lib/auth/user';
import { getDb } from '../../lib/database';
import { getStats } from '../../lib/stats';
import { jsonError, methodNotAllowed } from '../../lib/api';

export const GET: APIRoute = async ({ locals }) => {
  try {
    const { userId } = requestUser(locals);
    const db = getDb();
    const stats = getStats(db, Date.now(), userId);
    return new Response(JSON.stringify(stats), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    console.error('[stats] GET /api/stats error:', err);
    return jsonError(500, 'Internal error');
  }
};

export const ALL: APIRoute = () => methodNotAllowed(['GET']);
