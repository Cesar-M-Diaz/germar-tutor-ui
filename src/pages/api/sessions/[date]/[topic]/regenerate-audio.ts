/**
 * Audio regeneration of a session: POST /api/sessions/:date/:topic/regenerate-audio → 202 { run }.
 *
 * Queues the regeneration in the generation queue (generator/queue.ts): the session's German text is read
 * aloud again with the user's voice settings, and the audio replaces the existing parts. It costs one TTS
 * call per part, so it counts toward the caps like a manual run; it runs one at a time, with the 20-minute
 * deadline, can be cancelled and shows in the run history.
 *
 * - 400 for a malformed date or topic; 404 when the session has no German text (`-de.md`).
 * - 422 when that text cannot be read aloud within MAX_TTS_PARTS parts (checked before queueing).
 * - 409 while an audio regeneration of the same session is queued or running.
 * - 429 when the user has MAX_ACTIVE_RUNS_PER_USER runs queued or running, or MAX_MANUAL_RUNS_PER_DAY
 *   manual runs and audio regenerations today.
 */
import type { APIRoute } from 'astro';
import { jsonError, methodNotAllowed } from '../../../../../lib/api';
import { requestUser } from '../../../../../lib/auth/user';
import { readSessionGermanMarkdown, speechPartsOf } from '../../../../../lib/generator/pipeline';
import {
  AudioRunBusyError,
  DailyManualLimitError,
  enqueueAudioRun,
  MAX_ACTIVE_RUNS_PER_USER,
  MAX_MANUAL_RUNS_PER_DAY,
  RunQueueFullError,
} from '../../../../../lib/generator/queue';
import { logError } from '../../../../../lib/logSafe';
import { SAFE_DATE_REGEX, SAFE_TOPIC_REGEX } from '../../../../../lib/sessions';

export const POST: APIRoute = ({ params, locals }) => {
  const { userId } = requestUser(locals);

  const date = params.date ?? '';
  const topic = params.topic ?? '';
  if (!SAFE_DATE_REGEX.test(date) || !SAFE_TOPIC_REGEX.test(topic)) {
    return jsonError(400, 'Fecha o tema de sesión no válidos');
  }

  try {
    const markdown = readSessionGermanMarkdown(userId, date, topic);
    if (markdown === null) return jsonError(404, 'La sesión no tiene texto en alemán');
    try {
      speechPartsOf(markdown);
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'texto no válido';
      return jsonError(422, `No se puede regenerar el audio: ${reason}.`);
    }

    const run = enqueueAudioRun({ userId, sessionDate: date, sessionTopic: topic });
    return new Response(JSON.stringify({ run }), {
      status: 202,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    if (err instanceof AudioRunBusyError) {
      return jsonError(409, 'Ya hay una regeneración de audio de esta sesión en cola o en curso.');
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
    logError('[generation] POST /api/sessions/:date/:topic/regenerate-audio error', '', err);
    return jsonError(500, 'No se pudo encolar la regeneración del audio.');
  }
};

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
