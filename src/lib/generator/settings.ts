import type { Database as DatabaseType } from 'better-sqlite3';
import {
  DEFAULT_GENERATION_SETTINGS,
  GEMINI_TTS_VOICES,
  RESEARCH_PROVIDERS,
  TTS_MODELS,
  TTS_PROVIDERS,
  type GenerationSettings,
  type ResearchProvider,
  type TtsModel,
  type TtsProvider,
} from '../../types/generation';
import { DEFAULT_USER_ID } from '../auth/user';
import { getProviderConfig } from '../providers';
import { isRecord } from '../api';

/** Clave de app_settings donde vive el JSON de ajustes. */
const SETTINGS_KEY = 'generation';
const RUN_AT_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
export const MODEL_ID_MAX = 200;
const LEVELS: readonly GenerationSettings['level'][] = ['A2', 'B1', 'B1-B2', 'B2', 'C1'];
const TTS_VOICES: readonly string[] = GEMINI_TTS_VOICES;
const SETTING_KEYS = Object.keys(DEFAULT_GENERATION_SETTINGS) as (keyof GenerationSettings)[];

/** Error de validación de un ajuste (la API responde 400 con `field`). */
export class SettingsValidationError extends Error {
  readonly field: keyof GenerationSettings;

  constructor(field: keyof GenerationSettings, message: string) {
    super(message);
    this.name = 'SettingsValidationError';
    this.field = field;
  }
}

/** Patch sin confiar en el tipo: cualquier clave ausente o `undefined` se conserva. */
export type GenerationSettingsPatch = Partial<Record<keyof GenerationSettings, unknown>>;

/** Zona horaria IANA válida para Intl (lanza RangeError si no lo es). */
export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions();
    return true;
  } catch {
    return false;
  }
}

/** Fecha de la sesión YYYY-MM-DD en la zona dada. */
export function sessionDateFor(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

function parseProviderId(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new SettingsValidationError('providerId', 'providerId must be a non-empty string');
  }
  return value.trim();
}

function parseModelId(value: unknown): string {
  if (typeof value !== 'string') {
    throw new SettingsValidationError('modelId', 'modelId must be a string');
  }
  const modelId = value.trim();
  if (modelId === '' || modelId.length > MODEL_ID_MAX) {
    throw new SettingsValidationError('modelId', `modelId must be between 1 and ${MODEL_ID_MAX} characters`);
  }
  return modelId;
}

function parseRunAt(value: unknown): string {
  if (typeof value !== 'string' || !RUN_AT_PATTERN.test(value)) {
    throw new SettingsValidationError('runAt', 'runAt must be a local time in HH:MM format (00:00–23:59)');
  }
  return value;
}

function parseTimezone(value: unknown): string {
  if (typeof value !== 'string' || !isValidTimeZone(value)) {
    throw new SettingsValidationError('timezone', 'timezone must be a valid IANA zone, e.g. Europe/Berlin');
  }
  return value;
}

function parseLevel(value: unknown): GenerationSettings['level'] {
  if (!LEVELS.includes(value as GenerationSettings['level'])) {
    throw new SettingsValidationError('level', `level must be one of ${LEVELS.join(', ')}`);
  }
  return value as GenerationSettings['level'];
}

/** Distingue mayúsculas: el valor debe coincidir exactamente con uno de RESEARCH_PROVIDERS. */
function parseResearchProvider(value: unknown): ResearchProvider {
  if (!RESEARCH_PROVIDERS.includes(value as ResearchProvider)) {
    throw new SettingsValidationError('researchProvider', `researchProvider must be one of ${RESEARCH_PROVIDERS.join(', ')}`);
  }
  return value as ResearchProvider;
}

/** Distingue mayúsculas: el valor debe coincidir exactamente con uno de TTS_PROVIDERS. */
function parseTtsProvider(value: unknown): TtsProvider {
  if (!TTS_PROVIDERS.includes(value as TtsProvider)) {
    throw new SettingsValidationError('ttsProvider', `ttsProvider must be one of ${TTS_PROVIDERS.join(', ')}`);
  }
  return value as TtsProvider;
}

