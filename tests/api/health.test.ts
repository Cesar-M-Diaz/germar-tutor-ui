import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { GET, ALL } from '../../src/pages/api/health';
import { resetDb } from '../../src/lib/database';

let tempDir: string;
let feedDir: string;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'health-test-'));
  feedDir = path.join(tempDir, 'feed');
  fs.mkdirSync(feedDir);
  process.env.DATA_DIR = path.join(tempDir, 'db');
  process.env.FEED_OUTPUT_DIR = feedDir;
  resetDb();
});

afterEach(() => {
  resetDb();
  vi.restoreAllMocks();
  delete process.env.DATA_DIR;
  delete process.env.FEED_OUTPUT_DIR;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('GET /api/health', () => {
  it('reports ok when the database and the feed directory are available', async () => {
    const response = await GET({} as any);
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/json');
    const body = await response.json();
    expect(body).toEqual({ status: 'ok', db: true, feedDir: true, uptime: expect.any(Number) });
  });

  it('stays 200 when the feed directory is missing (the feed arrives after the first deploy)', async () => {
    process.env.FEED_OUTPUT_DIR = path.join(tempDir, 'no-such-feed');
    const response = await GET({} as any);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.status).toBe('ok');
    expect(body.feedDir).toBe(false);
  });

  it('returns 503 without leaking paths or error details when the database cannot be opened', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // A regular file where the data directory should be makes better-sqlite3 fail to open vocab.db.
    const blocker = path.join(tempDir, 'blocker');
    fs.writeFileSync(blocker, 'not a directory');
    process.env.DATA_DIR = blocker;

    const response = await GET({} as any);
    expect(response.status).toBe(503);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ status: 'error' });
    expect(text).not.toContain(tempDir);
  });
});

describe('ALL /api/health', () => {
  it('rejects other methods with 405 and an Allow header', async () => {
    const response = await ALL({} as any);
    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('GET');
  });
});
