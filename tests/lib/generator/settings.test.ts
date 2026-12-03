import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Database as DatabaseType } from 'better-sqlite3';
import { openDatabase } from '../../../src/lib/database';
import {
  getGenerationSettings,
  isValidTimeZone,
  MODEL_ID_MAX,
  SettingsValidationError,
  sessionDateFor,
  sessionDayStart,
  updateGenerationSettings,
} from '../../../src/lib/generator/settings';
import {
  DEFAULT_GENERATION_SETTINGS,
  GEMINI_TTS_VOICES,
  RESEARCH_PROVIDERS,
  TTS_MODELS,
  TTS_PROVIDERS,
} from '../../../src/types/generation';

// Only 'opencode-go' and 'other' exist in this test's provider config.
vi.mock('../../../src/lib/providers', () => ({
  getProviderConfig: (id: string) =>
    id === 'opencode-go' || id === 'other'
      ? { id, name: id, baseURL: 'https://example.test/v1', apiKeyEnv: 'TEST_KEY' }
      : null,
}));

let db: DatabaseType;

beforeEach(() => {
  db = openDatabase(':memory:');
});

afterEach(() => {
  db.close();
});

function storeRaw(value: string): void {
  db.prepare("INSERT INTO app_settings (key, value) VALUES ('generation', ?)").run(value);
}

describe('getGenerationSettings', () => {
  it('returns the defaults when nothing is stored', () => {
    expect(getGenerationSettings(db)).toEqual(DEFAULT_GENERATION_SETTINGS);
  });

  it('returns a copy so callers cannot mutate the defaults', () => {
    getGenerationSettings(db).runAt = '23:59';
    expect(DEFAULT_GENERATION_SETTINGS.runAt).toBe('07:00');
  });

  it('merges the stored values over the defaults', () => {
    storeRaw(JSON.stringify({ runAt: '06:30', level: 'C1' }));
    expect(getGenerationSettings(db)).toEqual({
      ...DEFAULT_GENERATION_SETTINGS,
      runAt: '06:30',
      level: 'C1',
    });
  });

  it('falls back to the default for a stored field that is no longer valid', () => {
    storeRaw(JSON.stringify({ runAt: '99:00', level: 'C1' }));
    expect(getGenerationSettings(db)).toMatchObject({ runAt: '07:00', level: 'C1' });
  });

  it('falls back to the defaults when the stored JSON is corrupt', () => {
    storeRaw('{not json');
    expect(getGenerationSettings(db)).toEqual(DEFAULT_GENERATION_SETTINGS);
  });

  it('gives legacy stored JSON without voice fields the default voice', () => {
    storeRaw(JSON.stringify({ runAt: '06:30', level: 'C1' }));
    expect(getGenerationSettings(db)).toMatchObject({
      runAt: '06:30',
      level: 'C1',
      ttsModel: DEFAULT_GENERATION_SETTINGS.ttsModel,
      ttsVoice: DEFAULT_GENERATION_SETTINGS.ttsVoice,
    });
  });

  it('keeps valid stored voice fields', () => {
    storeRaw(JSON.stringify({ ttsModel: 'google/gemini-3.8-flash-tts', ttsVoice: 'Zephyr' }));
    expect(getGenerationSettings(db)).toMatchObject({
      ttsModel: 'google/gemini-3.8-flash-tts',
      ttsVoice: 'Zephyr',
    });
  });

  it('falls back to the default voice for stored voice values that are no longer valid', () => {
    storeRaw(JSON.stringify({ ttsModel: 'openai/tts-1', ttsVoice: 'kore', runAt: '06:30' }));
    expect(getGenerationSettings(db)).toMatchObject({
      runAt: '06:30',
      ttsModel: DEFAULT_GENERATION_SETTINGS.ttsModel,
      ttsVoice: DEFAULT_GENERATION_SETTINGS.ttsVoice,
    });
  });
});

