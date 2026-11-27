export interface Vocabulary {
  id: string;
  word: string;
  translation: string | null;
  context: string | null;
  ai_note: string | null;
  session_date: string;
  session_topic: string;
  language: string;
  created_at: number;
  ease_factor: number;
  interval_days: number;
  repetitions: number;
  due_at: number | null;
  last_reviewed: number | null;
  cloze_sentence: string | null;
}

export interface NewVocabulary {
  word: string;
  translation?: string | null;
  context?: string | null;
  ai_note?: string | null;
  cloze_sentence?: string | null;
  session_date: string;
  session_topic: string;
  language?: string;
}

/**
 * Campos editables de una palabra (PATCH /api/vocabulary/:id). Solo se modifican
 * los presentes. En translation/context, `null` o texto vacío borran el valor.
 */
export interface VocabularyPatch {
  word?: string;
  translation?: string | null;
  context?: string | null;
}

/** SM-2 review grade (Again = forgot, Easy = trivial). */
export type ReviewGrade = 'again' | 'hard' | 'good' | 'easy';
