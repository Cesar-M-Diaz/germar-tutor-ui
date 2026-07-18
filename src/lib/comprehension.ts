import type {
  DictationResult,
  DictationToken,
  EvaluateResponse,
  GenerateResponse,
} from '../types/comprehension';

/**
 * Normaliza una cadena para comparación de dictado: minúsculas, sin puntuación,
 * sin acentos colapsados a la base, y troceada por espacios. Filtra tokens
 * vacíos (p. ej. dobles espacios).
 */
function tokenize(input: string): string[] {
  const cleaned = input
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // quita diacríticos
    .replace(/[.,!?;:"'`´¿¡()[\]/\\—–-]/g, ' ') // puntuación -> espacio
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length === 0 ? [] : cleaned.split(' ');
}

/**
 * Compara la entrada del usuario con la frase esperada usando la subsecuencia
 * común más larga (LCS) para alinear palabras. Así, una omisión o inserción no
 * descarrila todo el resto de la frase (como lo haría una alineación posicional
 * estricta). Cada palabra esperada se marca correcta si forma parte del match;
 * la precisión combina aciertos, omisiones e inserciones (estilo(error-rate).
 */
export function compareTokens(userInput: string, expected: string): DictationResult {
  const user = tokenize(userInput);
  const exp = tokenize(expected);

  if (exp.length === 0) return { tokens: [], accuracy: 0 };

  // Tabla LCS (booleano: match) para alinear user contra exp.
  const m = user.length;
  const n = exp.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = user[i - 1] === exp[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }

  // Reconstruye qué índices de `exp` fueron matcheados.
  const matchedExp = new Set<number>();
  let i = m;
  let j = n;
  while (i > 0 && j > 0) {
    if (user[i - 1] === exp[j - 1]) {
      matchedExp.add(j - 1);
      i--;
      j--;
    } else if (dp[i - 1][j] >= dp[i][j - 1]) {
      i--;
    } else {
      j--;
    }
  }

  const matchedCount = matchedExp.size;
  const tokens: DictationToken[] = exp.map((word, idx) => ({ word, correct: matchedExp.has(idx) }));

  // accuracy = aciertos / (aciertos + errores). Errores = omisiones (palabras
  // esperadas no dichas) + inserciones (palabras extra del usuario). Esto
  // penaliza tanto faltar como sobrar, sin el efecto cascada de la posición.
  const deletions = n - matchedCount; // esperadas no matcheadas
  const insertions = Math.max(0, m - matchedCount); // extras del usuario
  const denom = matchedCount + deletions + insertions;
  const accuracy = denom === 0 ? 0 : matchedCount / denom;
  return { tokens, accuracy };
}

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

export async function evaluateAnswer(body: {
  question: string;
  userAnswer: string;
  germanText: string;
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