describe('updateGenerationSettings', () => {
  it('saves the patch merged with the current settings and returns them', () => {
    const next = updateGenerationSettings(db, { runAt: '06:30', timezone: 'UTC' });

    expect(next).toEqual({ ...DEFAULT_GENERATION_SETTINGS, runAt: '06:30', timezone: 'UTC' });
    expect(getGenerationSettings(db)).toEqual(next);
  });

  it('trims modelId and accepts every valid level', () => {
    expect(updateGenerationSettings(db, { modelId: '  glm-5.1  ' }).modelId).toBe('glm-5.1');
    for (const level of ['A2', 'B1', 'B1-B2', 'B2', 'C1'] as const) {
      expect(updateGenerationSettings(db, { level }).level).toBe(level);
    }
  });

  it.each([
    ['00:00'],
    ['23:59'],
  ])('accepts runAt %s', (runAt) => {
    expect(updateGenerationSettings(db, { runAt }).runAt).toBe(runAt);
  });

  it.each([
    [{ providerId: 'nope' }, 'providerId'],
    [{ providerId: '' }, 'providerId'],
    [{ providerId: 42 }, 'providerId'],
    [{ modelId: '' }, 'modelId'],
    [{ modelId: '   ' }, 'modelId'],
    [{ modelId: 'm'.repeat(MODEL_ID_MAX + 1) }, 'modelId'],
    [{ runAt: '7:00' }, 'runAt'],
    [{ runAt: '24:00' }, 'runAt'],
    [{ runAt: '12:60' }, 'runAt'],
    [{ runAt: '0700' }, 'runAt'],
    [{ timezone: 'Mars/Olympus' }, 'timezone'],
    [{ timezone: '' }, 'timezone'],
    [{ timezone: 42 }, 'timezone'],
    [{ level: 'C2' }, 'level'],
    [{ level: 'b1' }, 'level'],
    [{ ttsModel: 'openai/tts-1' }, 'ttsModel'],
    [{ ttsModel: 'Google/gemini-3.8-flash-tts' }, 'ttsModel'],
    [{ ttsModel: '' }, 'ttsModel'],
    [{ ttsModel: null }, 'ttsModel'],
    [{ ttsProvider: 'azure' }, 'ttsProvider'],
    [{ ttsProvider: 'Google' }, 'ttsProvider'],
    [{ ttsProvider: '' }, 'ttsProvider'],
    [{ researchProvider: 'bing' }, 'researchProvider'],
    [{ researchProvider: 'Google' }, 'researchProvider'],
    [{ researchProvider: 42 }, 'researchProvider'],
    [{ ttsVoice: 'kore' }, 'ttsVoice'],
    [{ ttsVoice: 'Narrator' }, 'ttsVoice'],
    [{ ttsVoice: '' }, 'ttsVoice'],
    [{ ttsVoice: 42 }, 'ttsVoice'],
  ])('rejects %j with a field error on %s', (patch, field) => {
    expect(() => updateGenerationSettings(db, patch)).toThrow(SettingsValidationError);
    try {
      updateGenerationSettings(db, patch);
    } catch (err) {
      expect((err as SettingsValidationError).field).toBe(field);
    }
  });

  it('writes nothing when any field of the patch is invalid', () => {
    updateGenerationSettings(db, { runAt: '06:30' });

    expect(() => updateGenerationSettings(db, { runAt: '08:00', level: 'C2' })).toThrow(SettingsValidationError);
    expect(getGenerationSettings(db).runAt).toBe('06:30');
  });

  it('accepts both voice models, both TTS providers, and all research providers', () => {
    for (const ttsModel of TTS_MODELS) {
      expect(updateGenerationSettings(db, { ttsModel }).ttsModel).toBe(ttsModel);
    }
    for (const ttsProvider of TTS_PROVIDERS) {
      expect(updateGenerationSettings(db, { ttsProvider }).ttsProvider).toBe(ttsProvider);
    }
    for (const researchProvider of RESEARCH_PROVIDERS) {
      expect(updateGenerationSettings(db, { researchProvider }).researchProvider).toBe(researchProvider);
    }
  });

  it('accepts every Gemini voice exactly as listed', () => {
    for (const ttsVoice of GEMINI_TTS_VOICES) {
      expect(updateGenerationSettings(db, { ttsVoice }).ttsVoice).toBe(ttsVoice);
    }
  });

  it('writes nothing when only the voice is invalid', () => {
    updateGenerationSettings(db, { ttsVoice: 'Puck' });

    expect(() => updateGenerationSettings(db, { runAt: '08:00', ttsVoice: 'puck' })).toThrow(SettingsValidationError);
    expect(getGenerationSettings(db)).toMatchObject({ runAt: '07:00', ttsVoice: 'Puck' });
  });

  it('persists the voice fields when saving over legacy stored JSON', () => {
    storeRaw(JSON.stringify({ runAt: '06:30' }));
    updateGenerationSettings(db, { level: 'B2' });

    const row = db.prepare("SELECT value FROM app_settings WHERE key = 'generation'").get() as { value: string };
    expect(JSON.parse(row.value)).toMatchObject({
      runAt: '06:30',
      level: 'B2',
      ttsModel: DEFAULT_GENERATION_SETTINGS.ttsModel,
      ttsVoice: DEFAULT_GENERATION_SETTINGS.ttsVoice,
    });
  });

  it('ignores unknown keys', () => {
    const next = updateGenerationSettings(db, { runAt: '06:30', secret: 'x' } as Record<string, unknown>);
    expect(next).not.toHaveProperty('secret');
  });
});

describe('isValidTimeZone', () => {
  it.each([
    ['Europe/Berlin', true],
    ['UTC', true],
    ['America/Argentina/Buenos_Aires', true],
    ['Mars/Olympus', false],
    ['', false],
  ])('%s → %s', (zone, valid) => {
    expect(isValidTimeZone(zone)).toBe(valid);
  });
});

describe('sessionDateFor', () => {
  it('uses the calendar date in the given zone', () => {
    const instant = new Date('2026-06-15T22:30:00Z'); // 00:30 on Tuesday in Berlin
    expect(sessionDateFor(instant, 'Europe/Berlin')).toBe('2026-06-16');
    expect(sessionDateFor(instant, 'UTC')).toBe('2026-06-15');
  });
});

describe('sessionDayStart', () => {
  it('is the local midnight of the session day in the zone', () => {
    // 15 June 2026, 12:00 in Berlin (UTC+2): the day began at 22:00 UTC on the 14th.
    expect(new Date(sessionDayStart(new Date('2026-06-15T10:00:00Z'), 'Europe/Berlin')).toISOString()).toBe(
      '2026-06-14T22:00:00.000Z',
    );
    // New York is UTC-4 in June: its midnight is 04:00 UTC.
    expect(new Date(sessionDayStart(new Date('2026-06-15T10:00:00Z'), 'America/New_York')).toISOString()).toBe(
      '2026-06-15T04:00:00.000Z',
    );
  });

  it('follows the offset change of the day the clocks move', () => {
    // Berlin moves to summer time on 29 March 2026: that day starts at 23:00 UTC on the 28th,
    // and the next one (already UTC+2) at 22:00 UTC on the 29th.
    expect(new Date(sessionDayStart(new Date('2026-03-29T12:00:00Z'), 'Europe/Berlin')).toISOString()).toBe(
      '2026-03-28T23:00:00.000Z',
    );
    expect(new Date(sessionDayStart(new Date('2026-03-30T12:00:00Z'), 'Europe/Berlin')).toISOString()).toBe(
      '2026-03-29T22:00:00.000Z',
    );
  });
});
