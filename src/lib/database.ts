import Database from 'better-sqlite3';
import type { Database as DatabaseType } from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { getDataDir } from './config';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS vocabulary (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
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
  user_id TEXT NOT NULL DEFAULT 'default',
  day TEXT NOT NULL,
  words_added INTEGER NOT NULL DEFAULT 0,
  reviews INTEGER NOT NULL DEFAULT 0,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, day)
);
`;

// Indexes are created separately so they run AFTER migrations have added any
// missing columns to a pre-existing table (a legacy vocab.db without the SRS
// columns would otherwise fail the due_at index creation).
const INDEX_SQL = `
CREATE INDEX IF NOT EXISTS idx_vocabulary_session
  ON vocabulary(session_date, session_topic);

CREATE INDEX IF NOT EXISTS idx_vocabulary_user_session
  ON vocabulary(user_id, session_date, session_topic);

CREATE INDEX IF NOT EXISTS idx_vocabulary_created
  ON vocabulary(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_vocabulary_due
  ON vocabulary(due_at);

CREATE INDEX IF NOT EXISTS idx_vocabulary_user_due
  ON vocabulary(user_id, due_at);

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

function hasColumn(db: DatabaseType, table: string, column: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return cols.some((c) => c.name === column);
}

/**
 * v5 — multi-user isolation by `user_id` (existing rows become `'default'`).
 * Recreates the tables that need a primary/unique key composed with `user_id`.
 */
function migrateToV5(db: DatabaseType): void {
  db.transaction(() => {
    if (!hasColumn(db, 'vocabulary', 'user_id')) {
      db.exec(`ALTER TABLE vocabulary ADD COLUMN user_id TEXT NOT NULL DEFAULT 'default'`);
    }

    if (!hasColumn(db, 'practice_log', 'user_id')) {
      db.exec(`
        CREATE TABLE practice_log_v5 (
          user_id TEXT NOT NULL DEFAULT 'default',
          day TEXT NOT NULL,
          words_added INTEGER NOT NULL DEFAULT 0,
          reviews INTEGER NOT NULL DEFAULT 0,
          first_at INTEGER NOT NULL,
          last_at INTEGER NOT NULL,
          PRIMARY KEY (user_id, day)
        );
        INSERT INTO practice_log_v5 (user_id, day, words_added, reviews, first_at, last_at)
        SELECT 'default', day, words_added, reviews, first_at, last_at FROM practice_log;
        DROP TABLE practice_log;
        ALTER TABLE practice_log_v5 RENAME TO practice_log;
      `);
    }

    if (!hasColumn(db, 'provider_credentials', 'user_id')) {
      db.exec(`
        CREATE TABLE provider_credentials_v5 (
          user_id TEXT NOT NULL DEFAULT 'default',
          provider_id TEXT NOT NULL,
          api_key_enc TEXT NOT NULL,
          key_hint TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (user_id, provider_id)
        );
        INSERT INTO provider_credentials_v5 (user_id, provider_id, api_key_enc, key_hint, created_at, updated_at)
        SELECT 'default', provider_id, api_key_enc, key_hint, created_at, updated_at FROM provider_credentials;
        DROP TABLE provider_credentials;
        ALTER TABLE provider_credentials_v5 RENAME TO provider_credentials;
      `);
    }

    if (!hasColumn(db, 'app_settings', 'user_id')) {
      db.exec(`
        CREATE TABLE app_settings_v5 (
          user_id TEXT NOT NULL DEFAULT 'default',
          key TEXT NOT NULL,
          value TEXT NOT NULL,
          PRIMARY KEY (user_id, key)
        );
        INSERT INTO app_settings_v5 (user_id, key, value)
        SELECT 'default', key, value FROM app_settings;
        DROP TABLE app_settings;
        ALTER TABLE app_settings_v5 RENAME TO app_settings;
      `);
    }

    if (!hasColumn(db, 'generation_topics', 'user_id')) {
      db.exec(`
        CREATE TABLE generation_topics_v5 (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL DEFAULT 'default',
          name TEXT NOT NULL,
          slug TEXT NOT NULL,
          instructions TEXT NOT NULL DEFAULT '',
          days TEXT NOT NULL DEFAULT '[]',
          enabled INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          UNIQUE (user_id, slug)
        );
        INSERT INTO generation_topics_v5 (id, user_id, name, slug, instructions, days, enabled, created_at, updated_at)
        SELECT id, 'default', name, slug, instructions, days, enabled, created_at, updated_at FROM generation_topics;
        DROP TABLE generation_topics;
        ALTER TABLE generation_topics_v5 RENAME TO generation_topics;
      `);
    }

    if (!hasColumn(db, 'generation_runs', 'user_id')) {
      db.exec(`ALTER TABLE generation_runs ADD COLUMN user_id TEXT NOT NULL DEFAULT 'default'`);
    }
  })();
}

/**
 * v9 — the 'audio' trigger (an audio regeneration, queue.ts). SQLite cannot change a CHECK constraint,
 * so generation_runs is rebuilt with the new list when its stored definition does not have it yet (a
 * fresh database gets it from APP_TABLES_SQL). Rows keep their rowid, so the order of the history holds.
 * The indexes go with the old table; APP_INDEX_SQL recreates them right after the migrations.
 */
function migrateToV9(db: DatabaseType): void {
  const table = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'generation_runs'")
    .get() as { sql: string } | undefined;
  if (!table || table.sql.includes("'audio'")) return;

  db.transaction(() => {
    db.exec(`
      CREATE TABLE generation_runs_v9 (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL DEFAULT 'default',
        topic_id TEXT,
        topic_name TEXT NOT NULL,
        trigger TEXT NOT NULL CHECK (trigger IN ('schedule', 'manual', 'audio')),
        status TEXT NOT NULL CHECK (status IN ('running', 'success', 'error')),
        step TEXT,
        session_date TEXT,
        session_topic TEXT,
        error TEXT,
        log TEXT NOT NULL DEFAULT '',
        started_at INTEGER NOT NULL,
        finished_at INTEGER
      );
      INSERT INTO generation_runs_v9 (
        rowid, id, user_id, topic_id, topic_name, trigger, status, step,
        session_date, session_topic, error, log, started_at, finished_at
      )
        SELECT
          rowid, id, user_id, topic_id, topic_name, trigger, status, step,
          session_date, session_topic, error, log, started_at, finished_at
        FROM generation_runs;
      DROP TABLE generation_runs;
      ALTER TABLE generation_runs_v9 RENAME TO generation_runs;
    `);
  })();
}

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

  if (version < 3) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS practice_log (
        user_id TEXT NOT NULL DEFAULT 'default',
        day TEXT NOT NULL,
        words_added INTEGER NOT NULL DEFAULT 0,
        reviews INTEGER NOT NULL DEFAULT 0,
        first_at INTEGER NOT NULL,
        last_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, day)
      );
    `);
  }

  if (version < 5) {
    migrateToV5(db);
  }

  if (version < 6) {
    // Daily AI call counts per user and bucket (src/lib/rateLimit.ts). Additive: no existing table changes.
    db.exec(`
      CREATE TABLE IF NOT EXISTS ai_usage (
        user_id TEXT NOT NULL,
        bucket TEXT NOT NULL,
        day TEXT NOT NULL,
        count INTEGER NOT NULL,
        PRIMARY KEY (user_id, bucket, day)
      );
    `);
  }

  if (version < 7) {
    // Identity-provider subject of each sign-in session, which OWNER_SUB pins the owner to.
    // Nullable: sessions created before this version have none (they never count as the owner
    // while OWNER_SUB is set). The guard keeps it idempotent.
    if (!hasColumn(db, 'auth_sessions', 'sub')) {
      db.exec('ALTER TABLE auth_sessions ADD COLUMN sub TEXT');
    }
  }

  if (version < 8) {
    // APP_INDEX_SQL (run after the migrations) leaves interrupted scheduled runs out of the unique
    // index, so that their retry can be created. Dropping the old index lets it create the new one.
    db.exec('DROP INDEX IF EXISTS idx_generation_runs_scheduled_once');
  }

  if (version < 9) {
    migrateToV9(db);
  }

  db.pragma(`user_version = ${Math.max(version, 9)}`);
}

/**
 * v4/v5 — app tables, with isolation by `user_id`.
 * - auth_sessions: login sessions (Auth0 or Google). `id` is the token's sha256 (hex); `sub` is the
 *   identity-provider subject (added by v7, nullable).
 * - provider_credentials: encrypted API keys per `(user_id, provider_id)`.
 * - app_settings: settings per `(user_id, key)`.
 * - generation_topics: topics per user (`UNIQUE (user_id, slug)`).
 * - generation_runs: generation history per user.
 */
const APP_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS auth_sessions (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  name TEXT,
  picture TEXT,
  sub TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS provider_credentials (
  user_id TEXT NOT NULL DEFAULT 'default',
  provider_id TEXT NOT NULL,
  api_key_enc TEXT NOT NULL,
  key_hint TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, provider_id)
);

CREATE TABLE IF NOT EXISTS app_settings (
  user_id TEXT NOT NULL DEFAULT 'default',
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);

CREATE TABLE IF NOT EXISTS generation_topics (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  instructions TEXT NOT NULL DEFAULT '',
  days TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, slug)
);

CREATE TABLE IF NOT EXISTS generation_runs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  topic_id TEXT,
  topic_name TEXT NOT NULL,
  trigger TEXT NOT NULL CHECK (trigger IN ('schedule', 'manual', 'audio')),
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
CREATE INDEX IF NOT EXISTS idx_generation_topics_user ON generation_topics(user_id);
CREATE INDEX IF NOT EXISTS idx_generation_runs_started ON generation_runs(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_generation_runs_user_started ON generation_runs(user_id, started_at DESC);
-- One scheduled run per topic and day, except an interrupted one (status error and the error text
-- 'Interrumpido (reinicio del servidor)', INTERRUPTED_RUN_ERROR in generator/runs.ts): that one is
-- retried once. v8 replaced the index that covered every scheduled run.
CREATE UNIQUE INDEX IF NOT EXISTS idx_generation_runs_scheduled_once
  ON generation_runs(topic_id, session_date)
  WHERE trigger = 'schedule' AND NOT (status = 'error' AND error = 'Interrumpido (reinicio del servidor)');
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
