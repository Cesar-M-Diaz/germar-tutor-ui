import { describe, it, expect } from 'vitest';
import { openDatabase } from '../../src/lib/database';

describe('openDatabase', () => {
  it('creates the vocabulary table with all columns', () => {
    const db = openDatabase(':memory:');
    const columns = db.prepare('PRAGMA table_info(vocabulary)').all() as { name: string }[];
    const columnNames = columns.map((c) => c.name);
    expect(columnNames).toEqual(
      expect.arrayContaining([
        'id', 'word', 'translation', 'context', 'ai_note',
        'session_date', 'session_topic', 'language', 'created_at',
      ]),
    );
    db.close();
  });

  it('creates indexes on session and created_at', () => {
    const db = openDatabase(':memory:');
    const indexes = db
      .prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='vocabulary'")
      .all() as { name: string }[];
    const indexNames = indexes.map((i) => i.name);
    expect(indexNames).toEqual(
      expect.arrayContaining(['idx_vocabulary_session', 'idx_vocabulary_created']),
    );
    db.close();
  });

  it('is idempotent — calling twice does not error', () => {
    const db = openDatabase(':memory:');
    expect(() => openDatabase(db.name)).not.toThrow();
    db.close();
  });
});
