export interface Session {
  date: string;
  topic: string;
  titleEs: string;
  titleDe: string;
  wordCount?: number;
  difficultyLevel?: string;
  textFiles: {
    es: string | null;
    de: string | null;
  };
  researchFile: string | null;
  audioFiles: string[];
  outputDir: string;
}

export interface LastSessionJson {
  date: string;
  day_of_week: string;
  scheduled_topic: string;
  actual_topic: string;
  title_es: string;
  title_de: string;
  grammar_structures: unknown[];
  word_count: number;
  difficulty_level: string;
  text_files: {
    es: string;
    de: string;
  };
  research_file: string;
  audio_files: string[];
  output_dir: string;
}
