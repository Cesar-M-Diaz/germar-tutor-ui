import type { APIRoute } from 'astro';
import { generateText } from 'ai';
import { getModel, getProviderConfig } from '../../../lib/providers';
import type { EvaluateResponse } from '../../../types/comprehension';

const SYSTEM_PROMPT = `Eres un evaluador de comprensión auditiva de alemán para hispanohablantes.
El usuario escuchó un texto en alemán y responde en español a una pregunta sobre él.
Evalúas si la respuesta demuestra comprensión correcta del contenido (no exiges redacción perfecta).
Devuelves SIEMPRE JSON válido: {"correct": true|false, "feedback": "explicación breve en español"}.
Si es incorrecto o incompleto, feedback explica qué faltó o qué se malinterpretó, citando el dato del texto.`;

export const POST: APIRoute = async ({ request }) => {
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonError(400, 'Invalid JSON');
  }

  const { question, userAnswer, germanText, providerId, modelId } = body;
  if (!question || !userAnswer || !germanText || !providerId || !modelId) {
    return jsonError(400, 'Missing required fields: question, userAnswer, germanText, providerId, modelId');
  }

  const providerConfig = getProviderConfig(providerId);
  if (!providerConfig) return jsonError(400, `Unknown provider: ${providerId}`);

  let model;
  try {
    model = getModel(providerId, modelId);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    return jsonError(400, message);
  }

  try {
    const result = await generateText({
      model,
      system: SYSTEM_PROMPT,
      prompt: `PREGUNTA: ${question}
RESPUESTA DEL USUARIO: ${userAnswer}
TEXTO EN ALEMÁN (fuente de verdad): ${germanText}`,
    });

    const fenced = result.text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = fenced ? fenced[1] : result.text;
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start === -1 || end === -1) throw new Error('No se halló JSON en la respuesta');
    const parsed: unknown = JSON.parse(candidate.slice(start, end + 1));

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
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('[comprehension/evaluate] error:', message);
    return jsonError(502, `La IA no pudo evaluar: ${message}`);
  }
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function jsonError(status: number, error: string): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}
