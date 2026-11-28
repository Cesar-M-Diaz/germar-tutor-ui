import type { APIRoute } from 'astro';
import { requestUser } from '../../../../../lib/auth/user';
import { enqueueRun, TopicBusyError, TopicNotFoundError } from '../../../../../lib/generator/queue';
import { jsonError, methodNotAllowed } from '../../../../../lib/api';

/**
 * POST /api/generation/topics/:id/run → 202 { run }. Lanza una generación manual
 * (se procesa en segundo plano). 404 si el tema no existe; 409 si ya hay un run
 * en curso para ese tema.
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
    console.error('[generation] POST /api/generation/topics/:id/run error:', err);
    return jsonError(500, 'Internal error');
  }
};

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
