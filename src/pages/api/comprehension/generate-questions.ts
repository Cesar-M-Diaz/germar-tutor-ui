import type { APIRoute } from 'astro';
import { generateText } from 'ai';
import { loadAudioCues } from '../../../lib/sessions';
import { getOutputDir } from '../../../lib/config';
import { getModel, getProviderConfig } from '../../../lib/providers';
import type { GenerateResponse } from '../../../types/comprehension';

const SYSTEM_PROMPT = `Eres un generador de ejercicios de comprensión auditiva de alemán para hispanohablantes.
Devuelves SIEMPRE JSON válido, sin texto fuera del JSON, sin markdown, sin explicaciones.
Las PREGUNTAS, AFIRMACIONES y EXPLICACIONES van en ALEMÁN: el objetivo es que el alumno practique entender el alemán hablado.`;

function buildOpenPrompt(germanText: string): string {
  return `A partir del siguiente texto en alemán, genera 3 preguntas de comprensión en ALEMÁN que se puedan responder escuchándolo.
Las preguntas deben cubrir distintos puntos del texto y requerir comprensión (no traducción literal).
Devuelve EXACTAMENTE este formato JSON:
{"questions": ["Frage 1 auf Deutsch", "Frage 2 auf Deutsch", "Frage 3 auf Deutsch"]}

TEXTO:
${germanText}`;
}

function buildMcPrompt(germanText: string): string {
  return `A partir del siguiente texto en alemán, genera 4 afirmaciones de verdadero o falso en ALEMÁN.
Mezcla verdaderas y falsas (al menos una de cada). Las afirmaciones deben poder verificarse con el texto.
Las explicaciones también van en alemán.
Devuelve EXACTAMENTE este formato JSON:
{"items": [{"statement": "Aussage auf Deutsch", "answer": true, "explanation": "Erklärung auf Deutsch"}, ...]}

TEXTO:
${germanText}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type Validation<T> = { ok: true; value: T } | { ok: false; error: string };

/** Valida la forma completa del JSON del modelo en modo 'open'. */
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

/** Valida la forma completa del JSON del modelo en modo 'mc'. */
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

/** Extrae el primer objeto JSON válido de un texto (tolera fences/explicaciones). */
function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('No se halló JSON en la respuesta');
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    throw new Error('JSON inválido en la respuesta del modelo');
  }
}

export const POST: APIRoute = async ({ request }) => {
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, 'Invalid JSON');
  }

  const { date, topic, part, mode, providerId, modelId } = body;
  if (!date || !topic || !part || !mode || !providerId || !modelId) {
    return jsonError(400, 'Missing required fields: date, topic, part, mode, providerId, modelId');
  }
  if (mode !== 'open' && mode !== 'mc') {
    return jsonError(400, "mode must be 'open' or 'mc'");
  }

  const cues = loadAudioCues(getOutputDir(), date, topic, part);
  if (!cues) {
    return jsonError(404, 'No hay cues de alineación para esta parte (requiere audio regenerado).');
  }
  const germanText = cues.text;

  const providerConfig = getProviderConfig(providerId);
  if (!providerConfig) return jsonError(400, `Unknown provider: ${providerId}`);

  let model;
  try {
    model = getModel(providerId, modelId);
  } catch (err) {
    console.error('[comprehension/generate] getModel error:', err);
    return jsonError(400, 'Proveedor no disponible o no configurado.');
  }

  try {
    const result = await generateText({
      model,
      system: SYSTEM_PROMPT,
      prompt: mode === 'open' ? buildOpenPrompt(germanText) : buildMcPrompt(germanText),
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
    console.error('[comprehension/generate] error:', err);
    return jsonError(502, 'La IA no pudo generar el ejercicio.');
  }
};

function jsonError(status: number, error: string): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
