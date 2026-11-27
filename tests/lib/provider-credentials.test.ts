import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Database as DatabaseType } from 'better-sqlite3';
import { openDatabase } from '../../src/lib/database';
import {
  deleteProviderKey,
  getProviderKey,
  getServiceKey,
  keyHintOf,
  listProviderCredentials,
  resolveServiceKey,
  SERVICE_CATALOG,
  setProviderKey,
} from '../../src/lib/providerCredentials';

const ORIGINAL_ENV = { ...process.env };
const KEY = 'sk-opencode-test-1234567890abcd';
const TAVILY_KEY = 'tvly-test-0123456789abcdefwxyz';

let db: DatabaseType;

beforeEach(() => {
  process.env.NODE_ENV = 'test';
  process.env.SECRETS_KEY = 'credentials-test-key';
  delete process.env.TAVILY_API_KEY;
  db = openDatabase(':memory:');
});

afterEach(() => {
  db.close();
  process.env = { ...ORIGINAL_ENV };
  vi.restoreAllMocks();
});

function rawRow(providerId: string) {
  return db
    .prepare('SELECT * FROM provider_credentials WHERE provider_id = ?')
    .get(providerId) as {
    provider_id: string;
    api_key_enc: string;
    key_hint: string | null;
    created_at: number;
    updated_at: number;
  };
}

describe('setProviderKey / getProviderKey', () => {
  it('stores the key encrypted and reads it back decrypted', () => {
    setProviderKey(db, 'opencode-go', KEY);

    expect(getProviderKey(db, 'opencode-go')).toBe(KEY);
    const row = rawRow('opencode-go');
    expect(row.api_key_enc.startsWith('v1:')).toBe(true);
    expect(row.api_key_enc).not.toContain(KEY);
  });

  it('returns null when no key is stored for the provider', () => {
    expect(getProviderKey(db, 'opencode-go')).toBeNull();
  });

  it('keeps created_at on replacement and bumps updated_at', () => {
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(1_000);
    setProviderKey(db, 'opencode-go', KEY);
    now.mockReturnValue(2_000);
    setProviderKey(db, 'opencode-go', 'sk-opencode-replaced-9876wxyz');

    const row = rawRow('opencode-go');
    expect(row.created_at).toBe(1_000);
    expect(row.updated_at).toBe(2_000);
    expect(getProviderKey(db, 'opencode-go')).toBe('sk-opencode-replaced-9876wxyz');
    expect(db.prepare('SELECT COUNT(*) AS n FROM provider_credentials').get()).toEqual({ n: 1 });
  });

  it('rejects unknown provider ids and empty keys', () => {
    expect(() => setProviderKey(db, 'no-such-provider', KEY)).toThrow(/desconocido/);
    expect(() => setProviderKey(db, 'opencode-go', '')).toThrow(/vacía/);
    expect(getProviderKey(db, 'no-such-provider')).toBeNull();
  });

  it('cannot decrypt a stored key with a different SECRETS_KEY', () => {
    setProviderKey(db, 'opencode-go', KEY);
    process.env.SECRETS_KEY = 'rotated-key-without-the-old-one';
    expect(() => getProviderKey(db, 'opencode-go')).toThrow(/descifrar/);
  });
});

describe('keyHintOf', () => {
  it('is an ellipsis followed by the last 4 characters', () => {
    expect(keyHintOf(KEY)).toBe('…abcd');
  });

  it('is stored as key_hint next to the encrypted key', () => {
    setProviderKey(db, 'opencode-go', KEY);
    expect(rawRow('opencode-go').key_hint).toBe('…abcd');
  });
});

describe('listProviderCredentials', () => {
  it('lists metadata only, never the key', () => {
    setProviderKey(db, 'opencode-go', KEY);

    const list = listProviderCredentials(db);

    expect(list).toHaveLength(1);
    expect(Object.keys(list[0]).sort()).toEqual(['key_hint', 'provider_id', 'updated_at']);
    expect(list[0]).toMatchObject({ provider_id: 'opencode-go', key_hint: '…abcd' });
    expect(JSON.stringify(list)).not.toContain(KEY);
  });

  it('returns an empty list when nothing is stored', () => {
    expect(listProviderCredentials(db)).toEqual([]);
  });
});

describe('deleteProviderKey', () => {
  it('removes the stored key and reports whether one existed', () => {
    setProviderKey(db, 'opencode-go', KEY);

    expect(deleteProviderKey(db, 'opencode-go')).toBe(true);
    expect(getProviderKey(db, 'opencode-go')).toBeNull();
    expect(deleteProviderKey(db, 'opencode-go')).toBe(false);
  });

  it('rejects unknown provider ids', () => {
    expect(() => deleteProviderKey(db, 'no-such-provider')).toThrow(/desconocido/);
  });
});

