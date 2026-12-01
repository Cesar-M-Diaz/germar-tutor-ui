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
import type { GenerateResponse } from '../../../types/comprehension';
import { logError } from '../../../lib/logSafe';

/** Output and retry caps for the model call (AGENTS.md security rule 8). */
const MAX_OUTPUT_TOKENS = 4096;
const MAX_RETRIES = 1;

/** Name of the language for the explanations (the learner's base language). */
function explanationLanguage(baseLanguage: BaseLanguage): string {
  return baseLanguage === 'en' ? 'INGLÉS' : 'ESPAÑOL';
}

function systemPrompt(baseLanguage: BaseLanguage): string {
  const audience = baseLanguage === 'en' ? 'anglohablantes' : 'hispanohablantes';
  return `Eres un generador de ejercicios de comprensión auditiva de alemán para ${audience}.
Devuelves SIEMPRE JSON válido, sin texto fuera del JSON, sin markdown, sin explicaciones.
Las PREGUNTAS y AFIRMACIONES van en ALEMÁN: el objetivo es que el alumno practique entender el alemán hablado.
Las EXPLICACIONES van en ${explanationLanguage(baseLanguage)} (el idioma base del alumno).`;
}

function buildOpenPrompt(germanText: string): string {
  return `A partir del siguiente texto en alemán, genera 3 preguntas de comprensión en ALEMÁN que se puedan responder escuchándolo.
Las preguntas deben cubrir distintos puntos del texto y requerir comprensión (no traducción literal).
Devuelve EXACTAMENTE este formato JSON:
{"questions": ["Frage 1 auf Deutsch", "Frage 2 auf Deutsch", "Frage 3 auf Deutsch"]}

TEXTO:
${germanText}`;
}

function buildMcPrompt(germanText: string, baseLanguage: BaseLanguage): string {
  return `A partir del siguiente texto en alemán, genera 4 afirmaciones de verdadero o falso en ALEMÁN.
Mezcla verdaderas y falsas (al menos una de cada). Las afirmaciones deben poder verificarse con el texto.
Las explicaciones van en ${explanationLanguage(baseLanguage)} (el idioma base del alumno).
Devuelve EXACTAMENTE este formato JSON:
{"items": [{"statement": "Aussage auf Deutsch", "answer": true, "explanation": "Erklärung ..."}, ...]}

TEXTO:
${germanText}`;
}

type Validation<T> = { ok: true; value: T } | { ok: false; error: string };

/** Validates the full shape of the model's JSON in 'open' mode. */
function validateOpenQuestions(raw: Record<string, unknown>): Validation<string[]> {
  const questions = raw.questions;
  if (!Array.isArray(questions) || questions.length === 0) {
    return { ok: false, error: 'questions debe ser un array no vacío de strings' };
  }
  if (!questions.every((q) => typeof q === 'string' && q.trim().length > 0)) {
    return { ok: false, error: 'cada pregunta debe ser un string no vacío' };
  }
  return { ok: true, value: questions as string[] };
}

interface McItem {
  statement: string;
  answer: boolean;
  explanation: string;
}

/** Validates the full shape of the model's JSON in 'mc' mode. */
function validateMcItems(raw: Record<string, unknown>): Validation<McItem[]> {
  const items = raw.items;
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, error: 'items debe ser un array no vacío de objetos' };
  }
  for (const item of items) {
    if (!isRecord(item)) {
      return { ok: false, error: 'cada item debe ser un objeto' };
    }
    if (typeof item.statement !== 'string' || item.statement.trim().length === 0) {
      return { ok: false, error: 'item.statement debe ser un string no vacío' };
    }
    if (typeof item.answer !== 'boolean') {
      return { ok: false, error: 'item.answer debe ser un booleano' };
    }
    if (typeof item.explanation !== 'string') {
      return { ok: false, error: 'item.explanation debe ser un string' };
    }
  }
  return { ok: true, value: items as McItem[] };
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

  const { date, topic, part, mode, providerId, modelId } = body;
  if (
    !isNonEmptyString(date) ||
    !isNonEmptyString(topic) ||
    !isNonEmptyString(part) ||
    !isNonEmptyString(mode) ||
    !isNonEmptyString(providerId) ||
    !isNonEmptyString(modelId)
  ) {
    return jsonError(400, 'Missing required fields: date, topic, part, mode, providerId, modelId');
  }
  if (mode !== 'open' && mode !== 'mc') {
    return jsonError(400, "mode must be 'open' or 'mc'");
  }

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
    // Each exercise is an independent conversation: new session per request.
    model = getModel(providerId, modelId, { sessionId: randomUUID(), userId });
  } catch (err) {
    logError('[comprehension/generate] getModel error', '', err);
    return jsonError(400, 'Proveedor no disponible o no configurado.');
  }

  const quota = consumeAiQuota(getDb(), userId, 'comprehension');
  if (!quota.ok) return aiLimitResponse(quota);

  try {
    const result = await generateText({
      model,
      system: systemPrompt(baseLanguage),
      prompt:
        mode === 'open'
          ? buildOpenPrompt(germanText)
          : buildMcPrompt(germanText, baseLanguage),
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      maxRetries: MAX_RETRIES,
      abortSignal: llmAbortSignal(request),
    });
    const raw = extractJson(result.text);
    if (!isRecord(raw)) {
      return jsonError(502, 'La IA no devolvió un objeto JSON válido.');
    }

    let payload: GenerateResponse;
    if (mode === 'open') {
      const v = validateOpenQuestions(raw);
      if (!v.ok) {
        return jsonError(502, `La IA devolvió un formato inválido: ${v.error}`);
      }
      payload = { mode: 'open', questions: v.value };
    } else {
      const v = validateMcItems(raw);
      if (!v.ok) {
        return jsonError(502, `La IA devolvió un formato inválido: ${v.error}`);
      }
      payload = { mode: 'mc', items: v.value };
    }
    return new Response(JSON.stringify(payload), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    logError('[comprehension/generate] error', '', err);
    return jsonError(502, 'La IA no pudo generar el ejercicio.');
  }
};

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
