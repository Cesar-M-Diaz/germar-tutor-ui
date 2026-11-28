/**
 * Contrato compartido de la generación de sesiones (pipeline, scheduler, API y UI).
 * Las filas de SQLite viven en `generation_topics` / `generation_runs` / `app_settings`
 * (ver APP_TABLES_SQL en src/lib/database.ts).
 */
import type { BaseLanguage } from '../lib/preferences';

/** Día de la semana: 0 = domingo … 6 = sábado (como Date#getDay). */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** Un tema que la app genera automáticamente en los días indicados. */
export interface GenerationTopic {
  id: string;
  /** Nombre visible, p. ej. "Inteligencia Artificial". */
  name: string;
  /**
   * Slug para los nombres de archivo del feed (`YYYY-MM-DD-<slug>-de.md`).
   * Debe cumplir el charset de sessions.ts: /^[a-z0-9-]{1,60}$/ (sin acentos).
   */
  slug: string;
  /** Indicaciones libres para investigar y redactar (enfoque, fuentes, país…). */
  instructions: string;
  days: Weekday[];
  enabled: boolean;
  created_at: number;
  updated_at: number;
}

export type GenerationTrigger = 'schedule' | 'manual';
export type GenerationStatus = 'running' | 'success' | 'error';

/** Pasos del pipeline, en orden. */
export type GenerationStep = 'research' | 'write' | 'translate' | 'files' | 'audio' | 'done';

export interface GenerationRun {
  id: string;
  topic_id: string | null;
  topic_name: string;
  trigger: GenerationTrigger;
  status: GenerationStatus;
  step: GenerationStep | null;
  /** YYYY-MM-DD en la zona horaria de los ajustes. */
  session_date: string | null;
  /** Slug usado en los archivos (puede llevar sufijo `-2` si ya existía). */
  session_topic: string | null;
  error: string | null;
  /** Log legible, una línea por evento. */
  log: string;
  started_at: number;
  finished_at: number | null;
}

/** Ajustes globales de generación (`app_settings` clave 'generation', JSON). */
export interface GenerationSettings {
  /** Proveedor/modelo usados para investigar, redactar y traducir. */
  providerId: string;
  modelId: string;
  /** Hora local "HH:MM" a partir de la cual el scheduler lanza los temas del día. */
  runAt: string;
  /** Zona horaria IANA para runAt y para la fecha de la sesión. */
  timezone: string;
  /** Nivel del alemán generado. */
  level: 'A2' | 'B1' | 'B1-B2' | 'B2' | 'C1';
  /** Motor de investigación web (auto, Google Search Grounding o Tavily/RSS). */
  researchProvider: ResearchProvider;
  /** Proveedor de voz (OpenRouter o Google AI directo). */
  ttsProvider: TtsProvider;
  /** Modelo de voz (Gemini TTS). */
  ttsModel: TtsModel;
  /** Voz de Gemini TTS (una de GEMINI_TTS_VOICES). */
  ttsVoice: string;
}

/** Motores de búsqueda web soportados en la investigación. */
export const RESEARCH_PROVIDERS = ['auto', 'google', 'standard'] as const;
export type ResearchProvider = (typeof RESEARCH_PROVIDERS)[number];

/** Proveedores de voz soportados (OpenRouter o API directa de Google AI). */
export const TTS_PROVIDERS = ['openrouter', 'google'] as const;
export type TtsProvider = (typeof TTS_PROVIDERS)[number];

/** Modelos de voz soportados (en Google directo se elimina el prefijo "google/"). */
export const TTS_MODELS = ['google/gemini-3.8-flash-lite-tts', 'google/gemini-3.8-flash-tts'] as const;
export type TtsModel = (typeof TTS_MODELS)[number];

/** Voces de Gemini TTS (las mismas que usa el proyecto narrator). */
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
 * Entrada del pipeline (src/lib/generator/pipeline.ts). El pipeline NO toca
 * `generation_runs`: informa del progreso vía `onStep`/`log` y devuelve dónde
 * escribió la sesión. Quien lo llama (cola/scheduler) gestiona la fila del run.
 */
export interface RunGenerationInput {
  runId: string;
  /** Propietario de la generación (`'default'` si se omite). */
  userId?: string;
  topic: GenerationTopic;
  settings: GenerationSettings;
  /**
   * Idioma base del texto de referencia (`-es.md` o `-en.md`). Por defecto 'es',
   * para que las ejecuciones antiguas sigan escribiendo exactamente lo mismo.
   */
  baseLanguage?: BaseLanguage;
  /** Fecha de la sesión YYYY-MM-DD (calculada por quien llama en settings.timezone). */
  sessionDate: string;
  onStep: (step: GenerationStep) => void;
  log: (line: string) => void;
  signal?: AbortSignal;
}

export interface RunGenerationResult {
  sessionDate: string;
  /** Slug final usado en los archivos. */
  sessionTopic: string;
  /** Nombres de archivo escritos en el feed. */
  files: string[];
}