describe('services in the same credentials table (tavily)', () => {
  it('declares Tavily in the service catalog with its env var fallback', () => {
    expect(SERVICE_CATALOG).toContainEqual({
      id: 'tavily',
      name: 'Tavily',
      description: 'Búsqueda web de noticias para la generación',
      envVar: 'TAVILY_API_KEY',
    });
  });

  it('stores a service key encrypted with its hint, like a provider key', () => {
    setProviderKey(db, 'tavily', TAVILY_KEY);

    expect(getProviderKey(db, 'tavily')).toBe(TAVILY_KEY);
    const row = rawRow('tavily');
    expect(row.api_key_enc.startsWith('v1:')).toBe(true);
    expect(row.api_key_enc).not.toContain(TAVILY_KEY);
    expect(row.key_hint).toBe('…wxyz');
  });

  it('lists service and provider credentials together, metadata only', () => {
    setProviderKey(db, 'opencode-go', KEY);
    setProviderKey(db, 'tavily', TAVILY_KEY);

    const list = listProviderCredentials(db);
    expect(list.map((c) => c.provider_id)).toEqual(['opencode-go', 'tavily']);
    expect(JSON.stringify(list)).not.toContain(TAVILY_KEY);
  });

  it('replaces and deletes a service key, reporting whether one existed', () => {
    setProviderKey(db, 'tavily', TAVILY_KEY);
    setProviderKey(db, 'tavily', 'tvly-replaced-9876543210zyxw');
    expect(getProviderKey(db, 'tavily')).toBe('tvly-replaced-9876543210zyxw');
    expect(db.prepare('SELECT COUNT(*) AS n FROM provider_credentials').get()).toEqual({ n: 1 });

    expect(deleteProviderKey(db, 'tavily')).toBe(true);
    expect(getProviderKey(db, 'tavily')).toBeNull();
    expect(deleteProviderKey(db, 'tavily')).toBe(false);
  });

  it('rejects empty service keys', () => {
    expect(() => setProviderKey(db, 'tavily', '')).toThrow(/vacía/);
  });

  it('still rejects ids that are neither a provider nor a service', () => {
    expect(() => setProviderKey(db, 'tavily-typo', TAVILY_KEY)).toThrow(/desconocido/);
    expect(() => deleteProviderKey(db, 'tavily-typo')).toThrow(/desconocido/);
    expect(getProviderKey(db, 'tavily-typo')).toBeNull();
    expect(getServiceKey(db, 'tavily-typo')).toBeNull();
  });
});

describe('getServiceKey: saved key before env var', () => {
  it('returns the saved key over TAVILY_API_KEY, and getProviderKey never reads the env var', () => {
    process.env.TAVILY_API_KEY = 'tvly-env-0000000000';
    expect(getProviderKey(db, 'tavily')).toBeNull();

    setProviderKey(db, 'tavily', TAVILY_KEY);
    expect(getServiceKey(db, 'tavily')).toBe(TAVILY_KEY);
    expect(getProviderKey(db, 'tavily')).toBe(TAVILY_KEY);
  });

  it('falls back to TAVILY_API_KEY, trimmed, when nothing is saved', () => {
    process.env.TAVILY_API_KEY = '  tvly-env-0000000000\n';

    expect(getServiceKey(db, 'tavily')).toBe('tvly-env-0000000000');
    expect(resolveServiceKey(db, 'tavily')).toEqual({ apiKey: 'tvly-env-0000000000', source: 'env' });
  });

  it('reports the db source for a saved key', () => {
    setProviderKey(db, 'tavily', TAVILY_KEY);
    expect(resolveServiceKey(db, 'tavily')).toEqual({ apiKey: TAVILY_KEY, source: 'db' });
  });

  it('returns null when neither source has a key, and for unknown service ids', () => {
    expect(getServiceKey(db, 'tavily')).toBeNull();
    expect(resolveServiceKey(db, 'tavily')).toBeNull();
    expect(getServiceKey(db, 'no-such-service')).toBeNull();
  });

  it('uses the env var when the saved key cannot be decrypted, without logging the key', () => {
    setProviderKey(db, 'tavily', TAVILY_KEY);
    process.env.SECRETS_KEY = 'rotated-key-without-the-old-one';
    process.env.TAVILY_API_KEY = 'tvly-env-0000000000';
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(getServiceKey(db, 'tavily')).toBe('tvly-env-0000000000');
    expect(error).toHaveBeenCalled();
    expect(JSON.stringify(error.mock.calls)).not.toContain(TAVILY_KEY);
  });
});
