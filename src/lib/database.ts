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
  created_at INTEGER NOT NULL,
  ease_factor REAL NOT NULL DEFAULT 2.5,
  interval_days INTEGER NOT NULL DEFAULT 0,
  repetitions INTEGER NOT NULL DEFAULT 0,
  due_at INTEGER,
  last_reviewed INTEGER,
  cloze_sentence TEXT
);

CREATE TABLE IF NOT EXISTS practice_log (
  day TEXT PRIMARY KEY,
  words_added INTEGER NOT NULL DEFAULT 0,
  reviews INTEGER NOT NULL DEFAULT 0,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL
);
`;

// Indexes are created separately so they run AFTER migrations have added any
// missing columns to a pre-existing table (a legacy vocab.db without the SRS
// columns would otherwise fail the due_at index creation).
const INDEX_SQL = `
CREATE INDEX IF NOT EXISTS idx_vocabulary_session
  ON vocabulary(session_date, session_topic);

CREATE INDEX IF NOT EXISTS idx_vocabulary_created
  ON vocabulary(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_vocabulary_due
  ON vocabulary(due_at);

CREATE INDEX IF NOT EXISTS idx_practice_log_last
  ON practice_log(last_at DESC);
`;

// Columns added by the v1 spaced-repetition migration. Each is added via
// ALTER TABLE on DBs created before these columns existed. ALTER TABLE ADD
// COLUMN has no IF NOT EXISTS, so we guard with a column-existence check.
const V1_COLUMNS: Array<{ name: string; def: string }> = [
  { name: 'ease_factor', def: 'REAL NOT NULL DEFAULT 2.5' },
  { name: 'interval_days', def: 'INTEGER NOT NULL DEFAULT 0' },
  { name: 'repetitions', def: 'INTEGER NOT NULL DEFAULT 0' },
  { name: 'due_at', def: 'INTEGER' },
  { name: 'last_reviewed', def: 'INTEGER' },
];

/** Apply additive migrations gated by PRAGMA user_version. */
function runMigrations(db: DatabaseType): void {
  const version = (db.pragma('user_version', { simple: true }) as number) ?? 0;
  const existing = new Set(
    (db.prepare('PRAGMA table_info(vocabulary)').all() as { name: string }[]).map((c) => c.name),
  );

  if (version < 1) {
    for (const col of V1_COLUMNS) {
      if (!existing.has(col.name)) {
        db.exec(`ALTER TABLE vocabulary ADD COLUMN ${col.name} ${col.def}`);
      }
    }
  }

  if (version < 2) {
    if (!existing.has('cloze_sentence')) {
      db.exec('ALTER TABLE vocabulary ADD COLUMN cloze_sentence TEXT');
    }
  }

  // v3: practice_log table (created via SCHEMA_SQL on fresh DBs; the IF NOT
  // EXISTS re-run in SCHEMA_SQL makes it safe on existing DBs too). No ALTER
  // needed — kept as a version marker for future migrations.
  if (version < 3) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS practice_log (
        day TEXT PRIMARY KEY,
        words_added INTEGER NOT NULL DEFAULT 0,
        reviews INTEGER NOT NULL DEFAULT 0,
        first_at INTEGER NOT NULL,
        last_at INTEGER NOT NULL
      );
    `);
  }

  // v4: tablas de la app desplegada (login, credenciales, generación). Todas
  // son nuevas (CREATE IF NOT EXISTS en APP_TABLES_SQL), sin ALTER.
  db.pragma(`user_version = ${Math.max(version, 4)}`);
}

/**
 * v4 — tablas de la app en línea. Contrato compartido por varios módulos:
 * - auth_sessions: sesiones de login con Google. `id` es el sha256 (hex) del
 *   token; el token en claro solo vive en la cookie.
 * - provider_credentials: API keys de proveedores de IA cifradas (AES-256-GCM,
 *   ver src/lib/secrets.ts). `provider_id` = id de providers.config.json.
 * - app_settings: ajustes clave → JSON (p. ej. 'generation').
 * - generation_topics: temas que la app genera y en qué días (`days` = JSON
 *   con números de día 0=domingo … 6=sábado).
 * - generation_runs: historial de generaciones. El índice único parcial evita
 *   que el scheduler genere dos veces el mismo tema el mismo día.
 */
const APP_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  name TEXT,
  picture TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS provider_credentials (
  provider_id TEXT PRIMARY KEY,
  api_key_enc TEXT NOT NULL,
  key_hint TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS generation_topics (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  instructions TEXT NOT NULL DEFAULT '',
  days TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS generation_runs (
  id TEXT PRIMARY KEY,
  topic_id TEXT,
  topic_name TEXT NOT NULL,
  trigger TEXT NOT NULL CHECK (trigger IN ('schedule', 'manual')),
  status TEXT NOT NULL CHECK (status IN ('running', 'success', 'error')),
  step TEXT,
  session_date TEXT,
  session_topic TEXT,
  error TEXT,
  log TEXT NOT NULL DEFAULT '',
  started_at INTEGER NOT NULL,
  finished_at INTEGER
);
`;

const APP_INDEX_SQL = `
CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_generation_runs_started ON generation_runs(started_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_generation_runs_scheduled_once
  ON generation_runs(topic_id, session_date) WHERE trigger = 'schedule';
`;

let _db: DatabaseType | null = null;

export function openDatabase(dbPath: string): DatabaseType {
  if (dbPath !== ':memory:' && !fs.existsSync(path.dirname(dbPath))) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath);
  if (dbPath !== ':memory:') {
    // better-sqlite3 already defaults to 5s; set it explicitly so lock waits don't rely on that default.
    db.pragma('busy_timeout = 5000');
    // WAL lets SSR reads and API writes overlap instead of blocking each other.
    db.pragma('journal_mode = WAL');
  }
  db.exec(SCHEMA_SQL);
  db.exec(APP_TABLES_SQL);
  runMigrations(db);
  db.exec(INDEX_SQL);
  db.exec(APP_INDEX_SQL);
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
