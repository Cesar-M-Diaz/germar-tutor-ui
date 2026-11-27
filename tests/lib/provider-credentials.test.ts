import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Database as DatabaseType } from 'better-sqlite3';
import { openDatabase } from '../../src/lib/database';
import {
  deleteProviderKey,
  getProviderKey,
  keyHintOf,
  listProviderCredentials,
  setProviderKey,
} from '../../src/lib/providerCredentials';

const ORIGINAL_ENV = { ...process.env };
const KEY = 'sk-opencode-test-1234567890abcd';

let db: DatabaseType;

beforeEach(() => {
  process.env.NODE_ENV = 'test';
  process.env.SECRETS_KEY = 'credentials-test-key';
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
