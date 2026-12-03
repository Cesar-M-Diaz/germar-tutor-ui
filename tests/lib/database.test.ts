import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { openDatabase } from '../../src/lib/database';
import { INTERRUPTED_RUN_ERROR } from '../../src/lib/generator/runs';

describe('openDatabase', () => {
  it('creates the vocabulary table with all columns', () => {
    const db = openDatabase(':memory:');
    const columns = db.prepare('PRAGMA table_info(vocabulary)').all() as { name: string }[];
    const columnNames = columns.map((c) => c.name);
    expect(columnNames).toEqual(
      expect.arrayContaining([
        'id', 'word', 'translation', 'context', 'ai_note',
        'session_date', 'session_topic', 'language', 'created_at',
        'ease_factor', 'interval_days', 'repetitions', 'due_at', 'last_reviewed',
        'cloze_sentence',
      ]),
    );
    db.close();
  });

  it('creates indexes on session, created_at, and due_at', () => {
    const db = openDatabase(':memory:');
    const indexes = db
      .prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='vocabulary'")
      .all() as { name: string }[];
    const indexNames = indexes.map((i) => i.name);
    expect(indexNames).toEqual(
      expect.arrayContaining(['idx_vocabulary_session', 'idx_vocabulary_created', 'idx_vocabulary_due']),
    );
    db.close();
  });

  it('sets PRAGMA user_version to 9 after opening, creates ai_usage and adds auth_sessions.sub', () => {
    const db = openDatabase(':memory:');
    expect(db.pragma('user_version', { simple: true })).toBe(9);
    const columns = db.prepare('PRAGMA table_info(ai_usage)').all() as { name: string }[];
    expect(columns.map((c) => c.name)).toEqual(['user_id', 'bucket', 'day', 'count']);
    const sessionColumns = db.prepare('PRAGMA table_info(auth_sessions)').all() as { name: string }[];
    expect(sessionColumns.map((c) => c.name)).toContain('sub');
    db.close();
  });

  it('creates the practice_log table', () => {
    const db = openDatabase(':memory:');
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='practice_log'")
      .all();
    expect(tables).toHaveLength(1);
    db.close();
  });

  it('is idempotent — calling twice does not error', () => {
    const db = openDatabase(':memory:');
    expect(() => openDatabase(db.name)).not.toThrow();
    db.close();
  });

  it('migrates a pre-SRS database by adding the new columns', () => {
    // A temp file (not :memory:) so two connections share the same database.
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'srs-migrate-'));
    const dbPath = path.join(tempDir, 'legacy.db');

    // Build a DB with the *old* schema (no SRS columns) + a row, like a legacy vocab.db.
    const db = new Database(dbPath);
    db.exec(`
      CREATE TABLE vocabulary (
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
    `);
    db.prepare(
      'INSERT INTO vocabulary (id, word, session_date, session_topic, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run('legacy-1', 'Haus', '2026-01-01', 'politik', 1000);
    db.close();

    // Reopen through openDatabase — this should run the migration.
    const migrated = openDatabase(dbPath);
    const columns = migrated.prepare('PRAGMA table_info(vocabulary)').all() as { name: string }[];
    const columnNames = columns.map((c) => c.name);
    expect(columnNames).toEqual(
      expect.arrayContaining(['user_id', 'ease_factor', 'interval_days', 'repetitions', 'due_at', 'last_reviewed', 'cloze_sentence']),
    );
    expect(migrated.pragma('user_version', { simple: true })).toBe(9);

    // The legacy row survives with default SRS values.
    const row = migrated.prepare('SELECT * FROM vocabulary WHERE id = ?').get('legacy-1') as {
      ease_factor: number;
      repetitions: number;
      due_at: number | null;
    };
    expect(row.ease_factor).toBe(2.5);
    expect(row.repetitions).toBe(0);
    expect(row.due_at).toBeNull();
    migrated.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('migrates a v6 database by adding auth_sessions.sub, keeps its sessions and is idempotent', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v7-migrate-'));
    const dbPath = path.join(tempDir, 'v6.db');
    const legacy = new Database(dbPath);
    legacy.exec(`
      CREATE TABLE auth_sessions (
        id TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT, picture TEXT,
        created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
      );
      PRAGMA user_version = 6;
    `);
    legacy
      .prepare('INSERT INTO auth_sessions (id, email, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run('legacy-session', 'alumno@example.com', 1000, 9_999_999_999_999);
    legacy.close();

    const migrated = openDatabase(dbPath);
    expect(migrated.pragma('user_version', { simple: true })).toBe(9);
    expect(migrated.prepare('SELECT email, sub FROM auth_sessions').all()).toEqual([
      { email: 'alumno@example.com', sub: null },
    ]);
    migrated.close();

    // A second open (a restart) finds the column and changes nothing.
    const again = openDatabase(dbPath);
    expect(again.pragma('user_version', { simple: true })).toBe(9);
    again.close();

    // A version reset to 6 on a file that already has the column is accepted as is.
    const reset = new Database(dbPath);
    reset.pragma('user_version = 6');
    reset.close();
    const reopened = openDatabase(dbPath);
    expect(reopened.pragma('user_version', { simple: true })).toBe(9);
    reopened.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('migrates a v8 database to v9: generation_runs accepts the audio trigger and keeps its rows in order', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v9-migrate-'));
    const dbPath = path.join(tempDir, 'v8.db');
    const legacy = openDatabase(dbPath);
    // The v8 table allowed only the schedule and manual triggers.
    legacy.exec(`
      DROP TABLE generation_runs;
      CREATE TABLE generation_runs (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL DEFAULT 'default',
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
      PRAGMA user_version = 8;
    `);
    const insert = legacy.prepare(
      `INSERT INTO generation_runs (id, topic_id, topic_name, trigger, status, session_date, started_at)
       VALUES (?, 't1', 'IA', ?, 'success', '2026-06-15', ?)`,
    );
    insert.run('first', 'schedule', 1);
    insert.run('second', 'manual', 2);
    legacy.close();

    const migrated = openDatabase(dbPath);
    try {
      expect(migrated.pragma('user_version', { simple: true })).toBe(9);
      expect(migrated.prepare('SELECT id, trigger FROM generation_runs ORDER BY rowid').all()).toEqual([
        { id: 'first', trigger: 'schedule' },
        { id: 'second', trigger: 'manual' },
      ]);
      expect(() =>
        migrated
          .prepare(
            `INSERT INTO generation_runs (id, topic_id, topic_name, trigger, status, session_topic, started_at)
             VALUES ('audio-run', NULL, 'llm', 'audio', 'running', 'llm', 3)`,
          )
          .run(),
      ).not.toThrow();
      // The scheduled-once index is back after the rebuild, and it still covers the scheduled run of t1.
      const indexes = migrated
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'generation_runs'")
        .all() as { name: string }[];
      expect(indexes.map((index) => index.name)).toContain('idx_generation_runs_scheduled_once');
      expect(() =>
        migrated
          .prepare(
            `INSERT INTO generation_runs (id, topic_id, topic_name, trigger, status, session_date, started_at)
             VALUES ('third', 't1', 'IA', 'schedule', 'running', '2026-06-15', 4)`,
          )
          .run(),
      ).toThrow(/UNIQUE/);
    } finally {
      migrated.close();
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('migrates a v7 database to v8: an interrupted scheduled run no longer blocks its retry', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'v8-migrate-'));
    const dbPath = path.join(tempDir, 'v7.db');
    const legacy = openDatabase(dbPath);
    // The v7 index covered every scheduled run, whatever its status.
    legacy.exec(`
      DROP INDEX idx_generation_runs_scheduled_once;
      CREATE UNIQUE INDEX idx_generation_runs_scheduled_once
        ON generation_runs(topic_id, session_date) WHERE trigger = 'schedule';
      PRAGMA user_version = 7;
    `);
    legacy
      .prepare(
        `INSERT INTO generation_runs (id, topic_id, topic_name, trigger, status, session_date, error, started_at, finished_at)
         VALUES ('interrupted', 't1', 'IA', 'schedule', 'error', '2026-06-15', ?, 0, 1)`,
      )
      .run(INTERRUPTED_RUN_ERROR);
    legacy.close();

    const migrated = openDatabase(dbPath);
    try {
      expect(migrated.pragma('user_version', { simple: true })).toBe(9);
      const insert = migrated.prepare(
        `INSERT INTO generation_runs (id, topic_id, topic_name, trigger, status, session_date, started_at)
         VALUES (?, 't1', 'IA', 'schedule', 'running', '2026-06-15', 2)`,
      );
      expect(() => insert.run('retry')).not.toThrow();
      expect(() => insert.run('again')).toThrow(/UNIQUE/);
    } finally {
      migrated.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('opens file-backed databases in WAL mode with a 5s busy timeout', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-mode-'));
    const db = openDatabase(path.join(tempDir, 'vocab.db'));
    try {
      expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
      expect(db.pragma('busy_timeout', { simple: true })).toBe(5000);
    } finally {
      db.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('v4 app tables', () => {
  it('creates auth, credentials, settings and generation tables', () => {
    const db = openDatabase(':memory:');
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
    for (const t of ['auth_sessions', 'provider_credentials', 'app_settings', 'generation_topics', 'generation_runs']) {
      expect(tables).toContain(t);
    }
    db.close();
  });

  it('allows only one scheduled run per topic and day, but any number of manual runs', () => {
    const db = openDatabase(':memory:');
    const insert = db.prepare(
      `INSERT INTO generation_runs (id, topic_id, topic_name, trigger, status, session_date, started_at)
       VALUES (?, 't1', 'IA', ?, 'running', '2026-11-27', 0)`,
    );
    insert.run('a', 'schedule');
    expect(() => insert.run('b', 'schedule')).toThrow(/UNIQUE/);
    insert.run('c', 'manual');
    insert.run('d', 'manual');
    db.close();
  });
});
