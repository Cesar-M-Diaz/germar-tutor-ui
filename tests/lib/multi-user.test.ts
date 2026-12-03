import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getAuth0Settings, getAuthMode, isEmailAllowed } from '../../src/lib/auth/config';
import { buildAuth0LogoutUrl, verifyAuth0IdTokenClaims } from '../../src/lib/auth/auth0';
import { DEFAULT_USER_ID, resolveUserIdForEmail } from '../../src/lib/auth/user';
import { getAllowedAudioDir, getUserOutputDir } from '../../src/lib/config';
import { getDb, openDatabase, resetDb } from '../../src/lib/database';
import { analyzeFeed } from '../../src/lib/feedAdmin';
import { resolveBackends } from '../../src/lib/generator/research';
import { runSchedulerTick } from '../../src/lib/generator/scheduler';
import { getGenerationSettings, updateGenerationSettings } from '../../src/lib/generator/settings';
import { createTopic, listTopics } from '../../src/lib/generator/topics';
import {
  deleteProviderKey,
  getProviderKey,
  resolveServiceKey,
  setProviderKey,
} from '../../src/lib/providerCredentials';
import { clearModelCache, getAvailableProviders, getModel, getProviderApiKey, listProviderSettings } from '../../src/lib/providers';
import { scanSessions } from '../../src/lib/sessions';
import { getStats } from '../../src/lib/stats';
import { deleteWord, getAllWords, getDueWords, insertWord, reviewWord, updateWord } from '../../src/lib/vocabulary';

const ORIGINAL_ENV = { ...process.env };
let tmpDir = '';

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-user-test-'));
  process.env.DATA_DIR = path.join(tmpDir, 'db');
  process.env.FEED_OUTPUT_DIR = path.join(tmpDir, 'feed');
  process.env.SECRETS_KEY = 'multi-user-test-secret-key';
  fs.mkdirSync(process.env.FEED_OUTPUT_DIR, { recursive: true });
  resetDb();
  clearModelCache();
});

