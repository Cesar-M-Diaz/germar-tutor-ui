import Database from 'better-sqlite3';
import type { Database as DatabaseType } from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { getDataDir } from './config';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS vocabulary (
  id TEXT PRIMARY KEY,
  word TEXT NOT NULL,
  translation TEXT,
  context TEXT,
  ai_note TEXT,
  session_date TEXT NOT NULL,
  session_topic TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'de',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_vocabulary_session
  ON vocabulary(session_date, session_topic);

CREATE INDEX IF NOT EXISTS idx_vocabulary_created
  ON vocabulary(created_at DESC);
`;

let _db: DatabaseType | null = null;

export function openDatabase(dbPath: string): DatabaseType {
  if (dbPath !== ':memory:' && !fs.existsSync(path.dirname(dbPath))) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath);
  db.exec(SCHEMA_SQL);
  return db;
}

export function getDb(): DatabaseType {
  if (!_db) {
    _db = openDatabase(path.join(getDataDir(), 'vocab.db'));
  }
  return _db;
}

export function resetDb(): void {
  if (_db) {
    _db.close();
    _db = null;
  }
}
