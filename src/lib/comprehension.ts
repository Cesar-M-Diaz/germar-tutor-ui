import type {
  EvaluateResponse,
  GenerateResponse,
} from '../types/comprehension';

// --- Client for the comprehension API (I/O only, no logic) ---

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

/** The server loads the German text from the feed (date/topic/part), never the client. */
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