/** Distingue mayúsculas: el valor debe coincidir exactamente con uno de TTS_MODELS. */
function parseTtsModel(value: unknown): TtsModel {
  if (!TTS_MODELS.includes(value as TtsModel)) {
    throw new SettingsValidationError('ttsModel', `ttsModel must be one of ${TTS_MODELS.join(', ')}`);
  }
  return value as TtsModel;
}

/** Distingue mayúsculas: el valor debe coincidir exactamente con una de GEMINI_TTS_VOICES (p. ej. "Kore"). */
function parseTtsVoice(value: unknown): string {
  if (typeof value !== 'string' || !TTS_VOICES.includes(value)) {
    throw new SettingsValidationError('ttsVoice', `ttsVoice must be one of ${TTS_VOICES.join(', ')}`);
  }
  return value;
}

type Parsers = { [K in keyof GenerationSettings]: (value: unknown) => GenerationSettings[K] };

/** Validación de forma de cada campo (sin comprobar que el proveedor exista). */
const PARSERS: Parsers = {
  providerId: parseProviderId,
  modelId: parseModelId,
  runAt: parseRunAt,
  timezone: parseTimezone,
  level: parseLevel,
  researchProvider: parseResearchProvider,
  ttsProvider: parseTtsProvider,
  ttsModel: parseTtsModel,
  ttsVoice: parseTtsVoice,
};

function parseInto<K extends keyof GenerationSettings>(
  target: Partial<GenerationSettings>,
  key: K,
  value: unknown,
): void {
  target[key] = PARSERS[key](value);
}

function readStoredSettings(db: DatabaseType, userId: string): Record<string, unknown> {
  const row = db
    .prepare('SELECT value FROM app_settings WHERE user_id = ? AND key = ?')
    .get(userId, SETTINGS_KEY) as { value: string } | undefined;
  if (!row) return {};
  try {
    const parsed: unknown = JSON.parse(row.value);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Ajustes efectivos del usuario: lo guardado sobre DEFAULT_GENERATION_SETTINGS. Un campo
 * guardado que ya no pasa la validación de forma vuelve a su valor por defecto.
 */
export function getGenerationSettings(
  db: DatabaseType,
  userId: string = DEFAULT_USER_ID,
): GenerationSettings {
  const stored = readStoredSettings(db, userId);
  const settings: GenerationSettings = { ...DEFAULT_GENERATION_SETTINGS };
  for (const key of SETTING_KEYS) {
    if (stored[key] === undefined) continue;
    try {
      parseInto(settings, key, stored[key]);
    } catch {
      // Valor guardado inválido: se mantiene el default.
    }
  }
  return settings;
}

/**
 * Valida los campos presentes en `patch`, los mezcla con los ajustes actuales del usuario y
 * guarda el resultado. Lanza SettingsValidationError sin escribir nada si algún
 * campo no es válido. `providerId` debe existir en providers.config.json.
 */
export function updateGenerationSettings(
  db: DatabaseType,
  patch: GenerationSettingsPatch,
  userId: string = DEFAULT_USER_ID,
): GenerationSettings {
  const changes: Partial<GenerationSettings> = {};
  for (const key of SETTING_KEYS) {
    const raw = patch[key];
    if (raw === undefined) continue;
    parseInto(changes, key, raw);
  }
  if (changes.providerId !== undefined && !getProviderConfig(changes.providerId)) {
    throw new SettingsValidationError('providerId', `Unknown providerId: ${changes.providerId}`);
  }

  return db.transaction((): GenerationSettings => {
    const next: GenerationSettings = { ...getGenerationSettings(db, userId), ...changes };
    db.prepare(`
      INSERT INTO app_settings (user_id, key, value) VALUES (?, ?, ?)
      ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value
    `).run(userId, SETTINGS_KEY, JSON.stringify(next));
    return next;
  })();
}