afterEach(() => {
  resetDb();
  clearModelCache();
  process.env = { ...ORIGINAL_ENV };
  fs.rmSync(tmpDir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('Auth0 config, claims and access rules', () => {
  it('selects auth0 over google/basic and normalizes AUTH0_DOMAIN', () => {
    const env = {
      AUTH0_DOMAIN: 'https://Mi-Tenant.eu.auth0.com/',
      AUTH0_CLIENT_ID: 'cid-123',
      AUTH0_CLIENT_SECRET: 'sec-456',
      GOOGLE_CLIENT_ID: 'g-id',
      GOOGLE_CLIENT_SECRET: 'g-sec',
      ALLOW_PUBLIC_SIGNUP: '1',
      OWNER_EMAIL: 'Owner@Example.com',
    };
    expect(getAuthMode(env)).toBe('auth0');
    expect(getAuth0Settings(env)).toEqual({
      domain: 'mi-tenant.eu.auth0.com',
      clientId: 'cid-123',
      clientSecret: 'sec-456',
      allowedEmails: [],
      allowPublicSignup: true,
      ownerEmail: 'owner@example.com',
    });
  });

  it('validates Auth0 ID token claims and rejects wrong issuer or expired tokens', () => {
    const now = 1_700_000_000_000;
    const validClaims = {
      iss: 'https://mi-tenant.eu.auth0.com/',
      aud: 'cid-123',
      exp: Math.floor(now / 1000) + 300,
      sub: 'google-oauth2|112233',
      email: 'User@Example.com',
      email_verified: true,
      name: 'Ada',
      picture: 'https://cdn.example/p.png',
    };
    expect(verifyAuth0IdTokenClaims(validClaims, 'mi-tenant.eu.auth0.com', 'cid-123', now)).toEqual({
      email: 'user@example.com',
      sub: 'google-oauth2|112233',
      emailVerified: true,
      name: 'Ada',
      picture: 'https://cdn.example/p.png',
    });

    expect(() =>
      verifyAuth0IdTokenClaims({ ...validClaims, iss: 'https://evil.auth0.com/' }, 'mi-tenant.eu.auth0.com', 'cid-123', now),
    ).toThrow('exchange');
    expect(() =>
      verifyAuth0IdTokenClaims({ ...validClaims, exp: Math.floor(now / 1000) - 1 }, 'mi-tenant.eu.auth0.com', 'cid-123', now),
    ).toThrow('exchange');
    // The subject is what OWNER_SUB pins: an ID token without one is not accepted.
    expect(() =>
      verifyAuth0IdTokenClaims({ ...validClaims, sub: undefined }, 'mi-tenant.eu.auth0.com', 'cid-123', now),
    ).toThrow('exchange');
  });

  it('applies the access policy: public signup, the allowlist and the owner', () => {
    expect(isEmailAllowed('anyone@test.com', { ALLOW_PUBLIC_SIGNUP: '1' })).toBe(true);
    expect(isEmailAllowed('anyone@test.com', { OWNER_EMAIL: 'owner@test.com' })).toBe(false);
    expect(isEmailAllowed('owner@test.com', { OWNER_EMAIL: 'owner@test.com' })).toBe(true);
    expect(isEmailAllowed('Amiga@Test.com', { ALLOWED_EMAILS: ' amiga@test.com ,otra@test.com' })).toBe(true);
    expect(isEmailAllowed('', { ALLOW_PUBLIC_SIGNUP: '1' })).toBe(false);
    expect(buildAuth0LogoutUrl({ domain: 'mi-tenant.eu.auth0.com', clientId: 'cid-123' }, 'https://v-void.com/login')).toBe(
      'https://mi-tenant.eu.auth0.com/v2/logout?client_id=cid-123&returnTo=https%3A%2F%2Fv-void.com%2Flogin',
    );
  });

  it('maps OWNER_EMAIL to default and other emails to lowercase email userId', () => {
    const env = { OWNER_EMAIL: 'Arq.Cmdiaz1@gmail.com' };
    expect(resolveUserIdForEmail('arq.cmdiaz1@gmail.com', env)).toBe(DEFAULT_USER_ID);
    expect(resolveUserIdForEmail('Amigo@Example.com', env)).toBe('amigo@example.com');
  });
});

describe('SQLite v4 → v5 migration preserves owner rows and unlocks composite keys', () => {
  it('migrates v4 tables cleanly to v5 with user_id=default and allows second user rows', () => {
    const dbPath = path.join(tmpDir, 'v4.db');
    const legacy = new Database(dbPath);
    legacy.exec(`
      CREATE TABLE vocabulary (
        id TEXT PRIMARY KEY, word TEXT NOT NULL, translation TEXT, context TEXT, ai_note TEXT,
        session_date TEXT NOT NULL, session_topic TEXT NOT NULL, language TEXT NOT NULL DEFAULT 'de',
        created_at INTEGER NOT NULL, ease_factor REAL NOT NULL DEFAULT 2.5,
        interval_days INTEGER NOT NULL DEFAULT 0, repetitions INTEGER NOT NULL DEFAULT 0,
        due_at INTEGER, last_reviewed INTEGER, cloze_sentence TEXT
      );
      CREATE TABLE practice_log (
        day TEXT PRIMARY KEY, words_added INTEGER NOT NULL DEFAULT 0, reviews INTEGER NOT NULL DEFAULT 0,
        first_at INTEGER NOT NULL, last_at INTEGER NOT NULL
      );
      CREATE TABLE auth_sessions (
        id TEXT PRIMARY KEY, email TEXT NOT NULL, name TEXT, picture TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
      );
      CREATE TABLE provider_credentials (
        provider_id TEXT PRIMARY KEY, api_key_enc TEXT NOT NULL, key_hint TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE generation_topics (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, instructions TEXT NOT NULL DEFAULT '',
        days TEXT NOT NULL DEFAULT '[]', enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE generation_runs (
        id TEXT PRIMARY KEY, topic_id TEXT, topic_name TEXT NOT NULL, trigger TEXT NOT NULL, status TEXT NOT NULL,
        step TEXT, session_date TEXT, session_topic TEXT, error TEXT, log TEXT NOT NULL DEFAULT '',
        started_at INTEGER NOT NULL, finished_at INTEGER
      );
      PRAGMA user_version = 4;
    `);
    legacy.prepare(`INSERT INTO vocabulary (id, word, session_date, session_topic, created_at) VALUES ('w1', 'Haus', '2026-11-01', 'news', 100)`).run();
    legacy.prepare(`INSERT INTO practice_log (day, words_added, reviews, first_at, last_at) VALUES ('2026-11-01', 1, 2, 100, 200)`).run();
    legacy.prepare(`INSERT INTO app_settings (key, value) VALUES ('generation', '{"level":"C1"}')`).run();
    legacy.prepare(`INSERT INTO generation_topics (id, name, slug, days, created_at, updated_at) VALUES ('t1', 'Politik', 'politik', '[1]', 100, 100)`).run();
    legacy.close();

    const db = openDatabase(dbPath);
    try {
      expect(db.pragma('user_version', { simple: true })).toBe(8);
      expect(getAllWords(db, DEFAULT_USER_ID).map((w) => w.word)).toEqual(['Haus']);
      expect(getAllWords(db, 'alice@example.com')).toEqual([]);
      expect(getGenerationSettings(db, DEFAULT_USER_ID).level).toBe('C1');
      expect(getGenerationSettings(db, 'alice@example.com').level).toBe('B1-B2');

      // Second user can create a topic with the exact same slug 'politik'!
      const aliceTopic = createTopic(db, { name: 'Politik', days: [2] }, 'alice@example.com');
      expect(aliceTopic.slug).toBe('politik');
      expect(listTopics(db, DEFAULT_USER_ID)).toHaveLength(1);
      expect(listTopics(db, 'alice@example.com')).toHaveLength(1);
    } finally {
      db.close();
    }
  });
});

describe('Strict BYOK credential isolation between users', () => {
  it('never leaks owner DB keys or server env vars to non-owner users', () => {
    process.env.GEMINI_API_KEY = 'env-gemini-secret-12345';
    process.env.OPENROUTER_API_KEY = 'env-openrouter-secret-12345';
    process.env.TAVILY_API_KEY = 'env-tavily-secret-12345';
    process.env.SEARXNG_URL = 'http://localhost:8888';

    const db = getDb();
    setProviderKey(db, 'google', 'owner-google-key-9999', DEFAULT_USER_ID);
    setProviderKey(db, 'tavily', 'owner-tavily-key-9999', DEFAULT_USER_ID);

    // Owner sees their keys + env fallbacks
    expect(getProviderApiKey('google', DEFAULT_USER_ID)).toBe('owner-google-key-9999');
    expect(getProviderApiKey('openrouter', DEFAULT_USER_ID)).toBe('env-openrouter-secret-12345');
    expect(resolveServiceKey(db, 'tavily', DEFAULT_USER_ID)?.apiKey).toBe('owner-tavily-key-9999');
    expect(resolveBackends(() => {}, DEFAULT_USER_ID).searxngUrl).toBe('http://localhost:8888');

    // Non-owner sees ZERO keys and CANNOT call getModel using owner/env keys
    const alice = 'alice@example.com';
    expect(getProviderApiKey('google', alice)).toBeNull();
    expect(getProviderApiKey('openrouter', alice)).toBeNull();
    expect(getAvailableProviders(alice)).toEqual([]);
    expect(resolveServiceKey(db, 'tavily', alice)).toBeNull();
    expect(resolveBackends(() => {}, alice)).toEqual({ tavilyKey: null, searxngUrl: null, tavilyDisabled: false });
    expect(() => getModel('google', 'gemini-3.8-flash', { userId: alice })).toThrow(/not configured/);

    const aliceSettings = listProviderSettings(alice);
    expect(aliceSettings.every((e) => !e.hasKey && e.source === null)).toBe(true);

    // Alice saves her own Google key: completely isolated from owner and Bob
    setProviderKey(db, 'google', 'alice-own-google-key-1111', alice);
    expect(getProviderApiKey('google', alice)).toBe('alice-own-google-key-1111');
    expect(getProviderApiKey('google', DEFAULT_USER_ID)).toBe('owner-google-key-9999');
    expect(getProviderApiKey('google', 'bob@example.com')).toBeNull();

    // Deleting Alice's key does not touch owner's key
    deleteProviderKey(db, 'google', alice);
    expect(getProviderKey(db, 'google', alice)).toBeNull();
    expect(getProviderKey(db, 'google', DEFAULT_USER_ID)).toBe('owner-google-key-9999');
  });
});

describe('Per-user vocabulary, stats, private feeds and scheduler', () => {
  it('isolates vocabulary CRUD, SRS reviews and daily stats per user', () => {
    const db = getDb();
    const ownerWord = insertWord(db, { word: 'Tisch', session_date: '2026-11-28', session_topic: 'news' }, DEFAULT_USER_ID);
    const aliceWord = insertWord(db, { word: 'Stuhl', session_date: '2026-11-28', session_topic: 'news' }, 'alice@example.com');

    expect(getAllWords(db, DEFAULT_USER_ID).map((w) => w.word)).toEqual(['Tisch']);
    expect(getAllWords(db, 'alice@example.com').map((w) => w.word)).toEqual(['Stuhl']);

    // Alice cannot modify, review or delete owner's word
    expect(updateWord(db, ownerWord.id, { translation: 'hacked' }, 'alice@example.com')).toBeNull();
    expect(reviewWord(db, ownerWord.id, 'good', Date.now(), 'alice@example.com')).toBeNull();
    expect(deleteWord(db, ownerWord.id, 'alice@example.com')).toBe(false);

    reviewWord(db, aliceWord.id, 'good', Date.now(), 'alice@example.com');
    expect(getDueWords(db, Date.now(), DEFAULT_USER_ID)).toHaveLength(1);
    expect(getStats(db, Date.now(), DEFAULT_USER_ID).totalReviews).toBe(0);
    expect(getStats(db, Date.now(), 'alice@example.com').totalReviews).toBe(1);
  });

  it('isolates private feed directories on disk and hides .users from owner scan/admin', () => {
    const ownerDir = getUserOutputDir(DEFAULT_USER_ID);
    const aliceDir = getUserOutputDir('alice@example.com');
    const bobDir = getUserOutputDir('bob@example.com');

    expect(ownerDir).toBe(process.env.FEED_OUTPUT_DIR);
    expect(aliceDir).not.toBe(ownerDir);
    expect(aliceDir).not.toBe(bobDir);
    expect(aliceDir).not.toContain('alice@example.com');
    expect(getAllowedAudioDir('alice@example.com')).toBe(path.resolve(aliceDir));

    fs.mkdirSync(aliceDir, { recursive: true });
    fs.writeFileSync(path.join(ownerDir, '2026-11-28-owner-es.md'), '# Owner ES\n');
    fs.writeFileSync(path.join(ownerDir, '2026-11-28-owner-de.md'), '# Owner DE\n');
    fs.writeFileSync(path.join(aliceDir, '2026-11-28-alice-es.md'), '# Alice ES\n');
    fs.writeFileSync(path.join(aliceDir, '2026-11-28-alice-de.md'), '# Alice DE\n');

    expect(scanSessions(ownerDir).map((s) => s.topic)).toEqual(['owner']);
    expect(scanSessions(aliceDir).map((s) => s.topic)).toEqual(['alice']);

    const ownerReport = analyzeFeed(ownerDir);
    expect(ownerReport.leftovers.unknown).toEqual([]);
  });

  it('schedules due topics independently per user using each user timezone and runAt', () => {
    const db = getDb();
    // Saturday 2026-11-28 10:00 UTC → Berlin 11:00 (past 07:00), Bogota 05:00 (before 07:00)
    updateGenerationSettings(db, { timezone: 'Europe/Berlin', runAt: '07:00' }, DEFAULT_USER_ID);
    updateGenerationSettings(db, { timezone: 'America/Bogota', runAt: '07:00' }, 'alice@example.com');

    const ownerTopic = createTopic(db, { name: 'Berlin', days: [6] }, DEFAULT_USER_ID);
    createTopic(db, { name: 'Bogota', days: [6] }, 'alice@example.com');

    const enqueued: Array<{ topicId: string; userId?: string }> = [];
    const count = runSchedulerTick({
      getDb: () => db,
      now: () => new Date('2026-11-28T10:00:00Z'),
      // Alice is on the allowlist, so only the time zone decides here.
      env: { OWNER_EMAIL: 'owner@example.com', ALLOWED_EMAILS: 'alice@example.com' },
      enqueue: ((input: { topicId: string; userId?: string }) => {
        enqueued.push(input);
        return {} as never;
      }) as never,
    });

    expect(count).toBe(1);
    expect(enqueued).toEqual([{ topicId: ownerTopic.id, trigger: 'schedule', userId: DEFAULT_USER_ID }]);
  });
});
