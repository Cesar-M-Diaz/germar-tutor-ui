import type {
  EvaluateResponse,
  GenerateResponse,
} from '../types/comprehension';

// --- Cliente de la API de comprensión (solo I/O, sin lógica) ---

export async function generateQuestions(body: {
  date: string;
  topic: string;
  part: string;
  mode: 'open' | 'mc';
  providerId: string;
  modelId: string;
}): Promise<GenerateResponse> {
  const res = await fetch('/api/comprehension/generate-questions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({ error: 'request failed' }));
    throw new Error(data.error ?? `Error ${res.status}`);
  }
  return (await res.json()) as GenerateResponse;
}

/** El texto alemán lo carga el servidor desde el feed (date/topic/part), nunca el cliente. */
export async function evaluateAnswer(body: {
  question: string;
  userAnswer: string;
  date: string;
  topic: string;
  part: string;
  providerId: string;
  modelId: string;
}): Promise<EvaluateResponse> {
  const res = await fetch('/api/comprehension/evaluate-answer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({ error: 'request failed' }));
    throw new Error(data.error ?? `Error ${res.status}`);
  }
  return (await res.json()) as EvaluateResponse;
}
