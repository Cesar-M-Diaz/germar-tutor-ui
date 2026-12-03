/**
 * Shared contract for session generation (pipeline, scheduler, API and UI).
 * SQLite rows live in `generation_topics` / `generation_runs` / `app_settings`
 * (see APP_TABLES_SQL in src/lib/database.ts).
 */
import type { BaseLanguage } from '../lib/preferences';

/** Day of the week: 0 = Sunday … 6 = Saturday (as Date#getDay). */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** A topic the app generates automatically on the given days. */
export interface GenerationTopic {
  id: string;
  /** Display name, e.g. "Inteligencia Artificial". */
  name: string;
  /**
   * Slug for the feed file names (`YYYY-MM-DD-<slug>-de.md`).
   * Must match the charset in sessions.ts: /^[a-z0-9-]{1,60}$/ (no accents).
   */
  slug: string;
  /** Free-form instructions for researching and writing (focus, sources, country…). */
  instructions: string;
  days: Weekday[];
  enabled: boolean;
  created_at: number;
  updated_at: number;
}

/**
 * Why a run was created. 'audio' regenerates the audio of an existing session (no topic: topic_id is
 * NULL, so it never covers a topic for the scheduler); it counts toward the per-user caps like a manual run.
 */
export type GenerationTrigger = 'schedule' | 'manual' | 'audio';
export type GenerationStatus = 'running' | 'success' | 'error';

/** Pipeline steps, in order. */
export type GenerationStep = 'research' | 'write' | 'translate' | 'files' | 'audio' | 'done';

export interface GenerationRun {
  id: string;
  topic_id: string | null;
  topic_name: string;
  trigger: GenerationTrigger;
  status: GenerationStatus;
  step: GenerationStep | null;
  /** YYYY-MM-DD in the settings time zone. */
  session_date: string | null;
  /** Slug used in the file names (may carry a `-2` suffix if it already existed). */
  session_topic: string | null;
  error: string | null;
  /** Human-readable log, one line per event. */
  log: string;
  started_at: number;
  finished_at: number | null;
}

/** Global generation settings (`app_settings` key 'generation', JSON). */
export interface GenerationSettings {
  /** Provider/model used to research, write and translate. */
  providerId: string;
  modelId: string;
  /** Local time "HH:MM" from which the scheduler launches the day's topics. */
  runAt: string;
  /** IANA time zone for runAt and for the session date. */
  timezone: string;
  /** Level of the generated German. */
  level: 'A2' | 'B1' | 'B1-B2' | 'B2' | 'C1';
  /** Web research engine (auto, Google Search Grounding or Tavily/RSS). */
  researchProvider: ResearchProvider;
  /** Voice provider (OpenRouter or direct Google AI). */
  ttsProvider: TtsProvider;
  /** Voice model (Gemini TTS). */
  ttsModel: TtsModel;
  /** Gemini TTS voice (one of GEMINI_TTS_VOICES). */
  ttsVoice: string;
}

/** Web search engines supported for research. */
export const RESEARCH_PROVIDERS = ['auto', 'google', 'standard'] as const;
export type ResearchProvider = (typeof RESEARCH_PROVIDERS)[number];

/** Supported voice providers (OpenRouter or the direct Google AI API). */
export const TTS_PROVIDERS = ['openrouter', 'google'] as const;
export type TtsProvider = (typeof TTS_PROVIDERS)[number];

/** Supported voice models (the "google/" prefix is dropped for direct Google). */
export const TTS_MODELS = ['google/gemini-3.8-flash-lite-tts', 'google/gemini-3.8-flash-tts'] as const;
export type TtsModel = (typeof TTS_MODELS)[number];

/** Gemini TTS voices (the same ones the narrator project uses). */
export const GEMINI_TTS_VOICES = [
  'Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir', 'Leda', 'Orus', 'Aoede',
  'Callirrhoe', 'Autonoe', 'Enceladus', 'Iapetus', 'Umbriel', 'Algieba',
  'Despina', 'Erinome', 'Algenib', 'Rasalgethi', 'Laomedeia', 'Achernar',
  'Alnilam', 'Schedar', 'Gacrux', 'Pulcherrima', 'Achird', 'Zubenelgenubi',
  'Vindemiatrix', 'Sadachbia', 'Sadaltager', 'Sulafat',
] as const;

export const DEFAULT_GENERATION_SETTINGS: GenerationSettings = {
  providerId: 'opencode-go',
  modelId: 'glm-5.1',
  runAt: '07:00',
  timezone: 'Europe/Berlin',
  level: 'B1-B2',
  researchProvider: 'auto',
  ttsProvider: 'openrouter',
  ttsModel: 'google/gemini-3.8-flash-lite-tts',
  ttsVoice: 'Kore',
};

/**
 * Pipeline input (src/lib/generator/pipeline.ts). The pipeline does NOT touch
 * `generation_runs`: it reports progress via `onStep`/`log` and returns where it
 * wrote the session. The caller (queue/scheduler) manages the run row.
 */
export interface RunGenerationInput {
  runId: string;
  /** Owner of the generation (`'default'` when omitted). */
  userId?: string;
  topic: GenerationTopic;
  settings: GenerationSettings;
  /**
   * Base language of the reference text (`-es.md` or `-en.md`). Defaults to 'es',
   * so older runs keep writing exactly the same files.
   */
  baseLanguage?: BaseLanguage;
  /** Session date YYYY-MM-DD (computed by the caller in settings.timezone). */
  sessionDate: string;
  onStep: (step: GenerationStep) => void;
  log: (line: string) => void;
  signal?: AbortSignal;
}

export interface RunGenerationResult {
  sessionDate: string;
  /** Final slug used in the file names. */
  sessionTopic: string;
  /** File names written to the feed. */
  files: string[];
}

/**
 * Input of an audio regeneration (src/lib/generator/pipeline.ts regenerateSessionAudio): the session's
 * German text is read aloud again with the user's current voice settings.
 */
export interface RegenerateAudioInput {
  runId: string;
  userId: string;
  /** Session whose audio is replaced (its `<date>-<sessionTopic>-de.md` is the text read). */
  sessionDate: string;
  sessionTopic: string;
  settings: GenerationSettings;
  onStep: (step: GenerationStep) => void;
  log: (line: string) => void;
  signal?: AbortSignal;
}

export interface RegenerateAudioResult {
  sessionDate: string;
  sessionTopic: string;
  /** Number of audio parts written. */
  parts: number;
}
