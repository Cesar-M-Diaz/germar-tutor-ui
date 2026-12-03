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

/** The app_settings key where the settings JSON lives. */
const SETTINGS_KEY = 'generation';
const RUN_AT_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
export const MODEL_ID_MAX = 200;
const LEVELS: readonly GenerationSettings['level'][] = ['A2', 'B1', 'B1-B2', 'B2', 'C1'];
const TTS_VOICES: readonly string[] = GEMINI_TTS_VOICES;
const SETTING_KEYS = Object.keys(DEFAULT_GENERATION_SETTINGS) as (keyof GenerationSettings)[];

/** Validation error for a setting (the API responds 400 with `field`). */
export class SettingsValidationError extends Error {
  readonly field: keyof GenerationSettings;

  constructor(field: keyof GenerationSettings, message: string) {
    super(message);
    this.name = 'SettingsValidationError';
    this.field = field;
  }
}

/** Patch that does not trust the type: any key that is absent or `undefined` is kept as is. */
export type GenerationSettingsPatch = Partial<Record<keyof GenerationSettings, unknown>>;

/** Valid IANA time zone for Intl (throws RangeError if it is not). */
export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions();
    return true;
  } catch {
    return false;
  }
}

/** Session date YYYY-MM-DD in the given time zone. */
export function sessionDateFor(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/**
 * Instant (epoch ms) at which the session day of `now` begins in `timeZone`, its local midnight.
 * The offset of the zone changes on DST days, so the midnight is corrected with the offset found
 * at the first estimate.
 */
export function sessionDayStart(now: Date, timeZone: string): number {
  const midnightAsUtc = Date.parse(`${sessionDateFor(now, timeZone)}T00:00:00Z`);
  const estimate = midnightAsUtc - zoneOffsetMs(midnightAsUtc, timeZone);
  return midnightAsUtc - zoneOffsetMs(estimate, timeZone);
}

/** Offset of a time zone at an instant: its wall-clock time minus UTC, in ms (whole seconds). */
function zoneOffsetMs(epochMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(epochMs));
  const field = (type: string): number => Number(parts.find((part) => part.type === type)?.value);
  const wallClockAsUtc = Date.UTC(
    field('year'),
    field('month') - 1,
    field('day'),
    field('hour'),
    field('minute'),
    field('second'),
  );
  return wallClockAsUtc - Math.floor(epochMs / 1000) * 1000;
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

/** Case-sensitive: the value must match one of RESEARCH_PROVIDERS exactly. */
function parseResearchProvider(value: unknown): ResearchProvider {
  if (!RESEARCH_PROVIDERS.includes(value as ResearchProvider)) {
    throw new SettingsValidationError('researchProvider', `researchProvider must be one of ${RESEARCH_PROVIDERS.join(', ')}`);
  }
  return value as ResearchProvider;
}

/** Case-sensitive: the value must match one of TTS_PROVIDERS exactly. */
function parseTtsProvider(value: unknown): TtsProvider {
  if (!TTS_PROVIDERS.includes(value as TtsProvider)) {
    throw new SettingsValidationError('ttsProvider', `ttsProvider must be one of ${TTS_PROVIDERS.join(', ')}`);
  }
  return value as TtsProvider;
}

/** Case-sensitive: the value must match one of TTS_MODELS exactly. */
function parseTtsModel(value: unknown): TtsModel {
  if (!TTS_MODELS.includes(value as TtsModel)) {
    throw new SettingsValidationError('ttsModel', `ttsModel must be one of ${TTS_MODELS.join(', ')}`);
  }
  return value as TtsModel;
}

/** Case-sensitive: the value must match one of GEMINI_TTS_VOICES exactly (e.g. "Kore"). */
function parseTtsVoice(value: unknown): string {
  if (typeof value !== 'string' || !TTS_VOICES.includes(value)) {
    throw new SettingsValidationError('ttsVoice', `ttsVoice must be one of ${TTS_VOICES.join(', ')}`);
  }
  return value;
}

type Parsers = { [K in keyof GenerationSettings]: (value: unknown) => GenerationSettings[K] };

/** Shape validation of each field (does not check that the provider exists). */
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
 * The user's effective settings: what is stored on top of DEFAULT_GENERATION_SETTINGS.
 * A stored field that no longer passes the shape validation goes back to its default.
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
      // Invalid stored value: the default is kept.
    }
  }
  return settings;
}

/**
 * Validates the fields present in `patch`, merges them with the user's current settings
 * and saves the result. Throws SettingsValidationError without writing anything if any
 * field is invalid. `providerId` must exist in providers.config.json.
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
