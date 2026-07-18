/** Modo de ejercicio de comprensión auditiva. */
export type ComprehensionMode = 'open' | 'mc';

/** Pregunta abierta generada por la IA (modo 'open'). */
export interface OpenQuestion {
  id: string;
  question: string;
  /** Feedback de la IA tras evaluar la respuesta del usuario. */
  evaluation?: { correct: boolean; feedback: string };
}

/** Afirmación verdadero/falso generada por la IA (modo 'mc'). */
export interface MCItem {
  id: string;
  statement: string;
  answer: boolean;
  explanation: string;
}

/** Respuesta del endpoint generate-questions según el modo. */
export type GenerateResponse =
  | { mode: 'open'; questions: string[] }
  | { mode: 'mc'; items: Array<{ statement: string; answer: boolean; explanation: string }> };

/** Respuesta del endpoint evaluate-answer. */
export interface EvaluateResponse {
  correct: boolean;
  feedback: string;
}
