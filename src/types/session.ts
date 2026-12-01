export interface Session {
  date: string;
  topic: string;
  /**
   * Title of the reference text. The historical name 'titleEs' is kept even when the
   * session only has English: it is never empty (it falls back to titleEn, titleDe or the topic).
   */
  titleEs: string;
  /** Title of the English text (`-en.md`), if the session has an English version. */
  titleEn?: string;
  titleDe: string;
  wordCount?: number;
  difficultyLevel?: string;
  textFiles: {
    es: string | null;
    en: string | null;
    de: string | null;
  };
  /** Base languages that exist on disk for this session ('es' and/or 'en'). */
  availableBaseLanguages?: ('es' | 'en')[];
  researchFile: string | null;
  audioFiles: string[];
  outputDir: string;
}

/** An alignment cue (sentence ↔ time) within an audio file. */
export interface Cue {
  offset: number;
  duration: number;
  text: string;
}

/** Cues sidecar for one audio part (the .cues.json format from hermes). */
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
  /** Title of the English text, when the session was generated with base language 'en'. */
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
