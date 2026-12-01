import type { APIRoute } from 'astro';
import { requestUser } from '../../../../../lib/auth/user';
import {
  DailyManualLimitError,
  enqueueRun,
  MAX_ACTIVE_RUNS_PER_USER,
  MAX_MANUAL_RUNS_PER_DAY,
  RunQueueFullError,
  TopicBusyError,
  TopicNotFoundError,
} from '../../../../../lib/generator/queue';
import { jsonError, methodNotAllowed } from '../../../../../lib/api';
import { logError } from '../../../../../lib/logSafe';

/**
 * POST /api/generation/topics/:id/run → 202 { run }. Starts a manual generation
 * (processed in the background). 404 if the topic does not exist; 409 if a run is already
 * in progress for that topic; 429 if the user has MAX_ACTIVE_RUNS_PER_USER runs queued or
 * running, or MAX_MANUAL_RUNS_PER_DAY manual runs today.
 */
export const POST: APIRoute = ({ params, locals }) => {
  const { id } = params;
  if (!id) return jsonError(400, 'Missing id');

  try {
    const { userId } = requestUser(locals);
    const run = enqueueRun({ topicId: id, trigger: 'manual', userId });
    return new Response(JSON.stringify({ run }), {
      status: 202,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    if (err instanceof TopicNotFoundError) return jsonError(404, 'Not found');
    if (err instanceof TopicBusyError) {
      return jsonError(409, 'A generation is already running for this topic');
    }
    if (err instanceof RunQueueFullError) {
      return jsonError(
        429,
        `Ya tienes ${MAX_ACTIVE_RUNS_PER_USER} generaciones en cola. Espera a que terminen.`,
      );
    }
    if (err instanceof DailyManualLimitError) {
      return jsonError(429, `Has alcanzado el máximo de ${MAX_MANUAL_RUNS_PER_DAY} generaciones manuales por día.`);
    }
    logError('[generation] POST /api/generation/topics/:id/run error', '', err);
    return jsonError(500, 'Internal error');
  }
};

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
