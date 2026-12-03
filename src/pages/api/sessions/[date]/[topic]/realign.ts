/**
 * Re-alignment of a session's audio: POST /api/sessions/:date/:topic/realign → 200 { parts }.
 *
 * Recomputes the `.cues.json` of each audio part from its audio, using the text stored in the sidecar
 * (generator/realign.ts). No TTS call is made: the cost is the CPU of decoding, so the route has its own
 * per-user bucket (`realign`, rateLimit.ts). Only one re-alignment runs at a time in the process (409).
 *
 * - 400 for a malformed date or topic; 404 when the session has no audio parts.
 * - 200 { parts: [{ part, status: 'aligned' | 'unchanged' | 'skipped', reason? }] }. No paths in the response.
 * - The feed is the caller's own (getUserOutputDir), so another user's session is not reachable.
 */
import type { APIRoute } from 'astro';
import { jsonError, methodNotAllowed } from '../../../../../lib/api';
import { requestUser } from '../../../../../lib/auth/user';
import { getUserOutputDir } from '../../../../../lib/config';
import { getDb } from '../../../../../lib/database';
import { listSessionAudioParts, realignSessionAudio, type SessionAudioPart } from '../../../../../lib/generator/realign';
import { getRunningAudioRun } from '../../../../../lib/generator/runs';
import { logError } from '../../../../../lib/logSafe';
import { aiLimitResponse, consumeAiQuota } from '../../../../../lib/rateLimit';
import { SAFE_DATE_REGEX, SAFE_TOPIC_REGEX } from '../../../../../lib/sessions';

/** The whole re-alignment; each part also has its own decoding timeout (decodeAudioToPcm). */
const REQUEST_TIMEOUT_MS = 5 * 60_000;

/** Only one re-alignment runs at a time in this process: each one decodes audio with ffmpeg. */
let realignInProgress = false;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

export const POST: APIRoute = async ({ request, params, locals }) => {
  const { userId } = requestUser(locals);

  const date = params.date ?? '';
  const topic = params.topic ?? '';
  if (!SAFE_DATE_REGEX.test(date) || !SAFE_TOPIC_REGEX.test(topic)) {
    return jsonError(400, 'Fecha o tema de sesión no válidos');
  }

  let parts: SessionAudioPart[];
  try {
    parts = listSessionAudioParts(getUserOutputDir(userId), date, topic);
  } catch {
    return jsonError(400, 'Fecha o tema de sesión no válidos');
  }
  if (parts.length === 0) return jsonError(404, 'La sesión no tiene audio');

  if (realignInProgress) {
    return jsonError(409, 'Ya hay una re-alineación en curso. Inténtalo de nuevo en unos segundos.');
  }
  // A regeneration of this session replaces the audio the cues describe: wait until it is over.
  const db = getDb();
  if (getRunningAudioRun(db, userId, date, topic)) {
    return jsonError(409, 'Hay una regeneración de audio de esta sesión en cola o en curso. Espera a que termine.');
  }
  // Counted right before the work: a refused call consumes nothing.
  const quota = consumeAiQuota(db, userId, 'realign');
  if (!quota.ok) return aiLimitResponse(quota);

  realignInProgress = true;
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  try {
    const results = await realignSessionAudio({ parts, signal: AbortSignal.any([request.signal, timeout]) });
    return json({ parts: results });
  } catch (err) {
    if (timeout.aborted) return jsonError(504, 'La re-alineación tardó demasiado.');
    if (request.signal.aborted) return jsonError(499, 'Petición cancelada.');
    logError('[session-realign] could not re-align the session', `${date}/${topic}`, err);
    return jsonError(500, 'No se pudo re-alinear el audio de la sesión.');
  } finally {
    realignInProgress = false;
  }
};

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
