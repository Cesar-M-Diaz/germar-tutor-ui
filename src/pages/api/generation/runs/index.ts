import type { APIRoute } from 'astro';
import { requestUser } from '../../../../lib/auth/user';
import { getDb } from '../../../../lib/database';
import { listRuns } from '../../../../lib/generator/runs';
import { jsonError, methodNotAllowed } from '../../../../lib/api';
import { logError } from '../../../../lib/logSafe';

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

/** GET /api/generation/runs?limit=20 (1–100) → { runs } for the user, most recent first. */
export const GET: APIRoute = ({ url, locals }) => {
  const raw = url.searchParams.get('limit');
  let limit = DEFAULT_LIMIT;
  if (raw !== null) {
    limit = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
    if (!(limit >= 1 && limit <= MAX_LIMIT)) {
      return jsonError(400, `limit must be an integer between 1 and ${MAX_LIMIT}`);
    }
  }

  try {
    const { userId } = requestUser(locals);
    return new Response(JSON.stringify({ runs: listRuns(getDb(), { limit, userId }) }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    logError('[generation] GET /api/generation/runs error', '', err);
    return jsonError(500, 'Internal error');
  }
};

export const ALL: APIRoute = () => methodNotAllowed(['GET']);
