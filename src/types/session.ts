export interface Session {
  date: string;
  topic: string;
  /**
   * Título del texto de referencia. Se mantiene el nombre histórico 'titleEs' aunque la
   * sesión solo tenga inglés: nunca queda vacío (cae a titleEn, titleDe o el topic).
   */
  titleEs: string;
  /** Título del texto inglés (`-en.md`), si la sesión tiene versión en inglés. */
  titleEn?: string;
  titleDe: string;
  wordCount?: number;
  difficultyLevel?: string;
  textFiles: {
    es: string | null;
    en: string | null;
    de: string | null;
  };
  /** Idiomas base que existen en disco para esta sesión ('es' y/o 'en'). */
  availableBaseLanguages?: ('es' | 'en')[];
  researchFile: string | null;
  audioFiles: string[];
  outputDir: string;
}

/** Una pista de alineación oración↔tiempo dentro de un audio. */
export interface Cue {
  offset: number;
  duration: number;
  text: string;
}

/** Sidecar de cues para una parte de audio (formato del .cues.json de hermes). */
export interface AudioCues {
  voice: string;
  text: string;
  cues: Cue[];
}

export interface LastSessionJson {
  date: string;
  day_of_week: string;
  scheduled_topic: string;
  actual_topic: string;
  title_es: string;
  /** Título del texto inglés, cuando la sesión se generó con idioma base 'en'. */
  title_en?: string;
  title_de: string;
  grammar_structures: unknown[];
  word_count: number;
  difficulty_level: string;
  text_files: {
    es: string;
    en?: string;
    de: string;
  };
  research_file: string;
  audio_files: string[];
  output_dir: string;
}
