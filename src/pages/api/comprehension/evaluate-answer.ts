import type { APIRoute } from 'astro';
import { randomUUID } from 'node:crypto';
import { generateText } from 'ai';
import { loadAudioCues } from '../../../lib/sessions';
import { requestUser } from '../../../lib/auth/user';
import { getUserOutputDir } from '../../../lib/config';
import { getModel, getProviderConfig } from '../../../lib/providers';
import { getDb } from '../../../lib/database';
import { parseBaseLanguage, resolveRequestLanguage, type BaseLanguage } from '../../../lib/preferences';
import {
  extractJson,
  isNonEmptyString,
  isRecord,
  jsonError,
  llmAbortSignal,
  methodNotAllowed,
} from '../../../lib/api';
import { aiLimitResponse, consumeAiQuota } from '../../../lib/rateLimit';
import type { EvaluateResponse } from '../../../types/comprehension';
import { logError } from '../../../lib/logSafe';

/** Body limits: the route must not act as an LLM proxy for arbitrary texts. */
const MAX_QUESTION_CHARS = 500;
const MAX_ANSWER_CHARS = 2000;
/** Output and retry caps for the model call (AGENTS.md security rule 8). */
const MAX_OUTPUT_TOKENS = 2048;
const MAX_RETRIES = 1;

/** The feedback (and the language of the expected answer) follows the learner's base language. */
function systemPrompt(baseLanguage: BaseLanguage): string {
  const audience = baseLanguage === 'en' ? 'anglohablantes' : 'hispanohablantes';
  const answerLanguage = baseLanguage === 'en' ? 'en inglés' : 'en español';
  const feedbackLanguage = baseLanguage === 'en' ? 'inglés' : 'español';
  return `Eres un evaluador de comprensión auditiva de alemán para ${audience}.
El usuario escuchó un texto en alemán y responde ${answerLanguage} a una pregunta sobre él.
Evalúas si la respuesta demuestra comprensión correcta del contenido (no exiges redacción perfecta).
Devuelves SIEMPRE JSON válido: {"correct": true|false, "feedback": "explicación breve en ${feedbackLanguage}"}.
Si es incorrecto o incompleto, feedback explica qué faltó o qué se malinterpretó, citando el dato del texto.`;
}

export const POST: APIRoute = async ({ request, locals, cookies }) => {
  const { userId } = requestUser(locals);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, 'Invalid JSON');
  }
  if (!isRecord(body)) return jsonError(400, 'Request body must be a JSON object');

  const { question, userAnswer, date, topic, part, providerId, modelId } = body;
  if (
    !isNonEmptyString(question) ||
    !isNonEmptyString(userAnswer) ||
    !isNonEmptyString(date) ||
    !isNonEmptyString(topic) ||
    !isNonEmptyString(part) ||
    !isNonEmptyString(providerId) ||
    !isNonEmptyString(modelId)
  ) {
    return jsonError(
      400,
      'Missing required fields: question, userAnswer, date, topic, part, providerId, modelId',
    );
  }
  if (question.length > MAX_QUESTION_CHARS) {
    return jsonError(400, `question must be at most ${MAX_QUESTION_CHARS} characters`);
  }
  if (userAnswer.length > MAX_ANSWER_CHARS) {
    return jsonError(400, `userAnswer must be at most ${MAX_ANSWER_CHARS} characters`);
  }

  // The German text (source of truth) is read from the user's feed, never from the client.
  const cues = loadAudioCues(getUserOutputDir(userId), date, topic, part);
  if (!cues || !isNonEmptyString(cues.text)) {
    return jsonError(404, 'No hay cues de alineación para esta parte (requiere audio regenerado).');
  }
  const germanText = cues.text;

  // Base language: the one from the body (validated) or the user's (preferences → cookie → 'es').
  const baseLanguage = parseBaseLanguage(body.baseLanguage) ?? resolveRequestLanguage({
    cookies,
    ...(locals?.user ? { db: getDb(), userId, isAuthenticated: true } : {}),
  });

  const providerConfig = getProviderConfig(providerId);
  if (!providerConfig) return jsonError(400, `Unknown provider: ${providerId}`);

  let model;
  try {
    // Each evaluation is an independent request: new session per request.
    model = getModel(providerId, modelId, { sessionId: randomUUID(), userId });
  } catch (err) {
    logError('[comprehension/evaluate] getModel error', '', err);
    return jsonError(400, 'Proveedor no disponible o no configurado.');
  }

  const quota = consumeAiQuota(getDb(), userId, 'comprehension');
  if (!quota.ok) return aiLimitResponse(quota);

  try {
    const result = await generateText({
      model,
      system: systemPrompt(baseLanguage),
      prompt: `PREGUNTA: ${question}
RESPUESTA DEL USUARIO: ${userAnswer}
TEXTO EN ALEMÁN (fuente de verdad): ${germanText}`,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      maxRetries: MAX_RETRIES,
      abortSignal: llmAbortSignal(request),
    });

    const parsed = extractJson(result.text);
    if (!isRecord(parsed) || typeof parsed.correct !== 'boolean' || typeof parsed.feedback !== 'string') {
      return jsonError(
        502,
        'La IA devolvió un formato inválido: se esperaba {"correct": boolean, "feedback": string}.',
      );
    }
    const evaluation: EvaluateResponse = { correct: parsed.correct, feedback: parsed.feedback };
    return new Response(JSON.stringify(evaluation), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    logError('[comprehension/evaluate] error', '', err);
    return jsonError(502, 'La IA no pudo evaluar la respuesta.');
  }
};

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
