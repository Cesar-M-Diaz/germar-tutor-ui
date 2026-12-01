import type { APIRoute } from 'astro';
import { requestUser } from '../../../../../lib/auth/user';
import { getDb } from '../../../../../lib/database';
import { cancelRun } from '../../../../../lib/generator/queue';
import { finishRun, getRun, RUN_CANCELLED_ERROR } from '../../../../../lib/generator/runs';
import { jsonError, methodNotAllowed } from '../../../../../lib/api';
import { logError } from '../../../../../lib/logSafe';

/** A run id is a UUID (36 characters); a longer path segment cannot match any run. */
const RUN_ID_MAX_LENGTH = 64;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/**
 * POST /api/generation/runs/:id/cancel → 200 { ok: true }. Cancels a queued or running
 * generation of the user: a queued one is dropped, the one in progress is aborted and is
 * recorded as «Cancelado» once the pipeline stops. 404 if the run does not exist or belongs
 * to another user; 409 if it has already finished.
 */
export const POST: APIRoute = ({ params, locals }) => {
  const { id } = params;
  if (!id || id.length > RUN_ID_MAX_LENGTH) return jsonError(404, 'Generación no encontrada');

  try {
    const { userId } = requestUser(locals);
    const db = getDb();
    const run = getRun(db, id, userId);
    if (!run) return jsonError(404, 'Generación no encontrada');
    if (run.status !== 'running') {
      return jsonError(409, 'La generación ya terminó; no se puede cancelar.');
    }

    // Not in the queue (for example, a run left behind by a restart): close it here.
    if (!cancelRun(id)) finishRun(db, id, { status: 'error', error: RUN_CANCELLED_ERROR });
    return json({ ok: true });
  } catch (err) {
    logError('[generation] POST /api/generation/runs/:id/cancel error', '', err);
    return jsonError(500, 'Internal error');
  }
};

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
