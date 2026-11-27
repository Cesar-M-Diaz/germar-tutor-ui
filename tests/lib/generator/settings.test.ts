import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Database as DatabaseType } from 'better-sqlite3';
import { openDatabase } from '../../../src/lib/database';
import {
  getGenerationSettings,
  isValidTimeZone,
  MODEL_ID_MAX,
  SettingsValidationError,
  sessionDateFor,
  updateGenerationSettings,
} from '../../../src/lib/generator/settings';
import { DEFAULT_GENERATION_SETTINGS } from '../../../src/types/generation';

// Solo 'opencode-go' y 'other' existen en el config de proveedores de este test.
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
    const instant = new Date('2026-06-15T22:30:00Z'); // 00:30 del martes en Berlín
    expect(sessionDateFor(instant, 'Europe/Berlin')).toBe('2026-06-16');
    expect(sessionDateFor(instant, 'UTC')).toBe('2026-06-15');
  });
});
