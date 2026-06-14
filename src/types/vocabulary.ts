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
}

export interface NewVocabulary {
  word: string;
  translation?: string;
  context?: string;
  ai_note?: string;
  session_date: string;
  session_topic: string;
  language?: string;
}
